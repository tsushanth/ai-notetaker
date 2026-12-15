// API client for communicating with the backend
// Hardcoded for reliability in production builds
import { getSignupSource, clearOutreachTouch } from './outreachUtm.ts';

const API_BASE_URL = 'https://ai-notetaker-backend.fly.dev';

/** An error from the backend, carrying the HTTP status and the machine-readable code when there is one. */
export class ApiError extends Error {
  status: number;
  code?: string;
  /** The backend's `details` object, when it sent one (for example { upgradeRequired, feature, limit, retryAfterSeconds }). */
  details?: Record<string, unknown>;
  constructor(message: string, status: number, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const DEFAULT_LIMIT_MESSAGE = "You have reached today's free limit, try again later";

/**
 * Message to show for a failed call. The backend answers HTTP 429 when a daily limit is hit: the server text is shown as is.
 * Whether that 429 is also an upgrade moment (the free daily allowance) is decided by upgradeOffer() in lib/upgrade.ts.
 */
export function limitAwareMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return err.message.trim() || DEFAULT_LIMIT_MESSAGE;
    return err.message || fallback;
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

/** The backend validates `url` as a full URI; people paste "youtube.com/watch?v=..." without the scheme. */
export function normalizeVideoUrl(input: string): string {
  const url = input.trim();
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  token?: string;
  headers?: Record<string, string>;
}

async function apiRequest<T>(endpoint: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, token, headers = {} } = options;

  // Multipart uploads must not carry a JSON Content-Type: the browser sets it, with the boundary.
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const requestHeaders: Record<string, string> = {
    ...(isForm ? {} : { 'Content-Type': 'application/json' }),
    ...headers,
  };

  if (token) {
    requestHeaders['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    method,
    headers: requestHeaders,
    body: body ? (isForm ? (body as FormData) : JSON.stringify(body)) : undefined,
  });

  if (!response.ok) {
    // An expired or invalid session is handled by the fetch watcher (it sends the user to login); don't show the raw token error.
    if (response.status === 401 && token) throw new ApiError('Your session expired. Please sign in again.', 401);
    const errorData = await response.json().catch(() => ({ message: 'Request failed' }));
    // Backend returns errors as { success: false, error: "message" } or { message: "message" }
    const errorMessage = errorData.error || errorData.message || `API Error: ${response.status}`;
    const details = errorData.details && typeof errorData.details === 'object' && !Array.isArray(errorData.details) ? errorData.details : undefined;
    throw new ApiError(errorMessage, response.status, typeof errorData.code === 'string' ? errorData.code : undefined, details);
  }

  return response.json();
}

// Auth API
export const authApi = {
  loginWithGoogle: async (idToken: string) => {
    const signup_source = getSignupSource();
    const result = await apiRequest<{ token: string; user: unknown }>('/api/auth/google', {
      method: 'POST',
      body: signup_source ? { idToken, signup_source } : { idToken },
    });
    clearOutreachTouch(); // the first touch now lives on the account
    return result;
  },

  loginWithApple: async (idToken: string) => {
    return apiRequest<{ token: string; user: unknown }>('/api/auth/apple', {
      method: 'POST',
      body: { idToken },
    });
  },

  requestPasswordReset: async (email: string) => {
    return apiRequest<{ success: boolean }>('/api/auth/password/reset', {
      method: 'POST',
      body: { email },
    });
  },

  updatePassword: async (accessToken: string, password: string) => {
    return apiRequest<{ success: boolean }>('/api/auth/password/update', {
      method: 'POST',
      body: { access_token: accessToken, password },
    });
  },

  loginWithEmail: async (email: string, password: string) => {
    return apiRequest<{ token: string; user: unknown }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
  },

  register: async (email: string, password: string, name?: string) => {
    const signup_source = getSignupSource();
    const result = await apiRequest<{ token: string; user: unknown }>('/api/auth/register', {
      method: 'POST',
      body: signup_source ? { email, password, name, signup_source } : { email, password, name },
    });
    clearOutreachTouch(); // the first touch now lives on the account
    return result;
  },

  getProfile: async (token: string) => {
    return apiRequest<{ user: unknown }>('/api/auth/profile', { token });
  },
};

// Notes API
export const notesApi = {
  getAll: async (token: string) => {
    const response = await apiRequest<{ success: boolean; data: unknown[]; pagination?: unknown }>('/api/notes', { token });
    // Map backend response format to expected format
    return { notes: response.data || [] };
  },

  getById: async (token: string, noteId: string) => {
    const response = await apiRequest<{ success: boolean; data: unknown }>(`/api/notes/${noteId}`, { token });
    return { note: response.data };
  },

  create: async (token: string, data: { title: string; content: string; sourceType?: string }) => {
    // The backend reads snake_case `source_type` and answers { success, data: note }.
    const response = await apiRequest<{ success: boolean; data: { id: string } }>('/api/notes', {
      method: 'POST',
      token,
      body: { title: data.title, content: data.content, ...(data.sourceType ? { source_type: data.sourceType } : {}) },
    });
    return { note: response.data };
  },

  update: async (token: string, noteId: string, data: Partial<{ title: string; content: string }>) => {
    return apiRequest<{ note: unknown }>(`/api/notes/${noteId}`, {
      method: 'PUT',
      token,
      body: data,
    });
  },

  delete: async (token: string, noteId: string) => {
    return apiRequest<{ success: boolean }>(`/api/notes/${noteId}`, {
      method: 'DELETE',
      token,
    });
  },

  // Ingestion endpoints. These are the routes the Android app uses (the web used to call paths under
  // /api/notes that the backend never had; test/apiContract.test.ts now guards every path in this file).

  /**
   * Voice recording: POST /api/recordings/upload (multipart `audio`), then POST /api/recordings/transcribe
   * { recording_id }, which creates the note. Transcription is slow, so callers get a stage callback.
   * The transcribe step is where the free daily limit (HTTP 429) can be hit.
   */
  uploadAudio: async (
    token: string,
    audio: Blob,
    opts: { title?: string; filename?: string; onStage?: (stage: 'uploading' | 'transcribing') => void } = {}
  ): Promise<{ noteId: string }> => {
    opts.onStage?.('uploading');
    const form = new FormData();
    form.append('audio', audio, opts.filename || `recording-${Date.now()}.webm`);
    if (opts.title) form.append('title', opts.title);
    const uploaded = await apiRequest<{ success: boolean; data?: { id?: string } }>('/api/recordings/upload', {
      method: 'POST',
      token,
      body: form,
    });
    const recordingId = uploaded.data?.id;
    if (!recordingId) throw new Error('The upload finished but the server did not return a recording id. Please try again.');

    opts.onStage?.('transcribing');
    const transcribed = await apiRequest<{ success: boolean; data?: { note_id?: string } }>('/api/recordings/transcribe', {
      method: 'POST',
      token,
      body: { recording_id: recordingId },
    });
    const noteId = transcribed.data?.note_id;
    if (!noteId) throw new Error('Transcription finished but no note was created. Please try again.');
    return { noteId };
  },

  /** PDF: POST /api/uploads/pdf (multipart `file`, optional `title`) -> { data: { note } }. */
  uploadPdf: async (token: string, file: File, title?: string): Promise<{ noteId: string }> => {
    const form = new FormData();
    form.append('file', file);
    if (title) form.append('title', title);
    const response = await apiRequest<{ success: boolean; data?: { note?: { id?: string } } }>('/api/uploads/pdf', {
      method: 'POST',
      token,
      body: form,
    });
    const noteId = response.data?.note?.id;
    if (!noteId) throw new Error('The PDF was processed but no note was created. Please try again.');
    return { noteId };
  },

  /** YouTube (or other video URL): POST /api/uploads/video-url { url, title? } -> { data: { note } }. */
  processYoutube: async (token: string, url: string, title?: string): Promise<{ noteId: string }> => {
    const response = await apiRequest<{ success: boolean; data?: { note?: { id?: string } } }>('/api/uploads/video-url', {
      method: 'POST',
      token,
      body: { url: normalizeVideoUrl(url), ...(title ? { title } : {}) },
    });
    const noteId = response.data?.note?.id;
    if (!noteId) throw new Error('The video was processed but no note was created. Please try again.');
    return { noteId };
  },

  // Create a public share link for a note (existing backend endpoint,
  // previously never called by any client)
  createShareLink: async (token: string, noteId: string, options?: { expiresInDays?: number; allowComments?: boolean }) => {
    const response = await apiRequest<{ success: boolean; data: { shareId: string; shareToken: string; shareUrl: string; expiresAt: string | null } }>(
      `/api/notes/${noteId}/share`,
      {
        method: 'POST',
        token,
        body: options || {},
      }
    );
    return response.data;
  },
};

// Account API: data export and account deletion (backend routes/user.js)
export const userApi = {
  /** DELETE /api/user/delete-account. Permanent. The reason (optional) is sent as { reason }; the backend currently ignores it. */
  deleteAccount: async (token: string, reason?: string) => {
    return apiRequest<{ success: boolean; message?: string }>('/api/user/delete-account', {
      method: 'DELETE',
      token,
      body: reason ? { reason } : undefined,
    });
  },

  /** GET /api/user/data-export: profile, notes, recording metadata and AI content as JSON. */
  exportData: async (token: string): Promise<Record<string, unknown>> => {
    const response = await apiRequest<{ success: boolean; data?: Record<string, unknown> }>('/api/user/data-export', { token });
    if (!response.data) throw new Error('The data export came back empty. Please try again.');
    return response.data;
  },
};

// Connected apps. Connecting happens here; the mobile apps then save notes to the connected Google Drive.
export const integrationsApi = {
  /** `available` is absent on an older backend, which counts as "cannot be connected". */
  list: async (token: string) => {
    const response = await apiRequest<{ data?: Array<{ provider: string }>; available?: { google_drive?: boolean } }>('/api/integrations', { token });
    return {
      googleDriveConnected: (response.data || []).some((i) => i.provider === 'google_drive'),
      googleDriveAvailable: response.available?.google_drive === true,
    };
  },

  /** The Google page where the person allows access. Google sends them back to /settings?integration=google_drive&status=... */
  googleDriveAuthUrl: async (token: string) => {
    const response = await apiRequest<{ data: { authUrl: string } }>('/api/integrations/google-drive/auth-url', { token });
    return response.data.authUrl;
  },

  disconnectGoogleDrive: async (token: string) => {
    await apiRequest<{ success: boolean }>('/api/integrations/google_drive', { method: 'DELETE', token });
  },
};

// Server-driven feature flags (public endpoint, no sign-in). The caller parses the answer with parseFeatureFlags (lib/features.ts).
export const featuresApi = {
  get: () => apiRequest<unknown>('/api/config/features'),
};

// Learning API (existing backend endpoints, previously never called by any client)
export const learningApi = {
  startSession: async (token: string, noteId: string) => {
    const response = await apiRequest<{ success: boolean; data: { session: { id: string }; currentLesson: unknown; isGenerating: boolean } }>(
      `/api/learn/${noteId}/start`,
      {
        method: 'POST',
        token,
      }
    );
    return response.data;
  },
};

// AI Content API
export const aiApi = {
  getContent: async (token: string, noteId: string) => {
    // Use direct fetch with cache-busting to prevent stale content after regeneration
    const timestamp = Date.now();
    const random = Math.random().toString(36).substring(7);
    const url = `${API_BASE_URL}/api/ai/note/${noteId}?t=${timestamp}&r=${random}`;

    console.log('[getContent] Fetching AI content from:', url);

    const fetchResponse = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
      },
      cache: 'no-store', // Next.js specific - prevent caching
    });

    console.log('[getContent] HTTP status:', fetchResponse.status);

    if (!fetchResponse.ok) {
      throw new Error(`Failed to fetch AI content: ${fetchResponse.status}`);
    }

    const response = await fetchResponse.json() as { success: boolean; data: unknown[] };

    // Transform array of AI content items into organized object by content_type
    // Backend returns items ordered by created_at DESC (newest first)
    // We only keep the first (newest) item of each type
    const aiContentArray = response.data || [];
    const organized: Record<string, unknown> = {};

    console.log('[getContent] Raw response item count:', aiContentArray.length);

    for (const item of aiContentArray as Array<{ content_type: string; content: unknown; created_at?: string }>) {
      if (item.content_type && item.content) {
        // Only set if not already set (keep the first/newest one)
        if (!organized[item.content_type]) {
          console.log(`[getContent] Setting ${item.content_type} from item created at:`, item.created_at);
          organized[item.content_type] = item.content;
        } else {
          console.log(`[getContent] Skipping older ${item.content_type} created at:`, item.created_at);
        }
      }
    }

    console.log('[getContent] Organized content types:', Object.keys(organized));
    return { content: organized };
  },

  /** POST /api/ai/summary. Free tier with a daily backstop: over the limit the server answers 429 with a plain message. */
  generateSummary: async (token: string, noteId: string, language?: string): Promise<{ summary: string }> => {
    const response = await apiRequest<{ success: boolean; data?: { summary?: string } }>('/api/ai/summary', {
      method: 'POST',
      token,
      body: { note_id: noteId, options: { language } },
    });
    const summary = response.data?.summary?.trim();
    if (!summary) throw new Error('The summary came back empty. Please try again.');
    return { summary };
  },

  generateQuiz: async (token: string, noteId: string, language?: string) => {
    const response = await apiRequest<{ success: boolean; data: unknown }>('/api/ai/quiz', {
      method: 'POST',
      token,
      body: { note_id: noteId, options: { language } },
    });
    return { quiz: response.data };
  },

  generateFlashcards: async (token: string, noteId: string, language?: string) => {
    const response = await apiRequest<{ success: boolean; data: unknown }>('/api/ai/flashcards', {
      method: 'POST',
      token,
      body: { note_id: noteId, options: { language } },
    });
    return { flashcards: response.data };
  },

  generatePodcast: async (token: string, noteId: string, options?: { language?: string; voice?: string }) => {
    const response = await apiRequest<{ success: boolean; data: unknown }>('/api/ai/podcast', {
      method: 'POST',
      token,
      body: { note_id: noteId, options: { language: options?.language, voice: options?.voice || 'nova' } },
    });
    return { podcast: response.data };
  },

  generateInfographic: async (token: string, noteId: string, style?: string) => {
    const response = await apiRequest<{ success: boolean; data: unknown }>('/api/ai/infographic', {
      method: 'POST',
      token,
      body: { note_id: noteId, options: { style: style || 'modern' } },
    });
    return { infographic: response.data };
  },

  chat: async (token: string, noteId: string, message: string, history?: unknown[], language?: string) => {
    const response = await apiRequest<{ success: boolean; data: { answer?: string; response?: string } | string }>('/api/ai/chat', {
      method: 'POST',
      token,
      body: { note_id: noteId, question: message, conversation_history: history, language },
    });
    // Handle various response formats: .answer (backend), .response, or direct string
    const chatResponse = typeof response.data === 'string'
      ? response.data
      : response.data?.answer || response.data?.response || '';
    return { response: chatResponse };
  },

  getSuggestions: async (token: string, noteId: string, language?: string) => {
    const langParam = language ? `?language=${encodeURIComponent(language)}` : '';
    const response = await apiRequest<{
      success: boolean;
      data: { suggestions: string[]; note_id: string }
    }>(`/api/ai/suggestions/${noteId}${langParam}`, { token });
    return response.data?.suggestions || [];
  },
};

