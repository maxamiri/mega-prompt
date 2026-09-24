import { test, expect, describe, mock } from "bun:test";
import { OpenRouterAdapter, buildOpenRouterProviderOptions } from "../../../src/providers/openrouter.ts";
import type { ProviderConfig, ProviderRequest } from "../../../src/mega-prompt.ts";
import { createMockResponse, SAMPLE_MODELS, SAMPLE_ZDR_MODELS, SAMPLE_ENDPOINTS } from "../../test-utils.ts";

describe("providers/openrouter - OpenRouterAdapter", () => {
  const adapter = new OpenRouterAdapter();

  test("fetchModels returns models from data array", async () => {
    const mockFetch = mock(async () => createMockResponse({ data: SAMPLE_MODELS }));
    const adapter2 = new OpenRouterAdapter(mockFetch);
    
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      models_endpoint: "https://openrouter.ai/api/v1/models",
    };
    const models = await adapter2.fetchModels(config);
    expect(models).toHaveLength(3);
    expect(models[0].id).toBe("model-a");
  });

  test("fetchZdrModelIds returns set of model IDs", async () => {
    const mockFetch = mock(async () => createMockResponse({
      data: Array.from(SAMPLE_ZDR_MODELS).map(id => ({ model_id: id }))
    }));
    const adapter2 = new OpenRouterAdapter(mockFetch);
    
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      zdr_endpoint: "https://openrouter.ai/api/v1/endpoints/zdr",
    };
    const result = await adapter2.fetchZdrModelIds(config);
    expect(result).toEqual(SAMPLE_ZDR_MODELS);
  });

  test("fetchZdrModelIds returns null if no zdr_endpoint", async () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      zdr_endpoint: null,
    };
    const result = await adapter.fetchZdrModelIds(config);
    expect(result).toBeNull();
  });

  test("fetchZdrModelIds returns null on fetch failure", async () => {
    const failingFetch = mock(async () => { throw new Error("network error"); });
    const adapter2 = new OpenRouterAdapter(failingFetch);
    
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      zdr_endpoint: "https://openrouter.ai/api/v1/endpoints/zdr",
    };
    const result = await adapter2.fetchZdrModelIds(config);
    expect(result).toBeNull();
  });

  test("fetchBestSubprovider returns cheapest healthy provider", async () => {
    const mockFetch = mock(async () => createMockResponse({
      data: { endpoints: SAMPLE_ENDPOINTS }
    }));
    const adapter2 = new OpenRouterAdapter(mockFetch);
    
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      provider_endpoint_template: "https://openrouter.ai/api/v1/models/{model_id}/endpoints",
    };
    const result = await adapter2.fetchBestSubprovider(config, "model-a", 90);
    // provider2 has cheapest pricing among healthy (status 0, uptime >= 90)
    expect(result).toBe("provider2");
  });

  test("fetchBestSubprovider falls back to unhealthy if no healthy", async () => {
    const unhealthyEndpoints = [
      { tag: "provider1/model-a", status: 1, uptime_last_1d: 80, pricing: { prompt: 0.001, completion: 0.002 } },
      { tag: "provider2/model-a", status: 1, uptime_last_1d: 70, pricing: { prompt: 0.0008, completion: 0.0015 } },
    ];
    const mockFetch = mock(async () => createMockResponse({
      data: { endpoints: unhealthyEndpoints }
    }));
    const adapter2 = new OpenRouterAdapter(mockFetch);
    
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      provider_endpoint_template: "https://openrouter.ai/api/v1/models/{model_id}/endpoints",
    };
    const result = await adapter2.fetchBestSubprovider(config, "model-a", 90);
    // Should return cheapest among all when none are healthy
    expect(result).toBe("provider2");
  });

  test("fetchBestSubprovider returns null if no endpoints", async () => {
    const mockFetch = mock(async () => createMockResponse({ data: { endpoints: [] } }));
    const adapter2 = new OpenRouterAdapter(mockFetch);
    
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      provider_endpoint_template: "https://openrouter.ai/api/v1/models/{model_id}/endpoints",
    };
    const result = await adapter2.fetchBestSubprovider(config, "model-a", 90);
    expect(result).toBeNull();
  });

  test("fetchBestSubprovider returns null if no template", async () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      provider_endpoint_template: null,
    };
    const result = await adapter.fetchBestSubprovider(config, "model-a");
    expect(result).toBeNull();
  });

  // buildOpenRouterProviderOptions is the decision logic shared with Mastra model
  // resolution (src/model-resolution.ts); prepareRequest itself was retired along with
  // the legacy generation path.
  test("buildOpenRouterProviderOptions includes ZDR setting", () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      settings: { zdr: true },
      supports: { zdr: true },
    };
    const request: ProviderRequest = {
      model: "model-a",
      prompt: "Hello",
      enforceZdr: true,
    };
    expect(buildOpenRouterProviderOptions(config, request)).toEqual({ zdr: true });
  });

  test("buildOpenRouterProviderOptions includes reasoning require_parameters", () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      supports: { reasoning: true },
    };
    const request: ProviderRequest = {
      model: "model-a",
      prompt: "Hello",
      reasoning: "high",
    };
    expect(buildOpenRouterProviderOptions(config, request)).toEqual({ require_parameters: true });
  });

  test("buildOpenRouterProviderOptions includes routing provider order", () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      supports: { provider_routing: true },
    };
    const request: ProviderRequest = {
      model: "model-a",
      prompt: "Hello",
      routingProvider: "provider1",
    };
    expect(buildOpenRouterProviderOptions(config, request)).toEqual({ order: ["provider1"] });
  });

  test("buildOpenRouterProviderOptions uses cheapest-healthy sort from settings", () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      settings: { routing: "cheapest-healthy" },
      supports: { provider_routing: true },
    };
    const request: ProviderRequest = {
      model: "model-a",
      prompt: "Hello",
    };
    expect(buildOpenRouterProviderOptions(config, request)).toEqual({ sort: "price" });
  });

  test("buildOpenRouterProviderOptions merges multiple provider options", () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
      settings: { zdr: true, routing: "cheapest-healthy" },
      supports: { zdr: true, reasoning: true, provider_routing: true },
    };
    const request: ProviderRequest = {
      model: "model-a",
      prompt: "Hello",
      enforceZdr: true,
      reasoning: "high",
      routingProvider: "provider1",
    };
    expect(buildOpenRouterProviderOptions(config, request)).toEqual({
      zdr: true,
      require_parameters: true,
      order: ["provider1"],
    });
  });

  test("buildOpenRouterProviderOptions returns undefined if no options", () => {
    const config: ProviderConfig = {
      adapter: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      api_key_env: "OPENROUTER_KEY",
    };
    const request: ProviderRequest = {
      model: "model-a",
      prompt: "Hello",
    };
    expect(buildOpenRouterProviderOptions(config, request)).toBeUndefined();
  });
});

test("buildOpenRouterProviderOptions passes configured routing through over derived fields", () => {
  const config: ProviderConfig = {
    adapter: "openrouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    api_key_env: "OPENROUTER_KEY",
    settings: { zdr: true },
  };
  const request: ProviderRequest = {
    model: "model-a",
    prompt: "Hello",
    reasoning: "high",
    routingProvider: "cheapest",
    routing: { order: ["pinned"], allow_fallbacks: false, require_parameters: false },
  };
  expect(buildOpenRouterProviderOptions(config, request)).toEqual({
    zdr: true,
    require_parameters: false,
    order: ["pinned"],
    allow_fallbacks: false,
  });
});
