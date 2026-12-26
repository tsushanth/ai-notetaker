const { AppError } = require('../middleware/errorHandler');
const { logger } = require('../utils/logger');

/** True when the bundled example has everything a note needs. */
function isPublishable(example) {
  return !!(example && example.ready && example.key && example.url && example.title && example.transcript && example.summary);
}

/**
 * The example video's note for this person: the copy they already have (same example key), else a new copy of the note written in
 * advance (formatted already, so no formatting run). Never calls a model or the captions vendor and never books an allowance slot.
 * Returns { note, reused }.
 */
async function openExampleNote(userId, { db, example = require('../data/exampleVideo') } = {}) {
  if (!isPublishable(example)) {
    throw Object.assign(new AppError('The example video is not available right now.', 404), { publicCode: 'EXAMPLE_UNAVAILABLE' });
  }
  const supabase = db || require('../config/supabase').supabaseAdmin;

  const { data: rows, error: findError } = await supabase
    .from('notes')
    .select('*')
    .eq('user_id', userId)
    .eq('source_url', example.url)
    .limit(20);
  if (findError) throw findError;
  const existing = (rows || []).find((r) => r && r.metadata && r.metadata.example_key === example.key);
  if (existing) return { note: existing, reused: true };

  const { data: note, error } = await supabase
    .from('notes')
    .insert({
      user_id: userId,
      title: example.title,
      content: example.transcript,
      formatted_content: example.summary,
      formatting_status: 'completed',
      source_type: 'video',
      source_url: example.url,
      metadata: {
        video_id: example.videoId,
        channel: example.channel,
        thumbnail: example.thumbnail,
        transcript_source: 'example',
        transcript_language: example.language || 'en',
        example: true,
        example_key: example.key,
        segment_count: 1,
      },
    })
    .select()
    .single();
  if (error) throw error;

  // Quiz and flashcards written in advance, in the shape the generators save (aiService.saveAIContent), so the tabs open them
  // like any generated set and nothing is generated. A failure here leaves a working note (the tabs can still generate).
  const study = [
    example.quiz && example.quiz.length && { note_id: note.id, content_type: 'quiz', content: { questions: example.quiz, difficulty: 'medium', num_questions: example.quiz.length, model: 'example' } },
    example.flashcards && example.flashcards.length && { note_id: note.id, content_type: 'flashcards', content: { flashcards: example.flashcards, num_cards: example.flashcards.length, model: 'example' } },
  ].filter(Boolean);
  if (study.length) {
    const { error: studyError } = await supabase.from('ai_content').insert(study);
    if (studyError) logger.warn('Example quiz/flashcards not saved', { userId, noteId: note.id, error: studyError.message });
  }
  logger.info('Example video note created', { userId, noteId: note.id, exampleKey: example.key });
  return { note, reused: false };
}

module.exports = { openExampleNote, isPublishable };
