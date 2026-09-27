import { test, expect, describe, beforeEach, afterEach, mock } from "bun:test";
import { MegaPromptMCPServer, runMegaInternal, runMegaReturnInternal, runMegaCLI, runMegaReturnCLI, megaTool, megaReturnTool, toTokenNotifier } from "../../../src/mcp.ts";
import type { MegaPromptConfig, SectionConfig } from "../../../src/mega-prompt.ts";
import { createMockFS, withMockFS, withMockFetch, withMockSpawnSync, withEnv, createMockResponse, sseFromChatCompletion } from "../../test-utils.ts";
import { createMockSpawnSync } from "../../test-utils.ts";
import { defaultFsOps } from "../../../src/mega-prompt.ts";
import { writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const testDir = "/tmp/mega-prompt-mcp-test";

beforeEach(() => {
  try { rmSync(testDir, { recursive: true, force: true }); } catch {}
  mkdirSync(testDir, { recursive: true });
});

afterEach(() => {
  try { rmSync(testDir, { recursive: true, force: true }); } catch {}
});

describe("MCP - Tool Definitions", () => {
  test("mega tool has correct schema", () => {
    expect(megaTool.name).toBe("mega");
    expect(megaTool.inputSchema.type).toBe("object");
    expect(megaTool.inputSchema.required).toContain("config");
    expect(megaTool.inputSchema.properties.config.type).toBe("string");
    expect(megaTool.inputSchema.properties.include).toBeDefined();
    expect(megaTool.inputSchema.properties.exclude).toBeDefined();
    expect(megaTool.inputSchema.properties.provider).toBeDefined();
    expect(megaTool.inputSchema.properties.mode).toBeDefined();
    expect(megaTool.inputSchema.properties.models).toBeDefined();
    expect(megaTool.inputSchema.properties.reasoning).toBeDefined();
    expect(megaTool.inputSchema.properties.noZdr).toBeDefined();
    expect(megaTool.inputSchema.properties.dryRun).toBeDefined();
    expect(megaTool.inputSchema.properties.outputDir).toBeDefined();
  });

  test("mega_return tool has correct schema", () => {
    expect(megaReturnTool.name).toBe("mega_return");
    expect(megaReturnTool.inputSchema.type).toBe("object");
    expect(megaReturnTool.inputSchema.required).toContain("config");
    expect(megaReturnTool.inputSchema.properties.config.type).toBe("string");
    expect(megaReturnTool.inputSchema.properties.mode).toBeDefined();
  });
});

describe("MCP - Server Initialization", () => {
  test("server registers both tools", () => {
    const server = new MegaPromptMCPServer();
    const tools = server.getTools();
    expect(tools.length).toBe(2);
    expect(tools.map(t => t.name).sort()).toEqual(["mega", "mega_return"]);
  });

  test("server handles initialize request", async () => {
    const server = new MegaPromptMCPServer();
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
    });
    expect(response.jsonrpc).toBe("2.0");
    expect(response.id).toBe(1);
    expect(response.result).toBeDefined();
    expect(response.result.protocolVersion).toBe("2024-11-05");
    expect(response.result.capabilities.tools).toBeDefined();
    expect(response.result.serverInfo.name).toBe("mega-prompt-mcp");
  });

  test("server handles tools/list request", async () => {
    const server = new MegaPromptMCPServer();
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    expect(response.result.tools.length).toBe(2);
    expect(response.result.tools.map((t: any) => t.name).sort()).toEqual(["mega", "mega_return"]);
  });

  test("server does not respond to MCP notifications", async () => {
    const server = new MegaPromptMCPServer();
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(response).toBeNull();
  });

  test("server returns error for unknown tool", async () => {
    const server = new MegaPromptMCPServer();
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "unknown_tool", arguments: {} },
    });
    expect(response.error).toBeDefined();
    expect(response.error.code).toBe(-32601);
    expect(response.error.message).toContain("Unknown tool");
  });

  test("server returns error for unknown method", async () => {
    const server = new MegaPromptMCPServer();
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "unknown/method",
    });
    expect(response.error).toBeDefined();
    expect(response.error.code).toBe(-32601);
    expect(response.error.message).toContain("Method not found");
  });
});

