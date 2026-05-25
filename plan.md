# plan.md — single-scroll Bible viewer

A single virtualized scroll view of the entire Bible (~750k words, ~31k verses, 1,189 chapters, 66 books) with a Google-Photos-style timeline scrollbar that surfaces the current book/chapter as you scroll.

**Mobile-first, installable, offline-capable.** Reference device: a mid-range phone (iPhone 12-class / Pixel 6-class). Desktop is "the same UI, with a larger column." Shipped as a **PWA**: installable to the home screen, precaches the JSON, fonts, and code on first visit, and works fully offline thereafter. This drives several architectural choices that would otherwise be deferred to polish: measurement runs in a Web Worker, the timeline gesture model is designed for thumbs, responsive width is a layout primitive, and we budget perf against the mobile reference device from day one.

Network is not a constraint on the steady-state experience — only first-install matters, and even there we're optimizing for "good enough to feel native," not for the smallest possible payload.

**Scope for v1: biblical text, book titles, chapter numbers, and verse numbers — beautifully set.** Each book begins with its title (e.g. "Genesis"); each chapter is marked inline by its number (large numeral at the start of the chapter, drop-cap style); everything between is the text proper. _Formatting fidelity is a v1 requirement_, not a polish item:

- Prose paragraphs preserved as paragraphs (no flattening).
- **Poetry lines preserved with indent levels** (USFM `\q1` / `\q2` / `\q3`) and **explicit stanza breaks** (USFM `\b`). Psalms must read like Psalms.
- **KJV inline conventions preserved**: italicized translator-added words (`\add`) and small-caps for the divine name (`\nd LORD`). These are intrinsic to a properly-set KJV.

What's still excluded: editorial section headings, footnotes, cross-references, red-letter words of Christ.

---

## 1. Up-front questions, answered

### 1a. Where do we get the text? (and the ESV problem)

**ESV is a non-starter for this project as designed.** Crossway's standard license is incompatible with rendering the whole Bible on one page:

- You may not **locally store** more than 500 verses or half of any book (whichever is less).
- You may not **display** more than 500 verses or half of any book on a single page.
- Non-commercial use only; cannot be reissued under a permissive license.
- Their published policy is to license organizations, not individuals.

A single-page Bible viewer trivially violates the storage and display caps. A formal license would be required, and they don't grant those to solo developers as a matter of policy. We could use the ESV API for ad-hoc lookups during personal exploration, but we cannot ship a project that has the entire ESV text on one page.

**Default translation: KJV.** Public domain in the US, widely available in clean digital editions, no licensing friction. Early Modern English ("thee", "thou", "saith") is the tradeoff — accepted.

The translation is **pluggable**: a config value picks which preprocessed JSON file to load. Swapping KJV → BSB → WEB → NET is a single-line change plus running the build script against a different source. The viewer code is translation-agnostic.

Other public-domain / freely-licensed options the pluggable design keeps open: **BSB** (Berean Standard Bible, 2022, modern formal-equivalent), **WEB** (World English Bible, modern), **NET** (free use with attribution, modern, extensive translator notes), **ASV** (1901).

### 1b. Is there a standard data format?

Yes — three relevant ones:

| Format   | What it is                                                                                           | Fit for us                               |
| -------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **USFM** | Plaintext markers (`\c 1`, `\v 1`, `\p`, `\q1`, ...). De facto authoring format used by translators. | Source of truth, but verbose to parse.   |
| **USX**  | XML serialization of USFM.                                                                           | Easier to walk than USFM, still verbose. |
| **OSIS** | XML standard for scripture interchange.                                                              | Common but heavyweight.                  |

**We need to parse USFM directly** (or USX), _not_ consume a flattened verse-keyed JSON mirror. Why: the typical `{book, chapter, verse, text}` JSON shape strips every paragraph marker — `\q1`, `\q2`, `\b`, `\add`, `\nd` — and with them every cue needed to set the text beautifully. A poem that was authored as four stanzas across three indent levels comes back as a numbered prose blob.

