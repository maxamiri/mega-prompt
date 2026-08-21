import { test, expect, describe, mock, beforeEach } from "bun:test";
import { AnthropicAdapter } from "../../../src/providers/anthropic.ts";
import type { ProviderConfig, ProviderRequest } from "../../../src/mega-prompt.ts";
import { createMockResponse, SAMPLE_MODELS } from "../../test-utils.ts";

describe("providers/anthropic - AnthropicAdapter", () => {
  const adapter = new AnthropicAdapter();

  beforeEach(() => {
    process.env.ANTHROPIC_KEY = "test-anthropic-key";
  });

  test("fetchModels returns models from data array", async () => {
    const mockFetch = mock(async () => createMockResponse({ data: SAMPLE_MODELS }));
    const adapter2 = new AnthropicAdapter(mockFetch);
    
    const config: ProviderConfig = {
      adapter: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      api_key_env: "ANTHROPIC_KEY",
      models_endpoint: "https://api.anthropic.com/v1/models",
    };
    const models = await adapter2.fetchModels(config);
    expect(models).toHaveLength(3);
  });

  test("fetchModels returns empty array if no models_endpoint", async () => {
    const config: ProviderConfig = {
      adapter: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      api_key_env: "ANTHROPIC_KEY",
      models_endpoint: null,
    };
    const models = await adapter.fetchModels(config);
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

  test("prepareRequest creates Anthropic-format request", () => {
    const config: ProviderConfig = {
      adapter: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      api_key_env: "ANTHROPIC_KEY",
      auth_header: "x-api-key",
      anthropic_version: "2023-06-01",
      default_max_tokens: 4096,
    };
    const request: ProviderRequest = {
      model: "claude-3-opus",
      prompt: "Hello",
    };
    const prepared = adapter.prepareRequest(config, request);
    
    expect(prepared.endpoint).toBe("https://api.anthropic.com/v1/messages");
    expect(prepared.payload.model).toBe("claude-3-opus");
    expect(prepared.payload.max_tokens).toBe(4096);
    expect(prepared.payload.messages).toEqual([{ role: "user", content: "Hello" }]);
    expect(prepared.headers).toHaveProperty("x-api-key");
    expect(prepared.headers).toHaveProperty("anthropic-version", "2023-06-01");
  });

  test("prepareRequest uses default max_tokens if not configured", () => {
    const config: ProviderConfig = {
      adapter: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      api_key_env: "ANTHROPIC_KEY",
    };
    const request: ProviderRequest = {
      model: "claude-3-opus",
      prompt: "Hello",
    };
    const prepared = adapter.prepareRequest(config, request);
    
    expect(prepared.payload.max_tokens).toBe(8192);
  });

  test("prepareRequest uses custom auth_header", () => {
    const config: ProviderConfig = {
      adapter: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      api_key_env: "ANTHROPIC_KEY",
      auth_header: "X-Custom-Auth",
    };
    process.env.ANTHROPIC_KEY = "secret";
    const request: ProviderRequest = {
      model: "claude-3-opus",
      prompt: "Hello",
    };
    const prepared = adapter.prepareRequest(config, request);
    
    expect(prepared.headers["X-Custom-Auth"]).toBe("secret");
  });

  test("parseResponse delegates to parseOpenAIResponse", () => {
    const response = {
      choices: [{ message: { content: "Anthropic response" } }],
    };
    const result = adapter.parseResponse(response);
    expect(result.content).toBe("Anthropic response");
  });
});
