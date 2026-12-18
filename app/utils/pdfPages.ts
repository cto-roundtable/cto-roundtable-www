/**
 * A PDF (a founder's pitch deck) as a document DocumentViewer can frame, with comments on a
 * page and a point of it.
 *
 * Why the pages are images made in the browser (and not pdf.js inside the frame, nor images
 * made on the server): the frame is sandboxed without allow-same-origin and runs only
 * scripts with its nonce, so pdf.js and its worker do not fit in it without inlining a
 * megabyte of module code; server-side rendering needs a native canvas on Cloud Run and a
 * place to keep the images. Here pdf.js (pinned, in its worker, no text, annotation or
 * scripting layer: nothing in the PDF runs) draws each page to a canvas, and the frame gets
 * plain JPEGs in a page of our own. The founder's bytes never reach the frame, and the frame
 * has nothing of theirs to run.
 *
 * The frame half of the comments is ours too (pdfPinsRuntime below), not huddle's bridge:
 * the bridge pins to the BLOCK a tap hit, and on a page that is one picture, so every pin
 * would sit in the same corner. Ours speaks the same protocol to the comment layer
 * ({hb: 1}: hello, pins, commenting, show, clear in; ready, tap, pin out) and puts a pin at
 * its point, in % of the page, so it stays put at any size and in both views.
 */

export interface PdfPage {
  /** data:image/jpeg;base64,... */
  src: string
  width: number
  height: number
}

/** The width pages are drawn at (px). Enough for a full-screen deck, small enough for 40 pages. */
const RENDER_WIDTH = 1600
const JPEG_QUALITY = 0.85
/** A deck longer than this is cut (the raw file stays a download away). */
export const MAX_RENDERED_PAGES = 120

/** Every page of the PDF as an image, in order; onPage reports progress. Browser only. */
export async function renderPdfPages(
  data: ArrayBuffer,
  onPage?: (done: number, total: number) => void,
): Promise<{ pages: PdfPage[]; total: number }> {
  const pdfjs = await import('pdfjs-dist')
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdfjs.getDocument({ data: new Uint8Array(data), enableXfa: false, isOffscreenCanvasSupported: true })
  const pdf = await task.promise
  try {
    const total = pdf.numPages
    const count = Math.min(total, MAX_RENDERED_PAGES)
    const pages: PdfPage[] = []
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    for (let i = 1; i <= count; i++) {
      const page = await pdf.getPage(i)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: RENDER_WIDTH / base.width })
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvas, canvasContext: ctx, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise
      pages.push({ src: canvas.toDataURL('image/jpeg', JPEG_QUALITY), width: canvas.width, height: canvas.height })
      page.cleanup()
      onPage?.(i, count)
    }
    return { pages, total }
  } finally {
    await task.destroy()
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * The page the frame shows: one <section class="slide" id="page-N"> per page (the viewer's
 * slides, titled by aria-label), the image in a box the pins are placed in. Pure.
 */
export function pdfPagesHtml(pages: PdfPage[], opts: { lang: string; pageLabel: (n: number) => string }): string {
  const sections = pages
    .map((p, i) => {
      const n = i + 1
      const label = esc(opts.pageLabel(n))
      // Only data:image/jpeg sources; anything else is left out rather than framed.
      if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.src)) return ''
      return (
        `<section class="slide" id="page-${n}" aria-label="${label}">` +
        `<div class="pg" style="aspect-ratio:${p.width}/${p.height};--r:${(p.width / p.height).toFixed(5)}">` +
        `<img src="${p.src}" alt="${label}" width="${p.width}" height="${p.height}" draggable="false">` +
        '<div class="pins"></div></div></section>'
      )
    })
    .join('')
  return (
    `<!doctype html><html lang="${esc(opts.lang)}"><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<style>${PAGE_CSS}</style></head><body>${sections}</body></html>`
  )
}

const PAGE_CSS = [
  'html,body{margin:0;padding:0;background:#3a3a3a;}',
  'section.slide{display:flex;align-items:center;justify-content:center;padding:12px 0;box-sizing:border-box;}',
  // One page at a time: the page fits the frame, whole, in both directions. The box always
  // has the page's own proportions (--r = width / height), so a point in % of the box is a
  // point in % of the page.
  'html.dv-slides section.slide{height:100vh;padding:0;}',
  'html.dv-slides .pg{width:min(100vw,calc(100vh * var(--r)));}',
  '.pg{position:relative;width:min(100%,1100px);background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.4);}',
  '.pg img{display:block;width:100%;height:100%;user-select:none;-webkit-user-select:none;}',
  '.pins{position:absolute;inset:0;pointer-events:none;}',
  'html.hb-commenting .pg{cursor:crosshair;}',
  '.pin{position:absolute;transform:translate(-50%,-50%);min-width:24px;height:24px;padding:0 6px;border-radius:12px;' +
    'border:2px solid #111;font:700 12px/20px system-ui,sans-serif;cursor:pointer;pointer-events:auto;' +
    'box-shadow:0 1px 4px rgba(0,0,0,.45);}',
  '.pin.on{outline:3px solid #ffb300;outline-offset:2px;}',
  '.pin.draft{background:#ffb300;color:#111;}',
].join('')

