import "./style.css";
import { loadBible } from "./data/loader.ts";
import { flatten } from "./data/flatten.ts";
import { measureItemsInDom, type FixedHeights } from "./layout/measure-dom.ts";
import { getCachedLayout, setCachedLayout, pruneOthers } from "./layout/cache.ts";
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
const PAD_DESKTOP = 48;
const PAD_MOBILE = 44;
// Bump to invalidate caches when the measurement pipeline or font set changes.
const LAYOUT_CACHE_SCHEMA = 5;

const app = document.querySelector<HTMLElement>("#app");
if (!app) throw new Error("#app not found");

const scrollRegion = document.createElement("div");
scrollRegion.className = "scroll-region";
app.appendChild(scrollRegion);

const scrollerEl = document.createElement("div");
scrollerEl.className = "scroller";
scrollerEl.tabIndex = 0;
scrollerEl.setAttribute("role", "document");
scrollerEl.setAttribute("aria-label", "Bible (KJV)");
const scrollerBody = document.createElement("div");
scrollerBody.className = "scroller-body";
scrollerEl.appendChild(scrollerBody);
scrollRegion.appendChild(scrollerEl);

const scroller = new Scroller(scrollerEl, scrollerBody);
const timeline = new Timeline(scrollRegion, scrollerEl);

// EB Garamond must be loaded before we measure or read the cache. If we
// measured with the fallback font and persisted those heights, every
// subsequent reload would render with mismatched anchors. The SW caches the
// font, so warm loads resolve instantly.
const fontsReady = Promise.all([
  document.fonts.load("19px 'EB Garamond'"),
  document.fonts.load("italic 19px 'EB Garamond'"),
]);

const [bible] = await Promise.all([loadBible(BIBLE_URL), fontsReady]);
const items = flatten(bible);

// If the font fetch failed (offline, corrupt file, etc.) we still render —
// but skip the persistent cache so we don't store fallback-font heights.
const fontConfirmed =
  document.fonts.check("19px 'EB Garamond'") && document.fonts.check("italic 19px 'EB Garamond'");

await applyLayout();

const initialRef = parseHash(window.location.hash) ??
  loadStoredRef() ?? { bookId: "GEN", chapter: 1, verse: 1 };
scroller.scrollToIndex(findItemIndex(items, bible, initialRef));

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

// Polyfill scrollend for browsers that lack it (Safari < 18).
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

window.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
  )
    return;

  switch (e.key) {
    case "j": {
      scroller.scrollToIndex(findChapterNum(items, scroller.topVisibleIndex() + 1, +1));
      e.preventDefault();
      break;
    }
    case "k": {
      scroller.scrollToIndex(findChapterNum(items, scroller.topVisibleIndex() - 1, -1));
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

function findChapterNum(arr: typeof items, from: number, step: 1 | -1): number {
  for (let i = from; i >= 0 && i < arr.length; i += step) {
    if (arr[i]!.kind === "chapter-num") return i;
  }
  return step > 0 ? arr.length - 1 : 0;
}

async function applyLayout(): Promise<void> {
  const cfg = computeConfig();
  applyCssVars(cfg);
  // The CSS variables must commit before we render the probe items so
  // they pick up the new font/width.
  await new Promise<void>((r) => requestAnimationFrame(() => r()));

  const fullKey = `${layoutCacheKey(cfg)}::${contentFingerprint(items)}`;
  const cached = fontConfirmed ? await getCachedLayout(fullKey) : null;
  const result =
    cached && cached.heights.length === items.length
      ? cached
      : measureItemsInDom(items, scrollerBody, fixedHeightsOf(cfg));

  if (result !== cached && fontConfirmed) {
    void (async () => {
      await setCachedLayout(fullKey, result);
      await pruneOthers(fullKey);
    })();
  }

  scroller.setLayout(items, result.tops, result.heights, result.totalHeight);
  timeline.setLayout(items, result.tops, result.totalHeight, bible.books);
}

function fixedHeightsOf(cfg: ResolvedConfig): FixedHeights {
  return {
    bookTitle: cfg.bookTitleHeight,
    chapterNum: cfg.chapterNumHeight,
    stanzaBreak: cfg.stanzaBreakHeight,
  };
}

function contentFingerprint(items: ReturnType<typeof flatten>): string {
  let len = 0;
  for (const it of items) if ("plainText" in it) len += it.plainText.length;
  return `${items.length}.${len}`;
}

function layoutCacheKey(cfg: ResolvedConfig): string {
  return `v${LAYOUT_CACHE_SCHEMA}::${BIBLE_URL}::${cfg.columnWidth}::${cfg.bodyFont}::${cfg.italicFont}`;
}

type ResolvedConfig = {
  outerWidth: number;
  columnWidth: number;
  bodyFont: string;
  italicFont: string;
  lineHeight: number;
  italicLineHeight: number;
  paragraphSpacing: number;
  poetrySpacing: number;
  poetryIndentPx: number;
  bookTitleHeight: number;
  chapterNumHeight: number;
  stanzaBreakHeight: number;
};

function computeConfig(): ResolvedConfig {
  const viewport = window.innerWidth;
  const outer = Math.min(viewport, MAX_OUTER_WIDTH);
  const mobile = viewport < MOBILE_BREAKPOINT;
  const text = outer - (mobile ? PAD_MOBILE : PAD_DESKTOP);
  if (mobile) {
    return {
      outerWidth: outer,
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
    };
  }
  return {
    outerWidth: outer,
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
  };
}

function applyCssVars(cfg: ResolvedConfig): void {
  const root = document.documentElement.style;
  root.setProperty("--column-width", `${cfg.outerWidth}px`);
  root.setProperty("--body-font", expandFontWithLineHeight(cfg.bodyFont, cfg.lineHeight));
  root.setProperty("--italic-font", expandFontWithLineHeight(cfg.italicFont, cfg.italicLineHeight));
  root.setProperty("--line-height", `${cfg.lineHeight}px`);
  root.setProperty("--paragraph-spacing", `${cfg.paragraphSpacing}px`);
  root.setProperty("--poetry-spacing", `${cfg.poetrySpacing}px`);
  root.setProperty("--poetry-indent", `${cfg.poetryIndentPx}px`);
  root.setProperty("--book-title-height", `${cfg.bookTitleHeight}px`);
  root.setProperty("--chapter-num-height", `${cfg.chapterNumHeight}px`);
  root.setProperty("--stanza-break-height", `${cfg.stanzaBreakHeight}px`);
}

function expandFontWithLineHeight(font: string, lineHeight: number): string {
  const m = /^(italic\s+)?(\d+(?:\.\d+)?)px\s+(.*)$/.exec(font);
  if (!m) return font;
  const italic = m[1] ?? "";
  const size = m[2];
  const rest = m[3];
  return `${italic}${size}px/${lineHeight}px ${rest}`;
}

registerServiceWorker();
