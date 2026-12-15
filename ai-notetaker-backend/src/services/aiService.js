const { anthropic, MODELS, PRICING, llmUsage } = require('../config/openai');
const { labelMethods } = require('../utils/llmFeatures');
const { supabaseAdmin } = require('../config/supabase');
const { logger } = require('../utils/logger');
const { AppError } = require('../middleware/errorHandler');
const noteService = require('./noteService');
const { resolveNoteId } = require('./welcomeNote');
const { resolveOutputLanguage } = require('../utils/outputLanguage');
const promptCache = require('../utils/promptCache');
const resultCache = require('./resultCache');
const { createFor, modelFor, HAIKU_MODEL } = require('../utils/cheapModel');
const studyPrompts = require('../utils/studyPrompts');
const signals = require('./signals');
const { checkTextAnswer } = require('../utils/outputSanity');
// A feature that runs on Haiku 5.5 (utils/cheapModel.js) fell back to the default model: logged (never content), counted per
// feature and reason, emailed on the first one and again when they keep coming (services/signals.js).
const onHaikuFallback = (info) => signals.haikuFallback(info);
const { StructuredOutputError, parseQuiz, parseFlashcards, parseMindMap, salvageMindMap, requestStructured, enoughOf } = require('../utils/aiOutput');

/**
 * Maximum characters to send to AI (approximately 100K tokens = ~400K chars)
 * GPT-4's context is 128K tokens, we leave room for system prompts and response
 */
const MAX_CONTENT_CHARS = promptCache.maxContentChars(350000); // AI_MAX_CONTENT_CHARS lowers it (not below 10,000)

/**
 * Truncate content to fit within token limits
 * Uses intelligent truncation: keeps beginning and samples from rest
 */
function truncateContent(content, maxChars = MAX_CONTENT_CHARS) {
  if (content.length <= maxChars) {
    return content;
  }

  // For very long content, keep the first 80% and last 10% of allowed chars
  const firstPart = Math.floor(maxChars * 0.85);
  const lastPart = Math.floor(maxChars * 0.10);

  const truncated = content.substring(0, firstPart) +
    '\n\n[... content truncated for length ...]\n\n' +
    content.substring(content.length - lastPart);

  logger.info('Content truncated for AI processing', {
    originalLength: content.length,
    truncatedLength: truncated.length,
    maxChars
  });

  return truncated;
}

/** Shown to the user when the model reply could not be read even after a retry. */
const MINDMAP_MAX_NODES = 30;
const MINDMAP_MAX_TOKENS = 6000;
const MINDMAP_TOKEN_CAP = 12000;

const structuredFailure = (what) => new AppError(`We couldn't generate ${what} from this note just now. Please try again.`, 502);

// usage_logs: a summary served from the result cache made no model call (zero tokens, zero cost).
const RESULT_CACHE_MODEL = 'result-cache';

/** The model name usage_logs records and prices: the response's model without its date suffix; the default model when unknown. */
function usageModel(model) {
  if (!model || typeof model !== 'string') return MODELS.GPT4_MINI;
  if (PRICING[model] || model === RESULT_CACHE_MODEL) return model;
  const undated = model.replace(/-\d{8}$/, '');
  return PRICING[undated] ? undated : model;
}

class AIService {

  /** The language the answer is written in (explicit choice > source content > UI locale > English); see utils/outputLanguage.js. */
  outputLanguage(note, language, languageSource, uiLocale) {
    return resolveOutputLanguage({ requested: language, source: languageSource, content: note?.content, hint: note?.metadata?.transcript_language, uiLocale });
  }

  /**
   * Chat with note content
   */
  async chatWithNote(userId, noteId, question, conversationHistory = [], language, languageSource, uiLocale) {
    try {
      // Get note content
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      // Build conversation messages
      const messages = [
        {
          role: 'system',
          content: `You are a helpful AI assistant helping a student understand their notes. Here are the notes:

${truncateContent(note.content)}

Answer questions based on these notes. Be concise, clear, and educational.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`
        }
      ];

      // Add conversation history
      // The client supplies the history: bound it (CHAT_HISTORY_MAX_MESSAGES / CHAT_HISTORY_MAX_CHARS) so one request cannot send megabytes.
      const history = promptCache.boundedHistory(conversationHistory);
      if (history.length > 0) {
        history.forEach(msg => {
          messages.push({
            role: msg.isUser ? 'user' : 'assistant',
            content: msg.text
          });
        });
      }

      // Add current question
      messages.push({
        role: 'user',
        content: question
      });

      // Extract system message and user/assistant messages
      const systemContent = messages[0].content;
      const userMessages = messages.slice(1);

      const completion = await createFor(anthropic, 'chat', {
        model: MODELS.GPT4_MINI,
        system: promptCache.cachedSystem(systemContent), // PROMPT_CACHE=chat|all: same text, marked cacheable (note + fixed instructions)
        messages: userMessages,
        temperature: 0.7,
        max_tokens: 1024
      }, { onFallback: onHaikuFallback });

      const answer = completion.content[0].text;
      const chatProblem = checkTextAnswer({ text: answer, stopReason: completion.stop_reason });
      if (chatProblem) {
        signals.outputSanity('chat', chatProblem, { stop_reason: completion.stop_reason || 'none' });
        if (chatProblem === 'empty') throw new Error('Chat reply was empty');
      }

      // Log usage
      await this.logUsage(userId, 'chat', completion.usage, completion.model);

      logger.info('Chat response generated', { userId, noteId });

      return {
        answer,
        note_id: noteId
      };

    } catch (error) {
      logger.error('Error in chat', { error: error.message, userId, noteId });
      throw new AppError('Failed to generate chat response', 500);
    }
  }

