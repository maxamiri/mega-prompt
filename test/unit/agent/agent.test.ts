import { describe, expect, mock, test } from "bun:test";
import { buildAgentInstructions, buildCompletionInstructions, createLocalTools, driveApprovalLoop, normalizeAgentModel, resolveMaxSteps } from "../../../src/agent.ts";
import type { AgentFileOps, AgentRunResult } from "../../../src/agent.ts";
import type { MegaPromptConfig } from "../../../src/mega-prompt.ts";
import { runMegaInternal } from "../../../src/mcp.ts";
import { createMockFS, createTempDir, cleanupTempDir, sseChatResponse } from "../../test-utils.ts";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { runMastraAgent } from "../../../src/agent.ts";

function agentConfig(overrides: MegaPromptConfig["agent"] = {}): MegaPromptConfig {
  return {
    name: "agent-test",
    main_prompt: "test",
    sections: [],
    _config_dir: "/repo",
    agent: overrides,
  };
}

function asAgentFS(fs: ReturnType<typeof createMockFS>): AgentFileOps {
  return {
    readFile: (path) => fs.readFile(path),
    writeFile: (path, content) => fs.writeFile(path, content),
    mkdir: (path) => fs.mkdir(path),
  };
}

describe("agent configuration", () => {
  test("normalizes provider and model identifiers for Mastra", () => {
    expect(normalizeAgentModel("z-ai/glm-5.3-flash", "openrouter")).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(normalizeAgentModel("openrouter/z-ai/glm-5.3-flash", "openrouter")).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(normalizeAgentModel("anthropic/claude-sonnet", undefined)).toBe("anthropic/claude-sonnet");
    expect(() => normalizeAgentModel("claude-sonnet", undefined)).toThrow();
  });

  test("instructions explain that bundled files should be used before file tools", () => {
    const withDefaults = buildAgentInstructions(undefined);
    expect(withDefaults).toContain('<file path="...">');
    expect(withDefaults).toContain("selected input bundle");
    expect(withDefaults).not.toContain("selected repository bundle");
    expect(withDefaults).toContain("do not call read merely to retrieve a file that is already shown");
    expect(withDefaults).toContain("If the read tool is unavailable, do not try to read these files again");
    expect(withDefaults).toContain("If write or edit tools are unavailable and the task asks you to create or modify files");
    expect(withDefaults).toContain("using unified diff syntax");
    expect(withDefaults).toContain("truncated content");

    const withCustom = buildAgentInstructions({ instructions: "Ship the feature end to end." });
    expect(withCustom).toContain("Ship the feature end to end.");
    expect(withCustom).toContain("do not call read merely to retrieve a file that is already shown");
    expect(withCustom).toContain("If the read tool is unavailable, do not try to read these files again");
    expect(withCustom).toContain("If write or edit tools are unavailable and the task asks you to create or modify files");
  });

  test("omits the file-path note when no file tool is enabled", () => {
    const bashOnly = buildAgentInstructions({ tools: { read: { enabled: false }, bash: { enabled: true } } });
    expect(bashOnly).not.toContain("<file path");
  });
});

