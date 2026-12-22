import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, withTokenQuery } from '../api/client';
import type { ContentItem } from '../types/catalog';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const attemptedItemIds = new Set<string>();
let running = false;
const queue: ContentItem[] = [];

function buildPdfTextSignature(item: ContentItem): string {
  return `${item.fileSize}:${item.fileModifiedAt}`;
}

async function extractPage1TextFromPdf(
  pdf: pdfjsLib.PDFDocumentProxy,
  maxChars = 2000
): Promise<string> {
  try {
    const page = await pdf.getPage(1);
    const tc = await page.getTextContent();
    const parts: string[] = [];
    for (const rawItem of tc.items) {
      if ('str' in rawItem && typeof rawItem.str === 'string') {
        const s = rawItem.str.trim();
        if (s) parts.push(s);
      }
    }
    const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
    return joined.length > maxChars ? joined.slice(0, maxChars) : joined;
  } catch {
    return '';
  }
}

export function enqueuePdfThumbnails(
  items: ContentItem[],
  readOnly: boolean,
  onThumbSaved: (itemId: string, thumbnailId: string) => void
): void {
  if (readOnly) return;
  for (const item of items) {
    if (attemptedItemIds.has(item.id)) continue;
    if (item.status !== 'valid') continue;
    const pdfPath =
      item.fileExtension === 'pdf' ? item.filePath : item.metadata.sidecarPdfPath;
    if (!pdfPath) continue;
    const needsThumb = !item.thumbnailId || Boolean(item.metadata.needsPdfThumb);
    const sig = buildPdfTextSignature(item);
    const needsText =
      item.metadata.extractedTextSource !== 'dynamo_sidecar' &&
      (!item.metadata.extractedText || item.metadata.extractedTextSignature !== sig);
    if (!needsThumb && !needsText) continue;

    attemptedItemIds.add(item.id);
    queue.push(item);
  }
  if (!running && queue.length > 0) {
    void processQueue(onThumbSaved);
  }
}

async function processQueue(
  onThumbSaved: (itemId: string, thumbnailId: string) => void
): Promise<void> {
  running = true;
  try {
    while (queue.length > 0) {
      const item = queue.shift()!;
      const pdfPath =
        item.fileExtension === 'pdf' ? item.filePath : item.metadata.sidecarPdfPath;
      if (!pdfPath) continue;

      try {
        const rawUrl = withTokenQuery(`/api/files/raw?path=${encodeURIComponent(pdfPath)}`);
        const res = await fetch(rawUrl);
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();

        const loadingTask = pdfjsLib.getDocument({ data: buf });
        const pdf = await loadingTask.promise;
        const page = await pdf.getPage(1);

        const needsThumb = !item.thumbnailId || Boolean(item.metadata.needsPdfThumb);
        if (needsThumb) {
          const baseVp = page.getViewport({ scale: 1 });
          const targetMax = 720;
          const scale = Math.min(2.2, targetMax / Math.max(baseVp.width, baseVp.height, 1));
          const vp = page.getViewport({ scale });

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
            const saved = await api.saveItemThumb(
              item.id,
              dataUrl,
              item.fileExtension === 'pdf' ? 'pdf' : 'sidecar'
            );
            onThumbSaved(item.id, saved.thumbnailId);
          }
        }

        // Guardrail #2: extract Page 1 text only (never pages 2+)
        const sig = buildPdfTextSignature(item);
        const needsText =
          item.metadata.extractedTextSource !== 'dynamo_sidecar' &&
          (!item.metadata.extractedText || item.metadata.extractedTextSignature !== sig);
        if (needsText) {
          const page1Text = await extractPage1TextFromPdf(pdf, 2000);
          if (page1Text) {
            await api.saveItemExtractedText(item.id, {
              text: page1Text,
              source: 'pdf_text',
              signature: sig,
            });
          }
        }

        await pdf.destroy();
      } catch {
        // Non-fatal: leave metadata fallback card intact
      }
    }
  } finally {
    running = false;
  }
}

export async function scanChannelPdfTexts(
  items: ContentItem[],
  onProgress?: (done: number, total: number) => void
): Promise<{ scanned: number; updated: number; skipped: number }> {
  const targets = items.filter((item) => {
    if (item.itemType !== 'file' || item.status !== 'valid') return false;
    const pdfPath =
      item.fileExtension === 'pdf' ? item.filePath : item.metadata.sidecarPdfPath;
    return Boolean(pdfPath) && item.metadata.extractedTextSource !== 'dynamo_sidecar';
  });

  let scanned = 0;
  let updated = 0;
  let skipped = 0;

  for (let i = 0; i < targets.length; i++) {
    const item = targets[i];
    const pdfPath =
      item.fileExtension === 'pdf' ? item.filePath : item.metadata.sidecarPdfPath!;
    const sig = buildPdfTextSignature(item);
    if (item.metadata.extractedText && item.metadata.extractedTextSignature === sig) {
      skipped += 1;
      onProgress?.(i + 1, targets.length);
      continue;
    }

    try {
      const rawUrl = withTokenQuery(`/api/files/raw?path=${encodeURIComponent(pdfPath)}`);
      const res = await fetch(rawUrl);
      if (!res.ok) {
        skipped += 1;
        onProgress?.(i + 1, targets.length);
        continue;
      }
      const buf = await res.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: buf });
      const pdf = await loadingTask.promise;
      const text = await extractPage1TextFromPdf(pdf, 2000);
      await pdf.destroy();
      scanned += 1;
      if (text) {
        const resp = await api.saveItemExtractedText(item.id, {
          text,
          source: 'pdf_text',
          signature: sig,
        });
        if (!resp.skipped) updated += 1;
      }
    } catch {
      skipped += 1;
    }
    onProgress?.(i + 1, targets.length);
  }

  return { scanned, updated, skipped };
}
