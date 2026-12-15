'use strict';
/** The Word file of a note, from the tree noteDocument.js makes. Runs in exportWorker.js: building a long one takes seconds of CPU. */
const {
  Document, Packer, Paragraph, TextRun, ExternalHyperlink, HeadingLevel, AlignmentType, BorderStyle, LevelFormat, ShadingType,
  Table, TableRow, TableCell, TableLayoutType, WidthType,
} = require('docx');

const LEVELS = 9; // Word has no more
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
const TEXT_WIDTH = 9026; // twentieths of a point between the margins of an A4 page

// Word uses one font for Latin text, one for East Asian and one for "complex" scripts. Fonts that Office ships; other programs replace them.
const EAST_ASIAN = { ja: 'Yu Gothic', ko: 'Malgun Gothic', TW: 'Microsoft JhengHei', HK: 'Microsoft JhengHei' };
const COMPLEX = { th: 'Leelawadee UI', lo: 'Leelawadee UI', km: 'Leelawadee UI', my: 'Myanmar Text', hi: 'Nirmala UI', mr: 'Nirmala UI', ne: 'Nirmala UI',
  bn: 'Nirmala UI', ta: 'Nirmala UI', te: 'Nirmala UI', kn: 'Nirmala UI', ml: 'Nirmala UI', gu: 'Nirmala UI', pa: 'Nirmala UI', or: 'Nirmala UI', si: 'Nirmala UI' };

const STRONG_RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const PIECES = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{M}]+|[\p{L}\p{M}]+|[^\p{L}\p{M}]+/gu;

/**
 * Cuts text where its direction changes: Word orders a run by its own rtl mark, not by its letters. Digits, spaces and punctuation go
 * with the text around them, or with the paragraph when the two sides differ.
 * @returns {Array<{text: string, rtl: boolean}>}
 */
function splitByDirection(text, dir) {
  const base = dir === 'rtl';
  if (!base && !STRONG_RTL.test(text)) return [{ text, rtl: false }];
  const pieces = (text.match(PIECES) || []).map((t) => ({ text: t, rtl: STRONG_RTL.test(t) ? true : /\p{L}/u.test(t) ? false : null }));
  const out = [];
  pieces.forEach((p, i) => {
    const before = i ? pieces[i - 1].rtl : base;
    const after = i + 1 < pieces.length ? pieces[i + 1].rtl : base;
    const rtl = p.rtl ?? (before === after ? before : base);
    const last = out[out.length - 1];
    if (last && last.rtl === rtl) last.text += p.text; else out.push({ text: p.text, rtl });
  });
  return out;
}

function makeRuns(runs, dir, look = {}) {
  const out = [];
  for (const r of runs) {
    if (r.br) { out.push(new TextRun({ break: 1 })); continue; }
    const style = { ...look };
    if (r.bold) style.bold = true;
    if (r.italic) style.italics = true;
    if (r.strike) style.strike = true;
    if (r.code) Object.assign(style, { font: 'Courier New', size: 20, color: 'D63384' });
    if (r.href) Object.assign(style, { color: '2F6FB5', underline: {} });
    const pieces = splitByDirection(r.text, dir).map((p) => new TextRun({ ...style, text: p.text, ...(p.rtl && { rightToLeft: true }) }));
    if (r.href) out.push(new ExternalHyperlink({ link: r.href, children: pieces })); else out.push(...pieces);
  }
  return out;
}

const line = (color, size = 4) => ({ style: BorderStyle.SINGLE, size, color, space: 1 });