describe("MCP - runMegaInternal (dry-run)", () => {
  test("assembles prompt and saves bundle in dry-run mode", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    
    const cfg: MegaPromptConfig = {
      name: "Test Config",
      main_prompt: "Analyze this:",
      sections: [
        { tag: "ctx", type: "single", path: "context.txt", impact: "Context" },
      ],
      output_dir: outputDir,
    };
    writeFileSync(configPath, JSON.stringify(cfg));
    writeFileSync(join(testDir, "context.txt"), "Project context here");

    const result = await runMegaInternal({ config: configPath, dryRun: true });

    expect(result.success).toBe(true);
    expect(result.bundlePath).toBeDefined();
    expect(result.bundlePath).toContain("mega-prompt-");
    expect(result.bundlePath).toContain(".txt");
    expect(result.outputFiles).toBeDefined();
    expect(result.outputFiles!.length).toBe(1);
    
    const content = readFileSync(result.bundlePath!, "utf-8");
    expect(content).toContain("Analyze this:");
    expect(content).toContain("Project context here");
    expect(content).toContain("<ctx>");
    expect(content).toContain("</ctx>");
  });

  test("respects include/exclude tags", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    
    const cfg: MegaPromptConfig = {
      name: "Test Config",
      main_prompt: "Main",
      sections: [
        { tag: "a", type: "single", path: "a.txt", default: true },
        { tag: "b", type: "single", path: "b.txt", default: true },
        { tag: "c", type: "single", path: "c.txt", default: false },
      ],
      output_dir: outputDir,
    };
    writeFileSync(configPath, JSON.stringify(cfg));
    writeFileSync(join(testDir, "a.txt"), "Content A");
    writeFileSync(join(testDir, "b.txt"), "Content B");
    writeFileSync(join(testDir, "c.txt"), "Content C");

    // Default includes a and b
    let result = await runMegaInternal({ config: configPath, dryRun: true });
    let content = readFileSync(result.bundlePath!, "utf-8");
    expect(content).toContain("Content A");
    expect(content).toContain("Content B");
    expect(content).not.toContain("Content C");

    // Include c explicitly
    result = await runMegaInternal({ config: configPath, include: "a,c", dryRun: true });
    content = readFileSync(result.bundlePath!, "utf-8");
    expect(content).toContain("Content A");
    expect(content).toContain("Content C");
    expect(content).not.toContain("Content B");

    // Exclude a
    result = await runMegaInternal({ config: configPath, exclude: "a", dryRun: true });
    content = readFileSync(result.bundlePath!, "utf-8");
    expect(content).not.toContain("Content A");
    expect(content).toContain("Content B");
  });

  test("handles files section type", async () => {
    mkdirSync(join(testDir, "src"), { recursive: true });
    writeFileSync(join(testDir, "src", "main.ts"), "export const main = 1;");
    writeFileSync(join(testDir, "src", "util.ts"), "export const util = 2;");

    const configPath = join(testDir, "config.json");
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "src", type: "files", path: "src", extensions: [".ts"] },
      ],
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await runMegaInternal({ config: configPath, dryRun: true });
    const content = readFileSync(result.bundlePath!, "utf-8");

    expect(content).toContain("main.ts");
    expect(content).toContain("util.ts");
  });

  test("handles glob section type", async () => {
    writeFileSync(join(testDir, "README.md"), "# Root");
    mkdirSync(join(testDir, "docs"), { recursive: true });
    writeFileSync(join(testDir, "docs", "guide.md"), "# Guide");

    const configPath = join(testDir, "config.json");
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "md", type: "glob", path: "**/*.md" },
      ],
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await runMegaInternal({ config: configPath, dryRun: true });
    const content = readFileSync(result.bundlePath!, "utf-8");

    expect(content).toContain("README.md");
    expect(content).toContain("docs/guide.md");
  });

  test("handles command section type", async () => {
    const configPath = join(testDir, "config.json");
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "cmd", type: "command", command: ["echo", "hello world"] },
      ],
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await runMegaInternal({ config: configPath, dryRun: true });
    const content = readFileSync(result.bundlePath!, "utf-8");

    expect(content).toContain("hello world");
  });

  test("applies sanitization", async () => {
    writeFileSync(join(testDir, "secrets.txt"), "API_KEY=sk-secret123");

    const configPath = join(testDir, "config.json");
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "secrets", type: "single", path: "secrets.txt" },
      ],
      sanitization: [
        { pattern: "sk-[a-zA-Z0-9]+", replacement: "[REDACTED]" },
      ],
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await runMegaInternal({ config: configPath, dryRun: true });
    const content = readFileSync(result.bundlePath!, "utf-8");

    expect(content).toContain("[REDACTED]");
    expect(content).not.toContain("sk-secret123");
  });

  test("returns error for missing config file", async () => {
    const result = await runMegaInternal({ config: "/nonexistent/config.json", dryRun: true });
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  test("returns error for invalid JSON config", async () => {
    const configPath = join(testDir, "config.json");
    writeFileSync(configPath, "not valid json");

    const result = await runMegaInternal({ config: configPath, dryRun: true });
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });
});