describe("agent local tools", () => {
  test("exposes the standard read, bash, edit, and write tool contract", async () => {
    const fs = createMockFS({ "/repo/src/main.ts": "before\nsecond\n" });
    const spawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("feature acceptance passed"),
      stderr: new TextEncoder().encode(""),
    }));
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({
        tools: {
          read: { enabled: true },
          bash: { enabled: true, require_approval: false },
          edit: { enabled: true, require_approval: false },
          write: { enabled: true, require_approval: false },
        },
      }),
      fileOps: asAgentFS(fs),
      spawnSync: spawn as any,
    });

    expect(Object.keys(tools).sort()).toEqual(["bash", "edit", "read", "write"]);
    const read = await tools.read.execute({ path: "src/main.ts", offset: 2, limit: 1 }, {} as any);
    expect(read.content).toBe("second");
    await tools.edit.execute({ path: "src/main.ts", edits: [{ oldText: "before", newText: "after" }] }, {} as any);
    await tools.write.execute({ path: "src/new.ts", content: "export const value = 1;" }, {} as any);
    const command = await tools.bash.execute({ command: "node --version" }, {} as any);
    expect(command.stdout).toBe("feature acceptance passed");
    expect(spawn).toHaveBeenCalledWith(["bash", "-lc", "node --version"], expect.objectContaining({ cwd: "/repo" }));
    expect(fs.readFile("/repo/src/main.ts")).toContain("after");
    expect(fs.readFile("/repo/src/new.ts")).toContain("value = 1");
  });

  test("read, write, and edit have full filesystem access, matching pi", async () => {
    const fs = createMockFS({ "/repo/src/main.ts": "export const main = true;", "/secret.txt": "top secret" });
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({ tools: { read: { enabled: true }, write: { enabled: true, require_approval: false } } }),
      fileOps: asAgentFS(fs),
    });

    const read = await tools.read.execute({ path: "src/main.ts" }, {} as any);
    expect(read.content).toContain("main = true");
    expect(read.path).toBe("src/main.ts");

    // No root containment: paths outside the config directory are readable/writable, as in pi.
    const outside = await tools.read.execute({ path: "../secret.txt" }, {} as any);
    expect(outside.content).toBe("top secret");
    await tools.write.execute({ path: "/tmp/mega-agent-full-access-test.txt", content: "anywhere" }, {} as any);
    expect(fs.readFile("/tmp/mega-agent-full-access-test.txt")).toBe("anywhere");
  });

  test("write and command tools are disabled unless explicitly enabled", () => {
    const fs = createMockFS({ "/repo/src/main.ts": "before" });
    const tools = createLocalTools({ prompt: "", model: "openrouter/test", config: agentConfig(), fileOps: asAgentFS(fs) });
    expect(tools.write).toBeUndefined();
    expect(tools.bash).toBeUndefined();
    expect(tools.edit).toBeUndefined();
  });

  test("read truncates at max_file_chars and says how much was omitted", async () => {
    // The truncation note is part of the tool contract: the model must be able to
    // tell that content was dropped and continue with offset/limit.
    const fs = createMockFS({ "/repo/big.txt": "x".repeat(50) });
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({ tools: { read: { enabled: true, max_file_chars: 10 } } }),
      fileOps: asAgentFS(fs),
    });

    const result = await tools.read.execute({ path: "big.txt" }, {} as any);
    expect(result.content).toBe(`${"x".repeat(10)}\n[... truncated, 40 characters omitted ...]`);
  });

  test("edit refuses an oldText that matches more than one region", async () => {
    const fs = createMockFS({ "/repo/dup.ts": "const a = 1;\nconst b = 1;\n" });
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({ tools: { edit: { enabled: true, require_approval: false } } }),
      fileOps: asAgentFS(fs),
    });

    expect(tools.edit.execute({ path: "dup.ts", edits: [{ oldText: " = 1;", newText: " = 2;" }] }, {} as any))
      .rejects.toThrow("oldText must match a unique region of the file");
    // The file is untouched: a rejected edit is all-or-nothing, not partially applied.
    expect(fs.readFile("/repo/dup.ts")).toBe("const a = 1;\nconst b = 1;\n");
  });

  test("edit refuses overlapping edits rather than applying them in an arbitrary order", async () => {
    const fs = createMockFS({ "/repo/overlap.ts": "alpha beta gamma" });
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({ tools: { edit: { enabled: true, require_approval: false } } }),
      fileOps: asAgentFS(fs),
    });

    expect(tools.edit.execute({
      path: "overlap.ts",
      edits: [{ oldText: "alpha beta", newText: "A" }, { oldText: "beta gamma", newText: "B" }],
    }, {} as any)).rejects.toThrow("Edits must not overlap");
    expect(fs.readFile("/repo/overlap.ts")).toBe("alpha beta gamma");
  });

  test("edit applies several disjoint edits regardless of the order they were requested in", async () => {
    const fs = createMockFS({ "/repo/two.ts": "first\nmiddle\nlast\n" });
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({ tools: { edit: { enabled: true, require_approval: false } } }),
      fileOps: asAgentFS(fs),
    });

    // Edits are sorted by position internally, so a later edit that appears earlier
    // in the file still lands in the right place.
    await tools.edit.execute({
      path: "two.ts",
      edits: [{ oldText: "last", newText: "LAST" }, { oldText: "first", newText: "FIRST" }],
    }, {} as any);
    expect(fs.readFile("/repo/two.ts")).toBe("FIRST\nmiddle\nLAST\n");
  });

  test("bash truncates oversized stdout and stderr at the configured limit", async () => {
    const fs = createMockFS({ "/repo/src/main.ts": "before" });
    const spawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("o".repeat(20)),
      stderr: new TextEncoder().encode("e".repeat(20)),
    }));
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({ tools: { bash: { enabled: true, require_approval: false, max_file_chars: 5 } } }),
      fileOps: asAgentFS(fs),
      spawnSync: spawn as any,
    });

    const result = await tools.bash.execute({ command: "noisy" }, {} as any);
    expect(result.stdout).toBe(`${"o".repeat(5)}\n[... truncated, 15 characters omitted ...]`);
    expect(result.stderr).toBe(`${"e".repeat(5)}\n[... truncated, 15 characters omitted ...]`);
  });

  test("bash executes any command, matching pi, with full environment inheritance", async () => {
    const fs = createMockFS({ "/repo/src/main.ts": "before" });
    const spawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("tests passed"),
      stderr: new TextEncoder().encode(""),
    }));
    const tools = createLocalTools({
      prompt: "",
      model: "openrouter/test",
      config: agentConfig({
        tools: {
          bash: { enabled: true, require_approval: false },
        },
      }),
      fileOps: asAgentFS(fs),
      spawnSync: spawn as any,
    });

    const commandResult = await tools.bash.execute({ command: "bun test" }, {} as any);
    expect(commandResult.stdout).toBe("tests passed");
    expect(spawn).toHaveBeenCalledWith(["bash", "-lc", "bun test"], expect.objectContaining({ env: expect.objectContaining({ PATH: process.env.PATH }) }));
  });
});

