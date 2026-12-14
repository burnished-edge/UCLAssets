# UCLAssets — Serverless AEC Content Manager

A visual-first, non-destructive AEC/BIM content library manager for Revit, AutoCAD, Rhino, SketchUp, PDFs, Office specs, and web links — engineered specifically for **locked-down Windows environments**:

- **Zero `.exe` & Zero Admin Rights:** Runs natively on Windows 10/11 via built-in PowerShell 5.1 + `.NET Framework 4.8` + Microsoft Edge App Mode (`msedge --app=...`). No UAC prompt, no custom executables, no `netsh`, no external DLLs.
- **Simultaneous Multi-User Shared Database on Network Shares (No SQLite-over-SMB Corruption):** Uses an append-only conflict-free operation log (`ops/<timestamp>_<user>_<uuid>.json`) + periodic compacted `snapshot.json` + content-addressed JPEG thumbnail cache (`thumbs/<sha256>.jpg`) directly on your UNC/network share.
- **Compatibility Metadata Auto-Extraction:** Automatically inspects Revit `.rvt`/`.rfa` OLE `BasicFileInfo` & `ProjectInformation` PartAtom XML (`Revit Version`, `Build`, `Family`, `Type`, `Sheet Number`, `Detail Number`, `Classification`), AutoCAD `.dwg` version (`AC1014`–`AC1032`), SketchUp `.skp`, and Rhino `.3dm`.
- **4-Tier Rasterized JPEG Thumbnail Pipeline:** Sidecar `.jpg`/`.png`/`.pdf` matching → Embedded OLE/DWG/SKP/Office/image extraction → Client-side offline `pdfjs-dist` Page 1 rendering → Rich Metadata Preview Card + Drag/Drop & `Ctrl+V` clipboard JPEG override + optional standalone Dynamo script (`tools/revit-dynamo/`).
- **Full AVAIL Workflow Parity:** 16:9 Channel Cards & Channel Groups, Dynamic 16:9 Key Cards (Grid/Banner), Sub-100ms Cross-Channel Search & Faceted Filtering (`AND`/`OR`), Bulk Tag IO (`.tsv` with `|` multi-values + diff preview), Filename-Based Tag Import (Append / Purge & Replace), Shared & Personal Palettes (up to 200 items + multi-page PDF Exporter with Thumbnail+Metadata sheets for CAD/Revit files), Categorized Related Content, Stream Folder Watchers, Broken Path Detector & Bulk Find/Replace Repair, and a native WPF **Drag-to-Revit/CAD Tray** (`CF_HDROP`).

---

## Quick Start on Windows (Zero Install, Zero `.exe`)

1. Download or clone this repository to a folder or shared network drive (no Node.js needed on Windows—the prebuilt UI lives in `windows/web/`).
2. Double-click **`windows\Launch-UCLAssets.cmd`** (recommended; works reliably even when Windows Script Host `.vbs` execution is restricted on Windows 11 or corporate policies), or use **`windows\Launch-UCLAssets.vbs`** for a windowless launch.
3. On first launch, enter or browse to your **Shared Catalog Folder** (e.g. `\\Server01\UCLA-BIM\.uclassets`) and click **Connect & Open Catalog**.
   - **Pre-seeding for your whole team:** Copy `uclassets.config.example.json` to `uclassets.config.json` in the repo root and set `"sharedCatalogPath"` so every teammate connects automatically on first launch.
   - You can change or test the Shared Catalog Path anytime under **Settings → Change / Set Catalog Path**.
4. If the browser does not open or an error occurs, check `%LOCALAPPDATA%\UCLAssets\startup.log` (and `launcher.log` when launching via `.vbs`) for diagnostics.

### Dragging Families/Blocks Directly into Revit, AutoCAD, or Rhino
1. Select one or more files in UCLAssets and click **Drag Tray** in the top bar (or right-click → **Send to Drag Tray**).
2. Drag any pinned item (or **Drag All Pinned Files Out**) from the floating native WPF tray straight onto your Revit/AutoCAD/Rhino canvas.

---

## Developer Setup & Testing (Node.js 22+)

```bash
npm install
npm run typecheck
npm run build   # Builds frontend into windows/web/ and compiles server/
npm test        # Runs all Vitest suites
npm start       # Runs Node.js dev/verification server on http://127.0.0.1:4173
```
