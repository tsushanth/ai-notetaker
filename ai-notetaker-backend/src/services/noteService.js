const { supabaseAdmin } = require('../config/supabase');
const { logger } = require('../utils/logger');
const { AppError } = require('../middleware/errorHandler');
const { collectNoteFiles, removeFiles } = require('./noteFileCleanup');
const { toStored } = require('./fileLinks');
const { storable } = require('../utils/storableText');
const { isStockWelcomeNote } = require('./welcomeNote');

class NoteService {
  /**
   * Create a new note
   * @param {string} userId - User ID
   * @param {object} noteData - Note data
   * @param {object} options - Options
   * @param {boolean} options.skipFormatting - Skip async formatting (default: false)
   */
  async createNote(userId, noteData, options = {}) {
    const { skipFormatting = false } = options;
    noteData = storable(noteData);

    // Tutorial-note sentinel UUID — historically the iOS/Android clients post
    // the same hardcoded id for every user's tutorial note. notes.id is a
    // global PK so only the first user across the platform ever succeeded;
    // everyone else hit duplicate_key on notes_pkey and 500'd. Drop the id
    // on the way in so Postgres generates a unique one. AI features on the
    // tutorial note (chat/mindmap) still need a client-side fix to honour the
    // returned id, but at least note creation succeeds and the rest of the
    // app stops 500'ing.
    const TUTORIAL_SENTINEL_ID = '00000000-0000-0000-0000-000000000001';
    let insertPayload = { user_id: userId, ...noteData };
    if (insertPayload.id === TUTORIAL_SENTINEL_ID) {
      const { id: _ignored, ...rest } = insertPayload;
      insertPayload = rest;
    }
    // Never store an expiring link, or (with signing on) a public one: an older recording row may still hold it.
    if (insertPayload.source_url) insertPayload.source_url = toStored(insertPayload.source_url);
    // The app's own welcome text is Markdown already (the app shows the same text itself): stored as formatted, without a model
    // call and without using up the person's formatting allowance. It was 48% of all notes formatted in a month.
    const welcome = isStockWelcomeNote(noteData);
    if (welcome) insertPayload = { ...insertPayload, formatted_content: noteData.content, formatting_status: 'completed' };

    try {
      const { data, error } = await supabaseAdmin
        .from('notes')
        .insert(insertPayload)
        .select()
        .single();

      if (error) throw error;

      logger.info('Note created', { userId, noteId: data.id });

      // Trigger async formatting unless skipped
      if (!skipFormatting && !welcome && noteData.content && noteData.content.length >= 200) {
        // Over the daily formatting cap or the global LLM budget: skip (the note is saved unformatted, never lost).
        const { admitAutoFormatting } = require('../middleware/freeTierLimits');
        admitAutoFormatting(userId).then(allowed => {
          if (!allowed) {
            logger.info('Background formatting skipped (daily cap or LLM budget)', { userId, noteId: data.id });
            return null;
          }
          return this.triggerFormatting(data.id);
        }).catch(err => {
          logger.error('Background formatting failed', { noteId: data.id, error: err.message });
        });
      }

      return data;
    } catch (error) {
      logger.error('Error creating note', {
        error: error.message,
        code: error.code,
        details: error.details,
        hint: error.hint,
        userId,
        noteDataKeys: Object.keys(noteData),
        titleLength: noteData.title?.length,
        contentLength: noteData.content?.length,
        sourceType: noteData.source_type
      });
      throw new AppError(`Failed to create note: ${error.message}`, 500);
    }
  }

  /**
   * Trigger async formatting for a note
   */
  async triggerFormatting(noteId) {
    // Lazy import to avoid circular dependencies
    const formattingService = require('./formattingService');
    return formattingService.formatNoteById(noteId);
  }

  /**
   * Get all notes for a user with pagination and filtering
   */
  async getNotes(userId, options = {}) {
    const { page = 1, limit = 20, sort = 'created_at', source_type } = options;
    const offset = (page - 1) * limit;

    try {
      let query = supabaseAdmin
        .from('notes')
        .select('*', { count: 'exact' })
        .eq('user_id', userId);

      // Filter by source type if provided
      if (source_type) {
        query = query.eq('source_type', source_type);
      }

      // Sort
      const sortOrder = sort.startsWith('-') ? 'asc' : 'desc';
      const sortField = sort.replace('-', '');
      query = query.order(sortField, { ascending: sortOrder === 'asc' });

      // Pagination
      query = query.range(offset, offset + limit - 1);

      const { data, error, count } = await query;

      if (error) throw error;

      return {
        notes: data,
        pagination: {
          page,
          limit,
          total: count,
          pages: Math.ceil(count / limit)
        }
      };
    } catch (error) {
      logger.error('Error fetching notes', { error: error.message, userId });
      throw new AppError('Failed to fetch notes', 500);
    }
  }

