import { join } from "node:path";
import { writeFileSync } from "node:fs";
import type { MegaPromptConfig, SubmissionConfig } from "./mega-prompt.js";
import {
  ProviderConfig,
  OpenRouterModel,
  fetchProviderModels,
  fetchZdrModelIds,
  fetchPricing,
  fetchBestSubprovider,
  resolveProviderLib,
  displayProviderModels,
} from "./submit.js";
import {
  agentHasMutatingTools,
  normalizeAgentModel,
  runMastraAgent,
  saveAgentResult,
  type AgentRunner,
  type AgentRunResult,
  type AgentToolEvent,
} from "./agent.js";
import { canSendReasoning, endpointBase, resolveReasoning } from "./model-resolution.js";

export type ModelSelection = [string, string | null];

interface SubmitArgs {
  models?: string | string[];
  provider?: string;
  reasoning?: string;
  noZdr: boolean;
  mode?: "completion" | "agent";
}

type PromptFn = (prompt: string) => Promise<string>;

function isTTY(): boolean {
  return Boolean(process.stdin.isTTY);
}

const defaultPrompt: PromptFn = async (p: string) => (await globalThis.prompt(p) ?? "").trim();

export function fuzzyMatchModel(query: string, models: OpenRouterModel[]): string {
  const q = query.trim().toLowerCase();
  if (q.includes("/")) return query.trim();

  for (const m of models) {
    if ((m.id ?? "").toLowerCase() === q) return m.id;
  }

  const matches = models.filter(
    m => (m.id ?? "").toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q)
  );
  if (matches.length > 0) return matches[0].id;

  return query.trim();
}

export async function interactiveModelPicker(
  models: OpenRouterModel[],
  provCfg: ProviderConfig,
  promptPrefix = "",
  promptFn: PromptFn = defaultPrompt
): Promise<string> {
  const supports = provCfg.supports ?? {};
  const sortOpts = supports.model_sorting ?? [];

  let display: OpenRouterModel[];
  if (sortOpts.length > 0 && isTTY()) {
    const sortQ = (await promptFn(`${promptPrefix}Sort models? (i)ntelligence / (p)rice / enter=alphabetical: `)).toLowerCase();
    if (sortQ === "i" && sortOpts.includes("intelligence")) {
      display = displayProviderModels(models, provCfg, "intelligence");
    } else if (sortQ === "p" && sortOpts.includes("price")) {
      display = displayProviderModels(models, provCfg, "price");
    } else {
      display = displayProviderModels(models, provCfg);
    }
  } else {
    display = displayProviderModels(models, provCfg);
  }

  while (true) {
    console.log(`\n${promptPrefix}Available models (${display.length} total):`);
    const limit = 20;
    for (let i = 0; i < Math.min(display.length, limit); i++) {
      const m = display[i];
      const name = (m.name ?? m.id ?? "?").slice(0, 40);
      console.log(`  ${(i + 1).toString().padStart(2)}. ${m.id}  (${name})`);
    }
    if (display.length > limit) console.log(`  ... and ${display.length - limit} more`);

    console.log(`\n${promptPrefix}Options:`);
    console.log("  - Enter a number (1-N) to select a model.");
    console.log("  - Type a search query to filter.");
    console.log("  - Enter a custom model ID directly.");

    const choice = await promptFn(`${promptPrefix}Your choice [default: 1]: `);
    if (!choice) return display[0].id;
    if (/^\d+$/.test(choice)) {
      const val = parseInt(choice, 10) - 1;
      if (val >= 0 && val < display.length) return display[val].id;
      console.log(`  Error: choice out of range (1-${display.length}).`);
      continue;
    }
    if (choice.includes("/")) return choice.trim();

    const q = choice.toLowerCase();
    const matches = display.filter(
      m => (m.id ?? "").toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q)
    );
    if (matches.length > 0) {
      console.log(`\n  Found ${matches.length} matching models:`);
      for (let i = 0; i < Math.min(matches.length, 15); i++) {
        console.log(`  ${(i + 1).toString().padStart(2)}. ${matches[i].id}  (${matches[i].name ?? ""})`);
      }
      const sub = await promptFn(`  Select (1-${Math.min(matches.length, 15)}), or enter to search again: `);
      if (/^\d+$/.test(sub)) {
        const val = parseInt(sub, 10) - 1;
        if (val >= 0 && val < Math.min(matches.length, 15)) return matches[val].id;
      }
    } else {
      console.log(`  No models matching '${choice}'.`);
    }
  }
}

