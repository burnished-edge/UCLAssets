"""
UCLAssets — Category Working Container Consolidator (Dynamo Python Node)
Compatible with Autodesk Revit 2020 - 2027 (CPython3, PythonNet3, IronPython 2.7).

What it does:
  1. Reads a category consolidation manifest JSON (IN[0], e.g. pilot_04_partitions.json)
     and your Revit Library root folder (IN[1], e.g. D:\\Work\\Gensler\\Revit Library).
  2. Imports all listed Drafting Views (and their 2D detail geometry/annotations) from
     multi-view containers and (optionally) single-detail .rvt files into the CURRENTLY
     OPEN Revit 2026 document (your clean Working Container).
  3. Automatically skips views already imported into the active document (safe to resume
     or run in two passes: containers first with IN[2]=False, then single files with IN[2]=True).
  4. Suffixes each imported view with its source tag in parentheses, e.g. (SD-SEED), (LV), (US),
     so you always know where a view came from and similar titles sort side-by-side.
  5. Optionally creates numbered QA Review Sheets (QA-01, QA-02, ...) laying out all
     unplaced Drafting Views in a clean grid sorted alphabetically so likely duplicate
     variants appear right next to each other for fast visual triage.

Dynamo Node Inputs:
  IN[0] (string): Manifest JSON file path (e.g. ...\\manifests\\pilot_04_partitions.json)
  IN[1] (string): Library Root Folder (e.g. D:\\Work\\Gensler\\Revit Library)
  IN[2] (bool):   Include Single .rvt Files (US Details) (default True; False = containers only)
  IN[3] (bool):   Create QA Review Sheets (default True)
  IN[4] (bool):   Run Consolidation toggle (set True to execute)
  IN[5] (int):    Views Per QA Sheet (default 12 = 4 cols x 3 rows)
"""

import json
import math
import os
import re
import clr
import System
from System.Collections.Generic import List

clr.AddReference("RevitAPI")
clr.AddReference("RevitServices")

import Autodesk.Revit.DB as DB
from Autodesk.Revit.DB import (
    BasicFileInfo,
    BuiltInCategory,
    BuiltInParameter,
    CopyPasteOptions,
    DetachFromCentralOption,
    DuplicateTypeAction,
    ElementId,
    ElementTransformUtils,
    FamilySymbol,
    FilteredElementCollector,
    IDuplicateTypeNamesHandler,
    ModelPathUtils,
    OpenOptions,
    Sketch,
    SketchPlane,
    Transaction,
    Transform,
    View,
    ViewDrafting,
    Viewport,
    ViewSheet,
    WorksetConfiguration,
    WorksetConfigurationOption,
    XYZ,
)
from RevitServices.Persistence import DocumentManager

manifest_path = IN[0] if len(IN) > 0 and IN[0] else ""
library_root = IN[1] if len(IN) > 1 and IN[1] else ""
include_singles = bool(IN[2]) if len(IN) > 2 and IN[2] is not None else True
create_qa_sheets = bool(IN[3]) if len(IN) > 3 and IN[3] is not None else True
run_consolidate = bool(IN[4]) if len(IN) > 4 else False
try:
    views_per_sheet = int(IN[5]) if len(IN) > 5 and IN[5] else 12
except Exception:
    views_per_sheet = 12
if views_per_sheet < 1:
    views_per_sheet = 12

# Characters prohibited by Revit in View Names: \ : { } [ ] | ; < > ? ` ~
FORBIDDEN_VIEW_CHARS_RE = re.compile(r'[\\:{}\[\]|;<>?`~]+')
WS_RE = re.compile(r"\s+")


import uuid


class UseDestinationTypesHandler(IDuplicateTypeNamesHandler):
    __namespace__ = "UCLAssets_Consolidate_" + uuid.uuid4().hex[:8]

    def OnDuplicateTypeNamesFound(self, args):
        return DuplicateTypeAction.UseDestinationTypes


def _build_copy_options():
    opts = CopyPasteOptions()
    try:
        opts.SetDuplicateTypeNamesHandler(UseDestinationTypesHandler())
    except Exception:
        pass
    return opts


def safe_str(val):
    try:
        return str(val).strip() if val is not None else ""
    except Exception:
        return ""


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


def _sanitize_view_name(name):
    s = FORBIDDEN_VIEW_CHARS_RE.sub(" ", safe_str(name))
    s = WS_RE.sub(" ", s).strip()
    return s[:180] if len(s) > 180 else s


def _make_target_view_name(base_name, tag):
    clean = _sanitize_view_name(base_name)
    if tag:
        suffix = " ({})".format(_sanitize_view_name(tag))
        if not clean.lower().endswith(suffix.lower()):
            clean = clean + suffix
    return clean


