"""
UCLAssets — Harvest-Grade Revit Thumbnail & Metadata Batch Exporter (Dynamo Python Node)
Compatible with Autodesk Revit 2020 - 2027 (IronPython 2.7, CPython3, PythonNet3).

What it does (NON-DESTRUCTIVE to your Revit files):
  1. Recursively scans IN[0] (sourceFolder) for .rvt and .rfa files.
  2. Opens each file in memory (detached / worksets closed) without saving over the source file.
  3. For .rfa families: locates or creates a clean Front-Top-Right 3D View with
     Shaded visual style and hides Reference Planes / annotation clutter.
  4. For 2D Drafting Detail .rvt files: picks the primary Drafting View (or Sheet).
  5. Exports a crisp raster JPEG (default 1024px wide with a clean 5% white margin)
     directly as `<filename>.jpg` alongside the source file (or into IN[1] outputFolder).
  6. Stores all extracted metadata in ONE consolidated `uclassets-metadata.json` file
     at the library/output root (no scattered per-file JSON sidecars).
  7. Supports IN[5] (maxFilesPerRun, default 0 = all; .dyn sets 50) so very large
     libraries can be exported in safe chunks without running Revit out of memory.

Dynamo Node Inputs:
  IN[0] (string): Source folder path containing .rvt / .rfa files
  IN[1] (string): Optional separate output folder (leave empty for sidecar .jpg & root DB)
  IN[2] (int):    Pixel size (default 1024)
  IN[3] (bool):   Run toggle (set True to execute)
  IN[4] (bool):   Overwrite existing .jpg and metadata entries (default False)
  IN[5] (int):    Max files to process per run (default 0 = unlimited; recommend 50 for large libraries)
"""

import datetime
import json
import os
import clr
import System
from System.Collections.Generic import List

clr.AddReference('RevitAPI')
clr.AddReference('RevitServices')

from Autodesk.Revit.DB import (
    BasicFileInfo,
    CategoryType,
    DetachFromCentralOption,
    DisplayStyle,
    ElementId,
    ExportRange,
    FamilyInstance,
    FilledRegion,
    FilteredElementCollector,
    FitDirectionType,
    ImageExportOptions,
    ImageFileType,
    ImageResolution,
    IndependentTag,
    Material,
    ModelPathUtils,
    OpenOptions,
    TextNote,
    Transaction,
    View,
    View3D,
    ViewDrafting,
    ViewFamily,
    ViewFamilyType,
    ViewOrientation3D,
    ViewSheet,
    ViewType,
    WorksetConfiguration,
    WorksetConfigurationOption,
    XYZ,
    ZoomFitType,
)
from RevitServices.Persistence import DocumentManager

source_folder = IN[0] if len(IN) > 0 and IN[0] else ""
output_folder = IN[1] if len(IN) > 1 and IN[1] else ""
pixel_size = int(IN[2]) if len(IN) > 2 and IN[2] else 1024
run_export = bool(IN[3]) if len(IN) > 3 else False
overwrite = bool(IN[4]) if len(IN) > 4 else False
try:
    max_files = int(IN[5]) if len(IN) > 5 and IN[5] is not None and str(IN[5]).strip() != "" else 0
except Exception:
    max_files = 0
if max_files < 0:
    max_files = 0

MATERIAL_STOPLIST = set([
    "default",
    "by category",
    "generic",
    "material",
    "none",
    "varies",
    "tbd",
    "analytical panels",
    "analytical spaces",
    "analytical surfaces",
    "poche",
    "air",
])

PLACEMENT_TYPE_MAP = {
    "0": "Freestanding",
    "onelevelbased": "Freestanding",
    "1": "Host-Based",
    "onelevelbasedhosted": "Host-Based",
    "2": "Two-Level",
    "twolevelbased": "Two-Level",
    "twolevelsbased": "Two-Level",
    "3": "View-Based",
    "viewbased": "View-Based",
    "4": "Work Plane-Based",
    "workplanebased": "Work Plane-Based",
    "5": "Curve-Based",
    "curvebased": "Curve-Based",
    "6": "Detail (Curve-Based)",
    "curvebaseddetail": "Detail (Curve-Based)",
    "7": "Structural Curve",
    "curvedrivenstructural": "Structural Curve",
    "8": "Adaptive",
    "adaptive": "Adaptive",
}

METADATA_DB_FILENAME = "uclassets-metadata.json"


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


