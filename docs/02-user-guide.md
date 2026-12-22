# Everyday User Guide

This guide covers everything you need for day-to-day work in UCLAssets: finding assets fast, previewing drawings, organizing project kits with Palettes, linking related specs, and using shortcuts.

---

## 1. Navigating the Interface

![UCLAssets main workspace: (1) Left Navigation Rail, (2) Global Search Bar, (3) Top-Right Controls, (4) Main Canvas with Key Cards, Filters & Asset Cards, (5) Contextual Right Panel (Inspector)](images/ui-workspace-overview.svg)

UCLAssets is organized into five clear areas matching the numbered badges above:

1. **Left Navigation Rail** *(1, collapsible via `<` / `>`)*:
   - **Home** — Your team's Channels and Channel Groups.
   - **Stream Watchers** — Automatic folder-sync rules (for keeping Channels up to date).
   - **Broken Paths** — Monitor for moved or missing files on the network.
   - **Palettes** — Quick access to Shared Team Palettes (people icon) and your Personal Palettes (person icon), plus **`+`** to create a new Palette.
   - **Settings** & **Quit App** — Catalog connection, backups, hover tooltips, shortcuts, and clean shutdown.
2. **Global Search Bar** *(2, shortcut: `/`)* — Searches across all Channels or within the current Channel (`in: Channel Name`).
3. **Top-Right Controls** *(3)*:
   - **Drag Tray** — Opens the floating Windows Drag-to-Revit/CAD Tray (shows a badge count of pinned files).
   - **`?` Quick Guide** — Built-in glossary and keyboard shortcuts reference.
   - **Theme Toggle** — Switch between Dark Mode and Light Mode.
   - **Status Pill** — Shows `Shared Sync` (green), `Read-Only` (amber), or `Not Connected` (red). Click it anytime to view or switch your Shared Catalog folder.
4. **Main Canvas (Center)** *(4)* — Displays Channel header actions (`Index Folder`, `Add URL`, `Channel Tools`), Key Cards, the faceted filter bar, and your asset grid or compact list.
5. **Contextual Right Panel (Lens)** *(5)* — Slides open when you click an item or tool, with tabs for **Inspector**, **Related**, **Channel Tools** (in a Channel), and **PDF Export** (in a Palette). Press `Esc` to close it.

---

## 2. Searching & Filtering Assets

### Cross-Channel & Scoped Search
- Press **`/`** from anywhere to jump to the search bar.
- Search looks inside **detail callouts, Revit family parameters/types, model numbers, and PDF Page 1 text** — not just filenames — as well as asset names, file paths, tags, sheet numbers, and software versions.
- **Automatic AEC Synonym Matching:** UCLAssets understands common architectural and construction shorthand automatically. Searching `stucco` also matches `plaster`; `gwb` or `drywall` matches `gypsum board`; `wp` matches `waterproofing`.
- **Everyday Search Examples:**
  - *Finding a waterproofing detail for a specific finish:* Type `waterproofing plaster` or `wp stucco` to find drafting details whose callouts mention fluid-applied membranes and Portland cement plaster — even if the filename is just a detail number like `A5.04.rvt`.
  - *Finding an interface between two materials:* Type two materials together (such as `tile concrete` or `plaster metal`) — or select both in the **`Material / Finish`** filter using **`Mode: AND`** — to find transition details without needing to know the technical name of the joint or trim.
- **On Home:** Searching searches **all Channels** (or the currently selected Channel Group).
- **Inside a Channel:** Search starts scoped to that Channel (`in: Channel Name`). Click the **`×`** on the scope chip to expand your search across **all Channels**, or click **Scope to [Channel]** to narrow it back down.

### Visual Drill-Down with Key Cards
If a Channel has **Key Cards** enabled, you will see large 16:9 category tiles above the asset grid (for example, *Discipline* → *Category*).
- Click a Key Card to drill down one level.
- Use the **breadcrumb bar** below the top search bar to jump back up a level or click **Clear all filters**.