// Creators API
export const creatorsApi = {
  register: async (data: {
    email: string;
    name: string;
    username: string;
    socialPlatform?: string;
    socialUrl?: string;
    socialFollowers?: number;
  }) => {
    return apiRequest<{
      success: boolean;
      data: {
        creator: {
          id: string;
          email: string;
          name: string;
          username: string;
          status: string;
        };
        promoCode: string;
      };
      message: string;
    }>('/api/creators/register', {
      method: 'POST',
      body: data,
    });
  },

  login: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: { creator: unknown };
      message: string;
    }>('/api/creators/login', {
      method: 'POST',
      token,
    });
  },

  getProfile: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: unknown;
    }>('/api/creators/profile', { token });
  },

  getDashboard: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        totalEarnings: number;
        pendingEarnings: number;
        thisMonthEarnings: number;
        conversions: number;
        clicks: number;
        conversionRate: number;
        promoCodes: unknown[];
      };
    }>('/api/creators/dashboard', { token });
  },

  getPromoCodes: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: unknown[];
    }>('/api/creators/promo-codes', { token });
  },

  createPromoCode: async (token: string, data: {
    discountType?: string;
    discountValue?: number;
    trialExtensionDays?: number;
    validUntil?: string;
    maxRedemptions?: number;
  }) => {
    return apiRequest<{
      success: boolean;
      data: unknown;
      message: string;
    }>('/api/creators/promo-codes', {
      method: 'POST',
      token,
      body: data,
    });
  },

  getEarnings: async (token: string, limit = 50, offset = 0) => {
    return apiRequest<{
      success: boolean;
      data: unknown[];
      pagination: { total: number; limit: number; offset: number };
    }>(`/api/creators/earnings?limit=${limit}&offset=${offset}`, { token });
  },

  getPayouts: async (token: string, limit = 50, offset = 0) => {
    return apiRequest<{
      success: boolean;
      data: unknown[];
      pagination: { total: number; limit: number; offset: number };
    }>(`/api/creators/payouts?limit=${limit}&offset=${offset}`, { token });
  },

  validatePromoCode: async (code: string, token?: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        valid: boolean;
        code: string;
        trialExtensionDays: number;
        creatorName: string;
      };
    }>('/api/creators/validate-code', {
      method: 'POST',
      body: { code },
      token,
    });
  },

  applyPromoCode: async (token: string, code: string, platform = 'web') => {
    return apiRequest<{
      success: boolean;
      data: {
        code: string;
        trialExtensionDays: number;
        creatorName: string;
      };
      message: string;
    }>('/api/creators/apply-code', {
      method: 'POST',
      token,
      body: { code, platform },
    });
  },

  getCurrentCode: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        code: string;
        trialExtensionDays: number;
        creatorName: string;
        status: string;
        appliedAt: string;
      } | null;
    }>('/api/creators/current-code', { token });
  },

  // Stripe Connect
  connectStripe: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        onboardingUrl?: string;
        status?: string;
        message?: string;
      };
    }>('/api/creators/stripe/connect', {
      method: 'POST',
      token,
    });
  },

  getStripeStatus: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        status: string;
        canReceivePayouts: boolean;
        chargesEnabled?: boolean;
        payoutsEnabled?: boolean;
        detailsSubmitted?: boolean;
      };
    }>('/api/creators/stripe/status', { token });
  },

  getStripeDashboard: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        dashboardUrl: string;
      };
    }>('/api/creators/stripe/dashboard', {
      method: 'POST',
      token,
    });
  },
};

