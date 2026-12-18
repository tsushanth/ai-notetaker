/**
 * The file sent to Google Drive for a note. Google turns Markdown into a real document (headings, bold, tables, lists).
 * Formatted notes mark bullets with "• " because the apps show them that way; Markdown knows only "- ", and would join
 * such lines into one paragraph. Nested bullets get four spaces a level, which is what Markdown needs under any list.
 * A note without a formatted version is a plain transcript: sent as text, so its line breaks and symbols stay as they are.
 */
const END = 'Created with Scribe AI';
const LIST = /^([ \t]*)(?:[•◦▪‣·–-]|(\d+[.)]))[ \t]+(?=\S)/;

function toMarkdown(text) {
  const out = [];
  let inCode = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) inCode = !inCode;
    const m = inCode ? null : LIST.exec(line);
    if (!m) { out.push(line); continue; }
    const level = Math.min(4, Math.floor(m[1].replace(/\t/g, '  ').length / 2));
    out.push(`${'    '.repeat(level)}${m[2] || '-'} ${line.slice(m[0].length)}`);
  }
  return out.join('\n');
}

function driveDocument(title, note) {
  if (!note.formatted_content) return { type: 'text/plain', text: `${title}\n\n${note.content || ''}\n\n---\n${END}` };
  return { type: 'text/markdown', text: `# ${title.replace(/\s+/g, ' ')}\n\n${toMarkdown(note.formatted_content)}\n\n---\n\n${END}` };
}

module.exports = { driveDocument, toMarkdown };