  /**
   * Get a specific note by ID
   */
  async getNoteById(userId, noteId) {
    try {
      const { data, error } = await supabaseAdmin
        .from('notes')
        .select(`
          *,
          recordings (*),
          ai_content (*)
        `)
        .eq('id', noteId)
        .eq('user_id', userId)
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          return null; // Not found
        }
        throw error;
      }

      // Transform ai_content to ensure the content field is properly structured
      // for Android/iOS clients that expect AIContentData format
      if (data && data.ai_content && Array.isArray(data.ai_content)) {
        data.ai_content = data.ai_content.map(item => {
          // Ensure content is a valid object
          const content = item.content || {};

          // For quiz content, ensure questions are properly wrapped
          if (item.content_type === 'quiz' && content.questions) {
            // If questions is a direct array, wrap it
            if (Array.isArray(content.questions)) {
              content.questions = { quiz_questions: content.questions };
            }
          }

          // Add note_id to content for consistency with generation responses
          content.note_id = content.note_id || item.note_id;
          content.id = content.id || item.id;

          return {
            ...item,
            content
          };
        });
      }

      return data;
    } catch (error) {
      logger.error('Error fetching note', { error: error.message, userId, noteId });
      throw new AppError('Failed to fetch note', 500);
    }
  }

  /**
   * Update a note
   */
  async updateNote(userId, noteId, updates) {
    try {
      const { data, error } = await supabaseAdmin
        .from('notes')
        .update(storable(updates))
        .eq('id', noteId)
        .eq('user_id', userId)
        .select()
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          return null; // Not found
        }
        throw error;
      }

      logger.info('Note updated', { userId, noteId });
      return data;
    } catch (error) {
      logger.error('Error updating note', { error: error.message, userId, noteId });
      throw new AppError('Failed to update note', 500);
    }
  }

  /**
   * Delete a note and the stored files that belong to it (audio recording, uploaded or scanned
   * document, generated audio / infographic). Returns true when the note is gone (also when it was
   * already gone, so a retried delete stays a success).
   *
   * Order: look up the files first (the DB cascade would hide them), delete the note row, then remove
   * the files best effort. A file that is already gone, or a storage failure, never fails the delete.
   */
  async deleteNote(userId, noteId) {
    try {
      const { data: note, error: lookupError } = await supabaseAdmin
        .from('notes')
        .select('id, metadata')
        .eq('id', noteId)
        .eq('user_id', userId)
        .maybeSingle();
      if (lookupError) throw lookupError;

      let cleanup = { files: [], recordingIds: [] };
      if (note) cleanup = await collectNoteFiles(supabaseAdmin, userId, note, logger);

      const { error } = await supabaseAdmin
        .from('notes')
        .delete()
        .eq('id', noteId)
        .eq('user_id', userId);

      if (error) throw error;

      logger.info('Note deleted', { userId, noteId, files: cleanup.files.length });

      if (cleanup.files.length > 0 || cleanup.recordingIds.length > 0) {
        try {
          await removeFiles(supabaseAdmin, cleanup.files, logger);
          if (cleanup.recordingIds.length > 0) {
            // Rows linked by note_id went with the note (ON DELETE CASCADE); this clears one that was not linked.
            await supabaseAdmin.from('recordings').delete().eq('user_id', userId).in('id', cleanup.recordingIds);
          }
        } catch (cleanupError) {
          logger.error('Note file cleanup failed', { error: cleanupError.message, userId, noteId });
        }
      }
      return true;
    } catch (error) {
      logger.error('Error deleting note', { error: error.message, userId, noteId });
      throw new AppError('Failed to delete note', 500);
    }
  }

  /**
   * Search notes by content
   */
  async searchNotes(userId, searchQuery) {
    try {
      const { data, error } = await supabaseAdmin
        .from('notes')
        .select('*')
        .eq('user_id', userId)
        .or(`title.ilike.%${searchQuery}%,content.ilike.%${searchQuery}%`)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) throw error;

      return data;
    } catch (error) {
      logger.error('Error searching notes', { error: error.message, userId });
      throw new AppError('Failed to search notes', 500);
    }
  }
}

module.exports = new NoteService();
