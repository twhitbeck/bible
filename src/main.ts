import "./style.css";
import { loadBible } from "./data/loader.ts";
import { flatten } from "./data/flatten.ts";
import { Measure } from "./layout/measure.ts";
import type { ColumnConfig } from "./layout/types.ts";
import { Scroller } from "./view/scroller.ts";
import { Timeline } from "./view/timeline.ts";
import { registerServiceWorker } from "./pwa/register.ts";
import {
  parseHash,
  formatHash,
  findItemIndex,
  refOfItem,
  loadStoredRef,
  storeRef,
  refsEqual,
  type Ref,
} from "./view/anchor.ts";

const BIBLE_URL = "/bible-kjv.json";
const MAX_OUTER_WIDTH = 624;
const MOBILE_BREAKPOINT = 640;
// Must match --pad-left / --pad-right in style.css.
const PAD_DESKTOP = 48; // 24 + 24
const PAD_MOBILE = 44; // 22 + 22

// ─── DOM scaffolding ─────────────────────────────────────────────
const app = document.querySelector<HTMLElement>("#app");
if (!app) throw new Error("#app not found");

const scrollRegion = document.createElement("div");
scrollRegion.className = "scroll-region";
app.appendChild(scrollRegion);

const scrollerEl = document.createElement("div");
scrollerEl.className = "scroller";
// Make the scroll viewport keyboard-focusable so PageUp/PageDown and arrow
// keys behave like a native scrollable region.
scrollerEl.tabIndex = 0;
scrollerEl.setAttribute("role", "document");
scrollerEl.setAttribute("aria-label", "Bible (KJV)");
const scrollerBody = document.createElement("div");
scrollerBody.className = "scroller-body";
scrollerEl.appendChild(scrollerBody);
scrollRegion.appendChild(scrollerEl);

const scroller = new Scroller(scrollerEl, scrollerBody);
const timeline = new Timeline(scrollRegion, scrollerEl);

// ─── Boot ────────────────────────────────────────────────────────
const measure = new Measure();

// Both main thread and worker need EB Garamond ready before measurement
// runs; otherwise pretext measures a fallback font and rendered lines
// won't match computed heights. Cap the wait so a flaky font fetch can't
// stall first paint forever — we'll re-layout once fonts arrive late.
const fontsReady = Promise.race([
  Promise.all([
    document.fonts.load("19px 'EB Garamond'"),
    document.fonts.load("italic 17px 'EB Garamond'"),
  ]),
  new Promise((resolve) => setTimeout(resolve, 1500)),
]);

const [bible, init] = await Promise.all([
  loadBible(BIBLE_URL),
  measure.init(BIBLE_URL),
  fontsReady,
]);
const items = flatten(bible);
console.log(`[boot] ${init.itemCount} items, worker init ${init.prepareMs.toFixed(0)}ms`);

await applyLayout();

const initialRef = parseHash(window.location.hash) ??
  loadStoredRef() ?? { bookId: "GEN", chapter: 1, verse: 1 };
const initialIdx = findItemIndex(items, bible, initialRef);
scroller.scrollToIndex(initialIdx);
console.log(`[boot] opened at ${formatHash(initialRef)} → item ${initialIdx}`);

// ─── Resize handling with scroll re-anchor ───────────────────────
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(handleResize, 100);
});

async function handleResize(): Promise<void> {
  const anchorIdx = scroller.topVisibleIndex();
  const anchorOff = scroller.topVisibleOffset();
  await applyLayout();
  scroller.restoreAnchor(anchorIdx, anchorOff);
}

// ─── Hash + localStorage sync (driven by scrollend) ──────────────
if (!("onscrollend" in window)) {
  let timer = 0;
  scrollerEl.addEventListener(
    "scroll",
    () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        scrollerEl.dispatchEvent(new Event("scrollend"));
      }, 120);
    },
    { passive: true },
  );
}

let lastSavedRef: Ref | null = null;
scrollerEl.addEventListener("scrollend", saveCurrentRef);

function saveCurrentRef(): void {
  const idx = scroller.topVisibleIndex();
  const ref = refOfItem(items, bible, idx);
  if (lastSavedRef && refsEqual(ref, lastSavedRef)) return;
  lastSavedRef = ref;
  history.replaceState(null, "", formatHash(ref));
  storeRef(ref);
}

window.addEventListener("popstate", () => {
  const ref = parseHash(window.location.hash);
  if (!ref) return;
  scroller.scrollToIndex(findItemIndex(items, bible, ref));
});

