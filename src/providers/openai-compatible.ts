import type { ProviderConfig } from "../mega-prompt.js";
import { apiFetch, authHeaders, parseOpenAIResponse } from "./http.js";
import type { ProviderAdapter, ProviderModel, ProviderRequest, FetchFn } from "./types.js";

export class OpenAICompatibleAdapter implements ProviderAdapter {
  constructor(
    public readonly name: string,
    private readonly fetchFn: FetchFn = fetch
  ) {}

  async fetchModels(config: ProviderConfig): Promise<ProviderModel[]> {
    if (!config.models_endpoint) return [];
    const data = await apiFetch<{ data?: ProviderModel[]; models?: ProviderModel[] }>(
      config.models_endpoint, authHeaders(config), this.fetchFn
    );
    return data?.data ?? data?.models ?? [];
  }

  async fetchZdrModelIds(): Promise<Set<string> | null> { return null; }
  async fetchBestSubprovider(): Promise<string | null> { return null; }

  prepareRequest(config: ProviderConfig, request: ProviderRequest) {
    const payload: Record<string, unknown> = {
      model: request.model,
      messages: [{ role: "user", content: request.prompt }],
    };
    if (request.reasoning && config.supports?.reasoning) {
      if (config.settings?.reasoning_parameter === "reasoning_effort") {
        payload.reasoning_effort = request.reasoning;
      } else {
        payload.reasoning = { effort: request.reasoning };
      }
    }
    return { endpoint: config.endpoint!, headers: authHeaders(config), payload };
  }

  parseResponse = parseOpenAIResponse;
}