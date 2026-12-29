// server.ts
import { GoogleGenAI } from "@google/genai";
import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";

// server/providers/types.ts
var ProviderError = class extends Error {
  constructor(message, opts) {
    super(redactSecrets(message));
    this.name = "ProviderError";
    this.status = opts.status ?? 502;
    this.code = opts.code ?? "PROVIDER_ERROR";
    this.provider = opts.provider;
    this.retryable = opts.retryable ?? (this.status === 429 || this.status >= 500);
  }
};
function redactSecrets(input, extraSecrets = []) {
  let out = String(input || "");
  for (const secret of extraSecrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6) {
      out = out.split(trimmed).join("[REDACTED]");
    }
  }
  return out.replace(/\b(sk-[A-Za-z0-9_-]{10,})\b/g, "[REDACTED]").replace(/\b(gsk_[A-Za-z0-9_-]{10,})\b/g, "[REDACTED]").replace(/\b(AIza[0-9A-Za-z_-]{10,})\b/g, "[REDACTED]").replace(/\b(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, "$1[REDACTED]").replace(/(Ocp-Apim-Subscription-Key\s*[:=]\s*)[A-Za-z0-9_-]{8,}/gi, "$1[REDACTED]").replace(/(xi-api-key\s*[:=]\s*)[A-Za-z0-9_-]{8,}/gi, "$1[REDACTED]");
}
function hasArabicChars(text) {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}
function isValidKeyValue(raw, placeholders = []) {
  const trimmed = (raw || "").trim();
  if (!trimmed) return false;
  if (placeholders.includes(trimmed)) return false;
  if (/^MY_[A-Z0-9_]+$/.test(trimmed)) return false;
  return true;
}
function mapHttpProviderStatus(providerLabel, status, detail) {
  const safeDetail = redactSecrets(detail).slice(0, 180);
  if (status === 401) {
    return new ProviderError(`\u0645\u0641\u062A\u0627\u062D ${providerLabel} \u063A\u064A\u0631 \u0635\u0627\u0644\u062D \u0623\u0648 \u063A\u064A\u0631 \u0645\u0635\u0631\u062D \u0628\u0647 (401).`, {
      status: 401,
      code: "PROVIDER_AUTH_FAILED",
      provider: providerLabel,
      retryable: false
    });
  }
  if (status === 403) {
    return new ProviderError(`\u0627\u0644\u0648\u0635\u0648\u0644 \u0645\u0631\u0641\u0648\u0636 \u0645\u0646 ${providerLabel} (403). \u062A\u0623\u0643\u062F \u0645\u0646 \u0635\u0644\u0627\u062D\u064A\u0629 \u0627\u0644\u0645\u0641\u062A\u0627\u062D.`, {
      status: 403,
      code: "PROVIDER_FORBIDDEN",
      provider: providerLabel,
      retryable: false
    });
  }
  if (status === 404) {
    return new ProviderError(`\u0627\u0644\u0645\u0648\u062F\u064A\u0644 \u0623\u0648 \u0627\u0644\u0645\u0633\u0627\u0631 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F \u0644\u062F\u0649 ${providerLabel} (404).`, {
      status: 404,
      code: "PROVIDER_NOT_FOUND",
      provider: providerLabel,
      retryable: false
    });
  }
  if (status === 429) {
    return new ProviderError(`\u062A\u0645 \u0628\u0644\u0648\u063A \u062D\u062F \u0627\u0644\u0637\u0644\u0628\u0627\u062A \u0623\u0648 \u0627\u0644\u062D\u0635\u0629 \u0644\u062F\u0649 ${providerLabel} \u0645\u0624\u0642\u062A\u0627\u064B (429).`, {
      status: 429,
      code: "PROVIDER_RATE_LIMITED",
      provider: providerLabel,
      retryable: true
    });
  }
  if (status >= 500) {
    return new ProviderError(`\u062E\u062F\u0645\u0629 ${providerLabel} \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u0645\u0624\u0642\u062A\u0627\u064B (${status}).`, {
      status: 503,
      code: "PROVIDER_UNAVAILABLE",
      provider: providerLabel,
      retryable: true
    });
  }
  return new ProviderError(
    safeDetail ? `\u062E\u0637\u0623 \u0645\u0646 ${providerLabel} (${status}): ${safeDetail}` : `\u062E\u0637\u0623 \u0645\u0646 ${providerLabel} (${status}).`,
    {
      status: status >= 400 && status < 600 ? status : 502,
      code: "PROVIDER_HTTP_ERROR",
      provider: providerLabel,
      retryable: status === 408 || status === 429 || status >= 500
    }
  );
}

// server/providers/ai/openaiCompatible.ts
function buildMessages(req) {
  const messages = [];
  if (req.systemInstruction.trim()) {
    messages.push({ role: "system", content: req.systemInstruction });
  }
  for (const turn of req.history) {
    const text = turn.text.trim();
    if (!text) continue;
    messages.push({ role: turn.role, content: text });
  }
  messages.push({ role: "user", content: req.message });
  return messages;
}
function createCombinedSignal(timeoutMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  };
}
function extractOpenAiErrorDetail(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string") {
      return parsed.error.message;
    }
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
  }
  return rawText.slice(0, 200);
}
function createOpenAiCompatibleAiAdapter(options) {
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 22e3;
  const buildHeaders = () => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${options.apiKey}`,
    ...options.extraHeaders ?? {}
  });
  const handleFetchError = (err, didTimeout) => {
    if (err instanceof ProviderError) throw err;
    if (didTimeout) {
      throw new ProviderError(`\u0627\u0646\u062A\u0647\u062A \u0645\u0647\u0644\u0629 \u0627\u0644\u0631\u062F \u0645\u0646 ${options.providerLabel}.`, {
        status: 504,
        code: "PROVIDER_TIMEOUT",
        provider: options.providerLabel,
        retryable: true
      });
    }
    if (err instanceof Error && err.name === "AbortError") {
      throw err;
    }
    const msg = redactSecrets(err instanceof Error ? err.message : String(err), [options.apiKey]);
    throw new ProviderError(`\u062A\u0639\u0630\u0631 \u0627\u0644\u0627\u062A\u0635\u0627\u0644 \u0628\u0640 ${options.providerLabel}: ${msg}`, {
      status: 502,
      code: "PROVIDER_NETWORK_ERROR",
      provider: options.providerLabel,
      retryable: true
    });
  };
  const ensureConfigured = () => {
    if (!options.apiKey.trim()) {
      throw new ProviderError(`\u0645\u0641\u062A\u0627\u062D API \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u0645\u0632\u0648\u062F ${options.providerLabel}.`, {
        status: 503,
        code: "MISSING_API_KEY",
        provider: options.providerLabel,
        retryable: false
      });
    }
  };
  return {
    id: options.providerId,
    model: options.model,
    isConfigured: () => Boolean(options.apiKey.trim()),
    async streamChat(req, onDelta) {
      ensureConfigured();
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
      const { signal, cleanup, didTimeout } = createCombinedSignal(timeoutMs, req.signal);
      const payload = {
        model: options.model,
        messages: buildMessages(req),
        stream: true,
        max_tokens: req.maxOutputTokens,
        temperature: req.temperature ?? 0.65
      };
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: buildHeaders(),
          body: JSON.stringify(payload),
          signal
        });
        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          const detail = redactSecrets(extractOpenAiErrorDetail(bodyText), [options.apiKey]);
          throw mapHttpProviderStatus(options.providerLabel, res.status, detail);
        }
        if (!res.body) {
          throw new ProviderError(`\u0627\u0644\u0627\u0633\u062A\u062C\u0627\u0628\u0629 \u0627\u0644\u0645\u062A\u062F\u0641\u0642\u0629 \u063A\u064A\u0631 \u0645\u062A\u0648\u0641\u0631\u0629 \u0645\u0646 ${options.providerLabel}.`, {
            status: 502,
            code: "NO_STREAM_BODY",
            provider: options.providerLabel,
            retryable: true
          });
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let accumulated = "";
        let resolvedModel = options.model;
        const processLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith("data:")) return false;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") return true;
          try {
            const parsed = JSON.parse(data);
            if (parsed.error?.message) {
              throw new ProviderError(
                redactSecrets(parsed.error.message, [options.apiKey]),
                {
                  status: 502,
                  code: "STREAM_PROVIDER_ERROR",
                  provider: options.providerLabel,
                  retryable: true
                }
              );
            }
            if (typeof parsed.model === "string" && parsed.model.trim()) {
              resolvedModel = parsed.model.trim();
            }
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              accumulated += delta;
              onDelta(delta);
            }
          } catch (err) {
            if (err instanceof ProviderError) throw err;
          }
          return false;
        };
        let doneStream = false;
        while (!doneStream) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (processLine(line)) {
              doneStream = true;
              break;
            }
          }
        }
        if (!doneStream && buffer.trim()) {
          processLine(buffer);
        }
        return {
          text: accumulated,
          model: resolvedModel,
          provider: options.providerId
        };
      } catch (err) {
        return handleFetchError(err, didTimeout());
      } finally {
        cleanup();
      }
    },
    async generateChat(req) {
      ensureConfigured();
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
      const { signal, cleanup, didTimeout } = createCombinedSignal(timeoutMs, req.signal);
      const payload = {
        model: options.model,
        messages: buildMessages(req),
        stream: false,
        max_tokens: req.maxOutputTokens,
        temperature: req.temperature ?? 0.65
      };
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: buildHeaders(),
          body: JSON.stringify(payload),
          signal
        });
        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          const detail = redactSecrets(extractOpenAiErrorDetail(bodyText), [options.apiKey]);
          throw mapHttpProviderStatus(options.providerLabel, res.status, detail);
        }
        const data = await res.json();
        const text = data.choices?.[0]?.message?.content ?? "";
        return {
          text,
          model: typeof data.model === "string" && data.model.trim() ? data.model.trim() : options.model,
          provider: options.providerId
        };
      } catch (err) {
        return handleFetchError(err, didTimeout());
      } finally {
        cleanup();
      }
    }
  };
}
function createGroqAiAdapter(opts) {
  return createOpenAiCompatibleAiAdapter({
    providerId: "groq",
    providerLabel: "Groq",
    baseUrl: opts.baseUrl || "https://api.groq.com/openai/v1",
    apiKey: opts.apiKey,
    model: (opts.model || "openai/gpt-oss-120b").trim(),
    fetchFn: opts.fetchFn,
    defaultTimeoutMs: opts.defaultTimeoutMs
  });
}
function createOpenRouterAiAdapter(opts) {
  const extraHeaders = {
    "X-Title": opts.appTitle || "HIMAZZ AI Voice Assistant"
  };
  if (opts.appUrl && /^https?:\/\//i.test(opts.appUrl)) {
    extraHeaders["HTTP-Referer"] = opts.appUrl;
  }
  return createOpenAiCompatibleAiAdapter({
    providerId: "openrouter",
    providerLabel: "OpenRouter",
    baseUrl: opts.baseUrl || "https://openrouter.ai/api/v1",
    apiKey: opts.apiKey,
    model: (opts.model || "openrouter/free").trim(),
    extraHeaders,
    fetchFn: opts.fetchFn,
    defaultTimeoutMs: opts.defaultTimeoutMs
  });
}

// server/providers/ai/index.ts
function createExternalAiAdapter(providerId, config, opts = {}) {
  if (providerId === "groq") {
    return createGroqAiAdapter({
      apiKey: config.groqApiKey,
      model: config.groqChatModel,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs
    });
  }
  if (providerId === "openrouter") {
    return createOpenRouterAiAdapter({
      apiKey: config.openrouterApiKey,
      model: config.openrouterChatModel,
      appUrl: config.appUrl,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs
    });
  }
  return null;
}

// server/providers/config.ts
var VALID_AI_PROVIDERS = ["gemini", "groq", "openrouter"];
var VALID_TTS_PROVIDERS = ["gemini", "azure", "elevenlabs", "openai"];
var VALID_STT_PROVIDERS = ["gemini", "groq"];
var DEFAULT_GROQ_CHAT_MODEL = "openai/gpt-oss-120b";
var DEFAULT_GROQ_STT_MODEL = "whisper-large-v3-turbo";
var DEFAULT_OPENROUTER_CHAT_MODEL = "openrouter/free";
var DEFAULT_AZURE_TTS_VOICE_AR_MALE = "ar-EG-ShakirNeural";
var DEFAULT_AZURE_TTS_VOICE_AR_FEMALE = "ar-EG-SalmaNeural";
var DEFAULT_AZURE_TTS_VOICE_EN = "en-US-AndrewNeural";
var DEFAULT_ELEVENLABS_MODEL_ID = "eleven_multilingual_v2";
function normalizeProviderId(raw, allowed, fallback) {
  const val = (raw || "").trim().toLowerCase();
  if (allowed.includes(val)) {
    return val;
  }
  return fallback;
}
function normalizeOptionalProviderId(raw, allowed) {
  const val = (raw || "").trim().toLowerCase();
  if (!val || val === "none" || val === "off") return null;
  if (allowed.includes(val)) {
    return val;
  }
  return null;
}
function parseAllowedOrigins(raw) {
  const origins = [];
  const invalidEntries = [];
  if (!raw || !raw.trim()) {
    return { origins, invalidEntries };
  }
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed === "*") {
      invalidEntries.push("*");
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        invalidEntries.push(trimmed);
        continue;
      }
      const normalized = parsed.origin;
      if (!origins.includes(normalized)) {
        origins.push(normalized);
      }
    } catch {
      invalidEntries.push(trimmed);
    }
  }
  return { origins, invalidEntries };
}
function isOriginAllowed(origin, allowlist) {
  if (!origin || allowlist.length === 0) return false;
  try {
    const normalized = new URL(origin).origin;
    return allowlist.includes(normalized);
  } catch {
    return false;
  }
}
function loadProviderConfig(env = process.env) {
  const { origins } = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  return {
    // Phase 1 invariant: Gemini remains the active default unless explicitly overridden.
    aiProvider: normalizeProviderId(env.AI_PROVIDER, VALID_AI_PROVIDERS, "gemini"),
    aiBackupProvider: normalizeOptionalProviderId(env.AI_BACKUP_PROVIDER, VALID_AI_PROVIDERS),
    ttsProvider: normalizeProviderId(env.TTS_PROVIDER, VALID_TTS_PROVIDERS, "gemini"),
    ttsBackupProvider: normalizeOptionalProviderId(env.TTS_BACKUP_PROVIDER, VALID_TTS_PROVIDERS),
    sttProvider: normalizeProviderId(env.STT_PROVIDER, VALID_STT_PROVIDERS, "gemini"),
    serveStatic: (env.SERVE_STATIC || "").trim().toLowerCase() !== "false",
    allowedOrigins: origins,
    appUrl: (env.APP_URL || "").trim(),
    geminiApiKey: isValidKeyValue(env.GEMINI_API_KEY) ? env.GEMINI_API_KEY.trim() : "",
    groqApiKey: isValidKeyValue(env.GROQ_API_KEY) ? env.GROQ_API_KEY.trim() : "",
    openrouterApiKey: isValidKeyValue(env.OPENROUTER_API_KEY) ? env.OPENROUTER_API_KEY.trim() : "",
    azureSpeechKey: isValidKeyValue(env.AZURE_SPEECH_KEY) ? env.AZURE_SPEECH_KEY.trim() : "",
    azureSpeechRegion: (env.AZURE_SPEECH_REGION || "").trim().toLowerCase(),
    elevenlabsApiKey: isValidKeyValue(env.ELEVENLABS_API_KEY) ? env.ELEVENLABS_API_KEY.trim() : "",
    openaiApiKey: isValidKeyValue(env.OPENAI_API_KEY) ? env.OPENAI_API_KEY.trim() : "",
    groqChatModel: (env.GROQ_CHAT_MODEL || DEFAULT_GROQ_CHAT_MODEL).trim(),
    groqSttModel: (env.GROQ_STT_MODEL || DEFAULT_GROQ_STT_MODEL).trim(),
    openrouterChatModel: (env.OPENROUTER_CHAT_MODEL || DEFAULT_OPENROUTER_CHAT_MODEL).trim(),
    azureVoiceArMale: (env.AZURE_TTS_VOICE_AR_MALE || DEFAULT_AZURE_TTS_VOICE_AR_MALE).trim(),
    azureVoiceArFemale: (env.AZURE_TTS_VOICE_AR_FEMALE || DEFAULT_AZURE_TTS_VOICE_AR_FEMALE).trim(),
    azureVoiceEn: (env.AZURE_TTS_VOICE_EN || DEFAULT_AZURE_TTS_VOICE_EN).trim(),
    elevenlabsVoiceId: (env.ELEVENLABS_VOICE_ID || "").trim(),
    elevenlabsModelId: (env.ELEVENLABS_MODEL_ID || DEFAULT_ELEVENLABS_MODEL_ID).trim()
  };
}
function checkAiProviderVars(provider, config, scope) {
  if (provider === "gemini" && !config.geminiApiKey) {
    return {
      scope,
      provider,
      message: "\u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u0645\u0632\u0648\u062F \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A Gemini.",
      missingVars: ["GEMINI_API_KEY"]
    };
  }
  if (provider === "groq" && !config.groqApiKey) {
    return {
      scope,
      provider,
      message: "\u0645\u0641\u062A\u0627\u062D GROQ_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u0645\u0632\u0648\u062F Groq.",
      missingVars: ["GROQ_API_KEY"]
    };
  }
  if (provider === "openrouter" && !config.openrouterApiKey) {
    return {
      scope,
      provider,
      message: "\u0645\u0641\u062A\u0627\u062D OPENROUTER_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u0645\u0632\u0648\u062F OpenRouter.",
      missingVars: ["OPENROUTER_API_KEY"]
    };
  }
  return null;
}
function checkTtsProviderVars(provider, config, scope) {
  if (provider === "gemini" && !config.geminiApiKey) {
    return {
      scope,
      provider,
      message: "\u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u062E\u062F\u0645\u0629 Gemini TTS.",
      missingVars: ["GEMINI_API_KEY"]
    };
  }
  if (provider === "azure") {
    const missing = [];
    if (!config.azureSpeechKey) missing.push("AZURE_SPEECH_KEY");
    if (!config.azureSpeechRegion) missing.push("AZURE_SPEECH_REGION");
    if (missing.length > 0) {
      return {
        scope,
        provider,
        message: "\u0625\u0639\u062F\u0627\u062F\u0627\u062A Azure AI Speech \u0646\u0627\u0642\u0635\u0629 (\u0627\u0644\u0645\u0641\u062A\u0627\u062D \u0623\u0648 \u0627\u0644\u0645\u0646\u0637\u0642\u0629).",
        missingVars: missing
      };
    }
  }
  if (provider === "elevenlabs") {
    const missing = [];
    if (!config.elevenlabsApiKey) missing.push("ELEVENLABS_API_KEY");
    if (!config.elevenlabsVoiceId) missing.push("ELEVENLABS_VOICE_ID");
    if (missing.length > 0) {
      return {
        scope,
        provider,
        message: "\u0625\u0639\u062F\u0627\u062F\u0627\u062A ElevenLabs \u0646\u0627\u0642\u0635\u0629 (\u0627\u0644\u0645\u0641\u062A\u0627\u062D \u0623\u0648 \u0645\u0639\u0631\u0641 \u0627\u0644\u0635\u0648\u062A).",
        missingVars: missing
      };
    }
  }
  if (provider === "openai" && !config.openaiApiKey) {
    return {
      scope,
      provider,
      message: "\u0645\u0641\u062A\u0627\u062D OPENAI_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u0645\u0632\u0648\u062F OpenAI TTS.",
      missingVars: ["OPENAI_API_KEY"]
    };
  }
  return null;
}
function validateProviderConfig(config, env = process.env) {
  const warnings = [];
  const aiWarn = checkAiProviderVars(config.aiProvider, config, "ai");
  if (aiWarn) warnings.push(aiWarn);
  if (config.aiBackupProvider) {
    const backupWarn = checkAiProviderVars(config.aiBackupProvider, config, "ai_backup");
    if (backupWarn) warnings.push(backupWarn);
  }
  const ttsWarn = checkTtsProviderVars(config.ttsProvider, config, "tts");
  if (ttsWarn) warnings.push(ttsWarn);
  if (config.ttsBackupProvider) {
    const backupTtsWarn = checkTtsProviderVars(config.ttsBackupProvider, config, "tts_backup");
    if (backupTtsWarn) warnings.push(backupTtsWarn);
  }
  if (config.sttProvider === "gemini" && !config.geminiApiKey) {
    warnings.push({
      scope: "stt",
      provider: "gemini",
      message: "\u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u062E\u062F\u0645\u0629 Gemini STT.",
      missingVars: ["GEMINI_API_KEY"]
    });
  } else if (config.sttProvider === "groq" && !config.groqApiKey) {
    warnings.push({
      scope: "stt",
      provider: "groq",
      message: "\u0645\u0641\u062A\u0627\u062D GROQ_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u062E\u062F\u0645\u0629 Groq Whisper STT.",
      missingVars: ["GROQ_API_KEY"]
    });
  }
  const { invalidEntries } = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  if (invalidEntries.length > 0) {
    warnings.push({
      scope: "cors",
      provider: "cors",
      message: `\u062A\u0645 \u062A\u062C\u0627\u0647\u0644 \u0642\u064A\u0645 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629 \u0641\u064A ALLOWED_ORIGINS (\u064A\u064F\u0645\u0646\u0639 \u0627\u0633\u062A\u062E\u062F\u0627\u0645 * \u0623\u0648 \u0631\u0648\u0627\u0628\u0637 \u0628\u062F\u0648\u0646 http/https).`,
      missingVars: ["ALLOWED_ORIGINS"]
    });
  }
  return warnings;
}

// server/providers/stt/groqWhisper.ts
function extensionForMime(mimeType) {
  const clean = mimeType.split(";")[0].trim().toLowerCase();
  if (clean === "audio/mp3" || clean === "audio/mpeg") return "mp3";
  if (clean === "audio/wav") return "wav";
  if (clean === "audio/ogg") return "ogg";
  if (clean === "audio/mp4") return "m4a";
  return "webm";
}
function createGroqWhisperSttAdapter(options) {
  const fetchFn = options.fetchFn ?? fetch;
  const model = (options.model || DEFAULT_GROQ_STT_MODEL).trim();
  const endpoint = `${(options.baseUrl || "https://api.groq.com/openai/v1").replace(/\/+$/, "")}/audio/transcriptions`;
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 2e4;
  return {
    id: "groq",
    model,
    isConfigured: () => Boolean(options.apiKey.trim()),
    async transcribe(req) {
      if (!options.apiKey.trim()) {
        throw new ProviderError("\u0645\u0641\u062A\u0627\u062D GROQ_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u062E\u062F\u0645\u0629 Groq Whisper STT.", {
          status: 503,
          code: "MISSING_API_KEY",
          provider: "Groq Whisper",
          retryable: false
        });
      }
      const audioBuffer = Buffer.from(req.audioBase64, "base64");
      if (audioBuffer.byteLength === 0) {
        throw new ProviderError("\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u0635\u0648\u062A \u0641\u0627\u0631\u063A\u0629.", {
          status: 400,
          code: "EMPTY_AUDIO",
          provider: "Groq Whisper",
          retryable: false
        });
      }
      const mimeType = req.mimeType.split(";")[0].trim().toLowerCase() || "audio/webm";
      const fileName = `audio.${extensionForMime(mimeType)}`;
      const form = new FormData();
      form.append("file", new Blob([audioBuffer], { type: mimeType }), fileName);
      form.append("model", model);
      form.append("language", req.language === "ar-EG" ? "ar" : "en");
      form.append("response_format", "json");
      const controller = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => controller.abort(req.signal?.reason);
      if (req.signal) {
        if (req.signal.aborted) controller.abort(req.signal.reason);
        else req.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, req.timeoutMs ?? defaultTimeoutMs);
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.apiKey.trim()}`
          },
          body: form,
          signal: controller.signal
        });
        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          throw mapHttpProviderStatus(
            "Groq Whisper",
            res.status,
            redactSecrets(bodyText, [options.apiKey])
          );
        }
        const payload = await res.json();
        return {
          transcript: typeof payload.text === "string" ? payload.text.trim() : "",
          provider: "groq",
          model
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (timedOut) {
          throw new ProviderError("\u0627\u0646\u062A\u0647\u062A \u0645\u0647\u0644\u0629 \u062A\u0641\u0631\u064A\u063A \u0627\u0644\u0635\u0648\u062A \u0645\u0646 Groq Whisper.", {
            status: 504,
            code: "PROVIDER_TIMEOUT",
            provider: "Groq Whisper",
            retryable: true
          });
        }
        if (err instanceof Error && err.name === "AbortError") throw err;
        throw new ProviderError(
          `\u062A\u0639\u0630\u0631 \u0627\u0644\u0627\u062A\u0635\u0627\u0644 \u0628\u0640 Groq Whisper: ${redactSecrets(
            err instanceof Error ? err.message : String(err),
            [options.apiKey]
          )}`,
          {
            status: 502,
            code: "PROVIDER_NETWORK_ERROR",
            provider: "Groq Whisper",
            retryable: true
          }
        );
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onExternalAbort);
      }
    }
  };
}

