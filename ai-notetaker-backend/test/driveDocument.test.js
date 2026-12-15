const test = require('node:test');
const assert = require('node:assert/strict');
const { driveDocument, toMarkdown } = require('../src/utils/driveDocument');

test('the apps\' bullets become Markdown lists, nested ones stay nested', () => {
  assert.equal(toMarkdown('• **One**\n  • two\n    – three\n\t• four'), '- **One**\n    - two\n        - three\n    - four');
  assert.equal(toMarkdown('1. first\n  • detail\n2) second'), '1. first\n    - detail\n2) second');
});

test('everything that is not a list item is left alone', () => {
  const text = '## 📚 Heading\n\nDefinition: *Osmosis* – water moves\n\n| A | B |\n|---|---|\n| 1 | • x |\n\n---\n\n> quote\n\n-5 degrees\n**bold** start\n2024 was';
  assert.equal(toMarkdown(text), text);
  assert.equal(toMarkdown('```\n• code\n```\n• item'), '```\n• code\n```\n- item');
});

test('a formatted note is sent as Markdown, a plain transcript as text', () => {
  const f = driveDocument('My\nnote', { content: 'raw', formatted_content: '• a' });
  assert.equal(f.type, 'text/markdown');
  assert.equal(f.text, '# My note\n\n- a\n\n---\n\nCreated with Scribe AI');
  const p = driveDocument('T', { content: 'line 1\n• line 2 # not a heading' });
  assert.equal(p.type, 'text/plain');
  assert.match(p.text, /line 1\n• line 2 # not a heading/);
});
