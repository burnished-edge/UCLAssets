# Revit, CAD & Hatch Workflows

This guide is written for both experienced BIM users and **teammates who are brand new to Revit or CAD**. It explains what each common AEC file type is, how to bring it into your project cleanly, and how to use UCLAssets's built-in **Drag Tray** and **PAT/BHX Hatch Manager**.

---

## 1. Quick Primer: Common Revit & AEC File Types

If you are new to Revit or architectural libraries, here is what the file badges on UCLAssets cards mean:

| Badge | Software | What It Is | How You Normally Use It |
|---|---|---|---|
| **RFA** | Revit | **Revit Family** — a reusable component (door, chair, lighting fixture, detail item, tag). | **Load into your open Revit project** (via Drag Tray or *Insert → Load Family*). |
| **RVT** | Revit | **Revit Project / Container** — a full building model or a "detail container" holding Drafting Views & Schedules. | Open directly in Revit, or insert views via *Insert → Insert from File → Insert Views from File*. |
| **RTE / RFT** | Revit | **Project / Family Template** — starting template for a new project or new family. | Copy path or open to start a new file. |
| **DWG / DXF** | AutoCAD / Revit / Rhino | **2D/3D CAD Drawing or Block** — details, titleblocks, symbols, or site plans. | Drag into AutoCAD/Rhino, or in Revit use *Insert → Link CAD* / *Import CAD*. |
| **PAT** | Revit / AutoCAD / Bluebeam | **Hatch / Fill Pattern** — text file defining linework patterns (brick, concrete, insulation, etc.). | Inspect/scale/fix in UCLAssets **PAT Hatch Manager**, then load into Revit Fill Patterns or Bluebeam. |
| **BHX** | Bluebeam Revu | **Bluebeam Hatch Set** — native hatch pattern bundle for Bluebeam Revu markups. | Export from UCLAssets and import into Bluebeam Revu's Hatch Pattern manager. |
| **SKP / 3DM** | SketchUp / Rhino | **3D Models** — furniture, site massing, custom geometry. | Drag directly into SketchUp or Rhino, or open directly. |
| **DWF / DWFX** | Autodesk Design Review | **Design Web Format** — lightweight 2D/3D review sheets. | Preview thumbnail in UCLAssets or open in Autodesk viewer. |
| **PDF / DOCX / XLSX** | Office / PDF | **Specs, Cut Sheets, Schedules, Standards**. | Preview inline (PDF Lightbox) or open in default app. |
| **PSD / PSB / RPC / MAX / DGN** | Photoshop / Rendering / MicroStation | **Textures, Entourage, 3D Assets, MicroStation files**. | Preview embedded thumbnails and open or drag into host app. |
| **URL** | Web Browser | **Web Bookmark** (manufacturer portal, campus standard, Google Doc). | Click **Open** to launch in your web browser. |

---

## 2. How to Load a Revit Family (`.rfa`) — Avoiding the #1 Beginner Mistake

![Loading a Revit Family (.rfa) into Revit: (1) Primary Drag Tray button in Inspector, (2) Copy Path alternative, (3) Floating Windows Drag Tray window, (4) Drag-and-drop straight onto your open Revit project canvas](images/ui-drag-tray-revit.svg)

> **Important for Revit Beginners:**  
> Do **not** click **Open** on a `.rfa` file if you want to place it inside your current building model. Clicking **Open** launches the `.rfa` in Revit's **Family Editor** (for modifying the family itself), rather than loading it into your project.

Instead, use either of these two methods:

### Method A: Drag-to-Revit Tray (Fastest)
1. In UCLAssets, select one or more `.rfa` files (hold `Ctrl` or `Shift` to select multiple).
2. Click **Drag Tray** *(1)* in the top bar (or in the Inspector panel, where **Drag Tray** is highlighted as the primary action for `.rfa` and `.dwg` files).
3. The compact **UCLAssets Drag Tray** window *(3)* floats on top of your screen.
4. Click and drag any card from the Drag Tray **directly onto your open Revit project canvas** *(4)* (or drag the blue **Drag All Pinned Files Out** button to load all pinned families at once).
5. Revit automatically loads the family into your project — place it just like any standard component!