test("agent submission saves the bundle before invoking the runner", async () => {
  const outputDir = createTempDir("mega-agent-integration-");
  try {
    const fs = createMockFS({
      "/repo/config.json": JSON.stringify({
        name: "agent integration",
        main_prompt: "Inspect the supplied code.",
        sections: [{ tag: "source", type: "single", path: "main.ts" }],
        submission: { mode: "agent", provider: "openrouter", models: ["test/model"], interactive: false },
      }),
      "/repo/main.ts": "export const value = 1;",
    });
    let sawBundle = false;
    const runner = mock(async (): Promise<AgentRunResult> => {
      sawBundle = readdirSync(outputDir).some(name => name.startsWith("mega-prompt-") && name.endsWith(".txt"));
      return { status: "completed", text: "agent response", toolCalls: [], toolResults: [], steps: [], usage: { inputTokens: 10, outputTokens: 4 } };
    });

    const result = await runMegaInternal(
      { config: "/repo/config.json", mode: "agent", outputDir, noZdr: false },
      fs,
      undefined,
      async () => new Response("{}"),
      runner
    );

    expect(result.success).toBe(true);
    expect(sawBundle).toBe(true);
    expect(result.responseFiles).toHaveLength(1);
    expect(readFileSync(result.responseFiles![0], "utf-8")).toBe("agent response");
    expect(result.outputFiles?.some(file => file.endsWith("_agent.json"))).toBe(true);
  } finally {
    cleanupTempDir(outputDir);
  }
});