### Faceted Tag Filters & Quick Filters
Below Key Cards, the **filter bar** shows dropdown pills for each tag key (e.g., `File Type`, `Revit Version`, `Material / Finish`, `Condition`, `Manufacturer`, `Folder`):
- Click a tag key dropdown and check one or more values.
- **OR vs. AND mode:** Inside any dropdown, click **`Mode: OR`** to toggle to **`Mode: AND`** when you want items that have *all* selected values for that key (for example, two materials meeting in the same detail).
- **Browsing Material Transitions:** Select **`Condition: Material Transition`** to view details where two or more finish materials meet.
- **More than 8 tag keys:** Click **`+N More`** to access additional tag keys (or customize which keys appear first in **Channel Tools → Filters**).
- **Quick Filters:**
  - **Flagged** — Show items flagged for BIM QA/QC review.
  - **Broken** — Show items whose source file is currently missing on disk.
  - **Missing Preview** — Show items that do not yet have a rasterized thumbnail.
  - **Needs Classification** — Show items that couldn't be matched to a known manufacturer, material, or system yet so they can be tagged quickly.
- **View Size & Sorting:**
  - Drag the **Size** slider from `1` (**Compact List view** showing file path and version columns) up to `5` (**Large Card Grid**).
  - Sort by **Name**, **Date Modified**, **File Type**, **Software Version**, or **Flagged**, and toggle **↑ Asc / ↓ Desc**.

---

## 3. Previewing & Inspecting Assets

### Right-Side Inspector Panel
Single-click any asset card to view its **Inspector**:
- **Preview Box:** Shows the thumbnail. Click it (or **double-click** the asset card) to open the full-screen **Preview Lightbox**.
- **Source Location & Actions:**
  - **Open** — Opens the file in its default Windows app (or opens a URL in your browser).
  - **Reveal** — Opens Windows File Explorer with the file highlighted.
  - **Copy Path** — Copies the exact local or network (`\\Server\...`) file path to your clipboard.
  - **Drag Tray** — Pins the file to the floating Windows Drag Tray.
- **Compatibility & File Metadata:** Displays extracted Revit Version/Build, Family, Type, Sheet/Detail Number, Classification, AutoCAD/SketchUp/Rhino version, PAT metadata, image dimensions, file size, and modified date.
- **Extracted Search Text (Collapsible):** Click to expand the exact callout notes, family parameters, or PDF text that UCLAssets extracted for deep search and auto-tagging, along with a badge showing where it came from (*Dynamo Sidecar*, *PartAtom XML*, *Type Catalog*, *PDF Text*, *DXF Text*, *Windows OCR*, or *Filename*).
- **Tags (`Key: Value`):** Add new tags or click `×` to remove tags (when in Read & Write mode). Manually deleting an auto-applied tag **remembers your choice** — re-indexing or running auto-tagging again will never bring back a tag you deliberately removed.
- **BIM QA/QC Flag & Comments:** Click **Flag Item** to mark an asset for team review, and leave timestamped team comments (for example, *"Needs update to Revit 2025"* or *"Approved for UCLA Campus Standards"*).

### Pop-Out Preview Lightbox
Double-click any card (or click the preview box in Inspector) to open a large, scalable preview:
- **Zoom & Pan:** Scroll mouse wheel to zoom (`25%`–`500%`), drag to pan, double-click to toggle `200%`, or press **`0`** / click **Fit**.
- **Step Through Channel:** Press **`←`** / **`→`** arrow keys (or click the side arrows) to browse neighboring items without closing the lightbox.
- **PDF View Toggle:** For PDFs or CAD/Revit files with a matching sidecar `.pdf`, click **PDF View** to inspect the full multi-page PDF directly inside the lightbox.

### Attaching or Replacing a Thumbnail
If a file lacks a preview (or you want a cleaner screenshot):
- **Paste a screenshot:** Select the item so Inspector is open, take a screenshot (`Win+Shift+S`), and press **`Ctrl+V`**.
- **Drag & Drop:** Drag any `.jpg` or `.png` image from Windows Explorer onto the asset card or the Inspector preview box.
- **Upload:** Click **Replace Thumb** in the Inspector.

