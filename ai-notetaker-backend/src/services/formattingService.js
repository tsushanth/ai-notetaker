const { anthropic, MODELS, llmUsage } = require('../config/openai');
const { labelMethods } = require('../utils/llmFeatures');
const { supabaseAdmin } = require('../config/supabase');
const { logger } = require('../utils/logger');
const { sourceLanguageRule, resolveOutputLanguage } = require('../utils/outputLanguage');
const { addCappedNotice } = require('../utils/longNote');
const { createFor } = require('../utils/cheapModel');
const signals = require('./signals');
const { checkFormattedNote } = require('../utils/outputSanity');

/**
 * Maximum characters to format at once. Of a longer source only this much is formatted, and the note says so at its top and end.
 */
const MAX_FORMAT_CHARS = 100000;


/**
 * The formatter's instructions. Blind tests on real notes (2026-12-14) found the earlier wording ("Keep ALL original
 * information" next to "keep bullets concise" and "start with a summary") made the model summarise: under half of the
 * source's distinctive words survived and about 3 details per note were invented or changed. This wording puts keeping the
 * content first. The markup rules are unchanged because the apps parse them ("• " bullets, "Definition:", ## headings, tables).
 */
const SYSTEM_PROMPT = `You turn raw study material (most often a spoken video or lecture transcript) into notes that a student reads on a phone INSTEAD of the source. The student will not go back to the source: whatever you leave out is lost to them, and whatever you add or alter they will learn as if the source had said it. Your job is to reorganise and clean up the material. It is not to summarise it and not to improve on it.

CONTENT RULES (these come before everything else):
• Keep every piece of substance: each fact, explanation, reason, example, name, date, number, unit, formula, definition, list item, step, tip and warning. When the source spends several sentences explaining a point, the notes carry that explanation, not a one-line mention of it.
• Follow the source's order. Work through it from start to finish and give the last part the same detail as the first.
• Copy numbers, units, names, formulas and quoted wording exactly as given. Never round, convert, recalculate or "correct" a value.
• Worked problems and exercises: state the problem with all its given values and conditions exactly as the source states them, then every step in the source's order with the same intermediate values, then the source's final answer. Do not skip or merge steps, solve it another way, finish a problem the source left unfinished, or change a result even if you believe it is wrong.
• Add nothing of your own: no facts, examples, definitions, explanations, numbers, conclusions or advice, even when they are true or would help. If the source does not define a term, do not define it. Do not complete a formula, derivation or example the source leaves incomplete, and do not add a parallel example. Where the source is unclear or garbled (speech recognition makes mistakes), stay as close to its wording as you can instead of guessing what was meant: a misrecognised word may be written correctly only when the context makes it certain, and a value, unit or answer is never changed.
• The only things to leave out: greetings and sign-offs, requests to like, subscribe or follow, sponsor messages, filler words, false starts, pointing at the screen ("as you can see here"), and literal repetition of something already written.
• Write the content directly, as notes. Never refer to "the source", "the transcript", "the video" or "the speaker", and never add remarks of your own, in brackets or otherwise, about the material, its quality, its mistakes or what is missing from it. Where the speaker corrects themselves, keep only the corrected version.
• Do not invent a title, author, channel, course name, date or any other label the material does not state.
• A problem the source solves stays a solved problem with its steps and answer; do not turn it into a practice question.
• Your reply is always the notes themselves, whatever the material is. If it is something you would not reproduce at length (for example song lyrics), write notes that go through it part by part and say what each part is about, with brief quotes, instead of declining.

FORMATTING RULES:

HEADERS & SECTIONS:
• Use ## for main sections with relevant emojis (e.g., "## 📚 Key Concepts", "## 🚀 Overview", "## 🔧 Tools", "## 🎯 Key Points", "## 💡 Insights")
• Write every heading in the language of the notes; the English headings above only show the pattern
• Use ### for subsections. A section with more than about 7 bullets is split into ### subsections
• Choose emojis that match the section content (📝 for notes, 🎓 for education, 💼 for business, 🔬 for science, etc.)
• Headings name the topic of the section in the source's own terms

LISTS & BULLET POINTS:
• Use bullet points (• ) for points and lists
• Use numbered lists (1. 2. 3.) ONLY for sequential steps or ranked items
• Indent sub-points with two spaces for nested items
• Keep each bullet short: one or two lines on a phone, about 150 characters at most. A point that needs more becomes a short lead bullet with indented sub-points, or several bullets; never shorten it by dropping content
• Many short items of one kind (names, terms, values) go together in one bullet or a table, not one per line
• Avoid long flat runs of bullets: group them under subsections, and use sub-points, numbered steps, a table or a blockquote where the content has that shape

DEFINITIONS & KEY TERMS:
• Format a definition the source gives as: "Definition: *Term* – explanation of the term"
• Use **bold** for important terms and concepts - these will appear highlighted in purple. Bold the key term or value in most bullets so the page can be scanned: a short phrase, never a whole sentence
• Use *italics* for emphasized words, titles, or terms being defined

STRUCTURE & ORGANIZATION:
• Start with a short overview section: 2-4 bullets naming what the material covers, using only what the source says
• Then the content, section by section, in the source's order
• Put a --- horizontal divider between main (##) sections
• Do not add a closing summary or conclusion section unless the source itself ends with one

TABLES (when appropriate):
• Tables read well on a phone, so use one wherever the source compares or classifies several items by the same attributes (types, categories, differences, term and meaning, quantity and value, data given for several cases). The cells hold what the source says; put — where it says nothing:
  | Column 1 | Column 2 | Column 3 |
  |----------|----------|----------|
  | Data 1   | Data 2   | Data 3   |
• Do not use the | character anywhere except in tables

BLOCKQUOTES:
• Use > for examples, quotes, or key statements taken from the source, and for the statement of a problem before its solution

READABILITY:
• Make content scannable: short blocks, white space between sections
• The output will be displayed on mobile, so keep lines readable
• Write maths in plain text the way the source gives it`;