def _is_ignored_material(name):
    if not name:
        return True
    low = name.strip().lower()
    if not low or low in MATERIAL_STOPLIST:
        return True
    if low.startswith("default ") or low.startswith("phase -") or low.startswith("<"):
        return True
    return False


def _map_placement_type(raw_val):
    s = safe_str(raw_val)
    if not s:
        return ""
    key = s.lower()
    if key in PLACEMENT_TYPE_MAP:
        return PLACEMENT_TYPE_MAP[key]
    try:
        ikey = str(int(raw_val))
        if ikey in PLACEMENT_TYPE_MAP:
            return PLACEMENT_TYPE_MAP[ikey]
    except Exception:
        pass
    return s


def _rel_db_key(base_root, full_src):
    try:
        rel = os.path.relpath(full_src, base_root)
    except Exception:
        rel = os.path.basename(full_src)
    return rel.replace("\\", "/").lower()


def _load_metadata_db(db_path, source_root):
    default_db = {
        "schemaVersion": 2,
        "sourceRoot": source_root,
        "updatedAt": _utc_now_iso(),
        "entries": {},
    }
    if not os.path.exists(db_path):
        return default_db
    try:
        with open(db_path, "r") as fp:
            loaded = json.loads(fp.read())
        if isinstance(loaded, dict):
            entries = loaded.get("entries")
            if not isinstance(entries, dict):
                entries = {}
            return {
                "schemaVersion": 2,
                "sourceRoot": source_root or loaded.get("sourceRoot", ""),
                "updatedAt": _utc_now_iso(),
                "entries": entries,
            }
    except Exception:
        pass
    return default_db


def _save_metadata_db(db_path, db_obj):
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


def _pad_jpeg_white_margin(jpg_path, pad_ratio=0.05):
    try:
        clr.AddReference('System.Drawing')
        import System.Drawing as SD
        import System.Drawing.Imaging as SDI

        raw_bytes = System.IO.File.ReadAllBytes(jpg_path)
        ms = System.IO.MemoryStream(raw_bytes)
        try:
            src_bmp = SD.Bitmap(ms)
            try:
                w = src_bmp.Width
                h = src_bmp.Height
                if w <= 0 or h <= 0:
                    return
                pad = int(max(w, h) * pad_ratio)
                if pad < 8:
                    pad = 8
                new_w = w + (pad * 2)
                new_h = h + (pad * 2)
                dst_bmp = SD.Bitmap(new_w, new_h, SDI.PixelFormat.Format24bppRgb)
                try:
                    g = SD.Graphics.FromImage(dst_bmp)
                    try:
                        g.Clear(SD.Color.White)
                        g.InterpolationMode = SD.Drawing2D.InterpolationMode.HighQualityBicubic
                        g.DrawImage(src_bmp, pad, pad, w, h)
                    finally:
                        g.Dispose()

                    jpg_codec = None
                    for codec in SDI.ImageCodecInfo.GetImageEncoders():
                        if str(codec.MimeType).lower() == "image/jpeg":
                            jpg_codec = codec
                            break

                    tmp_jpg = jpg_path + ".pad.jpg"
                    if jpg_codec is not None:
                        ep = SDI.EncoderParameters(1)
                        ep.Param[0] = SDI.EncoderParameter(SDI.Encoder.Quality, System.Int64(90))
                        dst_bmp.Save(tmp_jpg, jpg_codec, ep)
                    else:
                        dst_bmp.Save(tmp_jpg, SDI.ImageFormat.Jpeg)

                    if os.path.exists(jpg_path):
                        os.remove(jpg_path)
                    os.rename(tmp_jpg, jpg_path)
                finally:
                    dst_bmp.Dispose()
            finally:
                src_bmp.Dispose()
        finally:
            ms.Dispose()
    except Exception:
        pass