function docxDocument(doc, { footer }) {
  const starts = new Set();
  let lists = 0;
  const bidi = (dir) => (dir === 'rtl' ? { bidirectional: true } : {});

  /** place: { indent, quote, numbering (for the first paragraph of a list item), tight } */
  function emit(blocks, place, out) {
    blocks.forEach((b) => {
      const numbering = place.numbering;
      place = { ...place, numbering: null };
      const indent = place.indent ? { indent: { left: place.indent } } : {}; // "left" is the side a right-to-left paragraph starts on, too
      const quote = place.quote ? { border: { [place.quote === 'rtl' ? 'right' : 'left']: { style: BorderStyle.SINGLE, size: 18, color: '4A90D9', space: 8 } } } : {};
      const look = place.quote ? { italics: true, color: '555555' } : {};
      const spacing = { after: place.tight ? 80 : 160 };
      // A list item that starts with a table, a quote or code still needs a line for its bullet.
      if (numbering && b.type !== 'paragraph' && b.type !== 'heading') out.push(new Paragraph({ numbering, ...bidi(numbering.dir), spacing: { after: 40 } }));
      switch (b.type) {
        case 'paragraph':
          out.push(new Paragraph({ children: makeRuns(b.runs, b.dir, look), ...bidi(b.dir), ...(numbering ? { numbering } : indent), ...quote, spacing }));
          break;
        case 'heading':
          out.push(new Paragraph({ children: makeRuns(b.runs, b.dir, { ...look, bold: true }), heading: HEADINGS[b.level - 1] || HeadingLevel.HEADING_6, ...bidi(b.dir), ...(numbering ? { numbering } : indent), ...quote, spacing: { before: 240, after: 120 } }));
          break;
        case 'list': {
          const level = Math.min(place.level ?? 0, LEVELS - 1);
          if (b.ordered) starts.add(b.start);
          const reference = b.ordered ? `numbers-${b.start}` : 'bullets';
          const instance = b.ordered ? ++lists : 0; // every numbered list counts from its own start
          b.items.forEach((item) => {
            const inner = { ...place, level: level + 1, indent: 360 * (level + 1) + 360, tight: true };
            const bullet = { reference, level, instance, dir: b.dir };
            if (item.length) emit(item, { ...inner, numbering: bullet }, out);
            else out.push(new Paragraph({ numbering: bullet, ...bidi(b.dir), spacing: { after: 80 } }));
          });
          if (!place.tight) out.push(new Paragraph({ spacing: { after: 0, line: 120 } }));
          break;
        }
        case 'quote':
          emit(b.blocks, { ...place, quote: b.dir, indent: (place.indent || 0) + 360 }, out);
          break;
        case 'table': {
          const columns = b.header.length;
          const width = Math.floor((TEXT_WIDTH - (place.indent || 0)) / columns);
          const size = columns > 7 ? 14 : columns > 4 ? 18 : 20;
          const row = (cells, head) => new TableRow({
            tableHeader: head,
            children: Array.from({ length: columns }, (_, i) => {
              const a = b.align[i];
              // In a right-to-left paragraph Word swaps left and right itself, so only a real choice is written.
              const alignment = a === 'center' ? AlignmentType.CENTER : a && (a === 'right') !== (b.dir === 'rtl') ? AlignmentType.RIGHT : undefined;
              return new TableCell({
                width: { size: width, type: WidthType.DXA },
                ...(head && { shading: { type: ShadingType.CLEAR, fill: 'F2F5F9', color: 'auto' } }),
                children: [new Paragraph({ children: makeRuns(cells[i] || [], b.dir, { size, ...(head && { bold: true }) }), ...bidi(b.dir), ...(alignment && { alignment }) })],
              });
            }),
          });
          const border = { style: BorderStyle.SINGLE, size: 4, color: 'D0D0D0' };
          out.push(new Table({
            rows: [row(b.header, true), ...b.rows.map((r) => row(r, false))],
            columnWidths: Array(columns).fill(width),
            width: { size: width * columns, type: WidthType.DXA },
            layout: TableLayoutType.AUTOFIT,
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
            ...(place.indent && { indent: { size: place.indent, type: WidthType.DXA } }),
            ...(b.dir === 'rtl' && { visuallyRightToLeft: true }),
          }));
          out.push(new Paragraph({ spacing: { after: 80 } }));
          break;
        }
        case 'code':
          b.text.split('\n').forEach((text, i, all) => out.push(new Paragraph({
            children: [new TextRun({ text, font: 'Courier New', size: 18, color: 'D63384' })],
            shading: { type: ShadingType.CLEAR, fill: 'F5F5F5', color: 'auto' },
            ...(place.indent && { indent: { left: place.indent } }),
            spacing: { after: i === all.length - 1 ? 160 : 0 },
          })));
          break;
        case 'rule':
          out.push(new Paragraph({ border: { bottom: line('E0E0E0') }, spacing: { before: 200, after: 200 } }));
          break;
      }
    });
  }

  const children = [
    new Paragraph({ children: makeRuns([{ text: doc.title }], doc.titleDir, { bold: true, size: 44 }), heading: HeadingLevel.TITLE, ...bidi(doc.titleDir), spacing: { after: 120 } }),
    new Paragraph({ children: [new TextRun({ text: doc.meta, color: '999999', size: 18 })], ...bidi(doc.dir), spacing: { after: 200 } }),
    new Paragraph({ border: { bottom: line('E0E0E0') }, spacing: { after: 200 } }),
  ];
  emit(doc.blocks, {}, children);
  children.push(new Paragraph({ spacing: { before: 400 } }));
  children.push(new Paragraph({ children: [new TextRun({ text: footer, color: 'BBBBBB', size: 16, italics: true })], alignment: AlignmentType.CENTER }));

  const levels = (make) => Array.from({ length: LEVELS }, (_, level) => ({ level, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (level + 1) + 360, hanging: 360 } } }, ...make(level) }));
  const code = doc.lang === 'zh' ? `zh-${doc.region || 'CN'}` : doc.lang;
  return new Document({
    title: doc.title,
    creator: 'Scribe AI',
    numbering: {
      config: [
        { reference: 'bullets', levels: levels((level) => ({ format: LevelFormat.BULLET, text: ['•', '◦', '▪'][level % 3] })) },
        ...[...starts].map((start) => ({ reference: `numbers-${start}`, levels: levels((level) => ({ format: LevelFormat.DECIMAL, text: `%${level + 1}.`, start })) })),
      ],
    },
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: EAST_ASIAN[doc.region] || EAST_ASIAN[doc.lang] || 'Microsoft YaHei', cs: COMPLEX[doc.lang] || 'Arial' },
            size: 22,
            language: { value: ['zh', 'ja', 'ko'].includes(doc.lang) || doc.dir === 'rtl' ? 'en-US' : code, eastAsia: ['ja', 'ko', 'zh'].includes(doc.lang) ? code : 'zh-CN', bidirectional: doc.dir === 'rtl' || COMPLEX[doc.lang] ? code : 'ar-SA' },
          },
        },
      },
    },
    sections: [{ children }],
  });
}

const docxFile = async (doc, options) => Packer.toBuffer(docxDocument(doc, options));

module.exports = { docxFile, splitByDirection };
