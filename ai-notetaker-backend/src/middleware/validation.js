const Joi = require('joi');
const { logger } = require('../utils/logger');

/** Supported languages for AI-generated content (matches the iOS, Android and web client lists). */
const { SUPPORTED_LANGUAGES } = require('../utils/languages');

/**
 * Validation schemas for different endpoints
 */
const schemas = {
  createNote: Joi.object({
    id: Joi.string().uuid().optional(),
    title: Joi.string().min(1).max(500).required(),
    content: Joi.string().min(1).required(),
    source_type: Joi.string().valid('recording', 'pdf', 'video', 'slideshow', 'manual', 'scan', 'meeting', 'docx', 'txt', 'document', 'text', 'tutorial'),
    source_url: Joi.string().uri().allow('', null),
    metadata: Joi.object().default({})
  }),

  updateNote: Joi.object({
    title: Joi.string().min(1).max(500),
    content: Joi.string().min(1),
    metadata: Joi.object()
  }).min(1),

  generateAIContent: Joi.object({
    note_id: Joi.string().uuid().required(),
    // content_type is optional because specific endpoints like /flashcards, /quiz, etc.
    // already know the type from the URL. Only required for generic /generate endpoint.
    content_type: Joi.string().valid('summary', 'quiz', 'flashcards', 'podcast', 'diagram', 'mindmap', 'infographic'),
    options: Joi.object({
      length: Joi.string().valid('short', 'medium', 'long'),
      difficulty: Joi.string().valid('easy', 'medium', 'hard'),
      num_questions: Joi.number().min(1).max(50),
      num_cards: Joi.number().min(1).max(100),
      count: Joi.number().min(1).max(100), // Alias for num_cards (iOS uses this)
      style: Joi.string(), // Allow any style - different content types have different valid styles
      // No default: an absent language means "follow the source" (utils/outputLanguage.js). 'auto' says it explicitly.
      language: Joi.string().valid(...SUPPORTED_LANGUAGES, 'auto', 'english_explicit'),
      language_source: Joi.string().valid('user', 'default'),
      generate_audio: Joi.boolean(),
      duration: Joi.string().valid('short', 'medium', 'long'),
      voice: Joi.string(),
      instructions: Joi.string().max(500),
      includeExploration: Joi.boolean() // Mind map option
    }).default({})
  }),

  processVideoUrl: Joi.object({
    url: Joi.string().uri().required(),
    title: Joi.string().min(1).max(500).optional()
  }),

  transcribeAudio: Joi.object({
    recording_id: Joi.string().uuid().required()
  }),

  chatWithNote: Joi.object({
    note_id: Joi.string().uuid().required(),
    // 4000, not 1000: the Android app has no input limit, and a pasted passage was refused with a bare 400 (2026-12-19, 3 in a row).
    question: Joi.string().trim().min(1).max(4000).required(),
    language: Joi.string().valid(...SUPPORTED_LANGUAGES, 'auto', 'english_explicit'),
    language_source: Joi.string().valid('user', 'default'),
    conversation_history: Joi.array().items(
      Joi.object({
        text: Joi.string().allow('').required(), // an empty bubble in the app's history is dropped, not a reason to refuse the question
        isUser: Joi.boolean().required()
      })
    ).optional()
  })
};

/**
 * Middleware factory for validating request body
 */
const validate = (schemaName) => {
  return (req, res, next) => {
    const schema = schemas[schemaName];
    
    if (!schema) {
      return res.status(500).json({
        success: false,
        error: 'Validation schema not found'
      });
    }

    const { error, value } = schema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true
    });

    if (error) {
      const errorMessage = error.details.map(detail => detail.message).join(', ');
      // Which rule refused it (field names and limits only, never the values), so a client 400 can be traced from the logs.
      logger.warn('Validation refused a request', { schema: schemaName, path: req.originalUrl, rules: error.details.map((d) => `${d.path.join('.')}:${d.type}`).join(',') });
      return res.status(400).json({
        success: false,
        error: 'Validation error',
        details: errorMessage
      });
    }

    req.validatedBody = value;
    next();
  };
};

module.exports = { validate, schemas };
