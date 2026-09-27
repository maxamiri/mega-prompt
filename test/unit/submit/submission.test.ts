import { test, expect, describe, mock, beforeEach } from "bun:test";
import {
  loadProviders,
  resolveProvider,
  resolveProviderLib,
  displayProviderModels,
  fetchPricing,
  fetchProviderModels,
  fetchZdrModelIds,
  fetchBestSubprovider,
} from "../../../src/submit.ts";
import { checkAndSubmit, checkAndSubmitLib, handleSubmission, handleSubmissionLib } from "../../../src/interactive.ts";
import type { AgentRunnerInput } from "../../../src/agent.ts";
import type { MegaPromptConfig, ProviderConfig, ProviderModel } from "../../../src/mega-prompt.ts";
import { createMockResponse, sseFromChatCompletion, withEnv, withTTY, SAMPLE_PROVIDER_CONFIG, SAMPLE_MODELS, SAMPLE_ZDR_MODELS, SAMPLE_ENDPOINTS, SAMPLE_CHAT_RESPONSE } from "../../test-utils.ts";
import { join } from "node:path";
import { writeFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";

const TEST_CFG: MegaPromptConfig = { name: "test", main_prompt: "", sections: [] };

/** An SSE-streamed Response for a chat-completion body (Mastra's Agent.stream() issues a
 * streaming request; a plain JSON body can't be parsed as one — see sseFromChatCompletion). */
function chatCompletionResponse(body: Parameters<typeof sseFromChatCompletion>[0]): Response {
  return sseFromChatCompletion(body);
}

describe("submit - Provider Loading", () => {
  test("loadProviders reads providers.json", () => {
    const providers = loadProviders(join(process.cwd(), "providers.json"));
    expect(providers).toHaveProperty("openrouter");
    expect(providers).toHaveProperty("openai");
    expect(providers).toHaveProperty("anthropic");
    expect(providers).toHaveProperty("google");
    expect(providers).toHaveProperty("ollama");
  });

  test("loadProviders returns empty object for missing file", () => {
    const providers = loadProviders("/nonexistent/providers.json");
    expect(providers).toEqual({});
  });

  test("resolveProvider returns provider by exact name", () => {
    const providers = {
      openrouter: { adapter: "openrouter", endpoint: "https://openrouter.ai", api_key_env: "KEY" },
      openai: { adapter: "openai", endpoint: "https://api.openai.com", api_key_env: "KEY" },
    };
    const result = resolveProvider("openrouter", providers);
    expect(result._name).toBe("openrouter");
    expect(result.adapter).toBe("openrouter");
  });

  test("resolveProvider matches case-insensitively", () => {
    const providers = { OpenRouter: { adapter: "openrouter", endpoint: "https://openrouter.ai", api_key_env: "KEY" } };
    const result = resolveProvider("openrouter", providers);
    expect(result._name).toBe("openrouter");
  });

  test("resolveProvider exits on unknown provider", () => {
    const providers = { openrouter: { adapter: "openrouter", endpoint: "https://openrouter.ai", api_key_env: "KEY" } };
    const originalExit = process.exit;
    let exitCode: number | null = null;
    process.exit = ((code?: number) => { exitCode = code ?? 1; throw new Error("process.exit"); }) as any;
    try {
      resolveProvider("unknown", providers);
    } catch (e) {
      expect(exitCode).toBe(1);
    } finally {
      process.exit = originalExit;
    }
  });

  test("resolveProviderLib throws a sorted, actionable error instead of exiting", () => {
    // The library variant must not kill the host process, and its message has to name the
    // providers that do exist, sorted, or an embedder cannot tell a typo from a missing file.
    const providers = {
      openrouter: { adapter: "openrouter", endpoint: "https://openrouter.ai", api_key_env: "KEY" },
      anthropic: { adapter: "anthropic", endpoint: "https://api.anthropic.com", api_key_env: "KEY" },
    };
    let message = "";
    try {
      resolveProviderLib("openai", providers);
    } catch (e: any) {
      message = e.message;
    }
    expect(message).toBe("Provider 'openai' not found. Available: anthropic, openrouter");
  });
});

describe("submit - Model Display", () => {
  test("displayProviderModels sorts alphabetically by default", () => {
    const models = [
      { id: "z-model", name: "Z Model" },
      { id: "a-model", name: "A Model" },
      { id: "m-model", name: "M Model" },
    ] as ProviderModel[];
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "",
      api_key_env: null,
      supports: { model_sorting: [] },
    };
    const result = displayProviderModels(models, config);
    expect(result[0].id).toBe("a-model");
    expect(result[1].id).toBe("m-model");
    expect(result[2].id).toBe("z-model");
  });

  test("displayProviderModels sorts by intelligence", () => {
    const models = [
      { id: "low", name: "Low", benchmarks: { artificial_analysis: { intelligence_index: 50 } } },
      { id: "high", name: "High", benchmarks: { artificial_analysis: { intelligence_index: 90 } } },
      { id: "medium", name: "Medium", benchmarks: { artificial_analysis: { intelligence_index: 70 } } },
    ] as ProviderModel[];
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "",
      api_key_env: null,
      supports: { model_sorting: ["intelligence"] },
    };
    const result = displayProviderModels(models, config, "intelligence");
    expect(result[0].id).toBe("high");
    expect(result[1].id).toBe("medium");
    expect(result[2].id).toBe("low");
  });

  test("displayProviderModels sorts by price", () => {
    const models = [
      { id: "expensive", name: "Expensive", pricing: { prompt: 0.001, completion: 0.002 } },
      { id: "cheap", name: "Cheap", pricing: { prompt: 0.0001, completion: 0.0002 } },
      { id: "medium", name: "Medium", pricing: { prompt: 0.0005, completion: 0.001 } },
    ] as ProviderModel[];
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "",
      api_key_env: null,
      supports: { model_sorting: ["price"], price: true },
    };
    const result = displayProviderModels(models, config, "price");
    expect(result[0].id).toBe("cheap");
    expect(result[1].id).toBe("medium");
    expect(result[2].id).toBe("expensive");
  });

  test("displayProviderModels handles missing pricing", () => {
    const models = [
      { id: "no-price", name: "No Price" },
      { id: "with-price", name: "With Price", pricing: { prompt: 0.001, completion: 0.002 } },
    ] as ProviderModel[];
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "",
      api_key_env: null,
      supports: { model_sorting: ["price"] },
    };
    const result = displayProviderModels(models, config, "price");
    // Models without pricing should sort to end (treated as 0)
    expect(result[0].id).toBe("no-price");
  });

  test("displayProviderModels formats context length", () => {
    const models = [
      { id: "small", name: "Small", context_length: 4096 },
      { id: "medium", name: "Medium", context_length: 32768 },
      { id: "large", name: "Large", context_length: 1000000 },
      { id: "none", name: "None", context_length: undefined },
    ] as ProviderModel[];
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "",
      api_key_env: null,
      supports: { context_length: true },
    };
    // Just verify it doesn't crash
    displayProviderModels(models, config);
  });
});

