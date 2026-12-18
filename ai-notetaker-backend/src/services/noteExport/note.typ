// The PDF of a note. Started by pdfFile.js with the note as note.json next to it (the tree noteDocument.js makes).
// Text of the note only ever enters as a string value, never as Typst code, so nothing in a note can run or read a file.
#let doc = json("/note.json")

// One CJK face is enough: each holds every Chinese, Japanese and Korean character and differs in the shapes it prefers. A font is
// read into memory (19 MB for this one) as soon as the list is searched that far, so it comes first or last.
#let cjk = "Noto Sans CJK " + if doc.lang == "ja" { "JP" } else if doc.lang == "ko" { "KR" } else if doc.region == "TW" { "TC" } else if doc.region == "HK" { "HK" } else { "SC" }
#let east-asian = doc.lang in ("zh", "ja", "ko")
// Vazirmatn before Noto Sans Arabic: Noto draws the dots of a letter as separate glyphs, and text copied from the PDF came out doubled.
#let scripts = (
  "Noto Sans", "Noto Color Emoji", "Vazirmatn", "Noto Sans Arabic", "Noto Sans Hebrew", "Noto Sans Devanagari", "Noto Sans Bengali", "Noto Sans Tamil",
  "Noto Sans Telugu", "Noto Sans Kannada", "Noto Sans Malayalam", "Noto Sans Gujarati", "Noto Sans Gurmukhi", "Noto Sans Oriya",
  "Noto Sans Sinhala", "Noto Sans Thai", "Noto Sans Lao", "Noto Sans Khmer", "Noto Sans Myanmar", "Noto Sans Georgian",
  "Noto Sans Armenian", "Noto Sans Ethiopic", "Noto Sans Thaana", "Noto Serif Tibetan", "Noto Sans Symbols", "Noto Sans Symbols 2",
  "Noto Sans Math",
)
#let fonts(latin) = if east-asian { ((name: latin, covers: "latin-in-cjk"), cjk, ..scripts) } else { (latin, ..scripts, cjk) }
// In Chinese and Japanese text, quotes and dashes are full width: they come from the CJK font, not from the Latin one.
#let body-font = fonts("Arimo")
#let code-font = fonts("Cousine")

#let side(dir) = if dir == "rtl" { right } else { left }
#let direction(dir) = if dir == "rtl" { rtl } else { ltr }
#let in-direction(dir, body) = { set text(dir: direction(dir)); set align(side(dir)); body }

#let run(r) = {
  if r.at("br", default: false) { return linebreak() }
  let out = if r.at("code", default: false) { text(font: code-font, size: 0.92em, fill: rgb("#D63384"), r.text) } else { text(r.text) }
  if r.at("bold", default: false) { out = text(weight: "bold", out) }
  if r.at("italic", default: false) { out = text(style: "italic", out) }
  if r.at("strike", default: false) { out = strike(out) }
  if "href" in r { out = link(r.href, text(fill: rgb("#2F6FB5"), out)) }
  out
}
#let runs(list) = list.map(run).join()

#let heading-size = (18pt, 16pt, 14pt, 12pt, 11pt, 10.5pt)

#let blocks(items) = for b in items {
  if b.type == "paragraph" {
    in-direction(b.dir, par(runs(b.runs)))
  } else if b.type == "heading" {
    in-direction(b.dir, heading(level: b.level, runs(b.runs)))
  } else if b.type == "list" {
    let items = b.items.map(blocks)
    in-direction(b.dir, if b.ordered { enum(start: b.start, ..items) } else { list(..items) })
  } else if b.type == "table" {
    let many = b.header.len()
    let cell-align(i) = { let a = b.align.at(i, default: none); if a == "center" { center } else if a == "right" { right } else if a == "left" and b.dir != "rtl" { left } else { side(b.dir) } }
    let cells(row) = range(many).map(i => runs(row.at(i, default: ())))
    in-direction(b.dir, {
      set text(size: if many > 7 { 7pt } else if many > 4 { 8.5pt } else { 9.5pt })
      set par(leading: 0.5em)
      table(
        columns: many, align: (x, y) => cell-align(x) + top,
        stroke: 0.6pt + rgb("#D0D0D0"), inset: (x: 6pt, y: 5pt),
        fill: (x, y) => if y == 0 { rgb("#F2F5F9") },
        table.header(..cells(b.header).map(c => text(weight: "bold", c))),
        ..b.rows.map(cells).flatten(),
      )
    })
  } else if b.type == "quote" {
    let bar = 3pt + rgb("#4A90D9")
    in-direction(b.dir, block(
      width: 100%, inset: (x: 12pt, y: 3pt), stroke: if b.dir == "rtl" { (right: bar) } else { (left: bar) },
      { set text(fill: rgb("#555555"), style: "italic"); blocks(b.blocks) },
    ))
  } else if b.type == "code" {
    in-direction("ltr", block(width: 100%, fill: rgb("#F5F5F5"), inset: 8pt, {
      set text(font: code-font, size: 9pt, fill: rgb("#D63384"))
      set par(leading: 0.5em)
      b.text.split("\n").map(line => text(line.replace(" ", "\u{00A0}").replace("\u{00A0}\u{00A0}", "\u{00A0} "))).join(linebreak())
    }))
  } else if b.type == "rule" {
    block(above: 1.2em, below: 1.2em, line(length: 100%, stroke: 0.8pt + rgb("#E0E0E0")))
  }
}

#set document(title: doc.title, author: "Scribe AI")
#set page(
  paper: "a4", margin: (top: 62pt, bottom: 60pt, x: 50pt),
  header-ascent: 17pt,
  header: {
    set text(size: 8pt, fill: rgb("#888888"), dir: ltr)
    grid(columns: (1fr, auto), align: (left, right), "SCRIBE AI", doc.exported)
    v(-4pt)
    line(length: 100%, stroke: 0.8pt + rgb("#E0E0E0"))
  },
  footer: align(center, text(size: 7pt, fill: rgb("#AAAAAA"), dir: ltr, doc.footer)),
)
#set text(font: body-font, size: 10.5pt, fill: rgb("#333333"), lang: doc.lang, region: doc.region, dir: direction(doc.dir), hyphenate: false, fallback: true)
#set par(leading: 0.62em, spacing: 0.95em, linebreaks: "simple")
#set list(indent: 4pt, body-indent: 7pt, spacing: 0.72em, marker: ([•], [◦], [‣]))
#set enum(indent: 4pt, body-indent: 7pt, spacing: 0.72em)
#show heading: it => block(above: 1.45em, below: 0.95em, sticky: true, text(size: heading-size.at(it.level - 1, default: 10.5pt), weight: "bold", fill: rgb("#1A1A1A"), it.body))

#in-direction(doc.titleDir, block(below: 10pt, text(size: 22pt, weight: "bold", fill: rgb("#1A1A1A"), par(leading: 0.45em, doc.title))))
#in-direction(doc.dir, block(below: 9pt, text(size: 9pt, fill: rgb("#8A8A8A"), dir: ltr, doc.meta)))
#block(below: 16pt, line(length: 100%, stroke: 0.8pt + rgb("#E8E8E8")))
#blocks(doc.blocks)
