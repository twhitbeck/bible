import './style.css'
import { loadBible } from './data/loader.ts'
import { flatten, type Item } from './data/flatten.ts'
import type { Segment } from './data/types.ts'

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('#app not found')

const bible = await loadBible('/bible-kjv.json')
const items = flatten(bible)

const psaIdx = bible.books.findIndex(b => b.id === 'PSA')
const psalm23 = items.filter(it =>
  'bookIdx' in it && it.bookIdx === psaIdx &&
  ('chapter' in it ? it.chapter === 23 : false)
)

const stats = document.createElement('div')
stats.className = 'stats'
stats.textContent = `${bible.translation} · ${bible.books.length} books · ${items.length} items · showing Psalm 23 (${psalm23.length} items)`
app.appendChild(stats)

const column = document.createElement('div')
column.className = 'column'
for (const item of psalm23) {
  column.appendChild(renderItem(item))
}
app.appendChild(column)

function renderItem(item: Item): HTMLElement {
  switch (item.kind) {
    case 'book-title': {
      const el = document.createElement('h1')
      el.className = 'book-title'
      el.textContent = item.name
      return el
    }
    case 'chapter-num': {
      const el = document.createElement('h2')
      el.className = 'chapter-num'
      el.textContent = String(item.chapter)
      return el
    }
    case 'superscription': {
      const el = document.createElement('p')
      el.className = 'superscription'
      renderSegments(el, item.segments)
      return el
    }
    case 'prose': {
      const el = document.createElement('p')
      el.className = 'prose'
      renderSegments(el, item.segments)
      return el
    }
    case 'poetry': {
      const el = document.createElement('p')
      el.className = `poetry q${item.indent}`
      renderSegments(el, item.segments)
      return el
    }
    case 'stanza-break': {
      const el = document.createElement('div')
      el.className = 'stanza-break'
      return el
    }
  }
}

function renderSegments(parent: HTMLElement, segments: Segment[]): void {
  for (const seg of segments) {
    if (seg.kind === 'verse') {
      const sup = document.createElement('sup')
      sup.className = 'verse-num'
      sup.textContent = String(seg.num)
      parent.appendChild(sup)
    } else if (seg.style === 'added') {
      const em = document.createElement('em')
      em.textContent = seg.text
      parent.appendChild(em)
    } else if (seg.style === 'small-caps') {
      const span = document.createElement('span')
      span.className = 'small-caps'
      span.textContent = seg.text
      parent.appendChild(span)
    } else {
      parent.appendChild(document.createTextNode(seg.text))
    }
  }
}
