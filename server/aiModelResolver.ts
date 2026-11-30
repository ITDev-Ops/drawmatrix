import { GoogleGenAI, type Schema } from '@google/genai';

export interface StructuredAiRequest {
  systemInstruction: string;
  userPrompt: string;
  geminiResponseSchema: Schema;
  openAiJsonSchema: Record<string, unknown>;
}

export interface StructuredAiResponse {
  provider: 'gemini' | 'openai';
  model: string;
  text: string;
}

interface CatalogCacheEntry {
  models: string[];
  fetchedAt: number;
}

interface ModelCooldownEntry {
  until: number;
  reason: string;
}

const CATALOG_TTL_MS = 30 * 60 * 1000; // 30 minutes
const UNAVAILABLE_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes for transient 429/503
const DEPRECATED_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours for 404/unsupported models

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.8-pro',
  'gemini-3.5-flash',
  'gemini-3-flash',
  'gemini-4-hydrogen',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
];

const OPENAI_FALLBACK_MODELS = [
  'gpt-4.1-mini',
  'gpt-4o-mini',
  'gpt-5-mini',
  'gpt-4.1',
  'gpt-4o',
  'gpt-5',
];

const catalogCache: Partial<Record<'gemini' | 'openai', CatalogCacheEntry>> = {};
const modelCooldowns = new Map<string, ModelCooldownEntry>();
const lastWorkingModel: Partial<Record<'gemini' | 'openai', string>> = {};

function isPlaceholderKey(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return (
    !trimmed ||
    trimmed === 'MY_GEMINI_API_KEY' ||
    trimmed === 'MY_OPENAI_API_KEY' ||
    trimmed.startsWith('YOUR_')
  );
}

function getGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return isPlaceholderKey(key) ? null : key!;
}

function getOpenAiApiKey(): string | null {
  const key = process.env.OPENAI_API_KEY?.trim();
  return isPlaceholderKey(key) ? null : key!;
}

function cooldownKey(provider: 'gemini' | 'openai', model: string): string {
  return `${provider}:${model}`;
}

function isModelOnCooldown(provider: 'gemini' | 'openai', model: string): boolean {
  const entry = modelCooldowns.get(cooldownKey(provider, model));
  if (!entry) return false;
  if (Date.now() >= entry.until) {
    modelCooldowns.delete(cooldownKey(provider, model));
    return false;
  }
  return true;
}

function markModelUnavailable(
  provider: 'gemini' | 'openai',
  model: string,
  durationMs: number,
  reason: string
): void {
  modelCooldowns.set(cooldownKey(provider, model), {
    until: Date.now() + durationMs,
    reason,
  });
  if (lastWorkingModel[provider] === model) {
    delete lastWorkingModel[provider];
  }
}

function extractStatusCode(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  if ('status' in err && Number.isFinite(Number((err as { status?: unknown }).status))) {
    return Number((err as { status?: unknown }).status);
  }
  if ('statusCode' in err && Number.isFinite(Number((err as { statusCode?: unknown }).statusCode))) {
    return Number((err as { statusCode?: unknown }).statusCode);
  }
  return undefined;
}

function isAuthError(status: number | undefined, message: string): boolean {
  return (
    status === 401 ||
    status === 403 ||
    message.includes('API_KEY_INVALID') ||
    message.includes('PERMISSION_DENIED') ||
    message.includes('invalid_api_key')
  );
}

function isModelMissingOrDeprecated(status: number | undefined, message: string): boolean {
  const lower = message.toLowerCase();
  return (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('no longer available') ||
    lower.includes('model_not_found') ||
    lower.includes('does not exist') ||
    lower.includes('not supported for generatecontent')
  );
}

function isTransientOrCapacityError(status: number | undefined, message: string): boolean {
  const lower = message.toLowerCase();
  return (
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate_limit') ||
    lower.includes('overloaded') ||
    lower.includes('timeout')
  );
}

