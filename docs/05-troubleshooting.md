# Troubleshooting & FAQ

This guide helps you resolve common setup, network, Revit, Drag Tray, and thumbnail questions quickly.

---

## 1. Where to Find Logs & Local Config (Windows)

All per-user files live in your local Windows profile (no admin permissions needed):
- **Startup Log:** `%LOCALAPPDATA%\UCLAssets\startup.log`
- **Launcher Error Logs:** `%LOCALAPPDATA%\UCLAssets\launcher_*.log`
- **Local Config & Preferences:** `%LOCALAPPDATA%\UCLAssets\config.json`
- **Personal Palettes:** `%LOCALAPPDATA%\UCLAssets\personal_palettes.json`
- **Local Thumbnail Cache:** `%LOCALAPPDATA%\UCLAssets\cache\thumbs\`

> **Tip:** To open this folder quickly, press **`Win+R`**, type **`%LOCALAPPDATA%\UCLAssets`**, and press **Enter**.

---

## 2. Startup & Launch Issues

### Nothing happens when I double-click `UCLAssets.vbs` or my Desktop shortcut
1. **Run `UCLAssets.cmd`** in the root UCLAssets folder — unlike `.vbs`, it keeps a console window open so you can read any exact error message.
2. **Check `%LOCALAPPDATA%\UCLAssets\startup.log`** for the timestamped error trace.
3. **Check network/VPN connectivity:** If UCLAssets lives on a shared server (`\\Server\BIM-Tools\UCLAssets`), make sure you can open that folder in Windows File Explorer first (and that your company VPN is connected if working remotely).
4. **Re-run `Install-UCLAssets-Shortcut.cmd`** if the shared UCLAssets folder was moved to a new server path.

### Windows shows an *"Open File — Security Warning"* popup when launching from a network share
- This happens when launching `.vbs` or `.cmd` directly from a `\\Server\...` UNC path.
- **Fix:** Double-click **`Install-UCLAssets-Shortcut.cmd`** once and use the branded **UCLAssets** shortcut on your **Desktop** or **Start Menu** instead. The shortcut runs a tiny trusted local wrapper in `%LOCALAPPDATA%\UCLAssets\` so Windows stops showing network security warnings.

### PowerShell Execution Policy or corporate IT security blocks the script
- UCLAssets launches PowerShell with `-ExecutionPolicy Bypass` (which works on most standard Windows 10/11 machines without admin rights).
- If your IT department enforces **AllSigned** via Group Policy or **Constrained Language Mode**, ask IT to whitelist or sign the UCLAssets scripts folder (`windows\` or `app\`) or run the optional Node.js host (`npm start`).

### UCLAssets opens in a browser tab instead of a standalone app window
- UCLAssets automatically looks for **Microsoft Edge** (`msedge.exe --app=...`) and then **Google Chrome** (`chrome.exe --app=...`). If neither is found in standard locations, it falls back to your default web browser. Everything still works identically!

### Closing the window didn't stop the background process (or I want to restart cleanly)
- Closing the UCLAssets window automatically shuts down the local PowerShell server within **3–20 seconds**.
- To stop it immediately, click **Quit App** in the bottom-left sidebar, or right-click the **UCLAssets icon** in the Windows system tray (near the clock) → **Exit UCLAssets**.
- Launching UCLAssets again while an instance is already running automatically reuses the existing window (or restarts cleanly if the shared server files were updated).

---

## 3. Shared Catalog & Network Sync Issues

### Status pill says *"Not Connected"* or *"Path is not reachable"*
- Verify you are on the office network or connected to VPN, and that you can browse to the `.uclassets` folder in Windows File Explorer.
- Click the **Status Pill** in the top-right bar (or go to **Settings → Change / Set Catalog Path**) and click **Test Path** to verify reachability and permissions.

### Status pill says *"Read-Only"* (amber) and Edit/Index buttons are disabled
- Your Windows account currently has **Read-Only** NTFS permissions to the shared `.uclassets` folder.
- You can still search, browse, preview, use **Drag Tray**, export PDFs/hatches, and create **Personal Palettes**.
- If you are supposed to edit tags or index folders, ask your BIM manager or IT to grant your account **Modify (Read & Write)** access to the `.uclassets` folder.

### Teammates aren't connecting to the shared catalog automatically on first launch
- Confirm the file is named **`uclassets.config.json`** (not `uclassets.config.example.json`) and is placed in the **root UCLAssets folder** (right next to `UCLAssets.vbs`).
- Double-check that backslashes in JSON are **escaped (doubled)**:
  ```json
  {
    "sharedCatalogPath": "\\\\Server01\\BIM-Library\\.uclassets"
  }
  ```
- Note: `uclassets.config.json` only pre-seeds users who have **not** already chosen a catalog on their PC. Existing users can switch via **Settings → Change / Set Catalog Path**.

### Changes made by a teammate aren't showing up immediately
- UCLAssets polls the shared folder every **~3 seconds** and merges new `ops/*.json` files automatically.
- If a network drive had a brief hiccup, wait a few seconds or reload the window (`F5`). If the catalog has accumulated hundreds of small edits, a Read & Write user can click **Settings → Compact Delta Log Now**.

---

## 4. Revit, CAD & Drag Tray Issues

### Clicking *Open* on a Revit Family (`.rfa`) opens the Family Editor instead of loading it into my project
- That is normal Windows/Revit behavior when opening an `.rfa` directly!
- To **load** a `.rfa` into your open Revit project, use **Drag Tray** (drag from the floating tray onto Revit) or click **Copy Path** and paste it into Revit's **Insert → Load Family** dialog.

### Revit says *"The file was saved in a later version of Revit and cannot be retrieved"*
- Revit cannot open or load files saved in a **newer** year than your installed Revit (e.g., an `RVT 2026` family cannot load into Revit 2024).
- Check the **`RVT 20XX`** badge on the card before loading, or use the **Revit Version** filter dropdown in the Channel to show only compatible versions.

### Drag Tray won't drop a file into Revit or AutoCAD
1. **Check Elevated Privileges (Run as Administrator):** Windows blocks drag-and-drop from a standard app into a program running "As Administrator." Make sure Revit/AutoCAD is launched normally (not elevated), or use **Copy Path** → *Insert → Load Family* as an instant fallback.
2. **Check if the file is marked Missing:** If the source file cannot be reached on disk from your PC (e.g., it was indexed with a mapped drive `Z:\` that you don't have), the Drag Tray cannot drag it. Ask your BIM manager to repair paths to UNC format (`\\Server\...`) under **Broken Paths**.
3. **Only files can be dragged:** Web URL bookmarks cannot be sent to the Drag Tray; click **Open** to launch them in your browser.

---

## 5. Thumbnails, Auto-Tagging & PAT Hatch Issues

### Some Revit `.rvt` detail files show *"No Rasterized Preview"*
- Revit files exported via API (such as Drafting View detail `.rvt` files) often omit an embedded preview image.
- **Quick fix for a single file:** Select it in UCLAssets, take a screenshot (`Win+Shift+S`), and press **`Ctrl+V`** in the Inspector — or drag any `.jpg`/`.png` image onto the card.
- **Batch fix for an entire folder:** Run the bundled Dynamo script (`tools/revit-dynamo/UCLAssets_BatchThumbnails.dyn`) inside Revit to export 1024px `.jpg` thumbnails and `.uclassets.json` callout sidecars, then re-index or sync the Channel.

### A detail or family received an incorrect auto-tag — if I delete it, will it come back?
- **No.** Manually deleting an auto-applied tag marks it as suppressed on that item, so neither **Re-run Auto-Tagging** nor **Stream Watchers** will ever resurrect it.
- To prevent similar false positives across an entire Channel, verify the Channel's **Auto-Tag Profile** under **Channel Tools → Auto-Tag** (for example, set family libraries to **Families & Products**), or add an `excludePhrases` entry under **Settings → AEC Auto-Tag Taxonomy**.

### My `.rvt` detail wasn't tagged with its callout materials
- Click the item and expand **Extracted Search Text** in the right-hand **Inspector** to check whether a *Dynamo Sidecar* (`.uclassets.json`), *PDF Text* (sidecar `.pdf`), or *Windows OCR* pass has run.
- If only *Filename* text is shown, either run **Channel Tools → Auto-Tag → Scan PDF / OCR Text** (for items with a sidecar `.pdf` or `.jpg`/`.png`) or run the bundled Dynamo script (`tools/revit-dynamo/UCLAssets_BatchThumbnails.dyn`) to export `.uclassets.json` callouts directly from Revit.

### A vendor `.dwg` file wasn't assigned a Manufacturer
- Click the **`Needs Classification`** quick filter pill in the Channel filter bar to isolate unclassified files.
- Tag the item manually, then add the manufacturer name, domain, or product-line alias to **Settings → AEC Auto-Tag Taxonomy** (`aec-taxonomy.json`) and click **Channel Tools → Auto-Tag → Re-run Auto-Tagging** so all existing and future downloads tag automatically.

### Why did my 30-page PDF spec only tag materials from Page 1?
- This is an intentional guardrail in the **Documents & Cut Sheets** profile (scanning only filename, folder, and Page 1 up to 2,000 characters) so incidental mentions on Page 24 of a specification don't pollute your Channel's facet filters. Full-text search still works on extracted text without cluttering tags.

### Indexing a folder found `0 matching files`
- Check **Include Patterns** and **Exclude Patterns** in the Index Folder dialog (leave **Include Patterns** blank to index all file types).
- Note that Revit auto-backups (like `WallDetail.0001.rvt`), temporary Office lock files (`~$Spec.docx`), and `.uclassets.json` metadata sidecars are intentionally skipped from the asset grid.
- Verify the folder path is reachable in Windows File Explorer.

### A `.pat` hatch file won't load into Revit or shows lint warnings
- Select the `.pat` file in UCLAssets to open the **PAT Hatch Manager** in the Inspector.
- Click **Auto-Fix** to automatically repair names longer than 31 characters, lines longer than 80 characters, dash limits, missing trailing blank lines, and missing `;%TYPE=DRAFTING` / `;%TYPE=MODEL` headers.
- If the file contains multiple patterns, click **Split** to break it into clean individual `.pat` files.

---

## 6. Frequently Asked Questions (FAQ)

**Q: Does UCLAssets move, copy, or modify my Revit/CAD files?**  
No. Indexing is 100% non-destructive — files stay in their exact original folders. Deleting an item or Channel in UCLAssets only removes its catalog entry, never the file on disk. *(The only features that write to a file folder are explicit, confirmed actions in the PAT Hatch Manager: Save in Place, Save as Copy, and Split.)*

**Q: Does UCLAssets require an internet connection?**  
No. Everything runs locally on your PC and your internal network share. An internet connection is only used if you add a web URL bookmark and click *Fetch Title* to grab the website's page title/favicon.

**Q: Why are my custom tags not all visible in the Channel filter bar?**  
The filter bar shows the first 8 tag keys by default and groups the rest under **`+N More`**. To bring your favorite tag keys to the front (or hide ones you don't need), open **Channel Tools → Filters** and reorder or hide keys.

**Q: Can I use UCLAssets on my own computer without a team server?**  
Yes! On first launch, choose **Create New Catalog** and pick any local folder (such as `C:\Users\YourName\UCLAssets-Catalog`), then create Channels pointing to your local folders.