def extract_sidecar_metadata(doc, view):
    data = {
        "schemaVersion": 2,
        "isFamily": bool(doc.IsFamilyDocument),
    }

    if doc.IsFamilyDocument:
        owner = doc.OwnerFamily
        if owner is not None:
            try:
                if owner.FamilyCategory is not None:
                    data["category"] = safe_str(owner.FamilyCategory.Name)
            except Exception:
                pass
            try:
                mapped_host = _map_placement_type(owner.FamilyPlacementType)
                if mapped_host:
                    data["hostType"] = mapped_host
            except Exception:
                pass

        mats = []
        seen_mats = set()
        try:
            for m in FilteredElementCollector(doc).OfClass(Material):
                nm = safe_str(m.Name)
                if _is_ignored_material(nm):
                    continue
                low = nm.lower()
                if low not in seen_mats:
                    seen_mats.add(low)
                    mats.append(nm)
        except Exception:
            pass
        data["materials"] = sorted(mats)

        nested = set()
        try:
            for fi in FilteredElementCollector(doc).OfClass(FamilyInstance):
                try:
                    sym = fi.Symbol
                    if sym is not None and sym.Family is not None:
                        fn = safe_str(sym.Family.Name)
                        if fn:
                            nested.add(fn)
                except Exception:
                    pass
        except Exception:
            pass
        data["nestedFamilies"] = sorted(nested)

        subcats = []
        try:
            owner_cat = owner.FamilyCategory if owner is not None else None
            if owner_cat is not None and owner_cat.SubCategories is not None:
                for sc in owner_cat.SubCategories:
                    scn = safe_str(sc.Name)
                    if scn:
                        subcats.append(scn)
        except Exception:
            pass
        data["subcategories"] = sorted(set(subcats))

        type_names = []
        try:
            fm = doc.FamilyManager
            if fm is not None and fm.Types is not None:
                for ft in fm.Types:
                    tn = safe_str(ft.Name)
                    if tn:
                        type_names.append(tn)
        except Exception:
            pass
        data["types"] = sorted(set(type_names))
    else:
        if view is not None:
            data["viewName"] = safe_str(view.Name)
            try:
                data["titleOnSheet"] = safe_str(view.Title)
            except Exception:
                pass

            text_notes = []
            try:
                for tn in FilteredElementCollector(doc, view.Id).OfClass(TextNote):
                    txt = safe_str(tn.Text)
                    if txt:
                        text_notes.append(txt)
            except Exception:
                pass
            data["textNotes"] = text_notes

            tag_texts = []
            try:
                for tg in FilteredElementCollector(doc, view.Id).OfClass(IndependentTag):
                    txt = safe_str(tg.TagText)
                    if txt:
                        tag_texts.append(txt)
            except Exception:
                pass
            data["tagTexts"] = tag_texts

            filled = set()
            try:
                for fr in FilteredElementCollector(doc, view.Id).OfClass(FilledRegion):
                    try:
                        fr_type = doc.GetElement(fr.GetTypeId())
                        if fr_type is not None:
                            nm = safe_str(fr_type.Name)
                            if nm:
                                filled.add(nm)
                    except Exception:
                        pass
            except Exception:
                pass
            data["filledRegions"] = sorted(filled)

            detail_items = set()
            try:
                for fi in FilteredElementCollector(doc, view.Id).OfClass(FamilyInstance):
                    try:
                        sym = fi.Symbol
                        if sym is not None:
                            fam_name = safe_str(sym.FamilyName)
                            typ_name = safe_str(sym.Name)
                            label = "{} : {}".format(fam_name, typ_name) if fam_name and typ_name else (fam_name or typ_name)
                            if label:
                                detail_items.add(label)
                    except Exception:
                        pass
            except Exception:
                pass
            data["detailItems"] = sorted(detail_items)

    return data


def pick_best_view(doc):
    views = list(FilteredElementCollector(doc).OfClass(View))
    non_templates = [v for v in views if not v.IsTemplate]

    if doc.IsFamilyDocument:
        # Prefer an existing 3D view, else create a clean Front-Top-Right 3D view in memory
        v3d = next((v for v in non_templates if isinstance(v, View3D)), None)
        if v3d is None:
            vft = next(
                (t for t in FilteredElementCollector(doc).OfClass(ViewFamilyType)
                 if t.ViewFamily == ViewFamily.ThreeDimensional),
                None,
            )
            if vft is not None:
                t = Transaction(doc, "UCLAssets Temp Preview View")
                t.Start()
                try:
                    v3d = View3D.CreateIsometric(doc, vft.Id)
                    eye = XYZ(0, 0, 0)
                    forward = XYZ(-1, -1, -1).Normalize()
                    up = XYZ(-1, -1, 2).Normalize()
                    v3d.SetOrientation(ViewOrientation3D(eye, up, forward))
                    v3d.DisplayStyle = DisplayStyle.Shading
                    # Hide reference planes & annotation clutter in family thumbnail
                    for cat in doc.Settings.Categories:
                        if cat.CategoryType == CategoryType.Annotation and v3d.CanCategoryBeHidden(cat.Id):
                            v3d.SetCategoryHidden(cat.Id, True)
                    t.Commit()
                except Exception:
                    t.RollBack()
                    v3d = None
        if v3d is not None:
            return v3d

    # For Drafting Detail .rvt exports (e.g. AVAIL Harvest / detail containers)
    drafting = next((v for v in non_templates if isinstance(v, ViewDrafting)), None)
    if drafting is not None:
        return drafting

    sheet = next((v for v in non_templates if isinstance(v, ViewSheet)), None)
    if sheet is not None:
        return sheet

    v3d_proj = next((v for v in non_templates if isinstance(v, View3D)), None)
    if v3d_proj is not None:
        return v3d_proj

    for v in non_templates:
        if v.ViewType in (ViewType.FloorPlan, ViewType.Section, ViewType.Detail, ViewType.Elevation):
            return v
    return None