  /**
   * Generate chat suggestions based on note content
   */
  async generateChatSuggestions(userId, noteId, language, languageSource, uiLocale) {
    try {
      logger.info('Generating chat suggestions', { userId, noteId, language });

      // Get note content
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      // Truncate content if too long (to save tokens)
      const truncatedContent = note.content.length > 3000
        ? note.content.substring(0, 3000) + '...'
        : note.content;

      const completion = await anthropic.messages.create({
        model: MODELS.GPT4_MINI,
        system: `You are helping a student understand their notes. Based on the content provided, generate exactly 3 thoughtful questions the student might want to ask about this material. The questions should:
- Be specific to the actual content
- Help deepen understanding
- Range from basic comprehension to analytical thinking

Return ONLY a JSON array of 3 strings, no other text. Example: ["Question 1?", "Question 2?", "Question 3?"]${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`,
        messages: [
          {
            role: 'user',
            content: `Here are the notes:\n\n${truncatedContent}`
          }
        ],
        temperature: 0.7,
        max_tokens: 300
      });

      const responseText = completion.content[0].text.trim();

      // Parse JSON response
      let suggestions;
      try {
        suggestions = JSON.parse(responseText);
        if (!Array.isArray(suggestions)) {
          throw new Error('Response is not an array');
        }
        // Ensure we have exactly 3 suggestions
        suggestions = suggestions.slice(0, 3);
      } catch (parseError) {
        logger.warn('Failed to parse suggestions JSON, using fallback', { responseText });
        // Fallback: try to extract questions from text
        suggestions = [
          "What are the main concepts covered in these notes?",
          "Can you explain the key points in simpler terms?",
          "What are some practical applications of this material?"
        ];
      }

      // Log usage
      await this.logUsage(userId, 'suggestions', completion.usage, completion.model);

      logger.info('Chat suggestions generated', { userId, noteId, count: suggestions.length });

      return {
        suggestions,
        note_id: noteId
      };

    } catch (error) {
      logger.error('Error generating suggestions', { error: error.message, userId, noteId });
      throw new AppError('Failed to generate suggestions', 500);
    }
  }

  /**
   * Generate summary from note content
   */
  async generateSummary(userId, noteId, options = {}) {
    const { length = 'medium', language, language_source: languageSource, ui_locale: uiLocale } = options;

    try {
      // Get note content
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      const lengthInstructions = {
        short: 'in 2-3 sentences',
        medium: 'in 1-2 paragraphs',
        long: 'in a detailed, comprehensive summary'
      };

      const content = truncateContent(note.content);
      const prompt = `Please provide a ${length} summary of the following content ${lengthInstructions[length]}:\n\n${content}`;
      const outLang = this.outputLanguage(note, language, languageSource, uiLocale);
      const system = `You are a helpful assistant that creates clear, concise summaries of educational content.${outLang.instruction}`;
      const maxTokens = length === 'long' ? 1000 : length === 'medium' ? 500 : 200;

      // Same note, same length, same OUTPUT language (the one resolved above, not the raw request value: "auto" and "english" can both
      // end up Polish), same model: the stored result (RESULT_CACHE=on serves it; report mode only counts). v2: v1 keys held the raw value.
      const summaryModel = modelFor('summary', MODELS.GPT4_MINI);
      const cacheKey = resultCache.keyFor('summary', ['v2', summaryModel, length, outLang.key, outLang.instruction, content]);
      const hit = await resultCache.lookup(cacheKey);

      let completion;
      if (hit && typeof hit.summary === 'string') {
        completion = { content: [{ text: hit.summary }], usage: { input_tokens: 0, output_tokens: 0 }, model: RESULT_CACHE_MODEL };
      } else {
        // PROMPT_CACHE=all puts the note first (cacheable, shared by short / medium / long) and the instruction after it.
        const split = promptCache.cachedUser(`Here is the content to summarize:\n\n${content}`, `Please provide a ${length} summary ${lengthInstructions[length]} of the content above.`);
        completion = await createFor(anthropic, 'summary', {
          model: MODELS.GPT4_MINI,
          system,
          messages: [{ role: 'user', content: split || prompt }],
          temperature: 0.7,
          max_tokens: maxTokens
        }, { onFallback: onHaikuFallback });
        const problem = checkTextAnswer({ text: completion?.content?.[0]?.text, stopReason: completion?.stop_reason });
        if (problem) {
          // Never cache or store an empty or declined summary: the request fails as it did before for an unreadable reply.
          signals.outputSanity('summary', problem, { stop_reason: completion?.stop_reason || 'none' });
          throw new Error(`Summary reply unusable: ${problem}`);
        }
        await resultCache.store(cacheKey, 'summary', { summary: completion.content[0].text });
      }

      const summary = completion.content[0].text;

      // Save AI content
      const aiContent = await this.saveAIContent(noteId, 'summary', {
        summary,
        length,
        language: outLang.key,
        model: summaryModel
      });

      // Log usage
      await this.logUsage(userId, 'summary', completion.usage, completion.model);

      logger.info('Summary generated', { userId, noteId, length, outputLanguage: outLang.key, languageReason: outLang.reason });

      return {
        id: aiContent.id,
        summary,
        length,
        note_id: noteId
      };

    } catch (error) {
      logger.error('Error generating summary', { error: error.message, userId, noteId });
      throw new AppError('Failed to generate summary', 500);
    }
  }