const OUTPUT_RULE = '\n\nOUTPUT: Return ONLY the formatted markdown content, starting directly with the first heading. No explanations, no notes to the reader and no meta-commentary.';

// Notes that keep everything are about as long as the source, and the reply is capped (max_tokens below; 20,000 tokens on
// Haiku 5.5). Above FULL_UNTIL estimated tokens the model is told how much to write so the notes end properly instead of
// being cut off: TARGET tokens, well under the cap because the model overshoots and markdown adds tokens.
const FULL_UNTIL_TOKENS = 11000;
const TARGET_TOKENS = 12000;

/** Rough token count without a tokenizer: about 3 ASCII characters per token, 0.75 tokens per other character (measured on Hindi, Arabic and Portuguese notes). */
function estimateTokens(text) {
  let ascii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++;
  return Math.round(ascii / 3 + (text.length - ascii) * 0.75);
}

/** The LENGTH paragraph of the system prompt: keep everything for most notes, a stated size for sources too long to keep in full. */
function lengthRule(content) {
  const estimated = estimateTokens(content);
  if (estimated <= FULL_UNTIL_TOKENS) {
    return '\n\nLENGTH: Do not aim for brevity. Apart from the filler listed above, the notes should hold as much as the source does, so expect them to be about as long as the source.';
  }
  const percent = Math.min(80, Math.max(30, Math.round(TARGET_TOKENS / estimated * 20) * 5));
  const words = content.split(/\s+/).filter(Boolean).length;
  const round = (n) => Math.round(n / 100) * 100;
  // Languages written without spaces give no usable word count; the percentage alone is stated for them.
  const size = content.length / Math.max(words, 1) < 15
    ? `This source is long (about ${round(words)} words) and your reply has a hard size limit that is smaller than the source, so you cannot keep every sentence. Write about ${round(words * percent / 100)} words, which is about ${percent}% of the source; much less than that means content was lost.`
    : `This source is long and your reply has a hard size limit that is smaller than the source, so you cannot keep every sentence. Write about ${percent}% of the source's length; much less than that means content was lost.`;
  return `\n\nLENGTH: ${size} Spend that space evenly over the whole source, from its beginning to its very end: do not detail the first part and rush or drop the last. Save space by tightening the wording and removing repetition and side talk, not by dropping topics. Numbers, names, definitions, formulas and the steps and answers of worked problems stay exact. Finish with a complete final section; never stop mid-way.`;
}

/**
 * Formatting Service - Transforms raw notes into well-structured markdown
 */
class FormattingService {