def _on_dialog_box_showing(sender, args):
    try:
        args.OverrideResult(1)
    except Exception:
        pass


def _norm_path(p):
    try:
        return os.path.normcase(os.path.abspath(p))
    except Exception:
        return ""


def _write_log(log_fp, msg):
    if log_fp is None:
        return
    try:
        log_fp.write(msg + "\n")
        log_fp.flush()
    except Exception:
        pass


def export_file_jpg_and_meta(app, file_path, dest_jpg_path, need_jpg=True, need_meta=True):
    low = file_path.lower()
    if low.endswith('.rfa'):
        doc = app.OpenDocumentFile(file_path)
    else:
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
        doc = app.OpenDocumentFile(mp, open_opts)

    try:
        view = pick_best_view(doc)
        if view is None:
            return False, "No exportable view found", None

        meta_obj = None
        if need_meta:
            try:
                meta_obj = extract_sidecar_metadata(doc, view)
            except Exception:
                meta_obj = None

        if not need_jpg:
            if meta_obj is not None:
                return True, file_path, meta_obj
            return False, "Failed to extract metadata", None

        base_no_ext = os.path.splitext(dest_jpg_path)[0]
        opts = ImageExportOptions()
        opts.FilePath = base_no_ext
        opts.ExportRange = ExportRange.SetOfViews
        ids = List[ElementId]()
        ids.Add(view.Id)
        opts.SetViewsAndSheets(ids)
        opts.HLRandWFViewsFileType = ImageFileType.JPEGLossless
        opts.ShadowViewsFileType = ImageFileType.JPEGLossless
        opts.ImageResolution = ImageResolution.DPI_150
        opts.ZoomType = ZoomFitType.FitToPage
        opts.FitDirection = FitDirectionType.Horizontal
        opts.PixelSize = pixel_size

        # Revit appends " - View Type - View Name" to SetOfViews exports; normalize filename afterwards
        parent_dir = os.path.dirname(base_no_ext)
        before = set(os.listdir(parent_dir))
        doc.ExportImage(opts)
        after = set(os.listdir(parent_dir))
        created = [f for f in (after - before) if f.lower().endswith('.jpg') or f.lower().endswith('.jpeg')]

        if created:
            src_out = os.path.join(parent_dir, created[0])
            if os.path.exists(dest_jpg_path):
                os.remove(dest_jpg_path)
            os.rename(src_out, dest_jpg_path)
            # Add a clean 5% white margin around tightly cropped Revit linework
            _pad_jpeg_white_margin(dest_jpg_path, 0.05)
            return True, dest_jpg_path, meta_obj
        return False, "Revit did not emit a JPEG output", meta_obj
    finally:
        # Close WITHOUT saving and dispose so source files remain untouched and memory stays bounded
        try:
            doc.Close(False)
        except Exception:
            pass
        try:
            doc.Dispose()
        except Exception:
            pass


if not run_export:
    OUT = "Set IN[3] (Run Export) to True and click Run to export JPEG thumbnails and update uclassets-metadata.json."
