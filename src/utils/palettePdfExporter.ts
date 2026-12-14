import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { withTokenQuery } from '../api/client';
import type { CommentItem, ContentItem } from '../types/catalog';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'tif', 'tiff']);

export async function exportPaletteToPdf(params: {
  paletteName: string;
  items: ContentItem[];
  commentsByItem: Record<string, CommentItem[]>;
  channelNames: Record<string, string>;
}): Promise<Uint8Array> {
  const outDoc = await PDFDocument.create();
  const fontRegular = await outDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await outDoc.embedFont(StandardFonts.HelveticaBold);

  // Cover / Index Page
  const cover = outDoc.addPage([612, 792]);
  cover.drawRectangle({ x: 0, y: 716, width: 612, height: 76, color: rgb(0.153, 0.455, 0.682) });
  cover.drawText('UCLAssets Palette Export', {
    x: 40,
    y: 752,
    size: 18,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  cover.drawText(params.paletteName, {
    x: 40,
    y: 730,
    size: 12,
    font: fontRegular,
    color: rgb(0.9, 0.95, 1),
  });
  cover.drawText(
    `Generated ${new Date().toLocaleDateString()} • ${params.items.length} asset(s)`,
    { x: 40, y: 690, size: 10.5, font: fontRegular, color: rgb(0.35, 0.4, 0.46) }
  );

  let cy = 662;
  for (let i = 0; i < params.items.length && cy > 54; i++) {
    const item = params.items[i];
    const ch = params.channelNames[item.channelId] ?? 'Channel';
    const ver =
      item.metadata.revitVersion
        ? `Revit ${item.metadata.revitVersion}`
        : item.metadata.dwgVersion || item.fileExtension.toUpperCase();
    const line = `${i + 1}. ${item.displayName}  [${ver}]  —  ${ch}`;
    cover.drawText(truncateText(line, 86), {
      x: 40,
      y: cy,
      size: 9.5,
      font: fontRegular,
      color: rgb(0.12, 0.16, 0.2),
    });
    cy -= 15;
  }

  for (const item of params.items) {
    // 1. Native PDF items: embed actual PDF pages
    if (item.fileExtension === 'pdf' && item.status === 'valid') {
      try {
        const res = await fetch(
          withTokenQuery(`/api/files/raw?path=${encodeURIComponent(item.filePath)}`)
        );
        if (res.ok) {
          const bytes = await res.arrayBuffer();
          const srcPdf = await PDFDocument.load(bytes);
          const copiedPages = await outDoc.copyPages(srcPdf, srcPdf.getPageIndices());
          for (const p of copiedPages) outDoc.addPage(p);
          continue;
        }
      } catch {
        // fallback to contact-sheet page if unreadable
      }
    }

    // 2. Image items: full-page visual layout with caption
    if (IMAGE_EXTS.has(item.fileExtension) && item.thumbnailId) {
      try {
        const thumbRes = await fetch(withTokenQuery(`/api/thumbs/${item.thumbnailId}.jpg`));
        if (thumbRes.ok) {
          const jpgBytes = await thumbRes.arrayBuffer();
          const jpg = await outDoc.embedJpg(jpgBytes);
          const page = outDoc.addPage([612, 792]);
          const maxW = 532;
          const maxH = 620;
          const scale = Math.min(maxW / jpg.width, maxH / jpg.height, 1);
          const w = jpg.width * scale;
          const h = jpg.height * scale;
          page.drawImage(jpg, {
            x: (612 - w) / 2,
            y: 120 + (maxH - h) / 2,
            width: w,
            height: h,
          });
          page.drawText(truncateText(item.displayName, 74), {
            x: 40,
            y: 78,
            size: 13,
            font: fontBold,
            color: rgb(0.1, 0.14, 0.18),
          });
          page.drawText(truncateText(item.filePath, 96), {
            x: 40,
            y: 58,
            size: 9,
            font: fontRegular,
            color: rgb(0.4, 0.45, 0.52),
          });
          continue;
        }
      } catch {
        // fall through to contact sheet
      }
    }

    // 3. Non-image / non-PDF items (.rvt, .rfa, .dwg, .skp, .3dm, Office, URL): Thumbnail + Metadata contact sheet
    const page = outDoc.addPage([612, 792]);
    page.drawRectangle({ x: 0, y: 744, width: 612, height: 48, color: rgb(0.12, 0.16, 0.21) });
    page.drawText(truncateText(item.displayName, 64), {
      x: 36,
      y: 762,
      size: 14,
      font: fontBold,
      color: rgb(1, 1, 1),
    });

    const extLabel = item.fileExtension.toUpperCase() || item.itemType.toUpperCase();
    page.drawRectangle({ x: 518, y: 756, width: 58, height: 22, color: rgb(0.153, 0.455, 0.682) });
    page.drawText(extLabel.slice(0, 6), {
      x: 528,
      y: 763,
      size: 10,
      font: fontBold,
      color: rgb(1, 1, 1),
    });

    // Thumbnail frame
    const boxX = 36;
    const boxY = 430;
    const boxW = 540;
    const boxH = 290;
    page.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      color: rgb(0.96, 0.97, 0.98),
      borderColor: rgb(0.84, 0.87, 0.9),
      borderWidth: 1,
    });

    let drewThumb = false;
    if (item.thumbnailId) {
      try {
        const thumbRes = await fetch(withTokenQuery(`/api/thumbs/${item.thumbnailId}.jpg`));
        if (thumbRes.ok) {
          const jpgBytes = await thumbRes.arrayBuffer();
          const jpg = await outDoc.embedJpg(jpgBytes);
          const scale = Math.min((boxW - 24) / jpg.width, (boxH - 24) / jpg.height);
          const w = jpg.width * scale;
          const h = jpg.height * scale;
          page.drawImage(jpg, {
            x: boxX + (boxW - w) / 2,
            y: boxY + (boxH - h) / 2,
            width: w,
            height: h,
          });
          drewThumb = true;
        }
      } catch {
        // ignore
      }
    }
    if (!drewThumb) {
      page.drawText(`No rasterized preview cached (${extLabel})`, {
        x: boxX + 160,
        y: boxY + 140,
        size: 11,
        font: fontRegular,
        color: rgb(0.45, 0.5, 0.56),
      });
    }

    // Metadata block
    let y = 402;
    const drawRow = (label: string, val: string) => {
      if (!val || y < 56) return;
      page.drawText(label, { x: 36, y, size: 9.5, font: fontBold, color: rgb(0.32, 0.37, 0.44) });
      page.drawText(truncateText(val, 78), {
        x: 155,
        y,
        size: 9.5,
        font: fontRegular,
        color: rgb(0.1, 0.14, 0.18),
      });
      y -= 17;
    };

    drawRow('Channel:', params.channelNames[item.channelId] ?? item.channelId);
    drawRow('Source Path:', item.filePath);
    drawRow('Compatibility:', formatCompatibility(item));
    if (item.metadata.revitFamily) drawRow('Revit Family:', item.metadata.revitFamily);
    if (item.metadata.revitType) drawRow('Revit Type:', item.metadata.revitType);
    if (item.metadata.revitSheetNumber) {
      drawRow(
        'Sheet / Detail:',
        `${item.metadata.revitSheetNumber}${item.metadata.revitDetailNumber ? ` / Detail ${item.metadata.revitDetailNumber}` : ''}`
      );
    }
    if (item.metadata.revitSheetName) drawRow('Sheet Name:', item.metadata.revitSheetName);
    drawRow('Status:', item.status === 'broken_path' ? 'Broken Path' : 'Valid');
    if (item.isFlagged) drawRow('QA/QC Flag:', 'Flagged for BIM review');

    y -= 6;
    page.drawText('Tags:', { x: 36, y, size: 9.5, font: fontBold, color: rgb(0.32, 0.37, 0.44) });
    y -= 15;
    for (const [k, vals] of Object.entries(item.tags)) {
      if (y < 60) break;
      drawRow(`  ${k}:`, vals.join(' | '));
    }

    const itemComments = params.commentsByItem[item.id] ?? [];
    if (itemComments.length > 0 && y > 72) {
      y -= 6;
      page.drawText('Comments:', { x: 36, y, size: 9.5, font: fontBold, color: rgb(0.32, 0.37, 0.44) });
      y -= 15;
      for (const c of itemComments.slice(0, 4)) {
        drawRow(`  ${c.author}:`, c.text);
      }
    }
  }

  return await outDoc.save();
}

function formatCompatibility(item: ContentItem): string {
  const parts: string[] = [];
  if (item.metadata.revitVersion) parts.push(`Revit ${item.metadata.revitVersion}`);
  if (item.metadata.revitBuild) parts.push(`Build ${item.metadata.revitBuild}`);
  if (item.metadata.dwgVersion) parts.push(item.metadata.dwgVersion);
  if (item.metadata.skpVersion) parts.push(item.metadata.skpVersion);
  if (item.metadata.rhinoVersion) parts.push(item.metadata.rhinoVersion);
  return parts.join(' • ') || item.fileExtension.toUpperCase();
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/[^\x20-\x7E]/g, '?');
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}...`;
}
