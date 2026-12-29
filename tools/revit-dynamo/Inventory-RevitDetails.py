"""
UCLAssets — Revit Detail Library Deep Inventory Exporter (Dynamo Python Node)
Compatible with Autodesk Revit 2020 - 2027 (CPython3, PythonNet3, IronPython 2.7).

What it does (100% NON-DESTRUCTIVE — opens files read-only/detached, closes without saving):
  1. Recursively scans IN[0] (sourceFolder) for .rvt files (skipping numbered backups
     like Name.0001.rvt, *_backup folders, Revit_temp, thumbs/ops/locks, and optionally Archive).
  2. Computes file size, SHA-256 byte hash, and Revit version (via BasicFileInfo).
  3. Opens each .rvt detached with all worksets closed and modal dialogs auto-dismissed.
  4. Iterates over EVERY non-template Drafting View in the file (works for both
     single-detail .rvt files AND multi-view container .rvt files) and extracts:
       - View name, Drafting View Type, Scale, Title on Sheet, placed Sheet Numbers
       - Element counts: total elements, detail lines, detail groups, CAD imports, raster images
       - All Text Notes, Tag/Keynote texts, Detail Components (Family : Type),
         Filled Region types, Line Styles, and Text Styles used in the view
       - A deterministic 16-char `contentHash` for fast cross-file duplicate detection
  5. Writes one consolidated `detail-inventory.json` (checkpointed every 10 files)
     and a live `_detail_inventory_log.txt` progress log.
  6. Supports IN[5] (maxFilesPerRun) so huge libraries (1,000+ files) can be scanned
     in safe batches — just click Run again to resume where the previous batch stopped.

Dynamo Node Inputs:
  IN[0] (string): Source folder path containing .rvt detail files / containers
  IN[1] (string): Optional output folder for detail-inventory.json (blank = IN[0] root)
  IN[2] (bool):   Skip _Archive / Archive folders (default True)
  IN[3] (bool):   Run Inventory toggle (set True to execute)
  IN[4] (bool):   Overwrite existing entries (default False — enables automatic resume)
  IN[5] (int):    Max files to process per run (default 100; 0 = unlimited)
"""

import datetime
import hashlib
import json
import os
import re
import clr
import System

clr.AddReference("RevitAPI")
clr.AddReference("RevitServices")

import Autodesk.Revit.DB as DB
from Autodesk.Revit.DB import (
    BasicFileInfo,
    BuiltInParameter,
    CurveElement,
    DetachFromCentralOption,
    FamilyInstance,
    FilledRegion,
    FilteredElementCollector,
    Group,
    ImportInstance,
    IndependentTag,
    ModelPathUtils,
    OpenOptions,
    TextNote,
    View,
    ViewDrafting,
    ViewSheet,
    ViewType,
    WorksetConfiguration,
    WorksetConfigurationOption,
)
from RevitServices.Persistence import DocumentManager

source_folder = IN[0] if len(IN) > 0 and IN[0] else ""
output_folder = IN[1] if len(IN) > 1 and IN[1] else ""
skip_archive = bool(IN[2]) if len(IN) > 2 and IN[2] is not None else True
run_inventory = bool(IN[3]) if len(IN) > 3 else False
overwrite = bool(IN[4]) if len(IN) > 4 else False
try:
    max_files = int(IN[5]) if len(IN) > 5 and IN[5] is not None and str(IN[5]).strip() != "" else 100
except Exception:
    max_files = 100
if max_files < 0:
    max_files = 0

INVENTORY_FILENAME = "detail-inventory.json"
LOG_FILENAME = "_detail_inventory_log.txt"

SKIP_DIR_NAMES = set([
    "revit_temp",
    "thumbs",
    "ops",
    "locks",
    "_quarantine",
    ".git",
    "node_modules",
])

ARCHIVE_DIR_NAMES = set([
    "archive",
    "_archive",
    "old",
    "_old",
])

IMAGE_INSTANCE_CLS = getattr(DB, "ImageInstance", None)
WS_RE = re.compile(r"\s+")