elif not source_folder or not os.path.isdir(source_folder):
    OUT = "Invalid Source Library Folder path in IN[0]: {}".format(source_folder)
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

    db_dir = output_folder if output_folder else source_folder
    if not os.path.isdir(db_dir):
        os.makedirs(db_dir)
    db_path = os.path.join(db_dir, METADATA_DB_FILENAME)
    metadata_db = _load_metadata_db(db_path, source_folder)
    db_entries = metadata_db["entries"]

    log_fp = None
    log_path = os.path.join(db_dir, "_uclassets_export_log.txt")
    try:
        log_fp = open(log_path, 'w')
    except Exception:
        log_fp = None

    exported = []
    skipped = []
    errors = []
    processed = 0
    remaining_unprocessed = 0
    db_dirty = False

    _write_log(log_fp, "UCLAssets Batch Export Started")
    _write_log(log_fp, "Source: {}".format(source_folder))
    _write_log(log_fp, "Output / DB dir: {}".format(db_dir))
    _write_log(log_fp, "Metadata DB: {}".format(db_path))
    _write_log(log_fp, "Max files per run: {}".format(max_files if max_files > 0 else "Unlimited"))

    candidates = []
    for root, _, files in os.walk(source_folder):
        for fname in sorted(files):
            low = fname.lower()
            if not (low.endswith('.rvt') or low.endswith('.rfa')):
                continue
            # Skip Revit numbered backup files like Name.0001.rvt
            stem, _ = os.path.splitext(fname)
            if len(stem) > 5 and stem[-5] == '.' and stem[-4:].isdigit():
                continue

            full_src = os.path.join(root, fname)
            if active_doc_path and _norm_path(full_src) == active_doc_path:
                skipped.append("{} (currently open in Revit)".format(fname))
                _write_log(log_fp, "SKIP (active doc): {}".format(full_src))
                continue

            dest_dir = output_folder if output_folder else root
            dest_jpg = os.path.join(dest_dir, stem + ".jpg")
            rel_key = _rel_db_key(source_folder, full_src)

            need_jpg = overwrite or (not os.path.exists(dest_jpg))
            need_meta = overwrite or (rel_key not in db_entries)
            if not need_jpg and not need_meta:
                skipped.append(fname)
                continue

            candidates.append((full_src, fname, dest_dir, dest_jpg, rel_key, need_jpg, need_meta))

    if max_files > 0 and len(candidates) > max_files:
        remaining_unprocessed = len(candidates) - max_files
        batch = candidates[:max_files]
    else:
        batch = candidates

    dialog_attached = False
    try:
        try:
            uiapp.DialogBoxShowing += _on_dialog_box_showing
            dialog_attached = True
        except Exception:
            dialog_attached = False

        for full_src, fname, dest_dir, dest_jpg, rel_key, need_jpg, need_meta in batch:
            if not os.path.isdir(dest_dir):
                os.makedirs(dest_dir)

            processed += 1
            _write_log(log_fp, "START [{}/{}]: {}".format(processed, len(batch), full_src))
            try:
                ok, msg, meta_obj = export_file_jpg_and_meta(
                    app,
                    full_src,
                    dest_jpg,
                    need_jpg=need_jpg,
                    need_meta=need_meta,
                )
                if meta_obj is not None:
                    db_entries[rel_key] = meta_obj
                    db_dirty = True
                if ok:
                    exported.append(msg)
                    _write_log(log_fp, "OK: {}".format(msg))
                else:
                    errors.append("{}: {}".format(fname, msg))
                    _write_log(log_fp, "ERR: {} -> {}".format(fname, msg))
            except Exception as ex:
                errors.append("{}: {}".format(fname, str(ex)))
                _write_log(log_fp, "EXC: {} -> {}".format(fname, str(ex)))

            if db_dirty and (processed % 5 == 0):
                if _save_metadata_db(db_path, metadata_db):
                    db_dirty = False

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
        if db_dirty or (not os.path.exists(db_path) and len(db_entries) > 0):
            _save_metadata_db(db_path, metadata_db)
        _write_log(
            log_fp,
            "DONE: exported={}, skipped={}, errors={}, remaining_unprocessed={}, db_entries={}".format(
                len(exported), len(skipped), len(errors), remaining_unprocessed, len(db_entries)
            ),
        )
        if log_fp is not None:
            try:
                log_fp.close()
            except Exception:
                pass

    OUT = {
        "exported_count": len(exported),
        "skipped_existing": len(skipped),
        "remaining_unprocessed": remaining_unprocessed,
        "db_entry_count": len(db_entries),
        "metadata_db_file": db_path,
        "errors": errors,
        "log_file": log_path if log_fp is not None else "",
        "exported_files": exported,
    }