function scoreGeminiModel(modelId: string): number {
  const lower = modelId.toLowerCase();
  let score = 0;

  // Parse semantic version like gemini-3.8-flash or gemini-4-hydrogen
  const versionMatch = lower.match(/^gemini-(\d+)(?:\.(\d+))?/);
  if (versionMatch) {
    const major = Number(versionMatch[1]);
    const minor = Number(versionMatch[2] ?? 0);
    score += major * 100 + minor * 10;
  }

  // Prefer fast structured-output flash models, then pro, then flash-lite
  if (lower.includes('flash') && !lower.includes('lite')) score += 40;
  else if (lower.includes('pro')) score += 28;
  else if (lower.includes('flash-lite') || lower.includes('lite')) score += 20;
  else score += 15;

  // Slight preference for GA / stable aliases over dated/preview/exp builds at same version
  if (lower.includes('-exp') || lower.includes('experimental')) score -= 18;
  if (lower.includes('-preview')) score -= 8;
  if (/\d{2}-\d{4}|\d{4}-\d{2}-\d{2}/.test(lower)) score -= 5;
  if (lower.endsWith('-latest')) score += 4;

  return score;
}

function isEligibleGeminiModel(modelId: string, supportedActions?: string[]): boolean {
  const lower = modelId.toLowerCase();
  if (!lower.startsWith('gemini-')) return false;
  if (
    /embedding|imagen|veo|tts|audio|live|native-audio|robotics|computer-use|image-generation|image-preview|aqa|bisection|deep-research/.test(
      lower
    )
  ) {
    return false;
  }
  if (Array.isArray(supportedActions) && supportedActions.length > 0) {
    if (!supportedActions.includes('generateContent')) return false;
  }
  return true;
}

async function discoverGeminiModels(ai: GoogleGenAI): Promise<string[]> {
  const cached = catalogCache.gemini;
  if (cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS && cached.models.length > 0) {
    return cached.models;
  }

  const discovered: string[] = [];
  try {
    const pager = await ai.models.list({ config: { pageSize: 100 } });
    for await (const model of pager) {
      const rawName = typeof model.name === 'string' ? model.name : '';
      const id = rawName.replace(/^models\//, '').trim();
      const actions = Array.isArray(model.supportedActions)
        ? model.supportedActions
        : undefined;
      if (id && isEligibleGeminiModel(id, actions)) {
        discovered.push(id);
      }
    }
  } catch {
    // Fall back to curated candidates if catalog listing fails
  }

  const ranked = Array.from(new Set(discovered)).sort(
    (a, b) => scoreGeminiModel(b) - scoreGeminiModel(a)
  );

  if (ranked.length > 0) {
    catalogCache.gemini = { models: ranked, fetchedAt: Date.now() };
  }
  return ranked;
}

function scoreOpenAiModel(modelId: string): number {
  const lower = modelId.toLowerCase();
  let score = 0;

  if (lower === 'gpt-4.1-mini') score += 500;
  else if (lower === 'gpt-4o-mini') score += 480;
  else if (lower === 'gpt-5-mini') score += 470;
  else if (lower === 'gpt-4.1') score += 450;
  else if (lower === 'gpt-4o') score += 430;
  else if (lower === 'gpt-5') score += 420;
  else if (lower.startsWith('gpt-5')) score += 390;
  else if (lower.startsWith('gpt-4.1')) score += 370;
  else if (lower.startsWith('gpt-4o')) score += 350;
  else if (lower.startsWith('o4-mini') || lower.startsWith('o3-mini')) score += 300;
  else score += 100;

  if (lower.includes('mini')) score += 15;
  if (/\d{4}-\d{2}-\d{2}/.test(lower)) score -= 25;
  if (lower.includes('preview')) score -= 20;

  return score;
}

function isEligibleOpenAiModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  const allowedPrefix =
    lower.startsWith('gpt-5') ||
    lower.startsWith('gpt-4.1') ||
    lower.startsWith('gpt-4o') ||
    lower.startsWith('o4-mini') ||
    lower.startsWith('o3-mini');
  if (!allowedPrefix) return false;
  if (
    /realtime|audio|transcribe|tts|search|image|instruct|codex|embedding|moderation|whisper|dall-e|sora|pro/.test(
      lower
    )
  ) {
    return false;
  }
  return true;
}

