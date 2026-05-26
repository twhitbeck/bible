import type { Book, Chapter, Block, Segment } from "../src/data/types.ts";

const PROSE_MARKERS = new Set([
  "p",
  "m",
  "mi",
  "pi",
  "pi1",
  "pi2",
  "pi3",
  "nb",
  "li",
  "li1",
  "li2",
  "li3",
  "pc",
  "pr",
  "pmo",
  "pm",
  "pmc",
  "pmr",
  "cls",
]);
const POETRY_INDENT: Record<string, 1 | 2 | 3> = {
  q: 1,
  q1: 1,
  q2: 2,
  q3: 3,
  qm: 1,
  qm1: 1,
  qm2: 2,
  qm3: 3,
};
// Markers whose entire line is dropped (book metadata + editorial headings + refs).
const DROP_LINE = new Set([
  "id",
  "ide",
  "h",
  "rem",
  "sts",
  "usfm",
  "toc1",
  "toc2",
  "toc3",
  "mt",
  "mt1",
  "mt2",
  "mt3",
  "mt4",
  "ms",
  "ms1",
  "ms2",
  "mr",
  "s",
  "s1",
  "s2",
  "s3",
  "s4",
  "sr",
  "sp",
  "r",
  "cl",
  "cp",
  "iex",
]);
// Inline markers whose styling we preserve.
const INLINE_STYLE: Record<string, "added" | "small-caps"> = {
  add: "added",
  sc: "small-caps",
};

export function parseUsfm(id: string, name: string, source: string): Book {
  const chapters: Chapter[] = [];
  let currentChapter: Chapter | null = null;
  let currentBlock: Block | null = null;

  const ensureBlock = () => {
    if (!currentBlock || currentBlock.kind === "stanza-break") {
      currentBlock = { kind: "prose", segments: [] };
      currentChapter?.blocks.push(currentBlock);
    }
  };

  const pushBlock = (block: Block) => {
    if (!currentChapter) return;
    currentChapter.blocks.push(block);
    currentBlock = block;
  };

  const appendContent = (text: string, initialVerseNum?: number) => {
    if (!currentChapter) return;
    ensureBlock();
    const block = currentBlock!;
    if (block.kind === "stanza-break") return;
    if (initialVerseNum !== undefined) {
      block.segments.push({ kind: "verse", num: initialVerseNum });
    }
    // Split on any mid-line \v markers.
    const re = /\\v\s+(\d+)\s*/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const chunk = text.slice(last, m.index);
      for (const s of parseInline(chunk)) block.segments.push(s);
      block.segments.push({ kind: "verse", num: parseInt(m[1]!, 10) });
      last = m.index + m[0].length;
    }
    for (const s of parseInline(text.slice(last))) block.segments.push(s);
  };

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith("\\")) {
      // Bare continuation text.
      appendContent(line);
      continue;
    }
    const m = /^\\(\S+?)(\s+(.*))?$/.exec(line);
    if (!m) continue;
    const marker = m[1]!;
    const rest = m[3]?.trim() ?? "";

    if (marker === "c") {
      const num = parseInt(rest, 10);
      if (Number.isFinite(num)) {
        currentChapter = { num, blocks: [] };
        chapters.push(currentChapter);
        currentBlock = null;
      }
    } else if (marker === "v") {
      const vm = /^(\d+)\s*(.*)$/.exec(rest);
      if (vm) appendContent(vm[2]!, parseInt(vm[1]!, 10));
    } else if (marker === "b") {
      pushBlock({ kind: "stanza-break" });
    } else if (marker === "d") {
      pushBlock({ kind: "superscription", segments: [] });
      if (rest) appendContent(rest);
    } else if (marker in POETRY_INDENT) {
      pushBlock({ kind: "poetry", indent: POETRY_INDENT[marker]!, segments: [] });
      if (rest) appendContent(rest);
    } else if (PROSE_MARKERS.has(marker)) {
      pushBlock({ kind: "prose", segments: [] });
      if (rest) appendContent(rest);
    } else if (DROP_LINE.has(marker)) {
      // Drop the whole line (and any continuation will be handled by the
      // next paragraph marker resetting the block).
      currentBlock = null;
    }
    // Unknown markers fall through silently.
  }

  return { id, name, chapters: chapters.map(cleanChapter) };
}