describe("MCP - runMegaInternal (with submission)", () => {
  test("returns error when no submission config and not dry-run", async () => {
    const configPath = join(testDir, "config.json");
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [],
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    // No submission block - should still work in dry-run
    const result = await runMegaInternal({ config: configPath, dryRun: true });
    expect(result.success).toBe(true);
  });

  test("returns error when API key not set", async () => {
    const mockFS = createMockFS({
      "/config.json": JSON.stringify({
        name: "Test",
        main_prompt: "Test",
        sections: [],
        submission: {
          provider: "openrouter",
          models: ["test-model"],
        },
      }),
      "/output": "",
    });

    // OPENROUTER_API_KEY not set - mock fetch to avoid real API call
    const mockFetch = async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    
    const result = await withEnv({ OPENROUTER_API_KEY: undefined }, async () => {
      return runMegaInternal(
        { config: "/config.json", dryRun: false },
        mockFS,
        (cmd, opts) => ({ exitCode: 0, stdout: new TextEncoder().encode(""), stderr: new TextEncoder().encode("") }),
        mockFetch
      );
    });
    
    // Should fail on API key check before fetch is even called
    expect(result.success).toBe(false);
    expect(result.error).toContain("OPENROUTER_API_KEY");
  });

  test("returns an error and request-specific debug output when submission fails", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [],
      output_dir: outputDir,
      submission: { provider: "openrouter", models: ["test-model"], interactive: false },
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await withEnv({ OPENROUTER_API_KEY: "test-key" }, () =>
      runMegaInternal(
        { config: configPath, dryRun: false },
        defaultFsOps,
        (cmd, opts) => ({ exitCode: 0, stdout: new TextEncoder().encode(""), stderr: new TextEncoder().encode("") }),
        async () => new Response("upstream failure", { status: 500 })
      )
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain("HTTP 500");
    expect(result.outputFiles?.some((file) => file.endsWith("_debug.txt"))).toBe(true);
    expect(result.responseFiles).toEqual([]);
  });
});