export async function promptModelSelection(
  modelsList: OpenRouterModel[],
  provCfg: ProviderConfig,
  defaultReasoning: string,
  promptFn: PromptFn = defaultPrompt
): Promise<ModelSelection[]> {
  const numRaw = await promptFn("How many models? [default: 3]: ");
  const num = /^\d+$/.test(numRaw) && parseInt(numRaw, 10) > 0 ? parseInt(numRaw, 10) : 3;

  const selected: ModelSelection[] = [];
  const levels = ["none", "low", "medium", "high"];
  for (let i = 0; i < num; i++) {
    console.log(`\n--- Selecting model ${i + 1} of ${num} ---`);
    const modelId = await interactiveModelPicker(modelsList, provCfg, "", promptFn);

    // A provider that cannot send a reasoning level gets none, without asking.
    if (!canSendReasoning(provCfg)) {
      selected.push([modelId, null]);
      continue;
    }
    const defaultIndex = Math.max(levels.indexOf(defaultReasoning), 0) + 1;
    console.log(`\nReasoning effort for '${modelId}':`);
    console.log("  1. None (handled by model)  2. Low  3. Medium  4. High");
    const r = await promptFn(`Choice (1-4) [default: ${defaultIndex}]: `);
    const choice = /^[1-4]$/.test(r) ? levels[parseInt(r, 10) - 1] : defaultReasoning;
    const reasoning = choice !== "none" ? choice : null;

    selected.push([modelId, reasoning]);
  }
  return selected;
}

export function normalizeReasoningList(selected: (string | ModelSelection)[], reasoningValue: string): ModelSelection[] {
  return selected.map(item => {
    if (Array.isArray(item)) {
      const [mid, r] = item;
      return [mid, r && r !== "none" ? r : null] as ModelSelection;
    }
    return [item, reasoningValue !== "none" ? reasoningValue : null] as ModelSelection;
  });
}

// Library-friendly version that throws errors instead of calling process.exit
export async function selectModelsLib(
  args: SubmitArgs,
  subCfg: SubmissionConfig,
  provCfg: ProviderConfig,
  fetchFn?: typeof fetch,
  promptFn: PromptFn = defaultPrompt
): Promise<ModelSelection[]> {
  const supports = provCfg.supports ?? {};
  const reasoningValue = resolveReasoning(args.reasoning ?? subCfg.reasoning ?? subCfg.default_reasoning, provCfg) ?? "none";

  let modelsRaw: string[];
  if (args.models) {
    modelsRaw = Array.isArray(args.models)
      ? args.models.map(t => t.trim()).filter(Boolean)
      : args.models.split(",").map(t => t.trim()).filter(Boolean);
  } else {
    modelsRaw = (subCfg.models && subCfg.models.length > 0 ? subCfg.models : subCfg.default_models) ?? [];
  }

  if (modelsRaw.length > 0) {
    const fetched = supports.models_listing ? await fetchProviderModels(provCfg, fetchFn) : [];
    const resolved = modelsRaw.map(term => (fetched.length > 0 ? fuzzyMatchModel(term, fetched) : term));
    return normalizeReasoningList(resolved, reasoningValue);
  }

  const interactive = subCfg.interactive ?? true;
  if (!isTTY() || !interactive) {
    throw new Error("No models configured and not in an interactive TTY. Specify --models or add 'models' to the submission block.");
  }

  console.log("\nNo models configured.  Fetching available models from provider for interactive selection...");
  const modelsList = supports.models_listing ? await fetchProviderModels(provCfg, fetchFn) : [];
  if (modelsList.length === 0) {
    console.log("  Could not fetch model list.  Enter model IDs manually.");
    const raw = await promptFn("  Model IDs (comma-separated): ");
    if (!raw) throw new Error("No model IDs provided");
    modelsRaw = raw.split(",").map(t => t.trim()).filter(Boolean);
    return normalizeReasoningList(modelsRaw, reasoningValue);
  }

  const picked = await promptModelSelection(modelsList, provCfg, reasoningValue, promptFn);
  return normalizeReasoningList(picked, reasoningValue);
}