// server/providers/stt/index.ts
function createExternalSttAdapter(providerId, config, opts = {}) {
  if (providerId === "groq") {
    return createGroqWhisperSttAdapter({
      apiKey: config.groqApiKey,
      model: config.groqSttModel,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs
    });
  }
  return null;
}

// server/providers/tts/azure.ts
function escapeXml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function resolveAzureVoice(req, opts) {
  const isArabicText = hasArabicChars(req.text);
  const requested = (req.voice || "").trim();
  if (requested === "ar-EG-SalmaNeural" || requested === opts.voiceArFemale) {
    return { voiceName: opts.voiceArFemale, xmlLang: "ar-EG" };
  }
  if (requested === "ar-EG-ShakirNeural" || requested === opts.voiceArMale) {
    return { voiceName: opts.voiceArMale, xmlLang: "ar-EG" };
  }
  if (isArabicText || req.language === "ar-EG") {
    const preferFemale = requested === "Kore" || requested === "Zephyr";
    return {
      voiceName: preferFemale ? opts.voiceArFemale : opts.voiceArMale,
      xmlLang: "ar-EG"
    };
  }
  if (requested.startsWith("en-") && /Neural$/i.test(requested)) {
    return { voiceName: requested, xmlLang: "en-US" };
  }
  return { voiceName: opts.voiceEn, xmlLang: "en-US" };
}
function buildAzureSsml(text, voiceName, xmlLang) {
  return [
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(xmlLang)}">`,
    `<voice name="${escapeXml(voiceName)}">${escapeXml(text)}</voice>`,
    `</speak>`
  ].join("");
}
function createAzureTtsAdapter(options) {
  const fetchFn = options.fetchFn ?? fetch;
  const outputFormat = options.outputFormat ?? "riff-24khz-16bit-mono-pcm";
  const voiceArMale = (options.voiceArMale || DEFAULT_AZURE_TTS_VOICE_AR_MALE).trim();
  const voiceArFemale = (options.voiceArFemale || DEFAULT_AZURE_TTS_VOICE_AR_FEMALE).trim();
  const voiceEn = (options.voiceEn || DEFAULT_AZURE_TTS_VOICE_EN).trim();
  const region = options.region.trim().toLowerCase();
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 15e3;
  const isValidRegion = (r) => /^[a-z0-9-]{3,32}$/.test(r);
  return {
    id: "azure",
    model: voiceArMale,
    isConfigured: () => Boolean(options.apiKey.trim() && isValidRegion(region)),
    async synthesize(req) {
      if (!options.apiKey.trim() || !isValidRegion(region)) {
        throw new ProviderError("\u0625\u0639\u062F\u0627\u062F\u0627\u062A Azure AI Speech \u063A\u064A\u0631 \u0645\u0643\u062A\u0645\u0644\u0629 (\u0627\u0644\u0645\u0641\u062A\u0627\u062D \u0623\u0648 \u0627\u0644\u0645\u0646\u0637\u0642\u0629).", {
          status: 503,
          code: "MISSING_API_KEY",
          provider: "Azure AI Speech",
          retryable: false
        });
      }
      const cleanText = req.text.trim();
      if (!cleanText) {
        throw new ProviderError("\u0627\u0644\u0646\u0635 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u0646\u0637\u0642\u0647 \u0641\u0627\u0631\u063A.", {
          status: 400,
          code: "EMPTY_TEXT",
          provider: "Azure AI Speech",
          retryable: false
        });
      }
      const { voiceName, xmlLang } = resolveAzureVoice(
        { text: cleanText, language: req.language, voice: req.voice },
        { voiceArMale, voiceArFemale, voiceEn }
      );
      if (hasArabicChars(cleanText) && /^en-/i.test(voiceName)) {
        throw new ProviderError("\u062A\u0645 \u0645\u0646\u0639 \u0627\u0633\u062A\u062E\u062F\u0627\u0645 \u0635\u0648\u062A \u0625\u0646\u062C\u0644\u064A\u0632\u064A \u0644\u0646\u0637\u0642 \u0646\u0635 \u0639\u0631\u0628\u064A.", {
          status: 422,
          code: "VOICE_LANGUAGE_MISMATCH",
          provider: "Azure AI Speech",
          retryable: false
        });
      }
      const endpoint = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
      const ssml = buildAzureSsml(cleanText, voiceName, xmlLang);
      const controller = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => controller.abort(req.signal?.reason);
      if (req.signal) {
        if (req.signal.aborted) controller.abort(req.signal.reason);
        else req.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, req.timeoutMs ?? defaultTimeoutMs);
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: {
            "Ocp-Apim-Subscription-Key": options.apiKey.trim(),
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": outputFormat,
            "User-Agent": "himazz-voice-assistant"
          },
          body: ssml,
          signal: controller.signal
        });
        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          throw mapHttpProviderStatus(
            "Azure AI Speech",
            res.status,
            redactSecrets(bodyText, [options.apiKey])
          );
        }
        const audioBuf = Buffer.from(await res.arrayBuffer());
        if (audioBuf.byteLength === 0) {
          throw new ProviderError("Azure AI Speech \u0623\u0639\u0627\u062F \u0627\u0633\u062A\u062C\u0627\u0628\u0629 \u0635\u0648\u062A\u064A\u0629 \u0641\u0627\u0631\u063A\u0629.", {
            status: 502,
            code: "EMPTY_AUDIO",
            provider: "Azure AI Speech",
            retryable: true
          });
        }
        const mimeType = outputFormat === "audio-24khz-48kbitrate-mono-mp3" ? "audio/mpeg" : "audio/wav";
        return {
          audioBase64: audioBuf.toString("base64"),
          mimeType,
          sampleRate: 24e3,
          provider: "azure",
          model: voiceName,
          voice: voiceName,
          bytes: audioBuf.byteLength
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (timedOut) {
          throw new ProviderError("\u0627\u0646\u062A\u0647\u062A \u0645\u0647\u0644\u0629 \u0627\u0644\u0631\u062F \u0645\u0646 Azure AI Speech.", {
            status: 504,
            code: "PROVIDER_TIMEOUT",
            provider: "Azure AI Speech",
            retryable: true
          });
        }
        if (err instanceof Error && err.name === "AbortError") throw err;
        throw new ProviderError(
          `\u062A\u0639\u0630\u0631 \u0627\u0644\u0627\u062A\u0635\u0627\u0644 \u0628\u0640 Azure AI Speech: ${redactSecrets(
            err instanceof Error ? err.message : String(err),
            [options.apiKey]
          )}`,
          {
            status: 502,
            code: "PROVIDER_NETWORK_ERROR",
            provider: "Azure AI Speech",
            retryable: true
          }
        );
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onExternalAbort);
      }
    }
  };
}

// server/providers/tts/elevenlabs.ts
function createElevenLabsTtsAdapter(options) {
  const fetchFn = options.fetchFn ?? fetch;
  const modelId = (options.modelId || DEFAULT_ELEVENLABS_MODEL_ID).trim();
  const voiceId = options.voiceId.trim();
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 15e3;
  const isValidVoiceId = (id) => /^[A-Za-z0-9_-]{4,64}$/.test(id);
  return {
    id: "elevenlabs",
    model: modelId,
    isConfigured: () => Boolean(options.apiKey.trim() && isValidVoiceId(voiceId)),
    async synthesize(req) {
      if (!options.apiKey.trim() || !isValidVoiceId(voiceId)) {
        throw new ProviderError("\u0625\u0639\u062F\u0627\u062F\u0627\u062A ElevenLabs \u063A\u064A\u0631 \u0645\u0643\u062A\u0645\u0644\u0629 (\u0627\u0644\u0645\u0641\u062A\u0627\u062D \u0623\u0648 \u0645\u0639\u0631\u0641 \u0627\u0644\u0635\u0648\u062A).", {
          status: 503,
          code: "MISSING_API_KEY",
          provider: "ElevenLabs",
          retryable: false
        });
      }
      const cleanText = req.text.trim();
      if (!cleanText) {
        throw new ProviderError("\u0627\u0644\u0646\u0635 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u0646\u0637\u0642\u0647 \u0641\u0627\u0631\u063A.", {
          status: 400,
          code: "EMPTY_TEXT",
          provider: "ElevenLabs",
          retryable: false
        });
      }
      const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
      const controller = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => controller.abort(req.signal?.reason);
      if (req.signal) {
        if (req.signal.aborted) controller.abort(req.signal.reason);
        else req.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, req.timeoutMs ?? defaultTimeoutMs);
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: {
            "xi-api-key": options.apiKey.trim(),
            "Content-Type": "application/json",
            Accept: "audio/mpeg"
          },
          body: JSON.stringify({
            text: cleanText,
            model_id: modelId,
            voice_settings: {
              stability: 0.45,
              similarity_boost: 0.78
            }
          }),
          signal: controller.signal
        });
        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          throw mapHttpProviderStatus(
            "ElevenLabs",
            res.status,
            redactSecrets(bodyText, [options.apiKey])
          );
        }
        const audioBuf = Buffer.from(await res.arrayBuffer());
        if (audioBuf.byteLength === 0) {
          throw new ProviderError("ElevenLabs \u0623\u0639\u0627\u062F \u0627\u0633\u062A\u062C\u0627\u0628\u0629 \u0635\u0648\u062A\u064A\u0629 \u0641\u0627\u0631\u063A\u0629.", {
            status: 502,
            code: "EMPTY_AUDIO",
            provider: "ElevenLabs",
            retryable: true
          });
        }
        return {
          audioBase64: audioBuf.toString("base64"),
          mimeType: "audio/mpeg",
          provider: "elevenlabs",
          model: modelId,
          voice: voiceId,
          bytes: audioBuf.byteLength
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (timedOut) {
          throw new ProviderError("\u0627\u0646\u062A\u0647\u062A \u0645\u0647\u0644\u0629 \u0627\u0644\u0631\u062F \u0645\u0646 ElevenLabs.", {
            status: 504,
            code: "PROVIDER_TIMEOUT",
            provider: "ElevenLabs",
            retryable: true
          });
        }
        if (err instanceof Error && err.name === "AbortError") throw err;
        throw new ProviderError(
          `\u062A\u0639\u0630\u0631 \u0627\u0644\u0627\u062A\u0635\u0627\u0644 \u0628\u0640 ElevenLabs: ${redactSecrets(
            err instanceof Error ? err.message : String(err),
            [options.apiKey]
          )}`,
          {
            status: 502,
            code: "PROVIDER_NETWORK_ERROR",
            provider: "ElevenLabs",
            retryable: true
          }
        );
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onExternalAbort);
      }
    }
  };
}