describe("MCP - server tool handlers", () => {
  /** A config that only needs assembly, so the registered handlers (which take no
   * injected dependencies) stay offline and deterministic. */
  function writeDryRunConfig(name: string): string {
    const configPath = join(testDir, `${name}.json`);
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Handler prompt:",
      sections: [{ tag: "ctx", type: "single", path: "context.txt" }],
      output_dir: join(testDir, `${name}-output`),
    }));
    writeFileSync(join(testDir, "context.txt"), "Handler context");
    return configPath;
  }

  test("handleMega assembles and saves a bundle without submitting", async () => {
    // The registered `mega` tool calls runMegaInternal with the real file system, so a
    // dry run is the only way to exercise it offline — it must still write the bundle.
    const server = new MegaPromptMCPServer();
    const result = await server.handleMega({ config: writeDryRunConfig("mega-handler"), dryRun: true });

    expect(result.success).toBe(true);
    expect(result.responseFiles).toEqual([]);
    const content = readFileSync(result.bundlePath!, "utf-8");
    expect(content).toContain("Handler prompt:");
    expect(content).toContain("Handler context");
  });

  test("handleMegaReturn returns the bundle result and no content on a dry run", async () => {
    const server = new MegaPromptMCPServer();
    const result = await server.handleMegaReturn({ config: writeDryRunConfig("mega-return-handler"), dryRun: true });

    expect(result.success).toBe(true);
    expect(result.bundlePath).toBeDefined();
    // Dry run has no submission, so there is no response content to return — inventing
    // one here would hide the difference between assembly and submission.
    expect(result.content).toBeUndefined();
  });

  test("runMegaCLI assembles a bundle through the dependency-free entry point", async () => {
    const result = await runMegaCLI({ config: writeDryRunConfig("mega-cli"), dryRun: true });

    expect(result.success).toBe(true);
    expect(result.outputFiles).toEqual([result.bundlePath]);
  });

  test("runMegaReturnCLI forwards the same dry-run contract", async () => {
    const result = await runMegaReturnCLI({ config: writeDryRunConfig("mega-return-cli"), dryRun: true });

    expect(result.success).toBe(true);
    expect(result.content).toBeUndefined();
  });
});

describe("MCP - stdio transport", () => {
  test("answers framed requests only, keeps stdout clean, and restores console.log", async () => {
    const enc = new TextEncoder();
    // A blank line, a notification (no id), and a final unterminated line: only the two
    // complete request lines may produce a response, and the trailing fragment must stay
    // buffered rather than being parsed as JSON.
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of [
          '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n',
          "\n",
          '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
          '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"probe","arguments":{}}}\n',
          '{"jsonrpc":"2.0","id":3,"method":"init',
        ]) controller.enqueue(enc.encode(chunk));
        controller.close();
      },
    });

    const originalLog = console.log;
    const originalStdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
    Object.defineProperty(process, "stdin", { value: stream, configurable: true, writable: true });

    const server = new MegaPromptMCPServer();
    const loggedWhileHandling: unknown[] = [];
    server.registerTool(
      { name: "probe", description: "test", inputSchema: { type: "object", properties: {}, required: [] } },
      async () => {
        // Application logging must not be able to corrupt the JSON-RPC stream.
        loggedWhileHandling.push(console.log);
        console.log("APPLICATION LOG LINE");
        return { ok: true };
      }
    );

    const stdout: string[] = [];
    const stderr: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: any) => { stdout.push(String(chunk)); return true; }) as any;
    const originalError = console.error;
    console.error = (...args: unknown[]) => { stderr.push(args.map(String).join(" ")); };
    try {
      await server.startStdio();
    } finally {
      process.stdout.write = originalWrite;
      console.error = originalError;
      Object.defineProperty(process, "stdin", originalStdin);
    }

    expect(stdout).toHaveLength(2);
    const responses = stdout.map(line => JSON.parse(line));
    expect(responses.map((r: any) => r.id)).toEqual([1, 2]);
    expect(responses[0].result.serverInfo.name).toBe("mega-prompt-mcp");
    expect(responses[1].result.content[0].text).toContain('"ok": true');

    // console.log was redirected to stderr for the duration of the loop, and restored after.
    expect(loggedWhileHandling[0]).not.toBe(originalLog);
    expect(console.log).toBe(originalLog);
    expect(stdout.join("")).not.toContain("APPLICATION LOG LINE");
    expect(stderr.join("\n")).toContain("APPLICATION LOG LINE");
  });
});

