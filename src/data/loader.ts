import type { Bible } from "./types.ts";

export async function loadBible(url: string): Promise<Bible> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to load ${url}: ${res.status}`);
  return (await res.json()) as Bible;
}