def safe_str(val):
    try:
        return str(val).strip() if val is not None else ""
    except Exception:
        return ""


def _utc_now_iso():
    try:
        return datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception:
        return ""


def _norm_path(p):
    try:
        return os.path.normcase(os.path.abspath(p))
    except Exception:
        return ""


def _rel_key(base_root, full_src):
    try:
        rel = os.path.relpath(full_src, base_root)
    except Exception:
        rel = os.path.basename(full_src)
    return rel.replace("\\", "/")


def _sha256_file(file_path):
    try:
        h = hashlib.sha256()
        with open(file_path, "rb") as fp:
            while True:
                chunk = fp.read(1048576)
                if not chunk:
                    break
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        return ""


def _norm_text_for_hash(s):
    return WS_RE.sub(" ", safe_str(s).lower()).strip()


def _compute_view_content_hash(text_notes, tag_texts, detail_items, filled_regions, line_count):
    payload = {
        "t": sorted(set(_norm_text_for_hash(x) for x in text_notes if _norm_text_for_hash(x))),
        "g": sorted(set(_norm_text_for_hash(x) for x in tag_texts if _norm_text_for_hash(x))),
        "d": sorted(set(x.lower() for x in detail_items)),
        "f": sorted(set(x.lower() for x in filled_regions)),
        "l": int(line_count),
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


def _load_inventory(db_path, source_root):
    default_db = {
        "schemaVersion": 1,
        "sourceRoot": source_root,
        "updatedAt": _utc_now_iso(),
        "files": {},
    }
    if not os.path.exists(db_path):
        return default_db
    try:
        with open(db_path, "r") as fp:
            loaded = json.loads(fp.read())
        if isinstance(loaded, dict) and isinstance(loaded.get("files"), dict):
            return {
                "schemaVersion": 1,
                "sourceRoot": source_root or loaded.get("sourceRoot", ""),
                "updatedAt": _utc_now_iso(),
                "files": loaded["files"],
            }
    except Exception:
        pass
    return default_db


def _save_inventory(db_path, db_obj):
    try:
        db_obj["updatedAt"] = _utc_now_iso()
        payload = json.dumps(db_obj, indent=2, sort_keys=True)
        tmp_path = db_path + ".tmp"
        try:
            with open(tmp_path, "w") as fp:
                fp.write(payload)
            if os.path.exists(db_path):
                try:
                    os.remove(db_path)
                except Exception:
                    pass
            os.rename(tmp_path, db_path)
            return True
        except Exception:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except Exception:
                pass
            with open(db_path, "w") as fp:
                fp.write(payload)
            return True
    except Exception:
        return False


def _write_log(log_fp, msg):
    if log_fp is None:
        return
    try:
        log_fp.write(msg + "\n")
        log_fp.flush()
    except Exception:
        pass


def _on_dialog_box_showing(sender, args):
    try:
        args.OverrideResult(1)
    except Exception:
        pass


def _should_skip_dir(dir_name, skip_arch):
    low = dir_name.strip().lower()
    if low in SKIP_DIR_NAMES:
        return True
    if low.endswith("_backup"):
        return True
    if skip_arch and low in ARCHIVE_DIR_NAMES:
        return True
    return False


def _elem_name(elem):
    if elem is None:
        return ""
    try:
        nm = safe_str(DB.Element.Name.GetValue(elem))
        if nm:
            return nm
    except Exception:
        pass
    try:
        nm = safe_str(elem.Name)
        if nm:
            return nm
    except Exception:
        pass
    for bip in (BuiltInParameter.ALL_MODEL_TYPE_NAME, BuiltInParameter.SYMBOL_NAME_PARAM):
        try:
            p = elem.get_Parameter(bip)
            if p is not None:
                nm = safe_str(p.AsString())
                if nm:
                    return nm
        except Exception:
            pass
    return ""


def _extract_drafting_view_info(doc, view, view_to_sheets):
    view_name = _elem_name(view)
    view_type_name = ""
    try:
        vt = doc.GetElement(view.GetTypeId())
        view_type_name = _elem_name(vt)
    except Exception:
        pass

    scale = 0
    try:
        scale = int(view.Scale)
    except Exception:
        pass

    title_on_sheet = ""
    try:
        p = view.get_Parameter(BuiltInParameter.VIEW_DESCRIPTION)
        if p is not None:
            title_on_sheet = safe_str(p.AsString())
    except Exception:
        pass

    text_notes = []
    text_styles = set()
    try:
        for tn in FilteredElementCollector(doc, view.Id).OfClass(TextNote):
            txt = safe_str(tn.Text)
            if txt:
                text_notes.append(txt)
            try:
                tnt = doc.GetElement(tn.GetTypeId())
                nm = _elem_name(tnt)
                if nm:
                    text_styles.add(nm)
            except Exception:
                pass
    except Exception:
        pass

    tag_texts = []
    try:
        for tg in FilteredElementCollector(doc, view.Id).OfClass(IndependentTag):
            txt = safe_str(tg.TagText)
            if txt:
                tag_texts.append(txt)
    except Exception:
        pass

    filled_regions = set()
    try:
        for fr in FilteredElementCollector(doc, view.Id).OfClass(FilledRegion):
            try:
                frt = doc.GetElement(fr.GetTypeId())
                nm = _elem_name(frt)
                if nm:
                    filled_regions.add(nm)
            except Exception:
                pass
    except Exception:
        pass

    detail_items = set()
    try:
        for fi in FilteredElementCollector(doc, view.Id).OfClass(FamilyInstance):
            try:
                sym = fi.Symbol
                if sym is not None:
                    fam_name = safe_str(sym.FamilyName)
                    if not fam_name:
                        try:
                            fam_name = _elem_name(sym.Family)
                        except Exception:
                            fam_name = ""
                    typ_name = _elem_name(sym)
                    label = "{} : {}".format(fam_name, typ_name) if fam_name and typ_name else (fam_name or typ_name)
                    if label:
                        detail_items.add(label)
            except Exception:
                pass
    except Exception:
        pass

    line_count = 0
    line_styles = set()
    try:
        for ce in FilteredElementCollector(doc, view.Id).OfClass(CurveElement):
            line_count += 1
            try:
                ls = ce.LineStyle
                if ls is not None:
                    nm = safe_str(ls.Name)
                    if nm:
                        line_styles.add(nm)
            except Exception:
                pass
    except Exception:
        pass

    detail_group_count = 0
    try:
        detail_group_count = FilteredElementCollector(doc, view.Id).OfClass(Group).GetElementCount()
    except Exception:
        pass

    cad_import_count = 0
    try:
        cad_import_count = FilteredElementCollector(doc, view.Id).OfClass(ImportInstance).GetElementCount()
    except Exception:
        pass

    image_count = 0
    if IMAGE_INSTANCE_CLS is not None:
        try:
            image_count = FilteredElementCollector(doc, view.Id).OfClass(IMAGE_INSTANCE_CLS).GetElementCount()
        except Exception:
            pass

    element_count = 0
    try:
        element_count = FilteredElementCollector(doc, view.Id).WhereElementIsNotElementType().GetElementCount()
    except Exception:
        pass

    sorted_detail_items = sorted(detail_items)
    sorted_filled_regions = sorted(filled_regions)
    sorted_line_styles = sorted(line_styles)
    sorted_text_styles = sorted(text_styles)

    return {
        "viewName": view_name,
        "viewType": view_type_name,
        "scale": scale,
        "titleOnSheet": title_on_sheet,
        "sheets": view_to_sheets.get(str(view.Id), []),
        "elementCount": element_count,
        "lineCount": line_count,
        "detailGroupCount": detail_group_count,
        "cadImportCount": cad_import_count,
        "imageCount": image_count,
        "textNotes": text_notes,
        "tagTexts": tag_texts,
        "detailItems": sorted_detail_items,
        "filledRegions": sorted_filled_regions,
        "lineStyles": sorted_line_styles,
        "textStyles": sorted_text_styles,
        "contentHash": _compute_view_content_hash(
            text_notes, tag_texts, sorted_detail_items, sorted_filled_regions, line_count
        ),
    }


def inspect_rvt_file(app, file_path):
    file_size = 0
    try:
        file_size = os.path.getsize(file_path)
    except Exception:
        pass

    sha256 = _sha256_file(file_path)

    revit_version = ""
    is_workshared = False
    open_opts = OpenOptions()
    open_opts.Audit = False
    try:
        bfi = BasicFileInfo.Extract(file_path)
        if bfi is not None:
            revit_version = safe_str(bfi.Format)
            is_workshared = bool(bfi.IsWorkshared)
            if is_workshared:
                open_opts.DetachFromCentralOption = DetachFromCentralOption.DetachAndPreserveWorksets
                wc = WorksetConfiguration(WorksetConfigurationOption.CloseAllWorksets)
                open_opts.SetOpenWorksetsConfiguration(wc)
    except Exception:
        pass

    mp = ModelPathUtils.ConvertUserVisiblePathToModelPath(file_path)
    doc = app.OpenDocumentFile(mp, open_opts)
    try:
        all_views = [v for v in FilteredElementCollector(doc).OfClass(View) if not v.IsTemplate]
        drafting_views = [v for v in all_views if isinstance(v, ViewDrafting)]
        sheets = [v for v in all_views if isinstance(v, ViewSheet)]
        legends = [v for v in all_views if v.ViewType == ViewType.Legend]

        # Map each placed view ID -> list of sheet numbers
        view_to_sheets = {}
        for sh in sheets:
            sh_num = safe_str(sh.SheetNumber)
            try:
                for vid in sh.GetAllPlacedViews():
                    k = str(vid)
                    if k not in view_to_sheets:
                        view_to_sheets[k] = []
                    if sh_num and sh_num not in view_to_sheets[k]:
                        view_to_sheets[k].append(sh_num)
            except Exception:
                pass

        doc_cad_imports = 0
        try:
            doc_cad_imports = FilteredElementCollector(doc).OfClass(ImportInstance).GetElementCount()
        except Exception:
            pass

        extracted_views = []
        for dv in sorted(drafting_views, key=lambda x: safe_str(x.Name).lower()):
            try:
                extracted_views.append(_extract_drafting_view_info(doc, dv, view_to_sheets))
            except Exception as vex:
                extracted_views.append({
                    "viewName": safe_str(dv.Name),
                    "error": str(vex),
                })

        return {
            "fileName": os.path.basename(file_path),
            "fileSizeBytes": file_size,
            "sha256": sha256,
            "revitVersion": revit_version,
            "isWorkshared": is_workshared,
            "draftingViewCount": len(drafting_views),
            "sheetCount": len(sheets),
            "legendCount": len(legends),
            "docCadImportCount": doc_cad_imports,
            "draftingViews": extracted_views,
        }
    finally:
        try:
            doc.Close(False)
        except Exception:
            pass
        try:
            doc.Dispose()
        except Exception:
            pass


if not run_inventory:
    OUT = "Set IN[3] (Run Inventory) to True and click Run to build detail-inventory.json."
elif not source_folder or not os.path.isdir(source_folder):
    OUT = "Invalid Source Folder path in IN[0]: {}".format(source_folder)
else:
    uiapp = DocumentManager.Instance.CurrentUIApplication
    app = uiapp.Application
    active_doc_path = ""
    try:
        active_doc = DocumentManager.Instance.CurrentDBDocument
        if active_doc is not None and active_doc.PathName:
            active_doc_path = _norm_path(active_doc.PathName)
    except Exception:
        active_doc_path = ""

    out_dir = output_folder if output_folder else source_folder
    if not os.path.isdir(out_dir):
        os.makedirs(out_dir)

    db_path = os.path.join(out_dir, INVENTORY_FILENAME)
    inventory_db = _load_inventory(db_path, source_folder)
    files_map = inventory_db["files"]

    log_fp = None
    log_path = os.path.join(out_dir, LOG_FILENAME)
    try:
        log_fp = open(log_path, "w")
    except Exception:
        log_fp = None

    _write_log(log_fp, "UCLAssets Detail Inventory Started")
    _write_log(log_fp, "Source: {}".format(source_folder))
    _write_log(log_fp, "Inventory DB: {}".format(db_path))
    _write_log(log_fp, "Skip Archive Folders: {}".format(skip_archive))
    _write_log(log_fp, "Max Files Per Run: {}".format(max_files if max_files > 0 else "Unlimited"))

    candidates = []
    skipped_existing = 0
    skipped_active = 0

    for root, dirs, files in os.walk(source_folder):
        # Prune ignored directories in-place so os.walk doesn't descend into them
        dirs[:] = sorted([d for d in dirs if not _should_skip_dir(d, skip_archive)])
        for fname in sorted(files):
            low = fname.lower()
            if not low.endswith(".rvt"):
                continue
            # Skip Revit numbered backup files like Name.0001.rvt
            stem, _ = os.path.splitext(fname)
            if len(stem) > 5 and stem[-5] == "." and stem[-4:].isdigit():
                continue

            full_src = os.path.join(root, fname)
            if active_doc_path and _norm_path(full_src) == active_doc_path:
                skipped_active += 1
                _write_log(log_fp, "SKIP (active doc): {}".format(full_src))
                continue

            rel_key = _rel_key(source_folder, full_src)
            if (not overwrite) and (rel_key in files_map):
                skipped_existing += 1
                continue

            candidates.append((full_src, rel_key, fname))

    if max_files > 0 and len(candidates) > max_files:
        remaining = len(candidates) - max_files
        batch = candidates[:max_files]
    else:
        remaining = 0
        batch = candidates

    processed = 0
    total_views_found = 0
    errors = []
    dirty = False

    dialog_attached = False
    try:
        try:
            uiapp.DialogBoxShowing += _on_dialog_box_showing
            dialog_attached = True
        except Exception:
            dialog_attached = False

        for full_src, rel_key, fname in batch:
            processed += 1
            _write_log(log_fp, "START [{}/{}]: {}".format(processed, len(batch), rel_key))
            try:
                info = inspect_rvt_file(app, full_src)
                files_map[rel_key] = info
                dirty = True
                vc = info.get("draftingViewCount", 0)
                total_views_found += vc
                _write_log(log_fp, "OK ({} drafting views): {}".format(vc, rel_key))
            except Exception as ex:
                err_msg = "{}: {}".format(rel_key, str(ex))
                errors.append(err_msg)
                _write_log(log_fp, "ERR: {}".format(err_msg))

            if dirty and (processed % 10 == 0):
                if _save_inventory(db_path, inventory_db):
                    dirty = False

            if processed % 10 == 0:
                try:
                    System.GC.Collect()
                except Exception:
                    pass
    finally:
        if dialog_attached:
            try:
                uiapp.DialogBoxShowing -= _on_dialog_box_showing
            except Exception:
                pass
        if dirty or (not os.path.exists(db_path) and len(files_map) > 0):
            _save_inventory(db_path, inventory_db)
        _write_log(
            log_fp,
            "DONE: processed={}, views_in_batch={}, skipped_existing={}, remaining={}, total_inventoried={}, errors={}".format(
                processed, total_views_found, skipped_existing, remaining, len(files_map), len(errors)
            ),
        )
        if log_fp is not None:
            try:
                log_fp.close()
            except Exception:
                pass

    OUT = {
        "processed_in_batch": processed,
        "drafting_views_in_batch": total_views_found,
        "skipped_existing": skipped_existing,
        "remaining_unprocessed": remaining,
        "total_files_inventoried": len(files_map),
        "inventory_file": db_path,
        "log_file": log_path if log_fp is not None else "",
        "errors": errors,
    }