### Method B: Copy Path → Load Family (Works Anywhere)
1. Click **Copy Path** *(2)* on the `.rfa` card (hover icon, right-click menu, or Inspector).
2. In Revit, go to the **Insert** tab → click **Load Family**.
3. Click inside the **File name** box at the bottom of the dialog, press **`Ctrl+V`**, and press **Enter**.

### Checking Revit Version Compatibility First
Revit **can** automatically upgrade older families (e.g., loading an `RVT 2022` family into Revit 2025), but Revit **cannot** open or load files saved in a **newer** version (e.g., loading an `RVT 2026` file into Revit 2024).
- Always glance at the **`RVT 20XX`** badge on the card — or filter the Channel by **Revit Version** — to make sure the asset matches or is older than your installed version of Revit.

> **Tip — Rich Family Metadata Without Opening Revit:**  
> UCLAssets automatically reads **Category, Manufacturer, Model, Type names, Materials, and Type Catalog `.txt` files** directly from `.rfa` files without launching Revit — plus **Host / Placement** (`Wall-Hosted`, `Ceiling-Hosted`, `Face-Based`, `Freestanding`) when enriched via the optional Dynamo batch script.

---

## 3. Working with Revit Detail `.rvt` Files (Drafting Views & Schedules)

Many BIM teams store standard 2D details inside `.rvt` "container" files rather than `.rfa` families:
1. Find the detail in UCLAssets (double-click to zoom into its preview in the Lightbox).
2. Click **Copy Path** on the `.rvt` item.
3. In your open Revit project, go to **Insert → Insert from File → Insert Views from File**.
4. Paste (`Ctrl+V`) the path into the File name box, click **Open**, and check the Drafting Views or Schedules you want to bring into your project.

### How UCLAssets Searches & Auto-Tags Drafting Details (3-Tier Pipeline)
Because Revit drafting detail `.rvt` files often have generic filenames (like `A5.01.rvt`), UCLAssets reads the actual callout notes inside your details using a 3-tier fallback pipeline:
1. **Sidecar `.uclassets.json` from the Dynamo batch script** — Captures text notes, keynotes, filled regions, and detail items directly from the Revit view.
2. **Sidecar `.pdf`** — UCLAssets reads Page 1 vector callouts automatically (no Revit required).
3. **Sidecar `.png` / `.jpg`** — Optional built-in **Windows OCR** fallback on Windows 10/11 (run via **Channel Tools → Auto-Tag → Scan PDF / OCR Text**).

---

## 4. Working with AutoCAD (`.dwg`), Rhino (`.3dm`), and SketchUp (`.skp`)

- **AutoCAD:** Pin `.dwg` blocks to the **Drag Tray** and drag them directly onto your AutoCAD drawing canvas to insert them as blocks, or click **Open** to edit the `.dwg` directly.
- **Rhino:** Drag `.3dm`, `.dwg`, or `.dxf` files from the **Drag Tray** directly into your Rhino viewport and choose *Insert* or *Import*.
- **SketchUp:** Drag `.skp` components from the **Drag Tray** into your open SketchUp model, or click **Copy Path** → *File → Import*.
- **Tip inside the Drag Tray:** You can also drag files *from* Windows Explorer onto the blue drop zone at the bottom of the Drag Tray to quickly copy their full `\\Server\...` UNC paths to your clipboard.

> **Tip — Vendor CAD Details Without Folder Chaos:**  
> You do not need to sort vendor `.dwg` / `.dxf` downloads into dozens of manufacturer subfolders. Drop them into a single Stream-watched CAD folder and browse them visually using **`Manufacturer` Key Cards** in UCLAssets. UCLAssets automatically recognizes company names, web URLs, and product lines inside filenames and drawing text (for example, *Kerdi* / *Ditra* → **Schlüter-Systems**, *Blueskin* → **Henry Company**).

