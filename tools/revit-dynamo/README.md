# High-Resolution Revit Thumbnails & Deep Metadata via Dynamo (Zero Revit Add-In Required)

Revit files exported via API (such as Drafting View detail `.rvt` files) often do not write an embedded `RevitPreview4.0` thumbnail stream, and their drafting callouts are not readable without opening Revit.

This standalone Dynamo graph batch-exports **both** crisp 1024px JPEG thumbnails **and** deep search metadata sidecars **without installing any Revit add-in or admin installer** — 100% non-destructive (source `.rvt`/`.rfa` files are opened read-only and closed without saving).

## What It Exports

For every `.rvt` and `.rfa` file found under your source folder, the script writes two sidecar files alongside the original (or into your chosen output folder):

1. **`<filename>.jpg`** — Crisp 1024px raster thumbnail (clean 3D Shaded/Realistic view for `.rfa` families; primary Drafting View or Sheet for `.rvt` details).
2. **`<filename>.uclassets.json`** — Deep search & auto-tagging metadata sidecar:
   - **For `.rvt` drafting details:** Text notes / callouts, keynotes, filled regions, and detail items in the primary Drafting View.
   - **For `.rfa` families:** Revit Category, Host / Placement type (`Wall-Hosted`, `Ceiling-Hosted`, `Face-Based`, `Freestanding`), stoplist-filtered Materials, and nested families.

> **Note:** UCLAssets automatically ingests `<filename>.uclassets.json` during indexing or Stream syncing and **hides `.uclassets.json` files from the asset grid** so they never clutter your Channels.

## How to Run

1. Open **Revit** (2020–2026) → **Manage** tab → **Dynamo**.
2. Open `UCLAssets_BatchThumbnails.dyn` (or create a **Python Script** node with 5 inputs `IN[0]`–`IN[4]` and paste `Export-UCLAssetsThumbnails.py` into it).
3. Wire the inputs:
   - `IN[0]`: Source folder containing your `.rvt` / `.rfa` files (e.g., `\\Server\BIM\Details`)
   - `IN[1]`: Leave blank `""` to write `<filename>.jpg` and `<filename>.uclassets.json` right next to each Revit file (or specify an output folder)
   - `IN[2]`: `1024` (pixel width)
   - `IN[3]`: Toggle to `True` when ready to run
   - `IN[4]`: `False` (skip already-exported thumbnails) or `True` (regenerate all)
4. Click **Run** in Dynamo. Source `.rvt`/`.rfa` files are opened read-only and closed without saving.
5. Re-index or sync your Channel in **UCLAssets** — all matching `.jpg` thumbnails and `.uclassets.json` metadata sidecars are automatically ingested into the shared catalog.
