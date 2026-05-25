import type { Item } from "../data/flatten.ts";
import type { Book } from "../data/types.ts";

type Anchor = { y: number; book: string; chapter: number };

// State machine:
//   rest      — nothing visible (mobile) / faint thumb (desktop)
//   scrolling — full thumb + chip; fades back to rest after FADE_DELAY_MS
//   dragging  — chip enlarged, thumb follows finger, scroll is being scrubbed
type State = "rest" | "scrolling" | "dragging";

const FADE_DELAY_MS = 900;

export class Timeline {
  private scroller: HTMLElement;
  private root: HTMLDivElement;
  private track: HTMLDivElement;
  private thumb: HTMLDivElement;
  private chip: HTMLDivElement;

  private anchors: Anchor[] = [];
  private totalHeight = 0;
  private viewportH = 0;
  private state: State = "rest";
  private fadeTimer = 0;
  private rafPending = false;
  private activePointer: number | null = null;

  constructor(host: HTMLElement, scroller: HTMLElement) {
    this.scroller = scroller;

    this.root = document.createElement("div");
    this.root.className = "timeline";
    this.root.dataset.state = "rest";

    this.track = document.createElement("div");
    this.track.className = "timeline-track";
    this.thumb = document.createElement("div");
    this.thumb.className = "timeline-thumb";
    this.chip = document.createElement("div");
    this.chip.className = "timeline-chip";
    this.chip.textContent = "";

    // Chip sits inside the track so it shares the same coordinate origin as
    // the thumb — both centered on --thumb-y without any reference-frame skew.
    this.track.append(this.thumb, this.chip);
    this.root.append(this.track);
    host.appendChild(this.root);

    scroller.addEventListener("scroll", this.onScroll, { passive: true });
    this.track.addEventListener("pointerdown", this.onPointerDown);
    window.addEventListener("resize", this.onResize);
    this.onResize();
  }

  /** Called after every relayout. Rebuilds anchors and updates display. */
  setLayout(items: Item[], tops: Float32Array, totalHeight: number, books: Book[]): void {
    this.totalHeight = totalHeight;
    this.anchors = buildAnchors(items, tops, books);
    this.update();
  }

  destroy(): void {
    this.scroller.removeEventListener("scroll", this.onScroll);
    this.track.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("resize", this.onResize);
    clearTimeout(this.fadeTimer);
    this.root.remove();
  }

  private setState(s: State): void {
    if (this.state === s) return;
    this.state = s;
    this.root.dataset.state = s;
  }

  private onScroll = (): void => {
    if (this.state !== "dragging") {
      this.setState("scrolling");
      this.scheduleFade();
    }
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.update();
    });
  };

  private onResize = (): void => {
    this.viewportH = this.scroller.clientHeight;
    this.update();
  };

  private scheduleFade(): void {
    clearTimeout(this.fadeTimer);
    this.fadeTimer = window.setTimeout(() => {
      if (this.state === "scrolling") this.setState("rest");
    }, FADE_DELAY_MS);
  }

  private update(): void {
    if (this.totalHeight <= 0 || this.viewportH <= 0) return;
    const scrollTop = this.scroller.scrollTop;
    const trackRect = this.track.getBoundingClientRect();
    const trackH = trackRect.height;

    // Thumb position: linear mapping from scroll to track.
    const scrollMax = Math.max(1, this.totalHeight - this.viewportH);
    const frac = Math.min(1, Math.max(0, scrollTop / scrollMax));
    // Reserve a little inset so the thumb doesn't clip at the edges.
    const inset = 4;
    const usableH = Math.max(0, trackH - inset * 2);
    const thumbY = inset + frac * usableH;
    // Single source of truth for the y position; CSS handles centering for
    // both the thumb (fixed height) and the chip (variable height).
    this.root.style.setProperty("--thumb-y", `${thumbY}px`);

    // Chip text: current anchor.
    const anchor = findAnchor(this.anchors, scrollTop);
    if (anchor) {
      this.chip.textContent = `${anchor.book} ${anchor.chapter}`;
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.activePointer !== null) return;
    this.activePointer = e.pointerId;
    // Pointer capture can throw for synthetic events; production usage is unaffected.
    try {
      this.track.setPointerCapture(e.pointerId);
    } catch {
      /* ignored */
    }
    this.setState("dragging");
    clearTimeout(this.fadeTimer);

    this.track.addEventListener("pointermove", this.onPointerMove);
    this.track.addEventListener("pointerup", this.onPointerUp);
    this.track.addEventListener("pointercancel", this.onPointerUp);

    this.scrubTo(e.clientY);
    e.preventDefault();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointer) return;
    this.scrubTo(e.clientY);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointer) return;
    this.activePointer = null;
    this.track.removeEventListener("pointermove", this.onPointerMove);
    this.track.removeEventListener("pointerup", this.onPointerUp);
    this.track.removeEventListener("pointercancel", this.onPointerUp);
    this.setState("scrolling");
    this.scheduleFade();
  };

  private scrubTo(clientY: number): void {
    const rect = this.track.getBoundingClientRect();
    const inset = 4;
    const usableH = Math.max(1, rect.height - inset * 2);
    const frac = Math.min(1, Math.max(0, (clientY - rect.top - inset) / usableH));
    const scrollMax = Math.max(0, this.totalHeight - this.viewportH);
    this.scroller.scrollTop = frac * scrollMax;
  }
}

function buildAnchors(items: Item[], tops: Float32Array, books: Book[]): Anchor[] {
  const out: Anchor[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind !== "chapter-num") continue;
    const book = books[it.bookIdx];
    if (!book) continue;
    out.push({ y: tops[i]!, book: book.name, chapter: it.chapter });
  }
  return out;
}

/** Largest anchor index whose y <= scrollTop; null if no anchors. */
function findAnchor(anchors: Anchor[], y: number): Anchor | null {
  if (anchors.length === 0) return null;
  if (y < anchors[0]!.y) return anchors[0]!;
  let lo = 0;
  let hi = anchors.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (anchors[mid]!.y <= y) lo = mid + 1;
    else hi = mid;
  }
  return anchors[Math.max(0, lo - 1)] ?? null;
}