// Subscription API
export const subscriptionApi = {
  getAccess: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        hasAccess: boolean;
        isSubscribed: boolean;
        isInTrial: boolean;
        reason: string;
        trialDaysRemaining: number;
        trialExpiresAt: string | null;
        trialExpired: boolean;
        productId: string | null;
        expiresAt: string | null;
        usage: {
          current: { notes: number; aiGenerations: number; podcasts: number };
          limits: { notesPerMonth: number; aiGenerationsPerMonth: number; podcastsPerMonth: number };
          remaining: { notes: number; aiGenerations: number; podcasts: number };
        };
        freeTier?: { legacyLimits: boolean; transcriptionsPerDay: number; aiGenerationsPerDay: number };
        features: {
          canCreateNotes: boolean;
          canUseAI: boolean;
          canGeneratePodcasts: boolean;
          canGenerateInfographics?: boolean;
          canUseMeetingBot?: boolean;
          unlimitedAccess: boolean;
        };
      };
    }>('/api/subscriptions/access', { token });
  },

  getStatus: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        isSubscribed: boolean;
        status: string;
        productId?: string;
        platform?: string;
        expiresAt?: string;
        isTrial?: boolean;
        trialEndsAt?: string;
        autoRenewEnabled?: boolean;
      };
    }>('/api/subscriptions/status', { token });
  },

  getPrices: async () => {
    return apiRequest<{
      success: boolean;
      data: Array<{
        id: string;
        plan?: 'monthly' | 'yearly';
        name: string;
        description: string;
        amount: number;
        currency: string;
        interval: string;
        intervalCount: number;
        trialDays: number;
      }>;
    }>('/api/subscriptions/stripe/prices');
  },

  /** Counts one visit to the public /upgrade page, with the link's source tag. Works signed out (no token). */
  trackUpgradeView: async (args: { token?: string | null; source: string | null; plan: string | null; deviceId: string | null }) => {
    return apiRequest<{ success: boolean }>('/api/subscriptions/track/web', {
      method: 'POST',
      token: args.token || undefined,
      body: { eventType: 'paywall_viewed', source: args.source, plan: args.plan, deviceId: args.deviceId },
    });
  },

  createCheckout: async (token: string, plan: 'monthly' | 'yearly', priceId?: string, source?: string | null) => {
    return apiRequest<{
      success: boolean;
      data: {
        sessionId: string;
        url: string;
        discountApplied: boolean;
      };
    }>('/api/subscriptions/stripe/checkout', {
      method: 'POST',
      token,
      body: { plan, priceId, ...(source ? { source } : {}) },
    });
  },

  openPortal: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: { url: string };
    }>('/api/subscriptions/stripe/portal', {
      method: 'POST',
      token,
    });
  },
};