describe("submit - Pricing", () => {
  test("fetchPricing creates map with prompt and completion prices", () => {
    const models: ProviderModel[] = [
      { id: "model-a", pricing: { prompt: 0.000001, completion: 0.000002 } },
      { id: "model-b", pricing: { prompt: 0.000005, completion: 0.00001 } },
    ];
    const pricing = fetchPricing(models);
    expect(pricing.get("model-a")).toEqual([0.000001, 0.000002]);
    expect(pricing.get("model-b")).toEqual([0.000005, 0.00001]);
  });

  test("fetchPricing handles missing pricing", () => {
    const models: ProviderModel[] = [
      { id: "model-a", pricing: undefined },
      { id: "model-b", pricing: { prompt: 0.001 } },
    ];
    const pricing = fetchPricing(models);
    expect(pricing.get("model-a")).toEqual([0, 0]);
    expect(pricing.get("model-b")).toEqual([0.001, 0]);
  });

  test("fetchPricing skips models without id", () => {
    const models: ProviderModel[] = [
      { id: "", pricing: { prompt: 0.001 } },
      { id: "valid", pricing: { prompt: 0.002 } },
    ];
    const pricing = fetchPricing(models);
    expect(pricing.has("")).toBe(false);
    expect(pricing.get("valid")).toEqual([0.002, 0]);
  });
});

describe("submit - Provider Model Fetching (mocked)", () => {
  const mockFetch = mock(async (url: string) => {
    console.log("FETCH URL:", url);
    if (url.includes("/endpoints/zdr")) return createMockResponse({ data: Array.from(SAMPLE_ZDR_MODELS).map(id => ({ model_id: id })) });
    if (url.includes("/models/") && url.includes("/endpoints")) return createMockResponse({ data: { endpoints: SAMPLE_ENDPOINTS } });
    if (url.includes("/models")) return createMockResponse({ data: SAMPLE_MODELS });
    return createMockResponse({ error: "not found" }, 404, false);
  });

  test("fetchProviderModels delegates to adapter", async () => {
    const models = await fetchProviderModels(SAMPLE_PROVIDER_CONFIG, mockFetch);
    expect(models).toHaveLength(3);
  });

  test("fetchZdrModelIds delegates to adapter", async () => {
    const result = await fetchZdrModelIds(SAMPLE_PROVIDER_CONFIG, mockFetch);
    expect(result).toEqual(SAMPLE_ZDR_MODELS);
  });

  test("fetchBestSubprovider delegates to adapter", async () => {
    const result = await fetchBestSubprovider("model-a", SAMPLE_PROVIDER_CONFIG, 90, mockFetch);
    expect(result).toBe("provider2");
  });
});

