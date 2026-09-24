#!/usr/bin/env bun
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import {
  MegaPromptConfig,
  SubmissionConfig,
  loadConfig,
  loadEnvFile,
  assemblePrompt,
  applyKnownOverrides,
  defaultFsOps,
  FileSystemOps,
  SpawnSyncFn,
} from "./mega-prompt.js";
import {
  loadProviders,
  resolveProvider,
  fetchProviderModels,
  displayProviderModels,
} from "./submit.js";
import { handleSubmission } from "./interactive.js";
import type { AgentToolEvent } from "./agent.js";

interface Args {
  config?: string;
  dryRun: boolean;
  include?: string;
  exclude?: string;
  models?: string;
  provider?: string;
  providerFile?: string;
  reasoning?: "none" | "low" | "medium" | "high";
  noZdr: boolean;
  showModels: boolean;
  listSections: boolean;
  sort: "intelligence" | "price" | "alphabetical";
  bundle?: string;
  known?: string;
  noKnown: boolean;
  mode?: "completion" | "agent";
  maxOutputTokens?: number;
}

export function parseArgs(): Args {
  const a = process.argv.slice(2);
  const args: Args = {
    dryRun: false,
    noZdr: false,
    showModels: false,
    listSections: false,
    noKnown: false,
    sort: "intelligence",
  };
  for (let i = 0; i < a.length; i++) {
    switch (a[i]) {
      case "--config":
      case "-c": args.config = a[++i]; break;
      case "--dry-run": args.dryRun = true; break;
      case "--include": args.include = a[++i]; break;
      case "--exclude": args.exclude = a[++i]; break;
      case "--models": args.models = a[++i]; break;
      case "--provider": args.provider = a[++i]; break;
      case "--provider-file": args.providerFile = a[++i]; break;
      case "--reasoning": args.reasoning = a[++i] as any; break;
      case "--mode": args.mode = a[++i] as any; break;
      case "--max-output-tokens": args.maxOutputTokens = parsePositiveInt("--max-output-tokens", a[++i]); break;
      case "--no-zdr": args.noZdr = true; break;
      case "--show-models": args.showModels = true; break;
      case "--list-sections": args.listSections = true; break;
      case "--sort": args.sort = a[++i] as any; break;
      case "--bundle": args.bundle = a[++i]; break;
      case "--known": args.known = a[++i]; break;
      case "--no-known": args.noKnown = true; break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
    }
  }
  return args;
}

function parsePositiveInt(flag: string, raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    console.log(`Error: ${flag} expects a positive integer, got '${raw ?? ""}'.`);
    process.exit(1);
  }
  return value;
}

function printHelp() {
  console.log(`mega-prompt — config-driven prompt assembly + submission tool

Usage:
  bun run src/cli.ts --config path/to/config.json [options]

Options:
  --config, -c           Path to JSON config
  --dry-run              Assemble + save prompt only (no submission)
  --include              Comma-separated tags to include
  --exclude              Comma-separated tags to exclude
  --provider             Override provider name
  --models               Comma-separated model IDs
  --reasoning            Reasoning level: none | low | medium | high
  --mode                 Execution mode: completion | agent
  --max-output-tokens    Output-token limit per request (overrides submission.max_output_tokens)
  --no-zdr               Disable ZDR enforcement
  --show-models          Fetch and display models from provider
  --list-sections        List config sections
  --sort                 Sort order: intelligence | price | alphabetical
  --bundle               Submit a pre-assembled prompt file
  --known                Enable the <known> block with PATH as its body
  --no-known             Disable the <known> block even if the config enables it
  --provider-file        Custom path to providers.json
  --help, -h             Show this help`);
}


export function parseTagSet(raw?: string): Set<string> {
  if (!raw) return new Set();
  return new Set(raw.split(",").map(t => t.trim()).filter(Boolean));
}

export function listSections(cfg: MegaPromptConfig) {
  const sections = cfg.sections ?? [];
  const colW = Math.max(...sections.map(s => s.tag.length), 10) + 2;
  console.log(`${"Tag".padEnd(colW)} ${"Default".padEnd(8)} ${"Type".padEnd(10)} Impact`);
  console.log("-".repeat(80));
  for (const s of sections) {
    const def = s.default ?? true ? "yes" : "no";
    console.log(`${s.tag.padEnd(colW)} ${def.padEnd(8)} ${s.type.padEnd(10)} ${s.impact ?? ""}`);
  }
}

// Build a minimal config from CLI flags when --bundle is used without --config.
export function bundleMinimalConfig(args: Args): MegaPromptConfig {
  const submission: SubmissionConfig = {};
  if (args.provider) submission.provider = args.provider;
  if (args.models) submission.models = args.models.split(",").map(t => t.trim()).filter(Boolean);
  if (args.reasoning) submission.reasoning = args.reasoning;
  if (args.mode) submission.mode = args.mode;
  if (args.maxOutputTokens) submission.max_output_tokens = args.maxOutputTokens;
  return { name: "", main_prompt: "", sections: [], output_dir: "output", submission };
}

// Renders a tool call's args/result compactly for the live progress log; not the
// authoritative record (that's the saved `_agent.json` sidecar), so a generous but
// bounded truncation is fine here.
function formatToolValue(value: unknown, maxLen = 160): string {
  if (value === undefined) return "";
  let str: string;
  try {
    str = JSON.stringify(value) ?? String(value);
  } catch {
    str = String(value);
  }
  return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str;
}

