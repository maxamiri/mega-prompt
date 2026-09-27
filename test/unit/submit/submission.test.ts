import { test, expect, describe, mock, beforeEach } from "bun:test";
import {
  loadProviders,
  resolveProvider,
  displayProviderModels,
  fetchPricing,
  fetchProviderModels,
  fetchZdrModelIds,
  fetchBestSubprovider,
} from "../../../src/submit.ts";
import { checkAndSubmit, checkAndSubmitLib, handleSubmission } from "../../../src/interactive.ts";
import type { MegaPromptConfig, ProviderConfig, ProviderModel } from "../../../src/mega-prompt.ts";
import { createMockResponse, sseFromChatCompletion, withTTY, SAMPLE_PROVIDER_CONFIG, SAMPLE_MODELS, SAMPLE_ZDR_MODELS, SAMPLE_ENDPOINTS, SAMPLE_CHAT_RESPONSE } from "../../test-utils.ts";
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
