# Team Setup & Library Administration Guide

This guide is for **BIM Managers, Project Architects, and Team Leads** who are deploying UCLAssets onto a shared network server, organizing Channels, curating tags, generating high-resolution Revit thumbnails, and maintaining the shared catalog.

---

## 1. How Multi-User Shared Storage Works (No Database Server Needed)

Unlike traditional SQLite-based tools that corrupt when multiple people open the same file on a Windows network share (SMB/UNC), UCLAssets uses a **conflict-free append-only architecture** inside your Shared Catalog folder (e.g., `\\Server\BIM-Library\.uclassets`):

```text
\\Server\BIM-Library\.uclassets\
├── snapshot.json          # Compacted full catalog state
├── ops\                   # Small timestamped edit files (one per team action)
└── thumbs\                # Content-addressed JPEG thumbnails (<sha256>.jpg)
```

- **Simultaneous multi-user safe:** Dozens of teammates can browse, tag, comment, and build Palettes at the same time with zero file-lock corruption.
- **Read-Only permission support:** Give your BIM team Read & Write NTFS permissions to `.uclassets`, and give general staff Read-Only permissions if desired — Read-Only users can still search, preview, use the Drag Tray, export PDFs, and maintain their own **Personal Palettes**.
- **Non-destructive:** UCLAssets **never** moves, renames, or deletes your source `.rvt`, `.rfa`, `.dwg`, or `.pdf` files (the only operations that write to source folders are explicitly confirmed actions inside the PAT Hatch Manager: *Save in Place*, *Save as Copy*, and *Split*).

---

## 2. Deploying UCLAssets to a Shared Network Drive

### Step 1: Build the Clean Windows Team Package
From a developer machine with Node.js 22+:
```bash
npm install
npm run docs:pdf      # Rebuilds Quick Start & User Manual PDFs
npm run package:win   # Creates clean end-user bundle at dist/UCLAssets-Windows/
```
*(Alternatively, you can copy the entire repository directly to the shared drive — both layouts work seamlessly.)*

### Step 2: Copy to Your Project / BIM Server
Copy the contents of `dist/UCLAssets-Windows/` to a shared network location every teammate can read, such as:
```text
\\Server01\BIM-Tools\UCLAssets\
├── Install-UCLAssets-Shortcut.cmd
├── UCLAssets.vbs
├── UCLAssets.cmd
├── uclassets.config.example.json
├── UCLAssets-Quick-Start.pdf
├── UCLAssets-User-Manual.pdf
├── README-Windows.txt
└── app\
```

### Step 3: Pre-Seed the Shared Catalog Path (Recommended)
So teammates connect automatically on first launch without typing a network path:
1. In the **root `UCLAssets` folder** (right next to `UCLAssets.vbs`), copy `uclassets.config.example.json` to **`uclassets.config.json`**.
2. Edit `uclassets.config.json` with your shared catalog folder path (remember to double the backslashes `\\` in JSON):
   ```json
   {
     "sharedCatalogPath": "\\\\Server01\\BIM-Library\\.uclassets"
   }
   ```
3. Make sure you have created/initialized that catalog folder once (launch UCLAssets → **Create New Catalog** → select `\\Server01\BIM-Library\.uclassets`).

