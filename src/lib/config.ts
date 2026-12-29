/**
 * Frontend-only runtime configuration.
 * NEVER place API keys or server secrets in VITE_* variables or this file.
 *
 * When VITE_API_BASE_URL is unset/empty, all API calls stay same-origin (`/api/...`).
 */
export function normalizeApiBaseUrl(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function readViteApiBaseUrl(): string {
  try {
    return normalizeApiBaseUrl(
      (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL
    );
  } catch {
    return '';
  }
}

export const API_BASE_URL = readViteApiBaseUrl();

export function apiUrl(path: string, baseOverride?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = baseOverride !== undefined ? normalizeApiBaseUrl(baseOverride) : API_BASE_URL;
  if (!base) return normalizedPath;
  return `${base}${normalizedPath}`;
}

export function isExternalApiConfigured(baseOverride?: string): boolean {
  const base = baseOverride !== undefined ? normalizeApiBaseUrl(baseOverride) : API_BASE_URL;
  return base.length > 0;
}
