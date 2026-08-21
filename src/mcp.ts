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
import { selectModelsLib, checkAndSubmitLib, resolveSubmissionConfigLib } from "./interactive.js";
import type { ModelSelection } from "./interactive.js";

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

export async function runMegaInternal(
  args: MegaArgs,
  fs: FileSystemOps = defaultFsOps,
  spawnSync: SpawnSyncFn = (cmd, opts) => Bun.spawnSync(cmd, opts),
  fetchFn: typeof fetch = fetch
): Promise<MegaResult> {
  try {
    // Load config
    const cfg = loadConfig(args.config, fs);

    // Resolve the <known> block against the caller's overrides
    applyKnownOverrides(cfg, args);

    // Load .env
    loadEnvFile([cfg._config_dir, process.cwd()], fs);

    // For dry-run, we don't need submission config
    if (args.dryRun) {
      return await assembleAndSaveOnly(cfg, args, fs, spawnSync);
    }

    // Load providers
    const providers = loadProviders();
    const [provCfg, subCfg] = resolveSubmissionConfigLib(cfg, { provider: args.provider }, providers);

    // Check API key
    if (provCfg.api_key_env && !process.env[provCfg.api_key_env]) {
      return {
        success: false,
        error: `${provCfg.api_key_env} is not set. Set it in your environment or .env file.`,
      };
    }

    // Determine output directory
    const outputDir = resolve(args.outputDir ?? cfg.output_dir ?? "output");
    mkdirSync(outputDir, { recursive: true });

    // Assemble prompt
    const sections = cfg.sections ?? [];
    let includedTags = args.include
      ? parseTagSet(args.include)
      : new Set(sections.filter((s) => s.default !== false).map((s) => s.tag));
    const excludedTags = parseTagSet(args.exclude);
    for (const t of excludedTags) includedTags.delete(t);

    const prompt = assemblePrompt(cfg, includedTags, fs, spawnSync);
    const timestamp = getTimestamp();
    const bundlePath = join(outputDir, `mega-prompt-${timestamp}.txt`);
    writeFileSync(bundlePath, prompt);

    if (args.dryRun) {
      return {
        success: true,
        bundlePath,
        outputFiles: [bundlePath],
      };
    }

    // Select models
    const submitArgs = {
      models: args.models,
      provider: args.provider,
      reasoning: args.reasoning,
      noZdr: args.noZdr ?? false,
    };
    const selected = await selectModelsLib(submitArgs, subCfg, provCfg, fetchFn);
    
    // Submit
    const submitResult = await checkAndSubmitLib(
      prompt,
      selected,
      provCfg,
      subCfg,
      timestamp,
      outputDir,
      args.noZdr ?? false,
      fetchFn
    );

    const outputFiles = [bundlePath, ...submitResult.outputFiles];
    if (submitResult.submitted === 0 && submitResult.errors.length === 0) {
      return {
        success: false,
        bundlePath,
        outputFiles,
        responseFiles: submitResult.responseFiles,
        error: "No models submitted",
      };
    }
    if (submitResult.errors.length > 0) {
      return {
        success: false,
        bundlePath,
        outputFiles,
        responseFiles: submitResult.responseFiles,
        error: submitResult.errors.join("; "),
      };
    }

    return {
      success: true,
      bundlePath,
      outputFiles,
      responseFiles: submitResult.responseFiles,
    };
  } catch (e: any) {
    return {
      success: false,
      error: e.message ?? String(e),
    };
  }
}

async function assembleAndSaveOnly(
  cfg: MegaPromptConfig,
  args: MegaArgs,
  fs: FileSystemOps,
  spawnSync: SpawnSyncFn
): Promise<MegaResult> {
  const sections = cfg.sections ?? [];
  let includedTags = args.include
    ? parseTagSet(args.include)
    : new Set(sections.filter((s) => s.default !== false).map((s) => s.tag));
  const excludedTags = parseTagSet(args.exclude);
  for (const t of excludedTags) includedTags.delete(t);

  const prompt = assemblePrompt(cfg, includedTags, fs, spawnSync);
  const timestamp = getTimestamp();
  const outputDir = resolve(args.outputDir ?? cfg.output_dir ?? "output");
  mkdirSync(outputDir, { recursive: true });
  const bundlePath = join(outputDir, `mega-prompt-${timestamp}.txt`);
  writeFileSync(bundlePath, prompt);

  return {
    success: true,
    bundlePath,
    outputFiles: [bundlePath],
    responseFiles: [],
  };
}

export async function runMegaReturnInternal(
  args: MegaReturnArgs,
  fs: FileSystemOps = defaultFsOps,
  spawnSync: SpawnSyncFn = (cmd, opts) => Bun.spawnSync(cmd, opts),
  fetchFn: typeof fetch = fetch
): Promise<MegaResult> {
  const result = await runMegaInternal(args, fs, spawnSync, fetchFn);
  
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
      error: "No response file found after submission",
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

export class MegaPromptMCPServer {
  private tools: Map<string, MCPTool> = new Map();
  private handlers: Map<string, (params: any) => Promise<any>> = new Map();

  constructor() {
    this.registerTool(megaTool, this.handleMega.bind(this));
    this.registerTool(megaReturnTool, this.handleMegaReturn.bind(this));
  }

  registerTool(tool: MCPTool, handler: (params: any) => Promise<any>): void {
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

          const result = await handler(args);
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

  async handleMega(args: MegaArgs): Promise<MegaResult> {
    return runMegaInternal(args);
  }

  async handleMegaReturn(args: MegaReturnArgs): Promise<MegaResult> {
    return runMegaReturnInternal(args);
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
