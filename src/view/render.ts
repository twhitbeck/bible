import type { Item } from "../data/flatten.ts";
import type { Segment } from "../data/types.ts";

export function renderItem(item: Item): HTMLElement {
  switch (item.kind) {
    case "book-title": {
      const el = document.createElement("h1");
      el.className = "book-title";
      el.id = `book-${item.bookIdx}`;
      el.textContent = item.name;
      return el;
    }
    case "chapter-num": {
      const el = document.createElement("h2");
      el.className = "chapter-num";
      el.id = `ch-${item.bookIdx}-${item.chapter}`;
      el.textContent = String(item.chapter);
      // Heading-navigation in screen readers otherwise announces just "5".
      el.setAttribute("aria-label", `Chapter ${item.chapter}`);
      return el;
    }
    case "superscription": {
      const el = document.createElement("p");
      el.className = "superscription";
      renderSegments(el, item.segments);
      return el;
    }
    case "prose": {
      const el = document.createElement("p");
      el.className = "prose";
      renderSegments(el, item.segments);
      return el;
    }
    case "poetry": {
      const el = document.createElement("p");
      el.className = `poetry q${item.indent}`;
      renderSegments(el, item.segments);
      return el;
    }
    case "stanza-break": {
      const el = document.createElement("div");
      el.className = "stanza-break";
      return el;
    }
  }
}

function renderSegments(parent: HTMLElement, segments: Segment[]): void {
  for (const seg of segments) {
    if (seg.kind === "verse") {
      const sup = document.createElement("sup");
      sup.className = "verse-num";
      sup.textContent = String(seg.num);
      parent.appendChild(sup);
    } else if (seg.style === "added") {
      const em = document.createElement("em");
      em.textContent = seg.text;
      parent.appendChild(em);
    } else if (seg.style === "small-caps") {
      const span = document.createElement("span");
      span.className = "small-caps";
      span.textContent = seg.text;
      parent.appendChild(span);
    } else {
      parent.appendChild(document.createTextNode(seg.text));
    }
  }
}
