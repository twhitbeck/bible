import type { Bible, Segment } from "./types.ts";

export type Item =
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

export function flatten(bible: Bible): Item[] {
  const items: Item[] = [];
  for (let bookIdx = 0; bookIdx < bible.books.length; bookIdx++) {
    const book = bible.books[bookIdx]!;
    items.push({ kind: "book-title", bookIdx, name: book.name });
    for (const chapter of book.chapters) {
      items.push({ kind: "chapter-num", bookIdx, chapter: chapter.num });
      let lastVerse = 0;
      for (const block of chapter.blocks) {
        if (block.kind === "stanza-break") {
          items.push({ kind: "stanza-break", bookIdx, chapter: chapter.num });
          continue;
        }
        const { firstVerse, lastVerse: blockLast } = verseRange(block.segments, lastVerse);
        lastVerse = blockLast;
        const plainText = plainTextOf(block.segments);
        if (block.kind === "superscription") {
          items.push({
            kind: "superscription",
            bookIdx,
            chapter: chapter.num,
            segments: block.segments,
            plainText,
          });
        } else if (block.kind === "prose") {
          items.push({
            kind: "prose",
            bookIdx,
            chapter: chapter.num,
            firstVerse,
            lastVerse,
            segments: block.segments,
            plainText,
          });
        } else {
          items.push({
            kind: "poetry",
            bookIdx,
            chapter: chapter.num,
            firstVerse,
            lastVerse,
            indent: block.indent,
            segments: block.segments,
            plainText,
          });
        }
      }
    }
  }
  return items;
}

function verseRange(
  segments: Segment[],
  carryFirstVerse: number,
): { firstVerse: number; lastVerse: number } {
  let first = 0;
  let last = carryFirstVerse;
  for (const s of segments) {
    if (s.kind === "verse") {
      if (first === 0) first = s.num;
      last = s.num;
    }
  }
  // Blocks with no verse marker (e.g. poetry-line continuations) inherit the carry.
  if (first === 0) first = carryFirstVerse;
  return { firstVerse: first, lastVerse: last };
}

function plainTextOf(segments: Segment[]): string {
  let out = "";
  for (const s of segments) {
    if (s.kind === "text") out += s.text;
  }
  return out.trim();
}
