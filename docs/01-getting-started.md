# Getting Started with UCLAssets

Welcome to **UCLAssets** — a visual library browser for architectural, engineering, and construction (AEC) files such as Revit families, detail drawings, AutoCAD blocks, hatch patterns, PDFs, specifications, and reference web links.

> **New to Revit or AVAIL?** You do not need any prior experience with AVAIL or BIM content managers to use UCLAssets. Think of it like a **visual, searchable catalog** sitting on top of your team's existing folders — it never moves, renames, or alters your source files.

---

## 1. What UCLAssets Does (In Plain English)

Instead of digging through dozens of nested Windows network folders trying to guess which Revit family or detail drawing you need, UCLAssets lets you:

- **See visual previews** of Revit (`.rvt`, `.rfa`), AutoCAD (`.dwg`, `.dxf`), SketchUp (`.skp`), Rhino (`.3dm`), hatch patterns (`.pat`, `.bhx`), PDFs, and images before opening them.
- **Check software compatibility at a glance** — see the exact Revit version (e.g., `RVT 2024`) or AutoCAD version directly on each card before you try to load it.
- **Search across every library in milliseconds** by filename, folder, tag, or software version.
- **Drag files straight into Revit, AutoCAD, or Rhino** using the floating **Drag Tray**.
- **Build project kits ("Palettes")** and export them as multi-page PDF handouts or hatch bundles for Revit and Bluebeam Revu.

---

## 2. Five Terms Worth Knowing

UCLAssets uses a few standard content-library terms (familiar to AVAIL users, explained simply here):