---

## 4. Multi-Selecting & Bulk Actions

- **Single-click:** Select one item.
- **`Ctrl+Click`:** Add or remove individual items from your selection.
- **`Shift+Click`:** Select a contiguous range of items.
- **Right-click:** Open the context menu (Open, Reveal, Copy Path, Send to Drag Tray, Add to Palette, Edit Tags, Link Related Content, Flag, or Remove from Channel).

When one or more items are selected, the **Bulk Actions Bar** appears above the grid with one-click buttons for **Select All**, **Add to Palette**, **Drag Tray**, **Bulk Tag**, **Remove** (removes the reference from UCLAssets — never deletes files on disk), and **Export `.pat` / Export `.bhx`** (when `.pat` hatch files are included in your selection).

---

## 5. Working with Palettes (Project Kits & PDF Handouts)

A **Palette** is a curated collection of up to **200 items** gathered from across any number of Channels — ideal for a project kickoff kit, submittal package, or personal favorites list.

- **Shared Team Palette** *(people icon)*: Syncs to everyone connected to the Shared Catalog.
- **Personal Palette** *(person icon)*: Stored privately on your PC (`%LOCALAPPDATA%\UCLAssets\personal_palettes.json`). Works even if your team catalog is **Read-Only**!

### Creating & Filling a Palette
1. Click **`+`** next to **Palettes** in the left sidebar (or select items in any Channel → click **Add to Palette** → **Create & Add**).
2. Inside a Palette, click any item's **Source Channel** link to jump back to its home Channel, or **Remove** to take it off the Palette (source Channels and disk files are never affected).
3. Click **Drag All to Tray** to pin every file in the Palette to the Drag Tray at once.

### Exporting a Palette to PDF or Hatch Bundle
Open any Palette and click **PDF Exporter** in the top-right:
- Check/uncheck the items you want to include.
- Click **Export X Item(s) to PDF** to compile a single multi-page PDF:
  - Native **PDF** files merge their real pages.
  - **Images** export full-page.
  - **Revit, AutoCAD, SketchUp, Rhino, and other CAD files** compile into clean **Thumbnail + Metadata Contact Sheets** (including tags, software version, file path, and QA/QC comments).
- If your Palette includes **`.pat`** hatch files, a **PAT / Bluebeam Hatch Bundle Compiler** section also appears so you can compile them into a combined Revit `.pat` or Bluebeam Revu `.bhx` hatch set in one click.

---

## 6. Linking Related Content

Need to connect a Revit family to its PDF manufacturer spec, installation DWG detail, or finish schedule?
1. Select the asset and switch the right panel to the **Related** tab (or right-click → **Link Related Content**).
2. Choose a category (e.g., *Specifications*, *Details*, *Schedules*) or add a new global category.
3. Search for any asset across any Channel and click it to create a two-way link.
4. Teammates viewing either asset can immediately open, copy the path of, or send the related file to the Drag Tray.

---

## 7. Keyboard & Mouse Shortcuts Cheat Sheet

| Shortcut | Action |
|---|---|
| `/` | Focus the global search bar |
| `Double-Click` card | Open the full-screen Preview Lightbox |
| `Ctrl+Click` | Toggle individual items in multi-selection |
| `Shift+Click` | Select a range of items |
| `Ctrl+V` *(with Inspector open)* | Paste a clipboard screenshot as the item's thumbnail |
| `Esc` | Close lightbox → close right panel → clear selection |
| `←` / `→` *(in Lightbox)* | Previous / Next item in Channel |
| `+` / `-` / `0` *(in Lightbox)* | Zoom in / Zoom out / Fit to window |

---

**Next:** Learn how to load families, details, blocks, and hatch patterns into your design software in [Revit, CAD & Hatch Workflows](03-revit-cad-and-hatch-workflows.md).
