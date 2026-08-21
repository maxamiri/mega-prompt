import type { ProviderConfig } from "../mega-prompt.js";
import { OpenRouterAdapter } from "./openrouter.js";
import { OpenAICompatibleAdapter } from "./openai-compatible.js";
import { AnthropicAdapter } from "./anthropic.js";
import type { ProviderAdapter, FetchFn } from "./types.js";

export function createAdapters(fetchFn: FetchFn = fetch): Map<string, ProviderAdapter> {
  return new Map<string, ProviderAdapter>([
    ["openrouter", new OpenRouterAdapter(fetchFn)],
    ["openai", new OpenAICompatibleAdapter("openai", fetchFn)],
    ["google", new OpenAICompatibleAdapter("google", fetchFn)],
    ["ollama", new OpenAICompatibleAdapter("ollama", fetchFn)],
    ["custom_openai_compatible", new OpenAICompatibleAdapter("openai-compatible", fetchFn)],
    ["openai-compatible", new OpenAICompatibleAdapter("openai-compatible", fetchFn)],
    ["anthropic", new AnthropicAdapter(fetchFn)],
  ]);
}

const defaultAdapters = createAdapters();

export function getProviderAdapter(config: ProviderConfig, fetchFn?: FetchFn): ProviderAdapter {
  const adapters = fetchFn ? createAdapters(fetchFn) : defaultAdapters;
  const key = config.adapter ?? config._name ?? "custom_openai_compatible";
  return adapters.get(key.toLowerCase()) ?? new OpenAICompatibleAdapter(key, fetchFn);
}