test("agent mode uses a configured local endpoint for a tool continuation", async () => {
  // No real socket: the underlying HTTP transport is injected via AgentRunnerInput.fetch,
  // the DI seam resolveProviderModel() threads down to the AI SDK provider's `fetch` option.
  const root = createTempDir("mega-agent-endpoint-");
  const previous = process.env.TEST_AGENT_KEY;
  process.env.TEST_AGENT_KEY = "test-key";
  let calls = 0;
  const mockFetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
    calls++;
    const body = JSON.parse(String(init?.body ?? "{}"));
    const hasToolResult = body.messages.some((message: any) => message.role === "tool");
    return hasToolResult
      ? sseChatResponse([
          { choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        ])
      : sseChatResponse([
          { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "read", arguments: '{"path":"index.js"}' } }] }, finish_reason: null }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ]);
  });
  try {
    writeFileSync(`${root}/index.js`, "export default 1;\n");
    const result = await runMastraAgent({
      prompt: "Read index.js, then finish.",
      model: "openrouter/test-model",
      reasoning: null,
      config: agentConfig({
        tools: { read: { enabled: true } },
      }),
      providerConfig: {
        endpoint: "http://127.0.0.1:1/v1/chat/completions",
        api_key_env: "TEST_AGENT_KEY",
      },
      fetch: mockFetch as unknown as typeof fetch,
    });
    expect(result.status).toBe("completed");
    expect(result.text).toBe("done");
    expect(calls).toBe(2);
  } finally {
    cleanupTempDir(root);
    if (previous === undefined) delete process.env.TEST_AGENT_KEY;
    else process.env.TEST_AGENT_KEY = previous;
  }
});

