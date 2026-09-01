import { test, expect, describe, mock, beforeEach } from "bun:test";
import { AnthropicAdapter } from "../../../src/providers/anthropic.ts";
import type { ProviderConfig } from "../../../src/mega-prompt.ts";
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

  // Generation request/response shape (native Anthropic Messages API) is now covered by
  // test/unit/model-resolution/model-resolution.test.ts, against the real Mastra path.
});
