# Harvest-Grade Revit Thumbnails via Dynamo (Zero Revit Add-In Required)

Revit files exported via API (such as Drafting View detail `.rvt` files) often do not write an embedded `RevitPreview4.0` thumbnail stream.

To generate crisp, AVAIL-Harvest-grade 1024px JPEG thumbnails **without installing any Revit add-in or admin installer**:

1. Open **Revit** (2020–2026) → **Manage** tab → **Dynamo**.
2. Open `UCLAssets_BatchThumbnails.dyn` (or create a **Python Script** node with 5 inputs `IN[0]`–`IN[4]` and paste `Export-UCLAssetsThumbnails.py` into it).
3. Wire:
   - `IN[0]`: Source folder containing your `.rvt` / `.rfa` files (e.g., `\\Server\BIM\Details`)
   - `IN[1]`: Leave blank `""` to write `<filename>.jpg` sidecars right next to each Revit file (or specify a folder)
   - `IN[2]`: `1024` (pixel width)
   - `IN[3]`: Toggle to `True` when ready to run
   - `IN[4]`: `False` (skip already-exported thumbnails) or `True` (regenerate all)
4. Click **Run** in Dynamo. Source `.rvt`/`.rfa` files are opened read-only and closed without saving.
5. Re-index or sync your Channel in **UCLAssets** — all matching `.jpg` sidecars are automatically ingested and rasterized into the shared `thumbs/` cache.