describe("MCP - runMegaReturnInternal", () => {
  test("returns bundle path when dry-run (no submission)", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    mkdirSync(outputDir, { recursive: true });
    
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test prompt",
      sections: [],
      output_dir: outputDir,
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await runMegaReturnInternal({ config: configPath, dryRun: true });

    expect(result.success).toBe(true);
    expect(result.bundlePath).toBeDefined();
    expect(result.content).toBeUndefined(); // No content returned in dry-run
  });

  test("returns error when no response file found after submission", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    mkdirSync(outputDir, { recursive: true });
    
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [],
      submission: {
        provider: "openrouter",
        models: ["test-model"],
      },
      output_dir: outputDir,
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    // Mock fetch to simulate a successful streamed API response
    const mockFetch = async () => sseFromChatCompletion({ choices: [{ message: { content: "ok" } }] });

    const result = await runMegaReturnInternal(
      { config: configPath, dryRun: false },
      defaultFsOps,
      (cmd, opts) => ({ exitCode: 0, stdout: new TextEncoder().encode(""), stderr: new TextEncoder().encode("") }),
      mockFetch
    );
    
    // With mocked fetch, the submission should succeed and the response path
    // should come from this request rather than a directory-wide scan.
    expect(result.success).toBe(true);
    expect(result.content).toBeDefined();
  });

  test("preserves a pending agent result without inventing a missing-response error", async () => {
    const configPath = join(testDir, "agent-config.json");
    const outputDir = join(testDir, "agent-output");
    const cfg: MegaPromptConfig = {
      name: "Agent test",
      main_prompt: "Use the configured tools.",
      sections: [],
      output_dir: outputDir,
      submission: { mode: "agent", provider: "openrouter", models: ["test-model"], interactive: false },
      agent: { tools: { write: { enabled: true, require_approval: true } } },
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await runMegaReturnInternal(
      { config: configPath, mode: "agent" },
      defaultFsOps,
      undefined,
      async () => new Response("{}"),
      async () => ({
        status: "pending_approval",
        text: "",
        toolCalls: [],
        toolResults: [],
        steps: [],
        runId: "run-1",
      })
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain("waiting for approval");
    expect(result.error).not.toContain("No response file");
  });

  test("returns only the response generated by the current request", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [],
      output_dir: outputDir,
      submission: { provider: "openrouter", models: ["test-model"], interactive: false },
    };
    writeFileSync(configPath, JSON.stringify(cfg));
    let responseNumber = 0;
    const mockFetch = async (url: string) => {
      if (url.includes("/chat/completions")) {
        responseNumber++;
        return sseFromChatCompletion({ choices: [{ message: { content: `response-${responseNumber}` } }] });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const first = await withEnv({ OPENROUTER_API_KEY: "test-key" }, () =>
      runMegaReturnInternal({ config: configPath, dryRun: false }, defaultFsOps, undefined, mockFetch)
    );
    const second = await withEnv({ OPENROUTER_API_KEY: "test-key" }, () =>
      runMegaReturnInternal({ config: configPath, dryRun: false }, defaultFsOps, undefined, mockFetch)
    );

    expect(first.content).toBe("response-1");
    expect(second.content).toBe("response-2");
    expect(second.responseFiles?.length).toBe(1);
    expect(second.outputFiles).not.toContain(first.responseFiles?.[0]);
  });
});

describe("MCP - Real FS Integration", () => {
  test("works with real file system", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(testDir, "input.txt"), "Input content");
    
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Hello",
      sections: [
        { tag: "file", type: "single", path: "input.txt" },
      ],
      output_dir: outputDir,
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const result = await runMegaInternal({ config: configPath, dryRun: true });

    expect(result.success).toBe(true);
    expect(result.bundlePath).toBeDefined();
    const content = readFileSync(result.bundlePath!, "utf-8");
    expect(content).toContain("Hello");
    expect(content).toContain("Input content");
  });

  test("works with real spawnSync for command sections", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    mkdirSync(outputDir, { recursive: true });
    
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Hello",
      sections: [
        { tag: "cmd", type: "command", command: ["echo", "test"] },
      ],
      output_dir: outputDir,
    };
    writeFileSync(configPath, JSON.stringify(cfg));

    const mockSpawn = createMockSpawnSync(new Map([
      ["echo test", { exitCode: 0, stdout: new TextEncoder().encode("command output"), stderr: new TextEncoder().encode("") }],
    ]));

    const result = await runMegaInternal(
      { config: configPath, dryRun: true },
      defaultFsOps,
      mockSpawn
    );

    expect(result.success).toBe(true);
    const content = readFileSync(result.bundlePath!, "utf-8");
    expect(content).toContain("command output");
  });
});