export async function main() {
  const args = parseArgs();

  if (!args.config && !args.showModels && !args.bundle) {
    console.log("Error: --config/-c is required (except with --show-models or --bundle).");
    process.exit(1);
  }

  // --show-models needs only a provider, not a full review config.
  if (args.showModels) {
    const cfg: MegaPromptConfig = args.config ? loadConfig(args.config) : { name: "", main_prompt: "", sections: [] };
    loadEnvFile([cfg._config_dir, process.cwd()]);
    const providers = loadProviders(args.providerFile);
    const providerName = args.provider ?? cfg.submission?.provider ?? "openrouter";
    const provCfg = resolveProvider(providerName, providers);
    const models = await fetchProviderModels(provCfg);
    if (models.length === 0) {
      console.log(`No models returned from provider '${providerName}'.`);
    } else {
      displayProviderModels(models, provCfg, args.sort);
    }
    process.exit(0);
  }

  const cfg: MegaPromptConfig = args.config ? loadConfig(args.config) : bundleMinimalConfig(args);
  if (args.mode) cfg.submission = { ...(cfg.submission ?? {}), mode: args.mode };
  if (args.maxOutputTokens) cfg.submission = { ...(cfg.submission ?? {}), max_output_tokens: args.maxOutputTokens };

  // Load local .env (config dir first, then CWD) before any env lookups.
  loadEnvFile([cfg._config_dir, process.cwd()]);

  // --list-sections
  if (args.listSections) {
    if (!args.config) {
      console.log("Error: --list-sections requires --config.");
      process.exit(1);
    }
    listSections(cfg);
    process.exit(0);
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outputDir = resolve(cfg.output_dir ?? "output");
  mkdirSync(outputDir, { recursive: true });

  let prompt: string;

  if (args.bundle) {
    const bundlePath = resolve(args.bundle);
    if (!existsSync(bundlePath)) {
      console.log(`Error: bundle file not found: ${bundlePath}`);
      process.exit(1);
    }
    prompt = readFileSync(bundlePath, "utf-8");
    console.log(`Loaded bundle from ${bundlePath}. Length: ${prompt.length.toLocaleString()} characters (~${Math.floor(prompt.length / 3.3).toLocaleString()} tokens).`);
    if (args.dryRun) {
      console.log("Dry run complete (bundle loaded, no assembly needed).");
      return;
    }
  } else {
    // Assemble
    applyKnownOverrides(cfg, args);
    const sections = cfg.sections ?? [];
    let includedTags = args.include
      ? parseTagSet(args.include)
      : new Set(sections.filter(s => s.default !== false).map(s => s.tag));
    const excludedTags = parseTagSet(args.exclude);
    for (const t of excludedTags) includedTags.delete(t);

    console.log(`Assembling prompt with sections: ${[...includedTags].sort().join(", ")}...`);
    prompt = assemblePrompt(cfg, includedTags);
    console.log(`Prompt assembled. Length: ${prompt.length.toLocaleString()} characters (~${Math.floor(prompt.length / 3.3).toLocaleString()} tokens).`);

    const promptPath = join(outputDir, `mega-prompt-${timestamp}.txt`);
    writeFileSync(promptPath, prompt);
    console.log(`Prompt saved to ${promptPath}`);
  }

  if (args.dryRun) {
    console.log("Dry run complete.");
    return;
  }

  const providers = loadProviders(args.providerFile);
  // Print streamed tokens live, labeled per model so parallel submissions stay legible on
  // one terminal — the saved output files (not this log) are the authoritative response.
  // A `[model] ` tag opens each line; text is written as-is (not one line per chunk, which
  // used to print a `[model]` tag per token) and a fresh tag only appears after a real
  // newline in the model's own output or after a tool-event line interrupts it.
  const lineOpen: Record<string, boolean> = {};
  const lineKind: Record<string, "text" | "reasoning"> = {};
  const closeLine = (modelId: string) => {
    if (lineOpen[modelId]) {
      process.stdout.write("\n");
      lineOpen[modelId] = false;
    }
  };
  // `kind` is only ever "reasoning" when submission.show_reasoning is set (see
  // agent.ts's drainTextStream); a kind change mid-stream forces a line break so the
  // right tag reopens instead of silently mixing reasoning and answer text on one line.
  const onToken = (modelId: string, text: string, kind: "text" | "reasoning" = "text") => {
    if (lineOpen[modelId] && lineKind[modelId] !== kind) closeLine(modelId);
    if (!lineOpen[modelId]) {
      process.stdout.write(kind === "reasoning" ? `[${modelId}:reasoning] ` : `[${modelId}] `);
      lineOpen[modelId] = true;
      lineKind[modelId] = kind;
    }
    process.stdout.write(text);
    if (text.endsWith("\n")) lineOpen[modelId] = false;
  };
  const onToolEvent = (modelId: string, event: AgentToolEvent) => {
    closeLine(modelId);
    if (event.type === "call") {
      process.stdout.write(`[${modelId}] -> ${event.toolName} ${formatToolValue(event.args)}\n`);
    } else if (event.type === "result") {
      process.stdout.write(`[${modelId}] <- ${event.toolName} ${formatToolValue(event.result)}\n`);
    } else {
      const message = event.error instanceof Error ? event.error.message : String(event.error);
      process.stdout.write(`[${modelId}] x  ${event.toolName} failed: ${message}\n`);
    }
  };
  await handleSubmission(prompt, args, cfg, timestamp, outputDir, providers, undefined, undefined, undefined, onToken, onToolEvent);
}

if (import.meta.main) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
