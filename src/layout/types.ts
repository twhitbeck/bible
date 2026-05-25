// Layout configuration: everything the worker needs to translate an Item
// into a pixel height. Phase 2 uses sanity-check defaults; Phase 6 will
// drive these from real typography decisions.
export type ColumnConfig = {
  columnWidth: number;          // text column width in CSS pixels
  bodyFont: string;             // pretext/canvas font spec for prose+poetry
  italicFont: string;           // ditto for superscriptions
  lineHeight: number;           // CSS pixels per line for prose+poetry
  italicLineHeight: number;     // ditto for superscriptions
  paragraphSpacing: number;     // gap after prose/poetry/superscription blocks
  poetryIndentPx: number;       // px per indent level (q1, q2, q3)
  bookTitleHeight: number;      // fixed
  chapterNumHeight: number;     // fixed
  stanzaBreakHeight: number;    // fixed
};

export type InitDone = {
  type: 'init-done';
  id: number;
  itemCount: number;
  prepareMs: number;
};

export type LayoutDone = {
  type: 'layout-done';
  id: number;
  totalHeight: number;
  tops: Float32Array;
  heights: Float32Array;
  layoutMs: number;
};

export type WorkerErr = {
  type: 'error';
  id: number;
  message: string;
};

export type WorkerRequest =
  | { type: 'init';   id: number; bibleUrl: string }
  | { type: 'layout'; id: number; config: ColumnConfig };

export type WorkerResponse = InitDone | LayoutDone | WorkerErr;