// Meetings API
import type { Meeting, MeetingsPagination, BotRun } from '@/types';

export const meetingsApi = {
  create: async (token: string, meetingUrl: string, title?: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        meeting: Meeting;
        botRun: BotRun | null;
        recallBotId: string | null;
      };
      error?: string;
    }>('/api/meetings', {
      method: 'POST',
      token,
      body: { meetingUrl, title },
    });
  },

  getAll: async (token: string, page = 1, limit = 20) => {
    return apiRequest<{
      success: boolean;
      data: Meeting[];
      pagination: MeetingsPagination;
    }>(`/api/meetings?page=${page}&limit=${limit}`, { token });
  },

  getById: async (token: string, meetingId: string) => {
    return apiRequest<{
      success: boolean;
      data: Meeting;
    }>(`/api/meetings/${meetingId}`, { token });
  },

  cancel: async (token: string, meetingId: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>(`/api/meetings/${meetingId}/cancel`, {
      method: 'POST',
      token,
    });
  },

  delete: async (token: string, meetingId: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>(`/api/meetings/${meetingId}`, {
      method: 'DELETE',
      token,
    });
  },

  validateUrl: async (token: string, meetingUrl: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        valid: boolean;
        platform: string | null;
      };
    }>('/api/meetings/validate-url', {
      method: 'POST',
      token,
      body: { meetingUrl },
    });
  },
};

