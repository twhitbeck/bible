export type Bible = {
  translation: string;
  books: Book[];
};

export type Book = {
  id: string;          // USFM id, e.g. "GEN"
  name: string;        // display name, e.g. "Genesis"
  chapters: Chapter[];
};

export type Chapter = {
  num: number;         // 1-based
  blocks: Block[];
};

export type Block =
  | { kind: 'prose';          segments: Segment[] }
  | { kind: 'poetry';         indent: 1 | 2 | 3; segments: Segment[] }
  | { kind: 'superscription'; segments: Segment[] }
  | { kind: 'stanza-break' };

export type Segment =
  | { kind: 'verse'; num: number }
  | { kind: 'text';  text: string; style?: 'added' | 'small-caps' };