Plan: parse USFM once at build time into our own structured JSON, ship that as a static asset, parse with `JSON.parse` at boot.

Target JSON shape:

```ts
type Bible = {
  translation: string; // "KJV"
  books: Book[];
};
type Book = {
  id: string; // "GEN"
  name: string; // "Genesis"
  chapters: Chapter[];
};
type Chapter = {
  num: number; // 1-based
  blocks: Block[];
};

// A block is a single laid-out unit: a prose paragraph, a poetic line,
// a psalm-style superscription, or an explicit stanza break.
type Block =
  | { kind: "prose"; segments: Segment[] }
  | { kind: "poetry"; indent: 1 | 2 | 3; segments: Segment[] }
  | { kind: "superscription"; segments: Segment[] } // e.g. "A Psalm of David"
  | { kind: "stanza-break" };

// A segment is a run within a block: a verse-number marker, plain text,
// or a styled text run. Styled runs survive into the rendered DOM as
// <em> / <span class="small-caps">.
type Segment =
  | { kind: "verse"; num: number }
  | { kind: "text"; text: string; style?: "added" | "small-caps" };
```

What the build script keeps and what it drops (mapping verified against the CPB USFM source — see §5):

| USFM marker                                                                                 | Becomes                                                                       |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `\p`, `\m`                                                                                  | `{ kind: "prose" }` block                                                     |
| `\q1`, `\q2`, `\q3`                                                                         | `{ kind: "poetry", indent: 1/2/3 }` block                                     |
| `\b`                                                                                        | `{ kind: "stanza-break" }` block                                              |
| `\d` (psalm/superscription)                                                                 | `{ kind: "superscription" }` block                                            |
| `\v N`                                                                                      | `{ kind: "verse", num: N }` segment                                           |
| `\add ... \add*`                                                                            | `{ kind: "text", style: "added" }` segment                                    |
| `\sc ... \sc*` (small caps — used by CPB for both the divine name and opening-text styling) | `{ kind: "text", style: "small-caps" }` segment                               |
| `\s`, `\s1`, `\s2`, `\ms`, `\r` (headings, refs)                                            | **dropped**                                                                   |
| `\f ... \f*`, `\x ... \x*` (footnotes, cross-refs)                                          | **dropped**                                                                   |
| `\wj ... \wj*` (red letter, if present)                                                     | text kept, style dropped                                                      |
| `\c N`                                                                                      | recorded as chapter boundary; emitted as a `chapter-num` item by `flatten.ts` |

CPB uses only `\q1` (flat poetry). The `indent: 1 | 2 | 3` type stays so other translations can populate it later.

This is small enough to gzip well (a full Bible in plain JSON is ~4–5 MB; gzipped ~1.3 MB).

### 1c. About `chenglou/pretext`

It's a perfect fit. `pretext`:

- Measures multi-line text height **without DOM reflow** (it uses canvas to cache segment widths, then does pure arithmetic for line-breaking).
- Exposes `prepare(text, fontSpec)` once, then `layout(prepared, maxWidth, lineHeight)` is cheap and pure.
- Handles different scripts and breaking rules.

This is exactly what we need to virtualize: every paragraph's pixel height at a given column width can be precomputed deterministically, off the DOM, and cached. No hidden measurement nodes, no IntersectionObserver dances to discover sizes.

---

## 2. Architecture

Vanilla TypeScript + Vite (already scaffolded). No framework. Three layers.

### 2a. Data layer (`src/data/`)