export async function selectModels(
  args: SubmitArgs,
  subCfg: SubmissionConfig,
  provCfg: ProviderConfig,
  fetchFn?: typeof fetch,
  promptFn: PromptFn = defaultPrompt
): Promise<ModelSelection[]> {
  try {
    return await selectModelsLib(args, subCfg, provCfg, fetchFn, promptFn);
  } catch (e: any) {
    console.log(e.message);
    process.exit(1);
  }
}

export function resolveSubmissionConfig(
  cfg: MegaPromptConfig,
  args: { provider?: string },
  providers: Record<string, ProviderConfig>
): [ProviderConfig, SubmissionConfig] | [null, null] {
  const sub = cfg.submission;
  if (!sub) return [null, null];

  const providerName = args.provider || sub.provider;
  if (providerName) {
    const provCfg = resolveProviderLib(providerName, providers);
    return [provCfg, { ...sub }];
  }

  // Legacy inline format (backward compat): submission block carries
  // api_key_env/endpoint directly instead of referencing a named provider.
  if (sub.api_key_env || sub.endpoint) {
    // The OpenRouter lookup URLs (models, ZDR list, upstream endpoints) derive from the
    // configured endpoint, so an OpenRouter-compatible gateway elsewhere (for example one on
    // a container's host) is used for everything, not just for generation.
    const endpoint = sub.endpoint ?? "https://openrouter.ai/api/v1/chat/completions";
    const base = endpointBase(endpoint).replace(/\/+$/, "");
    const provCfg: ProviderConfig = {
      _name: "inline",
      adapter: "openrouter",
      endpoint,
      api_key_env: sub.api_key_env ?? "OPENROUTER_API_KEY",
      models_endpoint: sub.models_endpoint ?? `${base}/models`,
      headers: { "Content-Type": "application/json" },
      supports: {
        reasoning: true,
        zdr: sub.enforce_zdr ?? true,
        provider_routing: true,
        context_length: true,
        model_sorting: ["intelligence", "price"],
        models_listing: true,
      },
      zdr_endpoint: `${base}/endpoints/zdr`,
      provider_endpoint_template: `${base}/models/{model_id}/endpoints`,
    };
    return [provCfg, { ...sub }];
  }

  return [null, null];
}

export function resolveSubmissionConfigLib(
  cfg: MegaPromptConfig,
  args: { provider?: string },
  providers: Record<string, ProviderConfig>
): [ProviderConfig, SubmissionConfig] {
  const result = resolveSubmissionConfig(cfg, args, providers);
  if (!result[0] || !result[1]) {
    throw new Error("Submission block must specify 'provider' name or inline 'api_key_env'/'endpoint'.");
  }
  return result as [ProviderConfig, SubmissionConfig];
}

/** The output-token limit for a submission: `submission.max_output_tokens` (which the
 * CLI/MCP override writes into), then the provider's `default_max_tokens`, then none. */
export function resolveMaxOutputTokens(subCfg: SubmissionConfig, provCfg?: ProviderConfig): number | undefined {
  return subCfg.max_output_tokens ?? provCfg?.default_max_tokens ?? undefined;
}

/** The cheapest healthy OpenRouter upstream to pin, shared by both modes. Skipped when
 * submission.provider_routing sets its own `order`, which would replace it anyway. */
async function pickRoutingProvider(
  modelId: string,
  provCfg: ProviderConfig,
  subCfg: SubmissionConfig,
  fetchFn: typeof fetch | undefined
): Promise<string | null> {
  if (!provCfg.supports?.provider_routing || subCfg.provider_routing?.order) return null;
  return fetchBestSubprovider(modelId, provCfg, subCfg.min_provider_uptime ?? 90.0, fetchFn);
}

/** ZDR-enforcement decision, shared between completion mode's per-model fan-out
 * (checkAndSubmitLib) and agent mode (handleAgentSubmissionLib) so both modes apply
 * the same ZDR policy instead of agent mode silently ignoring it. */
