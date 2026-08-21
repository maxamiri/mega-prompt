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

export interface PreparedRequest {
  endpoint: string;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
}

export interface ParsedResponse {
  content: string;
  reasoning: string;
}

export interface FetchFn {
  (url: string | URL, init?: RequestInit): Promise<Response>;
}

export interface ProviderAdapter {
  readonly name: string;
  fetchModels(config: ProviderConfig): Promise<ProviderModel[]>;
  fetchZdrModelIds(config: ProviderConfig): Promise<Set<string> | null>;
  fetchBestSubprovider(config: ProviderConfig, modelId: string, minUptime?: number): Promise<string | null>;
  prepareRequest(config: ProviderConfig, request: ProviderRequest): PreparedRequest;
  parseResponse(json: Record<string, unknown>): ParsedResponse;
}