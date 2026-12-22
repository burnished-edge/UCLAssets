# UCLAssets — Serverless AEC Content Manager

A visual-first, non-destructive AEC/BIM content library manager for **Revit, AutoCAD, Rhino, SketchUp, Hatch Patterns (`.pat`/`.bhx`), PDFs, Office specs, and web links** — engineered specifically for **locked-down Windows environments** with zero `.exe` files and zero admin privileges.

---

## Documentation

| Guide | Best For |
|---|---|
| **[1. Getting Started](docs/01-getting-started.md)** | New users (no Revit or AVAIL background required) — installation, first launch, and 5-minute tour |
| **[2. Everyday User Guide](docs/02-user-guide.md)** | Searching, Key Cards, faceted filters, Preview Lightbox, Palettes, PDF export, Related Content, and shortcuts |
| **[3. Revit, CAD & Hatch Workflows](docs/03-revit-cad-and-hatch-workflows.md)** | Revit file primer (`.rfa` vs. `.rvt`), Drag-to-Revit Tray, AutoCAD/Rhino/SketchUp, and the PAT/BHX Hatch Manager |
| **[4. Team Setup & Library Admin](docs/04-team-setup-and-library-admin.md)** | BIM managers — network drive rollout, `uclassets.config.json`, indexing, Stream Watchers, Excel Tag IO, Dynamo thumbnails, and backups |
| **[5. Troubleshooting & FAQ](docs/05-troubleshooting.md)** | Startup logs, VPN/UNC paths, Read-Only mode, Revit version compatibility, Drag Tray, and missing thumbnails |

**Printable / Project-Server PDFs** *(generated directly from the Markdown guides above and bundled automatically into the Windows team package)*:
- **[UCLAssets-Quick-Start.pdf](docs/UCLAssets-Quick-Start.pdf)** — Concise 2-page quick start for first-time teammates.
- **[UCLAssets-User-Manual.pdf](docs/UCLAssets-User-Manual.pdf)** — Complete, searchable user manual covering all five guides.

---

## Key Capabilities

- **Zero `.exe` & Zero Admin Rights:** Runs natively on Windows 10/11 via built-in PowerShell 5.1 + `.NET Framework 4.8` + Microsoft Edge App Mode (`msedge --app=...`). No UAC prompt, no custom executables, no `netsh`, no external DLLs.
- **Simultaneous Multi-User Shared Database on Network Shares:** Uses an append-only conflict-free operation log (`ops/<timestamp>_<user>_<uuid>.json`) + periodic compacted `snapshot.json` + content-addressed JPEG thumbnail cache (`thumbs/<sha256>.jpg`) directly on your UNC/network share — immune to SQLite-over-SMB corruption.
- **Automatic Compatibility Metadata:** Inspects Revit `.rvt`/`.rfa`/`.rte`/`.rft` (`Revit Version`, `Build`, `Family`, `Type`, `Sheet Number`, `Detail Number`, `Classification`), AutoCAD `.dwg`/`.dxf`, SketchUp `.skp`, Rhino `.3dm`, `.pat`/`.bhx`, `.dwf`/`.dwfx`, `.psd`/`.psb`, `.max`, `.dgn`, `.cel`, and `.rpc` without launching host apps.
- **Deep AEC Auto-Tagging & Full-Text Detail Search:** Per-channel **Auto-Tag Profiles** (`General`, `Details & Assemblies`, `Families & Products`, `Materials & Hatches`, `Documents & Cut Sheets`, `Off`), Dynamo `.uclassets.json` / PDF Page 1 / Windows OCR / Revit PartAtom & Type Catalog text extraction, automatic AEC synonym search (`stucco`↔`plaster`, `gwb`↔`gypsum board`, `wp`↔`waterproofing`), editable shared taxonomy & vendor dictionary (`aec-taxonomy.json`), `Condition: Material Transition` detection, `Needs Classification` review filter, and suppressed-tag memory so deleted auto-tags never return.
- **4-Tier Rasterized JPEG Thumbnail Pipeline:** Sidecar `.jpg`/`.png`/`.pdf` matching → Embedded binary preview extraction → Client-side offline `pdfjs-dist` Page 1 rendering → Rich Metadata Preview Card + Drag/Drop & `Ctrl+V` clipboard override + optional standalone Dynamo batch exporter (`tools/revit-dynamo/`).
- **Full AVAIL Workflow Parity + PAT/BHX Hatch Manager:** 16:9 Channel Cards & Groups, Dynamic Key Cards, Cross-Channel Search & Faceted Filtering (`AND`/`OR`), Bulk Tag IO (`.tsv` in Excel), Filename-Based Tag Import, Shared & Personal Palettes (up to 200 items + multi-page PDF Exporter), Categorized Related Content, Stream Folder Watchers, Broken Path Detector & Bulk Find/Replace Repair, Live PAT Vector Scale Tester / Linter / Splitter / Bluebeam `.bhx` Exporter, and a native WPF **Drag-to-Revit/CAD Tray** (`CF_HDROP`).

---

## Quick Start on Windows (Zero Install, Zero `.exe`)

### Recommended Team Rollout (Shared Network Drive)
1. Run `npm run docs:pdf && npm run package:win` to generate a clean end-user folder at `dist/UCLAssets-Windows/` (or copy this repo directly) to a shared network drive (e.g., `\\Server01\BIM-Tools\UCLAssets`).
2. *(Optional)* Copy `uclassets.config.example.json` to `uclassets.config.json` in that **root folder** (next to `UCLAssets.vbs`) and set `"sharedCatalogPath"` (e.g., `\\\\Server01\\BIM-Library\\.uclassets`) so every teammate connects automatically on first launch.
3. Have each teammate double-click **`Install-UCLAssets-Shortcut.cmd`** once (zero admin rights). This creates branded **`UCLAssets`** shortcuts on their Desktop and Start Menu pointing to the shared folder — safe for simultaneous multi-user launches and free of network security prompts.

### Direct Launch (Without Shortcut)
- Double-click **`UCLAssets.vbs`** (windowless launch) or **`UCLAssets.cmd`** (console diagnostics) in the root folder.
- You can also create Desktop & Start Menu shortcuts anytime inside the app under **Settings → Create Shortcuts**, and open the in-app glossary via the **`?`** button in the top bar.
- Closing the UCLAssets window automatically stops the local background service. If an error occurs, check `%LOCALAPPDATA%\UCLAssets\startup.log`.

---

## Developer Setup & Packaging (Node.js 22+)

```bash
npm install
npm run typecheck
npm run build         # Builds frontend into windows/web/ and compiles server/
npm run docs:pdf      # Generates docs/UCLAssets-Quick-Start.pdf & docs/UCLAssets-User-Manual.pdf
npm run package:win   # Packages clean Windows team folder at dist/UCLAssets-Windows/
npm test              # Runs all Vitest suites
npm start             # Runs Node.js dev/verification server on http://127.0.0.1:4173
```