// ─── Keyboard navigation (desktop) ───────────────────────────────
window.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  // Skip when user is typing somewhere (no inputs in v1, but defensive).
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;

  switch (e.key) {
    case "j": {
      // Next chapter — first chapter-num strictly after the top-visible item.
      const idx = findChapterNum(items, scroller.topVisibleIndex() + 1, +1);
      scroller.scrollToIndex(idx);
      e.preventDefault();
      break;
    }
    case "k": {
      // Previous chapter — nearest chapter-num strictly before the top-visible
      // item. If we're mid-chapter, this snaps to the current chapter's start;
      // if we're already at a chapter-num, it goes to the previous one.
      const idx = findChapterNum(items, scroller.topVisibleIndex() - 1, -1);
      scroller.scrollToIndex(idx);
      e.preventDefault();
      break;
    }
    case "Home": {
      scrollerEl.scrollTop = 0;
      e.preventDefault();
      break;
    }
    case "End": {
      scrollerEl.scrollTop = scrollerEl.scrollHeight;
      e.preventDefault();
      break;
    }
  }
});

/** Walk in `step` direction from `from` and return the first chapter-num
 *  item's index, clamped to the array bounds. */
function findChapterNum(arr: typeof items, from: number, step: 1 | -1): number {
  for (let i = from; i >= 0 && i < arr.length; i += step) {
    if (arr[i]!.kind === "chapter-num") return i;
  }
  return step > 0 ? arr.length - 1 : 0;
}

// ─── Helpers ─────────────────────────────────────────────────────
async function applyLayout(): Promise<void> {
  const cfg = computeConfig();
  applyCssVars(cfg);
  const t0 = performance.now();
  const result = await measure.layout(cfg.config);
  scroller.setLayout(items, result.tops, result.heights, result.totalHeight);
  timeline.setLayout(items, result.tops, result.totalHeight, bible.books);
  console.log(
    `[layout] outer=${cfg.outerWidth} text=${cfg.config.columnWidth}px ` +
      `totalH=${(result.totalHeight / 1000).toFixed(1)}kpx ` +
      `worker=${result.layoutMs.toFixed(1)}ms rt=${(performance.now() - t0).toFixed(1)}ms`,
  );
}

function computeConfig(): { config: ColumnConfig; outerWidth: number } {
  const viewport = window.innerWidth;
  const outer = Math.min(viewport, MAX_OUTER_WIDTH);
  const mobile = viewport < MOBILE_BREAKPOINT;
  const text = outer - (mobile ? PAD_MOBILE : PAD_DESKTOP);
  if (mobile) {
    return {
      outerWidth: outer,
      config: {
        columnWidth: text,
        bodyFont: "18px 'EB Garamond', Georgia, serif",
        italicFont: "italic 16px 'EB Garamond', Georgia, serif",
        lineHeight: 28,
        italicLineHeight: 23,
        paragraphSpacing: 12,
        poetrySpacing: 3,
        poetryIndentPx: 16,
        bookTitleHeight: 108,
        chapterNumHeight: 96,
        stanzaBreakHeight: 16,
      },
    };
  }
  return {
    outerWidth: outer,
    config: {
      columnWidth: text,
      bodyFont: "19px 'EB Garamond', Georgia, serif",
      italicFont: "italic 17px 'EB Garamond', Georgia, serif",
      lineHeight: 29,
      italicLineHeight: 24,
      paragraphSpacing: 14,
      poetrySpacing: 4,
      poetryIndentPx: 22,
      bookTitleHeight: 144,
      chapterNumHeight: 124,
      stanzaBreakHeight: 18,
    },
  };
}

function applyCssVars({ config, outerWidth }: { config: ColumnConfig; outerWidth: number }): void {
  const root = document.documentElement.style;
  root.setProperty("--column-width", `${outerWidth}px`);
  root.setProperty("--body-font", expandFontWithLineHeight(config.bodyFont, config.lineHeight));
  root.setProperty(
    "--italic-font",
    expandFontWithLineHeight(config.italicFont, config.italicLineHeight),
  );
  root.setProperty("--line-height", `${config.lineHeight}px`);
  root.setProperty("--paragraph-spacing", `${config.paragraphSpacing}px`);
  root.setProperty("--poetry-spacing", `${config.poetrySpacing}px`);
  root.setProperty("--poetry-indent", `${config.poetryIndentPx}px`);
  root.setProperty("--book-title-height", `${config.bookTitleHeight}px`);
  root.setProperty("--chapter-num-height", `${config.chapterNumHeight}px`);
  root.setProperty("--stanza-break-height", `${config.stanzaBreakHeight}px`);
}

/** Take "19px 'EB Garamond', serif" + lineHeight=29 → "19px/29px 'EB Garamond', serif". */
function expandFontWithLineHeight(font: string, lineHeight: number): string {
  const m = /^(italic\s+)?(\d+(?:\.\d+)?)px\s+(.*)$/.exec(font);
  if (!m) return font;
  const italic = m[1] ?? "";
  const size = m[2];
  const rest = m[3];
  return `${italic}${size}px/${lineHeight}px ${rest}`;
}

// Expose for devtools convenience.
(window as unknown as { __bible: unknown }).__bible = { bible, items, scroller, timeline, measure };

registerServiceWorker();