async function decideZdrEnforcement(
  modelId: string,
  provCfg: ProviderConfig,
  subCfg: SubmissionConfig,
  noZdrFlag: boolean,
  zdrModels: Set<string> | null,
  promptFn: PromptFn
): Promise<{ enforceZdr: boolean; skip: boolean }> {
  const supports = provCfg.supports ?? {};
  const enforceZdrDefault = subCfg.enforce_zdr ?? Boolean(provCfg.settings?.zdr ?? true);
  const interactiveDefault = subCfg.interactive ?? true;

  if (!supports.zdr || !enforceZdrDefault) return { enforceZdr: false, skip: false };
  if (zdrModels === null) return { enforceZdr: noZdrFlag ? false : enforceZdrDefault, skip: false };
  if (zdrModels.has(modelId)) return { enforceZdr: enforceZdrDefault, skip: false };

  console.log(`\n[Warning] '${modelId}' does not support ZDR.`);
  if (noZdrFlag) {
    console.log("  Proceeding without ZDR (--no-zdr).");
    return { enforceZdr: false, skip: false };
  }
  if (isTTY() && interactiveDefault) {
    const c = (await promptFn("  Submit without ZDR? (y/N): ")).toLowerCase();
    if (c === "y" || c === "yes") return { enforceZdr: false, skip: false };
    console.log(`  Skipping ${modelId}.`);
    return { enforceZdr: enforceZdrDefault, skip: true };
  }
  console.log(`  Skipping ${modelId} (non-interactive).`);
  return { enforceZdr: enforceZdrDefault, skip: true };
}

/** Runs one model through the shared Mastra runner (no tools: completion mode) and
 * saves its output, mirroring what submitToApi used to do directly against the HTTP API. */
async function runAndSaveGeneration(
  prompt: string,
  job: { modelId: string; reasoning: string | null; enforceZdr: boolean; routingProvider: string | null },
  cfg: MegaPromptConfig,
  provCfg: ProviderConfig,
  subCfg: SubmissionConfig,
  timestamp: string,
  outputDir: string,
  pricingMap: Map<string, [number, number]>,
  fetchFn: typeof fetch | undefined,
  agentRunner: AgentRunner,
  onToken?: (modelId: string, text: string, kind?: "text" | "reasoning") => void
): Promise<{ success: boolean; outputFiles: string[]; responsePath?: string; usage?: Record<string, unknown>; error?: string }> {
  const provName = provCfg._name ?? "api";
  const label = `[${job.modelId} @ ${provName}]`;
  const reasoningStr = job.reasoning ?? "none";
  const baseName = `mega-reply-${job.modelId.replace(/\//g, "-")}-${reasoningStr}-${timestamp}`;

  let result: AgentRunResult;
  try {
    result = await agentRunner({
      prompt,
      model: job.modelId,
      reasoning: job.reasoning,
      config: cfg,
      providerConfig: provCfg,
      fetch: fetchFn,
      toolsEnabled: false,
      modelRequest: { enforceZdr: job.enforceZdr, reasoning: job.reasoning, routingProvider: job.routingProvider, routing: subCfg.provider_routing },
      idleTimeoutSeconds: subCfg.request_timeout,
      showReasoning: subCfg.show_reasoning,
      maxOutputTokens: resolveMaxOutputTokens(subCfg, provCfg),
      onToken: onToken ? (text, kind) => onToken(job.modelId, text, kind) : undefined,
    });
  } catch (e: any) {
    // AI SDK request failures (AI_APICallError) carry the HTTP status/raw body separately
    // from `.message`, which is often empty for a non-JSON error body — surface those too,
    // matching the detail the retired submitToApi used to write to the debug file.
    const message = e?.statusCode
      ? `HTTP ${e.statusCode}${e.responseBody ? `\n\n${e.responseBody}` : e.message ? `\n\n${e.message}` : ""}`
      : (e.message ?? String(e));
    console.log(`${label} Error: ${message}`);
    const debugPath = join(outputDir, `${baseName}_debug.txt`);
    writeFileSync(debugPath, message);
    console.log(`${label} Saved raw response to ${debugPath}`);
    return { success: false, outputFiles: [debugPath], error: message };
  }

  const saved = saveAgentResult(result, job.modelId, job.reasoning, timestamp, outputDir);
  if (saved.responseFiles.length > 0) console.log(`${label} Saved response to ${saved.responseFiles[0]}`);

  const usage = (result.usage ?? {}) as Record<string, number>;
  const promptTok = usage.promptTokens ?? usage.inputTokens ?? usage.prompt_tokens ?? usage.input_tokens;
  const completTok = usage.completionTokens ?? usage.outputTokens ?? usage.completion_tokens ?? usage.output_tokens;
  if (promptTok || completTok) {
    const pt = promptTok ?? 0;
    const ct = completTok ?? 0;
    const [pinPrice, poutPrice] = pricingMap.get(job.modelId) ?? [0, 0];
    const inCost = pt * pinPrice;
    const outCost = ct * poutPrice;
    const totalCost = inCost + outCost;
    console.log(`\n${label} Token usage & cost:`);
    console.log(`  Input  : ${pt.toLocaleString().padStart(10)} tokens  x $${pinPrice.toFixed(8)}  = $${inCost.toFixed(6)}`);
    console.log(`  Output : ${ct.toLocaleString().padStart(10)} tokens  x $${poutPrice.toFixed(8)}  = $${outCost.toFixed(6)}`);
    console.log(`  Total  : ${(pt + ct).toLocaleString().padStart(10)} tokens               = $${totalCost.toFixed(6)}`);
  }

  return {
    success: result.status === "completed",
    outputFiles: saved.outputFiles,
    responsePath: saved.responseFiles[0],
    usage: result.usage,
    error: result.status !== "completed" ? `run did not complete (status: ${result.status})` : undefined,
  };
}

