# UCLAssets — Serverless AEC Content Manager

A visual-first, non-destructive AEC/BIM content library manager for Revit, AutoCAD, Rhino, SketchUp, PDFs, Office specs, and web links — engineered specifically for **locked-down Windows environments**:

- **Zero `.exe` & Zero Admin Rights:** Runs natively on Windows 10/11 via built-in PowerShell 5.1 + `.NET Framework 4.8` + Microsoft Edge App Mode (`msedge --app=...`). No UAC prompt, no custom executables, no `netsh`, no external DLLs.
- **Simultaneous Multi-User Shared Database on Network Shares (No SQLite-over-SMB Corruption):** Uses an append-only conflict-free operation log (`ops/<timestamp>_<user>_<uuid>.json`) + periodic compacted `snapshot.json` + content-addressed JPEG thumbnail cache (`thumbs/<sha256>.jpg`) directly on your UNC/network share.
- **Compatibility Metadata Auto-Extraction:** Automatically inspects Revit `.rvt`/`.rfa` OLE `BasicFileInfo` & `ProjectInformation` PartAtom XML (`Revit Version`, `Build`, `Family`, `Type`, `Sheet Number`, `Detail Number`, `Classification`), AutoCAD `.dwg` version (`AC1014`–`AC1032`), SketchUp `.skp`, and Rhino `.3dm`.
- **4-Tier Rasterized JPEG Thumbnail Pipeline:** Sidecar `.jpg`/`.png`/`.pdf` matching → Embedded OLE/DWG/SKP/Office/image extraction → Client-side offline `pdfjs-dist` Page 1 rendering → Rich Metadata Preview Card + Drag/Drop & `Ctrl+V` clipboard JPEG override + optional standalone Dynamo script (`tools/revit-dynamo/`).
- **Full AVAIL Workflow Parity:** 16:9 Channel Cards & Channel Groups, Dynamic 16:9 Key Cards (Grid/Banner), Sub-100ms Cross-Channel Search & Faceted Filtering (`AND`/`OR`), Bulk Tag IO (`.tsv` with `|` multi-values + diff preview), Filename-Based Tag Import (Append / Purge & Replace), Shared & Personal Palettes (up to 200 items + multi-page PDF Exporter with Thumbnail+Metadata sheets for CAD/Revit files), Categorized Related Content, Stream Folder Watchers, Broken Path Detector & Bulk Find/Replace Repair, and a native WPF **Drag-to-Revit/CAD Tray** (`CF_HDROP`).

---

## Quick Start on Windows (Zero Install, Zero `.exe`)

### Recommended Team Rollout (Shared Network Drive)
1. Copy the repo (or run `npm run package:win` to generate a clean end-user folder at `dist/UCLAssets-Windows/`) to a shared network drive (e.g. `\\Server01\BIM-Tools\UCLAssets`).
2. *(Optional)* Copy `uclassets.config.example.json` to `uclassets.config.json` in that root folder and set `"sharedCatalogPath"` (e.g. `\\Server01\UCLA-BIM\.uclassets`) so every teammate connects automatically on first launch.
3. Have each teammate double-click **`Install-UCLAssets-Shortcut.cmd`** once (zero admin rights). This creates branded **`UCLAssets`** shortcuts on their Desktop and Start Menu pointing to the shared folder—safe for simultaneous multi-user launches and free of network security prompts.

### Direct Launch (Without Shortcut)
- Double-click **`UCLAssets.vbs`** (windowless launch) or **`UCLAssets.cmd`** (console diagnostics) in the root folder.
- You can also create Desktop & Start Menu shortcuts anytime inside the app under **Settings → Create Shortcuts**, and change the Shared Catalog Path under **Settings → Change / Set Catalog Path**.
- Closing the UCLAssets window automatically stops the local background service. If an error occurs, check `%LOCALAPPDATA%\UCLAssets\startup.log`.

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