  /**
   * Generate quiz questions from note content
   */
  async generateQuiz(userId, noteId, options = {}) {
    const { difficulty = 'medium', num_questions = 5, language, language_source: languageSource, ui_locale: uiLocale } = options;

    logger.info('Generating quiz', { userId, noteId, difficulty, num_questions, language });

    try {
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      // On Haiku 5.5 the longer prompt in utils/studyPrompts.js is used. The default model keeps the prompt it was tested with,
      // also when a Haiku call falls back to it: with the longer prompt Sonnet 4.6 made more mistakes (8 against 2 on 8 notes).
      const quizOnHaiku = modelFor('quiz', MODELS.GPT4_MINI) === HAIKU_MODEL;
      const defaultPrompt = `Create ${num_questions} ${difficulty} multiple-choice quiz questions based on the following content. 
      
Format your response as a JSON array with this structure:
[
  {
    "question": "Question text?",
    "options": ["A) Option 1", "B) Option 2", "C) Option 3", "D) Option 4"],
    "correct_answer": "A",
    "explanation": "Brief explanation of why this is correct"
  }
]

Content:
${truncateContent(note.content)}`;
      const prompt = quizOnHaiku ? studyPrompts.quizPrompt({ count: num_questions, difficulty, content: truncateContent(note.content) }) : defaultPrompt;
      const quizSystem = `You are an expert educator who creates engaging, educational quiz questions. Always respond with valid JSON only: a single JSON array, no markdown fences and no text outside the JSON.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`;

      // About 250 tokens per question including the explanation; floor keeps small quizzes safe.
      const quizMaxTokens = Math.min(Math.max(num_questions * 250, 2000), 8000);
      const { value: parsedQuestions, usage, calls, partial } = await requestStructured({
        maxTokens: quizMaxTokens,
        isComplete: enoughOf(num_questions),
        request: ({ strictNote, maxTokens }) => {
          const params = (text) => ({ model: MODELS.GPT4_MINI, system: quizSystem, messages: [{ role: 'user', content: text + strictNote }], temperature: 0.8, max_tokens: maxTokens });
          return createFor(anthropic, 'quiz', params(prompt), { onFallback: onHaikuFallback, thinking: true, fallbackParams: params(defaultPrompt) });
        },
        parse: parseQuiz,
        onFailure: (info) => logger.warn('Quiz reply could not be parsed', { ...info, requested: num_questions, userId, noteId })
      });
      const questions = parsedQuestions.slice(0, num_questions);
      if (partial) signals.outputSanity('quiz', 'partial', { requested: num_questions, returned: questions.length });

      // Save AI content
      const aiContent = await this.saveAIContent(noteId, 'quiz', {
        questions,
        difficulty,
        num_questions,
        model: modelFor('quiz', MODELS.GPT4_MINI)
      });

      // Log usage
      await this.logUsage(userId, 'quiz', usage, calls);

      logger.info('Quiz generated', { userId, noteId, num_questions });

      return {
        id: aiContent.id,
        questions,
        difficulty,
        note_id: noteId,
        requested: num_questions,
        returned: questions.length,
        partial: partial || questions.length < num_questions
      };

    } catch (error) {
      logger.error('Error generating quiz', { error: error.message, userId, noteId });
      if (error instanceof StructuredOutputError) { signals.outputSanity('quiz', 'unusable'); throw structuredFailure('a quiz'); }
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to generate quiz', 500);
    }
  }

  /**
   * Generate flashcards from note content
   */
  async generateFlashcards(userId, noteId, options = {}) {
    // Support both 'num_cards' and 'count' for backwards compatibility
    const { num_cards, count, language, language_source: languageSource, ui_locale: uiLocale } = options;
    const cardCount = num_cards || count || 10;

    logger.info('Generating flashcards', { userId, noteId, options, num_cards, count, cardCount });

    try {
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      const cardsOnHaiku = modelFor('flashcards', MODELS.GPT4_MINI) === HAIKU_MODEL;
      const prompt = cardsOnHaiku ? studyPrompts.flashcardsPrompt({ count: cardCount, content: truncateContent(note.content) }) : `Create ${cardCount} flashcards based on the following content. Each flashcard should have a front (question/term) and back (answer/definition).

Format your response as a JSON array with this structure:
[
  {
    "front": "Question or term",
    "back": "Answer or definition"
  }
]

Content:
${truncateContent(note.content)}`;

      // Scale max_tokens based on card count (approximately 100 tokens per card)
      // The Haiku prompt allows a list on one card, so its cards run longer.
      const maxTokens = cardsOnHaiku ? Math.min(Math.max(cardCount * 200, 3000), 6000) : Math.min(Math.max(cardCount * 100, 1500), 4000);

      const { value: parsedCards, usage, calls, partial } = await requestStructured({
        maxTokens,
        isComplete: enoughOf(cardCount),
        request: ({ strictNote, maxTokens: budget }) => createFor(anthropic, 'flashcards', {
          model: MODELS.GPT4_MINI,
          system: `You are an expert educator who creates effective flashcards for studying. Always respond with valid JSON only: a single JSON array, no markdown fences and no text outside the JSON. You MUST create exactly ${cardCount} flashcards - no more, no less.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`,
          messages: [{ role: 'user', content: prompt + strictNote }],
          temperature: 0.7,
          max_tokens: budget
        }, { onFallback: onHaikuFallback, thinking: true }),
        parse: parseFlashcards,
        onFailure: (info) => logger.warn('Flashcard reply could not be parsed', { ...info, requested: cardCount, userId, noteId })
      });
      const flashcards = parsedCards.slice(0, cardCount);
      if (partial) signals.outputSanity('flashcards', 'partial', { requested: cardCount, returned: flashcards.length });

      // Save AI content
      const aiContent = await this.saveAIContent(noteId, 'flashcards', {
        flashcards,
        num_cards: cardCount,
        model: modelFor('flashcards', MODELS.GPT4_MINI)
      });

      // Log usage
      await this.logUsage(userId, 'flashcards', usage, calls);

      logger.info('Flashcards generated', { userId, noteId, num_cards: cardCount });

      return {
        id: aiContent.id,
        flashcards,
        note_id: noteId,
        requested: cardCount,
        returned: flashcards.length,
        partial: partial || flashcards.length < cardCount
      };

    } catch (error) {
      logger.error('Error generating flashcards', { error: error.message, userId, noteId });
      if (error instanceof StructuredOutputError) { signals.outputSanity('flashcards', 'unusable'); throw structuredFailure('flashcards'); }
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to generate flashcards', 500);
    }
  }

