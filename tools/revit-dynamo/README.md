# High-Resolution Revit Thumbnails & Deep Metadata via Dynamo (Zero Revit Add-In Required)

Revit files exported via API (such as Drafting View detail `.rvt` files) often do not write an embedded `RevitPreview4.0` thumbnail stream, and their drafting callouts are not readable without opening Revit.

This standalone Dynamo graph batch-exports crisp 1024px JPEG thumbnails (with a clean 5% white margin) **and** stores all deep-search metadata in **one consolidated `uclassets-metadata.json` file** at the root of your library/output folder — zero scattered per-file JSON sidecars, zero Revit add-in, and 100% non-destructive (source `.rvt`/`.rfa` files are opened read-only/detached, with worksets closed and modal Revit dialogs auto-dismissed, and closed without saving).

## What It Exports

1. **`<filename>.jpg`** — Crisp 1024px raster thumbnail with a 5% white border around tight linework (clean 3D Shaded view for `.rfa` families; primary Drafting View or Sheet for `.rvt` details).
2. **`uclassets-metadata.json`** *(single file at the library/output root)* — Consolidated deep-search & auto-tagging metadata database keyed by relative path:
   - **For `.rvt` drafting details:** Text notes / callouts, keynotes, filled regions, and detail items in the primary Drafting View.
   - **For `.rfa` families:** Revit Category, readable Host / Placement type (`Freestanding`, `Host-Based`, `Work Plane-Based`, etc.), stoplist-filtered Materials (excluding Revit system/phase materials), and nested families.
3. **`_uclassets_export_log.txt`** — Live, flushed progress log so you can follow progress per file while Revit runs.

> **Note:** UCLAssets automatically reads `uclassets-metadata.json` for nested `.rvt`/`.rfa` files during indexing or Stream syncing and **skips indexing `uclassets-metadata.json`, legacy `*.uclassets.json`, and `_uclassets_export_log.txt`** so helper files never clutter your Channels.

## How to Run

1. *(Revit 2023–2026)* Copy `UCLAssets_BatchThumbnails.dyn` to a local folder (or add its folder to Dynamo's **Trusted Locations**) so Dynamo does not show a hidden *"Do you trust this folder?"* prompt when opening from a network share.
2. Open **Revit** (2020–2026; Revit 2027 uses PythonNet3 — switch the Python node engine if prompted) → **Manage** tab → **Dynamo**.
3. Open `UCLAssets_BatchThumbnails.dyn`. The full `Export-UCLAssetsThumbnails.py` script is already embedded inside the Python node — no manual copy/paste required.
   - *(Alternative)* Create a **Python Script** node in a blank graph with 6 inputs (`IN[0]`–`IN[5]`) and paste `Export-UCLAssetsThumbnails.py` into it.
4. Set the input nodes:
   - **`IN[0]` (Source Library Folder):** Paste the folder path containing your `.rvt` / `.rfa` files (e.g., `\\Server\BIM\Details` or `C:\BIM\Details`).
   - **`IN[1]` (Optional Output Folder):** Leave blank `""` to write `<filename>.jpg` next to each Revit file and `uclassets-metadata.json` at `IN[0]` root (or specify an output folder).
   - **`IN[2]` (Pixel Width):** `1024` (default).
   - **`IN[3]` (Run Export):** Toggle to `True` when ready to run (Dynamo opens in **Manual** mode so nothing runs until you click **Run**).
   - **`IN[4]` (Overwrite Existing):** `False` (skips files that already have both a `.jpg` and an entry in `uclassets-metadata.json`) or `True` (regenerates all).
   - **`IN[5]` (Max Files Per Run):** `50` (default) to avoid Revit running out of memory on large libraries. Click **Run** again to automatically resume where the previous batch left off (`0` = process all in one run).
5. Click **Run** in Dynamo. Progress is saved to `uclassets-metadata.json` every 5 files so nothing is lost if Revit closes unexpectedly.
6. Re-index or sync your Channel in **UCLAssets** — all matching `.jpg` thumbnails and `uclassets-metadata.json` metadata entries are automatically ingested.
