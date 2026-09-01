import type { ProviderConfig } from "../mega-prompt.js";

export interface ProviderModel {
  id: string;
  name?: string;
  pricing?: { prompt?: number; completion?: number };
  context_length?: number;
  benchmarks?: { artificial_analysis?: { intelligence_index?: number } };
}

export interface ProviderRequest {
  model: string;
  prompt: string;
  reasoning?: string | null;
  enforceZdr?: boolean;
  routingProvider?: string | null;
}

export interface FetchFn {
  (url: string | URL, init?: RequestInit): Promise<Response>;
}

export const defaultFetch: FetchFn = (url, init) => fetch(url, init);

export async function apiFetch<T>(
  url: string,
  headers: Record<string, string>,
  fetchFn: FetchFn = defaultFetch
): Promise<T | null> {
  try {
    const res = await fetchFn(url, { headers });
    if (res.ok) return await res.json() as T;
  } catch (e) {
    console.log(`  Warning: could not fetch from ${url}: ${e}`);
  }
  return null;
}

export function authHeaders(config: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = { ...(config.headers ?? {}) };
  const key = config.api_key_env ? process.env[config.api_key_env] : undefined;
  if (key) {
    const name = config.auth_header ?? "Authorization";
    headers[name] = name === "Authorization" ? `Bearer ${key}` : key;
  }
  if (config.anthropic_version) headers["anthropic-version"] = config.anthropic_version;
  return headers;
}