// Run by the Docker build: the PDF export works in this image and every font the template names is there.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { exportNote } = require('../src/services/noteExport');

const dir = process.env.EXPORT_RENDERER_DIR || '/opt/export-renderer';
const template = fs.readFileSync(path.join(__dirname, '../src/services/noteExport/note.typ'), 'utf8');
const wanted = [...new Set(template.match(/"(Noto [^"]*[^ "]|Arimo|Cousine|Vazirmatn)"/g).map((n) => n.slice(1, -1)))].filter((n) => n !== 'Noto Sans CJK');
wanted.push(...['SC', 'TC', 'HK', 'JP', 'KR'].map((r) => `Noto Sans CJK ${r}`));
const found = new Set(execFileSync(path.join(dir, 'typst'), ['fonts', '--ignore-system-fonts', '--ignore-embedded-fonts', '--font-path', path.join(dir, 'fonts')], { encoding: 'utf8' }).split('\n').map((l) => l.trim()));
const missing = wanted.filter((n) => !found.has(n));
if (missing.length) { console.error('fonts missing:', missing.join(', ')); process.exit(1); }

const note = { title: 'Check проверка', formatted_content: '## 📚 English\n• **bold**\n  • العربية\n• हिन्दी 中文 日本語 한국어 ไทย\n\n| A | B |\n|---|---|\n| 1 | 2 |', source_type: 'upload', created_at: '2026-01-01' };
(async () => {
  for (const [format, magic] of [['pdf', '%PDF'], ['docx', 'PK']]) {
    const file = await exportNote(format, note, { footer: 'check' });
    if (!file.subarray(0, 8).toString('latin1').startsWith(magic) || file.length < 5000) throw new Error(`bad ${format}`);
    console.log(`${format} export works: ${file.length} bytes`);
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
