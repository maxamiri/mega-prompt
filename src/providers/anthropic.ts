import type { ProviderConfig } from "../mega-prompt.js";
import { apiFetch, authHeaders, parseOpenAIResponse } from "./http.js";
import type { ProviderAdapter, ProviderModel, ProviderRequest, FetchFn } from "./types.js";

export class AnthropicAdapter implements ProviderAdapter {
  readonly name = "anthropic";

  constructor(private readonly fetchFn: FetchFn = fetch) {}

  async fetchModels(config: ProviderConfig): Promise<ProviderModel[]> {
    if (!config.models_endpoint) return [];
    const data = await apiFetch<{ data?: ProviderModel[] }>(config.models_endpoint, authHeaders(config), this.fetchFn);
    return data?.data ?? [];
  }

  async fetchZdrModelIds(): Promise<Set<string> | null> { return null; }
  async fetchBestSubprovider(): Promise<string | null> { return null; }

  prepareRequest(config: ProviderConfig, request: ProviderRequest) {
    return {
      endpoint: config.endpoint!,
      headers: authHeaders(config),
      payload: {
        model: request.model,
        max_tokens: config.default_max_tokens ?? 8192,
        messages: [{ role: "user", content: request.prompt }],
      },
    };
  }

  parseResponse = parseOpenAIResponse;
}