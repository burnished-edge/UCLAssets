import type { CatalogStore } from '../store/catalogStore.js';
import { rasterizeToJpeg } from './thumbnailService.js';

export interface UrlMetadataResult {
  url: string;
  title: string;
  faviconUrl: string | null;
  thumbnailId: string | null;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

export async function fetchUrlMetadata(
  rawUrl: string,
  store?: CatalogStore
): Promise<UrlMetadataResult> {
  const normalized = /^https?:\/\//i.test(rawUrl.trim())
    ? rawUrl.trim()
    : `https://${rawUrl.trim()}`;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(normalized);
  } catch {
    return { url: rawUrl, title: rawUrl, faviconUrl: null, thumbnailId: null };
  }

  let title = parsedUrl.hostname;
  let faviconUrl: string | null = `${parsedUrl.origin}/favicon.ico`;
  let thumbnailId: string | null = null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);

  try {
    const res = await fetch(parsedUrl.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'UCLAssets/1.0 (+AEC Content Manager)',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
    });
    if (res.ok) {
      const html = await res.text();
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (titleMatch?.[1]) {
        const cleaned = decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' '));
        if (cleaned) title = cleaned;
      }

      const iconMatch = html.match(
        /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>|<link[^>]+href=["']([^"']+)["'][^>]*rel=["'][^"']*icon[^"']*["'][^>]*>/i
      );
      const rawIconHref = iconMatch?.[1] || iconMatch?.[2];
      if (rawIconHref) {
        try {
          faviconUrl = new URL(rawIconHref, parsedUrl).toString();
        } catch {
          // keep default /favicon.ico
        }
      }
    }
  } catch {
    // Graceful offline fallback
  } finally {
    clearTimeout(timeout);
  }

  if (store && faviconUrl && !store.getStatus().readOnly) {
    const iconCtrl = new AbortController();
    const iconTimer = setTimeout(() => iconCtrl.abort(), 3000);
    try {
      const iconRes = await fetch(faviconUrl, { signal: iconCtrl.signal });
      if (iconRes.ok) {
        const arrBuf = await iconRes.arrayBuffer();
        const buf = Buffer.from(arrBuf);
        if (buf.length > 0 && buf.length < 2 * 1024 * 1024) {
          const rast = await rasterizeToJpeg(buf);
          thumbnailId = store.saveThumbJpeg(rast.jpegBuffer);
        }
      }
    } catch {
      // ignore favicon download failure
    } finally {
      clearTimeout(iconTimer);
    }
  }

  return {
    url: parsedUrl.toString(),
    title,
    faviconUrl,
    thumbnailId,
  };
}