// Runs INSIDE the frame, after DocumentViewer's own script. It is serialised with
// toString(), so it must be self-contained: no imports, no closures over this module.
function pdfPinsRuntime() {
  const w = window as any
  if (w.__portalPdfPins) return
  w.__portalPdfPins = true
  const parentWin = window.parent
  function send(m: Record<string, unknown>) {
    parentWin.postMessage(Object.assign({ hb: 1 }, m), '*')
  }
  let commenting = false
  let pins: any[] = []
  let colors: any = { bg: '#ffffff', fg: '#111111', done: '#2e7d32', doneFg: '#ffffff' }
  let active: string | null = null

  function setCommenting(on: boolean) {
    commenting = on
    document.documentElement.classList.toggle('hb-commenting', on)
  }

  function boxOf(id: unknown): HTMLElement | null {
    if (typeof id !== 'string') return null
    const page = document.getElementById(id)
    return page ? (page.querySelector('.pg') as HTMLElement | null) : null
  }

  function clearDraft() {
    for (const el of Array.from(document.querySelectorAll('.pin.draft'))) el.remove()
  }

  function draw() {
    for (const el of Array.from(document.querySelectorAll('.pin:not(.draft)'))) el.remove()
    for (const p of pins) {
      const box = boxOf(p.block)
      if (!box) continue
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'pin' + (p.id === active ? ' on' : '')
      b.textContent = String(p.n)
      if (p.title) b.title = String(p.title)
      const done = p.state === 'answered'
      b.style.background = done ? colors.done : colors.bg
      b.style.color = done ? colors.doneFg : colors.fg
      const pt = p.point
      b.style.left = (pt && typeof pt.x === 'number' ? pt.x : 96) + '%'
      b.style.top = (pt && typeof pt.y === 'number' ? pt.y : 4) + '%'
      b.setAttribute('data-id', String(p.id))
      b.addEventListener('click', (e) => {
        e.stopPropagation()
        send({ type: 'pin', id: p.id })
      })
      const layer = box.querySelector('.pins')
      if (layer) layer.appendChild(b)
    }
  }

  document.addEventListener(
    'click',
    (e) => {
      if (!commenting) return
      const target = e.target as Element | null
      if (!target || !target.closest || target.closest('.pin')) return
      const box = target.closest('.pg') as HTMLElement | null
      const page = box ? box.closest('section') : null
      if (!box || !page) return
      const r = box.getBoundingClientRect()
      if (!r.width || !r.height) return
      const x = Math.round(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)) * 100) / 100
      const y = Math.round(Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100)) * 100) / 100
      clearDraft()
      const d = document.createElement('span')
      d.className = 'pin draft'
      d.textContent = '+'
      d.style.left = x + '%'
      d.style.top = y + '%'
      const layer = box.querySelector('.pins')
      if (layer) layer.appendChild(d)
      send({
        type: 'tap',
        level: 'page',
        block: null,
        slide: page.id,
        point: { x, y, vw: window.innerWidth, vh: window.innerHeight },
      })
    },
    true,
  )

  window.addEventListener('message', (e) => {
    if (e.source !== parentWin) return
    const d = e.data
    if (!d || d.hb !== 1) return
    if (d.type === 'hello') setCommenting(!!d.commenting)
    else if (d.type === 'commenting') setCommenting(!!d.on)
    else if (d.type === 'pins') {
      pins = Array.isArray(d.pins) ? d.pins : []
      if (d.colors && typeof d.colors === 'object') colors = d.colors
      draw()
    } else if (d.type === 'show') {
      active = typeof d.id === 'string' ? d.id : null
      clearDraft()
      draw()
      const el = active ? document.querySelector('.pin[data-id="' + active.replace(/[^A-Za-z0-9-]/g, '') + '"]') : null
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    } else if (d.type === 'clear') {
      active = null
      clearDraft()
      draw()
    }
  })

  send({ type: 'ready' })
}

/** The frame script for a PDF's pages (pins and taps), for DocumentViewer's `scripts`. */
export function pdfPinsScript(): string {
  return `(${pdfPinsRuntime.toString()})();`
}
