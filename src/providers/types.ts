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
  routing?: Record<string, unknown>;
}

export interface FetchFn {
  (url: string | URL, init?: RequestInit): Promise<Response>;
}

/** Model-listing / ZDR-eligibility / subprovider-lookup only. Generation requests go
 * through Mastra model resolution (src/model-resolution.ts), not through adapters. */
export interface ProviderAdapter {
  readonly name: string;
  fetchModels(config: ProviderConfig): Promise<ProviderModel[]>;
  fetchZdrModelIds(config: ProviderConfig): Promise<Set<string> | null>;
  fetchBestSubprovider(config: ProviderConfig, modelId: string, minUptime?: number): Promise<string | null>;
}