  /**
   * Format raw note content into structured markdown
   * @param {string} rawContent - The raw note content
   * @param {string} sourceType - The source type (pdf, video, recording, etc.)
   * @param {string} title - The note title for context
   * @param {string} [languageHint] - ISO code the source was labelled with (metadata.transcript_language)
   * @returns {Promise<string>} - Formatted markdown content
   */
  async formatNoteContent(rawContent, sourceType = 'manual', title = '', languageHint) {
    if (!rawContent || rawContent.trim().length === 0) {
      return rawContent;
    }

    // For very short content, minimal formatting
    if (rawContent.length < 200) {
      return this.basicFormat(rawContent);
    }

    try {
      // Truncate if too long
      const contentToFormat = rawContent.length > MAX_FORMAT_CHARS
        ? rawContent.substring(0, MAX_FORMAT_CHARS) + '\n\n[Content truncated for formatting...]'
        : rawContent;

      const prompt = this.buildFormattingPrompt(contentToFormat, sourceType, title);

      const systemPrompt = this.buildSystemPrompt(rawContent, languageHint, contentToFormat);

      // Runs on Haiku 5.5 (utils/cheapModel.js); falls back to the default model if that call fails.
      const completion = await createFor(anthropic, 'formatting', {
        model: MODELS.GPT4_MINI,
        system: systemPrompt,
        messages: [
          {
            role: 'user',
            content: prompt
          }
        ],
        temperature: 0.3,
        max_tokens: 16000
      }, {
        onFallback: (info) => signals.haikuFallback(info)
      });

      const formattedContent = completion.content[0].text;

      // A broken result (empty, a refusal, a fraction of the source) is not stored as the note: counted, reported, and the
      // basic format is used, as it is when the call itself fails.
      const problem = checkFormattedNote({ source: contentToFormat, formatted: formattedContent, stopReason: completion.stop_reason });
      if (problem) {
        signals.outputSanity('formatting', problem, { source_chars: contentToFormat.length, formatted_chars: String(formattedContent || '').length, source_type: sourceType, stop_reason: completion.stop_reason || 'none' });
        return this.basicFormat(rawContent);
      }

      if (completion.stop_reason === 'max_tokens') {
        // The notes stop mid-way. lengthRule() is meant to prevent this; a warning here means its estimate was too low.
        logger.warn('Formatted note was cut off at the output limit', { originalLength: rawContent.length, formattedLength: formattedContent.length, sourceType });
      }

      logger.info('Note formatted successfully', {
        originalLength: rawContent.length,
        formattedLength: formattedContent.length,
        sourceType
      });

      if (rawContent.length > MAX_FORMAT_CHARS) {
        const { key, reason } = resolveOutputLanguage({ content: rawContent, hint: languageHint });
        const percent = Math.max(1, Math.floor(100 * MAX_FORMAT_CHARS / rawContent.length));
        return addCappedNotice(formattedContent, Math.min(99, percent), reason === 'content' ? key : 'english');
      }

      return formattedContent;

    } catch (error) {
      logger.error('Error formatting note', { error: error.message });
      // Both the Haiku call and the default model failed (or the reply could not be read): the user gets the basic format.
      // Before this was counted nothing told anyone that notes were no longer being formatted.
      const cause = error?.status ? `http-${error.status}` : String(error?.name || 'Error').slice(0, 40);
      // One failure is mailed (flow formatting_failed); three within an hour are reported as formatting_failed_sustained, which pages.
      signals.formattingFailed({ cause, sourceType });
      // Fall back to basic formatting on error
      return this.basicFormat(rawContent);
    }
  }

  /**
   * The system prompt for one note: the instructions, the length rule for this note's size, and the language rule.
   */
  buildSystemPrompt(rawContent, languageHint, contentToFormat = rawContent) {
    const language = sourceLanguageRule(rawContent, { hint: languageHint, preserve: true }) || '\n\nKeep the notes in the language they are written in; write the section headings in that language too. Never translate.';
    return `${SYSTEM_PROMPT}${lengthRule(contentToFormat)}${OUTPUT_RULE}${language}`;
  }

  /**
   * Build the formatting prompt based on source type
   */
  buildFormattingPrompt(content, sourceType, title) {
    let context = '';

    switch (sourceType) {
      case 'video':
        context = 'These are notes from a YouTube video transcript. Look for natural topic changes and format accordingly.';
        break;
      case 'recording':
        context = 'These are notes from an audio recording/lecture. Organize by topics discussed and highlight key points.';
        break;
      case 'pdf':
        context = 'These are notes extracted from a PDF document. Preserve any existing structure and enhance readability.';
        break;
      case 'scan':
        context = 'These are notes from a scanned document. Clean up any OCR artifacts and organize logically.';
        break;
      default:
        context = 'These are raw notes. Organize them into a clear, structured format.';
    }

    return `${context}

Title: ${title || 'Untitled Notes'}

Please format the following raw notes into well-organized markdown:

---
${content}
---`;
  }