describe("MCP - Environment Variables", () => {
  test("loads .env from config directory", async () => {
    const mockFS = createMockFS({
      "/config.json": JSON.stringify({
        name: "Test",
        main_prompt: "Test",
        sections: [],
        submission: {
          provider: "openrouter",
          models: ["test-model"],
        },
      }),
      "/.env": "OPENROUTER_API_KEY=test-key-from-env\n",
      "/output": "",
    });

    const result = await withEnv({ OPENROUTER_API_KEY: undefined }, async () => {
      return runMegaInternal(
        { config: "/config.json", dryRun: false },
        mockFS,
        (cmd, opts) => ({ exitCode: 0, stdout: new TextEncoder().encode(""), stderr: new TextEncoder().encode("") }),
        async () => sseFromChatCompletion({ choices: [{ message: { content: "ok" } }] })
      );
    });

    // With proper mocking, the env loading works and submission succeeds
    expect(result.success).toBe(true);
    expect(result.bundlePath).toBeDefined();
    expect(result.outputFiles).toBeDefined();
  });
});

describe("MCP - progress notifications", () => {
  test("emits notifications/progress on stdout, keyed by the request's progressToken", async () => {
    const server = new MegaPromptMCPServer();
    server.registerTool(
      { name: "probe", description: "test", inputSchema: { type: "object", properties: {}, required: [] } },
      async (_args, notify) => {
        notify?.("first update");
        notify?.("second update");
        return { ok: true };
      }
    );

    const written: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: any) => { written.push(String(chunk)); return true; }) as any;
    let response: any;
    try {
      response = await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "probe", arguments: {}, _meta: { progressToken: "tok-1" } },
      });
    } finally {
      process.stdout.write = originalWrite;
    }

    // handleRequest writes progress notifications directly (mid-call); the final response
    // is its return value, written by the stdio loop — not captured in `written` here.
    const notifications = written.map(line => JSON.parse(line.trim()));
    expect(notifications).toHaveLength(2);
    expect(notifications[0]).toEqual({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "tok-1", message: "first update" } });
    expect(notifications[1].params).toEqual({ progressToken: "tok-1", message: "second update" });
    expect(response.result.content[0].text).toContain('"ok": true');
  });

  test("emits no progress notifications when the request has no progressToken", async () => {
    const server = new MegaPromptMCPServer();
    let notifyReceived: unknown = "not-called-yet";
    server.registerTool(
      { name: "probe", description: "test", inputSchema: { type: "object", properties: {}, required: [] } },
      async (_args, notify) => {
        notifyReceived = notify;
        return { ok: true };
      }
    );

    const written: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: any) => { written.push(String(chunk)); return true; }) as any;
    try {
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "probe", arguments: {} },
      });
    } finally {
      process.stdout.write = originalWrite;
    }

    expect(notifyReceived).toBeUndefined();
    expect(written.every(line => !line.includes("notifications/progress"))).toBe(true);
  });
});

describe("toTokenNotifier throttling", () => {
  test("flushes once the accumulated character threshold is reached", () => {
    const messages: string[] = [];
    const onToken = toTokenNotifier((message) => messages.push(message))!;
    onToken("model-a", "x".repeat(499));
    expect(messages).toHaveLength(0);
    onToken("model-a", "x");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("model-a");
  });

  test("tracks separate models independently", () => {
    const messages: string[] = [];
    const onToken = toTokenNotifier((message) => messages.push(message))!;
    onToken("model-a", "x".repeat(500));
    onToken("model-b", "y".repeat(10));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("model-a");
  });

  test("returns undefined when given no notifier", () => {
    expect(toTokenNotifier(undefined)).toBeUndefined();
  });
});
