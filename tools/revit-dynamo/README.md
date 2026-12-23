# High-Resolution Revit Thumbnails & Deep Metadata via Dynamo (Zero Revit Add-In Required)

Revit files exported via API (such as Drafting View detail `.rvt` files) often do not write an embedded `RevitPreview4.0` thumbnail stream, and their drafting callouts are not readable without opening Revit.

This standalone Dynamo graph batch-exports **both** crisp 1024px JPEG thumbnails **and** deep search metadata sidecars **without installing any Revit add-in or admin installer** — 100% non-destructive (source `.rvt`/`.rfa` files are opened read-only/detached, with worksets closed and modal Revit dialogs auto-dismissed, and closed without saving).

## What It Exports

For every `.rvt` and `.rfa` file found under your source folder, the script writes two sidecar files alongside the original (or into your chosen output folder):

1. **`<filename>.jpg`** — Crisp 1024px raster thumbnail (clean 3D Shaded/Realistic view for `.rfa` families; primary Drafting View or Sheet for `.rvt` details).
2. **`<filename>.uclassets.json`** — Deep search & auto-tagging metadata sidecar:
   - **For `.rvt` drafting details:** Text notes / callouts, keynotes, filled regions, and detail items in the primary Drafting View.
   - **For `.rfa` families:** Revit Category, Host / Placement type (`Wall-Hosted`, `Ceiling-Hosted`, `Face-Based`, `Freestanding`), stoplist-filtered Materials, and nested families.

It also writes a live, flushed **`_uclassets_export_log.txt`** progress log in your output/source folder so you can follow progress per file while Revit runs.

> **Note:** UCLAssets automatically ingests `<filename>.uclassets.json` during indexing or Stream syncing and **hides `.uclassets.json` files from the asset grid** so they never clutter your Channels.

## How to Run

1. *(Revit 2023–2026)* Copy `UCLAssets_BatchThumbnails.dyn` to a local folder (or add its folder to Dynamo's **Trusted Locations**) so Dynamo does not show a hidden *"Do you trust this folder?"* prompt when opening from a network share.
2. Open **Revit** (2020–2026; Revit 2027 uses PythonNet3 — switch the Python node engine if prompted) → **Manage** tab → **Dynamo**.
3. Open `UCLAssets_BatchThumbnails.dyn`. The full `Export-UCLAssetsThumbnails.py` script is already embedded inside the Python node — no manual copy/paste required.
   - *(Alternative)* Create a **Python Script** node in a blank graph with 5 inputs (`IN[0]`–`IN[4]`) and paste `Export-UCLAssetsThumbnails.py` into it.
4. Set the input nodes:
   - **`IN[0]` (Source Library Folder):** Paste the folder path containing your `.rvt` / `.rfa` files (e.g., `\\Server\BIM\Details` or `C:\BIM\Details`).
   - **`IN[1]` (Optional Output Folder):** Leave blank `""` to write `<filename>.jpg` and `<filename>.uclassets.json` sidecars next to each Revit file (or specify an output folder).
   - **`IN[2]` (Pixel Width):** `1024` (default).
   - **`IN[3]` (Run Export):** Toggle to `True` when ready to run (Dynamo opens in **Manual** mode so nothing runs until you click **Run**).
   - **`IN[4]` (Overwrite Existing):** `False` (skips files that already have sidecars; only exports missing `.jpg` or `.uclassets.json`) or `True` (regenerates all).
5. Click **Run** in Dynamo. Source `.rvt`/`.rfa` files are opened read-only/detached, exported, and closed without saving. While running, check `_uclassets_export_log.txt` for live progress per file.
6. Re-index or sync your Channel in **UCLAssets** — all matching `.jpg` thumbnails and `.uclassets.json` metadata sidecars are automatically ingested into the shared catalog.