// Library-friendly version that returns results instead of calling process.exit
export interface CheckAndSubmitResult {
  submitted: number;
  skipped: string[];
  errors: string[];
  outputFiles: string[];
  responseFiles: string[];
  usage?: Record<string, unknown>;
}

export async function checkAndSubmitLib(
  prompt: string,
  selectedModels: ModelSelection[],
  cfg: MegaPromptConfig,
  provCfg: ProviderConfig,
  subCfg: SubmissionConfig,
  timestamp: string,
  outputDir: string,
  noZdrFlag: boolean,
  fetchFn?: typeof fetch,
  agentRunner: AgentRunner = runMastraAgent,
  promptFn: PromptFn = defaultPrompt,
  onToken?: (modelId: string, text: string, kind?: "text" | "reasoning") => void
): Promise<CheckAndSubmitResult> {
  const supports = provCfg.supports ?? {};
  const zdrModels = supports.zdr ? await fetchZdrModelIds(provCfg, fetchFn) : null;
  const allModels = supports.context_length || supports.zdr ? await fetchProviderModels(provCfg, fetchFn) : [];
  const contextMap = new Map(allModels.map(m => [m.id, m.context_length]));
  const pricingMap = fetchPricing(allModels);

  const estimatedTokens = Math.floor(prompt.length / 3.3);
  const interactiveDefault = subCfg.interactive ?? true;

  interface Job {
    modelId: string;
    reasoning: string | null;
    enforceZdr: boolean;
    routingProvider: string | null;
  }
  const finalJobs: Job[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  const outputFiles: string[] = [];
  const responseFiles: string[] = [];

  for (const [modelId, reasoning] of selectedModels) {
    if (supports.context_length) {
      const limit = contextMap.get(modelId);
      if (limit) {
        const limitVal = Number(limit);
        if (estimatedTokens > limitVal) {
          console.log(
            `\n[Warning] Estimated prompt size (${estimatedTokens.toLocaleString()} tokens) ` +
            `exceeds '${modelId}' context limit (${limitVal.toLocaleString()}).`
          );
          if (isTTY() && interactiveDefault) {
            const c = (await defaultPrompt("  Approve anyway? (y/N): ")).toLowerCase();
            if (c !== "y" && c !== "yes") {
              console.log(`  Skipping ${modelId}.`);
              skipped.push(modelId);
              continue;
            }
          } else {
            console.log(`  Skipping ${modelId} (non-interactive).`);
            skipped.push(modelId);
            continue;
          }
        }
      }
    }

    const zdrDecision = await decideZdrEnforcement(modelId, provCfg, subCfg, noZdrFlag, zdrModels, promptFn);
    if (zdrDecision.skip) {
      skipped.push(modelId);
      continue;
    }

    const routingProvider = await pickRoutingProvider(modelId, provCfg, subCfg, fetchFn);
    if (routingProvider) console.log(`[${modelId}] Cheapest healthy provider: ${routingProvider}`);

    finalJobs.push({ modelId, reasoning, enforceZdr: zdrDecision.enforceZdr, routingProvider });
  }

  if (finalJobs.length === 0) {
    console.log("No models selected or approved.  Exiting.");
    return { submitted: 0, skipped, errors, outputFiles, responseFiles };
  }

  console.log(`\nSubmitting to ${finalJobs.length} model(s)...`);
  const results = await Promise.allSettled(finalJobs.map(job =>
    runAndSaveGeneration(prompt, job, cfg, provCfg, subCfg, timestamp, outputDir, pricingMap, fetchFn, agentRunner, onToken)
  ));

  let submitted = 0;
  let usage: Record<string, unknown> | undefined;
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const modelId = finalJobs[i].modelId;
    if (result.status === "fulfilled") {
      outputFiles.push(...result.value.outputFiles);
      if (result.value.responsePath) responseFiles.push(result.value.responsePath);
      if (result.value.success) {
        submitted++;
        if (result.value.usage) usage = result.value.usage;
      } else {
        errors.push(`[${modelId}] ${result.value.error ?? "submission failed"}`);
      }
    } else {
      errors.push(`[${modelId}] ${result.reason?.message ?? String(result.reason)}`);
    }
  }

  return { submitted, skipped, errors, outputFiles, responseFiles, usage };
}

