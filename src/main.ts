import "./style.css";
import { loadBible } from "./data/loader.ts";
import { flatten } from "./data/flatten.ts";
import { measureItemsInDom, type LayoutResult } from "./layout/measure-dom.ts";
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
const FONT_FAMILY = "'EB Garamond', Georgia, serif";
// Bump to invalidate caches when the measurement pipeline or cache key changes.
const LAYOUT_CACHE_SCHEMA = 7;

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
    case "]": {
      scroller.scrollToIndex(findChapterNum(items, scroller.topVisibleIndex() + 1, +1));
      e.preventDefault();
      break;
    }
    case "[": {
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

  const key = layoutCacheKey(cfg);
  const cached = fontConfirmed ? await getCachedLayout(key) : null;
  let result: LayoutResult;
  if (cached && cached.heights.length === items.length) {
    result = cached;
  } else {
    result = measureItemsInDom(items, scrollerBody, cfg.fixedHeights);
    if (fontConfirmed) void persistLayout(key, result);
  }

  scroller.setLayout(items, result.tops, result.heights, result.totalHeight);
  timeline.setLayout(items, result.tops, result.totalHeight, bible.books);
}

async function persistLayout(key: string, layout: LayoutResult): Promise<void> {
  await setCachedLayout(key, layout);
  await pruneOthers(key);
}

function contentFingerprint(): string {
  let len = 0;
  for (const it of items) if ("plainText" in it) len += it.plainText.length;
  return `${items.length}.${len}`;
}

function layoutCacheKey(cfg: ResolvedConfig): string {
  return [
    `v${LAYOUT_CACHE_SCHEMA}`,
    BIBLE_URL,
    cfg.columnWidth,
    cfg.bodyFontSize,
    cfg.italicFontSize,
    cfg.lineHeight,
    cfg.italicLineHeight,
    contentFingerprint(),
  ].join("::");
}

type ResolvedConfig = {
  outerWidth: number;
  columnWidth: number;
  bodyFontSize: number;
  italicFontSize: number;
  lineHeight: number;
  italicLineHeight: number;
  paragraphSpacing: number;
  poetrySpacing: number;
  poetryIndentPx: number;
  fixedHeights: {
    bookTitle: number;
    chapterNum: number;
    stanzaBreak: number;
  };
};

function computeConfig(): ResolvedConfig {
  const viewport = window.innerWidth;
  const outer = Math.min(viewport, MAX_OUTER_WIDTH);
  const mobile = viewport < MOBILE_BREAKPOINT;
  const columnWidth = outer - (mobile ? PAD_MOBILE : PAD_DESKTOP);
  if (mobile) {
    return {
      outerWidth: outer,
      columnWidth,
      bodyFontSize: 18,
      italicFontSize: 16,
      lineHeight: 28,
      italicLineHeight: 23,
      paragraphSpacing: 12,
      poetrySpacing: 3,
      poetryIndentPx: 16,
      fixedHeights: { bookTitle: 108, chapterNum: 96, stanzaBreak: 16 },
    };
  }
  return {
    outerWidth: outer,
    columnWidth,
    bodyFontSize: 19,
    italicFontSize: 17,
    lineHeight: 29,
    italicLineHeight: 24,
    paragraphSpacing: 14,
    poetrySpacing: 4,
    poetryIndentPx: 22,
    fixedHeights: { bookTitle: 144, chapterNum: 124, stanzaBreak: 18 },
  };
}

function applyCssVars(cfg: ResolvedConfig): void {
  const root = document.documentElement.style;
  root.setProperty("--column-width", `${cfg.outerWidth}px`);
  root.setProperty("--body-font", `${cfg.bodyFontSize}px/${cfg.lineHeight}px ${FONT_FAMILY}`);
  root.setProperty(
    "--italic-font",
    `italic ${cfg.italicFontSize}px/${cfg.italicLineHeight}px ${FONT_FAMILY}`,
  );
  root.setProperty("--line-height", `${cfg.lineHeight}px`);
  root.setProperty("--paragraph-spacing", `${cfg.paragraphSpacing}px`);
  root.setProperty("--poetry-spacing", `${cfg.poetrySpacing}px`);
  root.setProperty("--poetry-indent", `${cfg.poetryIndentPx}px`);
  root.setProperty("--book-title-height", `${cfg.fixedHeights.bookTitle}px`);
  root.setProperty("--chapter-num-height", `${cfg.fixedHeights.chapterNum}px`);
  root.setProperty("--stanza-break-height", `${cfg.fixedHeights.stanzaBreak}px`);
}

registerServiceWorker();
