import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const docsDir = path.join(root, 'docs');

const MANUAL_SECTIONS = [
  { file: '01-getting-started.md', label: '1. Getting Started' },
  { file: '02-user-guide.md', label: '2. Everyday User Guide' },
  { file: '03-revit-cad-and-hatch-workflows.md', label: '3. Revit, CAD & Hatch Workflows' },
  { file: '04-team-setup-and-library-admin.md', label: '4. Team Setup & Library Administration' },
  { file: '05-troubleshooting.md', label: '5. Troubleshooting & FAQ' },
];

function findBrowserExecutable() {
  const candidates =
    process.platform === 'win32'
      ? [
          `${process.env['ProgramFiles(x86)'] || ''}\\Microsoft\\Edge\\Application\\msedge.exe`,
          `${process.env.ProgramFiles || ''}\\Microsoft\\Edge\\Application\\msedge.exe`,
          `${process.env.ProgramFiles || ''}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env['ProgramFiles(x86)'] || ''}\\Google\\Chrome\\Application\\chrome.exe`,
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error(
    'Could not find Chrome or Microsoft Edge to print PDFs. Install Chrome/Edge or set CHROME_BIN.'
  );
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function renderInline(text, sectionAnchors) {
  // Extract inline code spans first so formatting inside backticks isn't touched
  const codeTokens = [];
  let s = text.replace(/`([^`]+)`/g, (_m, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${escapeHtml(code)}</code>`);
    return `@@CODE_${idx}@@`;
  });

  s = escapeHtml(s);

  // Markdown links [label](href)
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, href) => {
    const cleanHref = href.trim();
    if (sectionAnchors && sectionAnchors.has(cleanHref)) {
      return `<a href="#${sectionAnchors.get(cleanHref)}">${label}</a>`;
    }
    if (/^https?:\/\//i.test(cleanHref)) {
      return `<a href="${cleanHref}">${label}</a>`;
    }
    return `<strong>${label}</strong>`;
  });

  // Bold + italic, bold, italic
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');

  // Restore inline code tokens
  s = s.replace(/@@CODE_(\d+)@@/g, (_m, idx) => codeTokens[Number(idx)]);
  return s;
}

function parseTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableSeparator(line) {
  const t = line.trim();
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(t);
}