export async function checkAndSubmit(
  prompt: string,
  selectedModels: ModelSelection[],
  cfg: MegaPromptConfig,
  provCfg: ProviderConfig,
  subCfg: SubmissionConfig,
  timestamp: string,
  outputDir: string,
  noZdrFlag: boolean,
  fetchFn?: typeof fetch
): Promise<void> {
  const result = await checkAndSubmitLib(prompt, selectedModels, cfg, provCfg, subCfg, timestamp, outputDir, noZdrFlag, fetchFn);
  if (result.submitted === 0 && result.errors.length === 0) {
    process.exit(0);
  }
  if (result.errors.length > 0) {
    console.log("Some submissions failed:", result.errors.join(", "));
    process.exit(1);
  }
}

// Library-friendly version that returns results instead of calling process.exit
export interface HandleSubmissionResult {
  success: boolean;
  provider?: string;
  models?: string[];
  error?: string;
  outputFiles?: string[];
  responseFiles?: string[];
  usage?: Record<string, unknown>;
}

async function handleAgentSubmissionLib(
  prompt: string,
  args: SubmitArgs,
  cfg: MegaPromptConfig,
  timestamp: string,
  outputDir: string,
  providers: Record<string, ProviderConfig>,
  runner: AgentRunner = runMastraAgent,
  promptFn: PromptFn = defaultPrompt,
  fetchFn?: typeof fetch,
  onToken?: (modelId: string, text: string, kind?: "text" | "reasoning") => void,
  onToolEvent?: (modelId: string, event: AgentToolEvent) => void
): Promise<HandleSubmissionResult> {
  const subCfg = cfg.submission ?? {};
  const rawModels = args.models
    ? (Array.isArray(args.models) ? args.models : args.models.split(","))
    : (subCfg.models && subCfg.models.length > 0 ? subCfg.models : subCfg.default_models) ?? [];
  const models = rawModels.map(model => model.trim()).filter(Boolean);
  if (models.length === 0) {
    throw new Error("Agent mode requires at least one model. Use provider/model syntax or configure submission.models.");
  }
  if (models.length > 1 && agentHasMutatingTools(cfg)) {
    throw new Error("Agent mode allows only one model when edit, write, or bash is enabled; concurrent agents could modify the same repository.");
  }

  const provider = args.provider ?? subCfg.provider;
  let providerConfig: ProviderConfig | undefined;
  // Same resolution path completion mode uses (named provider or legacy inline
  // api_key_env/endpoint) — does not require a non-empty providers.json for inline configs.
  if (provider || subCfg.endpoint) {
    const resolved = resolveSubmissionConfig(cfg, { provider }, providers);
    providerConfig = resolved[0] ?? undefined;
    if (providerConfig?.api_key_env && !process.env[providerConfig.api_key_env]) {
      throw new Error(`${providerConfig.api_key_env} is not set.`);
    }
  }
  const reasoning = resolveReasoning(args.reasoning ?? subCfg.reasoning ?? subCfg.default_reasoning, providerConfig);
  const canPrompt = isTTY() && subCfg.interactive !== false;
  const approve = canPrompt
    ? async ({ model, toolCallId, runId }: { model: string; toolCallId?: string; runId?: string }) => {
        const answer = await promptFn(`Approve agent tool call${toolCallId ? ` ${toolCallId}` : ""} for ${model}${runId ? ` (run ${runId})` : ""}? (y/N): `);
        return answer.toLowerCase() === "y" || answer.toLowerCase() === "yes";
      }
    : undefined;

  // Apply the same ZDR-enforcement policy completion mode applies (bug fix: agent mode
  // used to submit regardless of enforce_zdr/--no-zdr).
  const supports = providerConfig?.supports ?? {};
  const zdrModels = providerConfig && supports.zdr ? await fetchZdrModelIds(providerConfig, fetchFn) : null;

  const outputFiles: string[] = [];
  const responseFiles: string[] = [];
  const selectedModels: string[] = [];
  const skippedModels: string[] = [];
  const errors: string[] = [];
  let lastUsage: Record<string, unknown> | undefined;
  for (const rawModel of models) {
    // When a provider config with a real endpoint was resolved, model resolution
    // (src/model-resolution.ts) builds a real AI SDK model and sends the model id as
    // configured, unprefixed — like completion mode already does. The provider/model
    // magic-string prefix is only for Mastra's own model-string gateway, used when no
    // provider config is resolved at all (verified live: OpenRouter rejects an
    // openrouter/-prefixed plain model id as "not a valid model ID").
    const model = providerConfig ? rawModel.trim() : normalizeAgentModel(rawModel, provider);

    let enforceZdr = false;
    let routingProvider: string | null = null;
    if (providerConfig) {
      const zdrDecision = await decideZdrEnforcement(model, providerConfig, subCfg, args.noZdr, zdrModels, promptFn);
      if (zdrDecision.skip) {
        skippedModels.push(model);
        continue;
      }
      enforceZdr = zdrDecision.enforceZdr;
      routingProvider = await pickRoutingProvider(model, providerConfig, subCfg, fetchFn);
    }

    selectedModels.push(model);
    const baseName = `mega-reply-${model.replace(/\//g, "-")}-${reasoning ?? "none"}-${timestamp}`;
    let result: AgentRunResult;
    try {
      result = await runner({
        prompt,
        model,
        reasoning,
        config: cfg,
        providerConfig,
        approve,
        fetch: fetchFn,
        modelRequest: { enforceZdr, reasoning, routingProvider, routing: subCfg.provider_routing },
        idleTimeoutSeconds: subCfg.request_timeout,
        showReasoning: subCfg.show_reasoning,
        maxOutputTokens: resolveMaxOutputTokens(subCfg, providerConfig),
        onToken: onToken ? (text, kind) => onToken(model, text, kind) : undefined,
        onToolEvent: onToolEvent ? (event) => onToolEvent(model, event) : undefined,
      });
    } catch (e: any) {
      // Mirrors the debug-file behavior completion mode's runAndSaveGeneration has always
      // had: surface AI_APICallError's HTTP status/raw body (often absent from `.message`
      // for a non-JSON error body) and persist it, instead of the error only reaching the
      // caller as a string and never touching disk.
      const message = e?.statusCode
        ? `HTTP ${e.statusCode}${e.responseBody ? `\n\n${e.responseBody}` : e.message ? `\n\n${e.message}` : ""}`
        : (e.message ?? String(e));
      console.log(`[${model}] Error: ${message}`);
      const debugPath = join(outputDir, `${baseName}_debug.txt`);
      writeFileSync(debugPath, message);
      console.log(`[${model}] Saved raw response to ${debugPath}`);
      outputFiles.push(debugPath);
      errors.push(`[${model}] ${message}`);
      continue;
    }
    const saved = saveAgentResult(result, model, reasoning, timestamp, outputDir);
    outputFiles.push(...saved.outputFiles);
    responseFiles.push(...saved.responseFiles);
    lastUsage = result.usage;
    if (result.status === "pending_approval") {
      return {
        success: false,
        provider,
        models: selectedModels,
        outputFiles,
        responseFiles,
        usage: lastUsage,
        error: `Agent run is waiting for approval${result.runId ? ` (run ${result.runId})` : ""}`,
      };
    }
  }

  if (selectedModels.length === 0) {
    return {
      success: false,
      provider,
      models: [],
      outputFiles,
      responseFiles,
      error: skippedModels.length > 0 ? `All models skipped (ZDR): ${skippedModels.join(", ")}` : "No models selected.",
    };
  }

  if (errors.length > 0 && errors.length === selectedModels.length) {
    return { success: false, provider, models: selectedModels, outputFiles, responseFiles, usage: lastUsage, error: errors.join("; ") };
  }

  return {
    success: true,
    provider,
    models: selectedModels,
    outputFiles,
    responseFiles,
    usage: lastUsage,
    error: errors.length > 0 ? errors.join("; ") : undefined,
  };
}

