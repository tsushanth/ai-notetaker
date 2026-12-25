const { logger } = require('../utils/logger');
const { AppError } = require('../middleware/errorHandler');
const { TranscriptError } = require('../utils/transcriptError');
const { createSupadataClient } = require('./supadataClient');
const { createTranscriptGeneration } = require('./transcriptGeneration');
const { reportCreditRefusal } = require('./transcriptCreditWatch');
const noteService = require('./noteService');
const { detectLanguage, decodeEntities, normalizeHint } = require('../utils/languageDetect');

// Released Android apps stop waiting after 60 seconds, so an answer goes out before that.
const RESPONSE_BUDGET_MS = 50_000;
// A second captions request is made only with at least this much of the budget left.
const MIN_RETRY_LEFT_MS = 15_000;

/** A vendor failure that may well not happen again a moment later. Used-up credits and refusals (4xx) are not. */
function isTransientVendorError(error) {
  if (!error || error.creditsUsedUp) return false;
  if (['timeout', 'network', 'bad-response', 'internal-error'].includes(error.code)) return true;
  if (error.code === 'limit-exceeded') return true; // without creditsUsedUp: the per-second rate limit
  return Number(error.status) >= 500;
}

/**
 * YouTube Transcript Service
 *
 * 1. Existing captions from Supadata (mode=native, 1 credit).
 * 2. No captions: Supadata writes the transcript (services/transcriptGeneration.js: limits, cost ledger, kill switch).
 */
class YouTubeTranscriptService {
  constructor({ supadata, generation } = {}) {
    this.supadata = supadata || null;
    this.generation = generation || null;
  }

  client() { return (this.supadata ||= createSupadataClient()); }

  generator() { return (this.generation ||= createTranscriptGeneration({ supadata: this.client() })); }

  /** A transcript for this link is already being written for this user: asking again costs nothing. */
  isGenerating(userId, videoUrl) {
    const videoId = typeof videoUrl === 'string' ? this.extractYouTubeId(videoUrl) : null;
    return !!videoId && !!this.generation?.isRunning(userId, videoId.slice(0, 11));
  }

  /** The running transcript job for this user and link on this machine (settles when it ends), or null. */
  generationJob(userId, videoUrl) {
    const videoId = typeof videoUrl === 'string' ? this.extractYouTubeId(videoUrl) : null;
    return (videoId && this.generation?.job(userId, videoId.slice(0, 11))) || null;
  }

