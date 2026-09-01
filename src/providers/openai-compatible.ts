import type { ProviderConfig } from "../mega-prompt.js";
import { apiFetch, authHeaders } from "./http.js";
import type { ProviderAdapter, ProviderModel, FetchFn } from "./types.js";

/** Model-listing only; generation now goes through Mastra (src/model-resolution.ts). */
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
}