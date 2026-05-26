import type { Item } from "../data/flatten.ts";
import type { Book } from "../data/types.ts";

type Anchor = { y: number; book: string; chapter: number };
type BookMark = { y: number; bookId: string };

// State machine:
//   rest      — pills + ticks + position line visible (desktop only); chip hidden
//   hovering  — chip follows cursor showing the would-jump-to ref (desktop)
//   scrolling — chip appears at the current scroll position (mobile mostly,
//               also desktop while the user isn't hovering); fades after FADE_DELAY_MS
//   dragging  — pointer-driven scrub; chip is at the cursor; scroll follows
type State = "rest" | "hovering" | "scrolling" | "dragging";

const FADE_DELAY_MS = 900;
const LABEL_MIN_SPACING_PX = 22;
const INSET = 4;

export class Timeline {
  private scroller: HTMLElement;
  private root: HTMLDivElement;
  private track: HTMLDivElement;
  private ticksLayer: HTMLDivElement;
  private labelsLayer: HTMLDivElement;
  private position: HTMLDivElement;
  private chip: HTMLDivElement;

  private anchors: Anchor[] = [];
  private bookMarks: BookMark[] = [];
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
    // Slider semantics — screen readers announce position, keyboard users can
    // step through chapters with arrow / page / home / end keys.
    this.track.setAttribute("role", "slider");
    this.track.setAttribute("aria-label", "Jump to chapter");
    this.track.setAttribute("aria-orientation", "vertical");
    this.track.tabIndex = 0;

    this.ticksLayer = document.createElement("div");
    this.ticksLayer.className = "timeline-ticks";

    this.labelsLayer = document.createElement("div");
    this.labelsLayer.className = "timeline-labels";

    this.position = document.createElement("div");
    this.position.className = "timeline-position";

    this.chip = document.createElement("div");
    this.chip.className = "timeline-chip";

    this.track.append(this.ticksLayer, this.labelsLayer, this.position, this.chip);
    this.root.append(this.track);
    host.appendChild(this.root);