export async function handleSubmissionLib(
  prompt: string,
  args: SubmitArgs & { providerFile?: string },
  cfg: MegaPromptConfig,
  timestamp: string,
  outputDir: string,
  providers: Record<string, ProviderConfig>,
  fetchFn?: typeof fetch,
  promptFn: PromptFn = defaultPrompt,
  agentRunner: AgentRunner = runMastraAgent,
  onToken?: (modelId: string, text: string, kind?: "text" | "reasoning") => void,
  onToolEvent?: (modelId: string, event: AgentToolEvent) => void
): Promise<HandleSubmissionResult> {
  if ((args.mode ?? cfg.submission?.mode ?? "completion") === "agent") {
    try {
      return await handleAgentSubmissionLib(prompt, args, cfg, timestamp, outputDir, providers, agentRunner, promptFn, fetchFn, onToken, onToolEvent);
    } catch (e: any) {
      return { success: false, error: e.message ?? String(e) };
    }
  }
  let resolved: ReturnType<typeof resolveSubmissionConfig>;
  try {
    resolved = resolveSubmissionConfig(cfg, args, providers);
  } catch (e: any) {
    return { success: false, error: e.message ?? String(e) };
  }
  if (!resolved[0] || !resolved[1]) {
    if (!cfg.submission) {
      return { success: true, error: "No [submission] block in config; assembly complete." };
    }
    return { success: false, error: "Submission block must specify 'provider' name or inline 'api_key_env'/'endpoint'." };
  }
  const [provCfg, subCfg] = resolved;

  const provName = provCfg._name ?? "api";
  console.log(`Using provider: ${provName}`);

  const apiKeyEnv = provCfg.api_key_env;
  if (apiKeyEnv && !process.env[apiKeyEnv]) {
    return {
      success: false,
      error: `${apiKeyEnv} is not set. Set it (e.g. in a .env file next to your config, or exported in your shell), e.g.:\n  ${apiKeyEnv}=sk-...`,
    };
  }

  try {
    const selected = await selectModelsLib(args, subCfg, provCfg, fetchFn, promptFn);
    console.log(`Models: ${selected.map(([mid]) => mid).join(", ")}`);

    const result = await checkAndSubmitLib(prompt, selected, cfg, provCfg, subCfg, timestamp, outputDir, args.noZdr, fetchFn, agentRunner, promptFn, onToken);
    return {
      success: result.submitted > 0,
      provider: provName,
      models: selected.map(([mid]) => mid),
      outputFiles: result.outputFiles,
      responseFiles: result.responseFiles,
      usage: result.usage,
      error: result.errors.length > 0 ? result.errors.join("; ") : (result.submitted === 0 ? "No models submitted" : undefined),
    };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

export async function handleSubmission(
  prompt: string,
  args: SubmitArgs & { providerFile?: string },
  cfg: MegaPromptConfig,
  timestamp: string,
  outputDir: string,
  providers: Record<string, ProviderConfig>,
  fetchFn?: typeof fetch,
  promptFn: PromptFn = defaultPrompt,
  agentRunner: AgentRunner = runMastraAgent,
  onToken?: (modelId: string, text: string, kind?: "text" | "reasoning") => void,
  onToolEvent?: (modelId: string, event: AgentToolEvent) => void
): Promise<void> {
  const result = await handleSubmissionLib(prompt, args, cfg, timestamp, outputDir, providers, fetchFn, promptFn, agentRunner, onToken, onToolEvent);
  if (!result.success && result.error && !result.error.includes("assembly complete")) {
    console.log(result.error);
    process.exit(1);
  }
  // If no submission block or successful, just return
}
