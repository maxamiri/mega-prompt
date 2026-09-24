#!/usr/bin/env bun

/**
 * MCP (Model Context Protocol) server for mega-prompt.
 * Exposes two tools:
 * - mega: loads config, assembles bundle, submits to LLM, returns bundle file path
 * - mega_return: same but returns the response content (or error) instead of file path
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import type { MegaPromptConfig } from "./mega-prompt.js";
import {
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
} from "./submit.js";
import { handleSubmissionLib } from "./interactive.js";
import type { AgentRunner } from "./agent.js";

// ============================================================================
// Types
// ============================================================================

export interface MegaArgs {
  config: string;
  include?: string;
  exclude?: string;
  provider?: string;
  models?: string | string[];
  reasoning?: "none" | "low" | "medium" | "high";
  noZdr?: boolean;
  dryRun?: boolean;
  outputDir?: string;
  known?: string;
  noKnown?: boolean;
  mode?: "completion" | "agent";
  maxOutputTokens?: number;
}

export interface MegaReturnArgs extends MegaArgs {
  returnContent?: boolean;
}

export interface MegaResult {
  success: boolean;
  bundlePath?: string;
  outputFiles?: string[];
  responseFiles?: string[];
  error?: string;
  content?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalCost: number;
  };
}

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, any>;
    required: string[];
  };
}

// ============================================================================
// Helper Functions
// ============================================================================

function parseTagSet(raw?: string): Set<string> {
  if (!raw) return new Set();
  return new Set(raw.split(",").map((t) => t.trim()).filter(Boolean));
}

function getTimestamp(): string {
  return `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
}

/** Resolve included/excluded tags, assemble the prompt, and write the bundle file.
 * Shared by dry-run and submission (both completion and agent mode), which previously
 * each reimplemented this sequence separately. */
function resolveAndAssembleBundle(
  cfg: MegaPromptConfig,
  args: MegaArgs,
  fs: FileSystemOps,
  spawnSync: SpawnSyncFn,
  outputDir: string
): { prompt: string; bundlePath: string; timestamp: string } {
  const sections = cfg.sections ?? [];
  const includedTags = args.include
    ? parseTagSet(args.include)
    : new Set(sections.filter((s) => s.default !== false).map((s) => s.tag));
  const excludedTags = parseTagSet(args.exclude);
  for (const tag of excludedTags) includedTags.delete(tag);

  const prompt = assemblePrompt(cfg, includedTags, fs, spawnSync);
  const timestamp = getTimestamp();
  const bundlePath = join(outputDir, `mega-prompt-${timestamp}.txt`);
  writeFileSync(bundlePath, prompt);
  return { prompt, bundlePath, timestamp };
}

export async function runMegaInternal(
  args: MegaArgs,
  fs: FileSystemOps = defaultFsOps,
  spawnSync: SpawnSyncFn = (cmd, opts) => Bun.spawnSync(cmd, opts),
  fetchFn: typeof fetch = fetch,
  agentRunner?: AgentRunner,
  onToken?: (modelId: string, text: string) => void
): Promise<MegaResult> {
  try {
    // Load config
    const cfg = loadConfig(args.config, fs);

    // Resolve the <known> block against the caller's overrides
    applyKnownOverrides(cfg, args);
    if (args.mode) cfg.submission = { ...(cfg.submission ?? {}), mode: args.mode };
    if (args.maxOutputTokens) cfg.submission = { ...(cfg.submission ?? {}), max_output_tokens: args.maxOutputTokens };

    // Load .env
    loadEnvFile([cfg._config_dir, process.cwd()], fs);

    const outputDir = resolve(args.outputDir ?? cfg.output_dir ?? "output");
    mkdirSync(outputDir, { recursive: true });
    const { prompt, bundlePath, timestamp } = resolveAndAssembleBundle(cfg, args, fs, spawnSync, outputDir);

    // Dry-run needs no submission config or providers.json — the bundle above is all it does.
    if (args.dryRun) {
      return { success: true, bundlePath, outputFiles: [bundlePath], responseFiles: [] };
    }

    const providers = loadProviders();
    const submitArgs = {
      models: args.models,
      provider: args.provider,
      reasoning: args.reasoning,
      noZdr: args.noZdr ?? false,
    };
    // Both completion and agent mode run through the same Mastra-backed path from here;
    // handleSubmissionLib dispatches on cfg.submission.mode (already normalized above).
    const result = await handleSubmissionLib(prompt, submitArgs, cfg, timestamp, outputDir, providers, fetchFn, undefined, agentRunner, onToken);

    const outputFiles = [bundlePath, ...(result.outputFiles ?? [])];
    return {
      success: result.success,
      bundlePath,
      outputFiles,
      responseFiles: result.responseFiles ?? [],
      usage: result.usage as MegaResult["usage"],
      error: result.error,
    };
  } catch (e: any) {
    return {
      success: false,
      error: e.message ?? String(e),
    };
  }
}

