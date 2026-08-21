import { test, expect, describe, mock } from "bun:test";
import { getProviderAdapter, createAdapters } from "../../../src/providers/index.ts";
import type { ProviderConfig, FetchFn } from "../../../src/providers/types.ts";
import { OpenRouterAdapter } from "../../../src/providers/openrouter.ts";
import { OpenAICompatibleAdapter } from "../../../src/providers/openai-compatible.ts";
import { AnthropicAdapter } from "../../../src/providers/anthropic.ts";

describe("providers/index - Adapter Registry", () => {
  test("createAdapters returns map with all known adapters", () => {
    const adapters = createAdapters();
    expect(adapters.has("openrouter")).toBe(true);
    expect(adapters.has("openai")).toBe(true);
    expect(adapters.has("google")).toBe(true);
    expect(adapters.has("ollama")).toBe(true);
    expect(adapters.has("custom_openai_compatible")).toBe(true);
    expect(adapters.has("openai-compatible")).toBe(true);
    expect(adapters.has("anthropic")).toBe(true);
  });

  test("createAdapters creates adapters with custom fetch", () => {
    const mockFetch = mock(async () => new Response());
    const adapters = createAdapters(mockFetch);
    expect(adapters.get("openrouter")).toBeInstanceOf(OpenRouterAdapter);
    expect(adapters.get("openai")).toBeInstanceOf(OpenAICompatibleAdapter);
    expect(adapters.get("anthropic")).toBeInstanceOf(AnthropicAdapter);
  });

  test("getProviderAdapter returns correct adapter by name", () => {
    const config: ProviderConfig = { _name: "openrouter", adapter: "openrouter", endpoint: "", api_key_env: null };
    const adapter = getProviderAdapter(config);
    expect(adapter).toBeInstanceOf(OpenRouterAdapter);
  });

  test("getProviderAdapter uses adapter field", () => {
    const config: ProviderConfig = { _name: "custom", adapter: "anthropic", endpoint: "", api_key_env: null };
    const adapter = getProviderAdapter(config);
    expect(adapter).toBeInstanceOf(AnthropicAdapter);
  });

  test("getProviderAdapter falls back to custom_openai_compatible", () => {
    const config: ProviderConfig = { _name: "unknown", adapter: "unknown", endpoint: "", api_key_env: null };
    const adapter = getProviderAdapter(config);
    expect(adapter).toBeInstanceOf(OpenAICompatibleAdapter);
    expect(adapter.name).toBe("unknown");
  });

  test("getProviderAdapter is case-insensitive", () => {
    const config: ProviderConfig = { _name: "OPENROUTER", adapter: "OPENROUTER", endpoint: "", api_key_env: null };
    const adapter = getProviderAdapter(config);
    expect(adapter).toBeInstanceOf(OpenRouterAdapter);
  });

  test("getProviderAdapter accepts custom fetch function", () => {
    const mockFetch = mock(async () => new Response());
    const config: ProviderConfig = { _name: "openrouter", adapter: "openrouter", endpoint: "", api_key_env: null };
    const adapter = getProviderAdapter(config, mockFetch);
    expect(adapter).toBeInstanceOf(OpenRouterAdapter);
  });

  test("createAdapters creates independent adapter instances", () => {
    const adapters1 = createAdapters();
    const adapters2 = createAdapters();
    expect(adapters1.get("openrouter")).not.toBe(adapters2.get("openrouter"));
  });
});