  /**
   * Generate interactive mind map from note content
   * Returns a structured JSON mind map with nodes and connections
   */
  async generateMindMap(userId, noteId, options = {}) {
    const { language, language_source: languageSource, ui_locale: uiLocale, includeExploration = true } = options;

    try {
      // The app sends its built-in welcome note under a fixed id; this user's copy is stored under another one.
      const storedId = await resolveNoteId(userId, noteId);
      const note = await noteService.getNoteById(userId, storedId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      const explorationInstruction = includeExploration
        ? `Additionally, for some key concepts, suggest 1-2 "exploratory" child nodes that go beyond the source material to help deepen understanding. Mark these with "isExploratory": true.`
        : '';

      const prompt = `Analyze the following content and create an interactive mind map structure. The mind map should:
1. Have a central topic node representing the main subject
2. Have 3-6 main branches representing key themes/topics
3. Each main branch should have 2-4 child nodes with supporting details
4. Keep labels concise (2-5 words) and each "content" field to one sentence of at most 25 words
5. Assign each main branch a different color from this palette: ["#BB86FC", "#03DAC6", "#CF6679", "#FF7597", "#FFB74D", "#81C784"]
${explorationInstruction}

Use at most ${MINDMAP_MAX_NODES} nodes in total, however long the content is: pick the most important ideas.

Return ONLY valid JSON in this exact structure:
{
  "title": "Central Topic",
  "nodes": [
    {
      "id": "1",
      "label": "Short Label",
      "content": "Detailed explanation of this concept",
      "level": 0,
      "parentId": null,
      "color": "#BB86FC",
      "isExploratory": false
    },
    {
      "id": "1.1",
      "label": "Child Label",
      "content": "More detail about this subtopic",
      "level": 1,
      "parentId": "1",
      "color": "#BB86FC",
      "isExploratory": false
    }
  ]
}

Content to analyze:
${truncateContent(note.content)}`;

      const { value: mindMapData, usage, calls, partial } = await requestStructured({
        // 3000 cut off real replies on both attempts; non-English text needs more tokens per node still.
        maxTokens: MINDMAP_MAX_TOKENS,
        maxTokensCap: MINDMAP_TOKEN_CAP,
        salvage: salvageMindMap,
        request: ({ strictNote, maxTokens }) => createFor(anthropic, 'mindmap', {
          model: MODELS.GPT4_MINI,
          system: `You are an expert educator who creates clear, visually organized mind maps for studying. Create hierarchical structures that help visual learners understand and remember content. Always respond with valid JSON only: a single JSON object, no markdown fences and no text outside the JSON.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`,
          messages: [{ role: 'user', content: prompt + strictNote }],
          temperature: 0.7,
          max_tokens: maxTokens
        }, { onFallback: onHaikuFallback }),
        parse: parseMindMap,
        // Log the cause and response shape only, never note or model content
        onFailure: (info) => logger.error('Mind map JSON parse failed', { ...info, userId, noteId })
      });

      // Save AI content
      const aiContent = await this.saveAIContent(storedId, 'mindmap', {
        title: mindMapData.title,
        nodes: mindMapData.nodes,
        model: modelFor('mindmap', MODELS.GPT4_MINI),
        ...(partial && { partial: true })
      });

      // Log usage
      await this.logUsage(userId, 'mindmap', usage, calls);

      logger.info('Mind map generated', { userId, noteId, nodeCount: mindMapData.nodes?.length });

      return {
        id: aiContent.id,
        title: mindMapData.title,
        nodes: mindMapData.nodes,
        note_id: noteId
      };

    } catch (error) {
      logger.error('Error generating mind map', { error: error.message, userId, noteId, stack: error.stack });
      if (error instanceof StructuredOutputError) { signals.outputSanity('mindmap', 'unusable'); throw structuredFailure('a mind map'); }
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to generate mind map', 500);
    }
  }

  /**
   * Generate visual learning diagram in Mermaid format
   */
  async generateDiagram(userId, noteId, options = {}) {
    const { style = 'flowchart', language, language_source: languageSource, ui_locale: uiLocale } = options;

    try {
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      const prompt = `Create a ${style} diagram in Mermaid syntax to visualize the key concepts from the following content. The diagram should help with visual learning and understanding relationships between concepts.

Return ONLY the Mermaid syntax, starting with the diagram type (e.g., "graph TD" or "mindmap" or "sequenceDiagram").

Content:
${note.content.substring(0, 3000)}`; // Limit content length

      const completion = await anthropic.messages.create({
        model: MODELS.GPT4_MINI,
        system: `You are an expert at creating educational diagrams using Mermaid syntax. Return only valid Mermaid syntax.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`,
        messages: [
          {
            role: 'user',
            content: prompt
          }
        ],
        temperature: 0.5,
        max_tokens: 1500
      });

      let diagram = completion.content[0].text.trim();
      
      // Remove markdown code fences if present
      diagram = diagram.replace(/```mermaid\n?/g, '').replace(/```\n?/g, '').trim();

      // Save AI content
      const aiContent = await this.saveAIContent(noteId, 'diagram', {
        diagram,
        style,
        model: MODELS.GPT4_MINI
      });

      // Log usage
      await this.logUsage(userId, 'diagram', completion.usage, completion.model);

      logger.info('Diagram generated', { userId, noteId, style });

      return {
        id: aiContent.id,
        diagram,
        style,
        note_id: noteId
      };

    } catch (error) {
      logger.error('Error generating diagram', { error: error.message, userId, noteId });
      throw new AppError('Failed to generate diagram', 500);
    }
  }

  /**
   * Generate podcast script from note content
   */
  /**
   * Generate podcast script only (no TTS audio).
   * Used by clients that synthesize on-device (Kokoro) — saves Cloud Run TTS cost.
   * Returns the same script format as generatePodcast (Host 1: / Host 2: lines).
   */
  async generatePodcastScriptOnly(userId, noteId, options = {}) {
    const opts = { ...options, generate_audio: false };
    const result = await this.generatePodcast(userId, noteId, opts);
    return {
      id: result.id,
      script: result.script,
      duration: result.duration,
      style: result.style,
      note_id: result.note_id,
    };
  }

  async generatePodcast(userId, noteId, options = {}) {
    const {
      duration = 'medium',
      style = 'conversational',
      num_hosts = 2,
      generate_audio = true,
      voice = 'nova',
      gender = 'female',  // 'female', 'male', or 'mixed' - determines voice pair for hosts
      language,
      language_source: languageSource,
      ui_locale: uiLocale
    } = options;

    try {
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      // Validate minimum content length for podcast generation
      const wordCount = (note.content || '').trim().split(/\s+/).filter(w => w.length > 0).length;
      const MIN_WORDS_FOR_PODCAST = 50;
      if (wordCount < MIN_WORDS_FOR_PODCAST) {
        throw new AppError(
          `Your note needs more content to generate a podcast. It currently has ${wordCount} words — please add at least ${MIN_WORDS_FOR_PODCAST} words of content and try again.`,
          400
        );
      }

      const durationConfig = {
        short: { minutes: '3-5', words: 600, minWords: 500 },
        medium: { minutes: '8-12', words: 1400, minWords: 1200 },
        long: { minutes: '15-20', words: 2500, minWords: 2000 }
      };

      const config = durationConfig[duration] || durationConfig.medium;

      const styleInstructions = {
        conversational: 'Create a natural, engaging conversation between hosts with back-and-forth dialogue, enthusiasm, and occasional interjections.',
        educational: 'Create an educational podcast with clear explanations, examples, and teaching moments.',
        storytelling: 'Create a narrative-driven podcast that tells a compelling story around the content.',
        interview: 'Create an interview-style podcast where one host asks insightful questions and the other provides detailed answers.'
      };

      const prompt = `Create a ${config.minutes} minute podcast script with TWO HOSTS having a conversation. ${styleInstructions[style]}

CRITICAL REQUIREMENTS:
1. LENGTH: The script MUST be approximately ${config.words} words (minimum ${config.minWords} words) for the ${config.minutes} minute runtime.
2. FORMAT: EVERY line of dialogue MUST start with either "Host 1:" or "Host 2:" on its own line. No other format.
3. TWO DISTINCT VOICES: Host 1 and Host 2 must alternate frequently throughout the entire script. Both hosts should speak roughly equal amounts.

Example format (follow this exactly):
Host 1: Welcome to our podcast! Today we're discussing...
Host 2: That's right! I'm really excited about this topic because...
Host 1: Let me start by explaining the first concept...
Host 2: That's a great point. I'd add that...

Guidelines:
- Make it a natural back-and-forth CONVERSATION between two people
- Include reactions, follow-up questions, and interjections from both hosts
- Both hosts should contribute insights and examples
- Add energy and enthusiasm from both speakers
- End with both hosts summarizing key takeaways

Content to discuss:
${truncateContent(note.content)}

IMPORTANT: Write dialogue for BOTH hosts alternating throughout. Do NOT write a monologue. Every paragraph must start with "Host 1:" or "Host 2:".`;

      const completion = await anthropic.messages.create({
        model: MODELS.GPT4_MINI,
        system: `You are an expert podcast scriptwriter who creates engaging, natural-sounding podcast scripts. Write dialogue that sounds authentic and conversational.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`,
        messages: [
          {
            role: 'user',
            content: prompt
          }
        ],
        temperature: 0.9,
        max_tokens: duration === 'long' ? 6000 : duration === 'medium' ? 4000 : 2000
      });

      const script = completion.content[0].text;

      // Prepare content object
      const contentData = {
        script,
        duration,
        style,
        num_hosts,
        model: MODELS.GPT4_MINI
      };

      // Generate audio if requested
      if (generate_audio) {
        try {
          logger.info('Generating podcast audio', { userId, noteId, gender });

          const ttsService = require('./ttsService');

          // Generate multi-voice audio from script (different voices for Host 1 & Host 2)
          const audioBuffer = await ttsService.generatePodcastAudio(script, { gender });

          // Upload to Supabase storage
          const audioUrl = await ttsService.uploadAudio(audioBuffer, userId, noteId);

          contentData.audio_url = audioUrl;
          contentData.gender = gender;

          logger.info('Podcast audio generated', { userId, noteId, gender });
        } catch (audioError) {
          logger.error('Failed to generate podcast audio', {
            error: audioError.message,
            userId,
            noteId
          });
          // Continue without audio - don't fail the whole request
          contentData.audio_generation_failed = true;
        }
      }

      // Save AI content
      const aiContent = await this.saveAIContent(noteId, 'podcast', contentData);

      // Log usage
      await this.logUsage(userId, 'podcast', completion.usage, completion.model);

      logger.info('Podcast script generated', {
        userId,
        noteId,
        duration,
        style,
        hasAudio: !!contentData.audio_url
      });

      return {
        id: aiContent.id,
        script,
        audio_url: contentData.audio_url,
        duration,
        style,
        note_id: noteId
      };

    } catch (error) {
      logger.error('Error generating podcast', {
        error: error.message,
        userId,
        noteId
      });
      // Preserve specific error messages (e.g., content too short) instead of generic fallback
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError('Failed to generate podcast', 500);
    }
  }

  /**
   * Generate podcast with a pre-created placeholder record
   * Updates the placeholder instead of creating a new record
   */
  async generatePodcastWithPlaceholder(userId, noteId, placeholderId, options = {}) {
    const {
      duration = 'medium',
      style = 'conversational',
      num_hosts = 2,
      generate_audio = true,
      voice = 'nova',
      gender = 'female',
      language,
      language_source: languageSource,
      ui_locale: uiLocale
    } = options;

    try {
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      // Validate minimum content length for podcast generation
      const wordCount = (note.content || '').trim().split(/\s+/).filter(w => w.length > 0).length;
      const MIN_WORDS_FOR_PODCAST = 50;
      if (wordCount < MIN_WORDS_FOR_PODCAST) {
        throw new AppError(
          `Your note needs more content to generate a podcast. It currently has ${wordCount} words — please add at least ${MIN_WORDS_FOR_PODCAST} words of content and try again.`,
          400
        );
      }

      const durationConfig = {
        short: { minutes: '3-5', words: 600, minWords: 500 },
        medium: { minutes: '8-12', words: 1400, minWords: 1200 },
        long: { minutes: '15-20', words: 2500, minWords: 2000 }
      };

      const config = durationConfig[duration] || durationConfig.medium;

      const styleInstructions = {
        conversational: 'Create a natural, engaging conversation between hosts with back-and-forth dialogue, enthusiasm, and occasional interjections.',
        educational: 'Create an educational podcast with clear explanations, examples, and teaching moments.',
        storytelling: 'Create a narrative-driven podcast that tells a compelling story around the content.',
        interview: 'Create an interview-style podcast where one host asks insightful questions and the other provides detailed answers.'
      };

      const prompt = `Create a ${config.minutes} minute podcast script with TWO HOSTS having a conversation. ${styleInstructions[style]}

CRITICAL REQUIREMENTS:
1. LENGTH: The script MUST be approximately ${config.words} words (minimum ${config.minWords} words) for the ${config.minutes} minute runtime.
2. FORMAT: EVERY line of dialogue MUST start with either "Host 1:" or "Host 2:" on its own line. No other format.
3. TWO DISTINCT VOICES: Host 1 and Host 2 must alternate frequently throughout the entire script. Both hosts should speak roughly equal amounts.

Example format (follow this exactly):
Host 1: Welcome to our podcast! Today we're discussing...
Host 2: That's right! I'm really excited about this topic because...
Host 1: Let me start by explaining the first concept...
Host 2: That's a great point. I'd add that...

Guidelines:
- Make it a natural back-and-forth CONVERSATION between two people
- Include reactions, follow-up questions, and interjections from both hosts
- Both hosts should contribute insights and examples
- Add energy and enthusiasm from both speakers
- End with both hosts summarizing key takeaways

Content to discuss:
${truncateContent(note.content)}

IMPORTANT: Write dialogue for BOTH hosts alternating throughout. Do NOT write a monologue. Every paragraph must start with "Host 1:" or "Host 2:".`;

      const completion = await anthropic.messages.create({
        model: MODELS.GPT4_MINI,
        system: `You are an expert podcast scriptwriter who creates engaging, natural-sounding podcast scripts. Write dialogue that sounds authentic and conversational.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`,
        messages: [
          {
            role: 'user',
            content: prompt
          }
        ],
        temperature: 0.9,
        max_tokens: duration === 'long' ? 6000 : duration === 'medium' ? 4000 : 2000
      });

      const script = completion.content[0].text;

      // Prepare content object
      const contentData = {
        script,
        duration,
        style,
        num_hosts,
        model: MODELS.GPT4_MINI
      };

      // Generate audio if requested
      if (generate_audio) {
        try {
          logger.info('Generating podcast audio', { userId, noteId, gender, placeholderId });

          const ttsService = require('./ttsService');

          // Generate multi-voice audio from script (different voices for Host 1 & Host 2)
          const audioBuffer = await ttsService.generatePodcastAudio(script, { gender });

          // Upload to Supabase storage
          const audioUrl = await ttsService.uploadAudio(audioBuffer, userId, noteId);

          contentData.audio_url = audioUrl;
          contentData.gender = gender;
          contentData.status = 'ready';

          logger.info('Podcast audio generated', { userId, noteId, gender });
        } catch (audioError) {
          logger.error('Failed to generate podcast audio', {
            error: audioError.message,
            userId,
            noteId
          });
          contentData.status = 'failed';
          contentData.audio_generation_failed = true;
          contentData.error = `Audio generation failed: ${audioError.message}`;
        }
      } else {
        // No audio generation requested - mark as ready with script only
        contentData.status = 'ready';
      }

      // UPDATE the placeholder record instead of creating new
      const { error: updateError } = await supabaseAdmin
        .from('ai_content')
        .update({ content: contentData })
        .eq('id', placeholderId);

      if (updateError) {
        logger.error('Failed to update podcast placeholder', { error: updateError.message, placeholderId });
        throw updateError;
      }

      // Log usage
      await this.logUsage(userId, 'podcast', completion.usage, completion.model);

      logger.info('Podcast generation completed (placeholder updated)', {
        userId,
        noteId,
        placeholderId,
        duration,
        style,
        hasAudio: !!contentData.audio_url
      });

      return {
        id: placeholderId,
        script,
        audio_url: contentData.audio_url,
        duration,
        style,
        note_id: noteId
      };

    } catch (error) {
      logger.error('Error generating podcast with placeholder', {
        error: error.message,
        userId,
        noteId,
        placeholderId
      });
      // Preserve specific error messages (e.g., content too short) instead of generic fallback
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError('Failed to generate podcast', 500);
    }
  }

  /**
   * Generate infographic image using DALL-E 3
   * Creates a visually rich infographic summarizing key concepts
   */
  async generateInfographic(userId, noteId, options = {}) {
    const { style = 'modern', language, language_source: languageSource, ui_locale: uiLocale } = options;

    try {
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      // Step 1: Extract key information for the infographic using GPT
      const extractionPrompt = `Analyze the following content and extract the most important information for creating a visual infographic.

Return a JSON object with:
{
  "title": "A compelling, concise title (max 8 words)",
  "subtitle": "A brief subtitle or tagline (max 12 words)",
  "key_stats": [{"value": "number or short text", "label": "description"}], // 2-4 important statistics or facts
  "main_sections": [{"title": "section title", "points": ["point 1", "point 2"]}], // 2-3 main topic sections with 2-3 bullet points each
  "key_takeaway": "The single most important conclusion or insight (1 sentence)"
}

Content to analyze:
${truncateContent(note.content, 8000)}`;

      const extractionCompletion = await anthropic.messages.create({
        model: MODELS.GPT4_MINI,
        system: `You are an expert at distilling complex information into clear, visual-friendly summaries for infographics. Extract only the most impactful information. Always respond with valid JSON only. Do not include any text outside the JSON object.${this.outputLanguage(note, language, languageSource, uiLocale).instruction}`,
        messages: [
          {
            role: 'user',
            content: extractionPrompt
          }
        ],
        temperature: 0.7,
        max_tokens: 1000
      });

      let extractedData;
      try {
        extractedData = JSON.parse(extractionCompletion.content[0].text);
      } catch {
        throw new AppError('Failed to extract infographic data', 500);
      }

      // Log extraction usage
      await this.logUsage(userId, 'infographic_extraction', extractionCompletion.usage, extractionCompletion.model);

      // Step 2: Fire async SVG infographic generation via direct SDK call.
      // Replaces Hetzner CLI worker round-trip — eliminates the OAuth-token
      // sync chain across servers.
      logger.info('Triggering infographic generation via SDK', { userId, noteId, style });

      // Save a placeholder AI content so the client can poll
      const aiContent = await this.saveAIContent(noteId, 'infographic', {
        image_url: null,
        extracted_data: extractedData,
        style,
        model: 'claude-svg',
        status: 'generating'
      });

      // Fire-and-forget direct generation
      this._generateInfographicDirect({
        noteId, userId, style, extractedData,
        title: extractedData.title || note.title,
        content: truncateContent(note.content, 15000),
        aiContentId: aiContent.id
      }).catch(err => {
        logger.error('Infographic generation failed', { error: err.message, noteId });
      });

      logger.info('Infographic generation triggered', {
        userId,
        noteId,
        style,
        contentId: aiContent.id
      });

      return {
        id: aiContent.id,
        image_url: null,
        extracted_data: extractedData,
        style,
        note_id: noteId,
        status: 'generating'
      };

    } catch (error) {
      logger.error('Error generating infographic', {
        error: error.message,
        stack: error.stack,
        userId,
        noteId,
        errorCode: error.code,
        errorType: error.constructor.name
      });
      if (error instanceof AppError) throw error;

      // Provide more specific error messages
      if (error.code === 'content_policy_violation') {
        throw new AppError('Content not suitable for image generation', 400);
      }
      if (error.code === 'rate_limit_exceeded') {
        throw new AppError('Too many requests. Please try again later.', 429);
      }
      if (error.message?.includes('billing') || error.message?.includes('quota')) {
        throw new AppError('Image generation service temporarily unavailable', 503);
      }

      throw new AppError(`Failed to generate infographic: ${error.message}`, 500);
    }
  }

  // Direct SDK infographic generation. Builds the SVG prompt in-process,
  // calls Anthropic, uploads SVG to Supabase storage, then patches the
  // ai_content row with the public URL. Replaces the Hetzner CLI worker
  // round-trip that depended on a fragile OAuth-token sync chain.
  async _generateInfographicDirect({ noteId, userId, style, extractedData, title, content, aiContentId }) {
    const styleDescs = {
      modern: 'clean modern design with gradient backgrounds, rounded shapes, dark theme (#0a0a0b background, #9333ea accent purple, white text)',
      colorful: 'vibrant colorful design with bold gradients, playful icons, dark background (#0a0a0b)',
      minimal: 'minimalist design with plenty of space, subtle colors on dark background (#0a0a0b)',
      professional: 'professional corporate style with structured layout, muted colors on dark background (#0a0a0b)'
    };

    const prompt = `You are an expert infographic designer. Create a COMPLETE, self-contained SVG infographic from the following content.

## CONTENT
Title: ${title || 'Infographic'}
${(content || '').substring(0, 15000)}

## REQUIREMENTS
1. Output ONLY a valid SVG element (no markdown, no explanation, just the raw SVG)
2. Style: ${styleDescs[style] || styleDescs.modern}
3. SVG dimensions: width="1024" height="1792" (portrait)
4. Include:
   - A compelling title at the top
   - 2-4 key statistics/facts as large highlighted numbers
   - 2-3 main sections with icons and bullet points
   - Visual elements: icons (use simple SVG shapes), dividers, backgrounds
   - A key takeaway at the bottom
   - "Created with Scribe AI" footer
5. Use embedded fonts (system-ui, sans-serif)
6. Make text readable (min 20px for body, 40px+ for headers)
7. Use colors: primary #9333ea (purple), accent #a855f7 (light purple), background #0a0a0b, cards #111111, text #ffffff, muted #888888

RESPOND WITH ONLY THE SVG. NO OTHER TEXT.`;

    const axios = require('axios');
    const resp = await axios.post('https://api.anthropic.com/v1/messages', {
      model: 'claude-sonnet-4-6',
      max_tokens: 16000,
      messages: [{ role: 'user', content: prompt }]
    }, {
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      timeout: 300000
    });

    llmUsage.record({ model: 'claude-sonnet-4-6', usage: resp.data?.usage, feature: 'infographic' });
    let svg = (resp.data?.content?.[0]?.text || '').trim()
      .replace(/^```(?:svg|xml)?\s*\n?/i, '')
      .replace(/\n?```\s*$/i, '')
      .trim();
    if (!svg.includes('<svg')) throw new Error('Model did not return valid SVG');

    const { supabaseAdmin } = require('../config/supabase');
    const fileName = `infographics/${userId}/${noteId}/${Date.now()}.svg`;
    const { error: uploadError } = await supabaseAdmin
      .storage
      .from('notetaker-files')
      .upload(fileName, Buffer.from(svg, 'utf-8'), {
        contentType: 'image/svg+xml',
        upsert: true
      });
    if (uploadError) throw new Error(`SVG upload failed: ${uploadError.message}`);

    // Patch the placeholder ai_content row in-place
    await supabaseAdmin
      .from('ai_content')
      .update({
        content: {
          image_url: require('./fileLinks').storedLink('notetaker-files', fileName),
          extracted_data: extractedData,
          style,
          model: 'claude-svg'
        }
      })
      .eq('id', aiContentId);

    logger.info('Infographic generated via SDK', { noteId, userId, aiContentId });
  }

  /**
   * Log image generation usage for tracking
   */
  async logImageUsage(userId, actionType, size) {
    try {
      const pricing = PRICING[MODELS.DALLE3]?.perImage || {};
      const cost = pricing[size] || 0.04;

      await supabaseAdmin
        .from('usage_logs')
        .insert({
          user_id: userId,
          action_type: actionType,
          tokens_used: 0, // Images don't use tokens
          cost_usd: cost,
          metadata: {
            model: MODELS.DALLE3,
            size,
            type: 'image_generation'
          }
        });
    } catch (error) {
      logger.warn('Failed to log image usage', { error: error.message });
    }
  }

  /**
   * Get the most recent podcast for a note
   */
  async getLatestPodcastForNote(userId, noteId) {
    try {
      // Verify note belongs to user
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        return null;
      }

      const { data, error } = await supabaseAdmin
        .from('ai_content')
        .select('*')
        .eq('note_id', noteId)
        .eq('content_type', 'podcast')
        .order('created_at', { ascending: false })
        .limit(1)
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          // No rows returned
          logger.info('No podcast found for note', { noteId });
          return null;
        }
        throw error;
      }