def _unique_view_name(desired, existing_lower_set):
    if desired.lower() not in existing_lower_set:
        return desired
    idx = 2
    while True:
        cand = "{} {}".format(desired, idx)
        if cand.lower() not in existing_lower_set:
            return cand
        idx += 1


def _write_log(log_fp, msg):
    if log_fp is None:
        return
    try:
        log_fp.write(msg + "\n")
        log_fp.flush()
    except Exception:
        pass


def _open_readonly_doc(app, file_path):
    open_opts = OpenOptions()
    open_opts.Audit = False
    try:
        bfi = BasicFileInfo.Extract(file_path)
        if bfi is not None and bfi.IsWorkshared:
            open_opts.DetachFromCentralOption = DetachFromCentralOption.DetachAndPreserveWorksets
            wc = WorksetConfiguration(WorksetConfigurationOption.CloseAllWorksets)
            open_opts.SetOpenWorksetsConfiguration(wc)
    except Exception:
        pass
    mp = ModelPathUtils.ConvertUserVisiblePathToModelPath(file_path)
    return app.OpenDocumentFile(mp, open_opts)


def _collect_copyable_view_elements(src_doc, src_view):
    ids = List[ElementId]()
    view_id = src_view.Id
    for el in FilteredElementCollector(src_doc, view_id).WhereElementIsNotElementType():
        if el.Id == view_id:
            continue
        if isinstance(el, (View, Sketch, SketchPlane)):
            continue
        # Skip internal Revit elements without a category unless they are Groups
        try:
            if el.Category is None and not isinstance(el, DB.Group):
                continue
        except Exception:
            pass
        ids.Add(el.Id)
    return ids


def _copy_drafting_view(src_doc, src_view, dst_doc, desired_name, existing_lower_set, copy_opts):
    elem_ids = _collect_copyable_view_elements(src_doc, src_view)
    if elem_ids.Count == 0:
        return None, "Empty view (0 copyable elements)"

    final_name = _unique_view_name(desired_name, existing_lower_set)
    t = Transaction(dst_doc, "Import Detail: {}".format(final_name[:60]))
    t.Start()
    try:
        view_id_list = List[ElementId]()
        view_id_list.Add(src_view.Id)
        copied_views = ElementTransformUtils.CopyElements(src_doc, view_id_list, dst_doc, None, copy_opts)
        copied_list = list(copied_views) if copied_views is not None else []
        if len(copied_list) == 0:
            t.RollBack()
            return None, "Failed to copy Drafting View shell"

        dst_view = dst_doc.GetElement(copied_list[0])
        if dst_view is None:
            t.RollBack()
            return None, "Copied Drafting View was null"

        try:
            dst_view.Name = final_name
        except Exception:
            pass

        ElementTransformUtils.CopyElements(src_view, elem_ids, dst_view, Transform.Identity, copy_opts)
        t.Commit()
        existing_lower_set.add(_elem_name(dst_view).lower())
        return dst_view, "OK ({} elements)".format(elem_ids.Count)
    except Exception as ex:
        try:
            if t.HasStarted():
                t.RollBack()
        except Exception:
            pass
        return None, str(ex)


