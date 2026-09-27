import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  AgentConfig,
  AgentToolConfig,
  CompletionConfig,
  MegaPromptConfig,
  ProviderConfig,
  SpawnSyncFn,
} from "./mega-prompt.js";
import { resolveProviderModel, type ModelResolutionRequest } from "./model-resolution.js";

export interface AgentFileOps {
  readFile(path: string): string;
  writeFile(path: string, content: string): void;
  mkdir(path: string): void;
}

export const defaultAgentFileOps: AgentFileOps = {
  readFile: (path) => readFileSync(path, "utf-8"),
  writeFile: (path, content) => writeFileSync(path, content),
  mkdir: (path) => mkdirSync(path, { recursive: true }),
};

export interface AgentApprovalRequest {
  model: string;
  toolCallId?: string;
  runId?: string;
}

export type AgentApprovalFn = (request: AgentApprovalRequest) => Promise<boolean>;

/** A local tool being called or having returned/failed, reported live as the model
 * streams — not the post-hoc summary in AgentRunResult.toolCalls/toolResults, which
 * only exists once the whole run (or resume leg) has finished draining. */
export interface AgentToolEvent {
  type: "call" | "result" | "error";
  toolName: string;
  toolCallId?: string;
  args?: unknown;
  result?: unknown;
  error?: unknown;
}

export interface AgentRunnerInput {
  prompt: string;
  model: string;
  reasoning?: string | null;
  config: MegaPromptConfig;
  providerConfig?: ProviderConfig;
  fileOps?: AgentFileOps;
  spawnSync?: SpawnSyncFn;
  approve?: AgentApprovalFn;
  /** Injectable HTTP transport for the resolved provider model. Defaults to globalThis.fetch;
   * tests inject a mock here instead of opening a real socket. */
  fetch?: typeof fetch;
  /** ZDR/reasoning/subprovider-routing inputs forwarded into model resolution (OpenRouter). */
  modelRequest?: ModelResolutionRequest;
  /** False for completion mode: no tools are registered regardless of config.agent.tools,
   * and the run is capped at a single step. Defaults to true (agent mode). */
  toolsEnabled?: boolean;
  /** Invoked with each text chunk as the model streams its response, so callers (CLI
   * live output, MCP progress notifications) can observe progress without knowing
   * anything about Mastra. Never invoked if the run has no tokens to stream. `kind` is
   * "reasoning" for a reasoning-delta chunk (only forwarded when `showReasoning` is
   * true) and omitted/"text" for the model's actual answer text. */
  onToken?: (text: string, kind?: "text" | "reasoning") => void;
  /** When true, reasoning-delta chunks are forwarded to onToken (tagged "reasoning")
   * instead of being silently dropped. Defaults to false. */
  showReasoning?: boolean;
  /** Output-token limit for every request of the run; omitted from the request when unset. */
  maxOutputTokens?: number;
  /** Invoked live as local tools are called, return, or fail while the model streams —
   * lets callers (CLI live output) show what the agent is actually doing instead of just
   * the text tokens. Never invoked in completion mode (no tools registered). */
  onToolEvent?: (event: AgentToolEvent) => void;
  /** Abort if no response chunk arrives within this many seconds (resets per chunk, not a
   * total-duration deadline — see resolveProviderModel/withIdleTimeout). Defaults to 900. */
  idleTimeoutSeconds?: number;
}

export interface AgentRunResult {
  status: "completed" | "pending_approval";
  text: string;
  toolCalls: unknown[];
  toolResults: unknown[];
  steps: unknown[];
  usage?: Record<string, unknown>;
  runId?: string;
  toolCallId?: string;
}

export type AgentRunner = (input: AgentRunnerInput) => Promise<AgentRunResult>;

function toolConfig(config: AgentConfig | undefined, name: string): AgentToolConfig {
  return config?.tools?.[name] ?? {};
}

function enabled(config: AgentConfig | undefined, name: string, defaultValue: boolean): boolean {
  return toolConfig(config, name).enabled ?? defaultValue;
}

