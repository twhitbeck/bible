/// <reference lib="webworker" />
import { prepare, layout, type PreparedText } from "@chenglou/pretext";
import { loadBible } from "../data/loader.ts";
import { flatten, type Item } from "../data/flatten.ts";
import { getCached, setCached, pruneOthers } from "./cache.ts";
import type { WorkerRequest, WorkerResponse } from "./types.ts";

declare const self: DedicatedWorkerGlobalScope;

let items: Item[] = [];
// One slot per item; null for items we don't measure (book-title, chapter-num, stanza-break).
let prepared: (PreparedText | null)[] = [];
// Track the font specs prepare() was last called with, so layout knows whether to re-prepare.
let preparedBodyFont = "";
let preparedItalicFont = "";
let lastBibleUrl = "";
let fontsLoaded: Promise<void> | null = null;

/**
 * Register EB Garamond in the worker's own FontFaceSet so pretext's
 * OffscreenCanvas measurements use the same metrics the document renders
 * with. Without this, canvas falls back to a system serif and the
 * computed line counts drift from what the browser actually paints.
 */
function loadFonts(): Promise<void> {
  if (fontsLoaded) return fontsLoaded;
  fontsLoaded = (async () => {
    try {
      const regular = new FontFace("EB Garamond", 'url("/fonts/eb-garamond-regular.woff2")');
      const italic = new FontFace(
        "EB Garamond",
        'url("/fonts/eb-garamond-italic.woff2")',
        { style: "italic" },
      );
      const [r, i] = await Promise.all([regular.load(), italic.load()]);
      (self as unknown as { fonts: FontFaceSet }).fonts.add(r);
      (self as unknown as { fonts: FontFaceSet }).fonts.add(i);
    } catch {
      /* if the worker can't load fonts we still measure (with fallback) */
    }
  })();
  return fontsLoaded;
}

/** Fingerprints the items array — changes whenever the bible content changes. */
function contentFingerprint(items: Item[]): string {
  let len = 0;
  for (const it of items) if ("plainText" in it) len += it.plainText.length;
  return `${items.length}.${len}`;
}

function cacheKey(bibleUrl: string, bodyFont: string, italicFont: string, fp: string): string {
  return `${bibleUrl}::${bodyFont}::${italicFont}::${fp}`;
}

self.addEventListener("message", async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      const t0 = performance.now();
      lastBibleUrl = msg.bibleUrl;
      // Bible fetch and font load run in parallel.
      const [bible] = await Promise.all([loadBible(msg.bibleUrl), loadFonts()]);
      items = flatten(bible);
      prepared = Array.from({ length: items.length }, () => null);
      const elapsed = performance.now() - t0;
      const res: WorkerResponse = {
        type: "init-done",
        id: msg.id,
        itemCount: items.length,
        prepareMs: elapsed,
      };
      self.postMessage(res);
    } else if (msg.type === "layout") {
      // Re-prepare if fonts changed since last layout (cheap if unchanged).
      const { bodyFont, italicFont } = msg.config;
      if (bodyFont !== preparedBodyFont || italicFont !== preparedItalicFont) {
        const fp = contentFingerprint(items);
        const key = cacheKey(lastBibleUrl, bodyFont, italicFont, fp);
        const cached = await getCached(key);
        if (cached && cached.length === items.length) {
          prepared = cached as (PreparedText | null)[];
        } else {
          for (let i = 0; i < items.length; i++) {
            const it = items[i]!;
            if (it.kind === "prose" || it.kind === "poetry") {
              prepared[i] = prepare(it.plainText, bodyFont);
            } else if (it.kind === "superscription") {
              prepared[i] = prepare(it.plainText, italicFont);
            }
          }
          // Write-through cache; don't block the layout response.
          void (async () => {
            await setCached(key, prepared);
            await pruneOthers(key);
          })();
        }
        preparedBodyFont = bodyFont;
        preparedItalicFont = italicFont;
      }

      const t0 = performance.now();
      const tops = new Float32Array(items.length);
      const heights = new Float32Array(items.length);
      const {
        columnWidth,
        lineHeight,
        italicLineHeight,
        paragraphSpacing,
        poetrySpacing,
        poetryIndentPx,
        bookTitleHeight,
        chapterNumHeight,
        stanzaBreakHeight,
      } = msg.config;
      let y = 0;
      for (let i = 0; i < items.length; i++) {
        const it = items[i]!;
        let h: number;
        switch (it.kind) {
          case "book-title":
            h = bookTitleHeight;
            break;
          case "chapter-num":
            h = chapterNumHeight;
            break;
          case "stanza-break":
            h = stanzaBreakHeight;
            break;
          case "poetry": {
            const maxW = Math.max(40, columnWidth - poetryIndentPx * it.indent);
            h = layout(prepared[i]!, maxW, lineHeight).height + poetrySpacing;
            break;
          }
          case "prose":
            h = layout(prepared[i]!, columnWidth, lineHeight).height + paragraphSpacing;
            break;
          case "superscription":
            h = layout(prepared[i]!, columnWidth, italicLineHeight).height + paragraphSpacing;
            break;
        }
        tops[i] = y;
        heights[i] = h;
        y += h;
      }
      const elapsed = performance.now() - t0;
      const res: WorkerResponse = {
        type: "layout-done",
        id: msg.id,
        totalHeight: y,
        tops,
        heights,
        layoutMs: elapsed,
      };
      self.postMessage(res, [tops.buffer, heights.buffer]);
    }
  } catch (err) {
    const res: WorkerResponse = {
      type: "error",
      id: msg.id,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(res);
  }
});
