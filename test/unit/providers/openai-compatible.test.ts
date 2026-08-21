import { test, expect, describe, mock } from "bun:test";
import { OpenAICompatibleAdapter } from "../../../src/providers/openai-compatible.ts";
import type { ProviderConfig, ProviderRequest } from "../../../src/mega-prompt.ts";
import { createMockResponse, SAMPLE_MODELS } from "../../test-utils.ts";

describe("providers/openai-compatible - OpenAICompatibleAdapter", () => {
  const mockFetch = mock(async (url: string) => {
    if (url.includes("/models")) {
      return createMockResponse({ data: SAMPLE_MODELS });
    }
    return createMockResponse({ error: "not found" }, 404, false);
  });

  const adapter = new OpenAICompatibleAdapter("test", mockFetch);

  test("fetchModels returns models from data array", async () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
      models_endpoint: "https://api.example.com/v1/models",
    };
    const models = await adapter.fetchModels(config);
    expect(models).toHaveLength(3);
    expect(models[0].id).toBe("model-a");
    expect(models[1].id).toBe("model-b");
    expect(models[2].id).toBe("model-c");
  });

  test("fetchModels handles models array wrapper", async () => {
    const fetchWithModelsWrapper = mock(async () => createMockResponse({ models: SAMPLE_MODELS }));
    const adapter2 = new OpenAICompatibleAdapter("test", fetchWithModelsWrapper);
    
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
      models_endpoint: "https://api.example.com/v1/models",
    };
    const models = await adapter2.fetchModels(config);
    expect(models).toHaveLength(3);
  });

  test("fetchModels returns empty array if no models_endpoint", async () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
      models_endpoint: null,
    };
    const models = await adapter.fetchModels(config);
    expect(models).toEqual([]);
  });

  test("fetchModels returns empty array on fetch failure", async () => {
    const failingFetch = mock(async () => { throw new Error("network error"); });
    const adapter2 = new OpenAICompatibleAdapter("test", failingFetch);
    
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
      models_endpoint: "https://api.example.com/v1/models",
    };
    const models = await adapter2.fetchModels(config);
    expect(models).toEqual([]);
  });

  test("fetchZdrModelIds returns null", async () => {
    const result = await adapter.fetchZdrModelIds({} as ProviderConfig);
    expect(result).toBeNull();
  });

  test("fetchBestSubprovider returns null", async () => {
    const result = await adapter.fetchBestSubprovider({} as ProviderConfig, "model-a");
    expect(result).toBeNull();
  });

  test("prepareRequest creates basic request", () => {
    process.env.TEST_KEY = "test-secret";
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
    };
    const request: ProviderRequest = {
      model: "gpt-4",
      prompt: "Hello",
    };
    const prepared = adapter.prepareRequest(config, request);
    
    expect(prepared.endpoint).toBe("https://api.example.com/v1/chat/completions");
    expect(prepared.payload.model).toBe("gpt-4");
    expect(prepared.payload.messages).toEqual([{ role: "user", content: "Hello" }]);
    expect(prepared.headers).toHaveProperty("Authorization");
  });

  test("prepareRequest adds reasoning with effort object", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
      supports: { reasoning: true },
    };
    const request: ProviderRequest = {
      model: "gpt-4",
      prompt: "Hello",
      reasoning: "high",
    };
    const prepared = adapter.prepareRequest(config, request);
    
    expect(prepared.payload.reasoning).toEqual({ effort: "high" });
  });

  test("prepareRequest uses reasoning_effort when configured", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
      supports: { reasoning: true },
      settings: { reasoning_parameter: "reasoning_effort" },
    };
    const request: ProviderRequest = {
      model: "gpt-4",
      prompt: "Hello",
      reasoning: "medium",
    };
    const prepared = adapter.prepareRequest(config, request);
    
    expect(prepared.payload.reasoning_effort).toBe("medium");
    expect(prepared.payload.reasoning).toBeUndefined();
  });

  test("prepareRequest does not add reasoning if not supported", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com/v1/chat/completions",
      api_key_env: "TEST_KEY",
      supports: { reasoning: false },
    };
    const request: ProviderRequest = {
      model: "gpt-4",
      prompt: "Hello",
      reasoning: "high",
    };
    const prepared = adapter.prepareRequest(config, request);
    
    expect(prepared.payload.reasoning).toBeUndefined();
    expect(prepared.payload.reasoning_effort).toBeUndefined();
  });

  test("parseResponse delegates to parseOpenAIResponse", () => {
    const response = {
      choices: [{ message: { content: "Parsed response" } }],
    };
    const result = adapter.parseResponse(response);
    expect(result.content).toBe("Parsed response");
  });
});
