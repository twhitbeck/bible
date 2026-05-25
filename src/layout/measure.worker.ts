/// <reference lib="webworker" />
import { prepare, layout, type PreparedText } from "@chenglou/pretext";
import { loadBible } from "../data/loader.ts";
import { flatten, type Item } from "../data/flatten.ts";
import type { WorkerRequest, WorkerResponse } from "./types.ts";

declare const self: DedicatedWorkerGlobalScope;

let items: Item[] = [];
// One slot per item; null for items we don't measure (book-title, chapter-num, stanza-break).
let prepared: (PreparedText | null)[] = [];
// Track the font specs prepare() was last called with, so layout knows whether to re-prepare.
let preparedBodyFont = "";
let preparedItalicFont = "";

self.addEventListener("message", async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      const t0 = performance.now();
      const bible = await loadBible(msg.bibleUrl);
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
        for (let i = 0; i < items.length; i++) {
          const it = items[i]!;
          if (it.kind === "prose" || it.kind === "poetry") {
            prepared[i] = prepare(it.plainText, bodyFont);
          } else if (it.kind === "superscription") {
            prepared[i] = prepare(it.plainText, italicFont);
          }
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
            h = layout(prepared[i]!, maxW, lineHeight).height + paragraphSpacing;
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
