"""
UCLAssets — Harvest-Grade Revit Thumbnail Batch Exporter (Dynamo Python Node)
Compatible with Autodesk Revit 2020 - 2026 (IronPython 2.7 & CPython3).

What it does (NON-DESTRUCTIVE to your Revit files):
  1. Recursively scans IN[0] (sourceFolder) for .rvt and .rfa files.
  2. Opens each file in memory without saving over the source file.
  3. For .rfa families: locates or creates a clean Front-Top-Right 3D View with
     Shaded/Realistic visual style and hides Reference Planes / Levels / Dimensions.
  4. For 2D Drafting Detail .rvt files (like exported details): picks the primary
     Drafting View (or Sheet).
  5. Exports a crisp raster JPEG (default 1024px wide) directly as `<filename>.jpg`
     alongside the source file (or into IN[1] outputFolder if specified).
     UCLAssets automatically detects these sidecar JPEGs on index/sync.

Dynamo Node Inputs:
  IN[0] (string): Source folder path containing .rvt / .rfa files
  IN[1] (string): Optional separate output folder (leave empty to save sidecar .jpg next to source file)
  IN[2] (int):    Pixel size (default 1024)
  IN[3] (bool):   Run toggle (set True to execute)
  IN[4] (bool):   Overwrite existing .jpg sidecars (default False)
"""

import json
import os
import clr
import System
from System.Collections.Generic import List

clr.AddReference('RevitAPI')
clr.AddReference('RevitServices')

from Autodesk.Revit.DB import (
    BasicFileInfo,
    BuiltInCategory,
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

MATERIAL_STOPLIST = set([
    "default", "by category", "generic", "material", "none", "varies", "tbd"
])


def safe_str(val):
    try:
        return str(val).strip() if val is not None else ""
    except Exception:
        return ""


def extract_sidecar_metadata(doc, view):
    data = {
        "schemaVersion": 1,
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
                data["hostType"] = safe_str(owner.FamilyPlacementType)
            except Exception:
                pass

        mats = []
        seen_mats = set()
        try:
            for m in FilteredElementCollector(doc).OfClass(Material):
                nm = safe_str(m.Name)
                low = nm.lower()
                if not nm or low in MATERIAL_STOPLIST or low.startswith("default "):
                    continue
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


def export_file_jpg_and_json(app, file_path, dest_jpg_path, dest_json_path, need_jpg=True, need_json=True):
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
            return False, "No exportable view found"

        json_ok = False
        if need_json:
            try:
                meta_obj = extract_sidecar_metadata(doc, view)
                with open(dest_json_path, 'w') as jf:
                    jf.write(json.dumps(meta_obj, indent=2))
                json_ok = True
            except Exception:
                pass

        if not need_jpg:
            if json_ok:
                return True, dest_json_path
            return False, "Failed to write .uclassets.json"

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
            return True, dest_jpg_path
        return False, "Revit did not emit a JPEG output"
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
    OUT = "Set IN[3] (Run Export) to True and click Run to export Harvest-grade JPEG thumbnails and .uclassets.json sidecars."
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

    log_dir = output_folder if output_folder else source_folder
    log_fp = None
    log_path = os.path.join(log_dir, "_uclassets_export_log.txt")
    try:
        if not os.path.isdir(log_dir):
            os.makedirs(log_dir)
        log_fp = open(log_path, 'w')
    except Exception:
        log_fp = None

    exported = []
    skipped = []
    errors = []
    processed = 0

    _write_log(log_fp, "UCLAssets Batch Export Started")
    _write_log(log_fp, "Source: {}".format(source_folder))
    _write_log(log_fp, "Output: {}".format(log_dir))

    dialog_attached = False
    try:
        try:
            uiapp.DialogBoxShowing += _on_dialog_box_showing
            dialog_attached = True
        except Exception:
            dialog_attached = False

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
                if not os.path.isdir(dest_dir):
                    os.makedirs(dest_dir)
                dest_jpg = os.path.join(dest_dir, stem + ".jpg")
                dest_json = os.path.join(dest_dir, stem + ".uclassets.json")

                need_jpg = overwrite or (not os.path.exists(dest_jpg))
                need_json = overwrite or (not os.path.exists(dest_json))
                if not need_jpg and not need_json:
                    skipped.append(fname)
                    continue

                processed += 1
                _write_log(log_fp, "START [{}]: {}".format(processed, full_src))
                try:
                    ok, msg = export_file_jpg_and_json(
                        app,
                        full_src,
                        dest_jpg,
                        dest_json,
                        need_jpg=need_jpg,
                        need_json=need_json,
                    )
                    if ok:
                        exported.append(msg)
                        _write_log(log_fp, "OK: {}".format(msg))
                    else:
                        errors.append("{}: {}".format(fname, msg))
                        _write_log(log_fp, "ERR: {} -> {}".format(fname, msg))
                except Exception as ex:
                    errors.append("{}: {}".format(fname, str(ex)))
                    _write_log(log_fp, "EXC: {} -> {}".format(fname, str(ex)))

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
        _write_log(
            log_fp,
            "DONE: exported={}, skipped={}, errors={}".format(
                len(exported), len(skipped), len(errors)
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
        "errors": errors,
        "log_file": log_path if log_fp is not None else "",
        "exported_files": exported,
    }
