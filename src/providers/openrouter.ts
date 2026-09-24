import type { ProviderConfig } from "../mega-prompt.js";
import { apiFetch, authHeaders } from "./http.js";
import type { ProviderAdapter, ProviderModel, ProviderRequest, FetchFn } from "./types.js";

interface Endpoint { status?: number; uptime_last_1d?: number; uptime_last_30m?: number; pricing?: { prompt?: number; completion?: number }; tag?: string }

/** Model-listing, ZDR-eligibility, and subprovider lookups. Generation now goes through
 * Mastra (src/model-resolution.ts), which reuses buildOpenRouterProviderOptions below. */
export class OpenRouterAdapter implements ProviderAdapter {
  readonly name = "openrouter";

  constructor(private readonly fetchFn: FetchFn = fetch) {}

  async fetchModels(config: ProviderConfig): Promise<ProviderModel[]> {
    if (!config.models_endpoint) return [];
    const data = await apiFetch<{ data?: ProviderModel[] }>(config.models_endpoint, authHeaders(config), this.fetchFn);
    return data?.data ?? [];
  }

  async fetchZdrModelIds(config: ProviderConfig): Promise<Set<string> | null> {
    if (!config.zdr_endpoint) return null;
    const data = await apiFetch<{ data?: Array<{ model_id?: string }> }>(config.zdr_endpoint, authHeaders(config), this.fetchFn);
    return data?.data ? new Set(data.data.flatMap(item => item.model_id ? [item.model_id] : [])) : null;
  }

  async fetchBestSubprovider(config: ProviderConfig, modelId: string, minUptime = 90): Promise<string | null> {
    if (!config.provider_endpoint_template) return null;
    const url = config.provider_endpoint_template.replace("{model_id}", modelId);
    const data = await apiFetch<{ data?: { endpoints?: Endpoint[] } }>(url, authHeaders(config), this.fetchFn);
    const endpoints = data?.data?.endpoints ?? [];
    const healthy = endpoints.filter(ep => (ep.status === undefined || ep.status === 0) &&
      (ep.uptime_last_1d ?? ep.uptime_last_30m ?? 100) >= minUptime);
    const pool = healthy.length ? healthy : endpoints;
    if (!pool.length) return null;
    const best = pool.reduce((a, b) =>
      ((a.pricing?.prompt ?? 0) + (a.pricing?.completion ?? 0)) <=
      ((b.pricing?.prompt ?? 0) + (b.pricing?.completion ?? 0)) ? a : b
    );
    return (best.tag ?? "").split("/")[0] || null;
  }

}

/** OpenRouter's ZDR-enforcement / provider-routing decision logic, used by Mastra model
 * resolution (src/model-resolution.ts) to build the outgoing `provider` request field. */
export function buildOpenRouterProviderOptions(
  config: ProviderConfig,
  request: Pick<ProviderRequest, "enforceZdr" | "reasoning" | "routingProvider" | "routing">
): Record<string, unknown> | undefined {
  const provider: Record<string, unknown> = {};
  const settings = config.settings ?? {};
  const zdr = request.enforceZdr ?? settings.zdr;
  if (zdr !== undefined) provider.zdr = zdr;
  if (request.reasoning) provider.require_parameters = true;
  if (request.routingProvider) provider.order = [request.routingProvider];
  else if (settings.routing === "cheapest-healthy") provider.sort = "price";
  // Configured routing fields win over the derived ones, unchanged.
  Object.assign(provider, request.routing ?? {});
  return Object.keys(provider).length ? provider : undefined;
}