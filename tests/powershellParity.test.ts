import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(process.cwd());

function getAllPs1Files(): string[] {
  const dirs = [path.join(ROOT, 'windows'), path.join(ROOT, 'windows', 'lib')];
  const files: string[] = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const ent of fs.readdirSync(d)) {
      if (ent.endsWith('.ps1')) files.push(path.join(d, ent));
    }
  }
  return files;
}

describe('Windows Zero-.exe PowerShell 5.1 Compatibility & API Parity', () => {
  it('contains no .exe compilation, Add-Type -TypeDefinition, HttpListener, or PS7-only operators', () => {
    const psFiles = getAllPs1Files();
    expect(psFiles.length).toBeGreaterThanOrEqual(6);

    for (const file of psFiles) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text).not.toMatch(/Add-Type\s+[^\r\n]*-TypeDefinition/i);
      expect(text).not.toMatch(/\bcsc\.exe\b/i);
      expect(text).not.toMatch(/System\.Net\.HttpListener/i);
      // Check no PowerShell 7 ternary (? ... :) or null-coalescing (??)
      expect(text).not.toMatch(/\$\w+\s+\?\s+[^:\r\n]+\s+:\s+/);
      expect(text).not.toMatch(/\?\?=/);

      // Basic brace balance check (excluding strings/here-strings roughly by counting lines)
      const openBraces = (text.match(/\{/g) || []).length;
      const closeBraces = (text.match(/\}/g) || []).length;
      expect(openBraces).toBe(closeBraces);
    }
  });

  it('implements all core REST endpoints matching server/api/routes.ts and includes prebuilt windows/web', () => {
    const psHttp = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'HttpServer.ps1'), 'utf8');
    const requiredRoutes = [
      '/api/health',
      '/api/config',
      '/api/config/theme',
      '/api/config/test-path',
      '/api/config/catalog',
      '/api/catalog',
      '/api/sync/status',
      '/api/ops',
      '/api/personal-palettes',
      '/api/index/scan',
      '/api/thumbs/',
      '/api/thumbs/upload',
      '/api/thumbs/item/',
      '/api/files/raw',
      '/api/files/open',
      '/api/files/reveal',
      '/api/files/copy-path',
      '/api/files/pick-folder',
      '/api/files/pick-files',
      '/api/files/verify-paths',
      '/api/paths/replace-preview',
      '/api/paths/replace-apply',
      '/api/url/metadata',
      '/api/stream/sync/',
      '/api/drag-tray/items',
      '/api/drag-tray/open',
      '/api/compact',
      '/api/backup/export',
      '/api/backup/import',
    ];

    for (const route of requiredRoutes) {
      expect(psHttp).toContain(route);
    }

    expect(fs.existsSync(path.join(ROOT, 'windows', 'Launch-UCLAssets.vbs'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'windows', 'web', 'index.html'))).toBe(true);
  });
});