export async function runMegaReturnInternal(
  args: MegaReturnArgs,
  fs: FileSystemOps = defaultFsOps,
  spawnSync: SpawnSyncFn = (cmd, opts) => Bun.spawnSync(cmd, opts),
  fetchFn: typeof fetch = fetch,
  agentRunner?: AgentRunner,
  onToken?: (modelId: string, text: string) => void
): Promise<MegaResult> {
  const result = await runMegaInternal(args, fs, spawnSync, fetchFn, agentRunner, onToken);
  
  if (!result.success || !result.bundlePath) {
    return result;
  }

  // In dry-run mode, there's no submission, so just return the bundle result
  if (args.dryRun) {
    return result;
  }

  const responseFiles = result.responseFiles ?? [];
  if (responseFiles.length === 0) {
    return {
      ...result,
      success: false,
      error: result.error ?? "No response file found after submission",
    };
  }

  const content = responseFiles
    .map((responsePath) => readFileSync(responsePath, "utf-8"))
    .join("\n\n");

  return {
    ...result,
    content,
  };
}

// ============================================================================
// MCP Tool Definitions
// ============================================================================

export const megaTool: MCPTool = {
  name: "mega",
  description:
    "Assembles a prompt bundle from a mega-prompt config and submits it to an LLM. Returns the path to the assembled bundle file.",
  inputSchema: {
    type: "object",
      properties: {
      config: {
        type: "string",
        description: "Path to the mega-prompt JSON config file",
      },
      include: {
        type: "string",
        description: "Comma-separated section tags to include (overrides defaults)",
      },
      exclude: {
        type: "string",
        description: "Comma-separated section tags to exclude",
      },
      provider: {
        type: "string",
        description: "Override the configured provider name",
      },
      mode: {
        type: "string",
        enum: ["completion", "agent"],
        description: "Execution mode",
      },
      models: {
        anyOf: [
          { type: "string" },
          { type: "array", items: { type: "string" } },
        ],
        description: "Model IDs to submit to, as a comma-separated string or string array",
      },
      reasoning: {
        type: "string",
        enum: ["none", "low", "medium", "high"],
        description: "Reasoning effort level",
      },
      noZdr: {
        type: "boolean",
        description: "Disable Zero Data Retention enforcement",
      },
      maxOutputTokens: {
        type: "integer",
        minimum: 1,
        description: "Output-token limit per request (overrides submission.max_output_tokens)",
      },
      dryRun: {
        type: "boolean",
        description: "Assemble and save bundle only, do not submit to LLM",
      },
      outputDir: {
        type: "string",
        description: "Override output directory for bundle and responses",
      },
      known: {
        type: "string",
        description: "Enable the <known> block with this path as its body, overriding the config",
      },
      noKnown: {
        type: "boolean",
        description: "Disable the <known> block even if the config enables it",
      },
    },
    required: ["config"],
  },
};

export const megaReturnTool: MCPTool = {
  name: "mega_return",
  description:
    "Assembles a prompt bundle from a mega-prompt config, submits it to an LLM, and returns the response content directly (or error).",
  inputSchema: {
    type: "object",
    properties: {
      config: {
        type: "string",
        description: "Path to the mega-prompt JSON config file",
      },
      include: {
        type: "string",
        description: "Comma-separated section tags to include (overrides defaults)",
      },
      exclude: {
        type: "string",
        description: "Comma-separated section tags to exclude",
      },
      provider: {
        type: "string",
        description: "Override the configured provider name",
      },
      mode: {
        type: "string",
        enum: ["completion", "agent"],
        description: "Execution mode",
      },
      models: {
        anyOf: [
          { type: "string" },
          { type: "array", items: { type: "string" } },
        ],
        description: "Model IDs to submit to, as a comma-separated string or string array",
      },
      reasoning: {
        type: "string",
        enum: ["none", "low", "medium", "high"],
        description: "Reasoning effort level",
      },
      noZdr: {
        type: "boolean",
        description: "Disable Zero Data Retention enforcement",
      },
      maxOutputTokens: {
        type: "integer",
        minimum: 1,
        description: "Output-token limit per request (overrides submission.max_output_tokens)",
      },
      dryRun: {
        type: "boolean",
        description: "Assemble and save bundle only, do not submit to LLM",
      },
      outputDir: {
        type: "string",
        description: "Override output directory for bundle and responses",
      },
      known: {
        type: "string",
        description: "Enable the <known> block with this path as its body, overriding the config",
      },
      noKnown: {
        type: "boolean",
        description: "Disable the <known> block even if the config enables it",
      },
    },
    required: ["config"],
  },
};

export const mcpTools: MCPTool[] = [megaTool, megaReturnTool];

// ============================================================================
// MCP Server Implementation
// ============================================================================

export interface MCPRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: any;
}

export interface MCPResponse {
  jsonrpc: "2.0";
  id: string | number;
  result?: any;
  error?: { code: number; message: string; data?: any };
}

export interface MCPNotification {
  jsonrpc: "2.0";
  method: string;
  params?: any;
}

export type MCPMessage = MCPRequest | MCPResponse | MCPNotification;

export type ProgressNotifier = (message: string) => void;
export type MCPToolHandler = (params: any, notify?: ProgressNotifier) => Promise<any>;

