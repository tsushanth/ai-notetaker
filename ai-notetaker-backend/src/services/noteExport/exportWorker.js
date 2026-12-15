'use strict';
/** Worker thread of noteExport/index.js: reads the note and builds the Word file, or the JSON the PDF is made from, away from the server's own thread. */
const os = require('os');
const { parentPort, workerData } = require('worker_threads');

// On Linux this lowers the priority of this thread only: the server has one CPU, and other requests go first.
if (process.platform === 'linux') { try { os.setPriority(10); } catch { /* keeps the normal priority */ } }

const { buildDocument, breakLongWords } = require('./noteDocument');

(async () => {
  const { format, note, exported, footer } = workerData;
  const doc = buildDocument(note);
  const file = format === 'docx'
    ? await require('./docxFile').docxFile(doc, { footer })
    : Buffer.from(JSON.stringify({ ...breakLongWords(doc), exported, footer }));
  parentPort.postMessage(new Uint8Array(file));
})();
