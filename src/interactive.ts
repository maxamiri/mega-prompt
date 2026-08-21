import type { MegaPromptConfig, SubmissionConfig } from "./mega-prompt.js";
import {
  ProviderConfig,
  OpenRouterModel,
  fetchProviderModels,
  fetchZdrModelIds,
  fetchPricing,
  fetchBestSubprovider,
  submitToApi,
  resolveProviderLib,
  displayProviderModels,
} from "./submit.js";

export type ModelSelection = [string, string | null];

interface SubmitArgs {
  models?: string | string[];
  provider?: string;
  reasoning?: string;
  noZdr: boolean;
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
  for (let i = 0; i < num; i++) {
    console.log(`\n--- Selecting model ${i + 1} of ${num} ---`);
    const modelId = await interactiveModelPicker(modelsList, provCfg, "", promptFn);

    console.log(`\nReasoning effort for '${modelId}':`);
    console.log("  1. None (handled by model)");
    console.log("  2. Low  3. Medium  4. High (Default)");
    const r = await promptFn("Choice (1-4) [default: 4]: ");
    let reasoning: string | null;
    if (r === "1") reasoning = null;
    else if (r === "2") reasoning = "low";
    else if (r === "3") reasoning = "medium";
    else reasoning = defaultReasoning !== "none" ? defaultReasoning : null;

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
  const defaultReasoning = subCfg.reasoning || provCfg.default_reasoning || "high";
  const reasoningValue = args.reasoning || defaultReasoning;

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
    const provCfg: ProviderConfig = {
      _name: "inline",
      adapter: "openrouter",
      endpoint: sub.endpoint ?? "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: sub.api_key_env ?? "OPENROUTER_API_KEY",
      models_endpoint: sub.models_endpoint ?? "https://openrouter.ai/api/v1/models",
      headers: { "Content-Type": "application/json" },
      supports: {
        reasoning: true,
        zdr: sub.enforce_zdr ?? true,
        provider_routing: true,
        context_length: true,
        model_sorting: ["intelligence", "price"],
        models_listing: true,
      },
      zdr_endpoint: "https://openrouter.ai/api/v1/endpoints/zdr",
      provider_endpoint_template: "https://openrouter.ai/api/v1/models/{model_id}/endpoints",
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

// Library-friendly version that returns results instead of calling process.exit
export interface CheckAndSubmitResult {
  submitted: number;
  skipped: string[];
  errors: string[];
  outputFiles: string[];
  responseFiles: string[];
}

export async function checkAndSubmitLib(
  prompt: string,
  selectedModels: ModelSelection[],
  provCfg: ProviderConfig,
  subCfg: SubmissionConfig,
  timestamp: string,
  outputDir: string,
  noZdrFlag: boolean,
  fetchFn?: typeof fetch
): Promise<CheckAndSubmitResult> {
  const supports = provCfg.supports ?? {};
  const zdrModels = supports.zdr ? await fetchZdrModelIds(provCfg, fetchFn) : null;
  const allModels = supports.context_length || supports.zdr ? await fetchProviderModels(provCfg, fetchFn) : [];
  const contextMap = new Map(allModels.map(m => [m.id, m.context_length]));
  const pricingMap = fetchPricing(allModels);

  const estimatedTokens = Math.floor(prompt.length / 3.3);
  const enforceZdrDefault = subCfg.enforce_zdr ?? Boolean(provCfg.settings?.zdr ?? true);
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

    let skip = false;
    let enforceZdr = enforceZdrDefault;
    if (supports.zdr && enforceZdrDefault) {
      if (zdrModels !== null) {
        if (!zdrModels.has(modelId)) {
          console.log(`\n[Warning] '${modelId}' does not support ZDR.`);
          if (noZdrFlag) {
            console.log("  Proceeding without ZDR (--no-zdr).");
            enforceZdr = false;
          } else if (isTTY() && interactiveDefault) {
            const c = (await defaultPrompt("  Submit without ZDR? (y/N): ")).toLowerCase();
            if (c === "y" || c === "yes") {
              enforceZdr = false;
            } else {
              console.log(`  Skipping ${modelId}.`);
              skipped.push(modelId);
              skip = true;
            }
          } else {
            console.log(`  Skipping ${modelId} (non-interactive).`);
            skipped.push(modelId);
            skip = true;
          }
        }
      } else {
        enforceZdr = noZdrFlag ? false : enforceZdrDefault;
      }
    } else {
      enforceZdr = false;
    }

    if (skip) continue;

    let routingProvider: string | null = null;
    if (supports.provider_routing) {
      routingProvider = await fetchBestSubprovider(modelId, provCfg, subCfg.min_provider_uptime ?? 90.0, fetchFn);
      if (routingProvider) console.log(`[${modelId}] Cheapest healthy provider: ${routingProvider}`);
    }

    finalJobs.push({ modelId, reasoning, enforceZdr, routingProvider });
  }

  if (finalJobs.length === 0) {
    console.log("No models selected or approved.  Exiting.");
    return { submitted: 0, skipped, errors, outputFiles, responseFiles };
  }

  console.log(`\nSubmitting to ${finalJobs.length} model(s)...`);
  const results = await Promise.allSettled(finalJobs.map(job =>
    submitToApi(
      prompt,
      job.modelId,
      provCfg,
      timestamp,
      outputDir,
      job.reasoning,
      job.enforceZdr,
      job.routingProvider,
      pricingMap,
      subCfg.request_timeout,
      fetchFn
    )
  ));

  let submitted = 0;
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const modelId = finalJobs[i].modelId;
    if (result.status === "fulfilled") {
      outputFiles.push(...result.value.outputFiles);
      if (result.value.responsePath) responseFiles.push(result.value.responsePath);
      if (result.value.success) {
        submitted++;
      } else {
        errors.push(`[${modelId}] ${result.value.error ?? "submission failed"}`);
      }
    } else {
      errors.push(`[${modelId}] ${result.reason?.message ?? String(result.reason)}`);
    }
  }

  return { submitted, skipped, errors, outputFiles, responseFiles };
}

export async function checkAndSubmit(
  prompt: string,
  selectedModels: ModelSelection[],
  provCfg: ProviderConfig,
  subCfg: SubmissionConfig,
  timestamp: string,
  outputDir: string,
  noZdrFlag: boolean,
  fetchFn?: typeof fetch
): Promise<void> {
  const result = await checkAndSubmitLib(prompt, selectedModels, provCfg, subCfg, timestamp, outputDir, noZdrFlag, fetchFn);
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
}

export async function handleSubmissionLib(
  prompt: string,
  args: SubmitArgs & { providerFile?: string },
  cfg: MegaPromptConfig,
  timestamp: string,
  outputDir: string,
  providers: Record<string, ProviderConfig>,
  fetchFn?: typeof fetch,
  promptFn: PromptFn = defaultPrompt
): Promise<HandleSubmissionResult> {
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

    const result = await checkAndSubmitLib(prompt, selected, provCfg, subCfg, timestamp, outputDir, args.noZdr, fetchFn);
    return {
      success: result.submitted > 0,
      provider: provName,
      models: selected.map(([mid]) => mid),
      error: result.errors.length > 0 ? result.errors.join("; ") : undefined,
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
  promptFn: PromptFn = defaultPrompt
): Promise<void> {
  const result = await handleSubmissionLib(prompt, args, cfg, timestamp, outputDir, providers, fetchFn, promptFn);
  if (!result.success && result.error && !result.error.includes("assembly complete")) {
    console.log(result.error);
    process.exit(1);
  }
  // If no submission block or successful, just return
}
