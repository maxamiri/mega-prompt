import { test, expect, describe, mock, beforeEach } from "bun:test";
import { 
  fuzzyMatchModel, 
  interactiveModelPicker, 
  promptModelSelection, 
  selectModels,
  selectModelsLib,
  handleSubmissionLib,
  normalizeReasoningList,
  resolveSubmissionConfig,
  resolveSubmissionConfigLib,
} from "../../../src/interactive.ts";
import type { ProviderConfig, ProviderModel, SubmissionConfig } from "../../../src/mega-prompt.ts";
import { SAMPLE_PROVIDER_CONFIG, SAMPLE_MODELS, withTTY } from "../../test-utils.ts";

describe("interactive - fuzzyMatchModel", () => {
  test("returns exact match for full model ID", () => {
    const result = fuzzyMatchModel("model-a", SAMPLE_MODELS);
    expect(result).toBe("model-a");
  });

  test("returns exact match for model ID with slash", () => {
    const result = fuzzyMatchModel("org/model-a", SAMPLE_MODELS);
    expect(result).toBe("org/model-a");
  });

  test("returns first model matching ID substring", () => {
    const result = fuzzyMatchModel("model", SAMPLE_MODELS);
    expect(result).toBe("model-a");
  });

  test("returns first model matching name substring", () => {
    const models: ProviderModel[] = [
      { id: "id1", name: "Model Alpha" },
      { id: "id2", name: "Model Beta" },
    ];
    const result = fuzzyMatchModel("Alpha", models);
    expect(result).toBe("id1");
  });

  test("returns original query if no match", () => {
    const result = fuzzyMatchModel("nonexistent", SAMPLE_MODELS);
    expect(result).toBe("nonexistent");
  });

  test("is case insensitive", () => {
    const result = fuzzyMatchModel("MODEL-A", SAMPLE_MODELS);
    expect(result).toBe("model-a");
  });
});

describe("interactive - normalizeReasoningList", () => {
  test("converts string array to ModelSelection with reasoning", () => {
    const input = ["model-a", "model-b"];
    const result = normalizeReasoningList(input, "high");
    expect(result).toEqual([
      ["model-a", "high"],
      ["model-b", "high"],
    ]);
  });

  test("converts string array with none reasoning", () => {
    const input = ["model-a"];
    const result = normalizeReasoningList(input, "none");
    expect(result).toEqual([["model-a", null]]);
  });

  test("preserves existing ModelSelection tuples", () => {
    const input: (string | [string, string | null])[] = [
      "model-a",
      ["model-b", "low"],
    ];
    const result = normalizeReasoningList(input, "high");
    expect(result).toEqual([
      ["model-a", "high"],
      ["model-b", "low"],
    ]);
  });

  test("converts none reasoning to null in tuples", () => {
    const input: (string | [string, string | null])[] = [["model-a", "none"]];
    const result = normalizeReasoningList(input, "high");
    expect(result).toEqual([["model-a", null]]);
  });
});

describe("interactive - Model Selection", () => {
  const promptResponses: string[] = [];
  const mockPrompt = mock(async (p: string) => {
    const response = promptResponses.shift() ?? "";
    return response;
  });

  beforeEach(() => {
    promptResponses.length = 0;
    mockPrompt.mockClear();
  });

  test("interactiveModelPicker returns default (first) model on empty input", async () => {
    promptResponses.push(""); // Enter for default
    const result = await interactiveModelPicker(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "", mockPrompt);
    expect(result).toBe("model-a");
  });

  test("interactiveModelPicker selects model by number", async () => {
    promptResponses.push("2"); // Select second model
    const result = await interactiveModelPicker(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "", mockPrompt);
    expect(result).toBe("model-b");
  });

  test("interactiveModelPicker accepts direct model ID", async () => {
    promptResponses.push("custom/model");
    const result = await interactiveModelPicker(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "", mockPrompt);
    expect(result).toBe("custom/model");
  });

  test("interactiveModelPicker filters and selects from matches", async () => {
    promptResponses.push("model-b"); // Search
    promptResponses.push("1"); // Select first match
    const result = await interactiveModelPicker(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "", mockPrompt);
    expect(result).toBe("model-b");
  });

  test("promptModelSelection collects multiple models with reasoning", async () => {
    promptResponses.push("2"); // Number of models
    promptResponses.push("1"); // Model 1
    promptResponses.push("2"); // Reasoning: low
    promptResponses.push("2"); // Model 2
    promptResponses.push("3"); // Reasoning: medium
    
    const result = await promptModelSelection(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "high", mockPrompt);
    
    expect(result).toHaveLength(2);
    expect(result[0][0]).toBe("model-a");
    expect(result[0][1]).toBe("low");
    expect(result[1][0]).toBe("model-b");
    expect(result[1][1]).toBe("medium");
  });

  test("promptModelSelection uses default reasoning for last option", async () => {
    promptResponses.push("1"); // Number of models
    promptResponses.push("1"); // Model 1
    promptResponses.push("4"); // Reasoning: high (default)
    
    const result = await promptModelSelection(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "high", mockPrompt);
    
    expect(result[0][1]).toBe("high");
  });

  test("interactiveModelPicker re-asks after an out-of-range number", async () => {
    promptResponses.push("9"); // Out of range
    promptResponses.push("2"); // Valid on the retry
    const result = await interactiveModelPicker(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "", mockPrompt);
    expect(result).toBe("model-b");
    expect(mockPrompt).toHaveBeenCalledTimes(2);
  });

  test("interactiveModelPicker falls back to the default when a search yields no follow-up choice", async () => {
    promptResponses.push("zzz"); // No matches
    promptResponses.push("");   // Enter on the empty default
    const result = await interactiveModelPicker(SAMPLE_MODELS, SAMPLE_PROVIDER_CONFIG, "", mockPrompt);
    expect(result).toBe("model-a");
  });

  test("promptModelSelection asks for no reasoning when the provider cannot send one", async () => {
    // The Anthropic adapter has no reasoning path, so the question must not be asked
    // at all and every selected model gets a null reasoning level.
    const anthropic: ProviderConfig = {
      adapter: "anthropic",
      endpoint: "https://api.anthropic.test/v1/messages",
      api_key_env: null,
      supports: { reasoning: true },
    };
    promptResponses.push("2"); // Number of models
    promptResponses.push("1"); // Model 1
    promptResponses.push("2"); // Model 2

    const result = await promptModelSelection(SAMPLE_MODELS, anthropic, "high", mockPrompt);
    expect(result).toEqual([["model-a", null], ["model-b", null]]);
    // Two model picks, no reasoning prompts.
    expect(mockPrompt).toHaveBeenCalledTimes(3);
  });
});