    scroller.addEventListener("scroll", this.onScroll, { passive: true });
    this.track.addEventListener("pointerdown", this.onPointerDown);
    this.track.addEventListener("pointermove", this.onPointerMove);
    this.track.addEventListener("pointerleave", this.onPointerLeave);
    // Wheel on the timeline has no scrollable ancestor (scroller is a
    // sibling), so we forward it manually to keep wheel/trackpad behavior
    // identical to scrolling over the text.
    this.track.addEventListener("wheel", this.onWheel, { passive: false });
    this.track.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("resize", this.onResize);
    this.onResize();
  }

  setLayout(items: Item[], tops: Float32Array, totalHeight: number, books: Book[]): void {
    this.totalHeight = totalHeight;
    this.anchors = buildAnchors(items, tops, books);
    this.bookMarks = buildBookMarks(items, tops, books);
    this.renderTicks();
    this.renderLabels();
    this.update();
  }

  destroy(): void {
    this.scroller.removeEventListener("scroll", this.onScroll);
    this.track.removeEventListener("pointerdown", this.onPointerDown);
    this.track.removeEventListener("pointermove", this.onPointerMove);
    this.track.removeEventListener("pointerleave", this.onPointerLeave);
    this.track.removeEventListener("wheel", this.onWheel);
    this.track.removeEventListener("keydown", this.onKeyDown);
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
    // Hover/drag own the chip; don't override.
    if (this.state !== "dragging" && this.state !== "hovering") {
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
    // Label visibility depends on track height; recompute.
    this.renderLabels();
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
    const trackH = this.track.getBoundingClientRect().height;
    const scrollMax = Math.max(1, this.totalHeight - this.viewportH);
    const frac = Math.min(1, Math.max(0, scrollTop / scrollMax));
    const usableH = Math.max(0, trackH - INSET * 2);
    const thumbY = INSET + frac * usableH;
    this.root.style.setProperty("--thumb-y", `${thumbY}px`);
    // When the chip is purely scroll-driven (mobile, or desktop scrolling
    // without hover), park it at the current position line.
    if (this.state === "scrolling") {
      this.setChipY(thumbY);
      this.chip.textContent = this.refTextForY(thumbY);
    }
    // ARIA slider value: current chapter index, with the book/chapter as
    // the user-visible value text.
    if (this.anchors.length > 0) {
      const idx = findAnchorIndex(this.anchors, scrollTop);
      const anchor = this.anchors[idx]!;
      this.track.setAttribute("aria-valuemin", "0");
      this.track.setAttribute("aria-valuemax", String(this.anchors.length - 1));
      this.track.setAttribute("aria-valuenow", String(idx));
      this.track.setAttribute("aria-valuetext", `${anchor.book} ${anchor.chapter}`);
    }
  }

  /** Clamp the chip to the same scrub-mappable range as the indicator
   *  (INSET .. trackH-INSET) so the chip can't visually overshoot Gen 1
   *  at the top or Rev 22 at the bottom. At those extremes the chip body
   *  spills slightly past the timeline; `overflow: clip` on the parent
   *  .scroll-region absorbs that without producing a body scrollbar. */
  private setChipY(y: number): void {
    const trackH = this.track.clientHeight;
    const clamped = Math.max(INSET, Math.min(trackH - INSET, y));
    this.root.style.setProperty("--chip-y", `${clamped}px`);
  }

  /** Map a track-local y back to "Book Chapter" for the chip. */
  private refTextForY(y: number): string {
    const trackH = this.track.clientHeight;
    const usableH = Math.max(1, trackH - INSET * 2);
    const scrollMax = Math.max(0, this.totalHeight - this.viewportH);
    const frac = Math.min(1, Math.max(0, (y - INSET) / usableH));
    const scrollY = frac * scrollMax;
    const anchor = findAnchor(this.anchors, scrollY);
    return anchor ? `${anchor.book} ${anchor.chapter}` : "";
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (this.activePointer === e.pointerId) {
      this.scrubTo(e.clientY);
      return;
    }
    // Touch devices don't fire pointermove without a press, so this branch
    // is effectively mouse-only — exactly what we want for hover preview.
    if (e.pointerType === "mouse") {
      const rect = this.track.getBoundingClientRect();
      const y = e.clientY - rect.top;
      this.setChipY(y);
      this.chip.textContent = this.refTextForY(y);
      this.setState("hovering");
    }
  };

  private onPointerLeave = (): void => {
    if (this.activePointer !== null) return;
    if (this.state === "hovering") this.setState("rest");
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.activePointer !== null) return;
    this.activePointer = e.pointerId;
    try {
      this.track.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events */
    }
    this.setState("dragging");
    clearTimeout(this.fadeTimer);
    this.track.addEventListener("pointerup", this.onPointerUp);
    this.track.addEventListener("pointercancel", this.onPointerUp);
    this.scrubTo(e.clientY);
    e.preventDefault();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointer) return;
    this.activePointer = null;
    this.track.removeEventListener("pointerup", this.onPointerUp);
    this.track.removeEventListener("pointercancel", this.onPointerUp);
    if (e.pointerType === "mouse") {
      // Mouse still over the track — settle back into hover preview.
      this.setState("hovering");
    } else {
      this.setState("scrolling");
      this.scheduleFade();
    }
  };

  private scrubTo(clientY: number): void {
    const rect = this.track.getBoundingClientRect();
    const usableH = Math.max(1, rect.height - INSET * 2);
    const localY = clientY - rect.top;
    const frac = Math.min(1, Math.max(0, (localY - INSET) / usableH));
    const scrollMax = Math.max(0, this.totalHeight - this.viewportH);
    this.scroller.scrollTop = frac * scrollMax;
    // Pin the chip to the finger/cursor during drag (clamped to stay inside
    // the track so it can't overflow at extremes).
    this.setChipY(localY);
    this.chip.textContent = this.refTextForY(localY);
  }

  private onWheel = (e: WheelEvent): void => {
    this.scroller.scrollBy({ left: e.deltaX, top: e.deltaY });
    e.preventDefault();
  };

  /** When the slider has keyboard focus, arrow/page/home/end step through
   *  chapters — matching the global j/k bindings but operable from within
   *  the slider per the ARIA pattern. */
  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.anchors.length === 0) return;
    const scrollTop = this.scroller.scrollTop;
    const cur = findAnchorIndex(this.anchors, scrollTop);
    let target = cur;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowRight":
        target = Math.min(this.anchors.length - 1, cur + 1);
        break;
      case "ArrowUp":
      case "ArrowLeft":
        target = Math.max(0, cur - 1);
        break;
      case "PageDown":
        target = Math.min(this.anchors.length - 1, cur + 10);
        break;
      case "PageUp":
        target = Math.max(0, cur - 10);
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = this.anchors.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    this.scroller.scrollTop = this.anchors[target]!.y;
  };

  /** Ticks and labels share the indicator's coordinate space —
   *  INSET .. trackH - INSET — so the GEN tick lines up with the
   *  indicator at scroll=0 and REV lines up at scroll=max. */
  private trackYForDocY(docY: number): number {
    const trackH = this.track.clientHeight;
    const usableH = Math.max(0, trackH - INSET * 2);
    return INSET + (docY / this.totalHeight) * usableH;
  }

  private renderTicks(): void {
    this.ticksLayer.replaceChildren();
    if (this.totalHeight <= 0 || this.track.clientHeight <= 0) return;
    for (const mark of this.bookMarks) {
      const el = document.createElement("div");
      el.className = "timeline-tick";
      el.style.setProperty("--y", `${this.trackYForDocY(mark.y)}px`);
      this.ticksLayer.appendChild(el);
    }
  }

  /** Greedy filter: a book gets a text label only if there's enough vertical
   *  room next to the previously labeled book — short books degrade to ticks. */
  private renderLabels(): void {
    this.labelsLayer.replaceChildren();
    if (this.totalHeight <= 0) return;
    const trackH = this.track.clientHeight;
    if (trackH <= 0) return;
    let lastY = -Infinity;
    for (const mark of this.bookMarks) {
      const yPx = this.trackYForDocY(mark.y);
      if (yPx - lastY < LABEL_MIN_SPACING_PX) continue;
      const el = document.createElement("div");
      el.className = "timeline-label";
      el.style.setProperty("--y", `${yPx}px`);
      el.textContent = mark.bookId;
      this.labelsLayer.appendChild(el);
      lastY = yPx;
    }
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

function buildBookMarks(items: Item[], tops: Float32Array, books: Book[]): BookMark[] {
  const out: BookMark[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind !== "book-title") continue;
    const book = books[it.bookIdx];
    if (!book) continue;
    out.push({ y: tops[i]!, bookId: book.id });
  }
  return out;
}

function findAnchor(anchors: Anchor[], y: number): Anchor | null {
  if (anchors.length === 0) return null;
  return anchors[findAnchorIndex(anchors, y)] ?? null;
}

function findAnchorIndex(anchors: Anchor[], y: number): number {
  if (anchors.length === 0) return -1;
  if (y < anchors[0]!.y) return 0;
  let lo = 0;
  let hi = anchors.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (anchors[mid]!.y <= y) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}
