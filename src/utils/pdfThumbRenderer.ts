import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, withTokenQuery } from '../api/client';
import type { ContentItem } from '../types/catalog';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const attemptedItemIds = new Set<string>();
let running = false;
const queue: ContentItem[] = [];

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
    if (item.thumbnailId && !item.metadata.needsPdfThumb) continue;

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

        const baseVp = page.getViewport({ scale: 1 });
        const targetMax = 720;
        const scale = Math.min(2.2, targetMax / Math.max(baseVp.width, baseVp.height, 1));
        const vp = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;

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
        await pdf.destroy();
      } catch {
        // Non-fatal: leave metadata fallback card intact
      }
    }
  } finally {
    running = false;
  }
}
