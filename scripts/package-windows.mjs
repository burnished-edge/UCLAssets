import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'dist', 'UCLAssets-Windows');
const appDir = path.join(outDir, 'app');

function copyRecursive(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src)) {
      copyRecursive(path.join(src, ent), path.join(dst, ent));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

if (!fs.existsSync(path.join(root, 'windows', 'web', 'index.html'))) {
  console.error('Error: windows/web/index.html is missing. Run "npm run build" first.');
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });

// Top-level end-user entry files
const rootFiles = [
  'UCLAssets.vbs',
  'UCLAssets.cmd',
  'Install-UCLAssets-Shortcut.cmd',
  'uclassets.config.example.json',
];
for (const file of rootFiles) {
  copyRecursive(path.join(root, file), path.join(outDir, file));
}

// App runtime files under app/
const appFiles = [
  'Start-UCLAssets.ps1',
  'DragTray.ps1',
  'Install-Shortcut.ps1',
];
for (const file of appFiles) {
  copyRecursive(path.join(root, 'windows', file), path.join(appDir, file));
}
copyRecursive(path.join(root, 'windows', 'lib'), path.join(appDir, 'lib'));
copyRecursive(path.join(root, 'windows', 'web'), path.join(appDir, 'web'));

if (fs.existsSync(path.join(root, 'data', 'aec-taxonomy.default.json'))) {
  copyRecursive(
    path.join(root, 'data', 'aec-taxonomy.default.json'),
    path.join(appDir, 'lib', 'aec-taxonomy.default.json')
  );
}

if (fs.existsSync(path.join(root, 'tools'))) {
  copyRecursive(path.join(root, 'tools'), path.join(appDir, 'tools'));
}

// End-user PDF documentation placed right in the root folder for easy discovery on network shares
const docPdfs = ['UCLAssets-Quick-Start.pdf', 'UCLAssets-User-Manual.pdf'];
for (const pdf of docPdfs) {
  const srcPdf = path.join(root, 'docs', pdf);
  if (fs.existsSync(srcPdf)) {
    copyRecursive(srcPdf, path.join(outDir, pdf));
  }
}

const readmeText = [
  'UCLAssets - Zero-Install Windows Team Package',
  '=============================================',
  '',
  'Documentation (Included in This Folder)',
  '---------------------------------------',
  '- UCLAssets-Quick-Start.pdf  : 2-page quick start for first-time users',
  '- UCLAssets-User-Manual.pdf  : Complete user guide, Revit/CAD/PAT workflows & troubleshooting',
  '',
  'Option A: Recommended Team Deployment (Shared Network Drive)',
  '------------------------------------------------------------',
  '1. Copy this entire UCLAssets-Windows folder to a shared network location',
  '   (e.g. \\\\Server\\BIM-Tools\\UCLAssets).',
  '2. (Optional) Copy uclassets.config.example.json to uclassets.config.json',
  '   in this root folder (next to UCLAssets.vbs) and set "sharedCatalogPath"',
  '   to your shared catalog folder (e.g. "\\\\\\\\Server\\\\BIM-Library\\\\.uclassets").',
  '3. Each teammate double-clicks Install-UCLAssets-Shortcut.cmd ONCE.',
  '   - Creates branded UCLAssets shortcuts on Desktop & Start Menu.',
  '   - Zero admin privileges, zero .exe binaries, safe for simultaneous use.',
  '   - Future updates to this shared folder apply automatically to everyone.',
  '',
  'Option B: Direct Launch (No Shortcut)',
  '-------------------------------------',
  '- Double-click UCLAssets.vbs (windowless launch) or UCLAssets.cmd (with console).',
  '',
  'Troubleshooting',
  '---------------',
  '- Startup logs: %LOCALAPPDATA%\\UCLAssets\\startup.log',
  '- Closing the UCLAssets window automatically exits the background service.',
  '',
].join('\r\n');

fs.writeFileSync(path.join(outDir, 'README-Windows.txt'), readmeText, 'utf8');
console.log(`Packaged clean Windows end-user bundle at: ${outDir}`);
