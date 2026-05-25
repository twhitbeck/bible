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
const COLUMN_PADDING = 32; // 16px each side
const MAX_OUTER_WIDTH = 576;

// ─── DOM scaffolding ─────────────────────────────────────────────
const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("#app not found");

const stats = document.createElement("pre");
stats.className = "stats";
stats.textContent = "loading…";
app.appendChild(stats);

const scrollRegion = document.createElement("div");
scrollRegion.className = "scroll-region";
app.appendChild(scrollRegion);

const scrollerEl = document.createElement("div");
scrollerEl.className = "scroller";
const scrollerBody = document.createElement("div");
scrollerBody.className = "scroller-body";
scrollerEl.appendChild(scrollerBody);
scrollRegion.appendChild(scrollerEl);

const scroller = new Scroller(scrollerEl, scrollerBody);
const timeline = new Timeline(scrollRegion, scrollerEl);

// ─── Boot ────────────────────────────────────────────────────────
const log: string[] = [];
const measure = new Measure();
const bible = await loadBible(BIBLE_URL);
const items = flatten(bible);

const initStart = performance.now();
const init = await measure.init(BIBLE_URL);
log.push(
  `init    items=${init.itemCount}  worker-prep=${init.prepareMs.toFixed(0)}ms  roundtrip=${(performance.now() - initStart).toFixed(0)}ms`,
);

await applyLayout();

// Initial scroll position: hash → localStorage → Gen 1:1
const initialRef = parseHash(window.location.hash) ??
  loadStoredRef() ?? { bookId: "GEN", chapter: 1, verse: 1 };
const initialIdx = findItemIndex(items, bible, initialRef);
scroller.scrollToIndex(initialIdx);
log.push(`opened  ${formatHash(initialRef)}  → item ${initialIdx}`);
flushStats();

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
// Native scrollend (Baseline since 2025-12) waits for momentum/touch to truly
// settle. We polyfill it via a debounced scroll timer for older Safari so the
// downstream listener doesn't care which path fired.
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

// ─── Helpers ─────────────────────────────────────────────────────
async function applyLayout(): Promise<void> {
  const cfg = computeConfig();
  applyCssVars(cfg);
  const t0 = performance.now();
  const result = await measure.layout(cfg.config);
  const elapsed = performance.now() - t0;
  scroller.setLayout(items, result.tops, result.heights, result.totalHeight);
  timeline.setLayout(items, result.tops, result.totalHeight, bible.books);
  log.push(
    `layout  outer=${cfg.outerWidth}  text=${cfg.config.columnWidth}px  totalH=${(result.totalHeight / 1000).toFixed(1)}kpx  ${result.layoutMs.toFixed(1)}ms (rt ${elapsed.toFixed(1)}ms)`,
  );
  flushStats();
  console.group(
    `%c[measure] layout @ ${cfg.outerWidth}px outer / ${cfg.config.columnWidth}px text`,
    "color:#4a9",
  );
  console.log("totalHeight:", `${result.totalHeight.toFixed(0)}px`);
  console.log("layout time:", `${result.layoutMs.toFixed(2)}ms`);
  console.log("rendered nodes:", scroller.renderedCount());
  console.groupEnd();
}

function computeConfig(): { config: ColumnConfig; outerWidth: number } {
  const viewport = window.innerWidth;
  const outer = Math.min(viewport, MAX_OUTER_WIDTH);
  const text = outer - COLUMN_PADDING;
  if (viewport < 600) {
    return {
      outerWidth: outer,
      config: {
        columnWidth: text,
        bodyFont: "17px Georgia, serif",
        italicFont: "italic 15px Georgia, serif",
        lineHeight: 26,
        italicLineHeight: 22,
        paragraphSpacing: 10,
        poetryIndentPx: 14,
        bookTitleHeight: 80,
        chapterNumHeight: 72,
        stanzaBreakHeight: 12,
      },
    };
  }
  return {
    outerWidth: outer,
    config: {
      columnWidth: text,
      bodyFont: "18px Georgia, serif",
      italicFont: "italic 16px Georgia, serif",
      lineHeight: 28,
      italicLineHeight: 24,
      paragraphSpacing: 12,
      poetryIndentPx: 20,
      bookTitleHeight: 96,
      chapterNumHeight: 88,
      stanzaBreakHeight: 14,
    },
  };
}

function applyCssVars({ config, outerWidth }: { config: ColumnConfig; outerWidth: number }): void {
  const root = document.documentElement.style;
  root.setProperty("--column-width", `${outerWidth}px`);
  // Body and italic fonts use CSS shorthand directly; line-height bakes in.
  // We pass pretext a plain "px font-family" so it skips line-height (pretext takes lineHeight separately).
  // For CSS we want "size/lh family"; rebuild from config.
  root.setProperty("--body-font", expandFontWithLineHeight(config.bodyFont, config.lineHeight));
  root.setProperty(
    "--italic-font",
    expandFontWithLineHeight(config.italicFont, config.italicLineHeight),
  );
  root.setProperty("--line-height", `${config.lineHeight}px`);
  root.setProperty("--paragraph-spacing", `${config.paragraphSpacing}px`);
  root.setProperty("--poetry-indent", `${config.poetryIndentPx}px`);
  root.setProperty("--book-title-height", `${config.bookTitleHeight}px`);
  root.setProperty("--chapter-num-height", `${config.chapterNumHeight}px`);
  root.setProperty("--stanza-break-height", `${config.stanzaBreakHeight}px`);
}

/** Take "18px Georgia, serif" + lineHeight=28 → "18px/28px Georgia, serif". */
function expandFontWithLineHeight(font: string, lineHeight: number): string {
  // Match "<size>px <rest>" or "italic <size>px <rest>".
  const m = /^(italic\s+)?(\d+(?:\.\d+)?)px\s+(.*)$/.exec(font);
  if (!m) return font;
  const italic = m[1] ?? "";
  const size = m[2];
  const rest = m[3];
  return `${italic}${size}px/${lineHeight}px ${rest}`;
}

function flushStats(): void {
  stats.textContent = log.slice(-6).join("\n");
}

// Expose for devtools convenience.
(window as unknown as { __bible: unknown }).__bible = { bible, items, scroller, timeline, measure };

// PWA: register the service worker after the page is interactive.
registerServiceWorker();
