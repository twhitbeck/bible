import type { Bible } from "../data/types.ts";
import type { Item } from "../data/flatten.ts";

export type Ref = { bookId: string; chapter: number; verse: number };

const STORAGE_KEY = "bible.lastRead";

export function parseHash(hash: string): Ref | null {
  const trimmed = hash.replace(/^#/, "");
  if (!trimmed) return null;
  const m = /^([A-Z0-9]+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(trimmed);
  if (!m) return null;
  return {
    bookId: m[1]!,
    chapter: m[2] ? parseInt(m[2], 10) : 1,
    verse: m[3] ? parseInt(m[3], 10) : 1,
  };
}

export function formatHash(ref: Ref): string {
  return `#${ref.bookId}.${ref.chapter}.${ref.verse}`;
}

/** Find the item index that best matches a ref. Falls back to chapter, then book, then 0. */
export function findItemIndex(items: Item[], bible: Bible, ref: Ref): number {
  const bookIdx = bible.books.findIndex((b) => b.id === ref.bookId);
  if (bookIdx < 0) return 0;
  let fallback = -1;
  let started = false;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (!("bookIdx" in it)) continue;
    if (it.bookIdx !== bookIdx) {
      // Once we've entered the target book and left it, we're done.
      if (started) break;
      continue;
    }
    started = true;
    if (it.kind === "book-title" && fallback === -1) fallback = i;
    if (!("chapter" in it)) continue;
    if (it.chapter !== ref.chapter) continue;
    if (it.kind === "chapter-num") fallback = i;
    if (it.kind === "prose" || it.kind === "poetry") {
      if (it.firstVerse <= ref.verse && ref.verse <= it.lastVerse) return i;
    }
  }
  return fallback === -1 ? 0 : fallback;
}

/** Derive a Ref from the item at `index` (walking back through neighbors as needed). */
export function refOfItem(items: Item[], bible: Bible, index: number): Ref {
  for (let i = Math.min(index, items.length - 1); i >= 0; i--) {
    const it = items[i]!;
    if (!("bookIdx" in it)) continue;
    const book = bible.books[it.bookIdx];
    if (!book) continue;
    if (it.kind === "book-title") return { bookId: book.id, chapter: 1, verse: 1 };
    if (!("chapter" in it)) continue;
    let verse = 1;
    if ((it.kind === "prose" || it.kind === "poetry") && it.firstVerse > 0) {
      verse = it.firstVerse;
    }
    return { bookId: book.id, chapter: it.chapter, verse };
  }
  return { bookId: bible.books[0]!.id, chapter: 1, verse: 1 };
}

export function refsEqual(a: Ref, b: Ref): boolean {
  return a.bookId === b.bookId && a.chapter === b.chapter && a.verse === b.verse;
}

export function loadStoredRef(): Ref | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (!v) return null;
    return parseHash("#" + v);
  } catch {
    return null;
  }
}

export function storeRef(ref: Ref): void {
  try {
    localStorage.setItem(STORAGE_KEY, formatHash(ref).slice(1));
  } catch {
    /* private mode / quota — ignore */
  }
}