def _create_qa_sheets(dst_doc, per_sheet, log_fp):
    # Find all currently placed view IDs so we don't duplicate placements
    placed_ids = set()
    existing_sheet_nums = set()
    for sh in FilteredElementCollector(dst_doc).OfClass(ViewSheet):
        existing_sheet_nums.add(safe_str(sh.SheetNumber).lower())
        try:
            for vid in sh.GetAllPlacedViews():
                placed_ids.add(str(vid))
        except Exception:
            pass

    unplaced = []
    for dv in FilteredElementCollector(dst_doc).OfClass(ViewDrafting):
        if dv.IsTemplate:
            continue
        if str(dv.Id) in placed_ids:
            continue
        unplaced.append(dv)

    # Sort alphabetically by stripped title so duplicate variants sit side-by-side!
    def sort_key(v):
        nm = _elem_name(v)
        stripped = re.sub(r"^[A-Z]\d{4}\.[A-Z0-9._-]+\s*[-_]\s*", "", nm, flags=re.I)
        return stripped.lower()

    unplaced.sort(key=sort_key)
    if not unplaced:
        return 0, 0

    # Find a TitleBlock type (or use InvalidElementId if blank template has none)
    tb_id = ElementId.InvalidElementId
    for sym in FilteredElementCollector(dst_doc).OfCategory(BuiltInCategory.OST_TitleBlocks).OfClass(FamilySymbol):
        tb_id = sym.Id
        break

    cols = int(math.ceil(math.sqrt(float(per_sheet))))
    rows = int(math.ceil(float(per_sheet) / float(cols)))
    # Grid spacing in Revit internal feet (~30x42 sheet area: 0.75 ft X step, 0.70 ft Y step)
    step_x = 0.78
    step_y = 0.72
    origin_x = 0.45
    origin_y = 2.05

    sheets_created = 0
    views_placed = 0
    sheet_idx = 1

    t = Transaction(dst_doc, "Create QA Review Sheets")
    t.Start()
    try:
        for chunk_start in range(0, len(unplaced), per_sheet):
            chunk = unplaced[chunk_start : chunk_start + per_sheet]
            while "qa-{:02d}".format(sheet_idx) in existing_sheet_nums:
                sheet_idx += 1
            sh_num = "QA-{:02d}".format(sheet_idx)
            existing_sheet_nums.add(sh_num.lower())

            sheet = ViewSheet.Create(dst_doc, tb_id)
            sheet.SheetNumber = sh_num
            sheet.Name = "DETAIL QA REVIEW {:02d}".format(sheet_idx)
            sheets_created += 1

            for idx_in_sheet, dv in enumerate(chunk):
                r = idx_in_sheet // cols
                c = idx_in_sheet % cols
                pt = XYZ(origin_x + (c * step_x), origin_y - (r * step_y), 0.0)
                try:
                    if Viewport.CanAddViewToSheet(dst_doc, sheet.Id, dv.Id):
                        Viewport.Create(dst_doc, sheet.Id, dv.Id, pt)
                        views_placed += 1
                except Exception as pex:
                    _write_log(log_fp, "QA PLACE ERR ({}): {}".format(_elem_name(dv), str(pex)))
            sheet_idx += 1
        t.Commit()
    except Exception as sex:
        try:
            if t.HasStarted():
                t.RollBack()
        except Exception:
            pass
        _write_log(log_fp, "QA SHEET ERR: {}".format(str(sex)))
    return sheets_created, views_placed


if not run_consolidate:
    OUT = "Set IN[4] (Run Consolidation) to True and click Run to import category views into the active Revit document."
elif not manifest_path or not os.path.isfile(manifest_path):
    OUT = "Invalid Manifest JSON path in IN[0]: {}".format(manifest_path)
elif not library_root or not os.path.isdir(library_root):
    OUT = "Invalid Library Root Folder in IN[1]: {}".format(library_root)