/** Converts a message-only ProgressNotifier into a per-model onToken(modelId, text)
 * callback, throttled to roughly one heartbeat per second or every ~500 characters
 * (whichever comes first) so a fast stream doesn't flood the stdio JSON-RPC transport
 * with a notification per chunk. No numeric progress/total is fabricated — token counts
 * aren't a meaningful "percent done," so this only reports that the run is still alive. */
export function toTokenNotifier(notify?: ProgressNotifier): ((modelId: string, text: string) => void) | undefined {
  if (!notify) return undefined;
  const THROTTLE_MS = 1000;
  const THROTTLE_CHARS = 500;
  const buffers = new Map<string, { chars: number; lastFlush: number }>();
  return (modelId: string, text: string) => {
    const state = buffers.get(modelId) ?? { chars: 0, lastFlush: Date.now() };
    state.chars += text.length;
    const now = Date.now();
    if (state.chars >= THROTTLE_CHARS || now - state.lastFlush >= THROTTLE_MS) {
      notify(`[${modelId}] streaming… ${state.chars} characters received so far`);
      state.chars = 0;
      state.lastFlush = now;
    }
    buffers.set(modelId, state);
  };
}

export class MegaPromptMCPServer {
  private tools: Map<string, MCPTool> = new Map();
  private handlers: Map<string, MCPToolHandler> = new Map();

  constructor() {
    this.registerTool(megaTool, this.handleMega.bind(this));
    this.registerTool(megaReturnTool, this.handleMegaReturn.bind(this));
  }

  registerTool(tool: MCPTool, handler: MCPToolHandler): void {
    this.tools.set(tool.name, tool);
    this.handlers.set(tool.name, handler);
  }

  getTools(): MCPTool[] {
    return Array.from(this.tools.values());
  }

  async handleRequest(request: MCPRequest): Promise<MCPResponse | null> {
    const { id, method, params } = request;

    // JSON-RPC notifications, including MCP's initialized notification, do
    // not receive a response. This also prevents invalid responses without IDs.
    if (id === undefined) return null;

    try {
      switch (method) {
        case "initialize": {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "mega-prompt-mcp", version: "1.0.0" },
            },
          };
        }

        case "tools/list": {
          return {
            jsonrpc: "2.0",
            id,
            result: { tools: this.getTools() },
          };
        }

        case "tools/call": {
          if (!params || typeof params.name !== "string") {
            return {
              jsonrpc: "2.0",
              id,
              error: { code: -32602, message: "tools/call requires a tool name" },
            };
          }
          const { name, arguments: args } = params;
          const handler = this.handlers.get(name);
          if (!handler) {
            return {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Unknown tool: ${name}` },
            };
          }

          // Standard MCP progress token (params._meta.progressToken): when present, stream
          // notifications/progress heartbeats on stdout while the tool call is in flight, so
          // a client watching this long-lived stdio call sees liveness during a multi-minute
          // generation instead of one silent gap before the final response.
          const progressToken = params?._meta?.progressToken;
          const notify: ProgressNotifier | undefined = progressToken !== undefined
            ? (message: string) => {
                const notification: MCPNotification = {
                  jsonrpc: "2.0",
                  method: "notifications/progress",
                  params: { progressToken, message },
                };
                process.stdout.write(JSON.stringify(notification) + "\n");
              }
            : undefined;

          const result = await handler(args, notify);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(result, null, 2),
                },
              ],
            },
          };
        }

        default: {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          };
        }
      }
    } catch (e: any) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: e.message ?? String(e) },
      };
    }
  }

  async handleMega(args: MegaArgs, notify?: ProgressNotifier): Promise<MegaResult> {
    return runMegaInternal(args, undefined, undefined, undefined, undefined, toTokenNotifier(notify));
  }

  async handleMegaReturn(args: MegaReturnArgs, notify?: ProgressNotifier): Promise<MegaResult> {
    return runMegaReturnInternal(args, undefined, undefined, undefined, undefined, toTokenNotifier(notify));
  }

  // For stdio transport
  async startStdio(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    const originalLog = console.log;
    // All application logging must stay off stdout because stdout is the MCP
    // JSON-RPC transport.
    console.log = (...args: unknown[]) => console.error(...args);

    try {
      for await (const chunk of process.stdin) {
        buffer += decoder.decode(chunk);
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const request = JSON.parse(line) as MCPRequest;
            const response = await this.handleRequest(request);
            if (response) process.stdout.write(JSON.stringify(response) + "\n");
          } catch (e) {
            console.error("MCP parse error:", e);
          }
        }
      }
    } finally {
      console.log = originalLog;
    }
  }
}

// ============================================================================
// Convenience function to run as CLI
// ============================================================================

export async function runMegaCLI(args: MegaArgs): Promise<MegaResult> {
  return runMegaInternal(args);
}

export async function runMegaReturnCLI(args: MegaReturnArgs): Promise<MegaResult> {
  return runMegaReturnInternal(args);
}

// ============================================================================
// Export for use as module
// ============================================================================

export default MegaPromptMCPServer;

if (import.meta.main) {
  new MegaPromptMCPServer().startStdio().catch((error) => {
    console.error("MCP server error:", error);
    process.exitCode = 1;
  });
}
