const noteService = require('./noteService');
const { AppError } = require('../middleware/errorHandler');
const { exportNote } = require('./noteExport');
const { exportFileName } = require('./noteExport/fileName');

const PDF_FOOTER = 'Created with Scribe AI — scribeai.online';
const DOCX_FOOTER = 'Created with Scribe AI';

/** Notes as PDF and Word files. How they are made: noteExport/index.js. */
class ExportService {
  /** @returns {Promise<{ buffer: Buffer, filename: string }>} */
  async generatePDF(userId, noteId) {
    const note = await this._fetchNote(userId, noteId);
    return { buffer: await exportNote('pdf', note, { footer: PDF_FOOTER }), filename: exportFileName(note.title, 'pdf') };
  }

  /** @returns {Promise<{ buffer: Buffer, filename: string }>} */
  async generateDOCX(userId, noteId) {
    const note = await this._fetchNote(userId, noteId);
    return { buffer: await exportNote('docx', note, { footer: DOCX_FOOTER }), filename: exportFileName(note.title, 'docx') };
  }

  /** The note, only if it belongs to the user. */
  async _fetchNote(userId, noteId) {
    const note = await noteService.getNoteById(userId, noteId);
    if (!note) throw new AppError('Note not found', 404);
    return note;
  }
}

module.exports = new ExportService();