---

## 5. Using the PAT & Bluebeam BHX Hatch Manager

![PAT & Bluebeam BHX Hatch Manager: (1) Multi-pattern selector & Split tool, (2) Live Vector Scale Tester, (3) Syntax Linter & Auto-Fix, (4) Inline single-pattern metadata editor, (5) Palette batch compiler for Revit .pat & Bluebeam .bhx](images/ui-pat-hatch-manager.svg)

Architects and drafters frequently deal with broken `.pat` hatch files (bad line lengths, missing Revit `;%TYPE=DRAFTING` or `;%TYPE=MODEL` headers, wrong imperial/metric units, or huge multi-pattern files that are hard to browse).

When you select any **`.pat`** file in UCLAssets, the **PAT Hatch Manager** automatically appears inside the right-hand **Inspector** panel:

### Live Vector Preview & Scale Tester
- View a crisp vector tile of the hatch pattern immediately.
- Use the **Live Vector Scale Tester** dropdown (e.g., `1x`, `1/8" = 1'-0"`, `1/4" = 1'-0"`, `1:50`, `1:100`) to test how dense or coarse the hatch looks at real architectural scales.

### Automatic Revit 2024.1+ & AutoCAD Syntax Linter
- UCLAssets checks every `.pat` file for common import failures (names over 31 characters, lines over 80 characters, more than 6 dash segments, missing trailing blank line, or missing Revit `DRAFTING`/`MODEL` header).
- If warnings appear, click **Auto-Fix** to sanitize the file cleanly and re-index it.

### Editing Pattern Metadata (Single-Pattern `.pat` Files)
- Edit the pattern **Name** (`<= 31` chars), **Description**, **Pattern Type** (`Drafting` or `Model`), and **Units** (`Imperial (INCH)` or `Metric (MM)`).
- Click **Save in Place** (overwrites the `.pat` file after confirmation) or **Save as Copy** (creates a clean new `.pat` alongside the original and indexes it).

### Splitting Multi-Pattern `.pat` Files
- If a `.pat` file contains multiple patterns (such as an entire library bundled into one file), use the dropdown to preview each pattern inside it.
- Check **Sort into `drafting/` & `model/`** and click **Split (N)** to break it into individual one-pattern-per-file `.pat` assets and auto-index them into the Channel.

### Exporting Combined Bundles for Revit or Bluebeam Revu
You can export clean, ready-to-load hatch files in three places:
1. **Single `.pat` in Inspector:** Click **Revit `.pat`** or **Bluebeam `.bhx`** at the bottom of the PAT Hatch Manager.
2. **Multi-selected `.pat` files in a Channel:** Select multiple `.pat` cards and click **Export `.pat`** or **Export `.bhx`** in the Bulk Actions Bar.
3. **Inside a Palette (`PDF Exporter` lens):** Choose target format (**Revit Combined Drafting `.pat`**, **Revit Combined Model `.pat`**, **Bluebeam Revu Scaled `.pat`**, or **Bluebeam Revu Native Hatch Set `.bhx`**), units (`INCH` or `MM`), and scale factor, then click **Export**.

**Loading into Revit:** *Manage → Additional Settings → Fill Patterns → Drafting or Model → New Fill Pattern → Custom → Browse* and select your exported `.pat` file.  
**Loading into Bluebeam Revu:** Open a markup's *Properties → Fill → Hatch Pattern → Manage → Import* and select your exported `.bhx` file.

---

**Next:** Setting up UCLAssets for your whole team? See the [Team Setup & Library Administration Guide](04-team-setup-and-library-admin.md). Having an issue? Check [Troubleshooting & FAQ](05-troubleshooting.md).