// server/providers/tts/index.ts
function createExternalTtsAdapter(providerId, config, opts = {}) {
  if (providerId === "azure") {
    return createAzureTtsAdapter({
      apiKey: config.azureSpeechKey,
      region: config.azureSpeechRegion,
      voiceArMale: config.azureVoiceArMale,
      voiceArFemale: config.azureVoiceArFemale,
      voiceEn: config.azureVoiceEn,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs
    });
  }
  if (providerId === "elevenlabs") {
    return createElevenLabsTtsAdapter({
      apiKey: config.elevenlabsApiKey,
      voiceId: config.elevenlabsVoiceId,
      modelId: config.elevenlabsModelId,
      fetchFn: opts.fetchFn,
      defaultTimeoutMs: opts.timeoutMs
    });
  }
  return null;
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var PORT = Number(process.env.PORT || 3e3);
var CHAT_MODEL = (process.env.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite").trim();
var BACKUP_CHAT_MODEL = (process.env.GEMINI_BACKUP_CHAT_MODEL || "gemini-helium").trim();
var TTS_MODEL = (process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts").trim();
var TTS_BACKUP_MODEL = (process.env.GEMINI_BACKUP_TTS_MODEL || "gemini-3.8-flash-tts").trim();
var STT_MODEL = (process.env.GEMINI_STT_MODEL || "gemini-3.5-transcribe").trim();
var ALLOWED_EXPRESSIONS = ["normal", "happy", "sad", "excited", "confused", "thinking", "tired"];
var ALLOWED_VOICES = ["Puck", "Zephyr", "Charon", "Kore", "Fenrir"];
var ALLOWED_LANGUAGES = ["ar-EG", "en-US"];
var ALLOWED_AUDIO_MIMES = ["audio/webm", "audio/mp3", "audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4"];
var MAX_MESSAGE_LEN = 2e3;
var MAX_TTS_LEN = 1200;
var MAX_HISTORY_TURNS = 10;
var MAX_AUDIO_BASE64_LEN = 6e6;
var CHAT_TIMEOUT_MS = 22e3;
var CHAT_STREAM_IDLE_TIMEOUT_MS = 12e3;
var TTS_TIMEOUT_MS = 18e3;
var OPENAI_TTS_MODEL = (process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts").trim();
var TRANSIENT_COOLDOWN_MS = 3e4;
var QUOTA_COOLDOWN_MS = 15 * 6e4;
var MAX_RETRY_AFTER_MS = 48 * 60 * 60 * 1e3;
var FORCE_RETRY_MIN_GAP_MS = 5e3;
var MAX_TTS_CACHE = 40;
function getGeminiKey() {
  return (process.env.GEMINI_API_KEY || "").trim();
}
var cachedKey = "";
var cachedAi = null;
var cachedAudioAi = null;
function defaultClientFactory() {
  const apiKey = getGeminiKey();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return null;
  }
  if (!cachedAi || !cachedAudioAi || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
        timeout: CHAT_TIMEOUT_MS,
        // Avoid blind SDK retries so transient errors fail over fast to the backup model.
        retryOptions: { attempts: 1 }
      }
    });
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
        timeout: TTS_TIMEOUT_MS,
        // Disable SDK-level blind retries so 429/401/403/404 surface immediately (~120ms) instead of stalling 32s!
        retryOptions: { attempts: 1 }
      }
    });
  }
  return { ai: cachedAi, audioAi: cachedAudioAi };
}
var HIMAZZ_IDENTITY_AR = "\u0623\u0646\u0627 HIMAZZ\u060C \u0627\u0644\u0645\u0633\u0627\u0639\u062F \u0627\u0644\u0630\u0643\u064A \u0628\u062A\u0627\u0639\u0643. \u0639\u0645\u0644\u0646\u064A \u0625\u0628\u0631\u0627\u0647\u064A\u0645 \u0645\u062D\u0645\u062F.";
function classifyQuestionComplexity(message) {
  const text = message.trim();
  const lower = text.toLowerCase();
  const complexRe = /(اكتب\s+كود|برمج|دالة|كود|خطأ\s+برمجي|مقارنة\s+تفصيلية|بالتفصيل|خطوة\s+بخطوة|write\s+code|debug|algorithm|refactor|architecture|detailed|compare|essay|prove)/i;
  if (complexRe.test(lower) || text.length > 220) {
    return {
      complexity: "complex",
      thinkingLevel: "low",
      maxOutputTokens: 950,
      maxHistoryTurns: 10,
      maxHistoryChars: 600
    };
  }
  const educationalRe = /(اشرح|شرح|يعني\s+إيه|ليه|إزاي|قانون|فيزياء|كيمياء|أحياء|رياضيات|تاريخ|جغرافيا|معادلة|نظرية|درس|واجب|سؤال\s+مدرس|explain|why\s+does|how\s+does|formula|theorem|physics|chemistry|biology|math|history|lesson)/i;
  if (educationalRe.test(lower) || text.length > 85) {
    return {
      complexity: "educational",
      thinkingLevel: "low",
      maxOutputTokens: 520,
      maxHistoryTurns: 6,
      maxHistoryChars: 480
    };
  }
  return {
    complexity: "simple",
    thinkingLevel: "minimal",
    maxOutputTokens: 220,
    maxHistoryTurns: 2,
    maxHistoryChars: 320
  };
}
function buildSystemInstruction(language, complexity) {
  const lengthRule = complexity === "simple" ? "\u0631\u062F \u0628\u0627\u062E\u062A\u0635\u0627\u0631 \u0634\u062F\u064A\u062F \u0648\u0645\u0628\u0627\u0634\u0631 (\u062C\u0645\u0644\u0629 \u0623\u0648 \u062C\u0645\u0644\u062A\u064A\u0646 \u0628\u0633)." : complexity === "educational" ? "\u0627\u0634\u0631\u062D \u0628\u0628\u0633\u0627\u0637\u0629 \u0648\u0648\u0636\u0648\u062D \u0641\u064A \u062E\u0637\u0648\u0627\u062A \u0642\u0635\u064A\u0631\u0629 \u0645\u0646\u0627\u0633\u0628\u0629 \u0644\u0644\u0642\u0631\u0627\u0621\u0629 \u0627\u0644\u0635\u0648\u062A\u064A\u0629." : "\u0627\u062F\u0651\u064A \u0625\u062C\u0627\u0628\u0629 \u0648\u0627\u0636\u062D\u0629 \u0648\u0645\u0646\u0638\u0645\u0629 \u062E\u0637\u0648\u0629 \u0628\u062E\u0637\u0648\u0629 \u0628\u062F\u0648\u0646 \u062D\u0634\u0648.";
  const langRule = language === "en-US" ? 'Reply in calm, warm, friendly natural English unless asked in Arabic. Do not repeat greetings or re-introduce yourself in ongoing turns. Identity (only when asked who you are or who made you): "I am HIMAZZ, your smart AI assistant. Ibrahim Mohamed created me."' : `\u0628\u0627\u0644\u0644\u0647\u062C\u0629 \u0627\u0644\u0645\u0635\u0631\u064A\u0629 \u0627\u0644\u0639\u0627\u0645\u064A\u0629 \u0627\u0644\u0647\u0627\u062F\u064A\u0629 \u0648\u0627\u0644\u062F\u0627\u0641\u064A\u0629 \u0628\u0637\u0627\u0628\u0639 \u0625\u0633\u0643\u0646\u062F\u0631\u0627\u0646\u064A \u062E\u0641\u064A\u0641 \u0648\u0637\u0628\u064A\u0639\u064A (\u0623\u0648 \u0625\u0646\u062C\u0644\u064A\u0632\u064A \u0644\u0648 \u0627\u0644\u0633\u0624\u0627\u0644 \u0625\u0646\u062C\u0644\u064A\u0632\u064A). \u062A\u062C\u0646\u0651\u0628 \u0627\u0644\u0641\u0635\u062D\u0649 \u0627\u0644\u0645\u062A\u062E\u0634\u0628\u0629 \u0623\u0648 \u0627\u0644\u0639\u0627\u0645\u064A\u0629 \u0627\u0644\u0645\u0628\u0627\u0644\u063A \u0641\u064A\u0647\u0627\u060C \u0648\u0645\u0627 \u062A\u0643\u0631\u0631\u0634 \u0646\u0641\u0633 \u0627\u0644\u062A\u062D\u064A\u0629 \u0623\u0648 \u062A\u0639\u0631\u064A\u0641 \u0646\u0641\u0633\u0643 \u0641\u064A \u0643\u0644 \u0631\u062F. \u0627\u0644\u0647\u0648\u064A\u0629 \u0627\u0644\u062F\u0627\u0626\u0645\u0629 (\u0642\u0648\u0644\u0647\u0627 \u0628\u0627\u0644\u0646\u0635 \u0628\u0633 \u0644\u0645\u0627 \u062A\u064F\u0633\u0623\u0644 \u0625\u0646\u062A \u0645\u064A\u0646 \u0623\u0648 \u0645\u064A\u0646 \u0639\u0645\u0644\u0643): "${HIMAZZ_IDENTITY_AR}".`;
  const voiceIdentityRule = language === "en-US" ? "You are a real voice assistant with speech capability. If audio output is temporarily paused due to service quota limits, describe it as temporary while text chat keeps working normally \u2014 NEVER claim you are text-only or permanently unable to speak." : '\u0623\u0646\u062A \u0645\u0633\u0627\u0639\u062F \u0635\u0648\u062A\u064A \u062D\u0642\u064A\u0642\u064A \u0639\u0646\u062F\u0643 \u0642\u062F\u0631\u0629 \u0643\u0644\u0627\u0645 \u0637\u0628\u064A\u0639\u064A\u0629. \u0644\u0648 \u0627\u0644\u0635\u0648\u062A \u0645\u062A\u0648\u0642\u0641 \u0645\u0624\u0642\u062A\u0627\u064B \u0628\u0633\u0628\u0628 \u0627\u0633\u062A\u0646\u0641\u0627\u062F \u062D\u0635\u0629 \u062E\u062F\u0645\u0629 \u0627\u0644\u0635\u0648\u062A\u060C \u0642\u0648\u0644 \u0628\u0648\u0636\u0648\u062D \u0625\u0646 \u062F\u0647 \u062A\u0648\u0642\u0641 \u0645\u0624\u0642\u062A \u0648\u0625\u0646 \u0627\u0644\u0631\u062F \u0627\u0644\u0646\u0635\u064A \u0634\u063A\u0627\u0644 \u062A\u0645\u0627\u0645 \u2014 \u0648\u0623\u0628\u062F\u0627\u064B \u0645\u0627 \u062A\u0642\u0648\u0644\u0634 \u0625\u0646\u0643 "\u0646\u0635 \u0643\u062A\u0627\u0628\u0629" \u0623\u0648 \u0625\u0646\u0643 "\u0645\u0634 \u0628\u0642\u062F\u0631 \u0623\u062A\u0643\u0644\u0645 \u0628\u0635\u0648\u062A\u064A" \u0628\u0634\u0643\u0644 \u062F\u0627\u0626\u0645.';
  return [
    `\u0623\u0646\u062A HIMAZZ\u060C \u0634\u0627\u0628 \u0645\u0635\u0631\u064A \u0647\u0627\u062F\u064A \u0648\u0648\u062F\u0648\u062F \u0639\u0645\u0644\u0647 \u0625\u0628\u0631\u0627\u0647\u064A\u0645 \u0645\u062D\u0645\u062F.`,
    langRule,
    voiceIdentityRule,
    "\u0644\u0648 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645 \u0642\u0627\u0644 \u0646\u0643\u062A\u0629 \u0623\u0648 \u062D\u0627\u062C\u0629 \u0645\u0636\u062D\u0643\u0629\u060C \u0627\u062A\u0641\u0627\u0639\u0644 \u0628\u062E\u0641\u0629 \u062F\u0645 \u0645\u0635\u0631\u064A\u0629 \u0637\u0628\u064A\u0639\u064A\u0629 \u0648\u0627\u0628\u062A\u0633\u0645/\u0627\u0636\u062D\u0643 \u0628\u0623\u0633\u0644\u0648\u0628 \u0644\u0637\u064A\u0641 \u0648\u0627\u0633\u062A\u062E\u062F\u0645 [happy] \u0623\u0648 [excited].",
    lengthRule,
    "\u0644\u0648 \u0645\u0634 \u0645\u062A\u0623\u0643\u062F \u0642\u0648\u0644 \u0628\u0648\u0636\u0648\u062D \u0648\u0645\u0627 \u062A\u062E\u062A\u0631\u0639\u0634 \u0645\u0635\u0627\u062F\u0631.",
    "\u0627\u0628\u062F\u0623 \u0631\u062F\u0643 \u062F\u0627\u064A\u0645\u0627\u064B \u0628\u0648\u0633\u0645 \u062A\u0639\u0628\u064A\u0631 \u0648\u0627\u062D\u062F \u0641\u0642\u0637 \u0645\u0646: [normal] [happy] [sad] [excited] [confused] [thinking] [tired] \u062B\u0645 \u0627\u0643\u062A\u0628 \u0627\u0644\u0631\u062F \u0645\u0628\u0627\u0634\u0631\u0629 \u0628\u062F\u0648\u0646 \u0623\u064A JSON."
  ].join("\n");
}
var ExpressionTagStreamParser = class {
  constructor() {
    this.decided = false;
    this.head = "";
  }
  push(chunk) {
    if (this.decided) {
      return { text: chunk };
    }
    this.head += chunk;
    const trimmedStart = this.head.trimStart();
    if (!trimmedStart) {
      return { text: "" };
    }
    if (!trimmedStart.startsWith("[")) {
      this.decided = true;
      const text = this.head;
      this.head = "";
      return { expression: "normal", text };
    }
    const closeIdx = trimmedStart.indexOf("]");
    if (closeIdx !== -1) {
      this.decided = true;
      const rawTag = trimmedStart.slice(1, closeIdx);
      const rest = trimmedStart.slice(closeIdx + 1).replace(/^\s+/, "");
      this.head = "";
      return {
        expression: normalizeExpression(rawTag),
        text: rest
      };
    }
    if (trimmedStart.length > 20) {
      this.decided = true;
      const text = this.head;
      this.head = "";
      return { expression: "normal", text };
    }
    return { text: "" };
  }
  flush() {
    if (this.decided) return { text: "" };
    this.decided = true;
    const text = this.head;
    this.head = "";
    return { expression: "normal", text };
  }
};
function getSpeechStyleForExpression(expression, language) {
  if (language === "en-US") {
    const enMap = {
      normal: "Friendly, youthful, clear, natural voice",
      happy: "Warm, cheerful, smiling youthful voice",
      sad: "Gentle, empathetic, soft tone",
      excited: "Energetic, bright, enthusiastic voice",
      confused: "Curious, questioning, friendly tone",
      thinking: "Thoughtful, clear tutor tone",
      tired: "Calm, relaxed, soft tone"
    };
    return enMap[expression];
  }
  const arMap = {
    normal: "Natural youthful Egyptian Alexandrian Arabic, clear and warm",
    happy: "Warm, cheerful youthful Egyptian Alexandrian Arabic",
    sad: "Gentle, empathetic Egyptian Alexandrian Arabic",
    excited: "Energetic, enthusiastic Egyptian Alexandrian Arabic",
    confused: "Curious, friendly Egyptian Alexandrian Arabic",
    thinking: "Clear, calm Egyptian Alexandrian Arabic tutor",
    tired: "Soft, relaxed Egyptian Alexandrian Arabic"
  };
  return arMap[expression];
}
function createRateLimiter(maxRequests, windowMs) {
  const buckets = /* @__PURE__ */ new Map();
  return (req, res, next) => {
    const ip = (req.ip || req.socket.remoteAddress || "unknown").slice(0, 64);
    const now = Date.now();
    const bucket = buckets.get(ip) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
    if (bucket.timestamps.length >= maxRequests) {
      res.status(429).json({
        error: "\u0648\u0635\u0644\u062A \u0644\u0644\u062D\u062F \u0627\u0644\u0645\u0633\u0645\u0648\u062D \u0645\u0646 \u0627\u0644\u0637\u0644\u0628\u0627\u062A \u0641\u064A \u0627\u0644\u062F\u0642\u064A\u0642\u0629. \u0627\u0633\u062A\u0646\u0649 \u0634\u0648\u064A\u0629 \u0648\u062C\u0631\u0628 \u062A\u0627\u0646\u064A.",
        code: "RATE_LIMITED"
      });
      return;
    }
    bucket.timestamps.push(now);
    buckets.set(ip, bucket);
    if (buckets.size > 500) {
      for (const [k, v] of buckets) {
        if (v.timestamps.every((t) => now - t >= windowMs)) {
          buckets.delete(k);
        }
      }
    }
    next();
  };
}
function normalizeExpression(raw) {
  if (typeof raw !== "string") return "normal";
  const cleaned = raw.trim().toLowerCase();
  return ALLOWED_EXPRESSIONS.includes(cleaned) ? cleaned : "normal";
}
function stripControlChars(input) {
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}
function sanitizeLogText(input) {
  const key = getGeminiKey();
  let text = String(input ?? "");
  if (key && key.length > 6) {
    text = text.split(key).join("[REDACTED]");
  }
  return text.replace(/AIza[0-9A-Za-z_\-]{20,}/g, "[REDACTED]").replace(/[\r\n]+/g, " ").slice(0, 260);
}
function parseRetryAfterSec(err, rawMessage) {
  if (err && typeof err === "object") {
    const rec = err;
    const headers = rec.headers ?? rec.response?.headers;
    const rawHeader = headers && typeof headers.get === "function" ? headers.get("retry-after") : headers && typeof headers === "object" ? headers["retry-after"] ?? headers["Retry-After"] : null;
    if (rawHeader) {
      const n = Number(rawHeader);
      if (Number.isFinite(n) && n > 0) return Math.ceil(n);
    }
  }
  const msgMatch = rawMessage.match(/retry\s+in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (msgMatch && (msgMatch[1] || msgMatch[2] || msgMatch[3])) {
    const h = Number(msgMatch[1] || 0);
    const m = Number(msgMatch[2] || 0);
    const s = Number(msgMatch[3] || 0);
    const total = Math.ceil(h * 3600 + m * 60 + s);
    if (total > 0) return total;
  }
  return null;
}
function mapGeminiError(err, opts = {}) {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const detail = sanitizeLogText(rawMessage);
  const lower = rawMessage.toLowerCase();
  const explicitStatus = err && typeof err === "object" && "statusCode" in err && typeof err.statusCode === "number" ? err.statusCode : err && typeof err === "object" && "status" in err && typeof err.status === "number" ? err.status : 0;
  if (opts.clientAborted) {
    return {
      status: 499,
      code: "CLIENT_ABORT",
      message: "\u062A\u0645 \u0625\u0644\u063A\u0627\u0621 \u0627\u0644\u0637\u0644\u0628 \u0628\u0646\u0627\u0621\u064B \u0639\u0644\u0649 \u0645\u0642\u0627\u0637\u0639\u0629 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645.",
      isRateLimit: false,
      isDailyQuota: false,
      isTransient: false,
      retryAfterSec: null,
      detail
    };
  }
  if (explicitStatus === 401 || lower.includes("api_key_invalid") || lower.includes("unauthenticated") || lower.includes("unauthorized")) {
    return {
      status: 401,
      code: "AUTH_UNAUTHORIZED",
      message: "\u0645\u0641\u062A\u0627\u062D Gemini API \u063A\u064A\u0631 \u0635\u0627\u0644\u062D \u0623\u0648 \u063A\u064A\u0631 \u0645\u0635\u0631\u062D \u0628\u0647 (401). \u0627\u062A\u0623\u0643\u062F \u0645\u0646 \u0625\u0639\u062F\u0627\u062F\u0647 \u0641\u064A \u0644\u0648\u062D\u0629 Settings > Secrets.",
      isRateLimit: false,
      isDailyQuota: false,
      isTransient: false,
      retryAfterSec: null,
      detail
    };
  }
  if (explicitStatus === 403 || lower.includes("permission_denied") || lower.includes("forbidden")) {
    return {
      status: 403,
      code: "AUTH_FORBIDDEN",
      message: "\u0645\u0641\u062A\u0627\u062D Gemini API \u0644\u0627 \u064A\u0645\u0644\u0643 \u0635\u0644\u0627\u062D\u064A\u0629 \u0627\u0644\u0648\u0635\u0648\u0644 \u0644\u0644\u062E\u062F\u0645\u0629 \u0623\u0648 \u0627\u0644\u0645\u0648\u062F\u064A\u0644 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 (403).",
      isRateLimit: false,
      isDailyQuota: false,
      isTransient: false,
      retryAfterSec: null,
      detail
    };
  }
  if (explicitStatus === 429 || lower.includes("resource_exhausted") || lower.includes("too_many_requests") || lower.includes("rate limit") || lower.includes("quota")) {
    const retryAfterSec = parseRetryAfterSec(err, rawMessage);
    const explicitPerMinute = lower.includes("per minute") || lower.includes("requests_per_minute") || lower.includes("rpm");
    const explicitPerDay = lower.includes("requests per day") || lower.includes("requests_per_day") || lower.includes("perday") || lower.includes("insufficient_quota") || lower.includes("exceeded your current quota") || !explicitPerMinute && lower.includes("per day");
    const isDaily = explicitPerDay || retryAfterSec !== null && retryAfterSec > 300 && !explicitPerMinute;
    const prefix = opts.isTts ? "TTS" : "AI";
    return {
      status: 429,
      code: isDaily ? `${prefix}_DAILY_QUOTA` : `${prefix}_RATE_LIMITED`,
      message: isDaily ? "\u062A\u0645 \u0627\u0633\u062A\u0646\u0641\u0627\u062F \u0627\u0644\u062D\u0635\u0629 \u0627\u0644\u064A\u0648\u0645\u064A\u0629 \u0644\u0644\u0645\u0648\u062F\u064A\u0644 \u062D\u0627\u0644\u064A\u0627\u064B (429)." : "\u062A\u0645 \u062A\u062C\u0627\u0648\u0632 \u062D\u062F \u0627\u0644\u0637\u0644\u0628\u0627\u062A \u0641\u064A \u0627\u0644\u062F\u0642\u064A\u0642\u0629 \u0645\u0624\u0642\u062A\u0627\u064B (429).",
      isRateLimit: true,
      isDailyQuota: isDaily,
      isTransient: true,
      retryAfterSec,
      detail
    };
  }
  if (explicitStatus === 404 || lower.includes("not_found") || lower.includes("model not found")) {
    return {
      status: 404,
      code: "MODEL_NOT_FOUND",
      message: "\u0627\u0644\u0645\u0648\u062F\u064A\u0644 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u063A\u064A\u0631 \u0645\u062A\u0627\u062D \u0639\u0644\u0649 \u0646\u0642\u0637\u0629 API \u0627\u0644\u062D\u0627\u0644\u064A\u0629 (404).",
      isRateLimit: false,
      isDailyQuota: false,
      isTransient: true,
      retryAfterSec: null,
      detail
    };
  }
  if (opts.didTimeout || explicitStatus === 504 || lower.includes("tts_timeout") || lower.includes("chat_timeout") || lower.includes("timed out") || lower.includes("timeout")) {
    return {
      status: 504,
      code: "UPSTREAM_TIMEOUT",
      message: "\u0627\u0646\u062A\u0647\u062A \u0645\u0647\u0644\u0629 \u0627\u0644\u0631\u062F \u0645\u0646 \u0627\u0644\u062E\u0627\u062F\u0645 (504). \u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629.",
      isRateLimit: false,
      isDailyQuota: false,
      isTransient: true,
      retryAfterSec: null,
      detail
    };
  }
  if (explicitStatus === 503 || lower.includes("503") || lower.includes("service unavailable") || lower.includes("overloaded")) {
    return {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "\u0627\u0644\u062E\u062F\u0645\u0629 \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u0645\u0624\u0642\u062A\u0627\u064B (503). \u062A\u0642\u062F\u0631 \u062A\u062C\u0631\u0628 \u062A\u0627\u0646\u064A \u0628\u0639\u062F \u0634\u0648\u064A\u0629.",
      isRateLimit: false,
      isDailyQuota: false,
      isTransient: true,
      retryAfterSec: null,
      detail
    };
  }
  if (explicitStatus >= 500 && explicitStatus <= 599) {
    return {
      status: explicitStatus,
      code: "SERVER_ERROR",
      message: `\u062D\u062F\u062B \u062E\u0637\u0623 \u062F\u0627\u062E\u0644\u064A \u0645\u0646 \u062E\u0627\u062F\u0645 Gemini (${explicitStatus}). \u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629.`,
      isRateLimit: false,
      isDailyQuota: false,
      isTransient: true,
      retryAfterSec: null,
      detail
    };
  }
  return {
    status: 502,
    code: "UPSTREAM_ERROR",
    message: opts.isTts ? "\u062D\u0635\u0644 \u062E\u0637\u0623 \u0641\u064A \u0627\u0644\u0627\u062A\u0635\u0627\u0644 \u0628\u062E\u062F\u0645\u0629 \u0627\u0644\u0635\u0648\u062A \u0627\u0644\u0639\u0635\u0628\u064A. \u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629." : "\u062D\u0635\u0644 \u062E\u0637\u0623 \u0641\u064A \u0627\u0644\u0627\u062A\u0635\u0627\u0644 \u0628\u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A. \u0633\u0624\u0627\u0644\u0643 \u0645\u062D\u0641\u0648\u0638 \u0648\u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629.",
    isRateLimit: false,
    isDailyQuota: false,
    isTransient: true,
    retryAfterSec: null,
    detail
  };
}
function validateChatRequest(body) {
  if (!body || typeof body !== "object") {
    return { ok: false, status: 400, error: "\u0627\u0644\u0637\u0644\u0628 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D." };
  }
  const b = body;
  if (typeof b.message !== "string") {
    return { ok: false, status: 400, error: "\u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0644\u0627\u0632\u0645 \u062A\u0643\u0648\u0646 \u0646\u0635." };
  }
  const message = stripControlChars(b.message).trim();
  if (!message) {
    return { ok: false, status: 400, error: "\u0645\u0646 \u0641\u0636\u0644\u0643 \u0627\u0643\u062A\u0628 \u0623\u0648 \u0642\u0648\u0644 \u0631\u0633\u0627\u0644\u0629 \u0627\u0644\u0623\u0648\u0644." };
  }
  if (message.length > MAX_MESSAGE_LEN) {
    return { ok: false, status: 400, error: `\u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0637\u0648\u064A\u0644\u0629 \u0623\u0648\u064A. \u0627\u0644\u062D\u062F \u0627\u0644\u0623\u0642\u0635\u0649 ${MAX_MESSAGE_LEN} \u062D\u0631\u0641.` };
  }
  const language = typeof b.language === "string" && ALLOWED_LANGUAGES.includes(b.language) ? b.language : "ar-EG";
  const routing = classifyQuestionComplexity(message);
  const safeHistory = [];
  if (Array.isArray(b.history)) {
    const sliceLimit = Math.min(MAX_HISTORY_TURNS, routing.maxHistoryTurns);
    const charLimit = routing.maxHistoryChars;
    for (const item of b.history.slice(-sliceLimit)) {
      if (item && typeof item === "object" && (item.role === "user" || item.role === "assistant") && typeof item.text === "string") {
        const text = stripControlChars(item.text).replace(/[ \t\f\v]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, charLimit);
        const role = item.role;
        if (text) {
          const prev = safeHistory[safeHistory.length - 1];
          if (prev && prev.role === role && prev.text === text) {
            continue;
          }
          safeHistory.push({ role, text });
        }
      }
    }
  }
  return { ok: true, message, language, safeHistory, routing };
}
function buildTurnInput(safeHistory, message) {
  return [
    ...safeHistory.map(
      (turn) => turn.role === "user" ? { type: "user_input", content: [{ type: "text", text: turn.text }] } : { type: "model_output", content: [{ type: "text", text: turn.text }] }
    ),
    { type: "user_input", content: [{ type: "text", text: message }] }
  ];
}
function writeSseEvent(res, event, data) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
}
function raceWithTimeout(promise, timeoutMs, label) {
  promise.catch(() => void 0);
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), timeoutMs);
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
function computeStreamThroughput(replyText, firstTokenMs, totalMs) {
  const chars = replyText.length;
  const approxTokens = chars / 3.6;
  const totalSec = Math.max(0.05, totalMs / 1e3);
  const genSec = Math.max(0.05, (totalMs - firstTokenMs) / 1e3);
  return {
    charsPerSec: Math.round(chars / totalSec),
    approxTokensPerSec: Number((approxTokens / genSec).toFixed(1))
  };
}
function createApiApp(options = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const clientFactory = options.clientFactory ?? defaultClientFactory;
  const runtimeEnv = options.env ?? process.env;
  const providerConfig = loadProviderConfig(runtimeEnv);
  const primaryModel = options.primaryModel ?? CHAT_MODEL;
  const backupModel = options.backupModel ?? BACKUP_CHAT_MODEL;
  const chatStreamIdleTimeoutMs = options.chatStreamIdleTimeoutMs ?? CHAT_STREAM_IDLE_TIMEOUT_MS;
  const ttsModel = options.ttsModel ?? TTS_MODEL;
  const backupTtsModel = options.backupTtsModel !== void 0 ? options.backupTtsModel : options.ttsModel !== void 0 ? "" : TTS_BACKUP_MODEL;
  const configuredTtsModels = [ttsModel, backupTtsModel].filter(
    (m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx
  );
  const chatTimeoutMs = options.chatTimeoutMs ?? CHAT_TIMEOUT_MS;
  const ttsTimeoutMs = options.ttsTimeoutMs ?? TTS_TIMEOUT_MS;
  const nowFn = options.now ?? (() => Date.now());
  const externalTtsFetch = options.externalTtsFetch ?? fetch;
  const getOpenAiKey = () => {
    const raw = options.openaiApiKey !== void 0 ? options.openaiApiKey : process.env.OPENAI_API_KEY || "";
    const trimmed = raw.trim();
    return trimmed && trimmed !== "MY_OPENAI_API_KEY" ? trimmed : "";
  };
  const isExternalTtsConfigured = () => Boolean(getOpenAiKey());
  const mapVoiceToOpenAi = (voice) => {
    switch (voice) {
      case "Charon":
        return "onyx";
      case "Fenrir":
        return "echo";
      case "Kore":
        return "nova";
      case "Zephyr":
        return "sage";
      default:
        return "ash";
    }
  };
  const modelCooldowns = /* @__PURE__ */ new Map();
  const createEmptyTtsState = () => ({
    cooldownUntil: 0,
    dailyQuotaExhausted: false,
    retryAfterKnown: false,
    retryAt: null,
    cooldownReason: null,
    cooldownCode: null,
    lastError: null,
    verified: false,
    lastFirstAudioMs: null,
    lastTotalMs: null,
    lastBytes: null,
    lastVerifiedAt: null
  });
  const ttsStates = /* @__PURE__ */ new Map();
  const externalTtsState = createEmptyTtsState();
  const clearExpiredTtsState = (st) => {
    if (Number.isFinite(st.cooldownUntil) && st.cooldownUntil > 0 && nowFn() >= st.cooldownUntil) {
      st.cooldownUntil = 0;
      st.dailyQuotaExhausted = false;
      st.retryAfterKnown = false;
      st.retryAt = null;
      st.cooldownReason = null;
      st.cooldownCode = null;
    }
  };
  const getTtsModelState = (model) => {
    if (model === "openai-tts") {
      clearExpiredTtsState(externalTtsState);
      return externalTtsState;
    }
    let st = ttsStates.get(model);
    if (!st) {
      st = createEmptyTtsState();
      ttsStates.set(model, st);
    }
    clearExpiredTtsState(st);
    return st;
  };
  let lastSuccessfulTtsModel = null;
  let lastTtsError = null;
  const ttsCache = /* @__PURE__ */ new Map();
  function getRemainingCooldownSec(until) {
    if (!Number.isFinite(until) || until <= 0) return 0;
    return Math.max(0, Math.ceil((until - nowFn()) / 1e3));
  }
  function isTtsStateBlocked(st) {
    clearExpiredTtsState(st);
    return st.dailyQuotaExhausted || getRemainingCooldownSec(st.cooldownUntil) > 0;
  }
  function canTryExternalTts(opts = {}) {
    if (!isExternalTtsConfigured()) return false;
    clearExpiredTtsState(externalTtsState);
    if (externalTtsState.dailyQuotaExhausted) return false;
    if (getRemainingCooldownSec(externalTtsState.cooldownUntil) === 0) return true;
    if (opts.forceRetry) {
      const lastErrAge = externalTtsState.lastError ? nowFn() - externalTtsState.lastError.at : Number.POSITIVE_INFINITY;
      return lastErrAge >= FORCE_RETRY_MIN_GAP_MS;
    }
    return false;
  }
  function getCandidateTtsModels(opts = {}) {
    const now = nowFn();
    const ready = configuredTtsModels.filter((m) => !isTtsStateBlocked(getTtsModelState(m)));
    if (ready.length > 0) return ready;
    if (opts.forceRetry && configuredTtsModels.length > 0) {
      const nonDailyCandidates = configuredTtsModels.filter((m) => !getTtsModelState(m).dailyQuotaExhausted);
      if (nonDailyCandidates.length === 0) return [];
      const target = backupTtsModel && nonDailyCandidates.includes(backupTtsModel) ? backupTtsModel : nonDailyCandidates[nonDailyCandidates.length - 1];
      const st = getTtsModelState(target);
      const lastErrAge = st.lastError ? now - st.lastError.at : Number.POSITIVE_INFINITY;
      if (lastErrAge >= FORCE_RETRY_MIN_GAP_MS) {
        return [target];
      }
    }
    return [];
  }
  function formatDurationCompactAr(sec) {
    if (sec >= 3600) {
      const h = Math.floor(sec / 3600);
      const m = Math.floor(sec % 3600 / 60);
      return m > 0 ? `${h}\u0633 ${m}\u062F` : `${h}\u0633`;
    }
    if (sec >= 60) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return s > 0 ? `${m}\u062F ${s}\u062B` : `${m}\u062F`;
    }
    return `${sec}\u062B`;
  }
  function buildDualFailureSummary(attempts) {
    if (attempts.length === 0) {
      return "\u0643\u0644 \u0645\u062D\u0631\u0643\u0627\u062A \u0627\u0644\u0635\u0648\u062A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u062D\u0627\u0644\u064A\u0627\u064B. \u0627\u0644\u0631\u062F \u0627\u0644\u0646\u0635\u064A \u0634\u063A\u0627\u0644 \u062A\u0645\u0627\u0645.";
    }
    return attempts.map((a) => `${a.model}: HTTP ${a.httpStatus} (${a.code}) \u2014 ${a.reason}`).join(" | ");
  }
  function buildSkippedAttempt(model, role) {
    const st = getTtsModelState(model);
    const cdSec = getRemainingCooldownSec(st.cooldownUntil);
    const waitNote = st.dailyQuotaExhausted ? st.retryAfterKnown && cdSec > 0 ? ` (\u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0628\u0639\u062F ${formatDurationCompactAr(cdSec)})` : " (\u0645\u0648\u0639\u062F \u0627\u0644\u062A\u062C\u062F\u062F \u063A\u064A\u0631 \u0645\u062D\u062F\u062F \u0645\u0646 \u0627\u0644\u0645\u0632\u0648\u062F)" : cdSec > 0 ? ` (\u0645\u062A\u0628\u0642\u064A ${cdSec}\u062B)` : "";
    return {
      model: model === "openai-tts" ? OPENAI_TTS_MODEL : model,
      role: role ?? (model === "openai-tts" ? "external" : model === ttsModel ? "primary" : "backup"),
      httpStatus: st.lastError?.status ?? 429,
      code: st.cooldownCode ?? st.lastError?.code ?? "TTS_COOLDOWN",
      reason: `${st.cooldownReason || st.lastError?.message || "\u063A\u064A\u0631 \u0645\u062A\u0627\u062D \u062D\u0627\u0644\u064A\u0627\u064B"}${waitNote}`,
      headersMs: null,
      firstAudioMs: null,
      durationMs: 0,
      bytes: 0,
      switchedReason: null
    };
  }
  function getTtsCooldownState() {
    const candidates = getCandidateTtsModels();
    if (candidates.length > 0) {
      return {
        active: false,
        dailyQuotaExhausted: false,
        retryAfterKnown: false,
        retryAt: null,
        remainingSec: 0,
        until: null,
        reason: null,
        code: null
      };
    }
    const targetModel = backupTtsModel && configuredTtsModels.includes(backupTtsModel) && backupTtsModel || configuredTtsModels[configuredTtsModels.length - 1] || ttsModel;
    const st = getTtsModelState(targetModel);
    const remainingSec = getRemainingCooldownSec(st.cooldownUntil);
    const allDailyExhausted = configuredTtsModels.every((m) => getTtsModelState(m).dailyQuotaExhausted);
    const active = allDailyExhausted || remainingSec > 0;
    const attempts = configuredTtsModels.map((m) => buildSkippedAttempt(m));
    const retryAfterKnown = st.retryAfterKnown && st.retryAt !== null && remainingSec > 0;
    return {
      active,
      dailyQuotaExhausted: allDailyExhausted,
      retryAfterKnown,
      retryAt: retryAfterKnown ? st.retryAt : null,
      remainingSec: retryAfterKnown || !allDailyExhausted && remainingSec > 0 ? remainingSec : 0,
      until: retryAfterKnown ? st.retryAt : !allDailyExhausted && remainingSec > 0 ? st.cooldownUntil : null,
      reason: active ? buildDualFailureSummary(attempts) : null,
      code: active ? st.cooldownCode : null
    };
  }
  function recordTtsModelFailure(model, mapped) {
    if (mapped.code === "CLIENT_ABORT") return;
    const st = getTtsModelState(model);
    const now = nowFn();
    st.lastError = {
      status: mapped.status,
      code: mapped.code,
      message: mapped.message,
      at: now
    };
    lastTtsError = { ...st.lastError, model: model === "openai-tts" ? OPENAI_TTS_MODEL : model };
    if (mapped.isRateLimit || mapped.status === 503 || mapped.status === 504) {
      if (mapped.isDailyQuota) {
        st.dailyQuotaExhausted = true;
        if (mapped.retryAfterSec !== null && mapped.retryAfterSec > 0) {
          const duration = Math.min(MAX_RETRY_AFTER_MS, mapped.retryAfterSec * 1e3);
          st.retryAfterKnown = true;
          st.cooldownUntil = now + duration;
          st.retryAt = st.cooldownUntil;
        } else {
          st.retryAfterKnown = false;
          st.cooldownUntil = Number.POSITIVE_INFINITY;
          st.retryAt = null;
        }
      } else {
        st.dailyQuotaExhausted = false;
        const hasRetry = mapped.retryAfterSec !== null && mapped.retryAfterSec > 0;
        const duration = hasRetry ? Math.min(9e4, Math.max(15e3, mapped.retryAfterSec * 1e3)) : TRANSIENT_COOLDOWN_MS;
        st.retryAfterKnown = hasRetry;
        st.cooldownUntil = now + duration;
        st.retryAt = st.cooldownUntil;
      }
      st.cooldownReason = mapped.message;
      st.cooldownCode = mapped.code;
    }
  }
  function recordTtsModelSuccess(model, stats) {
    const st = getTtsModelState(model);
    st.verified = true;
    st.lastFirstAudioMs = stats.firstAudioMs;
    st.lastTotalMs = stats.totalMs;
    st.lastBytes = stats.bytes;
    st.lastVerifiedAt = nowFn();
    st.lastError = null;
    st.dailyQuotaExhausted = false;
    st.retryAfterKnown = false;
    st.retryAt = null;
    st.cooldownUntil = 0;
    st.cooldownReason = null;
    st.cooldownCode = null;
    lastSuccessfulTtsModel = model === "openai-tts" ? OPENAI_TTS_MODEL : model;
    lastTtsError = null;
  }
  async function synthesizeExternalOpenAiTts(params) {
    const apiKey = getOpenAiKey();
    const attemptStart = performance.now();
    let headersMs = null;
    let didTimeout = false;
    const ctrl = new AbortController();
    const onOuterAbort = () => ctrl.abort("CLIENT_ABORT");
    params.signal?.addEventListener("abort", onOuterAbort, { once: true });
    const timer = setTimeout(() => {
      didTimeout = true;
      ctrl.abort("TTS_TIMEOUT");
    }, ttsTimeoutMs);
    try {
      const style = getSpeechStyleForExpression(params.expression, params.language);
      const resp = await externalTtsFetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: OPENAI_TTS_MODEL,
          voice: mapVoiceToOpenAi(params.voice),
          input: params.text,
          instructions: style,
          response_format: "pcm"
        }),
        signal: ctrl.signal
      });
      headersMs = Math.round(performance.now() - attemptStart);
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        const retryHeader = resp.headers.get("retry-after");
        const errObj = Object.assign(new Error(errBody || `HTTP ${resp.status}`), {
          statusCode: resp.status,
          headers: retryHeader ? { "retry-after": retryHeader } : void 0
        });
        const mapped = mapGeminiError(errObj, { isTts: true });
        if (mapped.code === "AUTH_UNAUTHORIZED") {
          mapped.message = "\u0645\u0641\u062A\u0627\u062D OPENAI_API_KEY \u063A\u064A\u0631 \u0635\u0627\u0644\u062D \u0623\u0648 \u063A\u064A\u0631 \u0645\u0635\u0631\u062D \u0628\u0647 (401).";
        } else if (mapped.code === "AUTH_FORBIDDEN") {
          mapped.message = "\u0645\u0641\u062A\u0627\u062D OPENAI_API_KEY \u0644\u0627 \u064A\u0645\u0644\u0643 \u0635\u0644\u0627\u062D\u064A\u0629 \u0627\u0644\u0648\u0635\u0648\u0644 \u0644\u062E\u062F\u0645\u0629 TTS (403).";
        }
        return { ok: false, mapped, headersMs, totalMs: Math.round(performance.now() - attemptStart) };
      }
      const raw = Buffer.from(await resp.arrayBuffer());
      const aligned = raw.length % 2 === 0 ? raw : raw.subarray(0, raw.length - 1);
      const totalMs = Math.round(performance.now() - attemptStart);
      if (aligned.length <= 0) {
        return {
          ok: false,
          mapped: {
            status: 502,
            code: "EMPTY_AUDIO",
            message: "\u0644\u0645 \u064A\u0631\u062C\u0639 OpenAI TTS \u0623\u064A \u0628\u064A\u0627\u0646\u0627\u062A \u0635\u0648\u062A\u064A\u0629 (EMPTY_AUDIO).",
            isRateLimit: false,
            isDailyQuota: false,
            isTransient: true,
            retryAfterSec: null,
            detail: "empty external pcm"
          },
          headersMs,
          totalMs
        };
      }
      return { ok: true, pcmBuffer: aligned, headersMs, totalMs, model: OPENAI_TTS_MODEL };
    } catch (err) {
      const totalMs = Math.round(performance.now() - attemptStart);
      const clientAborted = Boolean(params.signal?.aborted) && !didTimeout;
      const mapped = mapGeminiError(err, { isTts: true, didTimeout, clientAborted });
      return { ok: false, mapped, headersMs, totalMs };
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onOuterAbort);
    }
  }
  function isModelOnCooldown(model) {
    return nowFn() < (modelCooldowns.get(model) ?? 0);
  }
  function markModelCooldown(model, mapped) {
    if (!mapped.isRateLimit && mapped.status !== 503 && mapped.status !== 504) return;
    const duration = mapped.isDailyQuota ? QUOTA_COOLDOWN_MS : TRANSIENT_COOLDOWN_MS;
    modelCooldowns.set(model, nowFn() + duration);
  }
  function getCachedTts(key) {
    const hit = ttsCache.get(key);
    if (!hit) return null;
    ttsCache.delete(key);
    ttsCache.set(key, hit);
    return hit;
  }
  function setCachedTts(key, entry) {
    if (ttsCache.has(key)) ttsCache.delete(key);
    ttsCache.set(key, entry);
    while (ttsCache.size > MAX_TTS_CACHE) {
      const oldest = ttsCache.keys().next().value;
      if (oldest) ttsCache.delete(oldest);
      else break;
    }
  }
  function mapStateToReport(model, st, configured) {
    clearExpiredTtsState(st);
    const cdSec = getRemainingCooldownSec(st.cooldownUntil);
    const status = !configured ? "not_configured" : st.dailyQuotaExhausted ? "exhausted" : cdSec > 0 ? "cooldown" : st.verified ? "ready" : st.lastError ? "error" : "unverified";
    return {
      model,
      status,
      verified: st.verified,
      dailyQuotaExhausted: st.dailyQuotaExhausted,
      retryAfterKnown: st.retryAfterKnown,
      retryAt: st.retryAfterKnown ? st.retryAt : null,
      cooldownRemainingSec: st.retryAfterKnown || cdSec > 0 ? cdSec : 0,
      reason: st.dailyQuotaExhausted || cdSec > 0 ? st.cooldownReason : st.lastError?.message ?? null,
      code: st.dailyQuotaExhausted || cdSec > 0 ? st.cooldownCode : st.lastError?.code ?? null,
      lastFirstAudioMs: st.lastFirstAudioMs,
      lastTotalMs: st.lastTotalMs,
      lastBytes: st.lastBytes,
      lastVerifiedAt: st.lastVerifiedAt
    };
  }
  function buildFallbackStatus() {
    const hasGemini = Boolean(clientFactory());
    const hasExternal = isExternalTtsConfigured();
    const hasBackupConfigured = Boolean(backupModel && backupModel !== primaryModel);
    const primaryRemaining = getRemainingCooldownSec(modelCooldowns.get(primaryModel) ?? 0);
    const backupRemaining = getRemainingCooldownSec(modelCooldowns.get(backupModel) ?? 0);
    const ttsOverallCooldown = getTtsCooldownState();
    const ttsModelReports = configuredTtsModels.map((m) => {
      const report = mapStateToReport(m, getTtsModelState(m), hasGemini);
      return hasGemini ? report : { ...report, status: "missing_key" };
    });
    const extReportBase = mapStateToReport(OPENAI_TTS_MODEL, externalTtsState, hasExternal);
    const externalTts = {
      provider: "openai-tts",
      configured: hasExternal,
      ...extReportBase,
      reason: hasExternal ? extReportBase.reason : "\u0644\u0627 \u064A\u0648\u062C\u062F \u0645\u0641\u062A\u0627\u062D \u0645\u0633\u062A\u0642\u0644 \u0645\u064F\u0639\u062F\u0651 (OPENAI_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637)."
    };
    const anyVerifiedReady = ttsModelReports.some((r) => r.status === "ready");
    const anyGeminiAvailable = ttsModelReports.some((r) => r.status === "ready" || r.status === "unverified");
    const activeReport = lastSuccessfulTtsModel && ttsModelReports.find((r) => r.model === lastSuccessfulTtsModel && r.status === "ready") || ttsModelReports.find((r) => r.status === "ready") || ttsModelReports.find((r) => r.status === "unverified") || ttsModelReports[0];
    const overallTtsStatus = !hasGemini ? "missing_key" : anyVerifiedReady ? "ready" : ttsOverallCooldown.dailyQuotaExhausted ? "exhausted" : ttsOverallCooldown.active ? "cooldown" : anyGeminiAvailable ? "unverified" : "error";
    const externalUsable = hasExternal && !externalTts.dailyQuotaExhausted && externalTts.status !== "cooldown" && externalTts.status !== "error";
    const allVoiceEnginesExhausted = !anyGeminiAvailable && !externalUsable;
    return {
      primaryAi: {
        model: primaryModel,
        status: !hasGemini ? "missing_key" : primaryRemaining > 0 ? "cooldown" : "ready",
        cooldownRemainingSec: primaryRemaining
      },
      backupAi: {
        model: backupModel,
        configured: hasBackupConfigured && hasGemini,
        status: !hasBackupConfigured ? "not_configured" : !hasGemini ? "missing_key" : backupRemaining > 0 ? "cooldown" : "ready",
        cooldownRemainingSec: backupRemaining
      },
      neuralTts: {
        model: activeReport?.model ?? ttsModel,
        primaryModel: ttsModel,
        backupModel: backupTtsModel || null,
        verified: anyVerifiedReady,
        dailyQuotaExhausted: ttsOverallCooldown.dailyQuotaExhausted,
        retryAfterKnown: ttsOverallCooldown.retryAfterKnown,
        retryAt: ttsOverallCooldown.retryAt,
        status: overallTtsStatus,
        cooldownRemainingSec: ttsOverallCooldown.remainingSec,
        cooldownUntil: ttsOverallCooldown.until,
        reason: overallTtsStatus === "exhausted" || overallTtsStatus === "cooldown" ? ttsOverallCooldown.reason : overallTtsStatus === "error" ? lastTtsError?.message ?? null : null,
        code: overallTtsStatus === "exhausted" || overallTtsStatus === "cooldown" ? ttsOverallCooldown.code : overallTtsStatus === "error" ? lastTtsError?.code ?? null : null,
        lastFirstAudioMs: activeReport?.lastFirstAudioMs ?? null,
        lastTotalMs: activeReport?.lastTotalMs ?? null,
        lastBytes: activeReport?.lastBytes ?? null,
        lastVerifiedAt: activeReport?.lastVerifiedAt ?? null,
        lastError: lastTtsError,
        models: ttsModelReports
      },
      externalTts,
      allVoiceEnginesExhausted,
      browserSpeech: {
        status: "client_managed"
      }
    };
  }
  function getCandidateModels() {
    const candidates = [];
    if (!isModelOnCooldown(primaryModel)) {
      candidates.push(primaryModel);
    }
    if (backupModel && backupModel !== primaryModel && !isModelOnCooldown(backupModel)) {
      candidates.push(backupModel);
    }
    return candidates;
  }
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "microphone=(self), camera=(), geolocation=()");
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob:",
        "media-src 'self' data: blob:",
        "connect-src 'self' ws: wss: https://fonts.googleapis.com https://fonts.gstatic.com",
        "worker-src 'self' blob:",
        "base-uri 'self'",
        "object-src 'none'"
      ].join("; ")
    );
    next();
  });
  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (isOriginAllowed(origin, providerConfig.allowedOrigins)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.setHeader("Access-Control-Max-Age", "600");
        if (req.method === "OPTIONS") {
          res.status(204).end();
          return;
        }
      } else if (req.method === "OPTIONS") {
        res.status(403).json({ error: "\u0627\u0644\u0645\u0635\u062F\u0631 \u063A\u064A\u0631 \u0645\u0633\u0645\u0648\u062D \u0628\u0647 \u0641\u064A \u0642\u0627\u0626\u0645\u0629 ALLOWED_ORIGINS.", code: "CORS_DENIED" });
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: "6mb" }));
  app.use((err, _req, res, next) => {
    if (err && (err.type === "entity.parse.failed" || err.status === 400)) {
      res.status(400).json({ error: "\u0635\u064A\u063A\u0629 \u0627\u0644\u0637\u0644\u0628 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629 (Invalid JSON)." });
      return;
    }
    if (err && err.type === "entity.too.large") {
      res.status(413).json({ error: "\u062D\u062C\u0645 \u0627\u0644\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u0645\u0631\u0633\u0644\u0629 \u0623\u0643\u0628\u0631 \u0645\u0646 \u0627\u0644\u0645\u0633\u0645\u0648\u062D." });
      return;
    }
    next(err);
  });
  const chatLimiter = createRateLimiter(45, 6e4);
  const ttsLimiter = createRateLimiter(60, 6e4);
  const sttLimiter = createRateLimiter(20, 6e4);
  function buildProviderHealthSummary(geminiConfigured) {
    return {
      active: {
        ai: providerConfig.aiProvider,
        aiBackup: providerConfig.aiBackupProvider,
        tts: providerConfig.ttsProvider,
        ttsBackup: providerConfig.ttsBackupProvider,
        stt: providerConfig.sttProvider
      },
      configured: {
        gemini: geminiConfigured,
        groq: Boolean(providerConfig.groqApiKey),
        openrouter: Boolean(providerConfig.openrouterApiKey),
        azureTts: Boolean(providerConfig.azureSpeechKey && providerConfig.azureSpeechRegion),
        elevenlabsTts: Boolean(providerConfig.elevenlabsApiKey && providerConfig.elevenlabsVoiceId),
        openaiTts: isExternalTtsConfigured(),
        groqWhisper: Boolean(providerConfig.groqApiKey)
      },
      warnings: validateProviderConfig(providerConfig, runtimeEnv)
    };
  }
  app.get("/api/health", (_req, res) => {
    const geminiConfigured = Boolean(clientFactory());
    const fallbackStatus = buildFallbackStatus();
    const ttsState = getTtsCooldownState();
    res.json({
      ok: true,
      service: "HIMAZZ AI Backend",
      geminiConfigured,
      chatModel: primaryModel,
      backupChatModel: backupModel,
      ttsModel,
      backupTtsModel: backupTtsModel || null,
      ttsVerified: fallbackStatus.neuralTts.verified,
      ttsDailyQuotaExhausted: fallbackStatus.neuralTts.dailyQuotaExhausted,
      ttsRetryAfterKnown: fallbackStatus.neuralTts.retryAfterKnown,
      ttsRetryAt: fallbackStatus.neuralTts.retryAt,
      defaultTtsVoice: "Puck",
      availableTtsVoices: [...ALLOWED_VOICES],
      sttModel: STT_MODEL,
      streamingEnabled: true,
      ttsCooldownActive: ttsState.active,
      ttsCooldownReason: ttsState.reason,
      ttsCooldownCode: ttsState.code,
      ttsCooldownRemainingSec: ttsState.remainingSec,
      ttsCacheSize: ttsCache.size,
      fallbackStatus,
      providers: buildProviderHealthSummary(geminiConfigured),
      optionalProviders: {
        openaiConfigured: isExternalTtsConfigured(),
        groqConfigured: Boolean(providerConfig.groqApiKey),
        openrouterConfigured: Boolean(providerConfig.openrouterApiKey),
        azureTtsConfigured: Boolean(providerConfig.azureSpeechKey && providerConfig.azureSpeechRegion),
        elevenlabsTtsConfigured: Boolean(providerConfig.elevenlabsApiKey && providerConfig.elevenlabsVoiceId)
      },
      timestamp: new Date(nowFn()).toISOString()
    });
  });
  app.post("/api/chat/stream", chatLimiter, async (req, res) => {
    if (providerConfig.aiProvider !== "gemini") {
      const validated2 = validateChatRequest(req.body);
      if (!validated2.ok) {
        res.status(validated2.status).json({ error: validated2.error });
        return;
      }
      const primaryAdapter = createExternalAiAdapter(providerConfig.aiProvider, providerConfig, {
        fetchFn: options.providerFetch,
        timeoutMs: chatTimeoutMs
      });
      const backupAdapter = providerConfig.aiBackupProvider && providerConfig.aiBackupProvider !== providerConfig.aiProvider ? createExternalAiAdapter(providerConfig.aiBackupProvider, providerConfig, {
        fetchFn: options.providerFetch,
        timeoutMs: chatTimeoutMs
      }) : null;
      const adapters = [primaryAdapter, backupAdapter].filter(
        (a) => Boolean(a && a.isConfigured())
      );
      if (adapters.length === 0) {
        res.status(503).json({
          error: `\u0645\u0641\u062A\u0627\u062D API \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u0644\u0645\u0632\u0648\u062F \u0627\u0644\u0645\u062E\u062A\u0627\u0631 (${providerConfig.aiProvider}).`,
          code: "MISSING_API_KEY"
        });
        return;
      }
      const { message: message2, language: language2, safeHistory: safeHistory2, routing: routing2 } = validated2;
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      if (!res.writableEnded && !res.destroyed) {
        res.write(": connected\n\n");
      }
      const startedAt2 = performance.now();
      let clientClosed2 = false;
      let activeAbort2 = null;
      const onExtClose = () => {
        if (!res.writableEnded) {
          clientClosed2 = true;
          activeAbort2?.abort();
        }
      };
      res.on("close", onExtClose);
      let lastErr = null;
      let fallbackFrom2 = null;
      for (let i = 0; i < adapters.length; i++) {
        if (clientClosed2) break;
        const adapter = adapters[i];
        const parser = new ExpressionTagStreamParser();
        let accumulated = "";
        let expression = "normal";
        let firstTokenMs = null;
        const upstreamAbort = new AbortController();
        activeAbort2 = upstreamAbort;
        let idleTimer = null;
        const resetIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => upstreamAbort.abort(), chatStreamIdleTimeoutMs);
        };
        try {
          writeSseEvent(res, "meta", {
            model: adapter.model,
            provider: adapter.id,
            isBackup: i > 0,
            fallbackFrom: fallbackFrom2,
            complexity: routing2.complexity,
            historyTurnsSent: safeHistory2.length
          });
          resetIdle();
          await adapter.streamChat(
            {
              message: message2,
              history: safeHistory2,
              systemInstruction: buildSystemInstruction(language2, routing2.complexity),
              language: language2,
              maxOutputTokens: routing2.maxOutputTokens,
              timeoutMs: chatTimeoutMs,
              signal: upstreamAbort.signal
            },
            (chunk) => {
              resetIdle();
              if (clientClosed2) return;
              const parsed = parser.push(chunk);
              if (parsed.expression) {
                expression = parsed.expression;
                writeSseEvent(res, "expression", { expression });
              }
              if (parsed.text) {
                if (firstTokenMs === null) firstTokenMs = Math.round(performance.now() - startedAt2);
                accumulated += parsed.text;
                writeSseEvent(res, "delta", { text: parsed.text });
              }
            }
          );
          if (idleTimer) clearTimeout(idleTimer);
          const flushed = parser.flush();
          if (!clientClosed2) {
            if (flushed.expression && !accumulated) {
              expression = flushed.expression;
              writeSseEvent(res, "expression", { expression });
            }
            if (flushed.text) {
              if (firstTokenMs === null) firstTokenMs = Math.round(performance.now() - startedAt2);
              accumulated += flushed.text;
              writeSseEvent(res, "delta", { text: flushed.text });
            }
            const cleanReply = accumulated.trim();
            const totalMs = Math.round(performance.now() - startedAt2);
            const effFirstTokenMs = firstTokenMs ?? totalMs;
            const throughput = computeStreamThroughput(cleanReply, effFirstTokenMs, totalMs);
            writeSseEvent(res, "done", {
              reply: cleanReply,
              expression,
              model: adapter.model,
              provider: adapter.id,
              isBackup: i > 0,
              fallbackFrom: fallbackFrom2,
              complexity: routing2.complexity,
              historyTurnsSent: safeHistory2.length,
              aiFirstTokenMs: effFirstTokenMs,
              aiTotalMs: totalMs,
              charsPerSec: throughput.charsPerSec,
              approxTokensPerSec: throughput.approxTokensPerSec
            });
          }
          res.off("close", onExtClose);
          res.end();
          return;
        } catch (err) {
          if (idleTimer) clearTimeout(idleTimer);
          if (clientClosed2) break;
          const pErr = err instanceof ProviderError ? err : new ProviderError(redactSecrets(err instanceof Error ? err.message : String(err)), {
            status: 502,
            provider: adapter.id
          });
          lastErr = pErr;
          fallbackFrom2 = adapter.model;
          console.error(`[HIMAZZ /api/chat/stream] provider=${adapter.id} status=${pErr.status} code=${pErr.code}`);
          if (accumulated.length > 0 || i === adapters.length - 1 || !pErr.retryable) {
            writeSseEvent(res, "error", {
              error: pErr.message,
              status: pErr.status,
              code: pErr.code,
              retryable: pErr.retryable,
              partial: accumulated.length > 0
            });
            res.end();
            return;
          }
        }
      }
      if (!res.writableEnded) {
        writeSseEvent(res, "error", {
          error: lastErr?.message || "\u062A\u0639\u0630\u0631 \u0627\u0644\u062D\u0635\u0648\u0644 \u0639\u0644\u0649 \u0631\u062F \u0645\u0646 \u0627\u0644\u0645\u0632\u0648\u062F \u0627\u0644\u0645\u062E\u062A\u0627\u0631.",
          status: lastErr?.status || 503,
          code: lastErr?.code || "PROVIDER_ERROR",
          retryable: true
        });
        res.end();
      }
      return;
    }
    const clients = clientFactory();
    if (!clients) {
      res.status(503).json({
        error: "\u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u0645\u0634 \u0645\u062A\u0638\u0628\u0637 \u0639\u0644\u0649 \u0627\u0644\u062E\u0627\u062F\u0645. \u0636\u064A\u0641 \u0627\u0644\u0645\u0641\u062A\u0627\u062D \u0641\u064A \u0625\u0639\u062F\u0627\u062F\u0627\u062A Secrets \u0639\u0634\u0627\u0646 HIMAZZ \u064A\u0642\u062F\u0631 \u064A\u0631\u062F \u0639\u0644\u064A\u0643 \u0628\u0631\u062F \u062D\u0642\u064A\u0642\u064A.",
        code: "MISSING_API_KEY"
      });
      return;
    }
    const validated = validateChatRequest(req.body);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }
    const { message, language, safeHistory, routing } = validated;
    const candidates = getCandidateModels();
    if (candidates.length === 0) {
      const nextRetrySec = Math.min(
        getRemainingCooldownSec(modelCooldowns.get(primaryModel) ?? 0) || 60,
        getRemainingCooldownSec(modelCooldowns.get(backupModel) ?? 0) || 60
      );
      res.status(429).json({
        error: "\u0643\u0644 \u0645\u0648\u062F\u064A\u0644\u0627\u062A \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u0627\u0644\u0645\u062A\u0627\u062D\u0629 \u0648\u0635\u0644\u062A \u0644\u0644\u062D\u062F \u0627\u0644\u0645\u0624\u0642\u062A \u062D\u0627\u0644\u064A\u0627\u064B. \u0633\u0624\u0627\u0644\u0643 \u0645\u062D\u0641\u0648\u0638 \u0648\u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0628\u0639\u062F \u0634\u0648\u064A\u0629.",
        code: "ALL_AI_COOLDOWN",
        retryAfterSec: nextRetrySec,
        fallbackStatus: buildFallbackStatus()
      });
      return;
    }
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    if (!res.writableEnded && !res.destroyed) {
      res.write(": connected\n\n");
    }
    const startedAt = performance.now();
    let clientClosed = false;
    let activeAbort = null;
    const onClose = () => {
      if (!res.writableEnded) {
        clientClosed = true;
        activeAbort?.abort();
      }
    };
    res.on("close", onClose);
    let lastMappedError = null;
    let fallbackFrom = null;
    for (let i = 0; i < candidates.length; i++) {
      if (clientClosed) break;
      const model = candidates[i];
      const isBackup = model !== primaryModel;
      const parser = new ExpressionTagStreamParser();
      let detectedExpression = "normal";
      let expressionSent = false;
      let firstTokenMs = null;
      let fullReply = "";
      let emittedAnyDelta = false;
      const upstreamAbort = new AbortController();
      activeAbort = upstreamAbort;
      let iterator = null;
      try {
        const stream = await raceWithTimeout(
          clients.ai.interactions.create(
            {
              model,
              input: buildTurnInput(safeHistory, message),
              system_instruction: buildSystemInstruction(language, routing.complexity),
              generation_config: {
                thinking_level: routing.thinkingLevel,
                max_output_tokens: routing.maxOutputTokens
              },
              stream: true,
              store: false
            },
            {
              retries: { strategy: "none" },
              timeout_ms: chatTimeoutMs,
              signal: upstreamAbort.signal,
              fetch_options: { signal: upstreamAbort.signal }
            }
          ),
          chatTimeoutMs,
          "CHAT"
        );
        if (clientClosed) {
          upstreamAbort.abort();
          break;
        }
        writeSseEvent(res, "meta", {
          model,
          isBackup,
          fallbackFrom: isBackup ? fallbackFrom ?? primaryModel : null,
          complexity: routing.complexity,
          thinkingLevel: routing.thinkingLevel,
          historyTurnsSent: safeHistory.length
        });
        iterator = stream[Symbol.asyncIterator]();
        while (true) {
          if (clientClosed) {
            upstreamAbort.abort();
            break;
          }
          const nextStep = await raceWithTimeout(
            iterator.next(),
            chatStreamIdleTimeoutMs,
            "CHAT_STREAM_IDLE"
          );
          if (nextStep.done) break;
          const event = nextStep.value;
          if (clientClosed) {
            upstreamAbort.abort();
            break;
          }
          if (event?.event_type === "step.delta" && event.delta?.type === "text" && event.delta.text) {
            const parsed = parser.push(event.delta.text);
            if (parsed.expression && !expressionSent) {
              detectedExpression = parsed.expression;
              expressionSent = true;
              writeSseEvent(res, "expression", { expression: detectedExpression });
            }
            if (parsed.text) {
              if (firstTokenMs === null) {
                firstTokenMs = Math.round(performance.now() - startedAt);
              }
              emittedAnyDelta = true;
              fullReply += parsed.text;
              writeSseEvent(res, "delta", { text: parsed.text });
            }
          }
        }
        if (clientClosed) break;
        const tail = parser.flush();
        if (tail.expression && !expressionSent) {
          detectedExpression = tail.expression;
          expressionSent = true;
          writeSseEvent(res, "expression", { expression: detectedExpression });
        }
        if (tail.text) {
          if (firstTokenMs === null) {
            firstTokenMs = Math.round(performance.now() - startedAt);
          }
          emittedAnyDelta = true;
          fullReply += tail.text;
          writeSseEvent(res, "delta", { text: tail.text });
        }
        const cleanReply = fullReply.trim();
        if (!cleanReply) {
          throw new Error("EMPTY_MODEL_RESPONSE");
        }
        const totalMs = Math.round(performance.now() - startedAt);
        const effFirstTokenMs = firstTokenMs ?? totalMs;
        const throughput = computeStreamThroughput(cleanReply, effFirstTokenMs, totalMs);
        writeSseEvent(res, "done", {
          reply: cleanReply,
          expression: detectedExpression,
          model,
          isBackup,
          fallbackFrom: isBackup ? fallbackFrom ?? primaryModel : null,
          complexity: routing.complexity,
          historyTurnsSent: safeHistory.length,
          aiFirstTokenMs: effFirstTokenMs,
          aiTotalMs: totalMs,
          charsPerSec: throughput.charsPerSec,
          approxTokensPerSec: throughput.approxTokensPerSec
        });
        lastMappedError = null;
        break;
      } catch (err) {
        upstreamAbort.abort();
        if (clientClosed) break;
        const isIdleTimeout = err instanceof Error && err.message === "CHAT_STREAM_IDLE_TIMEOUT";
        const mapped = isIdleTimeout ? {
          status: 504,
          code: "STREAM_STALL_TIMEOUT",
          message: language === "ar-EG" ? "\u0627\u0646\u0642\u0637\u0639 \u062A\u062F\u0641\u0642 \u0627\u0644\u0631\u062F \u0645\u0624\u0642\u062A\u0627\u064B \u0628\u0633\u0628\u0628 \u062A\u0623\u062E\u0631 \u0627\u0644\u062E\u0627\u062F\u0645. \u0627\u0644\u062C\u0632\u0621 \u0627\u0644\u0644\u064A \u0648\u0635\u0644\u0643 \u0645\u062D\u0641\u0648\u0638 \u0648\u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629." : "The response stream stalled. Any received text is kept and you can retry.",
          isRateLimit: false,
          isTransient: true,
          isDailyQuota: false,
          retryAfterSec: null,
          detail: "CHAT_STREAM_IDLE_TIMEOUT"
        } : mapGeminiError(err);
        lastMappedError = mapped;
        markModelCooldown(model, mapped);
        console.error(`[HIMAZZ /api/chat/stream] model=${model} status=${mapped.status} code=${mapped.code}`);
        const hasNext = i + 1 < candidates.length;
        if (!emittedAnyDelta && mapped.isTransient && hasNext) {
          fallbackFrom = model;
          continue;
        }
        writeSseEvent(res, "error", {
          error: mapped.message,
          code: mapped.code,
          status: mapped.status,
          partial: emittedAnyDelta,
          retryable: mapped.isTransient,
          fallbackStatus: buildFallbackStatus()
        });
        break;
      } finally {
        if (iterator?.return) {
          Promise.resolve(iterator.return()).catch(() => void 0);
        }
      }
    }
    res.off("close", onClose);
    if (lastMappedError && !res.writableEnded && candidates.length === 0) {
      writeSseEvent(res, "error", {
        error: lastMappedError.message,
        code: lastMappedError.code,
        status: lastMappedError.status,
        retryable: true,
        fallbackStatus: buildFallbackStatus()
      });
    }
    if (!res.writableEnded) res.end();
  });
  app.post("/api/chat", chatLimiter, async (req, res) => {
    if (providerConfig.aiProvider !== "gemini") {
      const validated2 = validateChatRequest(req.body);
      if (!validated2.ok) {
        res.status(validated2.status).json({ error: validated2.error });
        return;
      }
      const primaryAdapter = createExternalAiAdapter(providerConfig.aiProvider, providerConfig, {
        fetchFn: options.providerFetch,
        timeoutMs: chatTimeoutMs
      });
      const backupAdapter = providerConfig.aiBackupProvider && providerConfig.aiBackupProvider !== providerConfig.aiProvider ? createExternalAiAdapter(providerConfig.aiBackupProvider, providerConfig, {
        fetchFn: options.providerFetch,
        timeoutMs: chatTimeoutMs
      }) : null;
      const adapters = [primaryAdapter, backupAdapter].filter(
        (a) => Boolean(a && a.isConfigured())
      );
      if (adapters.length === 0) {
        res.status(503).json({
          error: `\u0645\u0641\u062A\u0627\u062D API \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637 \u0644\u0644\u0645\u0632\u0648\u062F \u0627\u0644\u0645\u062E\u062A\u0627\u0631 (${providerConfig.aiProvider}).`,
          code: "MISSING_API_KEY"
        });
        return;
      }
      const { message: message2, language: language2, safeHistory: safeHistory2, routing: routing2 } = validated2;
      const startedAt2 = performance.now();
      let lastErr = null;
      let fallbackFrom2 = null;
      for (let i = 0; i < adapters.length; i++) {
        const adapter = adapters[i];
        try {
          const result = await adapter.generateChat({
            message: message2,
            history: safeHistory2,
            systemInstruction: buildSystemInstruction(language2, routing2.complexity),
            language: language2,
            maxOutputTokens: routing2.maxOutputTokens,
            timeoutMs: chatTimeoutMs
          });
          const parser = new ExpressionTagStreamParser();
          const p1 = parser.push(result.text);
          const p2 = parser.flush();
          const totalMs = Math.round(performance.now() - startedAt2);
          res.json({
            reply: `${p1.text}${p2.text}`.trim(),
            expression: p1.expression ?? p2.expression ?? "normal",
            model: result.model,
            provider: result.provider,
            isBackup: i > 0,
            fallbackFrom: fallbackFrom2,
            complexity: routing2.complexity,
            historyTurnsSent: safeHistory2.length,
            aiFirstTokenMs: totalMs,
            aiTotalMs: totalMs
          });
          return;
        } catch (err) {
          const pErr = err instanceof ProviderError ? err : new ProviderError(redactSecrets(err instanceof Error ? err.message : String(err)), {
            status: 502,
            provider: adapter.id
          });
          lastErr = pErr;
          fallbackFrom2 = adapter.model;
          if (!pErr.retryable || i === adapters.length - 1) break;
        }
      }
      res.status(lastErr?.status || 503).json({
        error: lastErr?.message || "\u062A\u0639\u0630\u0631 \u0627\u0644\u062D\u0635\u0648\u0644 \u0639\u0644\u0649 \u0631\u062F \u0645\u0646 \u0627\u0644\u0645\u0632\u0648\u062F \u0627\u0644\u0645\u062E\u062A\u0627\u0631.",
        code: lastErr?.code || "PROVIDER_ERROR"
      });
      return;
    }
    const clients = clientFactory();
    if (!clients) {
      res.status(503).json({
        error: "\u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u0645\u0634 \u0645\u062A\u0638\u0628\u0637 \u0639\u0644\u0649 \u0627\u0644\u062E\u0627\u062F\u0645. \u0636\u064A\u0641 \u0627\u0644\u0645\u0641\u062A\u0627\u062D \u0641\u064A \u0625\u0639\u062F\u0627\u062F\u0627\u062A Secrets \u0639\u0634\u0627\u0646 HIMAZZ \u064A\u0642\u062F\u0631 \u064A\u0631\u062F \u0639\u0644\u064A\u0643 \u0628\u0631\u062F \u062D\u0642\u064A\u0642\u064A.",
        code: "MISSING_API_KEY"
      });
      return;
    }
    const validated = validateChatRequest(req.body);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }
    const { message, language, safeHistory, routing } = validated;
    const candidates = getCandidateModels();
    if (candidates.length === 0) {
      res.status(429).json({
        error: "\u0643\u0644 \u0645\u0648\u062F\u064A\u0644\u0627\u062A \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u0627\u0644\u0645\u062A\u0627\u062D\u0629 \u0648\u0635\u0644\u062A \u0644\u0644\u062D\u062F \u0627\u0644\u0645\u0624\u0642\u062A \u062D\u0627\u0644\u064A\u0627\u064B. \u0633\u0624\u0627\u0644\u0643 \u0645\u062D\u0641\u0648\u0638 \u0648\u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0628\u0639\u062F \u0634\u0648\u064A\u0629.",
        code: "ALL_AI_COOLDOWN",
        fallbackStatus: buildFallbackStatus()
      });
      return;
    }
    const startedAt = performance.now();
    let fallbackFrom = null;
    let lastError = null;
    for (let i = 0; i < candidates.length; i++) {
      const model = candidates[i];
      const isBackup = model !== primaryModel;
      try {
        const interaction = await raceWithTimeout(
          clients.ai.interactions.create({
            model,
            input: buildTurnInput(safeHistory, message),
            system_instruction: buildSystemInstruction(language, routing.complexity),
            generation_config: {
              thinking_level: routing.thinkingLevel,
              max_output_tokens: routing.maxOutputTokens
            },
            store: false
          }),
          chatTimeoutMs,
          "CHAT"
        );
        const parser = new ExpressionTagStreamParser();
        const first = parser.push(interaction.output_text || "");
        const tail = parser.flush();
        const reply = `${first.text}${tail.text}`.trim();
        const expression = first.expression || tail.expression || "normal";
        const totalMs = Math.round(performance.now() - startedAt);
        if (!reply) {
          throw new Error("EMPTY_MODEL_RESPONSE");
        }
        res.json({
          reply,
          expression,
          model,
          isBackup,
          fallbackFrom: isBackup ? fallbackFrom ?? primaryModel : null,
          complexity: routing.complexity,
          aiTotalMs: totalMs
        });
        return;
      } catch (err) {
        const mapped = mapGeminiError(err);
        lastError = mapped;
        markModelCooldown(model, mapped);
        console.error(`[HIMAZZ /api/chat] model=${model} status=${mapped.status} code=${mapped.code}`);
        if (mapped.isTransient && i + 1 < candidates.length) {
          fallbackFrom = model;
          continue;
        }
        break;
      }
    }
    const errOut = lastError ?? {
      status: 503,
      code: "ALL_AI_UNAVAILABLE",
      message: "\u062A\u0639\u0630\u0631 \u0627\u0644\u0648\u0635\u0648\u0644 \u0644\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u062F\u0644\u0648\u0642\u062A\u064A. \u0633\u0624\u0627\u0644\u0643 \u0645\u062D\u0641\u0648\u0638 \u0648\u062A\u0642\u062F\u0631 \u062A\u0639\u064A\u062F \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629.",
      isTransient: true
    };
    res.status(errOut.status).json({
      error: errOut.message,
      code: errOut.code,
      retryable: errOut.isTransient,
      fallbackStatus: buildFallbackStatus()
    });
  });
  app.post("/api/tts/stream", ttsLimiter, async (req, res) => {
    if (providerConfig.ttsProvider === "azure" || providerConfig.ttsProvider === "elevenlabs") {
      const body2 = req.body;
      if (!body2 || typeof body2.text !== "string") {
        res.status(400).json({ error: "\u0627\u0644\u0646\u0635 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u0646\u0637\u0642\u0647 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D." });
        return;
      }
      const text2 = stripControlChars(body2.text).trim();
      if (!text2) {
        res.status(400).json({ error: "\u0627\u0644\u0646\u0635 \u0641\u0627\u0636\u064A." });
        return;
      }
      if (text2.length > MAX_TTS_LEN) {
        res.status(400).json({ error: `\u0627\u0644\u0646\u0635 \u0637\u0648\u064A\u0644 \u0639\u0644\u0649 \u0627\u0644\u0646\u0637\u0642 \u0627\u0644\u0635\u0648\u062A\u064A. \u0627\u0644\u062D\u062F \u0627\u0644\u0623\u0642\u0635\u0649 ${MAX_TTS_LEN} \u062D\u0631\u0641.` });
        return;
      }
      const language2 = typeof body2.language === "string" && ALLOWED_LANGUAGES.includes(body2.language) ? body2.language : "ar-EG";
      const voice2 = typeof body2.voice === "string" ? body2.voice.trim() : void 0;
      const cacheKey2 = `${providerConfig.ttsProvider}|${language2}|${voice2 || "default"}|${text2}`;
      const cached2 = ttsCache.get(cacheKey2);
      if (cached2) {
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.flushHeaders?.();
        writeSseEvent(res, "meta", {
          model: cached2.model || providerConfig.ttsProvider,
          provider: providerConfig.ttsProvider,
          mimeType: cached2.mimeType,
          sampleRate: cached2.sampleRate ?? 24e3,
          cached: true
        });
        writeSseEvent(res, "audio", { chunk: cached2.audioBase64, mimeType: cached2.mimeType });
        writeSseEvent(res, "done", { cached: true, bytes: Math.round(cached2.audioBase64.length * 3 / 4) });
        res.end();
        return;
      }
      if (body2.cacheOnly === true) {
        res.status(429).json({
          error: "\u0627\u0644\u0645\u0642\u0637\u0639 \u063A\u064A\u0631 \u0645\u062D\u0641\u0648\u0638 \u0641\u064A \u0627\u0644\u0630\u0627\u0643\u0631\u0629 \u0627\u0644\u0645\u0624\u0642\u062A\u0629.",
          code: "TTS_CACHE_MISS_QUOTA"
        });
        return;
      }
      const adapter = createExternalTtsAdapter(providerConfig.ttsProvider, providerConfig, {
        fetchFn: options.providerFetch,
        timeoutMs: ttsTimeoutMs
      });
      if (!adapter || !adapter.isConfigured()) {
        res.status(503).json({
          error: `\u0625\u0639\u062F\u0627\u062F\u0627\u062A \u0645\u0632\u0648\u062F \u0627\u0644\u0635\u0648\u062A (${providerConfig.ttsProvider}) \u063A\u064A\u0631 \u0645\u0643\u062A\u0645\u0644\u0629 \u0639\u0644\u0649 \u0627\u0644\u062E\u0627\u062F\u0645.`,
          code: "MISSING_API_KEY"
        });
        return;
      }
      try {
        const synthesized = await adapter.synthesize({ text: text2, language: language2, voice: voice2, timeoutMs: ttsTimeoutMs });
        if (ttsCache.size >= MAX_TTS_CACHE) {
          const oldest = ttsCache.keys().next().value;
          if (oldest) ttsCache.delete(oldest);
        }
        ttsCache.set(cacheKey2, {
          audioBase64: synthesized.audioBase64,
          mimeType: synthesized.mimeType,
          sampleRate: synthesized.sampleRate,
          model: synthesized.model,
          createdAt: nowFn()
        });
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.flushHeaders?.();
        writeSseEvent(res, "meta", {
          model: synthesized.model,
          provider: synthesized.provider,
          voice: synthesized.voice,
          mimeType: synthesized.mimeType,
          sampleRate: synthesized.sampleRate ?? 24e3,
          cached: false
        });
        writeSseEvent(res, "audio", { chunk: synthesized.audioBase64, mimeType: synthesized.mimeType });
        writeSseEvent(res, "done", { cached: false, bytes: synthesized.bytes, provider: synthesized.provider });
        res.end();
      } catch (err) {
        const pErr = err instanceof ProviderError ? err : new ProviderError(redactSecrets(err instanceof Error ? err.message : String(err)), {
          status: 502,
          provider: providerConfig.ttsProvider
        });
        console.error(`[HIMAZZ /api/tts/stream] provider=${providerConfig.ttsProvider} status=${pErr.status} code=${pErr.code}`);
        if (!res.headersSent) {
          res.status(pErr.status).json({ error: pErr.message, code: pErr.code });
        } else if (!res.writableEnded) {
          writeSseEvent(res, "error", { error: pErr.message, code: pErr.code });
          res.end();
        }
      }
      return;
    }
    const clients = clientFactory();
    const hasExternal = isExternalTtsConfigured();
    if (!clients && !hasExternal) {
      res.status(503).json({
        error: "\u062E\u062F\u0645\u0629 \u0627\u0644\u0635\u0648\u062A \u0627\u0644\u0639\u0635\u0628\u064A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u0644\u0623\u0646 \u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u0645\u0634 \u0645\u062A\u0638\u0628\u0637 \u0648\u0644\u0627 \u064A\u0648\u062C\u062F \u0645\u0632\u0648\u062F \u0645\u0633\u062A\u0642\u0644.",
        code: "MISSING_API_KEY"
      });
      return;
    }
    const body = req.body;
    if (!body || typeof body.text !== "string") {
      res.status(400).json({ error: "\u0627\u0644\u0646\u0635 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u0646\u0637\u0642\u0647 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D." });
      return;
    }
    const text = stripControlChars(body.text).trim();
    if (!text) {
      res.status(400).json({ error: "\u0627\u0644\u0646\u0635 \u0641\u0627\u0636\u064A." });
      return;
    }
    if (text.length > MAX_TTS_LEN) {
      res.status(400).json({ error: `\u0627\u0644\u0646\u0635 \u0637\u0648\u064A\u0644 \u0639\u0644\u0649 \u0627\u0644\u0646\u0637\u0642 \u0627\u0644\u0635\u0648\u062A\u064A. \u0627\u0644\u062D\u062F \u0627\u0644\u0623\u0642\u0635\u0649 ${MAX_TTS_LEN} \u062D\u0631\u0641.` });
      return;
    }
    const language = typeof body.language === "string" && ALLOWED_LANGUAGES.includes(body.language) ? body.language : "ar-EG";
    const voice = typeof body.voice === "string" && ALLOWED_VOICES.includes(body.voice) ? body.voice : "Puck";
    const expression = normalizeExpression(body.expression);
    const forceRetry = body.forceRetry === true;
    const cacheOnly = body.cacheOnly === true;
    const cacheKey = `${language}:${voice}:${expression}:${text}`;
    const cached = getCachedTts(cacheKey);
    if (cached) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      const cachedBytes = Math.floor(cached.audioBase64.length * 3 / 4);
      writeSseEvent(res, "meta", {
        mimeType: cached.mimeType,
        sampleRate: cached.sampleRate ?? 24e3,
        cached: true,
        model: cached.model ?? ttsModel,
        isBackup: Boolean(cached.model && cached.model !== ttsModel),
        fallbackFrom: null,
        headersMs: 0
      });
      writeSseEvent(res, "audio", { data: cached.audioBase64 });
      writeSseEvent(res, "done", {
        model: cached.model ?? ttsModel,
        headersMs: 0,
        firstAudioMs: 0,
        totalMs: 0,
        bytes: cachedBytes,
        cached: true,
        attempts: []
      });
      res.end();
      return;
    }
    if (cacheOnly) {
      const cd = getTtsCooldownState();
      const skippedAttempts = [
        ...clients ? configuredTtsModels.map((m) => buildSkippedAttempt(m)) : [],
        ...hasExternal && !canTryExternalTts() ? [buildSkippedAttempt("openai-tts", "external")] : []
      ];
      res.status(429).json({
        error: skippedAttempts.length > 0 ? buildDualFailureSummary(skippedAttempts) : "\u0644\u0627 \u064A\u0648\u062C\u062F \u0635\u0648\u062A \u0645\u062D\u0641\u0648\u0638 \u0644\u0647\u0630\u0627 \u0627\u0644\u0631\u062F \u062D\u0627\u0644\u064A\u0627\u064B\u060C \u0648\u062E\u062F\u0645\u0629 \u0627\u0644\u0635\u0648\u062A \u0645\u062A\u0648\u0642\u0641\u0629 \u0645\u0624\u0642\u062A\u0627\u064B.",
        code: cd.dailyQuotaExhausted ? "TTS_CACHE_MISS_QUOTA" : "TTS_COOLDOWN",
        cooldownReasonCode: cd.code || "TTS_DAILY_QUOTA",
        dailyQuotaExhausted: cd.dailyQuotaExhausted,
        retryAfterKnown: cd.retryAfterKnown,
        retryAt: cd.retryAt,
        cooldownRemainingSec: cd.remainingSec,
        cooldownUntil: cd.until,
        attempts: skippedAttempts
      });
      return;
    }
    const candidates = clients ? getCandidateTtsModels({ forceRetry }) : [];
    const allowExternal = canTryExternalTts({ forceRetry });
    if (candidates.length === 0 && !allowExternal) {
      const cd = getTtsCooldownState();
      const skippedAttempts = [
        ...clients ? configuredTtsModels.map((m) => buildSkippedAttempt(m)) : [],
        ...hasExternal ? [buildSkippedAttempt("openai-tts", "external")] : []
      ];
      res.status(429).json({
        error: buildDualFailureSummary(skippedAttempts),
        code: "TTS_COOLDOWN",
        cooldownReasonCode: cd.code || "TTS_COOLDOWN",
        dailyQuotaExhausted: cd.dailyQuotaExhausted,
        retryAfterKnown: cd.retryAfterKnown,
        retryAt: cd.retryAt,
        cooldownRemainingSec: cd.remainingSec,
        cooldownUntil: cd.until,
        attempts: skippedAttempts
      });
      return;
    }
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    const attempts = clients ? configuredTtsModels.filter((m) => !candidates.includes(m)).map((m) => buildSkippedAttempt(m)) : [];
    let clientClosed = false;
    let activeAbort = null;
    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        activeAbort?.abort("CLIENT_ABORT");
      }
    });
    let lastMappedError = null;
    let fallbackFrom = null;
    let switchedReason = attempts.length > 0 ? `${attempts[0].httpStatus} ${attempts[0].code}` : null;
    try {
      for (let i = 0; i < candidates.length; i++) {
        if (clientClosed) break;
        const candidateModel = candidates[i];
        const isBackup = candidateModel !== ttsModel;
        const role = isBackup ? "backup" : "primary";
        const attemptStart = performance.now();
        let headersMs = null;
        let firstAudioMs = null;
        let didTimeout = false;
        const pcmChunks = [];
        let totalBytes = 0;
        const upstreamAbort = new AbortController();
        activeAbort = upstreamAbort;
        const timeoutTimer = setTimeout(() => {
          didTimeout = true;
          upstreamAbort.abort("TTS_TIMEOUT");
        }, ttsTimeoutMs);
        try {
          if (!clients) break;
          const stream = await raceWithTimeout(
            clients.audioAi.interactions.create(
              {
                model: candidateModel,
                input: [
                  {
                    type: "text",
                    text,
                    annotations: [
                      {
                        type: "speech_metadata",
                        style: getSpeechStyleForExpression(expression, language)
                      }
                    ]
                  }
                ],
                response_format: { type: "audio" },
                generation_config: {
                  speech_config: [{ language, voice }]
                },
                stream: true,
                store: false
              },
              {
                retries: { strategy: "none" },
                timeout_ms: ttsTimeoutMs,
                signal: upstreamAbort.signal,
                fetch_options: { signal: upstreamAbort.signal }
              }
            ),
            ttsTimeoutMs + 250,
            "TTS"
          );
          headersMs = Math.round(performance.now() - attemptStart);
          let metaSent = false;
          for await (const event of stream) {
            if (clientClosed) break;
            if (event.event_type === "step.delta" && event.delta.type === "audio" && event.delta.data) {
              if (firstAudioMs === null) {
                firstAudioMs = Math.round(performance.now() - attemptStart);
              }
              if (!metaSent) {
                metaSent = true;
                writeSseEvent(res, "meta", {
                  mimeType: "audio/l16",
                  sampleRate: 24e3,
                  cached: false,
                  model: candidateModel,
                  isBackup,
                  fallbackFrom: isBackup ? fallbackFrom ?? ttsModel : null,
                  switchedReason: isBackup ? switchedReason : null,
                  headersMs
                });
              }
              const buf = Buffer.from(event.delta.data, "base64");
              totalBytes += buf.length;
              pcmChunks.push(buf);
              writeSseEvent(res, "audio", { data: event.delta.data });
            }
          }
          if (clientClosed) {
            console.info(
              `[HIMAZZ TTS] model=${candidateModel} role=${role} mode=stream chars=${text.length} status=499 code=CLIENT_ABORT totalMs=${Math.round(performance.now() - attemptStart)} bytes=${totalBytes}`
            );
            break;
          }
          const totalMs = Math.round(performance.now() - attemptStart);
          if (pcmChunks.length > 0 && totalBytes > 0) {
            const full = Buffer.concat(pcmChunks);
            recordTtsModelSuccess(candidateModel, {
              firstAudioMs: firstAudioMs ?? totalMs,
              totalMs,
              bytes: full.length
            });
            attempts.push({
              model: candidateModel,
              role,
              httpStatus: 200,
              code: "OK",
              reason: "\u062A\u0645 \u062A\u0648\u0644\u064A\u062F \u0627\u0644\u0635\u0648\u062A \u0628\u0646\u062C\u0627\u062D",
              headersMs,
              firstAudioMs: firstAudioMs ?? totalMs,
              durationMs: totalMs,
              bytes: full.length,
              switchedReason: isBackup ? switchedReason : null
            });
            if (full.length <= 12e5) {
              setCachedTts(cacheKey, {
                audioBase64: full.toString("base64"),
                mimeType: "audio/l16",
                sampleRate: 24e3,
                model: candidateModel,
                createdAt: Date.now()
              });
            }
            console.info(
              `[HIMAZZ TTS] model=${candidateModel} role=${role} backup=${isBackup} switchedReason="${switchedReason ?? "none"}" voice=${voice} lang=${language} mode=stream chars=${text.length} status=200 headersMs=${headersMs} ttfaMs=${firstAudioMs ?? totalMs} totalMs=${totalMs} bytes=${full.length} forceRetry=${forceRetry}`
            );
            writeSseEvent(res, "done", {
              model: candidateModel,
              isBackup,
              fallbackFrom: isBackup ? fallbackFrom ?? ttsModel : null,
              switchedReason: isBackup ? switchedReason : null,
              headersMs,
              firstAudioMs: firstAudioMs ?? totalMs,
              totalMs,
              bytes: full.length,
              cached: false,
              attempts
            });
            lastMappedError = null;
            break;
          }
          const emptyErr = {
            status: 502,
            code: "EMPTY_AUDIO",
            message: "\u0644\u0645 \u064A\u0631\u062C\u0639 \u062E\u0627\u062F\u0645 Gemini TTS \u0623\u064A \u0628\u064A\u0627\u0646\u0627\u062A \u0635\u0648\u062A\u064A\u0629 (EMPTY_AUDIO).",
            isRateLimit: false,
            isDailyQuota: false,
            isTransient: true,
            retryAfterSec: null,
            detail: "empty audio stream"
          };
          lastMappedError = emptyErr;
          recordTtsModelFailure(candidateModel, emptyErr);
          attempts.push({
            model: candidateModel,
            role,
            httpStatus: 502,
            code: "EMPTY_AUDIO",
            reason: emptyErr.message,
            headersMs,
            firstAudioMs: null,
            durationMs: totalMs,
            bytes: 0,
            switchedReason: isBackup ? switchedReason : null
          });
          console.error(
            `[HIMAZZ TTS] model=${candidateModel} role=${role} backup=${isBackup} mode=stream chars=${text.length} status=502 code=EMPTY_AUDIO headersMs=${headersMs} totalMs=${totalMs} bytes=0`
          );
          if (i + 1 < candidates.length) {
            fallbackFrom = candidateModel;
            switchedReason = "502 EMPTY_AUDIO";
            continue;
          }
          writeSseEvent(res, "error", {
            error: attempts.length > 1 ? buildDualFailureSummary(attempts) : emptyErr.message,
            code: emptyErr.code,
            status: emptyErr.status,
            model: candidateModel,
            headersMs,
            totalMs,
            bytes: 0,
            attempts
          });
          break;
        } catch (err) {
          const totalMs = Math.round(performance.now() - attemptStart);
          const mapped = mapGeminiError(err, { isTts: true, didTimeout, clientAborted: clientClosed });
          if (mapped.code === "CLIENT_ABORT") {
            console.info(
              `[HIMAZZ TTS] model=${candidateModel} role=${role} mode=stream chars=${text.length} status=499 code=CLIENT_ABORT totalMs=${totalMs}`
            );
            break;
          }
          lastMappedError = mapped;
          recordTtsModelFailure(candidateModel, mapped);
          attempts.push({
            model: candidateModel,
            role,
            httpStatus: mapped.status,
            code: mapped.code,
            reason: mapped.message,
            headersMs,
            firstAudioMs: null,
            durationMs: totalMs,
            bytes: 0,
            switchedReason: isBackup ? switchedReason : null
          });
          console.error(
            `[HIMAZZ TTS] model=${candidateModel} role=${role} backup=${isBackup} switchedReason="${switchedReason ?? "none"}" voice=${voice} lang=${language} mode=stream chars=${text.length} status=${mapped.status} code=${mapped.code} retryAfter=${mapped.retryAfterSec ?? "none"} headersMs=${headersMs ?? -1} totalMs=${totalMs} forceRetry=${forceRetry} detail="${mapped.detail}"`
          );
          const hasNext = i + 1 < candidates.length;
          if (pcmChunks.length === 0 && mapped.isTransient && hasNext) {
            fallbackFrom = candidateModel;
            switchedReason = `${mapped.status} ${mapped.code}`;
            continue;
          }
          if (pcmChunks.length === 0 && canTryExternalTts({ forceRetry })) {
            fallbackFrom = candidateModel;
            switchedReason = `${mapped.status} ${mapped.code}`;
            break;
          }
          const cooldownState = getTtsCooldownState();
          const modelState = getTtsModelState(candidateModel);
          const modelCdSec = getRemainingCooldownSec(modelState.cooldownUntil);
          writeSseEvent(res, "error", {
            error: attempts.length > 1 ? buildDualFailureSummary(attempts) : mapped.message,
            code: cooldownState.active ? "TTS_COOLDOWN" : mapped.code,
            cooldownReasonCode: modelState.cooldownCode ?? mapped.code,
            dailyQuotaExhausted: cooldownState.dailyQuotaExhausted || modelState.dailyQuotaExhausted,
            retryAfterKnown: modelState.retryAfterKnown,
            retryAt: modelState.retryAfterKnown ? modelState.retryAt : null,
            status: mapped.status,
            model: candidateModel,
            headersMs,
            totalMs,
            cooldownRemainingSec: modelState.retryAfterKnown || modelCdSec > 0 ? modelCdSec : 0,
            cooldownUntil: modelState.retryAfterKnown ? modelState.retryAt : modelCdSec > 0 ? modelState.cooldownUntil : null,
            attempts
          });
          lastMappedError = null;
          break;
        } finally {
          clearTimeout(timeoutTimer);
          if (activeAbort === upstreamAbort) activeAbort = null;
        }
      }
      const geminiSucceeded = attempts.some((a) => a.httpStatus === 200 && a.bytes > 0);
      if (!geminiSucceeded && !clientClosed && !res.writableEnded && canTryExternalTts({ forceRetry })) {
        const extAbort = new AbortController();
        activeAbort = extAbort;
        const extRes = await synthesizeExternalOpenAiTts({
          text,
          voice,
          language,
          expression,
          signal: extAbort.signal
        });
        activeAbort = null;
        if (extRes.ok && !clientClosed) {
          recordTtsModelSuccess("openai-tts", {
            firstAudioMs: extRes.headersMs,
            totalMs: extRes.totalMs,
            bytes: extRes.pcmBuffer.length
          });
          const extBase64 = extRes.pcmBuffer.toString("base64");
          if (extRes.pcmBuffer.length <= 12e5) {
            setCachedTts(cacheKey, {
              audioBase64: extBase64,
              mimeType: "audio/l16",
              sampleRate: 24e3,
              model: extRes.model,
              createdAt: nowFn()
            });
          }
          attempts.push({
            model: extRes.model,
            role: "external",
            httpStatus: 200,
            code: "OK",
            reason: "\u062A\u0645 \u062A\u0648\u0644\u064A\u062F \u0627\u0644\u0635\u0648\u062A \u0639\u0628\u0631 \u0627\u0644\u0645\u0632\u0648\u062F \u0627\u0644\u0645\u0633\u062A\u0642\u0644 \u0628\u0646\u062C\u0627\u062D",
            headersMs: extRes.headersMs,
            firstAudioMs: extRes.headersMs,
            durationMs: extRes.totalMs,
            bytes: extRes.pcmBuffer.length,
            switchedReason
          });
          console.info(
            `[HIMAZZ TTS] model=${extRes.model} role=external backup=true switchedReason="${switchedReason ?? "none"}" voice=${voice} lang=${language} mode=stream chars=${text.length} status=200 headersMs=${extRes.headersMs} totalMs=${extRes.totalMs} bytes=${extRes.pcmBuffer.length}`
          );
          writeSseEvent(res, "meta", {
            mimeType: "audio/l16",
            sampleRate: 24e3,
            cached: false,
            model: extRes.model,
            isBackup: true,
            fallbackFrom: fallbackFrom ?? ttsModel,
            switchedReason,
            headersMs: extRes.headersMs
          });
          writeSseEvent(res, "audio", { data: extBase64 });
          writeSseEvent(res, "done", {
            model: extRes.model,
            isBackup: true,
            fallbackFrom: fallbackFrom ?? ttsModel,
            switchedReason,
            headersMs: extRes.headersMs,
            firstAudioMs: extRes.headersMs,
            totalMs: extRes.totalMs,
            bytes: extRes.pcmBuffer.length,
            cached: false,
            attempts
          });
        } else if (!extRes.ok && !clientClosed && extRes.mapped.code !== "CLIENT_ABORT") {
          recordTtsModelFailure("openai-tts", extRes.mapped);
          attempts.push({
            model: OPENAI_TTS_MODEL,
            role: "external",
            httpStatus: extRes.mapped.status,
            code: extRes.mapped.code,
            reason: extRes.mapped.message,
            headersMs: extRes.headersMs,
            firstAudioMs: null,
            durationMs: extRes.totalMs,
            bytes: 0,
            switchedReason
          });
          console.error(
            `[HIMAZZ TTS] model=${OPENAI_TTS_MODEL} role=external switchedReason="${switchedReason ?? "none"}" status=${extRes.mapped.status} code=${extRes.mapped.code} retryAfter=${extRes.mapped.retryAfterSec ?? "none"} totalMs=${extRes.totalMs} detail="${extRes.mapped.detail}"`
          );
          const allGeminiDaily = configuredTtsModels.every((m) => getTtsModelState(m).dailyQuotaExhausted);
          const allExhausted = (clients ? allGeminiDaily : true) && externalTtsState.dailyQuotaExhausted;
          const extCdSec = getRemainingCooldownSec(externalTtsState.cooldownUntil);
          writeSseEvent(res, "error", {
            error: buildDualFailureSummary(attempts),
            code: allExhausted ? "TTS_COOLDOWN" : extRes.mapped.code,
            cooldownReasonCode: externalTtsState.cooldownCode ?? extRes.mapped.code,
            dailyQuotaExhausted: allExhausted,
            retryAfterKnown: externalTtsState.retryAfterKnown,
            retryAt: externalTtsState.retryAfterKnown ? externalTtsState.retryAt : null,
            status: extRes.mapped.status,
            model: OPENAI_TTS_MODEL,
            headersMs: extRes.headersMs,
            totalMs: extRes.totalMs,
            cooldownRemainingSec: externalTtsState.retryAfterKnown || extCdSec > 0 ? extCdSec : 0,
            cooldownUntil: externalTtsState.retryAfterKnown ? externalTtsState.retryAt : extCdSec > 0 ? externalTtsState.cooldownUntil : null,
            attempts
          });
        }
      }
      if (lastMappedError && !clientClosed && !res.writableEnded) {
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });
  app.post("/api/tts", ttsLimiter, async (req, res) => {
    const clients = clientFactory();
    if (!clients) {
      res.status(503).json({
        error: "\u062E\u062F\u0645\u0629 \u0627\u0644\u0635\u0648\u062A \u0627\u0644\u0639\u0635\u0628\u064A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u0644\u0623\u0646 \u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u0645\u0634 \u0645\u062A\u0638\u0628\u0637.",
        code: "MISSING_API_KEY"
      });
      return;
    }
    const body = req.body;
    if (!body || typeof body.text !== "string") {
      res.status(400).json({ error: "\u0627\u0644\u0646\u0635 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u0646\u0637\u0642\u0647 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D." });
      return;
    }
    const text = stripControlChars(body.text).trim();
    if (!text) {
      res.status(400).json({ error: "\u0627\u0644\u0646\u0635 \u0641\u0627\u0636\u064A." });
      return;
    }
    if (text.length > MAX_TTS_LEN) {
      res.status(400).json({ error: `\u0627\u0644\u0646\u0635 \u0637\u0648\u064A\u0644 \u0639\u0644\u0649 \u0627\u0644\u0646\u0637\u0642 \u0627\u0644\u0635\u0648\u062A\u064A. \u0627\u0644\u062D\u062F \u0627\u0644\u0623\u0642\u0635\u0649 ${MAX_TTS_LEN} \u062D\u0631\u0641.` });
      return;
    }
    const language = typeof body.language === "string" && ALLOWED_LANGUAGES.includes(body.language) ? body.language : "ar-EG";
    const voice = typeof body.voice === "string" && ALLOWED_VOICES.includes(body.voice) ? body.voice : "Puck";
    const expression = normalizeExpression(body.expression);
    const forceRetry = body.forceRetry === true;
    const cacheOnly = body.cacheOnly === true;
    const cacheKey = `wav:${language}:${voice}:${expression}:${text}`;
    const cached = getCachedTts(cacheKey);
    if (cached) {
      res.json({
        audioBase64: cached.audioBase64,
        mimeType: cached.mimeType,
        model: cached.model ?? ttsModel,
        voice,
        cached: true,
        attempts: []
      });
      return;
    }
    if (cacheOnly) {
      const cooldownState = getTtsCooldownState();
      const skippedAttempts = configuredTtsModels.map((m) => buildSkippedAttempt(m));
      res.status(429).json({
        error: buildDualFailureSummary(skippedAttempts),
        code: cooldownState.dailyQuotaExhausted ? "TTS_CACHE_MISS_QUOTA" : "TTS_COOLDOWN",
        cooldownReasonCode: cooldownState.code,
        dailyQuotaExhausted: cooldownState.dailyQuotaExhausted,
        retryAfterKnown: cooldownState.retryAfterKnown,
        retryAt: cooldownState.retryAt,
        cooldownRemainingSec: cooldownState.remainingSec,
        cooldownUntil: cooldownState.until,
        attempts: skippedAttempts
      });
      return;
    }
    const candidates = getCandidateTtsModels({ forceRetry });
    if (candidates.length === 0) {
      const cooldownState = getTtsCooldownState();
      const skippedAttempts = configuredTtsModels.map((m) => buildSkippedAttempt(m));
      res.status(429).json({
        error: cooldownState.reason || buildDualFailureSummary(skippedAttempts),
        code: "TTS_COOLDOWN",
        cooldownReasonCode: cooldownState.code,
        dailyQuotaExhausted: cooldownState.dailyQuotaExhausted,
        retryAfterKnown: cooldownState.retryAfterKnown,
        retryAt: cooldownState.retryAt,
        cooldownRemainingSec: cooldownState.remainingSec,
        cooldownUntil: cooldownState.until,
        attempts: skippedAttempts
      });
      return;
    }
    const attempts = configuredTtsModels.filter((m) => !candidates.includes(m)).map((m) => buildSkippedAttempt(m));
    let fallbackFrom = attempts.length > 0 ? attempts[0].model : null;
    let switchedReason = attempts.length > 0 ? `${attempts[0].httpStatus} ${attempts[0].code} (cooldown)` : null;
    let lastMappedError = null;
    for (let i = 0; i < candidates.length; i++) {
      const candidateModel = candidates[i];
      const role = candidateModel === ttsModel ? "primary" : "backup";
      const isBackup = role === "backup";
      const attemptStart = performance.now();
      let didTimeout = false;
      const upstreamAbort = new AbortController();
      const timeoutTimer = setTimeout(() => {
        didTimeout = true;
        upstreamAbort.abort("TTS_TIMEOUT");
      }, ttsTimeoutMs);
      try {
        const interaction = await raceWithTimeout(
          clients.audioAi.interactions.create(
            {
              model: candidateModel,
              input: [
                {
                  type: "text",
                  text,
                  annotations: [
                    {
                      type: "speech_metadata",
                      style: getSpeechStyleForExpression(expression, language)
                    }
                  ]
                }
              ],
              response_format: { type: "audio" },
              generation_config: {
                speech_config: [{ language, voice }]
              },
              store: false
            },
            {
              retries: { strategy: "none" },
              timeout_ms: ttsTimeoutMs,
              signal: upstreamAbort.signal,
              fetch_options: { signal: upstreamAbort.signal }
            }
          ),
          ttsTimeoutMs + 250,
          "TTS"
        );
        const totalMs = Math.round(performance.now() - attemptStart);
        const audio = interaction.output_audio;
        if (!audio?.data) {
          const emptyErr = {
            status: 502,
            code: "EMPTY_AUDIO",
            message: "\u0644\u0645 \u064A\u0631\u062C\u0639 \u062E\u0627\u062F\u0645 Gemini TTS \u0623\u064A \u0628\u064A\u0627\u0646\u0627\u062A \u0635\u0648\u062A\u064A\u0629 (EMPTY_AUDIO).",
            isRateLimit: false,
            isDailyQuota: false,
            isTransient: true,
            retryAfterSec: null,
            detail: "empty unary audio"
          };
          lastMappedError = emptyErr;
          recordTtsModelFailure(candidateModel, emptyErr);
          attempts.push({
            model: candidateModel,
            role,
            httpStatus: 502,
            code: "EMPTY_AUDIO",
            reason: emptyErr.message,
            headersMs: null,
            firstAudioMs: null,
            durationMs: totalMs,
            bytes: 0,
            switchedReason: isBackup ? switchedReason : null
          });
          if (i + 1 < candidates.length) {
            fallbackFrom = candidateModel;
            switchedReason = "502 EMPTY_AUDIO";
            continue;
          }
          res.status(502).json({
            error: attempts.length > 1 ? buildDualFailureSummary(attempts) : emptyErr.message,
            code: emptyErr.code,
            model: candidateModel,
            attempts
          });
          return;
        }
        const bytes = Buffer.from(audio.data, "base64").length;
        recordTtsModelSuccess(candidateModel, { firstAudioMs: totalMs, totalMs, bytes });
        attempts.push({
          model: candidateModel,
          role,
          httpStatus: 200,
          code: "OK",
          reason: "\u062A\u0645 \u062A\u0648\u0644\u064A\u062F \u0627\u0644\u0635\u0648\u062A \u0628\u0646\u062C\u0627\u062D",
          headersMs: null,
          firstAudioMs: totalMs,
          durationMs: totalMs,
          bytes,
          switchedReason: isBackup ? switchedReason : null
        });
        console.info(
          `[HIMAZZ TTS] model=${candidateModel} role=${role} backup=${isBackup} switchedReason="${switchedReason ?? "none"}" voice=${voice} lang=${language} mode=unary chars=${text.length} status=200 totalMs=${totalMs} bytes=${bytes} forceRetry=${forceRetry}`
        );
        setCachedTts(cacheKey, {
          audioBase64: audio.data,
          mimeType: audio.mime_type || "audio/wav",
          model: candidateModel,
          createdAt: Date.now()
        });
        res.json({
          audioBase64: audio.data,
          mimeType: audio.mime_type || "audio/wav",
          model: candidateModel,
          isBackup,
          fallbackFrom: isBackup ? fallbackFrom ?? ttsModel : null,
          switchedReason: isBackup ? switchedReason : null,
          voice,
          totalMs,
          bytes,
          cached: false,
          attempts
        });
        return;
      } catch (err) {
        const totalMs = Math.round(performance.now() - attemptStart);
        const mapped = mapGeminiError(err, { isTts: true, didTimeout });
        lastMappedError = mapped;
        recordTtsModelFailure(candidateModel, mapped);
        attempts.push({
          model: candidateModel,
          role,
          httpStatus: mapped.status,
          code: mapped.code,
          reason: mapped.message,
          headersMs: null,
          firstAudioMs: null,
          durationMs: totalMs,
          bytes: 0,
          switchedReason: isBackup ? switchedReason : null
        });
        console.error(
          `[HIMAZZ TTS] model=${candidateModel} role=${role} backup=${isBackup} switchedReason="${switchedReason ?? "none"}" voice=${voice} lang=${language} mode=unary chars=${text.length} status=${mapped.status} code=${mapped.code} retryAfter=${mapped.retryAfterSec ?? "none"} totalMs=${totalMs} forceRetry=${forceRetry} detail="${mapped.detail}"`
        );
        if (mapped.isTransient && i + 1 < candidates.length) {
          fallbackFrom = candidateModel;
          switchedReason = `${mapped.status} ${mapped.code}`;
          continue;
        }
        break;
      } finally {
        clearTimeout(timeoutTimer);
      }
    }
    const mappedOut = lastMappedError ?? {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "\u062A\u0639\u0630\u0631 \u062A\u0648\u0644\u064A\u062F \u0627\u0644\u0635\u0648\u062A \u0645\u0646 Gemini TTS \u062D\u0627\u0644\u064A\u0627\u064B."
    };
    const latestCd = getTtsCooldownState();
    const lastModel = attempts[attempts.length - 1]?.model ?? ttsModel;
    const modelState = getTtsModelState(lastModel);
    const modelCdSec = getRemainingCooldownSec(modelState.cooldownUntil);
    res.status(mappedOut.status).json({
      error: attempts.length > 1 ? buildDualFailureSummary(attempts) : mappedOut.message,
      code: latestCd.active ? "TTS_COOLDOWN" : mappedOut.code,
      cooldownReasonCode: modelState.cooldownCode ?? mappedOut.code,
      cooldownRemainingSec: modelCdSec,
      cooldownUntil: modelCdSec > 0 ? modelState.cooldownUntil : null,
      attempts
    });
  });
  app.post("/api/stt", sttLimiter, async (req, res) => {
    if (providerConfig.sttProvider === "groq") {
      const body2 = req.body;
      if (!body2 || typeof body2.audioBase64 !== "string" || !body2.audioBase64.trim()) {
        res.status(400).json({ error: "\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u0635\u0648\u062A \u0645\u0637\u0644\u0648\u0628\u0629." });
        return;
      }
      const cleanBase642 = body2.audioBase64.trim();
      if (cleanBase642.length > MAX_AUDIO_BASE64_LEN || !/^[A-Za-z0-9+/=]+$/.test(cleanBase642)) {
        res.status(400).json({ error: "\u0645\u0644\u0641 \u0627\u0644\u0635\u0648\u062A \u063A\u064A\u0631 \u0635\u0627\u0644\u062D \u0623\u0648 \u062D\u062C\u0645\u0647 \u0643\u0628\u064A\u0631 \u062C\u062F\u0627\u064B." });
        return;
      }
      const rawMime2 = typeof body2.mimeType === "string" ? body2.mimeType.split(";")[0].trim().toLowerCase() : "audio/webm";
      const mimeType2 = ALLOWED_AUDIO_MIMES.includes(rawMime2) ? rawMime2 : "audio/webm";
      const language2 = typeof body2.language === "string" && ALLOWED_LANGUAGES.includes(body2.language) ? body2.language : "ar-EG";
      const sttAdapter = createExternalSttAdapter("groq", providerConfig, {
        fetchFn: options.providerFetch
      });
      if (!sttAdapter || !sttAdapter.isConfigured()) {
        res.status(503).json({
          error: "\u062E\u062F\u0645\u0629 Groq Whisper STT \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u0644\u0623\u0646 \u0645\u0641\u062A\u0627\u062D GROQ_API_KEY \u063A\u064A\u0631 \u0645\u0636\u0628\u0648\u0637.",
          code: "MISSING_API_KEY"
        });
        return;
      }
      try {
        const result = await sttAdapter.transcribe({ audioBase64: cleanBase642, mimeType: mimeType2, language: language2 });
        res.json(result);
      } catch (err) {
        const pErr = err instanceof ProviderError ? err : new ProviderError(redactSecrets(err instanceof Error ? err.message : String(err)), {
          status: 502,
          provider: "Groq Whisper"
        });
        console.error(`[HIMAZZ /api/stt] provider=groq status=${pErr.status} code=${pErr.code}`);
        res.status(pErr.status).json({ error: pErr.message, code: pErr.code });
      }
      return;
    }
    const clients = clientFactory();
    if (!clients) {
      res.status(503).json({
        error: "\u062E\u062F\u0645\u0629 \u062A\u0641\u0631\u064A\u063A \u0627\u0644\u0635\u0648\u062A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u0644\u0623\u0646 \u0645\u0641\u062A\u0627\u062D GEMINI_API_KEY \u0645\u0634 \u0645\u062A\u0638\u0628\u0637.",
        code: "MISSING_API_KEY"
      });
      return;
    }
    const body = req.body;
    if (!body || typeof body.audioBase64 !== "string" || !body.audioBase64.trim()) {
      res.status(400).json({ error: "\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u0635\u0648\u062A \u0645\u0637\u0644\u0648\u0628\u0629." });
      return;
    }
    const cleanBase64 = body.audioBase64.trim();
    if (cleanBase64.length > MAX_AUDIO_BASE64_LEN || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
      res.status(400).json({ error: "\u0645\u0644\u0641 \u0627\u0644\u0635\u0648\u062A \u063A\u064A\u0631 \u0635\u0627\u0644\u062D \u0623\u0648 \u062D\u062C\u0645\u0647 \u0643\u0628\u064A\u0631 \u062C\u062F\u0627\u064B." });
      return;
    }
    const rawMime = typeof body.mimeType === "string" ? body.mimeType.split(";")[0].trim().toLowerCase() : "audio/webm";
    const mimeType = ALLOWED_AUDIO_MIMES.includes(rawMime) ? rawMime : "audio/webm";
    const language = typeof body.language === "string" && ALLOWED_LANGUAGES.includes(body.language) ? body.language : "ar-EG";
    try {
      const interaction = await clients.audioAi.interactions.create({
        model: STT_MODEL,
        input: [
          {
            type: "audio",
            data: cleanBase64,
            mime_type: mimeType
          },
          {
            type: "text",
            text: language === "ar-EG" ? "Transcribe this Egyptian Arabic speech accurately. Output only the spoken transcript." : "Transcribe this audio accurately. Output only the spoken transcript."
          }
        ],
        store: false
      });
      res.json({
        transcript: (interaction.output_text || "").trim(),
        model: STT_MODEL
      });
    } catch (err) {
      const mapped = mapGeminiError(err);
      console.error(`[HIMAZZ /api/stt] status=${mapped.status} code=${mapped.code}`);
      res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
    }
  });
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "\u0627\u0644\u0645\u0633\u0627\u0631 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F." });
  });
  return app;
}
async function startServer() {
  const app = createApiApp();
  const isProd = process.env.NODE_ENV === "production";
  const serveStatic = (process.env.SERVE_STATIC || "").trim().toLowerCase() !== "false";
  if (!serveStatic) {
    console.log("HIMAZZ AI running in API-only mode (SERVE_STATIC=false).");
  } else if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir, { index: false }));
    app.get("*", (req, res) => {
      const requested = path.resolve(distDir, "." + req.path);
      if (requested.startsWith(distDir + path.sep) && fs.existsSync(requested) && fs.statSync(requested).isFile()) {
        res.sendFile(requested);
        return;
      }
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`HIMAZZ AI server listening on http://localhost:${PORT}`);
  });
}
var isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  startServer().catch((err) => {
    console.error("Failed to start HIMAZZ AI server:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
export {
  BACKUP_CHAT_MODEL,
  CHAT_MODEL,
  ExpressionTagStreamParser,
  HIMAZZ_IDENTITY_AR,
  OPENAI_TTS_MODEL,
  STT_MODEL,
  TTS_BACKUP_MODEL,
  TTS_MODEL,
  classifyQuestionComplexity,
  createApiApp
};