      // Log what we're returning for debugging
      logger.info('getLatestPodcastForNote returning', {
        noteId,
        podcastId: data?.id,
        hasAudioUrl: !!data?.content?.audio_url,
        status: data?.content?.status,
        createdAt: data?.created_at
      });

      return data;
    } catch (error) {
      logger.error('Error fetching latest podcast', { error: error.message, userId, noteId });
      return null;
    }
  }

  /**
   * Get all AI-generated content for a note
   */
  async getAIContentForNote(userId, noteId) {
    try {
      // Verify note belongs to user
      const note = await noteService.getNoteById(userId, noteId);
      if (!note) {
        throw new AppError('Note not found', 404);
      }

      const { data, error } = await supabaseAdmin
        .from('ai_content')
        .select('*')
        .eq('note_id', noteId)
        .order('created_at', { ascending: false });

      if (error) throw error;

      // Log the order of content for debugging
      if (data && data.length > 0) {
        logger.info('AI content order debug', {
          noteId,
          itemCount: data.length,
          items: data.map(item => ({
            type: item.content_type,
            created_at: item.created_at,
            id: item.id
          }))
        });
      }

      // Transform ai_content to ensure proper structure for Android/iOS clients
      const transformedData = (data || []).map(item => {
        const content = item.content || {};

        // For quiz content, ensure questions are properly wrapped
        if (item.content_type === 'quiz' && content.questions) {
          if (Array.isArray(content.questions)) {
            content.questions = { quiz_questions: content.questions };
          }
        }

        // Add note_id and id to content for consistency
        content.note_id = content.note_id || item.note_id;
        content.id = content.id || item.id;

        return {
          ...item,
          content
        };
      });

      return transformedData;
    } catch (error) {
      logger.error('Error fetching AI content', { error: error.message, userId, noteId });
      throw new AppError('Failed to fetch AI content', 500);
    }
  }

  /**
   * Delete AI-generated content
   */
  async deleteAIContent(userId, contentId) {
    try {
      // Verify content belongs to user's note
      const { data: content } = await supabaseAdmin
        .from('ai_content')
        .select('note_id')
        .eq('id', contentId)
        .single();

      if (!content) return false;

      const note = await noteService.getNoteById(userId, content.note_id);
      if (!note) return false;

      const { error } = await supabaseAdmin
        .from('ai_content')
        .delete()
        .eq('id', contentId);

      if (error) throw error;

      logger.info('AI content deleted', { userId, contentId });
      return true;
    } catch (error) {
      logger.error('Error deleting AI content', { error: error.message, userId, contentId });
      throw new AppError('Failed to delete AI content', 500);
    }
  }

  /**
   * Save AI-generated content to database
   */
  async saveAIContent(noteId, contentType, content) {
    const { data, error } = await supabaseAdmin
      .from('ai_content')
      .upsert({
        note_id: noteId,
        content_type: contentType,
        content
      }, { onConflict: 'note_id,content_type' })
      .select()
      .single();

    if (error) throw error;

    return data;
  }

  /**
   * Log API usage for tracking
   */
  async logUsage(userId, actionType, usage, answeredBy) {
    try {
      // Support both OpenAI (prompt_tokens/completion_tokens) and Anthropic (input_tokens/output_tokens) formats
      const tokens = (u) => ({
        input: (u && (u.input_tokens || u.prompt_tokens)) || 0,
        output: (u && (u.output_tokens || u.completion_tokens)) || 0
      });
      const { input: inputTokens, output: outputTokens } = tokens(usage);
      const tokensUsed = inputTokens + outputTokens;

      // Price each call by the model that answered it (`answeredBy`: the completion's model, or the list of calls from
      // requestStructured). Some features run on Claude Haiku 5.5 and fall back to the default model (utils/cheapModel.js),
      // so the model is read from the response, never assumed. No model given: the default model, as before.
      const calls = Array.isArray(answeredBy) && answeredBy.length ? answeredBy : [{ model: answeredBy, usage }];
      const models = [];
      let cost = 0;
      for (const call of calls) {
        const callModel = usageModel(call.model);
        if (!models.includes(callModel)) models.push(callModel);
        const pricing = PRICING[callModel] || { input: 0, output: 0 };
        const t = tokens(call.usage);
        cost += t.input * pricing.input / 1000 + t.output * pricing.output / 1000;
      }
      const model = models[models.length - 1];

      await supabaseAdmin
        .from('usage_logs')
        .insert({
          user_id: userId,
          action_type: actionType,
          tokens_used: tokensUsed,
          cost_usd: cost,
          metadata: {
            model,
            ...(models.length > 1 && { models }),
            input_tokens: inputTokens,
            output_tokens: outputTokens
          }
        });
    } catch (error) {
      logger.warn('Failed to log usage', { error: error.message });
    }
  }
}

module.exports = labelMethods(new AIService(), {
  chatWithNote: 'chat', generateChatSuggestions: 'chat_suggestions', generateSummary: 'summary', generateQuiz: 'quiz',
  generateFlashcards: 'flashcards', generateMindMap: 'mindmap', generateDiagram: 'diagram', generatePodcast: 'podcast',
  generatePodcastScriptOnly: 'podcast', generatePodcastWithPlaceholder: 'podcast', generateInfographic: 'infographic', _generateInfographicDirect: 'infographic',
}, (feature, fn) => llmUsage.withFeature(feature, fn));