else:
    dst_doc = DocumentManager.Instance.CurrentDBDocument
    uiapp = DocumentManager.Instance.CurrentUIApplication
    app = uiapp.Application

    if dst_doc is None or dst_doc.IsFamilyDocument:
        OUT = "Open a blank Revit Project (.rvt) as your target working container before running."
    else:
        with open(manifest_path, "r") as fp:
            manifest = json.loads(fp.read())

        log_path = os.path.join(os.path.dirname(manifest_path), "_consolidate_log.txt")
        log_fp = None
        try:
            log_fp = open(log_path, "w")
        except Exception:
            log_fp = None

        _write_log(log_fp, "UCLAssets Category Consolidation Started: {}".format(manifest.get("category", "")))
        _write_log(log_fp, "Manifest: {}".format(manifest_path))
        _write_log(log_fp, "Library Root: {}".format(library_root))

        existing_lower = set()
        for dv in FilteredElementCollector(dst_doc).OfClass(ViewDrafting):
            if not dv.IsTemplate:
                existing_lower.add(_elem_name(dv).lower())

        copy_opts = _build_copy_options()

        imported_count = 0
        skipped_existing = 0
        missing_files = []
        errors = []

        # 1. Process multi-view containers (opening each container ONLY ONCE)
        for entry in manifest.get("containers", []):
            rel_p = entry.get("relPath", "")
            full_p = os.path.normpath(os.path.join(library_root, rel_p.replace("/", os.sep)))
            if not os.path.isfile(full_p):
                missing_files.append(rel_p)
                _write_log(log_fp, "MISSING CONTAINER: {}".format(full_p))
                continue

            # Filter out views already present in dst_doc before even opening the container!
            pending_views = []
            for vspec in entry.get("views", []):
                desired = _make_target_view_name(vspec.get("viewName", ""), vspec.get("tag", ""))
                if desired.lower() in existing_lower:
                    skipped_existing += 1
                else:
                    pending_views.append((vspec, desired))

            if not pending_views:
                _write_log(log_fp, "SKIP CONTAINER (all views already imported): {}".format(rel_p))
                continue

            _write_log(log_fp, "OPEN CONTAINER ({} pending views): {}".format(len(pending_views), rel_p))
            src_doc = None
            try:
                src_doc = _open_readonly_doc(app, full_p)
                src_views_by_name = {}
                for dv in FilteredElementCollector(src_doc).OfClass(ViewDrafting):
                    if not dv.IsTemplate:
                        src_views_by_name[_elem_name(dv).lower()] = dv

                for vspec, desired in pending_views:
                    src_name = safe_str(vspec.get("viewName", ""))
                    src_view = src_views_by_name.get(src_name.lower())
                    if src_view is None:
                        errors.append("{} :: {} -> View not found".format(rel_p, src_name))
                        _write_log(log_fp, "  NOT FOUND: {}".format(src_name))
                        continue
                    dst_v, msg = _copy_drafting_view(src_doc, src_view, dst_doc, desired, existing_lower, copy_opts)
                    if dst_v is not None:
                        imported_count += 1
                        _write_log(log_fp, "  OK: {} -> {}".format(src_name, _elem_name(dst_v)))
                    else:
                        errors.append("{} :: {} -> {}".format(rel_p, src_name, msg))
                        _write_log(log_fp, "  ERR: {} -> {}".format(src_name, msg))
            except Exception as cex:
                errors.append("{} -> {}".format(rel_p, str(cex)))
                _write_log(log_fp, "CONTAINER ERR ({}): {}".format(rel_p, str(cex)))
            finally:
                if src_doc is not None:
                    try:
                        src_doc.Close(False)
                    except Exception:
                        pass
                    try:
                        src_doc.Dispose()
                    except Exception:
                        pass
                try:
                    System.GC.Collect()
                except Exception:
                    pass

        # 2. Optionally process single-detail .rvt files (e.g. US Details)
        if include_singles:
            singles = manifest.get("singleFiles", [])
            for idx_s, sitem in enumerate(singles, 1):
                rel_p = sitem.get("relPath", "")
                full_p = os.path.normpath(os.path.join(library_root, rel_p.replace("/", os.sep)))
                if not os.path.isfile(full_p):
                    missing_files.append(rel_p)
                    _write_log(log_fp, "MISSING SINGLE: {}".format(full_p))
                    continue

                hint_name = sitem.get("displayHint", "") or os.path.splitext(os.path.basename(full_p))[0]
                desired = _make_target_view_name(hint_name, sitem.get("tag", "US"))
                if desired.lower() in existing_lower:
                    skipped_existing += 1
                    continue

                src_doc = None
                try:
                    src_doc = _open_readonly_doc(app, full_p)
                    primary_dv = next(
                        (v for v in FilteredElementCollector(src_doc).OfClass(ViewDrafting) if not v.IsTemplate),
                        None,
                    )
                    if primary_dv is None:
                        errors.append("{} -> No Drafting View found".format(rel_p))
                        _write_log(log_fp, "SINGLE ERR (no drafting view): {}".format(rel_p))
                    else:
                        dst_v, msg = _copy_drafting_view(src_doc, primary_dv, dst_doc, desired, existing_lower, copy_opts)
                        if dst_v is not None:
                            imported_count += 1
                            _write_log(log_fp, "SINGLE OK [{}/{}]: {}".format(idx_s, len(singles), _elem_name(dst_v)))
                        else:
                            errors.append("{} -> {}".format(rel_p, msg))
                            _write_log(log_fp, "SINGLE ERR: {} -> {}".format(rel_p, msg))
                except Exception as sex:
                    errors.append("{} -> {}".format(rel_p, str(sex)))
                    _write_log(log_fp, "SINGLE EXC ({}): {}".format(rel_p, str(sex)))
                finally:
                    if src_doc is not None:
                        try:
                            src_doc.Close(False)
                        except Exception:
                            pass
                        try:
                            src_doc.Dispose()
                        except Exception:
                            pass
                    if idx_s % 10 == 0:
                        try:
                            System.GC.Collect()
                        except Exception:
                            pass

        # 3. Create Visual QA Review Sheets
        qa_sheets_created = 0
        qa_views_placed = 0
        if create_qa_sheets:
            qa_sheets_created, qa_views_placed = _create_qa_sheets(dst_doc, views_per_sheet, log_fp)

        _write_log(
            log_fp,
            "DONE: imported={}, skipped_existing={}, qa_sheets={}, qa_placed={}, missing={}, errors={}".format(
                imported_count, skipped_existing, qa_sheets_created, qa_views_placed, len(missing_files), len(errors)
            ),
        )
        if log_fp is not None:
            try:
                log_fp.close()
            except Exception:
                pass

        OUT = {
            "category": manifest.get("category", ""),
            "imported_views": imported_count,
            "skipped_already_in_doc": skipped_existing,
            "qa_sheets_created": qa_sheets_created,
            "qa_views_placed": qa_views_placed,
            "missing_source_files": missing_files,
            "error_count": len(errors),
            "errors": errors[:30],
            "log_file": log_path if log_fp is not None else "",
        }