async function discoverOpenAiModels(apiKey: string): Promise<string[]> {
  const cached = catalogCache.openai;
  if (cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS && cached.models.length > 0) {
    return cached.models;
  }

  const discovered: string[] = [];
  try {
    const response = await fetch('https://api.openai.com/v1/models', {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const json = (await response.json()) as { data?: Array<{ id?: string }> };
      for (const item of json.data ?? []) {
        if (typeof item.id === 'string' && isEligibleOpenAiModel(item.id)) {
          discovered.push(item.id);
        }
      }
    }
  } catch {
    // Fall back to curated candidates if catalog listing fails
  }

  const ranked = Array.from(new Set(discovered)).sort(
    (a, b) => scoreOpenAiModel(b) - scoreOpenAiModel(a)
  );

  if (ranked.length > 0) {
    catalogCache.openai = { models: ranked, fetchedAt: Date.now() };
  }
  return ranked;
}

function buildCandidateList(
  provider: 'gemini' | 'openai',
  envOverride: string | undefined,
  discovered: string[],
  fallbacks: string[]
): string[] {
  const ordered: string[] = [];
  const pushUnique = (m: string | undefined) => {
    const trimmed = m?.trim();
    if (trimmed && !ordered.includes(trimmed)) {
      ordered.push(trimmed);
    }
  };

  pushUnique(envOverride);
  pushUnique(lastWorkingModel[provider]);
  for (const m of discovered) pushUnique(m);
  for (const m of fallbacks) pushUnique(m);

  const available = ordered.filter((m) => !isModelOnCooldown(provider, m));
  // If every candidate is currently on cooldown, still try the top few so we can recover
  return available.length > 0 ? available : ordered.slice(0, 3);
}

async function tryGeminiSynthesis(
  apiKey: string,
  req: StructuredAiRequest
): Promise<{ result?: StructuredAiResponse; errors: string[]; authFailed: boolean }> {
  const ai = new GoogleGenAI({ apiKey });
  const discovered = await discoverGeminiModels(ai);
  const candidates = buildCandidateList(
    'gemini',
    process.env.GEMINI_MODEL,
    discovered,
    GEMINI_FALLBACK_MODELS
  ).slice(0, 5);

  const errors: string[] = [];

  for (const model of candidates) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: req.userPrompt,
        config: {
          systemInstruction: req.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: req.geminiResponseSchema,
        },
      });

      const text = (response.text ?? '').trim();
      if (!text) {
        errors.push(`gemini/${model}: empty response`);
        continue;
      }

      lastWorkingModel.gemini = model;
      return {
        result: { provider: 'gemini', model, text },
        errors,
        authFailed: false,
      };
    } catch (err) {
      const status = extractStatusCode(err);
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`gemini/${model}: ${message.slice(0, 180)}`);

      if (isAuthError(status, message)) {
        return { errors, authFailed: true };
      }
      if (isModelMissingOrDeprecated(status, message)) {
        markModelUnavailable('gemini', model, DEPRECATED_COOLDOWN_MS, 'deprecated/not found');
        continue;
      }
      if (isTransientOrCapacityError(status, message)) {
        markModelUnavailable('gemini', model, UNAVAILABLE_COOLDOWN_MS, 'unavailable/rate-limited');
        continue;
      }
      // For other model-specific 400 errors (e.g. schema incompatibility), try next model
      markModelUnavailable('gemini', model, UNAVAILABLE_COOLDOWN_MS, 'request error');
    }
  }

  return { errors, authFailed: false };
}

