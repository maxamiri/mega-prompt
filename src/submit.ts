import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderConfig as _ProviderConfig } from "./mega-prompt.js";
import { getProviderAdapter, createAdapters } from "./providers/index.js";
import type { ProviderModel, FetchFn, ProviderAdapter } from "./providers/types.js";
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

export interface SubmissionResult {
  success: boolean;
  outputFiles: string[];
  responsePath?: string;
  error?: string;
}

export async function submitToApi(
  prompt: string,
  model: string,
  provCfg: ProviderConfig,
  timestamp: string,
  outputDir: string,
  reasoning?: string | null,
  enforceZdr?: boolean,
  routingProvider?: string | null,
  pricingMap?: Map<string, [number, number]>,
  requestTimeout?: number,
  fetchFn?: FetchFn
): Promise<SubmissionResult> {
  const provName = provCfg._name ?? "api";
  const label = `[${model} @ ${provName}]`;

  const adapter = getProviderAdapter(provCfg, fetchFn);
  const prepared = adapter.prepareRequest(provCfg, { model, prompt, reasoning, enforceZdr, routingProvider });
  if (provCfg.default_max_tokens && !prepared.payload.max_tokens) prepared.payload.max_tokens = provCfg.default_max_tokens;

  const modelSlug = model.replace(/\//g, "-");
  const reasoningStr = reasoning ?? "none";
  const baseName = `mega-reply-${modelSlug}-${reasoningStr}-${timestamp}`;

  let lastErr: string | undefined;
  let resJson: Record<string, unknown> | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await (fetchFn ?? fetch)(prepared.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...prepared.headers },
        body: JSON.stringify(prepared.payload),
        signal: AbortSignal.timeout((requestTimeout ?? 300) * 1000),
      });
      if (!response.ok) {
        lastErr = `HTTP ${response.status}\n\n${await response.text()}`;
        if (response.status >= 500 || response.status === 429) continue;
        break;
      }
      const text = await response.text();
      if (!text.trim()) {
        lastErr = `HTTP 200 but empty response body`;
        continue;
      }
      resJson = JSON.parse(text);
      break;
    } catch (e: any) {
      lastErr = `Request failed: ${e.message ?? e}`;
      if (attempt === 0) continue;
    }
  }

  if (!resJson) {
    console.log(`${label} Error: request failed after retry`);
    const debugPath = join(outputDir, `${baseName}_debug.txt`);
    writeFileSync(debugPath, lastErr ?? "unknown error");
    console.log(`${label} Saved raw response to ${debugPath}`);
    return {
      success: false,
      outputFiles: [debugPath],
      error: lastErr ?? "unknown error",
    };
  }

  const parsed = adapter.parseResponse(resJson);
  const content = parsed.content;
  const reasoningContent = parsed.reasoning;

  const outPath = join(outputDir, `${baseName}.txt`);
  const outputFiles = [outPath];
  writeFileSync(outPath, String(content));
  console.log(`${label} Saved response to ${outPath}`);

  if (reasoningContent) {
    const thinkPath = join(outputDir, `${baseName}_think.txt`);
    outputFiles.push(thinkPath);
    writeFileSync(thinkPath, `Reasoning trace — ${model} (${reasoningStr}, ${timestamp})\n\n${reasoningContent}`);
    console.log(`${label} Saved reasoning trace to ${thinkPath}`);
  }

  const usage = (resJson.usage ?? {}) as Record<string, number>;
  const promptTok = usage.prompt_tokens ?? usage.input_tokens;
  const completTok = usage.completion_tokens ?? usage.output_tokens;
  if (promptTok || completTok) {
    const pt = promptTok ?? 0;
    const ct = completTok ?? 0;
    const [pinPrice, poutPrice] = pricingMap?.get(model) ?? [0, 0];
    const inCost = pt * pinPrice;
    const outCost = ct * poutPrice;
    const totalCost = inCost + outCost;
    console.log(`\n${label} Token usage & cost:`);
    console.log(`  Input  : ${pt.toLocaleString().padStart(10)} tokens  x $${pinPrice.toFixed(8)}  = $${inCost.toFixed(6)}`);
    console.log(`  Output : ${ct.toLocaleString().padStart(10)} tokens  x $${poutPrice.toFixed(8)}  = $${outCost.toFixed(6)}`);
    console.log(`  Total  : ${(pt + ct).toLocaleString().padStart(10)} tokens               = $${totalCost.toFixed(6)}`);
  }

  return {
    success: true,
    outputFiles,
    responsePath: outPath,
  };
}
