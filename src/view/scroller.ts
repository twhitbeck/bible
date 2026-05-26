import { renderItem } from "./render.ts";
import type { Item } from "../data/flatten.ts";

const BUFFER_PX = 800; // render this much above and below the visible viewport

export class Scroller {
  private items: Item[] = [];
  private tops: Float32Array = new Float32Array(0);
  private heights: Float32Array = new Float32Array(0);
  private rendered = new Map<number, HTMLElement>();
  private rafPending = false;

  private container: HTMLElement;
  private body: HTMLElement;

  constructor(container: HTMLElement, body: HTMLElement) {
    this.container = container;
    this.body = body;
    container.addEventListener("scroll", this.onScroll, { passive: true });
  }

  setLayout(items: Item[], tops: Float32Array, heights: Float32Array, totalHeight: number): void {
    this.items = items;
    this.tops = tops;
    this.heights = heights;
    this.body.style.height = `${totalHeight}px`;
    // Drop everything currently rendered — positions are stale.
    for (const el of this.rendered.values()) el.remove();
    this.rendered.clear();
    this.updateViewport();
  }

  scrollToIndex(index: number): void {
    if (index < 0 || index >= this.tops.length) return;
    this.container.scrollTop = this.tops[index]!;
  }

  /** Index of the topmost item visible right now. */
  topVisibleIndex(): number {
    return findIndexAtY(this.tops, this.container.scrollTop);
  }

  /** Fractional offset (0..1) of the scroll position inside the top-visible item. */
  topVisibleOffset(): number {
    const idx = this.topVisibleIndex();
    const h = this.heights[idx] ?? 1;
    if (h <= 0) return 0;
    return (this.container.scrollTop - (this.tops[idx] ?? 0)) / h;
  }

  /** Restore scroll to the same item/offset after a relayout swap. */
  restoreAnchor(index: number, offset: number): void {
    const top = (this.tops[index] ?? 0) + offset * (this.heights[index] ?? 0);
    this.container.scrollTop = top;
  }

  /** Number of DOM nodes currently in the viewport — exposed for diagnostics. */
  renderedCount(): number {
    return this.rendered.size;
  }

  private onScroll = (): void => {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.updateViewport();
    });
  };

  private updateViewport(): void {
    if (this.tops.length === 0) return;
    const scrollTop = this.container.scrollTop;
    const viewportH = this.container.clientHeight;
    const top = Math.max(0, scrollTop - BUFFER_PX);
    const bottom = scrollTop + viewportH + BUFFER_PX;
    const first = findIndexAtY(this.tops, top);
    const last = findIndexAtY(this.tops, bottom);

    for (const [idx, el] of this.rendered) {
      if (idx < first || idx > last) {
        el.remove();
        this.rendered.delete(idx);
      }
    }
    for (let i = first; i <= last; i++) {
      if (this.rendered.has(i)) continue;
      const item = this.items[i];
      if (!item) continue;
      const el = renderItem(item);
      el.style.position = "absolute";
      el.style.top = "0";
      el.style.transform = `translateY(${this.tops[i]!}px)`;
      // left/right come from --pad-left / --pad-right in the stylesheet, so
      // the column inset stays responsive without per-item inline styles.
      this.body.appendChild(el);
      this.rendered.set(i, el);
    }
  }
}

/** Largest index `i` such that `tops[i] <= y`. Returns 0 if y is before the first item. */
function findIndexAtY(tops: Float32Array, y: number): number {
  if (y <= 0 || tops.length === 0) return 0;
  let lo = 0;
  let hi = tops.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tops[mid]! <= y) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}