- **`bible.json`** — preprocessed, served from `public/`. Built once via a script (`scripts/build-bible.ts`) that pulls the chosen translation's source (USFM or upstream JSON), normalizes it to the shape above, and writes the file. Build step is offline, not part of `vite dev`.
- **`loader.ts`** — `loadBible(url): Promise<Bible>`. Plain fetch + `JSON.parse`. ~1.3 MB gzipped is fine for a single fetch on app boot; we can revisit streaming later if startup feels slow.
- **`flatten.ts`** — turns the nested `Bible` into a flat array of layout items:

  ```ts
  type Item =
    | { kind: "book-title"; bookIdx: number; name: string }
    | { kind: "chapter-num"; bookIdx: number; chapter: number }
    | {
        kind: "superscription";
        bookIdx: number;
        chapter: number;
        segments: Segment[];
        plainText: string;
      }
    | {
        kind: "prose";
        bookIdx: number;
        chapter: number;
        firstVerse: number;
        lastVerse: number;
        segments: Segment[];
        plainText: string;
      }
    | {
        kind: "poetry";
        bookIdx: number;
        chapter: number;
        firstVerse: number;
        lastVerse: number;
        indent: 1 | 2 | 3;
        segments: Segment[];
        plainText: string;
      }
    | { kind: "stanza-break"; bookIdx: number; chapter: number };
  ```

  One `chapter-num` item is emitted at the start of each chapter (including chapter 1, immediately after the book title). `plainText` is the input to `pretext.prepare`. Book titles, chapter numbers, and stanza breaks have fixed heights from CSS. Prose and poetry items get measured — poetry at a _narrower_ width than prose to account for indentation.

  Open question: should the chapter-1 marker be suppressed (since the book title already implies it)? Traditional Bibles vary. Default: render it, but make it visually subordinate; revisit during typography.

### 2b. Layout/measurement (`src/layout/`)

**Runs in a Web Worker.** On mobile, doing `pretext.prepare` × 30k items and a full-width layout pass on the main thread causes visible jank during boot and during orientation changes. The worker owns the prepared objects and the prefix-sum index; the main thread holds a thin proxy that asks for "what's at y?" / "what's the height?" via `postMessage` (or a `SharedArrayBuffer`-backed view if we need synchronous access during scroll — start with `postMessage`, measure, escalate if needed).

- **`measure.worker.ts`** — wraps `pretext`. On boot, receives the loaded `Bible` JSON; iterates items and calls `prepare(plainText, fontSpec)`; reports progress so the UI can show a brief "preparing…" state on first load (then cache the prepared result in IndexedDB so subsequent loads skip it).
- **`layoutAtWidth(width)`** — given a column width, returns:

  ```ts
  type Sized = { item: Item; height: number; top: number };
  type Layout = {
    width: number;
    items: Sized[];
    totalHeight: number;
    // Prefix-sum tree (or sorted array of tops) for O(log n) "what's at y?".
    findFirstVisible(y: number): number;
  };
  ```

  Heights, by item kind:
  - **prose**: `pretext.layout(prepared, columnWidth, lineHeight)` plus paragraph spacing.
  - **poetry**: `pretext.layout(prepared, columnWidth - indentPx * indentLevel, lineHeight)` plus tighter intra-stanza spacing. Indented poetry lines wrap to a "hanging indent" visually: the wrap continuation aligns with the indent, not the margin. Concretely: we measure at the narrower width and offset the whole block to the right.
  - **superscription**: measured like prose at full width, but with italic/smaller type spec (Psalm descriptors are typically set italic, centered or right-aligned, just below the chapter number).
  - **book-title**: fixed CSS height (display type, generous vertical margin).
  - **chapter-num**: fixed CSS height. Renders as a large numeral (drop-cap style) inset into the start of the chapter's first paragraph; for layout purposes we treat it as its own block with a fixed height that's small enough that the following paragraph visually wraps around it via CSS `float` or `initial-letter` (decided in Phase 5). For measurement we treat it as a discrete vertical slot and accept slight imprecision — fine-tune in typography.
  - **stanza-break**: fixed CSS height (≈ 0.5–1 line of body text).

  We also need to handle inline styled segments — `\add` and `\nd` text runs don't change line-breaking widths significantly (italic and small-caps glyphs are close to roman widths) but for correctness we measure with the styled font spec. In practice we can measure with roman and accept a sub-pixel error; revisit if it causes off-by-one wraps.

- **Width changes** (resize, orientation flip) trigger a worker relayout. The main thread keeps showing the previous layout until the new one returns; we then atomically swap and re-anchor scroll to the user's previous chapter/verse so the page doesn't visually jump.