function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n[... truncated, ${omitted.toLocaleString()} characters omitted ...]`;
}

function readWindow(text: string, offset = 1, limit = 2000): string {
  const start = Math.max(0, offset - 1);
  return text.split(/\r?\n/).slice(start, start + limit).join("\n");
}

interface TextEdit {
  oldText: string;
  newText: string;
}

function applyTextEdits(content: string, edits: TextEdit[]): string {
  const matches = edits.map((edit) => {
    if (!edit.oldText) throw new Error("Each edit must include non-empty oldText");
    const first = content.indexOf(edit.oldText);
    if (first < 0) throw new Error("oldText not found in file");
    if (content.indexOf(edit.oldText, first + edit.oldText.length) >= 0) {
      throw new Error("oldText must match a unique region of the file");
    }
    return { ...edit, start: first, end: first + edit.oldText.length };
  }).sort((a, b) => a.start - b.start);

  for (let index = 1; index < matches.length; index++) {
    if (matches[index - 1].end > matches[index].start) {
      throw new Error("Edits must not overlap");
    }
  }

  let result = content;
  for (const edit of matches.reverse()) {
    result = result.slice(0, edit.start) + edit.newText + result.slice(edit.end);
  }
  return result;
}

/** Resolves a tool-supplied path against the config directory, matching pi's
 * unrestricted `env.absolutePath` behavior: relative paths are joined to the
 * working directory, absolute paths are used as-is. No containment check. */
function resolveAgentPath(configDir: string, rawPath: string): string {
  if (!rawPath.trim()) throw new Error("Path must not be empty");
  return isAbsolute(rawPath) ? resolve(rawPath) : resolve(configDir, rawPath);
}

export function createLocalTools(input: AgentRunnerInput): Record<string, any> {
  const config = input.config.agent;
  const fileOps = input.fileOps ?? defaultAgentFileOps;
  const configDir = input.config._config_dir ?? process.cwd();
  const spawnSync = input.spawnSync;
  const tools: Record<string, any> = {};
  // These four names and argument shapes match the standard contract used by pi
  // and OpenCode. As in pi, tools get full access to the filesystem and shell
  // once enabled; `require_approval` is the only gate on mutating tools.
  if (enabled(config, "read", true)) {
    const settings = toolConfig(config, "read");
    tools.read = createTool({
      id: "read",
      description: "Read the contents of a UTF-8 text file. For text files, output is truncated according to the configured maximum file size. Use offset/limit for large files. When you need the full file, continue with offset until complete.",
      inputSchema: z.object({
        path: z.string().min(1).describe("Path to the file to read (relative or absolute)"),
        offset: z.number().int().positive().optional(),
        limit: z.number().int().positive().optional(),
      }),
      execute: async ({ path, offset = 1, limit = 2000 }) => {
        const filePath = resolveAgentPath(configDir, path);
        const content = readWindow(fileOps.readFile(filePath), offset, limit);
        return { path: relative(configDir, filePath), content: clip(content, settings.max_file_chars ?? 200_000) };
      },
    });
  }

  if (enabled(config, "write", false)) {
    const settings = toolConfig(config, "write");
    tools.write = createTool({
      id: "write",
      description: "Write content to a file. Creates it if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
      requireApproval: settings.require_approval ?? true,
      inputSchema: z.object({
        path: z.string().min(1).describe("Path to the file to write (relative or absolute)"),
        content: z.string().describe("Content to write to the file"),
      }),
      execute: async ({ path, content }) => {
        const filePath = resolveAgentPath(configDir, path);
        fileOps.mkdir(dirname(filePath));
        fileOps.writeFile(filePath, content);
        return { path: relative(configDir, filePath), characters: content.length, written: true };
      },
    });
  }

  if (enabled(config, "edit", false)) {
    tools.edit = createTool({
      id: "edit",
      description: "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
      requireApproval: toolConfig(config, "edit").require_approval ?? true,
      inputSchema: z.object({
        path: z.string().min(1).describe("Path to the file to edit (relative or absolute)"),
        edits: z.array(z.object({ oldText: z.string(), newText: z.string() })).min(1),
      }),
      execute: async ({ path, edits }) => {
        const filePath = resolveAgentPath(configDir, path);
        const content = fileOps.readFile(filePath);
        const updated = applyTextEdits(content, edits);
        fileOps.writeFile(filePath, updated);
        return { path: relative(configDir, filePath), edits: edits.length, characters: updated.length, written: true };
      },
    });
  }

  if (enabled(config, "bash", false)) {
    const settings = toolConfig(config, "bash");
    tools.bash = createTool({
      id: "bash",
      description: "Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated according to the configured maximum file size. Optionally provide a timeout in seconds.",
      requireApproval: settings.require_approval ?? true,
      inputSchema: z.object({
        command: z.string().min(1).describe("Shell command to execute"),
        timeout: z.number().int().positive().max(3600).optional().describe("Timeout in seconds (optional)"),
      }),
      execute: async ({ command, timeout }) => {
        if (!spawnSync) throw new Error("Command execution is unavailable in this runtime");
        const commandEnv = { ...(process.env as Record<string, string>), ...(settings.env ?? {}) };
        const result = spawnSync(["bash", "-lc", command], {
          cwd: configDir,
          env: commandEnv,
          timeout: (timeout ?? settings.timeout ?? 120) * 1000,
          stdout: "pipe",
          stderr: "pipe",
        });
        const stdout = new TextDecoder().decode(result.stdout);
        const stderr = new TextDecoder().decode(result.stderr);
        const maxOutput = settings.max_file_chars ?? 100_000;
        return { command, exitCode: result.exitCode, stdout: clip(stdout, maxOutput), stderr: clip(stderr, maxOutput) };
      },
    });
  }

  return tools;
}

function serializable(value: unknown): unknown[] {
  if (value === undefined) return [];
  try {
    const parsed = JSON.parse(JSON.stringify(value));
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [String(value)];
  }
}

function summarizeSteps(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.map((step: any) => ({
    stepType: step?.stepType,
    text: step?.text,
    reasoningText: step?.reasoningText,
    finishReason: step?.finishReason,
    toolCalls: serializable([
      ...(Array.isArray(step?.toolCalls) ? step.toolCalls : []),
      ...(Array.isArray(step?.staticToolCalls) ? step.staticToolCalls : []),
      ...(Array.isArray(step?.dynamicToolCalls) ? step.dynamicToolCalls : []),
    ]),
    toolResults: serializable([
      ...(Array.isArray(step?.toolResults) ? step.toolResults : []),
      ...(Array.isArray(step?.staticToolResults) ? step.staticToolResults : []),
      ...(Array.isArray(step?.dynamicToolResults) ? step.dynamicToolResults : []),
    ]),
    usage: step?.usage,
  }));
}

/** Drains a MastraModelOutput's fullStream, forwarding text deltas to onToken and local-tool
 * call/result/error chunks to onToolEvent as they arrive. Consuming the stream is what drives
 * the run to completion — the promise-based aggregate getters below (`.text`, `.usage`, etc.)
 * only resolve once the underlying stream is drained. Reading fullStream instead of the
 * narrower textStream is what makes tool-call visibility possible; reasoning-delta chunks are
 * only forwarded when `showReasoning` is set (off by default, tagged "reasoning" so callers can
 * tell them apart from answer text) and other unrecognized chunk types (step markers, etc.) are
 * silently skipped rather than treated as an error, since this is a live progress feed, not a
 * strict protocol parser. */
async function drainTextStream(
  streamOutput: any,
  onToken?: (text: string, kind?: "text" | "reasoning") => void,
  onToolEvent?: (event: AgentToolEvent) => void,
  showReasoning = false
): Promise<void> {
  for await (const chunk of streamOutput.fullStream) {
    const payload = chunk?.payload ?? {};
    switch (chunk?.type) {
      case "text-delta":
        if (payload.text) onToken?.(payload.text);
        break;
      case "reasoning-delta":
        if (showReasoning && payload.text) onToken?.(payload.text, "reasoning");
        break;
      case "tool-call":
        onToolEvent?.({ type: "call", toolName: payload.toolName, toolCallId: payload.toolCallId, args: payload.args });
        break;
      case "tool-result":
        onToolEvent?.({ type: "result", toolName: payload.toolName, toolCallId: payload.toolCallId, result: payload.result });
        break;
      case "tool-error":
        onToolEvent?.({ type: "error", toolName: payload.toolName, toolCallId: payload.toolCallId, error: payload.error });
        break;
      default:
        break;
    }
  }
}

/** Awaits a MastraModelOutput's (post agent.stream()/approveToolCall()/declineToolCall())
 * promise-based result fields into the same AgentRunResult shape normalizeOutput used to
 * build synchronously from agent.generate()'s raw return value. Unlike generate(), a
 * failed stream (e.g. a non-2xx provider response) does not reject — Mastra logs it and
 * resolves with an empty/incomplete result, so `.error` must be checked explicitly. */
async function normalizeStreamOutput(streamOutput: any): Promise<AgentRunResult> {
  const [text, usage, toolCalls, toolResults, steps, finishReason, suspendPayload] = await Promise.all([
    streamOutput.text,
    streamOutput.usage,
    streamOutput.toolCalls,
    streamOutput.toolResults,
    streamOutput.steps,
    streamOutput.finishReason,
    streamOutput.suspendPayload,
  ]);
  // Checked only after the promises above settle: `.error` isn't populated until the
  // underlying run's internal finalization (which those promises wait on) has run.
  if (finishReason === "error" && streamOutput.error) throw streamOutput.error;
  const pending = finishReason === "suspended" || Boolean(suspendPayload);
  return {
    status: pending ? "pending_approval" : "completed",
    text: String(text ?? ""),
    toolCalls: serializable(toolCalls),
    toolResults: serializable(toolResults),
    steps: summarizeSteps(steps),
    usage: usage ? JSON.parse(JSON.stringify(usage)) : undefined,
    runId: streamOutput.runId,
    toolCallId: suspendPayload?.toolCallId,
  };
}

/** Tells the model that the assembled prompt may already contain the selected input
 * files, so it uses that bundle before reaching for the file tools. */
function filePathContractNote(config: AgentConfig | undefined): string | null {
  if (!enabled(config, "read", true) && !enabled(config, "write", false) && !enabled(config, "edit", false)) return null;
  return 'The user prompt may already contain a selected input bundle. Treat the contents inside <file path="...">...</file> blocks as the primary source of context and use them directly; do not call read merely to retrieve a file that is already shown. If the read tool is unavailable, do not try to read these files again; they are already included in the prompt. If write or edit tools are unavailable and the task asks you to create or modify files, do not claim that you changed them; describe the proposed changes using unified diff syntax. The path is relative to the Mega-Prompt configuration root and is exactly what you should pass as the `path` argument to read, write, or edit when a tool call is needed. Use tools for inputs not included in the bundle, truncated content, or verification after an edit.';
}

const DEFAULT_COMPLETION_INSTRUCTIONS = "Answer the user's request from the content provided in the prompt. Follow the task instructions and any requested output format.";

/** Completion mode's system prompt. Completion mode registers no tools, so unlike
 * buildAgentInstructions it never mentions tools, inspection, or running tests. */
export function buildCompletionInstructions(config: CompletionConfig | undefined): string {
  return config?.instructions ?? DEFAULT_COMPLETION_INSTRUCTIONS;
}

export function buildAgentInstructions(config: AgentConfig | undefined): string {
  const base = config?.instructions ?? "Complete the user's task using the available file and command tools. Inspect before modifying files and verify changes with tests when appropriate.";
  const contractNote = filePathContractNote(config);
  return contractNote ? `${base}\n\n${contractNote}` : base;
}

/** How many model steps a run may take. Completion mode registers no tools and is
 * capped at one step; agent mode honours `agent.max_steps`, with a generous safety
 * ceiling when the config does not set one. */
export function resolveMaxSteps(toolsEnabled: boolean, agent: AgentConfig | undefined): number {
  return toolsEnabled ? (agent?.max_steps ?? 100) : 1;
}

/** What one settled stream produced, reduced to what the approval loop needs. */
export interface ApprovalTurn {
  status: AgentRunResult["status"];
  runId?: string;
  toolCallId?: string;
  result: AgentRunResult;
}

/** Drives one agent run, carrying the same options into every continuation.
 *
 * A tool call gated on `require_approval` makes the run suspend. The loop drains
 * the stream, normalizes it, and asks `approve` what to do; an approved call
 * resumes through `resume(true)` and a declined one through `resume(false)`, and
 * both carry the original options so a continuation request is identical to the
 * first. With no `approve` callback there is nobody to ask, so the suspended
 * result is returned as-is rather than guessed at.
 *
 * Kept separate from the Mastra wiring above so the loop can be tested without
 * driving Mastra's internal snapshot protocol.
 */
export async function driveApprovalLoop(opts: {
  initial: any;
  runOptions: Record<string, unknown>;
  approve?: (info: { model: string; runId?: string; toolCallId?: string }) => Promise<boolean>;
  resume: (previous: any, approved: boolean) => Promise<any>;
  drain: (output: any) => Promise<void>;
  normalize: (output: any) => Promise<AgentRunResult>;
  model: string;
  maxContinuations?: number;
}): Promise<AgentRunResult> {
  const { initial, runOptions, approve, resume, drain, normalize, model } = opts;
  const maxContinuations = opts.maxContinuations ?? 32;
  let streamOutput = initial;
  for (let attempt = 0; attempt < maxContinuations; attempt++) {
    await drain(streamOutput);
    const result = await normalize(streamOutput);
    if (result.status !== "pending_approval" || !approve) return result;
    const approved = await approve({ model, runId: result.runId, toolCallId: result.toolCallId });
    streamOutput = await resume(
      { runId: result.runId, toolCallId: result.toolCallId, options: runOptions },
      approved
    );
  }
  throw new Error("Agent exceeded the approval continuation limit");
}

/** Runs a single Mastra generation, with or without local tools. When
 * `input.toolsEnabled` is false (completion mode: no tool-calling), no tools are
 * registered at all regardless of `config.agent.tools`, and the run is capped at
 * one step — this is what lets completion and agent mode share one implementation. */
export const runMastraAgent: AgentRunner = async (input) => {
  const toolsEnabled = input.toolsEnabled ?? true;
  const spawnSync = input.spawnSync ?? ((cmd, options) => Bun.spawnSync(cmd, options));
  const model = resolveProviderModel(input.model, input.providerConfig, {
    fetch: input.fetch,
    request: input.modelRequest,
    idleTimeoutSeconds: input.idleTimeoutSeconds,
  });
  const agent = new Agent({
    id: `mega-prompt-agent-${Date.now()}`,
    name: "mega-prompt-agent",
    instructions: toolsEnabled ? buildAgentInstructions(input.config.agent) : buildCompletionInstructions(input.config.completion),
    model,
    tools: (toolsEnabled ? createLocalTools({ ...input, spawnSync }) : {}) as any,
  } as any);
  // Without a registered Mastra instance, Agent#execute always passes `mastra:
  // this.#mastra` (undefined) into the agentic-loop workflow, so a suspended tool
  // call's snapshot is never persisted anywhere on the *first* stream() call.
  // approveToolCall()/declineToolCall() then lazily create a fresh, empty ephemeral
  // Mastra and fail with "could not find a suspended run" even though the same
  // approve/decline was directed at the same Agent instance. Registering the agent
  // with a real (in-memory) Mastra instance up front makes `this.#mastra` — and so
  // the workflow-snapshot store — the same object across the initial stream() call
  // and every later resume, which is what suspend/resume for `require_approval`
  // tools actually needs.
  new Mastra({ agents: { [agent.id]: agent }, logger: false });

  const options: Record<string, unknown> = {
    // Keep a generous safety ceiling when callers do not provide one. The
    // study runner overrides this explicitly for reproducible experiments.
    maxSteps: resolveMaxSteps(toolsEnabled, input.config.agent),
  };
  // Reasoning is not set here: Mastra's modelSettings.reasoning has no effect with the
  // installed AI SDK providers (see FUTURE-PLAN.md). It reaches the request only through
  // input.modelRequest.reasoning -> buildReasoningBody, identically in both modes.
  // Passed on the initial stream() and every approve/decline continuation below (they
  // spread `options`), so each request of an agent run carries the same limit.
  if (input.maxOutputTokens) options.modelSettings = { maxOutputTokens: input.maxOutputTokens };

  return driveApprovalLoop({
    initial: await agent.stream(input.prompt, options as any),
    runOptions: options,
    approve: input.approve,
    model: input.model,
    drain: (output) => drainTextStream(output, input.onToken, input.onToolEvent, input.showReasoning),
    normalize: (output) => normalizeStreamOutput(output),
    resume: (previous, approved) =>
      approved
        ? agent.approveToolCall({ ...options, runId: previous.runId, toolCallId: previous.toolCallId } as any)
        : agent.declineToolCall({ ...options, runId: previous.runId, toolCallId: previous.toolCallId, reason: "Approval declined" } as any),
  });
};

