import { test, expect, describe, mock } from "bun:test";
import { apiFetch, authHeaders, parseOpenAIResponse } from "../../../src/providers/http.ts";
import type { ProviderConfig } from "../../../src/mega-prompt.ts";
import { createMockResponse } from "../../test-utils.ts";

describe("providers/http - apiFetch", () => {
  test("apiFetch returns parsed JSON on success", async () => {
    const mockFetch = mock(async () => createMockResponse({ data: "test" }));
    const result = await apiFetch("https://api.example.com", {}, mockFetch);
    expect(result).toEqual({ data: "test" });
    expect(mockFetch).toHaveBeenCalledWith("https://api.example.com", { headers: {} });
  });

  test("apiFetch returns null on non-ok response", async () => {
    const mockFetch = mock(async () => createMockResponse({ error: "not found" }, 404, false));
    const result = await apiFetch("https://api.example.com", {}, mockFetch);
    expect(result).toBeNull();
  });

  test("apiFetch returns null on network error", async () => {
    const mockFetch = mock(async () => { throw new Error("network error"); });
    const result = await apiFetch("https://api.example.com", {}, mockFetch);
    expect(result).toBeNull();
  });

  test("apiFetch passes custom headers", async () => {
    const mockFetch = mock(async (url, init) => {
      expect(init?.headers).toEqual({ Authorization: "Bearer token", "Custom-Header": "value" });
      return createMockResponse({ ok: true });
    });
    await apiFetch("https://api.example.com", { Authorization: "Bearer token", "Custom-Header": "value" }, mockFetch);
  });
});

describe("providers/http - authHeaders", () => {
  test("authHeaders adds Authorization header with Bearer token", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com",
      api_key_env: "TEST_KEY",
    };
    process.env.TEST_KEY = "secret123";
    const headers = authHeaders(config);
    expect(headers.Authorization).toBe("Bearer secret123");
  });

  test("authHeaders uses custom auth_header", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com",
      api_key_env: "TEST_KEY",
      auth_header: "X-API-Key",
    };
    process.env.TEST_KEY = "secret123";
    const headers = authHeaders(config);
    expect(headers["X-API-Key"]).toBe("secret123");
    expect(headers.Authorization).toBeUndefined();
  });

  test("authHeaders adds anthropic-version header", () => {
    const config: ProviderConfig = {
      adapter: "anthropic",
      endpoint: "https://api.anthropic.com",
      api_key_env: "ANTHROPIC_KEY",
      anthropic_version: "2023-06-01",
    };
    process.env.ANTHROPIC_KEY = "secret";
    const headers = authHeaders(config);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });

  test("authHeaders merges custom headers", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com",
      api_key_env: "TEST_KEY",
      headers: { "X-Custom": "value" },
    };
    process.env.TEST_KEY = "secret";
    const headers = authHeaders(config);
    expect(headers["X-Custom"]).toBe("value");
    expect(headers.Authorization).toBe("Bearer secret");
  });

  test("authHeaders does not add auth if no api_key_env", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com",
      api_key_env: null,
    };
    const headers = authHeaders(config);
    expect(headers.Authorization).toBeUndefined();
  });

  test("authHeaders does not add auth if env var not set", () => {
    const config: ProviderConfig = {
      adapter: "test",
      endpoint: "https://api.example.com",
      api_key_env: "UNSET_KEY",
    };
    const headers = authHeaders(config);
    expect(headers.Authorization).toBeUndefined();
  });
});

describe("providers/http - parseOpenAIResponse", () => {
  test("parses standard OpenAI response", () => {
    const response = {
      choices: [{ message: { content: "Hello, world!" } }],
    };
    const result = parseOpenAIResponse(response);
    expect(result.content).toBe("Hello, world!");
    expect(result.reasoning).toBe("");
  });

  test("parses response with reasoning_content", () => {
    const response = {
      choices: [{ message: { content: "Answer", reasoning_content: "Thinking process" } }],
    };
    const result = parseOpenAIResponse(response);
    expect(result.content).toBe("Answer");
    expect(result.reasoning).toBe("Thinking process");
  });

  test("parses response with reasoning field", () => {
    const response = {
      choices: [{ message: { content: "Answer", reasoning: "Reasoning trace" } }],
    };
    const result = parseOpenAIResponse(response);
    expect(result.content).toBe("Answer");
    expect(result.reasoning).toBe("Reasoning trace");
  });

  test("parses Anthropic-style content array", () => {
    const response = {
      content: [
        { type: "text", text: "Part 1" },
        { type: "thinking", thinking: "Reasoning" },
        { type: "text", text: "Part 2" },
      ],
    };
    const result = parseOpenAIResponse(response);
    // trim() removes trailing newlines
    expect(result.content).toBe("Part 1\nPart 2");
    expect(result.reasoning).toBe("Reasoning");
  });

  test("handles empty response gracefully", () => {
    const response = {};
    const result = parseOpenAIResponse(response);
    expect(result.content).toBe("");
    expect(result.reasoning).toBe("");
  });

  test("handles missing choices gracefully", () => {
    const response = { choices: [] };
    const result = parseOpenAIResponse(response);
    expect(result.content).toBe("");
  });
});
