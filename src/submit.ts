import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ProviderConfig as _ProviderConfig } from "./mega-prompt.js";
import { getProviderAdapter } from "./providers/index.js";
import type { ProviderModel, FetchFn } from "./providers/types.js";
export type ProviderConfig = _ProviderConfig;

export type OpenRouterModel = ProviderModel;

export function loadProviders(providerFile?: string): Record<string, ProviderConfig> {
  const filePath = providerFile ?? join(import.meta.dir, "..", "providers.json");
  if (!existsSync(filePath)) {
    console.log(`Warning: providers file not found at ${filePath}`);
    return {};
  }
  return JSON.parse(readFileSync(filePath, "utf-8"));
}

export function resolveProvider(name: string, providers: Record<string, ProviderConfig>): ProviderConfig {
  if (providers[name]) return { ...providers[name], _name: name };
  for (const [key, val] of Object.entries(providers)) {
    if (key.toLowerCase() === name.toLowerCase()) return { ...val, _name: name };
  }
  const available = Object.keys(providers).sort().join(", ");
  console.log(`Error: provider '${name}' not found. Available: ${available}`);
  process.exit(1);
}

/** Library-safe provider resolution for callers that cannot terminate the process. */
export function resolveProviderLib(name: string, providers: Record<string, ProviderConfig>): ProviderConfig {
  if (providers[name]) return { ...providers[name], _name: name };
  for (const [key, val] of Object.entries(providers)) {
    if (key.toLowerCase() === name.toLowerCase()) return { ...val, _name: name };
  }
  const available = Object.keys(providers).sort().join(", ");
  throw new Error(`Provider '${name}' not found. Available: ${available}`);
}

export function displayProviderModels(
  models: OpenRouterModel[],
  provCfg: ProviderConfig,
  sortBy?: string
): OpenRouterModel[] {
  const supports = provCfg.supports ?? {};
  const sortOpts = supports.model_sorting ?? [];

  let display = [...models];
  if (sortBy === "intelligence" && sortOpts.includes("intelligence")) {
    display.sort((a, b) => {
      const ia = a.benchmarks?.artificial_analysis?.intelligence_index;
      const ib = b.benchmarks?.artificial_analysis?.intelligence_index;
      return (ib ?? 0) - (ia ?? 0);
    });
  } else if (sortBy === "price" && sortOpts.includes("price")) {
    display.sort((a, b) => {
      const pa = (a.pricing?.prompt ?? 0) + (a.pricing?.completion ?? 0);
      const pb = (b.pricing?.prompt ?? 0) + (b.pricing?.completion ?? 0);
      return pa - pb;
    });
  } else {
    display.sort((a, b) => (a.id ?? "").localeCompare(b.id ?? ""));
  }

  const hasPrice = sortOpts.includes("price");
  const hasContext = supports.context_length;
  let header = `${"Rank".padEnd(4)} ${"Model ID".padEnd(40)}`;
  if (hasPrice) header += ` ${"Price/1M".padEnd(12)}`;
  if (hasContext) header += ` ${"Context".padEnd(8)}`;
  header += ` Name`;
  console.log(`\n${header}`);
  console.log("-".repeat(header.length));

  for (let i = 0; i < Math.min(display.length, 50); i++) {
    const m = display[i];
    const mid = m.id ?? "?";
    const name = (m.name ?? mid).slice(0, 30);
    let row = `${(i + 1).toString().padEnd(4)} ${mid.padEnd(40)}`;
    if (hasPrice) {
      const p = m.pricing ?? {};
      const pp = parseFloat((p.prompt ?? 0).toString()) * 1e6;
      const cp = parseFloat((p.completion ?? 0).toString()) * 1e6;
      const fmt = (v: number) => {
        if (v === 0) return "0";
        if (Number.isInteger(v)) return v.toString();
        if (v < 0.01) return v.toFixed(4);
        if (v < 0.1) return v.toFixed(3);
        return v.toFixed(2).replace(/\.?0+$/, "");
      };
      row += ` ${`${fmt(pp)}/${fmt(cp)}`.padEnd(12)}`;
    }
    if (hasContext) {
      let ctxS = "?";
      const ctx = m.context_length;
      if (ctx) {
        const v = Number(ctx);
        ctxS = v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1).replace(".0", "")}M` :
               v >= 1_000 ? `${(v / 1_000).toFixed(1).replace(".0", "")}K` : v.toString();
      }
      row += ` ${ctxS.padEnd(8)}`;
    }
    row += ` ${name}`;
    console.log(row);
  }

  return display;
}

export async function fetchProviderModels(
  provCfg: ProviderConfig,
  fetchFn?: FetchFn
): Promise<OpenRouterModel[]> {
  const adapter = getProviderAdapter(provCfg, fetchFn);
  return adapter.fetchModels(provCfg);
}

export async function fetchZdrModelIds(
  provCfg: ProviderConfig,
  fetchFn?: FetchFn
): Promise<Set<string> | null> {
  const adapter = getProviderAdapter(provCfg, fetchFn);
  return adapter.fetchZdrModelIds(provCfg);
}

export function fetchPricing(models: OpenRouterModel[]): Map<string, [number, number]> {
  const pricing = new Map<string, [number, number]>();
  for (const m of models) {
    if (!m.id) continue;
    const p = m.pricing ?? {};
    const promptPrice = parseFloat(p.prompt?.toString() ?? "0") || 0;
    const completionPrice = parseFloat(p.completion?.toString() ?? "0") || 0;
    pricing.set(m.id, [promptPrice, completionPrice]);
  }
  return pricing;
}

export async function fetchBestSubprovider(
  modelId: string,
  provCfg: ProviderConfig,
  minUptime = 90.0,
  fetchFn?: FetchFn
): Promise<string | null> {
  const adapter = getProviderAdapter(provCfg, fetchFn);
  return adapter.fetchBestSubprovider(provCfg, modelId, minUptime);
}