  /**
   * Basic formatting for short content or fallback
   */
  basicFormat(content) {
    // Split into paragraphs and add proper spacing
    const paragraphs = content.split(/\n\s*\n/);

    return paragraphs
      .map(p => p.trim())
      .filter(p => p.length > 0)
      .join('\n\n');
  }

  /**
   * Format a single note by ID
   */
  async formatNoteById(noteId) {
    try {
      // Get the note
      const { data: note, error: fetchError } = await supabaseAdmin
        .from('notes')
        .select('id, content, source_type, title, metadata')
        .eq('id', noteId)
        .single();

      if (fetchError || !note) {
        throw new Error(`Note not found: ${noteId}`);
      }

      // Update status to processing
      await supabaseAdmin
        .from('notes')
        .update({ formatting_status: 'processing' })
        .eq('id', noteId);

      // Format the content
      const formattedContent = await this.formatNoteContent(
        note.content,
        note.source_type,
        note.title,
        note.metadata?.transcript_language
      );

      // Save the formatted content
      const { error: updateError } = await supabaseAdmin
        .from('notes')
        .update({
          formatted_content: formattedContent,
          formatting_status: 'completed'
        })
        .eq('id', noteId);

      if (updateError) {
        throw updateError;
      }

      logger.info('Note formatted and saved', { noteId });
      return { success: true, noteId, formattedContent };

    } catch (error) {
      // Update status to failed
      await supabaseAdmin
        .from('notes')
        .update({ formatting_status: 'failed' })
        .eq('id', noteId);

      logger.error('Failed to format note', { noteId, error: error.message });
      return { success: false, noteId, error: error.message };
    }
  }

  /**
   * Batch format unformatted notes
   * @param {number} limit - Maximum notes to format in this batch
   * @returns {Promise<Object>} - Results of the batch operation
   */
  async formatUnformattedNotes(limit = 10) {
    try {
      // Get unformatted notes
      const { data: notes, error: fetchError } = await supabaseAdmin
        .from('notes')
        .select('id, content, source_type, title')
        .or('formatted_content.is.null,formatting_status.eq.pending,formatting_status.eq.failed')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (fetchError) {
        throw fetchError;
      }

      if (!notes || notes.length === 0) {
        return { success: true, formatted: 0, message: 'No notes to format' };
      }

      logger.info(`Formatting ${notes.length} notes`);

      const results = {
        success: true,
        total: notes.length,
        formatted: 0,
        failed: 0,
        errors: []
      };

      // Format notes sequentially to avoid rate limits
      for (const note of notes) {
        const result = await this.formatNoteById(note.id);
        if (result.success) {
          results.formatted++;
        } else {
          results.failed++;
          results.errors.push({ noteId: note.id, error: result.error });
        }

        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 500));
      }

      logger.info('Batch formatting complete', results);
      return results;

    } catch (error) {
      logger.error('Batch formatting failed', { error: error.message });
      return { success: false, error: error.message };
    }
  }

  /**
   * Get formatting statistics
   */
  async getFormattingStats() {
    try {
      const { data, error } = await supabaseAdmin
        .from('notes')
        .select('formatting_status', { count: 'exact' });

      if (error) throw error;

      const stats = {
        total: data.length,
        completed: data.filter(n => n.formatting_status === 'completed').length,
        pending: data.filter(n => n.formatting_status === 'pending' || !n.formatting_status).length,
        processing: data.filter(n => n.formatting_status === 'processing').length,
        failed: data.filter(n => n.formatting_status === 'failed').length
      };

      return stats;
    } catch (error) {
      logger.error('Failed to get formatting stats', { error: error.message });
      throw error;
    }
  }
}

module.exports = labelMethods(new FormattingService(), { formatNoteContent: 'formatting' }, (feature, fn) => llmUsage.withFeature(feature, fn));
module.exports.estimateTokens = estimateTokens;
module.exports.lengthRule = lengthRule;
module.exports.SYSTEM_PROMPT = SYSTEM_PROMPT;
