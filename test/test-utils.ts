/**
 * Shared test utilities for the mega-prompt test suite.
 * Provides mocking helpers, fixtures, and common test patterns.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve, dirname, relative, extname } from "node:path";
import type { MegaPromptConfig, SectionConfig, ProviderConfig, ConvertConfig, SanitizationRule } from "../src/mega-prompt.ts";
import type { ProviderModel } from "../src/providers/types.ts";

// ============================================================================
// File System Helpers
// ============================================================================

export const TEST_ROOT = resolve(import.meta.dir, "..");
export const FIXTURES_DIR = join(TEST_ROOT, "fixtures");
export const UNIT_DIR = join(TEST_ROOT, "unit");

/** Create a temporary directory for test output */
export function createTempDir(prefix = "mega-test-"): string {
  const tmpDir = join(import.meta.dir, "..", "..", "tmp", `${prefix}${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tmpDir, { recursive: true });
  return tmpDir;
}

/** Clean up a temporary directory */
export function cleanupTempDir(dir: string): void {
  try {
    const { rmSync } = require("node:fs");
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

/** Write a test file */
export function writeTestFile(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

/** Read a test fixture */
export function readFixture(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name), "utf-8");
}

// ============================================================================
// Mock File System
// ============================================================================

export interface MockFileSystem {
  files: Map<string, string>;
  dirs: Set<string>;
  readFile(path: string): string;
  writeFile(path: string, content: string): void;
  exists(path: string): boolean;
  mkdir(path: string): void;
  readdir(path: string): string[];
  stat(path: string): { isFile(): boolean; isDirectory(): boolean };
  resolve(...paths: string[]): string;
  join(...paths: string[]): string;
  dirname(path: string): string;
  relative(from: string, to: string): string;
  extname(path: string): string;
}

/** Create a mock file system for testing */
export function createMockFS(initialFiles: Record<string, string> = {}): MockFileSystem {
  const files = new Map<string, string>();
  const dirs = new Set<string>("/");

  for (const [path, content] of Object.entries(initialFiles)) {
    const absPath = path.startsWith("/") ? path : `/${path}`;
    files.set(absPath, content);
    // Add parent directories
    let current = dirname(absPath);
    while (current !== "/") {
      dirs.add(current);
      current = dirname(current);
    }
  }

  return {
    files,
    dirs,
    readFile(path: string): string {
      const abs = this.resolve(path);
      const content = files.get(abs);
      if (content === undefined) throw new Error(`ENOENT: no such file '${abs}'`);
      return content;
    },
    writeFile(path: string, content: string): void {
      const abs = this.resolve(path);
      files.set(abs, content);
      let current = dirname(abs);
      while (current !== "/") {
        dirs.add(current);
        current = dirname(current);
      }
    },
    exists(path: string): boolean {
      return files.has(this.resolve(path)) || dirs.has(this.resolve(path));
    },
    mkdir(path: string): void {
      this.dirs.add(this.resolve(path));
    },
    readdir(path: string): string[] {
      const abs = this.resolve(path);
      if (!this.dirs.has(abs)) throw new Error(`ENOENT: no such directory '${abs}'`);
      const entries = new Set<string>();
      for (const filePath of files.keys()) {
        if (dirname(filePath) === abs) entries.add(filePath.split("/").pop()!);
      }
      for (const dirPath of dirs) {
        if (dirPath !== abs && dirname(dirPath) === abs) entries.add(dirPath.split("/").pop()!);
      }
      return Array.from(entries).sort();
    },
    stat(path: string): { isFile(): boolean; isDirectory(): boolean } {
      const abs = this.resolve(path);
      const isFile = files.has(abs);
      const isDir = dirs.has(abs);
      if (!isFile && !isDir) throw new Error(`ENOENT: no such file '${abs}'`);
      return { isFile: () => isFile, isDirectory: () => isDir };
    },
    resolve(...paths: string[]): string {
      let result = "/";
      for (const p of paths) {
        if (p.startsWith("/")) result = p;
        else result = join(result, p);
      }
      return result.replace(/\/+/g, "/");
    },
    join(...paths: string[]): string {
      return this.resolve(...paths);
    },
    dirname(path: string): string {
      return dirname(this.resolve(path));
    },
    relative(from: string, to: string): string {
      const fromAbs = this.resolve(from);
      const toAbs = this.resolve(to);
      return relative(fromAbs, toAbs);
    },
    extname(path: string): string {
      return extname(this.resolve(path));
    },
  };
}

// ============================================================================
// Mock Fetch
// ============================================================================

export interface MockFetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string | object;
  json(): Promise<object>;
  text(): Promise<string>;
}

export function createMockResponse(data: object, status = 200, ok = true): MockFetchResponse {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  return {
    ok,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: { "content-type": "application/json" },
    body: data,
    async json() { return data; },
    async text() { return body; },
  };
}

export function createMockFetch(responses: Map<string, MockFetchResponse | ((url: string, init?: RequestInit) => MockFetchResponse)>): typeof fetch {
  return async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = url instanceof URL ? url.toString() : url instanceof Request ? url.url : url;
    const response = responses.get(urlStr);
    if (!response) {
      return createMockResponse({ error: `No mock for ${urlStr}` }, 404, false);
    }
    const mockResp = typeof response === "function" ? response(urlStr, init) : response;
    return new Response(typeof mockResp.body === "string" ? mockResp.body : JSON.stringify(mockResp.body), {
      status: mockResp.status,
      statusText: mockResp.statusText,
      headers: mockResp.headers,
    });
  };
}

// ============================================================================
// Mock Bun.spawnSync
// ============================================================================

export interface MockSpawnResult {
  exitCode: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
}

export function createMockSpawnSync(results: Map<string, MockSpawnResult | ((cmd: string[]) => MockSpawnResult)>): typeof Bun.spawnSync {
  return (cmd: string[], options?: any): MockSpawnResult => {
    const key = cmd.join(" ");
    const result = results.get(key);
    if (!result) {
      return { exitCode: 1, stdout: new TextEncoder().encode(""), stderr: new TextEncoder().encode(`No mock for command: ${key}`) };
    }
    return typeof result === "function" ? result(cmd) : result;
  };
}

// ============================================================================
// Mock Prompt (for interactive tests)
// ============================================================================

export function createMockPrompt(responses: string[]): typeof globalThis.prompt {
  let index = 0;
  return async (prompt: string): Promise<string | null> => {
    if (index >= responses.length) return null;
    return responses[index++];
  };
}

// ============================================================================
// Test Fixtures
// ============================================================================

export const SAMPLE_CONFIG: MegaPromptConfig = {
  name: "Test Config",
  main_prompt: "This is the main prompt.",
  sections: [
    {
      tag: "context",
      type: "single",
      path: "context.txt",
      impact: "Project context",
    },
    {
      tag: "files",
      type: "files",
      path: "src",
      extensions: [".ts"],
      exclude: ["test.ts"],
      impact: "Source files",
    },
    {
      tag: "glob",
      type: "glob",
      path: "**/*.md",
      impact: "Markdown files",
    },
    {
      tag: "command",
      type: "command",
      command: ["echo", "hello"],
      impact: "Command output",
    },
  ],
  sanitization: [
    { pattern: "secret", replacement: "[REDACTED]", flags: "i" },
  ],
  max_file_chars: 10000,
  inject_section_roles: true,
  output_dir: "./output",
  submission: {
    provider: "openrouter",
    models: ["test-model"],
    reasoning: "high",
    enforce_zdr: true,
    interactive: false,
  },
  converters: {
    pandoc: ["pandoc", "{input}", "-f", "{from}", "-t", "{to}", "{args}"],
  },
  _config_dir: "/test/config",
};

export const SAMPLE_PROVIDER_CONFIG: ProviderConfig = {
  adapter: "openrouter",
  endpoint: "https://openrouter.ai/api/v1/chat/completions",
  api_key_env: "OPENROUTER_API_KEY",
  models_endpoint: "https://openrouter.ai/api/v1/models",
  zdr_endpoint: "https://openrouter.ai/api/v1/endpoints/zdr",
  provider_endpoint_template: "https://openrouter.ai/api/v1/models/{model_id}/endpoints",
  supports: {
    reasoning: true,
    zdr: true,
    provider_routing: true,
    context_length: true,
    model_sorting: ["intelligence", "price"],
    models_listing: true,
  },
  settings: {
    zdr: true,
    routing: "cheapest-healthy",
  },
  _name: "openrouter",
};

export const SAMPLE_MODELS: ProviderModel[] = [
  {
    id: "model-a",
    name: "Model A",
    pricing: { prompt: 0.000001, completion: 0.000002 },
    context_length: 8192,
    benchmarks: { artificial_analysis: { intelligence_index: 85 } },
  },
  {
    id: "model-b",
    name: "Model B",
    pricing: { prompt: 0.000005, completion: 0.00001 },
    context_length: 32768,
    benchmarks: { artificial_analysis: { intelligence_index: 92 } },
  },
  {
    id: "model-c",
    name: "Model C",
    pricing: { prompt: 0.0000005, completion: 0.000001 },
    context_length: 4096,
    benchmarks: { artificial_analysis: { intelligence_index: 70 } },
  },
];

export const SAMPLE_ZDR_MODELS = new Set(["model-a", "model-b"]);

export const SAMPLE_ENDPOINTS = [
  { tag: "provider1/model-a", status: 0, uptime_last_1d: 99.5, pricing: { prompt: 0.000001, completion: 0.000002 } },
  { tag: "provider2/model-a", status: 0, uptime_last_1d: 95.0, pricing: { prompt: 0.0000008, completion: 0.0000015 } },
  { tag: "provider3/model-a", status: 1, uptime_last_1d: 90.0, pricing: { prompt: 0.000002, completion: 0.000003 } },
];

export const SAMPLE_OPENROUTER_MODELS_RESPONSE = {
  data: SAMPLE_MODELS,
};

export const SAMPLE_ZDR_RESPONSE = {
  data: Array.from(SAMPLE_ZDR_MODELS).map(id => ({ model_id: id })),
};

export const SAMPLE_PROVIDER_ENDPOINTS_RESPONSE = {
  data: { endpoints: SAMPLE_ENDPOINTS },
};

export const SAMPLE_CHAT_RESPONSE = {
  choices: [
    {
      message: {
        content: "4",
        reasoning_content: "The answer is 2+2=4",
      },
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 5 },
};

/** A real OpenAI-compatible SSE response (`text/event-stream`, `data: {...}\n\n` events,
 * terminated by `data: [DONE]`), for tests that exercise Mastra's streaming generation
 * path (Agent.stream(), used by runMastraAgent for both completion and agent mode). */
export function sseChatResponse(events: Array<Record<string, unknown>>): Response {
  const body = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Converts a non-streaming OpenAI-shaped chat completion body (SAMPLE_CHAT_RESPONSE's
 * shape: a single choices[0].message) into a minimal one-delta SSE stream, so existing
 * non-streaming fixtures can drive the real streaming generation path in tests. */
export function sseFromChatCompletion(body: {
  choices: Array<{ message?: { content?: string; reasoning_content?: string; reasoning?: string } }>;
  usage?: Record<string, unknown>;
}): Response {
  const message = body.choices?.[0]?.message ?? {};
  const delta: Record<string, unknown> = {};
  if (message.content) delta.content = message.content;
  if (message.reasoning_content) delta.reasoning_content = message.reasoning_content;
  if (message.reasoning) delta.reasoning_content = message.reasoning;
  return sseChatResponse([
    { choices: [{ index: 0, delta, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: body.usage },
  ]);
}

// ============================================================================
// Assertion Helpers
// ============================================================================

/** Assert that a string contains a substring */
export function assertContains(haystack: string, needle: string, message?: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(message ?? `Expected to contain "${needle}" but got: ${haystack.slice(0, 200)}`);
  }
}

/** Assert that a string does not contain a substring */
export function assertNotContains(haystack: string, needle: string, message?: string): void {
  if (haystack.includes(needle)) {
    throw new Error(message ?? `Expected NOT to contain "${needle}"`);
  }
}

/** Assert that a value matches a regex */
export function assertMatches(value: string, pattern: RegExp, message?: string): void {
  if (!pattern.test(value)) {
    throw new Error(message ?? `Expected "${value}" to match ${pattern}`);
  }
}

/** Assert arrays are equal (shallow) */
export function assertArrayEqual<T>(actual: T[], expected: T[], message?: string): void {
  if (actual.length !== expected.length || actual.some((v, i) => v !== expected[i])) {
    throw new Error(message ?? `Arrays not equal. Expected: ${JSON.stringify(expected)}, Got: ${JSON.stringify(actual)}`);
  }
}

/** Assert objects are equal (shallow) */
export function assertObjectEqual(actual: object, expected: object, message?: string): void {
  const actualKeys = Object.keys(actual);
  const expectedKeys = Object.keys(expected);
  if (actualKeys.length !== expectedKeys.length || actualKeys.some(k => actual[k as keyof typeof actual] !== expected[k as keyof typeof expected])) {
    throw new Error(message ?? `Objects not equal. Expected: ${JSON.stringify(expected)}, Got: ${JSON.stringify(actual)}`);
  }
}

// ============================================================================
// Test Runner Helpers
// ============================================================================

/** Run a test with a mock file system */
export function withMockFS<T>(initialFiles: Record<string, string>, fn: (fs: MockFileSystem) => T | Promise<T>): T | Promise<T> {
  const fs = createMockFS(initialFiles);
  return fn(fs);
}

/** Run a test with mocked fetch */
export async function withMockFetch<T>(responses: Map<string, MockFetchResponse | ((url: string, init?: RequestInit) => MockFetchResponse)>, fn: (fetch: typeof fetch) => T | Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = createMockFetch(responses) as any;
  try {
    return await fn(globalThis.fetch);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/** Run a test with mocked Bun.spawnSync */
export async function withMockSpawnSync<T>(results: Map<string, MockSpawnResult | ((cmd: string[]) => MockSpawnResult)>, fn: (spawnSync: typeof Bun.spawnSync) => T | Promise<T>): Promise<T> {
  const originalSpawnSync = Bun.spawnSync;
  (Bun as any).spawnSync = createMockSpawnSync(results);
  try {
    return await fn(Bun.spawnSync);
  } finally {
    (Bun as any).spawnSync = originalSpawnSync;
  }
}

/** Run a test with mocked prompt */
export async function withMockPrompt<T>(responses: string[], fn: (prompt: typeof globalThis.prompt) => T | Promise<T>): Promise<T> {
  const originalPrompt = globalThis.prompt;
  globalThis.prompt = createMockPrompt(responses) as any;
  try {
    return await fn(globalThis.prompt);
  } finally {
    globalThis.prompt = originalPrompt;
  }
}

// ============================================================================
// Environment Helpers
// ============================================================================

/** Temporarily set environment variables */
export function withEnv<T>(env: Record<string, string | undefined>, fn: () => T | Promise<T>): T {
  const original: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    original[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** Runs `fn` with process.stdin.isTTY forced to `value` (default true), restoring the
 * original descriptor afterwards. Several code paths branch on isTTY() — the interactive
 * model picker and the ZDR / context-limit confirmations are unreachable without it —
 * and the test runner itself is never a TTY, so tests must set it explicitly. */
export function withTTY<T>(value: boolean, fn: () => T | Promise<T>): T | Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true, writable: true });
  const restore = () => {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  };
  const result = fn();
  if (result instanceof Promise) return result.finally(restore);
  restore();
  return result;
}

export function withConsoleOutput<T>(fn: () => T | Promise<T>): { output: string; result: T } {
  const logs: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => logs.push(args.join(" "));
  console.error = (...args) => logs.push("[ERROR] " + args.join(" "));
  try {
    const result = fn();
    return { output: logs.join("\n"), result: result as T };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}