describe("agent reasoning stream", () => {
  const streamWithReasoning = () =>
    mock(async () =>
      sseChatResponse([
        { choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "thinking" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: "answer" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ])
    );

  const run = async (showReasoning: boolean | undefined) => {
    const previous = process.env.TEST_AGENT_KEY;
    process.env.TEST_AGENT_KEY = "test-key";
    const tokens: Array<[string, string | undefined]> = [];
    try {
      await runMastraAgent({
        prompt: "Answer.",
        model: "openrouter/test-model",
        reasoning: null,
        config: agentConfig(),
        providerConfig: { endpoint: "http://127.0.0.1:1/v1/chat/completions", api_key_env: "TEST_AGENT_KEY" },
        fetch: streamWithReasoning() as unknown as typeof fetch,
        showReasoning,
        onToken: (text, kind) => tokens.push([text, kind]),
      });
    } finally {
      if (previous === undefined) delete process.env.TEST_AGENT_KEY;
      else process.env.TEST_AGENT_KEY = previous;
    }
    return tokens;
  };

  test("reasoning deltas are dropped by default", async () => {
    const tokens = await run(undefined);
    expect(tokens.map(([text]) => text).join("")).toBe("answer");
    expect(tokens.every(([, kind]) => kind !== "reasoning")).toBe(true);
  });

  test("reasoning deltas are forwarded and tagged when showReasoning is set", async () => {
    const tokens = await run(true);
    expect(tokens.filter(([, kind]) => kind === "reasoning").map(([text]) => text).join("")).toBe("thinking");
    expect(tokens.filter(([, kind]) => kind !== "reasoning").map(([text]) => text).join("")).toBe("answer");
  });
});

describe("agent submission failures", () => {
  const configFor = (models: string[]) =>
    createMockFS({
      "/repo/config.json": JSON.stringify({
        name: "agent failures",
        main_prompt: "Inspect the supplied code.",
        sections: [{ tag: "source", type: "single", path: "main.ts" }],
        submission: { mode: "agent", provider: "openrouter", models, interactive: false },
      }),
      "/repo/main.ts": "export const value = 1;",
    });
  const failing = (model: string) => Object.assign(new Error("boom"), model === "bad/model" ? { statusCode: 502, responseBody: "upstream down" } : {});

  test("a failing model writes a debug file and the remaining models still run", async () => {
    const outputDir = createTempDir("mega-agent-failure-");
    try {
      const runner = mock(async (input: { model: string }): Promise<AgentRunResult> => {
        if (input.model.includes("bad/model")) throw failing("bad/model");
        return { status: "completed", text: "ok", toolCalls: [], toolResults: [], steps: [] };
      });
      const result = await runMegaInternal(
        { config: "/repo/config.json", mode: "agent", outputDir, noZdr: false },
        configFor(["bad/model", "good/model"]),
        undefined,
        async () => new Response("{}"),
        runner as any
      );
      expect(runner).toHaveBeenCalledTimes(2);
      expect(result.success).toBe(true);
      expect(result.error).toContain("HTTP 502");
      const debug = readdirSync(outputDir).find(name => name.endsWith("_debug.txt"));
      expect(debug).toBeDefined();
      expect(readFileSync(`${outputDir}/${debug}`, "utf-8")).toContain("upstream down");
      expect(result.responseFiles).toHaveLength(1);
    } finally {
      cleanupTempDir(outputDir);
    }
  });

  test("the submission fails when every model fails", async () => {
    const outputDir = createTempDir("mega-agent-failure-");
    try {
      const runner = mock(async (): Promise<AgentRunResult> => {
        throw new Error("boom");
      });
      const result = await runMegaInternal(
        { config: "/repo/config.json", mode: "agent", outputDir, noZdr: false },
        configFor(["a/model", "b/model"]),
        undefined,
        async () => new Response("{}"),
        runner
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain("boom");
      expect(readdirSync(outputDir).filter(name => name.endsWith("_debug.txt"))).toHaveLength(2);
    } finally {
      cleanupTempDir(outputDir);
    }
  });
});

describe("completion instructions", () => {
  test("the default completion system prompt does not mention tools", () => {
    const text = buildCompletionInstructions(undefined);
    expect(text.toLowerCase()).not.toMatch(/tool|inspect|test/);
  });

  test("completion.instructions replaces the default", () => {
    expect(buildCompletionInstructions({ instructions: "Review only." })).toBe("Review only.");
  });

  test("a completion-mode request carries the completion system prompt, not the agent one", async () => {
    const previous = process.env.TEST_AGENT_KEY;
    process.env.TEST_AGENT_KEY = "test-key";
    const bodies: any[] = [];
    const fetchFn = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return sseChatResponse([
        { choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ]);
    });
    try {
      await runMastraAgent({
        prompt: "Answer.",
        model: "test-model",
        reasoning: null,
        toolsEnabled: false,
        config: { ...agentConfig({ tools: { read: { enabled: true } } }), completion: { instructions: "Completion only." } },
        providerConfig: { endpoint: "http://127.0.0.1:1/v1/chat/completions", api_key_env: "TEST_AGENT_KEY" },
        fetch: fetchFn as unknown as typeof fetch,
      });
    } finally {
      if (previous === undefined) delete process.env.TEST_AGENT_KEY;
      else process.env.TEST_AGENT_KEY = previous;
    }
    const system = bodies[0].messages.find((message: any) => message.role === "system");
    expect(system.content).toBe("Completion only.");
    expect(bodies[0]).not.toHaveProperty("tools");
  });
});

describe("agent approval continuation and step budget", () => {
  /** A settled stream as the loop sees it: either a finished run or one that
   * suspended on a tool call awaiting approval. */
  function settled(status: "completed" | "pending_approval", id: string): AgentRunResult {
    return status === "pending_approval"
      ? { status, text: "", toolCalls: [{ id }], toolResults: [], steps: [], runId: `run-${id}`, toolCallId: `call-${id}` }
      : { status, text: "done", toolCalls: [], toolResults: [], steps: [] };
  }

  /** Wires the loop to a scripted sequence of settled results, recording how it
   * was driven, so the Mastra snapshot protocol stays out of the test. */
  function harness(script: AgentRunResult[], approve?: (info: any) => Promise<boolean>) {
    const drained: number[] = [];
    const resumed: { approved: boolean; runId?: string; toolCallId?: string; options: any }[] = [];
    let i = 0;
    const runOptions = { maxSteps: 5 };
    return {
      drained,
      resumed,
      drive: (overrides: Record<string, any> = {}) =>
        driveApprovalLoop({
          initial: 0,
          runOptions,
          approve,
          model: "test/model",
          maxContinuations: 8,
          drain: async (n) => { drained.push(n); },
          normalize: async () => script[Math.min(i++, script.length - 1)],
          resume: async (previous, approved) => {
            resumed.push({ approved, runId: previous.runId, toolCallId: previous.toolCallId, options: previous.options });
            return resumed.length;
          },
          ...overrides,
        }),
    };
  }

  test("an approval-required call in a TTY is approved and resumed", async () => {
    const h = harness([settled("pending_approval", "a"), settled("completed", "a")], async () => true);
    const result = await h.drive();
    expect(h.resumed).toEqual([
      { approved: true, runId: "run-a", toolCallId: "call-a", options: { maxSteps: 5 } },
    ]);
    expect(result.status).toBe("completed");
  });

  test("a declined approval resumes through the decline path instead", async () => {
    const h = harness([settled("pending_approval", "a"), settled("completed", "a")], async () => false);
    const result = await h.drive();
    expect(h.resumed).toHaveLength(1);
    expect(h.resumed[0].approved).toBe(false);
    expect(result.status).toBe("completed");
  });

  test("the approver is told which run and tool call it is deciding on", async () => {
    const seen: any[] = [];
    const h = harness([settled("pending_approval", "b"), settled("completed", "b")], async (info) => {
      seen.push(info);
      return true;
    });
    await h.drive();
    expect(seen).toEqual([{ model: "test/model", runId: "run-b", toolCallId: "call-b" }]);
  });

  test("non-interactive suspension without an approver returns the pending result", async () => {
    // No approve callback means nobody can decide, so the suspended run is
    // returned as-is rather than being silently approved.
    const h = harness([settled("pending_approval", "c")], undefined);
    const result = await h.drive();
    expect(result.status).toBe("pending_approval");
    expect(result.toolCallId).toBe("call-c");
    expect(h.resumed).toEqual([]);
  });

  test("every continuation carries the original run options", async () => {
    const h = harness(
      [settled("pending_approval", "d"), settled("pending_approval", "e"), settled("completed", "f")],
      async () => true
    );
    const result = await h.drive();
    expect(result.status).toBe("completed");
    expect(h.resumed.map(r => r.approved)).toEqual([true, true]);
    expect(h.resumed.every(r => r.options.maxSteps === 5)).toBe(true);
  });

  test("a run that never stops asking for approval fails loudly", async () => {
    const h = harness([settled("pending_approval", "loop")], async () => true);
    await expect(h.drive({ maxContinuations: 3 })).rejects.toThrow("Agent exceeded the approval continuation limit");
    expect(h.resumed).toHaveLength(3);
  });

  test("a completed run never consults the approver", async () => {
    let asked = 0;
    const h = harness([settled("completed", "z")], async () => { asked++; return true; });
    const result = await h.drive();
    expect(result.status).toBe("completed");
    expect(asked).toBe(0);
    expect(h.drained).toEqual([0]);
  });

  test("agent mode honours agent.max_steps, completion mode is capped at one", () => {
    expect(resolveMaxSteps(true, { max_steps: 12 })).toBe(12);
    expect(resolveMaxSteps(true, {})).toBe(100);
    expect(resolveMaxSteps(true, undefined)).toBe(100);
    // Completion mode registers no tools, so it gets one step regardless of config.
    expect(resolveMaxSteps(false, { max_steps: 12 })).toBe(1);
    expect(resolveMaxSteps(false, undefined)).toBe(1);
  });
});