async function tryOpenAiSynthesis(
  apiKey: string,
  req: StructuredAiRequest
): Promise<{ result?: StructuredAiResponse; errors: string[]; authFailed: boolean }> {
  const discovered = await discoverOpenAiModels(apiKey);
  const candidates = buildCandidateList(
    'openai',
    process.env.OPENAI_MODEL,
    discovered,
    OPENAI_FALLBACK_MODELS
  ).slice(0, 5);

  const errors: string[] = [];

  for (const model of candidates) {
    try {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: req.systemInstruction },
            { role: 'user', content: req.userPrompt },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'lottery_period_synthesis',
              strict: true,
              schema: req.openAiJsonSchema,
            },
          },
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const message = `HTTP ${response.status} ${errBody.slice(0, 220)}`;
        errors.push(`openai/${model}: ${message}`);

        if (isAuthError(response.status, errBody)) {
          return { errors, authFailed: true };
        }
        if (errBody.toLowerCase().includes('insufficient_quota')) {
          return { errors, authFailed: false };
        }
        if (isModelMissingOrDeprecated(response.status, errBody)) {
          markModelUnavailable('openai', model, DEPRECATED_COOLDOWN_MS, 'deprecated/not found');
          continue;
        }
        if (isTransientOrCapacityError(response.status, errBody)) {
          markModelUnavailable('openai', model, UNAVAILABLE_COOLDOWN_MS, 'unavailable/rate-limited');
          continue;
        }
        markModelUnavailable('openai', model, UNAVAILABLE_COOLDOWN_MS, 'request error');
        continue;
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const text = (payload.choices?.[0]?.message?.content ?? '').trim();
      if (!text) {
        errors.push(`openai/${model}: empty response`);
        continue;
      }

      lastWorkingModel.openai = model;
      return {
        result: { provider: 'openai', model, text },
        errors,
        authFailed: false,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`openai/${model}: ${message.slice(0, 180)}`);
      markModelUnavailable('openai', model, UNAVAILABLE_COOLDOWN_MS, 'network/timeout');
    }
  }

  return { errors, authFailed: false };
}

/**
 * Generates structured JSON using dynamically discovered available models.
 * Tries Gemini first (auto-discovering current models and failing over past deprecated
 * or overloaded models), then automatically falls back to OpenAI if configured.
 */
export async function generateStructuredJsonWithFallback(
  req: StructuredAiRequest
): Promise<StructuredAiResponse> {
  const geminiKey = getGeminiApiKey();
  const openAiKey = getOpenAiApiKey();

  if (!geminiKey && !openAiKey) {
    const err = new Error(
      'No AI API key configured. Set GEMINI_API_KEY and/or OPENAI_API_KEY in .env.local (or .env) to run AI period synthesis.'
    );
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }

  const allErrors: string[] = [];
  let allAuthFailed = true;

  if (geminiKey) {
    const geminiAttempt = await tryGeminiSynthesis(geminiKey, req);
    if (geminiAttempt.result) {
      return geminiAttempt.result;
    }
    allErrors.push(...geminiAttempt.errors);
    if (!geminiAttempt.authFailed) {
      allAuthFailed = false;
    }
  }

  if (openAiKey) {
    const openAiAttempt = await tryOpenAiSynthesis(openAiKey, req);
    if (openAiAttempt.result) {
      return openAiAttempt.result;
    }
    allErrors.push(...openAiAttempt.errors);
    if (!openAiAttempt.authFailed) {
      allAuthFailed = false;
    }
  }

  const finalError = new Error(
    allAuthFailed
      ? 'AI provider authentication failed. Please check GEMINI_API_KEY and OPENAI_API_KEY in .env.local.'
      : `All available AI models failed to respond. Attempts: ${allErrors.slice(-3).join(' | ')}`
  );
  (finalError as Error & { statusCode?: number }).statusCode = allAuthFailed ? 403 : 503;
  throw finalError;
}