function resolveImageDataUri(src) {
  const clean = src.trim();
  if (/^(https?:|data:)/i.test(clean)) return clean;
  const fullPath = path.resolve(docsDir, clean);
  if (!fs.existsSync(fullPath)) return null;
  const ext = path.extname(fullPath).toLowerCase();
  const mime =
    ext === '.svg'
      ? 'image/svg+xml'
      : ext === '.png'
        ? 'image/png'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : 'application/octet-stream';
  const buf = fs.readFileSync(fullPath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function markdownToHtml(md, { sectionId, sectionAnchors, stripNavFooter = true } = {}) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Skip trailing "**Next:** ..." cross-link footer in compiled manual
    if (stripNavFooter && /^\*\*Next:\*\*/.test(trimmed)) {
      i++;
      continue;
    }

    if (!trimmed) {
      i++;
      continue;
    }

    // Standalone Markdown image: ![Caption](images/foo.svg)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const alt = imgMatch[1].trim();
      const src = imgMatch[2].trim();
      const dataUri = resolveImageDataUri(src);
      if (dataUri) {
        out.push(
          `<figure class="ui-figure"><img src="${dataUri}" alt="${escapeHtml(alt)}" />${
            alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : ''
          }</figure>`
        );
      }
      i++;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      // Skip trailing HR right before stripped Next footer
      const nextNonEmpty = lines.slice(i + 1).find((l) => l.trim().length > 0);
      if (stripNavFooter && nextNonEmpty && /^\*\*Next:\*\*/.test(nextNonEmpty.trim())) {
        i++;
        continue;
      }
      out.push('<hr />');
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const rawTitle = hMatch[2].trim();
      const idAttr =
        level === 1 && sectionId ? ` id="${sectionId}"` : ` id="${slugify(rawTitle)}"`;
      out.push(`<h${level}${idAttr}>${renderInline(rawTitle, sectionAnchors)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote / Callout
    if (trimmed.startsWith('>')) {
      const bqLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bqLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const joined = bqLines.join(' ').trim();
      let tone = 'note';
      if (/^\*\*Important/i.test(joined)) tone = 'important';
      else if (/^\*\*Tip/i.test(joined) || /^\*\*Best Practice/i.test(joined)) tone = 'tip';
      out.push(`<div class="callout callout-${tone}">${renderInline(joined, sectionAnchors)}</div>`);
      continue;
    }

    // Markdown table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim().length > 0) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers
        .map((h) => `<th>${renderInline(h, sectionAnchors)}</th>`)
        .join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(
          (r) =>
            `<tr>${headers
              .map((_h, idx) => `<td>${renderInline(r[idx] || '', sectionAnchors)}</td>`)
              .join('')}</tr>`
        )
        .join('')}</tbody>`;
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Ordered or unordered list (supports 1-level nested sub-bullets)
    if (/^(\d+\.\s+|-\s+)/.test(trimmed)) {
      const isOrdered = /^\d+\.\s+/.test(trimmed);
      const tag = isOrdered ? 'ol' : 'ul';
      const items = [];
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (!curTrim) break;
        const topMatch = isOrdered
          ? cur.match(/^\d+\.\s+(.+)$/)
          : cur.match(/^-\s+(.+)$/);
        if (topMatch) {
          items.push({ text: topMatch[1], children: [], codeBlocks: [] });
          i++;
          continue;
        }
        const subMatch = cur.match(/^\s{2,}(?:-\s+|\d+\.\s+)(.+)$/);
        if (subMatch && items.length > 0) {
          items[items.length - 1].children.push(subMatch[1]);
          i++;
          continue;
        }
        // Indented fenced code block inside list item
        if (/^\s{2,}```/.test(cur) && items.length > 0) {
          const codeLines = [];
          i++;
          while (i < lines.length && !/^\s*```/.test(lines[i])) {
            codeLines.push(lines[i].replace(/^\s{1,4}/, ''));
            i++;
          }
          if (i < lines.length) i++;
          items[items.length - 1].codeBlocks.push(codeLines.join('\n'));
          continue;
        }
        // Continuation line indented under current list item
        if (/^\s{2,}\S/.test(cur) && items.length > 0) {
          items[items.length - 1].text += ' ' + curTrim;
          i++;
          continue;
        }
        break;
      }
      const liHtml = items
        .map((it) => {
          const sub =
            it.children.length > 0
              ? `<ul>${it.children
                  .map((c) => `<li>${renderInline(c, sectionAnchors)}</li>`)
                  .join('')}</ul>`
              : '';
          const codes =
            it.codeBlocks.length > 0
              ? it.codeBlocks
                  .map((cb) => `<pre><code>${escapeHtml(cb)}</code></pre>`)
                  .join('')
              : '';
          return `<li>${renderInline(it.text, sectionAnchors)}${codes}${sub}</li>`;
        })
        .join('');
      out.push(`<${tag}>${liHtml}</${tag}>`);
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (i < lines.length) {
      const l = lines[i];
      const t = l.trim();
      if (
        !t ||
        /^---+$/.test(t) ||
        t.startsWith('#') ||
        t.startsWith('>') ||
        t.startsWith('```') ||
        /^(\d+\.\s+|-\s+)/.test(t) ||
        (t.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(t);
      i++;
    }
    if (paraLines.length > 0) {
      out.push(`<p>${renderInline(paraLines.join(' '), sectionAnchors)}</p>`);
    }
  }

  return out.join('\n');
}

function getBrandLogoDataUri() {
  const svgPath = path.join(root, 'public', 'favicon.svg');
  if (!fs.existsSync(svgPath)) return '';
  const svg = fs.readFileSync(svgPath, 'utf8');
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function buildStyles(compact = false) {
  return `
    @page {
      size: letter;
      margin: ${compact ? '0.55in 0.6in 0.6in 0.6in' : '0.7in 0.72in 0.75in 0.72in'};
    }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #1a222d;
      font-size: ${compact ? '9.3pt' : '10pt'};
      line-height: ${compact ? '1.42' : '1.52'};
      margin: 0;
    }
    a { color: #2774AE; text-decoration: none; }
    h1 {
      font-size: ${compact ? '17pt' : '19pt'};
      color: #163a5f;
      border-bottom: 2px solid #2774AE;
      padding-bottom: 5px;
      margin: ${compact ? '0 0 10px 0' : '0 0 12px 0'};
      break-after: avoid;
    }
    h2 {
      font-size: ${compact ? '11.5pt' : '13pt'};
      color: #1e4e79;
      margin: ${compact ? '13px 0 6px 0' : '18px 0 8px 0'};
      break-after: avoid;
    }
    h3 {
      font-size: ${compact ? '10pt' : '10.8pt'};
      color: #243447;
      margin: ${compact ? '9px 0 4px 0' : '13px 0 5px 0'};
      break-after: avoid;
    }
    p { margin: 0 0 ${compact ? '7px' : '9px'} 0; }
    ul, ol { margin: 0 0 ${compact ? '8px' : '10px'} 0; padding-left: 20px; }
    li { margin-bottom: ${compact ? '3px' : '4px'}; }
    li ul { margin-top: 3px; margin-bottom: 3px; }
    hr { border: none; border-top: 1px solid #d9e2ec; margin: ${compact ? '10px 0' : '14px 0'}; }
    code {
      font-family: "Cascadia Code", "Consolas", "SFMono-Regular", Menlo, monospace;
      font-size: 0.88em;
      background: #f0f4f8;
      color: #102a43;
      padding: 1px 4px;
      border-radius: 3px;
      border: 1px solid #e2e8f0;
    }
    pre {
      background: #f5f7fa;
      border: 1px solid #d9e2ec;
      border-left: 3px solid #2774AE;
      border-radius: 5px;
      padding: 9px 11px;
      margin: 8px 0 11px 0;
      overflow-x: auto;
      break-inside: avoid;
    }
    pre code {
      background: transparent;
      border: none;
      padding: 0;
      font-size: 8.5pt;
      line-height: 1.42;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 8px 0 12px 0;
      font-size: ${compact ? '8.6pt' : '9.2pt'};
      break-inside: avoid;
    }
    th {
      background: #2774AE;
      color: #ffffff;
      text-align: left;
      padding: ${compact ? '5px 7px' : '6px 8px'};
      font-weight: 600;
      border: 1px solid #2774AE;
    }
    td {
      padding: ${compact ? '5px 7px' : '6px 8px'};
      border: 1px solid #d9e2ec;
      vertical-align: top;
    }
    tbody tr:nth-child(even) td { background: #f8fafc; }
    .callout {
      padding: ${compact ? '7px 10px' : '9px 12px'};
      border-radius: 5px;
      margin: 8px 0 11px 0;
      font-size: ${compact ? '8.9pt' : '9.5pt'};
      break-inside: avoid;
    }
    .callout-note {
      background: #f0f7fc;
      border: 1px solid #c5dff3;
      border-left: 4px solid #2774AE;
    }
    .callout-tip {
      background: #eefaf4;
      border: 1px solid #bce3cf;
      border-left: 4px solid #1f7a5c;
    }
    .callout-important {
      background: #fff8eb;
      border: 1px solid #f4d49c;
      border-left: 4px solid #c67a00;
    }
    .ui-figure {
      margin: ${compact ? '8px 0 10px 0' : '12px 0 14px 0'};
      padding: ${compact ? '6px' : '8px'};
      background: #f8fafc;
      border: 1px solid #d9e2ec;
      border-radius: 7px;
      text-align: center;
      break-inside: avoid;
    }
    .ui-figure img {
      display: block;
      width: 100%;
      max-height: ${compact ? '3.3in' : '4.4in'};
      height: auto;
      object-fit: contain;
      border-radius: 5px;
    }
    .ui-figure figcaption {
      margin-top: 6px;
      font-size: ${compact ? '8.1pt' : '8.6pt'};
      color: #52606d;
      font-style: italic;
    }
    .banner-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 2px solid #2774AE;
      padding-bottom: 10px;
      margin-bottom: 14px;
    }
    .banner-brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .banner-brand img { width: 32px; height: 32px; }
    .banner-title { font-size: 16pt; font-weight: 700; color: #163a5f; line-height: 1.15; }
    .banner-sub { font-size: 8.8pt; color: #52606d; }
    .banner-meta { text-align: right; font-size: 8.3pt; color: #616e7c; }
    .cover-page {
      min-height: 9.2in;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      page-break-after: always;
    }
    .cover-top {
      padding-top: 0.8in;
    }
    .cover-logo { width: 64px; height: 64px; margin-bottom: 18px; }
    .cover-kicker {
      font-size: 10pt;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #2774AE;
      margin-bottom: 8px;
    }
    .cover-title {
      font-size: 30pt;
      font-weight: 800;
      color: #102a43;
      line-height: 1.12;
      margin: 0 0 12px 0;
    }
    .cover-subtitle {
      font-size: 12.5pt;
      color: #486581;
      max-width: 5.5in;
      line-height: 1.5;
      margin: 0 0 28px 0;
    }
    .toc-box {
      background: #f8fafc;
      border: 1px solid #d9e2ec;
      border-left: 4px solid #2774AE;
      border-radius: 6px;
      padding: 16px 20px;
      margin-top: 12px;
    }
    .toc-title {
      font-size: 11pt;
      font-weight: 700;
      color: #163a5f;
      margin: 0 0 10px 0;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .toc-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .toc-list li {
      padding: 6px 0;
      border-bottom: 1px solid #e4ebf1;
      font-size: 10.5pt;
    }
    .toc-list li:last-child { border-bottom: none; }
    .cover-footer {
      border-top: 1px solid #d9e2ec;
      padding-top: 12px;
      font-size: 8.8pt;
      color: #616e7c;
      display: flex;
      justify-content: space-between;
    }
    .manual-chapter {
      page-break-before: always;
    }
    .manual-chapter:first-of-type {
      page-break-before: auto;
    }
  `;
}

function renderHtmlToPdf(browserBin, html, pdfOutputPath) {
  const tmpHtml = path.join(os.tmpdir(), `uclassets-doc-${Date.now()}-${Math.random().toString(16).slice(2)}.html`);
  fs.writeFileSync(tmpHtml, html, 'utf8');
  try {
    const fileUrl = pathToFileURL(tmpHtml).href;
    execFileSync(
      browserBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--no-pdf-header-footer',
        `--print-to-pdf=${pdfOutputPath}`,
        fileUrl,
      ],
      { stdio: 'pipe' }
    );
  } finally {
    try {
      fs.unlinkSync(tmpHtml);
    } catch {
      // ignore cleanup error
    }
  }
}

const browserBin = process.env.CHROME_BIN || findBrowserExecutable();
const logoUri = getBrandLogoDataUri();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const dateStamp = new Date().toISOString().slice(0, 10);

const sectionAnchors = new Map(
  MANUAL_SECTIONS.map((s) => [s.file, slugify(s.label)])
);

// 1. Build Quick Start PDF (from 01-getting-started.md)
const quickStartMd = fs.readFileSync(path.join(docsDir, '01-getting-started.md'), 'utf8');
const quickStartBody = markdownToHtml(quickStartMd, { stripNavFooter: true })
  // Replace leading H1 with our branded banner header
  .replace(/^<h1[^>]*>.*?<\/h1>/, '');

const quickStartHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>UCLAssets Quick Start Guide</title>
  <style>${buildStyles(true)}</style>
</head>
<body>
  <div class="banner-header">
    <div class="banner-brand">
      ${logoUri ? `<img src="${logoUri}" alt="UCLAssets" />` : ''}
      <div>
        <div class="banner-title">UCLAssets — Quick Start Guide</div>
        <div class="banner-sub">Visual AEC Content Manager for Revit, AutoCAD, Rhino, SketchUp &amp; Hatch Libraries</div>
      </div>
    </div>
    <div class="banner-meta">
      v${escapeHtml(pkg.version || '1.0.0')}<br />
      Full manual: <strong>UCLAssets-User-Manual.pdf</strong>
    </div>
  </div>
  ${quickStartBody}
</body>
</html>`;

const quickStartPdf = path.join(docsDir, 'UCLAssets-Quick-Start.pdf');
renderHtmlToPdf(browserBin, quickStartHtml, quickStartPdf);
console.log(`Generated: ${path.relative(root, quickStartPdf)}`);

// 2. Build Complete User Manual PDF (all 5 guides + Cover & TOC)
const chaptersHtml = MANUAL_SECTIONS.map((sec) => {
  const md = fs.readFileSync(path.join(docsDir, sec.file), 'utf8');
  const html = markdownToHtml(md, {
    sectionId: sectionAnchors.get(sec.file),
    sectionAnchors,
    stripNavFooter: true,
  });
  return `<section class="manual-chapter">${html}</section>`;
}).join('\n');

const manualHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>UCLAssets User Manual</title>
  <style>${buildStyles(false)}</style>
</head>
<body>
  <div class="cover-page">
    <div class="cover-top">
      ${logoUri ? `<img src="${logoUri}" alt="UCLAssets" class="cover-logo" />` : ''}
      <div class="cover-kicker">User Documentation &amp; Team Administration</div>
      <h1 class="cover-title" style="border:none;padding:0;">UCLAssets User Manual</h1>
      <p class="cover-subtitle">
        Complete setup, everyday workflow, Revit &amp; CAD integration, PAT/BHX Hatch Manager,
        team deployment, and troubleshooting guide for locked-down Windows environments.
      </p>

      <div class="toc-box">
        <div class="toc-title">Contents</div>
        <ul class="toc-list">
          ${MANUAL_SECTIONS.map(
            (s) => `<li><a href="#${sectionAnchors.get(s.file)}"><strong>${escapeHtml(s.label)}</strong></a></li>`
          ).join('')}
        </ul>
      </div>
    </div>

    <div class="cover-footer">
      <span><strong>UCLAssets</strong> v${escapeHtml(pkg.version || '1.0.0')} · Zero-Admin Windows AEC Content Manager</span>
      <span>Generated ${dateStamp} from GitHub Markdown docs</span>
    </div>
  </div>

  ${chaptersHtml}
</body>
</html>`;

const manualPdf = path.join(docsDir, 'UCLAssets-User-Manual.pdf');
renderHtmlToPdf(browserBin, manualHtml, manualPdf);
console.log(`Generated: ${path.relative(root, manualPdf)}`);