describe("interactive - selectModels", () => {
  const mockFetch = mock(async (url: string) => {
    if (url.includes("/models")) {
      return new Response(JSON.stringify({ data: SAMPLE_MODELS }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  });

  test("selectModels uses provided models from args", async () => {
    const args = { models: "model-a,model-b", provider: undefined, reasoning: "high", noZdr: false };
    const subCfg: SubmissionConfig = { interactive: false };
    
    const result = await selectModels(args, subCfg, SAMPLE_PROVIDER_CONFIG, mockFetch);
    
    expect(result).toEqual([
      ["model-a", "high"],
      ["model-b", "high"],
    ]);
  });

  test("selectModels accepts model arrays from MCP callers", async () => {
    const args = { models: ["model-a", "model-b"], provider: undefined, reasoning: "high", noZdr: false };
    const subCfg: SubmissionConfig = { interactive: false };

    const result = await selectModels(args, subCfg, SAMPLE_PROVIDER_CONFIG, mockFetch);

    expect(result).toEqual([
      ["model-a", "high"],
      ["model-b", "high"],
    ]);
  });

  test("selectModels uses models from submission config", async () => {
    const args = { models: undefined, provider: undefined, reasoning: undefined, noZdr: false };
    const subCfg: SubmissionConfig = { models: ["model-a"], interactive: false };
    
    const result = await selectModels(args, subCfg, SAMPLE_PROVIDER_CONFIG, mockFetch);
    
    expect(result).toEqual([["model-a", "medium"]]);
  });

  test("selectModels uses default_models from submission config", async () => {
    const args = { models: undefined, provider: undefined, reasoning: undefined, noZdr: false };
    const subCfg: SubmissionConfig = { default_models: ["model-b"], interactive: false };
    
    const result = await selectModels(args, subCfg, SAMPLE_PROVIDER_CONFIG, mockFetch);
    
    expect(result).toEqual([["model-b", "medium"]]);
  });

  test("selectModels uses args.reasoning over config", async () => {
    const args = { models: "model-a", provider: undefined, reasoning: "low", noZdr: false };
    const subCfg: SubmissionConfig = { reasoning: "high", interactive: false };
    
    const result = await selectModels(args, subCfg, SAMPLE_PROVIDER_CONFIG, mockFetch);
    
    expect(result[0][1]).toBe("low");
  });

  test("selectModels fetches models for fuzzy matching when models provided", async () => {
    const args = { models: "model", provider: undefined, reasoning: "high", noZdr: false };
    const subCfg: SubmissionConfig = { interactive: false };
    
    const result = await selectModels(args, subCfg, SAMPLE_PROVIDER_CONFIG, mockFetch);
    
    expect(result[0][0]).toBe("model-a"); // Fuzzy matched
  });
});

describe("interactive - resolveSubmissionConfig", () => {
  test("library submission preserves assembly-only configs without submission", async () => {
    const result = await handleSubmissionLib(
      "prompt",
      { models: "model-a", noZdr: false },
      { name: "Test", main_prompt: "", sections: [] },
      "2024-01-01T00-00-00",
      "/tmp",
      {}
    );
    expect(result.success).toBe(true);
    expect(result.error).toContain("assembly complete");
  });

  test("resolves provider from args", () => {
    const cfg = { submission: { provider: "config-provider", models: ["m1"] } };
    const providers = {
      "config-provider": { adapter: "test", endpoint: "", api_key_env: "KEY" },
      "args-provider": { adapter: "test", endpoint: "", api_key_env: "KEY" },
    };
    const [provCfg, subCfg] = resolveSubmissionConfig(cfg, { provider: "args-provider" }, providers);
    expect(provCfg._name).toBe("args-provider");
  });

  test("resolves provider from config submission", () => {
    const cfg = { submission: { provider: "config-provider", models: ["m1"] } };
    const providers = { "config-provider": { adapter: "test", endpoint: "", api_key_env: "KEY" } };
    const [provCfg, subCfg] = resolveSubmissionConfig(cfg, {}, providers);
    expect(provCfg._name).toBe("config-provider");
  });

  test("creates inline provider from legacy config", () => {
    const cfg = { submission: { api_key_env: "MY_KEY", endpoint: "https://custom.api" } };
    const providers = {};
    const [provCfg, subCfg] = resolveSubmissionConfig(cfg, {}, providers);
    expect(provCfg._name).toBe("inline");
    expect(provCfg.adapter).toBe("openrouter");
    expect(provCfg.endpoint).toBe("https://custom.api");
    expect(provCfg.api_key_env).toBe("MY_KEY");
  });

  test("inline provider lookup URLs follow the configured endpoint", () => {
    const hosted = resolveSubmissionConfig({ submission: { endpoint: "http://host.docker.internal:18080/api/v1" } } as any, {}, {})[0]!;
    expect(hosted.models_endpoint).toBe("http://host.docker.internal:18080/api/v1/models");
    expect(hosted.zdr_endpoint).toBe("http://host.docker.internal:18080/api/v1/endpoints/zdr");
    expect(hosted.provider_endpoint_template).toBe("http://host.docker.internal:18080/api/v1/models/{model_id}/endpoints");

    const defaults = resolveSubmissionConfig({ submission: { api_key_env: "MY_KEY" } } as any, {}, {})[0]!;
    expect(defaults.endpoint).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(defaults.models_endpoint).toBe("https://openrouter.ai/api/v1/models");
    expect(defaults.zdr_endpoint).toBe("https://openrouter.ai/api/v1/endpoints/zdr");
  });

  test("returns null for missing provider config", () => {
    const cfg: MegaPromptConfig = { name: "Test", main_prompt: "Test", sections: [], submission: { models: ["m1"] } };
    const providers = {};
    const result = resolveSubmissionConfig(cfg, {}, providers);
    expect(result[0]).toBeNull();
    expect(result[1]).toBeNull();
  });
});

describe("interactive - selectModelsLib without configured models", () => {
  const noListingProvider: ProviderConfig = {
    adapter: "openai-compatible",
    endpoint: "https://api.example.test/v1/chat/completions",
    api_key_env: null,
    supports: { models_listing: false },
  };

  test("refuses to guess when there is no TTY to prompt in", async () => {
    // Non-interactive callers must get a clear, actionable error rather than a hang
    // waiting on a prompt that can never be answered.
    await expect(
      selectModelsLib({ noZdr: false }, { interactive: false }, noListingProvider, undefined, async () => "typed")
    ).rejects.toThrow("No models configured and not in an interactive TTY");
  });

  test("falls back to comma-separated manual entry when the model list is empty", async () => {
    const prompt = mock(async () => " manual/one , manual/two ,, ");
    const result = await withTTY(true, () =>
      selectModelsLib({ noZdr: false }, {}, noListingProvider, undefined, prompt as any)
    );
    expect(result).toEqual([["manual/one", null], ["manual/two", null]]);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  test("manual entry with no input is an error, not an empty model list", async () => {
    await expect(
      withTTY(true, () => selectModelsLib({ noZdr: false }, {}, noListingProvider, undefined, async () => ""))
    ).rejects.toThrow("No model IDs provided");
  });
});

describe("interactive - resolveSubmissionConfigLib", () => {
  test("throws instead of returning nulls for callers that cannot exit the process", () => {
    const cfg: MegaPromptConfig = { name: "Test", main_prompt: "Test", sections: [], submission: { models: ["m1"] } };
    expect(() => resolveSubmissionConfigLib(cfg, {}, {})).toThrow("must specify 'provider' name");
  });

  test("returns the resolved pair when the provider is named", () => {
    const cfg: MegaPromptConfig = { name: "Test", main_prompt: "Test", sections: [], submission: { provider: "p", models: ["m1"] } };
    const [provCfg, subCfg] = resolveSubmissionConfigLib(cfg, {}, { p: { adapter: "test", endpoint: "https://e.test", api_key_env: null } });
    expect(provCfg._name).toBe("p");
    expect(subCfg.models).toEqual(["m1"]);
  });
});