| Term | What It Means | Real-World Example |
|---|---|---|
| **Shared Catalog** | The lightweight shared index folder (usually `\.uclassets` on your team's network drive) that stores thumbnails, tags, and notes. | `\\Server\BIM-Library\.uclassets` |
| **Channel** | A library collection that points to one or more folders on your server or PC. Files stay where they are — Channels only index them. | *"Revit Standard Details"*, *"Doors & Hardware"*, *"Hatch Patterns"* |
| **Key Cards** | Big visual category tiles at the top of a Channel so you can click through disciplines or folders like a menu. | *Architecture → Exterior → Curtain Wall* |
| **Palette** | A custom board of up to 200 hand-picked assets gathered from any Channel. Can be **Shared** (visible to your whole team) or **Personal** (saved only on your PC). | *"Luskin Center — Envelope Kit"* |
| **Drag Tray** | A small floating Windows window that stays on top of Revit/CAD so you can drag-and-drop pinned files straight into your open drawing. | Pin 5 door families → drag them into Revit |

> **Tip:** You can open this glossary and the keyboard shortcuts cheat sheet anytime inside the app by clicking the **`?`** icon in the top-right bar.

---

## 3. Installation & Setup on Windows (1 Minute, Zero Admin Rights)

UCLAssets requires **no `.exe` installer** and **no IT admin password**. It runs using built-in Windows PowerShell and opens in a clean app window via Microsoft Edge (or Chrome).

### Recommended: Install Your Desktop & Start Menu Shortcut (One-Time)

1. Open Windows File Explorer and navigate to the **UCLAssets** folder on your team's shared network drive (for example, `\\Server\BIM-Tools\UCLAssets`).
2. Double-click **`Install-UCLAssets-Shortcut.cmd`**.
3. Wait a few seconds for the confirmation dialog:
   - Branded **UCLAssets** shortcuts are created on your **Desktop** and in your **Windows Start Menu**.
   - Click **Yes** when asked *"Launch UCLAssets now?"*

> **Why use the shortcut instead of running directly from the network drive?**  
> The shortcut creates a tiny trusted launcher on your own PC (`%LOCALAPPDATA%\UCLAssets\`) that points back to the shared network folder. This eliminates Windows *"Open File — Security Warning"* popups and ensures you automatically receive future updates whenever your BIM manager updates the shared folder.

### Alternative: Direct Launch (No Shortcut)

If you prefer not to create a shortcut, open the UCLAssets root folder and double-click:
- **`UCLAssets.vbs`** — Launches cleanly with no black command window.
- **`UCLAssets.cmd`** — Launches with a diagnostic console window (helpful if you ever need to troubleshoot startup).

You can also create Desktop and Start Menu shortcuts later from inside the app under **Settings → Create Shortcuts**.

---

## 4. First Launch: Connecting to Your Catalog

![UCLAssets Shared Catalog Folder setup dialog: (1) Join vs. Create mode tabs, (2) Catalog folder path & Browse button, (3) Live Test Path confirmation, (4) Connect buttons](images/ui-setup-catalog.svg)

- **If your BIM manager pre-configured `uclassets.config.json`:** UCLAssets connects automatically to your team's Shared Catalog on first launch. You will immediately see your team's **Channels** on the Home screen.
- **If the "Shared Catalog Folder" dialog appears:**
  1. **Joining an existing team library (most users):**
     - Stay on the **Join Existing Team Catalog** tab *(1)*.
     - Click **Browse** *(2)* (or paste the network folder path your BIM manager gave you, such as `\\Server\BIM-Library\.uclassets`).
     - Click **Test Path** *(4)* to confirm the green box *(3)* says *"Existing catalog found"* and shows whether your access is **Read & Write** or **Read-Only**.
     - Click **Connect to Catalog** *(4)*.
  2. **Creating a brand-new catalog (BIM leads or solo testing):**
     - Switch to the **Create New Catalog** tab.
     - Pick an empty shared folder (for a team) or a local folder such as `C:\Users\YourName\UCLAssets-Catalog` (for trying UCLAssets on your own PC).
     - Enter a **Catalog Name** (e.g., *"UCLA Architecture & BIM Library"*).
     - Click **Create & Open Catalog**.

> **Important:** Connecting to a Shared Catalog folder does **not** scan your Revit or CAD files automatically. Next, open or create a **Channel** and use **Index Folder** to scan your library folders in place.

---

## 5. Your First 5 Minutes in UCLAssets

1. **Browse Channels on Home:** Click any 16:9 Channel card to open it, or filter by **Channel Groups** along the top tabs (e.g., *All Channels*, *Revit*, *AutoCAD*, *Standards*).
2. **Search Everything Instantly:** Press **`/`** on your keyboard (or click the top search bar) and type a keyword like `door`, `curtain wall`, `RVT 2024`, or `brick`.
3. **Inspect an Asset:**
   - **Single-click** any card to open the **Inspector** panel on the right — see its Revit/CAD version, file path, tags, and QA/QC comments.
   - **Double-click** any card to pop open the full-screen **Preview Lightbox** (scroll wheel to zoom, drag to pan, `←` / `→` arrows to step through items).
4. **Use an Asset in Revit or CAD:**
   - Select one or more files and click **Drag Tray** in the top bar (or right-click → **Send to Drag Tray**).
   - Drag the file straight from the floating tray onto your Revit, AutoCAD, or Rhino window.
   - *(See [Revit, CAD & Hatch Workflows](03-revit-cad-and-hatch-workflows.md) for a step-by-step beginner guide to Revit `.rfa` families vs. `.rvt` files.)*
5. **Toggle Helpful Hover Tooltips:** Hover over any button to see what it does. You can turn hover tooltips on or off anytime under **Settings → Hover Tooltips**, and switch between Dark and Light themes with the **Sun/Moon** icon in the top bar.

---

## 6. Closing UCLAssets

Simply **close the UCLAssets app window** like any normal program — the local background service shuts down automatically within a few seconds. You can also stop it immediately by clicking **Quit App** at the bottom of the left sidebar (or right-clicking the UCLAssets icon in the Windows system tray → **Exit UCLAssets**).

---

**Next:** Continue to the [Everyday User Guide](02-user-guide.md) or jump straight to [Revit, CAD & Hatch Workflows](03-revit-cad-and-hatch-workflows.md).