export function normalizeAgentModel(model: string, provider?: string): string {
  const value = model.trim();
  if (!value) throw new Error("Agent model must not be empty");
  if (!provider) {
    if (!value.includes("/")) throw new Error(`Agent model '${value}' must use provider/model syntax or specify submission.provider`);
    return value;
  }
  const prefix = `${provider}/`;
  return value.startsWith(prefix) ? value : `${prefix}${value}`;
}

export function saveAgentResult(
  result: AgentRunResult,
  model: string,
  reasoning: string | null,
  timestamp: string,
  outputDir: string
): { outputFiles: string[]; responseFiles: string[] } {
  const base = `mega-reply-${model.replace(/\//g, "-")}-${reasoning ?? "none"}-${timestamp}`;
  const activityPath = join(outputDir, `${base}_agent.json`);
  writeFileSync(activityPath, JSON.stringify({ model, reasoning, status: result.status, runId: result.runId, toolCallId: result.toolCallId, toolCalls: result.toolCalls, toolResults: result.toolResults, steps: result.steps, usage: result.usage }, null, 2));
  const outputFiles = [activityPath];
  const responseFiles: string[] = [];
  if (result.status === "completed") {
    const responsePath = join(outputDir, `${base}.txt`);
    writeFileSync(responsePath, result.text);
    outputFiles.unshift(responsePath);
    responseFiles.push(responsePath);

    const reasoningTrace = extractReasoningTrace(result.steps);
    if (reasoningTrace) {
      const thinkPath = join(outputDir, `${base}_think.txt`);
      writeFileSync(thinkPath, `Reasoning trace — ${model} (${reasoning ?? "none"}, ${timestamp})\n\n${reasoningTrace}`);
      outputFiles.push(thinkPath);
    }
  }
  return { outputFiles, responseFiles };
}

function extractReasoningTrace(steps: unknown[]): string {
  return steps
    .map((step: any) => step?.reasoningText)
    .filter((text: unknown): text is string => typeof text === "string" && text.trim().length > 0)
    .join("\n\n")
    .trim();
}

export function agentHasMutatingTools(config: MegaPromptConfig): boolean {
  const tools = config.agent?.tools ?? {};
  return Boolean(tools.write?.enabled || tools.edit?.enabled || tools.bash?.enabled);
}
