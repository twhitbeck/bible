/**
 * Pixel-perfect height measurement: render every text-bearing item in the
 * actual DOM column off-screen and read offsetHeight. Slow (~800 ms cold)
 * but exact — chip anchors line up with rendered positions to the pixel.
 * Warm loads skip this entirely via the IndexedDB cache.
 */

import type { Item } from "../data/flatten.ts";
import { renderItem } from "../view/render.ts";

export type LayoutResult = {
  tops: Float32Array;
  heights: Float32Array;
  totalHeight: number;
};

export type FixedHeights = {
  bookTitle: number;
  chapterNum: number;
  stanzaBreak: number;
};

export function measureItemsInDom(
  items: Item[],
  scrollerBody: HTMLElement,
  fixed: FixedHeights,
): LayoutResult {
  const n = items.length;
  const heights = new Float32Array(n);
  const els: (HTMLElement | null)[] = Array.from({ length: n }, () => null);

  // Build all variable-height items in one fragment so the browser only
  // performs one layout pass for the whole set.
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < n; i++) {
    const it = items[i]!;
    if (it.kind === "book-title") {
      heights[i] = fixed.bookTitle;
      els[i] = null;
    } else if (it.kind === "chapter-num") {
      heights[i] = fixed.chapterNum;
      els[i] = null;
    } else if (it.kind === "stanza-break") {
      heights[i] = fixed.stanzaBreak;
      els[i] = null;
    } else {
      const el = renderItem(it);
      el.style.position = "absolute";
      el.style.top = "-99999px";
      el.style.visibility = "hidden";
      fragment.appendChild(el);
      els[i] = el;
    }
  }
  scrollerBody.appendChild(fragment);

  // Reading offsetHeight forces one layout pass; subsequent reads are
  // cached as long as we don't mutate the tree.
  for (let i = 0; i < n; i++) {
    const el = els[i];
    if (el) heights[i] = el.offsetHeight;
  }

  for (let i = 0; i < n; i++) {
    const el = els[i];
    if (el) scrollerBody.removeChild(el);
  }

  const tops = new Float32Array(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    tops[i] = y;
    y += heights[i]!;
  }
  return { tops, heights, totalHeight: y };
}