describe("submit - API Submission", () => {
  const testOutputDir = "/tmp/mega-prompt-test-output";

  beforeEach(() => {
    try { rmSync(testOutputDir, { recursive: true, force: true }); } catch {}
    mkdirSync(testOutputDir, { recursive: true });
  });

  test("checkAndSubmit performs provider checks and submits the approved job", async () => {
    const calls: string[] = [];
    const mockFetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = url instanceof URL ? url.toString() : url instanceof Request ? url.url : url;
      calls.push(urlStr);
      if (urlStr.includes("/endpoints/zdr")) {
        return createMockResponse({ data: [{ model_id: "model-a" }] }) as unknown as Response;
      }
      if (urlStr.includes("/models/model-a/endpoints")) {
        return createMockResponse({ data: { endpoints: SAMPLE_ENDPOINTS } }) as unknown as Response;
      }
      if (urlStr.endsWith("/models")) {
        return createMockResponse({ data: SAMPLE_MODELS }) as unknown as Response;
      }
      return chatCompletionResponse(SAMPLE_CHAT_RESPONSE);
    });

    await checkAndSubmit(
      "Test prompt",
      [["model-a", "high"]],
      TEST_CFG,
      SAMPLE_PROVIDER_CONFIG,
      { interactive: false, enforce_zdr: true },
      "2024-01-01T00-00-00",
      testOutputDir,
      false,
      mockFetch
    );

    expect(calls).toContain("https://openrouter.ai/api/v1/endpoints/zdr");
    expect(calls).toContain("https://openrouter.ai/api/v1/models");
    expect(calls).toContain("https://openrouter.ai/api/v1/models/model-a/endpoints");
    expect(calls).toContain("https://openrouter.ai/api/v1/chat/completions");
    expect(readdirSync(testOutputDir).some(name => name.startsWith("mega-reply-model-a-") && name.endsWith(".txt"))).toBe(true);
  });

  test("handleSubmission resolves configuration and submits configured models", async () => {
    const outputDir = join(testOutputDir, "handle");
    mkdirSync(outputDir, { recursive: true });
    const provider: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: null,
      supports: { reasoning: false, zdr: false, provider_routing: false, context_length: false },
      _name: "openrouter",
    };
    const mockFetch = mock(async () => chatCompletionResponse(SAMPLE_CHAT_RESPONSE));

    await handleSubmission(
      "Test prompt",
      { models: "model-a", noZdr: false },
      { name: "Test", main_prompt: "", sections: [], submission: { provider: "openrouter", interactive: false } },
      "2024-01-01T00-00-00",
      outputDir,
      { openrouter: provider },
      mockFetch
    );

    expect(readdirSync(outputDir).some(name => name.startsWith("mega-reply-model-a-"))).toBe(true);
  });

  // Model generation now runs through the shared Mastra runner (src/agent.ts,
  // toolsEnabled: false) instead of the retired submitToApi/provider adapters, exercised
  // here via checkAndSubmitLib with ZDR/context-length/routing disabled to isolate the
  // generation + file-saving behavior these tests care about.
  const NO_LOOKUPS_PROVIDER: ProviderConfig = {
    adapter: "openai-compatible",
    endpoint: "https://api.example.com/v1/chat/completions",
    api_key_env: "OPENROUTER_KEY",
    supports: { reasoning: false, zdr: false, provider_routing: false, context_length: false },
    _name: "example",
  };

  test("saves response to file", async () => {
    const mockFetch = mock(async () => chatCompletionResponse(SAMPLE_CHAT_RESPONSE));
    await checkAndSubmitLib(
      "Test prompt",
      [["test-model", "high"]],
      TEST_CFG,
      NO_LOOKUPS_PROVIDER,
      { interactive: false },
      "2024-01-01T00-00-00",
      testOutputDir,
      false,
      mockFetch
    );

    const files = readdirSync(testOutputDir);
    expect(files.some((f: string) => f.startsWith("mega-reply-test-model-high-") && f.endsWith(".txt"))).toBe(true);
  });

  test("saves reasoning trace when the model returns one", async () => {
    const responseWithReasoning = {
      choices: [{ message: { role: "assistant", content: "Answer", reasoning_content: "Detailed reasoning" }, finish_reason: "stop" }],
    };
    const mockFetch = mock(async () => chatCompletionResponse(responseWithReasoning));
    await checkAndSubmitLib(
      "Test prompt",
      [["test-model", "high"]],
      TEST_CFG,
      NO_LOOKUPS_PROVIDER,
      { interactive: false },
      "2024-01-01T00-00-00",
      testOutputDir,
      false,
      mockFetch
    );

    const files = readdirSync(testOutputDir);
    expect(files.some((f: string) => f.includes("_think.txt"))).toBe(true);
  });

  test("logs cost when usage and pricing are available", async () => {
    const mockFetch = mock(async () => chatCompletionResponse({
      ...SAMPLE_CHAT_RESPONSE,
      usage: { prompt_tokens: 1000, completion_tokens: 500 },
    }));

    const { output } = await new Promise<{ output: string }>((resolveLog) => {
      const originalLog = console.log;
      const logs: string[] = [];
      console.log = (...args) => logs.push(args.join(" "));

      checkAndSubmitLib(
        "Test prompt",
        [["test-model", "high"]],
        TEST_CFG,
        NO_LOOKUPS_PROVIDER,
        { interactive: false },
        "2024-01-01T00-00-00",
        testOutputDir,
        false,
        mockFetch
      ).finally(() => {
        console.log = originalLog;
        resolveLog({ output: logs.join("\n") });
      });
    });

    expect(output).toContain("Token usage & cost");
    expect(output).toContain("$");
  });

  test("saves debug file when the model run fails", async () => {
    const mockFetch = mock(async () => new Response(JSON.stringify({ error: { message: "persistent error" } }), { status: 500 }));

    const result = await checkAndSubmitLib(
      "Test prompt",
      [["test-model", "high"]],
      TEST_CFG,
      NO_LOOKUPS_PROVIDER,
      { interactive: false },
      "2024-01-01T00-00-00",
      testOutputDir,
      false,
      mockFetch
    );

    expect(result.errors.length).toBeGreaterThan(0);
    const files = readdirSync(testOutputDir);
    expect(files.some((f: string) => f.endsWith("_debug.txt"))).toBe(true);
  });
});