  /**
   * Process YouTube video URL and create a note
   */
  async processVideoUrl(userId, videoUrl, title, { budgetMs = RESPONSE_BUDGET_MS } = {}) {
    const began = Date.now();
    try {
      // Validate URL
      if (!this.isValidVideoUrl(videoUrl)) {
        throw new AppError('Invalid YouTube URL', 400);
      }

      // Extract video ID (11 characters; anything after that is share-text debris)
      const videoId = /^[A-Za-z0-9_-]{11}/.exec(this.extractYouTubeId(videoUrl) || '')?.[0];
      if (!videoId) {
        throw new AppError('Could not extract video ID from URL', 400);
      }

      logger.info('Processing YouTube video', { userId, videoId });

      // The video's own title is the best cheap clue to the language it is spoken in (see getCaptions). One lookup, kept for the note.
      let infoLookup;
      const getInfo = () => (infoLookup ||= this.getVideoInfo(videoId));
      const save = async (rawContent, source, vendorLang, extra = {}) => {
        const videoInfo = await getInfo();
        // Caption files carry HTML entities (&amp;#39;); the note should read as text.
        const content = decodeEntities(rawContent);
        return noteService.createNote(userId, {
          title: title || videoInfo.title || `YouTube Video ${videoId}`,
          content,
          source_type: 'video',
          source_url: videoUrl,
          metadata: {
            video_id: videoId,
            channel: videoInfo.author_name,
            thumbnail: videoInfo.thumbnail_url,
            transcript_source: source,
            // The language the text really is in (detected), else the vendor's label, never 'auto'/'none' when there is text to read.
            transcript_language: this.languageOf(content, vendorLang),
            ...extra,
            segment_count: 1
          }
        });
      };
      const answer = (note, transcriptSource) => {
        const text = String(note.content ?? '');
        logger.info('YouTube video processed successfully', { userId, noteId: note.id, videoId, transcriptSource, characters: text.length });
        return { note, stats: { segments: 1, characters: text.length, words: text.split(/\s+/).filter(Boolean).length, transcriptSource } };
      };
      const waitForGeneration = async () => {
        const job = this.generator().start({ userId, videoId, saveNote: (content, lang) => save(content, 'supadata_generated', lang) });
        let timer;
        const pending = new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, began + budgetMs - Date.now())); });
        const done = await Promise.race([job, pending]).finally(() => clearTimeout(timer));
        if (!done) throw new TranscriptError('TRANSCRIPT_PENDING');
        return answer(done.note, 'supadata_generated');
      };

      if (this.isGenerating(userId, videoUrl)) return await waitForGeneration();

      // Asked again after "still writing": hand back that note. The vendor serves a transcript it has generated as if it
      // were captions, so going on would make a second copy.
      const saved = await this.generator().savedNote(userId, videoId);
      // `reused` is not enumerable: it is for the route (no new allowance slot for a note that already exists), not for the response.
      if (saved) return Object.defineProperty(answer(saved, 'supadata_generated'), 'reused', { value: true });

      const native = await this.getCaptions(videoId, Math.max(1000, began + budgetMs - Date.now()), { title: (await getInfo()).title });
      if (!native) {
        logger.info('YouTube video has no captions', { userId, videoId });
        return await waitForGeneration();
      }
      return answer(await save(native.content, 'supadata_native', native.lang, native.mismatch ? { caption_language_mismatch: native.mismatch } : {}), 'supadata_native');

    } catch (error) {
      logger.error('Error processing YouTube video', {
        error: error.message,
        code: error.publicCode,
        stack: error.stack,
        userId,
        videoUrl
      });

      if (error instanceof AppError) {
        throw error;
      }

      throw new AppError('Failed to process YouTube video', 500);
    }
  }

  /** ISO code of the text's language, else the vendor's label when it is a real code, else 'auto'. */
  languageOf(text, vendorLang) {
    const found = detectLanguage(text, { hint: vendorLang });
    return found.code || normalizeHint(vendorLang) || 'auto';
  }

  /**
   * The video's own captions: { content, lang, mismatch? }, or null when it has none.
   *
   * With no language asked for, the vendor picks a track itself, and for a video with several tracks it hands back an English one
   * (labelled "none") even when the video is spoken in Polish. So: if the text that came back is English while the video's title is
   * clearly in another language, ask once more for the track in the title's language. If that track does not exist the English text is
   * kept (a note beats no note) and `mismatch` carries the language that was wanted. Never changes a track that already matches.
   */
  async getCaptions(videoId, pollTimeoutMs = RESPONSE_BUDGET_MS, { title } = {}) {
    const began = Date.now();
    const ask = async (lang) => {
      try {
        return await this.client().transcript(videoId, 'native', lang ? { lang } : undefined);
      } catch (error) {
        // One more try for a vendor hiccup (timeout, dropped connection, its own server error, a short rate limit) while there is
        // time left: three people got "could not fetch the transcript just now" on 17-19 Dec for videos that have captions.
        const left = pollTimeoutMs - (Date.now() - began);
        if (!isTransientVendorError(error) || left < MIN_RETRY_LEFT_MS) throw error;
        logger.warn('Supadata captions request failed, trying once more', { videoId, code: error.code, status: error.status });
        await new Promise((r) => setTimeout(r, this.retryDelayMs ?? 1500));
        return this.client().transcript(videoId, 'native', lang ? { lang } : undefined);
      }
    };
    const fetchTrack = async (lang) => {
      let result = await ask(lang);
      // Long videos are answered with a job to poll.
      if (result.jobId) result = await this.client().pollJob(result.jobId, { intervalMs: 2000, timeoutMs: Math.max(1000, pollTimeoutMs - (Date.now() - began)) });
      return result.content && result.content.trim() ? result : null;
    };
    try {
      const first = await fetchTrack();
      if (!first) return null;
      const spoken = this.spokenLanguageFromTitle(title);
      const heard = detectLanguage(first.content, { hint: first.lang });
      if (!spoken || spoken === 'en' || heard.code !== 'en') return first;

      logger.info('YouTube captions are English but the title is not: asking for the title language', { videoId, spoken, vendorLang: first.lang, availableLangs: first.availableLangs });
      let second = null;
      try { second = await fetchTrack(spoken); } catch (error) {
        void reportCreditRefusal(error, 'captions', this.client());
        logger.warn('Caption track in the video language could not be fetched, keeping the first', { videoId, spoken, code: error.code });
      }
      const got = second && detectLanguage(second.content, { hint: second.lang });
      if (got && got.code === spoken) return second;
      return { ...first, mismatch: spoken };
    } catch (error) {
      if (error.code === 'transcript-unavailable') return null;
      void reportCreditRefusal(error, 'captions', this.client());
      logger.error('Supadata captions request failed', { videoId, code: error.code, error: error.message });
      if (['not-found', 'forbidden'].includes(error.code)) throw new TranscriptError('VIDEO_UNAVAILABLE');
      if (error.code === 'invalid-request') throw new TranscriptError('NO_TRANSCRIPT');
      // The vendor's code goes to the failure report (never to the app), so the next "could not fetch" says why.
      throw Object.assign(new TranscriptError('TRANSCRIPT_SERVICE_ERROR'), { vendorCode: String(error.code || 'unknown') });
    }
  }

  /** ISO code of the language the title is written in, or null when the title is too short or unclear to tell. */
  spokenLanguageFromTitle(title) {
    const found = detectLanguage(title);
    return found.code && found.confidence >= 0.7 && found.letters >= 12 ? found.code : null;
  }

  /**
   * Get video info using YouTube oEmbed API
   */
  async getVideoInfo(videoId) {
    try {
      const url = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });

      if (!response.ok) {
        throw new Error('Failed to fetch video info');
      }

      const data = await response.json();
      return data;
    } catch (error) {
      logger.warn('Failed to fetch video info, using defaults', {
        videoId,
        error: error.message
      });

      // Return defaults if oEmbed fails
      return {
        title: `YouTube Video ${videoId}`,
        author_name: 'Unknown',
        thumbnail_url: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`
      };
    }
  }

  /**
   * Extract video ID from YouTube URL
   */
  extractYouTubeId(url) {
    // A watch link may carry other parameters before v= (watch?app=desktop&v=...); live streams use /live/.
    const patterns = [
      /(?:youtube\.com\/watch\/?\?(?:[^#\n]*?&)?v=|youtu\.be\/)([^&\n?#/]+)/i,
      /youtube\.com\/(?:embed|v|shorts|live)\/([^&\n?#/]+)/i
    ];

    for (const pattern of patterns) {
      const match = url.match(pattern);
      if (match) return match[1];
    }

    return null;
  }

  /**
   * Validate YouTube URL
   */
  isValidVideoUrl(url) {
    try {
      const urlObj = new URL(url);
      const validDomains = [
        'youtube.com',
        'youtu.be',
        'www.youtube.com',
        'm.youtube.com'
      ];

      return validDomains.some(domain => urlObj.hostname.includes(domain));
    } catch {
      return false;
    }
  }
}

module.exports = new YouTubeTranscriptService();
module.exports.YouTubeTranscriptService = YouTubeTranscriptService;
