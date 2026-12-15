const h = require('./helpers/routeHarness');
h.install();
const test = require('node:test');
const assert = require('node:assert/strict');

/** A small valid PDF whose pages hold `line`. */
function makePdf(line, pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let i = 0; i < pages; i++) {
    const text = `BT /F1 12 Tf 50 700 Td (${line} page ${i + 1}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${objects.length + 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objects.length} 0 R`);
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`;
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const start = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return start; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}

test('different PDFs read one after the other all give their text', async () => {
  delete require.cache[require.resolve('../src/services/pdfService')];
  const pdfService = require('../src/services/pdfService');
  const files = [['Photosynthesis', 1], ['Osmosis and diffusion', 40]].map(([line, pages]) => ({ line, bytes: makePdf(line, pages) }));
  let failed = 0;
  for (let i = 0; i < 15; i++) {
    for (const { line, bytes } of files) {
      const buffer = Buffer.from(await new Blob([bytes]).arrayBuffer()); // the way routes/uploads.js gets it
      const text = await pdfService.extractText(buffer, 'application/pdf').catch(() => '');
      if (!text.includes(line)) failed++;
      assert.ok(bytes.equals(buffer), 'the file itself is left as it was: it is stored afterwards');
    }
  }
  assert.equal(failed, 0);
});