// TTS API
export const ttsApi = {
  // Generate TTS for a note and save it
  generateForNote: async (token: string, noteId: string, options?: {
    voice?: string;
    speed?: number;
  }) => {
    return apiRequest<{
      success: boolean;
      data: {
        audio_url: string;
        voice: string;
        speed: number;
        duration_seconds: number;
      };
    }>('/api/tts/generate', {
      method: 'POST',
      token,
      // A browser waits much longer than the phone apps for a long note.
      headers: { 'x-tts-wait-ms': '280000' },
      body: {
        note_id: noteId,
        voice: options?.voice || 'nova',
        speed: options?.speed || 1.0,
      },
    });
  },

  // Get saved TTS for a note
  getTTSForNote: async (token: string, noteId: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        audio_url: string;
        voice: string;
        speed: number;
        duration_seconds: number;
        created_at: string;
      } | null;
    }>(`/api/tts/note/${noteId}`, { token });
  },

  // Synthesize text to speech (direct, not saved)
  synthesize: async (token: string, text: string, options?: {
    voice?: string;
    speed?: number;
  }) => {
    const response = await fetch(`${API_BASE_URL}/api/tts/synthesize`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        voice: options?.voice || 'nova',
        speed: options?.speed || 1.0,
      }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'TTS failed' }));
      throw new Error(error.error || 'Failed to generate speech');
    }

    // Return audio blob
    return response.blob();
  },

  // Get available voices
  getVoices: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        voices: Array<{
          id: string;
          name: string;
          gender: string;
          description: string;
        }>;
      };
    }>('/api/tts/voices', { token });
  },

  // Get TTS service status
  getStatus: async (token: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        openai: { configured: boolean };
        voiceCount: number;
      };
    }>('/api/tts/status', { token });
  },
};

export default { userApi, authApi, notesApi, aiApi, creatorsApi, subscriptionApi, meetingsApi, ttsApi };