describe("submit - ZDR and context-limit gating", () => {
  const gateDir = "/tmp/mega-prompt-gate-output";

  beforeEach(() => {
    try { rmSync(gateDir, { recursive: true, force: true }); } catch {}
    mkdirSync(gateDir, { recursive: true });
  });

  /** /models answers with a single model carrying the given context length; /endpoints/zdr
   * answers with the given ZDR-eligible id set. Anything else 404s. */
  function gateFetch(zdrIds: string[], contextLength: number) {
    return mock(async (url: string | URL | Request) => {
      const urlStr = url instanceof URL ? url.toString() : url instanceof Request ? url.url : url;
      if (urlStr.includes("/endpoints/zdr")) {
        return createMockResponse({ data: zdrIds.map(model_id => ({ model_id })) }) as unknown as Response;
      }
      if (urlStr.endsWith("/models")) {
        return createMockResponse({ data: [{ id: "model-a", name: "Model A", context_length: contextLength }] }) as unknown as Response;
      }
      if (urlStr.includes("/endpoints")) {
        return createMockResponse({ data: { endpoints: [] } }) as unknown as Response;
      }
      return chatCompletionResponse(SAMPLE_CHAT_RESPONSE);
    });
  }

  test("a model without ZDR support is skipped in a non-interactive run", async () => {
    // ZDR enforcement is a hard privacy gate: without an interactive terminal to
    // confirm a relaxation, the model is dropped rather than submitted unencrypted.
    const result = await checkAndSubmitLib(
      "Test prompt",
      [["model-a", null]],
      TEST_CFG,
      SAMPLE_PROVIDER_CONFIG,
      { interactive: false, enforce_zdr: true },
      "2024-01-01T00-00-00",
      gateDir,
      false,
      gateFetch(["other-model"], 1_000_000)
    );

    expect(result.submitted).toBe(0);
    expect(result.skipped).toEqual(["model-a"]);
    expect(result.errors).toEqual([]);
    expect(readdirSync(gateDir).filter(f => f.startsWith("mega-reply-"))).toEqual([]);
  });

  test("--no-zdr submits the same model instead of skipping it", async () => {
    const result = await checkAndSubmitLib(
      "Test prompt",
      [["model-a", null]],
      TEST_CFG,
      SAMPLE_PROVIDER_CONFIG,
      { interactive: false, enforce_zdr: true },
      "2024-01-01T00-00-00",
      gateDir,
      true,
      gateFetch(["other-model"], 1_000_000)
    );

    expect(result.submitted).toBe(1);
    expect(result.skipped).toEqual([]);
  });

  test("an interactive ZDR prompt that is declined skips the model", async () => {
    const prompt = mock(async () => "n");
    const result = await withTTY(true, () =>
      checkAndSubmitLib(
        "Test prompt",
        [["model-a", null]],
        TEST_CFG,
        SAMPLE_PROVIDER_CONFIG,
        { interactive: true, enforce_zdr: true },
        "2024-01-01T00-00-00",
        gateDir,
        false,
        gateFetch(["other-model"], 1_000_000),
        undefined,
        prompt as any
      )
    );

    expect(result.skipped).toEqual(["model-a"]);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  test("an interactive ZDR prompt that is accepted submits without ZDR", async () => {
    const prompt = mock(async () => "y");
    const result = await withTTY(true, () =>
      checkAndSubmitLib(
        "Test prompt",
        [["model-a", null]],
        TEST_CFG,
        SAMPLE_PROVIDER_CONFIG,
        { interactive: true, enforce_zdr: true },
        "2024-01-01T00-00-00",
        gateDir,
        false,
        gateFetch(["other-model"], 1_000_000),
        undefined,
        prompt as any
      )
    );

    expect(result.submitted).toBe(1);
    expect(result.skipped).toEqual([]);
  });

  test("a prompt larger than the model's context is skipped in a non-interactive run", async () => {
    // 40k characters is ~12k tokens, comfortably over the 1k-token limit below.
    const result = await checkAndSubmitLib(
      "x".repeat(40_000),
      [["model-a", null]],
      TEST_CFG,
      SAMPLE_PROVIDER_CONFIG,
      { interactive: false, enforce_zdr: false },
      "2024-01-01T00-00-00",
      gateDir,
      false,
      gateFetch(["model-a"], 1000)
    );

    expect(result.submitted).toBe(0);
    expect(result.skipped).toEqual(["model-a"]);
    expect(readdirSync(gateDir).filter(f => f.startsWith("mega-reply-"))).toEqual([]);
  });

  test("declining the context-limit override skips the model", async () => {
    const prompt = mock(async () => "n");
    const result = await withTTY(true, () =>
      checkAndSubmitLib(
        "x".repeat(40_000),
        [["model-a", null]],
        TEST_CFG,
        SAMPLE_PROVIDER_CONFIG,
        { interactive: true, enforce_zdr: false },
        "2024-01-01T00-00-00",
        gateDir,
        false,
        gateFetch(["model-a"], 1000),
        undefined,
        prompt as any
      )
    );

    expect(result.skipped).toEqual(["model-a"]);
  });
});

describe("submit - checkAndSubmit exit codes", () => {
  const exitDir = "/tmp/mega-prompt-exit-output";

  beforeEach(() => {
    try { rmSync(exitDir, { recursive: true, force: true }); } catch {}
    mkdirSync(exitDir, { recursive: true });
  });

  /** /endpoints/zdr answers with zdrIds, /models with a single large-context model,
   * and the generation request always fails with `generationStatus`. */
  function exitFetch(zdrIds: string[], generationStatus: number) {
    return mock(async (url: string | URL | Request) => {
      const urlStr = url instanceof URL ? url.toString() : url instanceof Request ? url.url : url;
      if (urlStr.includes("/endpoints/zdr")) {
        return createMockResponse({ data: zdrIds.map(model_id => ({ model_id })) }) as unknown as Response;
      }
      if (urlStr.endsWith("/models")) {
        return createMockResponse({ data: [{ id: "model-a", name: "Model A", context_length: 1_000_000 }] }) as unknown as Response;
      }
      if (urlStr.includes("/endpoints")) {
        return createMockResponse({ data: { endpoints: [] } }) as unknown as Response;
      }
      return new Response("upstream failure", { status: generationStatus });
    });
  }

  /** Runs checkAndSubmit with process.exit stubbed, returning the exit code and logs. */
  async function run(...args: Parameters<typeof checkAndSubmit>): Promise<{ exitCode: number | null; output: string }> {
    const originalExit = process.exit;
    const originalLog = console.log;
    let exitCode: number | null = null;
    const logs: string[] = [];
    process.exit = ((code?: number) => { exitCode = code ?? 0; throw new Error("process.exit"); }) as any;
    console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
    try {
      await checkAndSubmit(...args);
    } catch {
      // process.exit was stubbed to throw; the recorded code is the observable result.
    } finally {
      process.exit = originalExit;
      console.log = originalLog;
    }
    return { exitCode, output: logs.join("\n") };
  }

  test("exits 0 when every model was skipped rather than failing", async () => {
    // A ZDR-gated run that submits nothing is a clean outcome: the user asked for a
    // privacy guarantee and got it. Exiting non-zero here would make a passing run look
    // broken in CI.
    const { exitCode, output } = await run(
      "Test prompt",
      [["model-a", null]],
      TEST_CFG,
      SAMPLE_PROVIDER_CONFIG,
      { interactive: false, enforce_zdr: true },
      "2024-01-01T00-00-00",
      exitDir,
      false,
      exitFetch(["other-model"], 200)
    );

    expect(exitCode).toBe(0);
    expect(output).not.toContain("Some submissions failed");
    expect(readdirSync(exitDir)).toEqual([]);
  });

  test("exits 1 and names the failures when a submission errors", async () => {
    const { exitCode, output } = await run(
      "Test prompt",
      [["model-a", null]],
      TEST_CFG,
      SAMPLE_PROVIDER_CONFIG,
      { interactive: false, enforce_zdr: false },
      "2024-01-01T00-00-00",
      exitDir,
      false,
      exitFetch(["model-a"], 500)
    );

    expect(exitCode).toBe(1);
    expect(output).toContain("Some submissions failed:");
    expect(output).toContain("[model-a]");
  });
});

describe("submit - per-model crash isolation", () => {
  test("a model that throws while saving is reported against that model, not propagated", async () => {
    // checkAndSubmitLib fans out with Promise.allSettled, so an unexpected throw from one
    // model's save must not lose the other model's result or reject the whole run.
    const missingDir = "/tmp/mega-prompt-missing-output-dir/nested";
    const fetch = mock(async (url: string | URL | Request) => {
      const urlStr = url instanceof URL ? url.toString() : url instanceof Request ? url.url : url;
      if (urlStr.includes("/endpoints/zdr")) return createMockResponse({ data: [] }) as unknown as Response;
      if (urlStr.endsWith("/models")) {
        return createMockResponse({ data: [{ id: "model-a", name: "Model A", context_length: 1_000_000 }] }) as unknown as Response;
      }
      if (urlStr.includes("/endpoints")) return createMockResponse({ data: { endpoints: [] } }) as unknown as Response;
      return chatCompletionResponse(SAMPLE_CHAT_RESPONSE);
    });

    const result = await checkAndSubmitLib(
      "Test prompt",
      [["model-a", null]],
      TEST_CFG,
      { ...SAMPLE_PROVIDER_CONFIG, supports: { ...SAMPLE_PROVIDER_CONFIG.supports, zdr: false } },
      { interactive: false, enforce_zdr: false },
      "2024-01-01T00-00-00",
      missingDir,
      false,
      fetch
    );

    expect(result.submitted).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toStartWith("[model-a]");
    expect(result.errors[0]).toContain("ENOENT");
  });
});

describe("submit - agent mode guards", () => {
  const agentDir = "/tmp/mega-prompt-agent-guards-output";

  beforeEach(() => {
    try { rmSync(agentDir, { recursive: true, force: true }); } catch {}
    mkdirSync(agentDir, { recursive: true });
  });

  const AGENT_TS = "2024-01-01T00-00-00";

  /** A runner that records its input and reports a completed, empty run. */
  function recordingRunner() {
    const seen: AgentRunnerInput[] = [];
    const runner = mock(async (input: AgentRunnerInput) => {
      seen.push(input);
      return { status: "completed", text: "done", toolCalls: [], toolResults: [], steps: [] };
    });
    return { seen, runner };
  }

  /** /endpoints/zdr answers with zdrIds; nothing else is expected to be requested. */
  function zdrFetch(zdrIds: string[]) {
    return mock(async (url: string) => {
      if (url.includes("/endpoints/zdr")) {
        return createMockResponse({ data: zdrIds.map(model_id => ({ model_id })) }) as unknown as Response;
      }
      return createMockResponse({ data: [] }) as unknown as Response;
    });
  }

  function agentConfig(submission: Record<string, unknown>, agent?: MegaPromptConfig["agent"]): MegaPromptConfig {
    return {
      name: "Agent test",
      main_prompt: "Do the thing",
      sections: [],
      output_dir: agentDir,
      agent,
      submission: { mode: "agent", provider: "openrouter", interactive: false, ...submission } as MegaPromptConfig["submission"],
    };
  }

  test("refuses to run with no model at all", async () => {
    const { runner, seen } = recordingRunner();
    const result = await handleSubmissionLib(
      "prompt",
      { noZdr: false },
      agentConfig({ models: [] }),
      AGENT_TS,
      agentDir,
      { openrouter: SAMPLE_PROVIDER_CONFIG },
      zdrFetch(["model-a"]) as any,
      undefined,
      runner
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain("requires at least one model");
    expect(seen).toHaveLength(0);
  });

  test("refuses more than one model when a tool can modify the repository", async () => {
    // Two agents with write/edit/bash enabled could edit the same file concurrently, so
    // the run is rejected before any request is made.
    const { runner, seen } = recordingRunner();
    const result = await handleSubmissionLib(
      "prompt",
      { noZdr: false, models: "model-a,model-b" },
      agentConfig({}, { tools: { write: { enabled: true } } }),
      AGENT_TS,
      agentDir,
      { openrouter: SAMPLE_PROVIDER_CONFIG },
      zdrFetch(["model-a", "model-b"]) as any,
      undefined,
      runner
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain("only one model when edit, write, or bash is enabled");
    expect(seen).toHaveLength(0);
  });

  test("allows several models when every tool is read-only", async () => {
    const { runner, seen } = recordingRunner();
    const result = await handleSubmissionLib(
      "prompt",
      { noZdr: false, models: "model-a,model-b" },
      agentConfig({}, { tools: { write: { enabled: false }, bash: { enabled: false } } }),
      AGENT_TS,
      agentDir,
      { openrouter: SAMPLE_PROVIDER_CONFIG },
      zdrFetch(["model-a", "model-b"]) as any,
      undefined,
      runner
    );

    expect(result.success).toBe(true);
    expect(seen.map(i => i.model)).toEqual(["model-a", "model-b"]);
  });

  test("names the missing API key rather than failing inside the provider SDK", async () => {
    const { runner, seen } = recordingRunner();
    const result = await withEnv({ MISSING_AGENT_KEY: undefined }, () =>
      handleSubmissionLib(
        "prompt",
        { noZdr: false, models: "model-a" },
        agentConfig({ provider: "keyed" }),
        AGENT_TS,
        agentDir,
        { keyed: { ...SAMPLE_PROVIDER_CONFIG, api_key_env: "MISSING_AGENT_KEY" } },
        undefined,
        undefined,
        runner
      )
    );

    expect(result.success).toBe(false);
    expect(result.error).toBe("MISSING_AGENT_KEY is not set.");
    expect(seen).toHaveLength(0);
  });

  test("without a resolved provider a bare model ID is rejected up front", async () => {
    // With no provider config the model is addressed through Mastra's model-string
    // gateway, which only understands provider/model syntax — a bare ID must fail with
    // that explanation instead of a provider-side "not a valid model" error.
    const { runner, seen } = recordingRunner();
    const result = await handleSubmissionLib(
      "prompt",
      { noZdr: false, models: "model-a" },
      agentConfig({ provider: undefined, api_key_env: undefined, endpoint: undefined }),
      AGENT_TS,
      agentDir,
      {},
      undefined,
      undefined,
      runner
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain("must use provider/model syntax or specify submission.provider");
    expect(seen).toHaveLength(0);
  });

  test("skips a ZDR-ineligible model instead of submitting it, and runs no tools", async () => {
    // Agent mode applies the same hard ZDR gate as completion mode: with no terminal to
    // confirm a relaxation, the model is dropped rather than sent.
    const { runner, seen } = recordingRunner();
    const result = await handleSubmissionLib(
      "prompt",
      { noZdr: false, models: "model-a" },
      agentConfig({ enforce_zdr: true, interactive: false }),
      AGENT_TS,
      agentDir,
      { openrouter: SAMPLE_PROVIDER_CONFIG },
      zdrFetch(["other-model"]) as any,
      undefined,
      runner
    );

    expect(result.success).toBe(false);
    expect(result.models).toEqual([]);
    expect(result.error).toContain("All models skipped (ZDR): model-a");
    expect(seen).toHaveLength(0);
    expect(readdirSync(agentDir)).toEqual([]);
  });

  test("prompts for tool approval with the run and tool-call ids in an interactive terminal", async () => {
    const { runner, seen } = recordingRunner();
    const prompt = mock(async (p: string) => (/Approve agent tool call/.test(p) ? "y" : ""));
    await withTTY(true, () =>
      handleSubmissionLib(
        "prompt",
        { noZdr: false, models: "model-a" },
        agentConfig({ interactive: true, enforce_zdr: false }),
        AGENT_TS,
        agentDir,
        { openrouter: SAMPLE_PROVIDER_CONFIG },
        zdrFetch(["model-a"]) as any,
        prompt as any,
        runner
      )
    );

    // The approver is only wired up in an interactive TTY, and the question must identify
    // the exact pending call.
    expect(seen).toHaveLength(1);
    const approved = await seen[0].approve!({ model: "model-a", toolCallId: "call-7", runId: "run-9" });
    expect(approved).toBe(true);
    expect(prompt.mock.calls[0][0]).toBe("Approve agent tool call call-7 for model-a (run run-9)? (y/N): ");
  });

  test("a declined approval prompt is recorded as a refusal", async () => {
    const { runner, seen } = recordingRunner();
    const prompt = mock(async (p: string) => (/Approve agent tool call/.test(p) ? "n" : ""));
    await withTTY(true, () =>
      handleSubmissionLib(
        "prompt",
        { noZdr: false, models: "model-a" },
        agentConfig({ interactive: true, enforce_zdr: false }),
        AGENT_TS,
        agentDir,
        { openrouter: SAMPLE_PROVIDER_CONFIG },
        zdrFetch(["model-a"]) as any,
        prompt as any,
        runner
      )
    );

    expect(await seen[0].approve!({ model: "model-a", toolCallId: "call-7" })).toBe(false);
  });

  test("no approver is wired up when there is no TTY, so nothing can hang on a prompt", async () => {
    const { runner, seen } = recordingRunner();
    await withTTY(false, () =>
      handleSubmissionLib(
        "prompt",
        { noZdr: false, models: "model-a" },
        agentConfig({ interactive: true, enforce_zdr: false }),
        AGENT_TS,
        agentDir,
        { openrouter: SAMPLE_PROVIDER_CONFIG },
        zdrFetch(["model-a"]) as any,
        undefined,
        runner
      )
    );

    expect(seen).toHaveLength(1);
    expect(seen[0].approve).toBeUndefined();
  });
});

describe("submit - unresolvable submission configs", () => {
  test("an unknown provider name is returned as an error, not an exception", async () => {
    // resolveProviderLib throws; handleSubmissionLib is a library entry point and must
    // convert that into a result object so MCP and embedders can report it.
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "",
      sections: [],
      submission: { provider: "ghost", models: ["model-a"] },
    };
    const result = await handleSubmissionLib("prompt", { noZdr: false }, cfg, "2024-01-01T00-00-00", "/tmp", {
      openrouter: SAMPLE_PROVIDER_CONFIG,
      openai: SAMPLE_PROVIDER_CONFIG,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Provider 'ghost' not found");
    expect(result.error).toContain("openai, openrouter");
  });

  test("a submission block naming no provider at all is rejected with the reason", async () => {
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "",
      sections: [],
      submission: { models: ["model-a"] },
    };
    const result = await handleSubmissionLib("prompt", { noZdr: false }, cfg, "2024-01-01T00-00-00", "/tmp", {});
    expect(result.success).toBe(false);
    expect(result.error).toContain("must specify 'provider' name or inline 'api_key_env'/'endpoint'");
  });

  test("handleSubmission logs the error and exits 1, but not for an assembly-only config", async () => {
    const failing: MegaPromptConfig = {
      name: "Test",
      main_prompt: "",
      sections: [],
      submission: { models: ["model-a"] },
    };
    const assemblyOnly: MegaPromptConfig = { name: "Test", main_prompt: "", sections: [] };

    const originalExit = process.exit;
    const originalLog = console.log;
    const exitCodes: (number | null)[] = [];
    const logs: string[] = [];
    process.exit = ((code?: number) => { exitCodes.push(code ?? 0); throw new Error("process.exit"); }) as any;
    console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
    try {
      await handleSubmission("prompt", { noZdr: false }, failing, "2024-01-01T00-00-00", "/tmp", {}).catch(() => {});
      // A config with no [submission] block is an assembly-only run: it "fails" with an
      // assembly-complete note and must not be reported as an error.
      await handleSubmission("prompt", { noZdr: false }, assemblyOnly, "2024-01-01T00-00-00", "/tmp", {}).catch(() => {});
    } finally {
      process.exit = originalExit;
      console.log = originalLog;
    }

    expect(exitCodes).toEqual([1]);
    expect(logs.join("\n")).toContain("must specify 'provider' name");
    expect(logs.join("\n")).not.toContain("assembly complete");
  });
});