### Step 4: Roll Out to Your Team
Have each teammate browse to `\\Server01\BIM-Tools\UCLAssets\` and double-click **`Install-UCLAssets-Shortcut.cmd`** once.
- Requires **zero admin rights** and creates branded **UCLAssets** Desktop and Start Menu shortcuts.
- Whenever you push a new version of UCLAssets into `\\Server01\BIM-Tools\UCLAssets\`, every teammate automatically runs the updated version on their next launch (no re-installing shortcuts required).

---

## 3. Organizing Channels & Channel Groups

- **Channel Groups:** On **Home**, click **Channel Groups** to create top-level tabs such as `Revit`, `AutoCAD`, `Details`, `Standards`, or `Materials`. A Channel can belong to one or more groups.
- **Creating a Channel:** Click **New Channel** on Home. Give it a clear title, short description (e.g., Revit version policy), pick an accent color or upload a custom 16:9 cover image, assign Channel Groups, and optionally pick a **Folder to Index Immediately**.

---

## 4. Indexing Folders & Auto-Tagging

![BIM Admin Tools: Left — Index Folder modal with (1) UNC paths, (2) Folder Depth Key Mapping, (3) live subfolder progress; Right — Broken Paths Monitor with (4) Verify All Paths, (5) Bulk Find & Replace, (6) live Found/Missing disk check](images/ui-admin-tools.svg)

Inside any Channel, click **Index Folder** to scan one or more local or UNC folders *(1)* and **all nested subfolders** *(3)* in place:

> **Best Practice — Always Use UNC Paths (`\\Server\Share\...`) Instead of Mapped Drive Letters (`Z:\...`):**  
> Different workstations often map the same server to different drive letters (`Z:\` vs. `S:\`). Indexing with `\\Server\BIM_Library\...` guarantees every teammate's **Open**, **Reveal**, and **Drag Tray** buttons resolve to the exact same file.

### Indexing Options
- **Include Patterns (optional):** Leave blank to index all files, or restrict to specific types (e.g., `*.rvt, *.rfa, *.dwg, *.pdf`). Revit backup files (`.0001.rvt`, `.0002.rfa`), Office temp files (`~$*`), and `Thumbs.db` are skipped automatically.
- **Exclude Patterns (optional):** Skip folders or files such as `*Archive*, *.bak, *Old*`.
- **Folder Hierarchy Auto-Tagging:**
  - **Store folder segments under `"Folder"` tag** — Adds each subfolder name under a `Folder` tag.
  - **Map folder depth levels to custom Tag Keys** — Maps nested folders automatically to structured tags! For example, if your folders are `Architecture \ Doors \ Interior`, setting `Discipline, Category, Subcategory` auto-tags every file with `Discipline: Architecture`, `Category: Doors`, and `Subcategory: Interior`.
  - **Do not generate folder tags** — Skips folder-based tags.
- **Additional Static Tags:** Apply shared tags to every indexed file (e.g., `Library: UCLA Campus Standards, Unit: Imperial`).
- **Skip duplicate file paths:** Checked by default so re-scanning a folder safely adds only new files.

### Automatic Compatibility Metadata
During indexing, UCLAssets automatically reads headers inside your files (without launching Revit or AutoCAD) and creates auto-tags:
- **Revit (`.rvt`, `.rfa`, `.rte`, `.rft`):** `Revit Version`, `Revit Build`, `Revit Family`, `Revit Type`, `Sheet Number`, `Detail Number`, `Classification`, `Worksharing`.
- **AutoCAD (`.dwg`, `.dxf`):** `AutoCAD Version` (`R11`–`2018+`).
- **SketchUp (`.skp`) & Rhino (`.3dm`):** Software version.
- **Hatch Patterns (`.pat`, `.bhx`):** `Pattern Type` (`Drafting` / `Model`), `Pattern Units` (`Imperial (in)` / `Metric (mm)`), `Multi-Pattern`.
- **Photoshop (`.psd`, `.psb`), DWF/DWFX, RPC, 3ds Max (`.max`), MicroStation (`.dgn`, `.cel`), Office (`.docx`, `.xlsx`, `.pptx`), & `.url` shortcuts:** Embedded thumbnails and format metadata.

### Per-Channel Auto-Tag Profiles
Every Channel has an **Auto-Tag Profile** under **Channel Tools → Auto-Tag** so taxonomy rules match the type of content in that Channel and avoid false positives (for example, an electrical *"Plaster Ring"* family will not be tagged as a plaster finish, and multi-page PDF specs only tag from Page 1):

| Profile | Best For | What Rules Run |
|---|---|---|
| **General / Auto-Detect** | Mixed libraries | Automatically picks the right rule scope per file extension (`.rfa` → families, `.rvt`/`.dwg`/`.dxf` → details, `.pdf`/Office → documents, `.pat`/`.bhx` → materials). |
| **Details & Assemblies** | Drafting views, CAD details | `Material / Finish`, `System`, `Condition` (including `Material Transition`), `Manufacturer`, and `Attributes`. |
| **Families & Products** | Revit `.rfa` libraries | Prioritizes Revit `Category`, `Manufacturer`, stoplist-filtered `Material / Finish`, `Host / Placement`, and `Attributes`. Skips detail-only System/Condition rules. |
| **Materials & Hatches** | `.pat`, `.bhx`, textures | `Material / Finish` and `Manufacturer` rules only. |
| **Documents & Cut Sheets** | PDF specs, cut sheets, Office docs | `Manufacturer`, `System`, and `Material / Finish` strictly on filename, folder, and **Page 1** (`<= 2,000` chars). |
| **Off** | Reference or archive channels | Disables taxonomy auto-tagging (still keeps basic file type and software version metadata). |

### Customizing Your Firm's AEC Taxonomy & Vendor Dictionary
UCLAssets ships with a built-in AEC dictionary covering common materials, building systems, detail conditions, manufacturers, ignore phrases, and search synonyms. To tailor it to your firm:
1. Go to **Settings → AEC Auto-Tag Taxonomy** (or open `<catalogPath>/aec-taxonomy.json` directly in any text editor).
2. Add firm-specific abbreviations, custom material aliases, `excludePhrases` (terms that should never trigger a material tag), `ignorePhrases` (like `REFER TO`, `BY OTHERS`, `N.I.C.`), and new vendor or product-line mappings.
3. Click **Save Taxonomy** — the shared `<catalogPath>/aec-taxonomy.json` override immediately syncs to your entire team (and you can click **Reset to Default** anytime to restore the bundled dictionary).

### Re-Running Auto-Tagging & Reviewing Unclassified Items
- **After editing `aec-taxonomy.json`:** Open any Channel → **Channel Tools → Auto-Tag** → click **Re-run Auto-Tagging** to re-classify all items in the Channel with your updated rules.
- **Scanning PDF / OCR text:** In the same panel, click **Scan PDF / OCR Text** to extract searchable callout text from PDFs and sidecar images (using Windows built-in OCR on Windows 10/11).
- **Weekly 2-minute vendor CAD cleanup:** Filter a Channel by **`Needs Classification`**, bulk-tag any unknown vendor or product line, and add that vendor to `aec-taxonomy.json` so all future downloads tag automatically.
- **Suppressed-tag memory:** Any auto-applied tag that a user manually deletes is recorded as suppressed on that item — neither **Re-run Auto-Tagging** nor **Stream Watchers** will ever resurrect a deliberately removed tag.

---

## 5. Automating Updates with Stream Watchers

Instead of manually re-indexing folders when teammates add new families or details, configure **Stream Watchers** (left sidebar → **Stream Watchers**):
1. Click **New Stream Rule**.
2. Name the rule, select the **Target Channel**, and choose the **Root Folder Path** (use a UNC path for team shares).
3. Optionally configure **File Types to Include** (leave blank for all files), **Exclude Patterns**, and **Folder Auto-Tagging** (including Depth Key Mapping).
4. Keep **Sync folder & subfolders immediately after saving** checked and click **Save Rule**.

- **How it runs:** Active Stream Watchers sync automatically every 60 seconds while UCLAssets is open in Read & Write mode, or on demand via **Sync Now**.
- **Safe deletion handling:** If a file is moved or deleted from the watched folder, UCLAssets flags it as **Missing / Broken** instead of erasing its tags, comments, or Related Content links.
- Use **Edit**, **Pause / Enable**, or the trash icon on any rule row to maintain watchers over time.

---

## 6. Curating Visual Navigation (Key Cards) & Filter Order

Open any Channel and click **Channel Tools** (top-right):

### Key Cards Tab
Key Cards create a visual, clickable category menu at the top of a Channel (great for beginners who prefer browsing visually over typing search terms):
1. Toggle **Enabled** and choose **Grid Layout** (16:9 cards) or **Banner Layout** (compact horizontal strip).
2. Check one or more **Active Drill-Down Keys** in the order you want users to drill down (e.g., Level 1: `Discipline`, Level 2: `Category`).
3. Under **Customize Value Card Style**, pick any key/value pair to assign a custom background color or upload custom 16:9 cover artwork.

### Filters Tab
Reorder tag keys with **↑ / ↓** so the most useful filters (like `Category`, `Revit Version`, `File Type`) appear first in the filter bar, and click the **Eye** icon to hide noisy keys from the filter bar without deleting the underlying tags.

---

## 7. Bulk Tagging in Excel: Tag IO vs. Tag Import

Inside **Channel Tools**, two complementary tools let you manage tags across hundreds of files in seconds:

### Tag IO (Round-Trip Editing in Excel)
*Use this when you want to clean up, add, or reorganize tags for an existing Channel.*
1. Click **Export Channel `.TSV`** (tab-separated file that opens cleanly in Excel or Google Sheets).
2. Columns A–C are `Id`, `Filepath`, and `Name` (do not alter `Id`). Each remaining column is a Tag Key. Separate multiple values in one cell with a pipe `|` (for example: `Exterior|Roof`).
3. Add new columns to create brand-new Tag Keys. Save as **Tab-Delimited Text (`.tsv` or `.txt`)**.
4. Click **Import Edited `.TSV`** in UCLAssets, review the **Tag IO Diff Preview** (`+added` / `-removed`), and click **Apply Changes**.

### Tag Import (Filename-Based Migration)
*Use this when upgrading a library (e.g., copying tags from a `Revit 2024` Channel into a new `Revit 2025` Channel) or importing tags from a legacy CSV/TSV spreadsheet.*
1. Choose **Another Channel** or **CSV / TSV File (with Filename column)**.
2. Choose Merge Mode:
   - **Append** — Keeps existing tags and adds matched tags.
   - **Purge & Replace** — Overwrites existing tags on matched filenames.
3. Click **Preview Filename Matches**, check matched vs. unmatched counts, and click **Apply**.

---

## 8. High-Resolution Revit Thumbnails (Optional Dynamo Script)

UCLAssets automatically runs a **4-Tier Thumbnail Pipeline**:
1. **Sidecar match** — Any `.jpg`, `.png`, `.tif`, `.bmp`, `.webp`, or `.pdf` with the exact same filename sitting next to the file (or in a `Thumbnails\` / `.thumbs\` subfolder).
2. **Embedded preview** — Built-in previews inside `.rvt`/`.rfa`, `.dwg`/`.dxf`, `.skp`, `.3dm`, `.psd`, `.dwf`, `.pat`/`.bhx`, `.max`, `.dgn`, `.rpc`, and Office files.
3. **PDF Page 1 rendering** — Rendered offline automatically for `.pdf` files and PDF sidecars.
4. **Metadata preview card** — Clean fallback card (and users can paste a screenshot with `Ctrl+V` or drop an image onto any card).

Some Revit Drafting View `.rvt` files exported via API do **not** include an embedded preview. To batch-generate **both** crisp 1024px `<filename>.jpg` thumbnails **and** `<filename>.uclassets.json` deep metadata sidecars **without installing any Revit add-in**:
1. Open **Revit (2020–2026)** → **Manage** tab → **Dynamo**.
2. Open `tools/revit-dynamo/UCLAssets_BatchThumbnails.dyn` (located under `app\tools\revit-dynamo\` in the Windows team package).
3. Configure the inputs:
   - `IN[0]`: Source folder containing your `.rvt` / `.rfa` files (e.g., `\\Server\BIM\Details`)
   - `IN[1]`: Leave blank `""` to write `<filename>.jpg` and `<filename>.uclassets.json` right next to each Revit file
   - `IN[2]`: `1024` (image width in pixels)
   - `IN[3]`: Set to `True` to run
   - `IN[4]`: `False` (skip existing thumbnails) or `True` (regenerate all)
4. Click **Run** in Dynamo. Source files are opened read-only and closed without saving (100% non-destructive).
   - For `.rvt` drafting details, `<filename>.uclassets.json` captures **text notes, keynotes, filled regions, and detail items**.
   - For `.rfa` families, it captures **category, host/placement type, materials, and nested families**.
5. Re-index or sync the Channel in UCLAssets — all new `.jpg` thumbnails and `.uclassets.json` metadata sidecars are automatically ingested (and `.uclassets.json` files are hidden from the asset grid automatically).

---

## 9. Maintaining Paths, Compaction & Backups

### Repairing Broken Paths After a Server Migration
Go to **Broken Paths** in the left sidebar:
1. Click **Verify All Paths Now** to check every indexed file on disk.
2. Under **Bulk Find & Replace Path**, enter the old prefix (e.g., `Z:\BIM_Lib\` or click **Copy Prefix to Find** on any row) and the new UNC prefix (e.g., `\\Server02\BIM_Lib\`).
3. Click **Preview Replacements** — UCLAssets checks every new path live on disk (`Found` vs. `Missing`) before changing anything.
4. Click **Apply** to repair all matching items while preserving 100% of their tags, thumbnails, comments, and Palette links.

### Delta Log Compaction & JSON Backups (`Settings`)
- **Compact Delta Log Now:** UCLAssets automatically compacts `ops/*.json` into `snapshot.json` every 150 edits, or you can click **Compact Delta Log Now** anytime in **Settings** to keep startup fast.
- **Export JSON Backup:** Downloads a portable `.json` snapshot of all Channels, Key Cards, Tags, Related Links, Stream Rules, and your Personal Palettes. Keep periodic backups before major reorganizations.
- **Restore from JSON:** Overwrites the entire shared catalog with a previously exported `.json` backup (requires confirmation).

---

**Next:** Need to solve a startup, network, or thumbnail issue? See [Troubleshooting & FAQ](05-troubleshooting.md).
