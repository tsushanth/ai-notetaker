const Anthropic = require('@anthropic-ai/sdk');

if (!process.env.ANTHROPIC_API_KEY) {
  throw new Error('Missing Anthropic API key');
}

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

// Record the outcome of every call (success rate, latency, errors) for the admin page's LLM health. Never stores content.
try {
  const { supabaseAdmin } = require('./supabase');
  require('../services/llmMonitor').attach(anthropic, { supabaseAdmin, log: (m) => console.warn(`[llm-monitor] ${m}`) });
} catch (e) {
  console.warn(`[llm-monitor] not attached: ${e.message}`);
}

// Fleet-wide spend accounting: tokens and dollars per feature, reported to the central Worker (see utils/llmUsage.js).
const { createLlmUsage } = require('../utils/llmUsage');
// Every finished call (SDK client and the direct HTTP callers that report through llmUsage.record) also goes to our own spend ledger
// (services/costGuard.js), which the daily breaker can read. Off when LLM_LEDGER_MODE=off.
const llmUsage = createLlmUsage({ app: 'scribeai', log: (m) => console.warn(`[llm-usage] ${m}`), onRecord: (r) => require('../services/costGuard').recordSpend(r) });
llmUsage.instrument(anthropic);

// Model configurations
const MODELS = {
  CLAUDE_SONNET: 'claude-sonnet-4-6',
  CLAUDE_HAIKU: 'claude-haiku-4-5-20251001',
  // Legacy aliases for backwards compatibility in usage logs
  GPT4: 'claude-sonnet-4-6',
  GPT4_MINI: 'claude-sonnet-4-6',
  GPT35: 'claude-haiku-4-5-20251001',
  WHISPER: 'whisper-1',
  DALLE3: 'dall-e-3',
};

// Pricing per 1K tokens (Anthropic pricing)
const PRICING = {
  'claude-sonnet-4-6': { input: 0.003, output: 0.015 },
  'claude-haiku-4-5-20251001': { input: 0.001, output: 0.005 },
  'claude-sonnet-5-5': { input: 0.002, output: 0.01 }, // parts of long notes (utils/cheapModel.js)
  'claude-haiku-5-5': { input: 0.0001, output: 0.0005 }, // prompts up to 100k tokens; used by the features in utils/cheapModel.js
  'whisper-1': { perMinute: 0.006 },
  'dall-e-3': { perImage: { '1024x1024': 0.04, '1024x1792': 0.08, '1792x1024': 0.08 } },
};

module.exports = {
  anthropic,
  llmUsage,
  MODELS,
  PRICING,
};
