import { execSync } from "node:child_process";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUsfm } from "./usfm.ts";
import { KJV_BOOKS } from "./books.ts";
import type { Bible } from "../src/data/types.ts";

// The CPB zip includes Apocryphal books interleaved between OT (02-40) and NT (70-94);
// matching by USFM id rather than file index sidesteps that gap.
const SOURCES = {
  kjv: {
    translation: "KJV",
    books: KJV_BOOKS,
    zipUrl: "https://ebible.org/Scriptures/engkjvcpb_usfm.zip",
    fileForBook: (id: string) => new RegExp(`^\\d+-${id}engkjvcpb\\.usfm$`),
  },
} as const;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const translation = process.argv[2];
if (!translation || !(translation in SOURCES)) {
  console.error(`Usage: node scripts/build-bible.ts <${Object.keys(SOURCES).join("|")}>`);
  process.exit(1);
}
const cfg = SOURCES[translation as keyof typeof SOURCES];

const usfmDir = join(ROOT, "data", "usfm", translation);
const entries = await ensureUsfm(usfmDir, cfg.zipUrl);

const bible: Bible = {
  translation: cfg.translation,
  books: [],
};

for (const [id, name] of cfg.books) {
  const re = cfg.fileForBook(id);
  const file = entries.find((f) => re.test(f));
  if (!file) throw new Error(`no USFM file for ${id} matching ${re}`);
  const source = await readFile(join(usfmDir, file), "utf8");
  const book = parseUsfm(id, name, source);
  bible.books.push(book);
  process.stdout.write(`  ${id.padEnd(4)} ${name.padEnd(20)} ${book.chapters.length} ch\n`);
}

const outPath = join(ROOT, "public", `bible-${translation}.json`);
await writeFile(outPath, JSON.stringify(bible));
const bytes = (await readFile(outPath)).byteLength;
console.log(`\nwrote ${outPath} (${(bytes / 1024 / 1024).toFixed(2)} MB)`);

async function ensureUsfm(dir: string, zipUrl: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  let files = await readdir(dir).catch(() => [] as string[]);
  if (!files.some((f) => f.endsWith(".usfm"))) {
    console.log(`downloading ${zipUrl}`);
    const res = await fetch(zipUrl);
    if (!res.ok) throw new Error(`fetch failed: ${res.status} ${res.statusText}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const zipPath = join(dir, "source.zip");
    await writeFile(zipPath, buf);
    execSync(`unzip -o -q '${zipPath}' -d '${dir}'`);
    files = await readdir(dir);
    console.log(`extracted to ${dir}`);
  }
  return files;
}