### 2c. View (`src/view/`)

- **`scroller.ts`** — the virtualized viewport.
  - A scrollable container with a single tall spacer sized to `totalHeight`.
  - On `scroll`, binary-search prefix-sums to find the first visible item, then render a window of `[firstVisible, lastVisible + buffer]` using absolutely positioned children with `transform: translateY(...)`.
  - Recycle DOM nodes between renders to avoid churn (small pool keyed by index).
- **`block.ts`** — renders a single block. Verse numbers render as inline `<sup>` immediately before the verse text. Each verse marker carries an anchor id (`GEN.1.1`). Inline styled segments render as `<em>` (added words) and `<span class="small-caps">` (small caps — covers the divine name and CPB's opening-text styling). Poetry blocks get an indent class (`.q1`, `.q2`, `.q3`) and a hanging-indent wrap rule. Superscriptions render as a small italic block (`<p class="superscription">`).
- **`bookTitle.ts`** — renders a book title with an anchor id (`GEN`).
- **`chapterNum.ts`** — renders the chapter number as a large numeral (drop-cap style) with an anchor id (`GEN.1`).
- **`stanzaBreak.ts`** — emits a single spacer element.
- **`timeline.ts`** — the right-side scrollbar replacement (see §3).

### 2d. Routing / deep links

- URL fragment is the address. `#GEN.1.1` jumps to Genesis 1:1.
- `popstate` and a debounced scroll-position writer keep them in sync.
- On boot, if there's no hash, restore the last-read position from `localStorage`; fall back to `#GEN.1.1` for first-ever visit.

### 2e. PWA shell (`src/pwa/`)

- **`manifest.webmanifest`** — name, short_name, icons (maskable + monochrome), `display: standalone`, theme color matching light/dark, `start_url: "/"`.
- **`sw.ts`** — service worker. Strategy is simple: **precache everything** on `install` (HTML, JS, CSS, fonts, `bible-kjv.json`, icons), then `cache-first` for all requests. Versioned cache name; old caches purged on `activate`. No runtime fetches in steady state — once installed, the app is fully self-contained.
- **`register.ts`** — registers the SW after first paint (so it doesn't compete with critical work on first load); shows a subtle "available offline" toast on first successful install.
- **Update flow**: on a new build, the SW detects a version change and prompts the user with a small "new version available — reload" affordance. We don't auto-reload mid-read; that would lose scroll position.

---

## 3. The timeline scrollbar

The marquee feature. Behavior modeled on iOS Photos (mobile) and Google Photos (desktop).

### Mobile behavior (primary target)

The mobile model is what iOS Photos does, and it matters because it works well with one thumb:

- **At rest**: nothing visible on the right edge — no persistent scrollbar.
- **During scroll**: a slim indicator fades in on the right edge, and a **floating chip** appears next to it showing the current book and chapter ("Genesis 1"). Both fade out ~1 s after scrolling stops.
- **Grab to scrub**: the user can grab the scroll indicator and drag. While dragging, the chip enlarges and tracks the finger; releasing snaps scroll to the target. This is the fast-navigation gesture — drag from Genesis to Revelation without flick-scrolling 66 books.
- **Hit target**: the grab zone is **≥44 pt wide** (iOS HIG) even though the visible indicator is narrower; the wider invisible hit-zone catches imprecise thumbs.
- **Right-edge bias**: track sits on the right edge for right-handed thumb reach. We don't move it left for left-handed users in v1 — note as a future setting.

### Desktop behavior

- Persistent ≈40 px right-edge track, faint until hovered.
- Hover widens the track and reveals book-name labels at proportional positions.
- Click to jump, drag to scrub.
- Same chip behavior — it appears next to the thumb during interaction.

### Mechanics (shared)

- Build a flat **anchor table** at layout time:
  ```ts
  type Anchor = { y: number; book: string; chapter: number };
  ```
  One entry per chapter (~1,189 entries). `y` is the pixel offset of the chapter's first item.
- Scroll handler does a binary search on `y` to determine the current anchor → updates the chip text. Listener is `passive: true` to avoid blocking iOS momentum scroll.
- Track grab/click: maps gesture-y → target scroll-y via the inverse mapping → `scrollTo`.
- During an active drag we **suppress** the normal scroll-driven chip updates (the drag owns the chip).
- `touch-action: pan-y` on the document, `touch-action: none` on the grab zone so the timeline drag doesn't fight the page's vertical scroll.

### Two distinct mappings

These shouldn't be conflated:

1. **Scroll position → label**: cheap, binary search anchors. Used during ordinary scrolling and momentum.
2. **Gesture-y on the track → scroll target**: this is where Photos earns its feel. A linear mapping squashes the Psalms (~10% of the Bible) into a tiny slice and gives 3-chapter books almost no track real estate. We may want a non-linear mapping that gives each book a minimum slice so the user can actually land in Obadiah. Start linear, instrument, adjust.

### iOS Safari specifics

A small list of things that bite if ignored:

- `100vh` includes the URL bar's collapsed-state height; use `100dvh` for the scroll container.
- Momentum scroll fires `scroll` events at irregular cadence; don't assume rAF parity. Drive UI off `scroll` directly with rAF coalescing.
- `overscroll-behavior: contain` on the scroll container prevents pull-to-refresh interfering with our scroll handling.
- Avoid `position: fixed` for the timeline; use `position: sticky` inside the scroll container or render it in a sibling that doesn't sit inside the scroller.

---

## 4. Performance budget

All numbers are for the **mobile reference device** (iPhone 12 / Pixel 6) on a typical home Wi-Fi connection. Desktop should beat these comfortably.

### First install (one-time)

- **Time to first paint of scripture**: <2 s. JSON parse + worker boot + first layout pass. Network is not the dominant cost.
- **Time to fully cached (SW install complete)**: <5 s after first paint. The SW precaches the JSON, fonts, and code in the background; the user doesn't wait for this.
- **JSON parse**: <300 ms on the reference device.
- **`pretext.prepare` across all blocks**: runs in the worker; budget <1.5 s. Stream progress; cache prepared output to IndexedDB so subsequent loads skip it.

### Warm load (every visit after the first)

- **Time to first paint of scripture**: <300 ms. SW serves all assets from cache; worker reads prepared output from IndexedDB; we just measure last viewport, run layout, paint.
- **Offline**: must be 100% functional with the network disabled.

### Steady state

- **Scroll**: 60 fps with ≤30 DOM nodes in the viewport. Scroll handlers are `passive: true` and rAF-coalesced.
- **Timeline drag**: chip-position updates within one frame of the touchmove.
- **Orientation flip**: relayout completes within <250 ms; UI shows the stale layout (with adjusted column width) until the new one swaps in.

JSON size is not a hard cap given the offline model — ship the structured form uncompromised. Gzip will still happen for the first-install fetch.

---

## 5. Build & data prep

- `scripts/build-bible.ts`: node script, run via `pnpm run build:bible <translation>`. Reads upstream **USFM** for the named translation, parses it, emits `public/bible-<id>.json` (e.g. `bible-kjv.json`). Runs offline; output is committed. We are _not_ fetching scripture at runtime.
- A registry maps translation id → upstream USFM source. Adding a translation means adding a registry entry, not editing the viewer.
- USFM parsing: use an existing library (`usfm-grammar` or `usfm-js`) rather than writing one — USFM has enough edge cases that hand-rolling is a tarpit. The build script's real job is the _projection_ from the parsed tree into our `Block`/`Segment` shape.

### KJV source: chosen

**`https://ebible.org/Scriptures/engkjvcpb_usfm.zip`** — F.H.A. Scrivener's 1873 Cambridge Paragraph Bible. eBible.org distributes it as a USFM zip (~1.8 MB), one file per book.

Verified by spot-checking Psalm 23, Genesis 1, Job 38, Isaiah 40:

- Poetry preserved as `\q1` lines (5,362 of them in Psalms alone).
- Stanza breaks (`\b`) preserved (140 in Psalms).
- Translator-added italics (`\add`) preserved (1,774 in Psalms; pervasive in Genesis).
- Psalm superscriptions (`\d`) preserved.
- Small caps (`\sc`) used for both the divine name ("L<small>ORD</small>") and opening-text styling (the "n" of "In" in Genesis 1:1).
- No `\nd`, no `\q2`/`\q3` — the CPB convention is flat `\q1` and `\sc` for small caps.

License: **public domain outside the UK.** The UK "letters patent" restriction is about printing rights inside the UK and does not affect a US-served webapp.

Build script flow:

1. `pnpm run build:bible kjv` → downloads the zip if not present, extracts to a cache dir.
2. Parses each book's USFM with `usfm-grammar`.
3. Projects into our `Block`/`Segment` shape per the marker table in §1b.
4. Writes `public/bible-kjv.json`. The output is committed so the dev loop doesn't re-fetch.

---

## 6. Implementation phases

Each phase ends in something runnable.

**Phase 0 — clear the scaffold.** Remove the Vite demo content from `src/main.ts` and `src/style.css`. Keep the entry points.

**Phase 1 — data.** USFM parser + build script for KJV → `public/bible-kjv.json`. Preserves prose paragraphs, poetry lines with indent, stanza breaks, `\add`, `\nd`. Drops headings, footnotes, cross-refs. Loader. Flattener. A tiny test page that prints `items.length` and dumps Psalm 23 — visually verify stanza/indent structure is intact.

**Phase 2 — measurement.** Wire up `@chenglou/pretext`. Measure prose and poetry (the latter at narrower width). Compute and log `totalHeight`. Sanity-check that height changes as expected when you change column width.

**Phase 3 — virtualized scroller, responsive from the start.** A scrolling viewport that renders only visible blocks. Tested on a real phone, not just devtools emulation. Responsive column width (different leading, font size, indent on narrow viewports). Orientation flip handled. `overscroll-behavior` and `touch-action` set. No timeline yet; keep the native scrollbar. Verify 60 fps on the reference device. Deep-link hashes work.

**Phase 4 — timeline scrollbar.** Mobile gesture model first: fade-in indicator + chip, grab-to-scrub, 44 pt hit target. Then desktop hover behavior on top. Linear mapping first.

**Phase 5 — PWA shell.** Manifest, icons, service worker that precaches everything, IndexedDB caching of prepared layout, last-read-position persistence in `localStorage`, update flow. Verify "add to home screen" works on iOS and Android, and that pulling the network plug doesn't break the app. This is small in code but worth its own phase because mobile-first means offline-first.

**Phase 6 — polish.** Typography pass — this is the soul of the project:

- Body font selection (a real book face: e.g. EB Garamond, Source Serif, Crimson). Self-host with WOFF2, subset to Latin + small-caps glyphs to keep weight down for mobile.
- Italic for `\add` runs; small-caps for `\nd` (use real small-caps from the font, not `font-variant: small-caps` synthetic).
- Verse-number styling (small, muted, superscript, non-selectable when copying).
- Chapter-number styling (large drop-cap numeral; pick between CSS `float` + sized glyph, or `initial-letter` if browser support is acceptable; tune kerning into the first letter of the chapter).
- Poetry hanging indent and stanza spacing.
- Book-title display type, leading, margins.
- Mobile/desktop type scale: same family, distinct sizes/leading/measure tuned for each viewport class.
- Keyboard nav (PgUp/PgDn, j/k, g to jump) — desktop only.
- Dark mode (respect `prefers-color-scheme`; matters for nighttime reading on phones).

**Phase 7 — nice-to-haves (only if asked).** Section headings, search, cross-references, parallel translations, notes/highlights, footnotes from USFM, red-letter words of Christ.

---

## 7. Open questions

_(none currently — source is chosen, mobile is the priority, PWA is in scope)_

---

## 8. Out of scope (for v1)

Audio, multi-version side-by-side, search, highlighting/notes, sharing, study notes, devotional plans, account/sync. The point of v1 is _one beautiful continuous scroll of one translation with a delightful timeline_.