function cleanChapter(ch: Chapter): Chapter {
  const blocks = ch.blocks.map(cleanBlock).filter((b) => b !== null) as Block[];
  return { num: ch.num, blocks };
}

function cleanBlock(b: Block): Block | null {
  if (b.kind === "stanza-break") return b;
  const segments = compactSegments(b.segments);
  if (segments.length === 0) return null;
  if (segments.every((s) => s.kind === "text" && !s.text.trim())) return null;
  return { ...b, segments } as Block;
}

// `(א) `-style acrostic markers Scrivener added to the CPB Psalms.
// We drop them — they're editorial reading aids, not part of the text.
const ACROSTIC_HEBREW = /\(\s*[א-ת]\s*\)\s?/g;

function compactSegments(segs: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) {
    if (s.kind === "text") {
      const text = s.text.replace(ACROSTIC_HEBREW, "").replace(/\s+/g, " ");
      if (!text) continue;
      const prev = out[out.length - 1];
      if (prev?.kind === "text" && prev.style === s.style) {
        // Merge adjacent same-style text runs, preserving exactly one space between.
        prev.text = prev.text.replace(/\s+$/, "") + " " + text.replace(/^\s+/, "");
        continue;
      }
      out.push({ kind: "text", text, ...(s.style ? { style: s.style } : {}) });
    } else {
      out.push(s);
    }
  }
  // Trim outer whitespace from the first and last text runs.
  const first = out[0];
  if (first?.kind === "text") first.text = first.text.replace(/^\s+/, "");
  const lastIdx = out.length - 1;
  const last = out[lastIdx];
  if (last?.kind === "text") last.text = last.text.replace(/\s+$/, "");
  return out;
}

function parseInline(text: string): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  let buf = "";

  const flush = () => {
    if (buf) {
      out.push({ kind: "text", text: buf });
      buf = "";
    }
  };

  while (i < text.length) {
    if (text[i] !== "\\") {
      buf += text[i++];
      continue;
    }
    // Skip orphan close markers like "\sc*" that appear without an open.
    const closeMatch = /^\\(\S+?)\*/.exec(text.slice(i));
    if (closeMatch && !looksLikeOpenMarker(text, i)) {
      i += closeMatch[0].length;
      continue;
    }
    const openMatch = /^\\(\S+?)(\s+|$)/.exec(text.slice(i));
    if (!openMatch) {
      buf += text[i++];
      continue;
    }
    const marker = openMatch[1]!;
    const contentStart = i + openMatch[0].length;
    const closeStr = `\\${marker}*`;
    const closeIdx = text.indexOf(closeStr, contentStart);
    if (closeIdx === -1) {
      // Malformed inline marker — keep text after the marker, drop the marker itself.
      i += openMatch[0].length;
      continue;
    }
    flush();
    const inner = text.slice(contentStart, closeIdx);
    const style = INLINE_STYLE[marker];
    const innerSegs = parseInline(inner);
    for (const s of innerSegs) {
      if (s.kind === "text" && style) {
        out.push({ kind: "text", text: s.text, style });
      } else {
        out.push(s);
      }
    }
    i = closeIdx + closeStr.length;
  }
  flush();
  return out;
}

function looksLikeOpenMarker(text: string, i: number): boolean {
  // Heuristic: at position i, treat \name as an open if there's a matching \name* later.
  const m = /^\\(\S+?)\s/.exec(text.slice(i));
  if (!m) return false;
  return text.indexOf(`\\${m[1]}*`, i) !== -1;
}
