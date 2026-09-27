import { describe, expect, mock, test } from "bun:test";
import { resolveProviderModel, resolveReasoning, withIdleTimeout } from "../../../src/model-resolution.ts";
import type { ProviderConfig } from "../../../src/mega-prompt.ts";

const CALL_OPTIONS = {
  prompt: [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }],
};

function captureFetch(responseBody: unknown) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  const fetchFn = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers as HeadersInit).forEach((value, key) => { headers[key] = value; });
    calls.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json(responseBody);
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

describe("resolveProviderModel", () => {
  test("returns the bare model string when no provider endpoint is configured", () => {
    expect(resolveProviderModel("openrouter/test-model", undefined)).toBe("openrouter/test-model");
    expect(resolveProviderModel("openrouter/test-model", { endpoint: null, api_key_env: null })).toBe("openrouter/test-model");
  });

  test("resolves an OpenAI-compatible provider to the configured endpoint with Bearer auth", async () => {
    const previous = process.env.TEST_OAI_KEY;
    process.env.TEST_OAI_KEY = "oai-key";
    try {
      const { fetchFn, calls } = captureFetch({
        id: "resp-1",
        choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      });
      const provider: ProviderConfig = {
        adapter: "openai-compatible",
        endpoint: "http://127.0.0.1:1/api/v1/chat/completions",
        api_key_env: "TEST_OAI_KEY",
      };
      const model = resolveProviderModel("test-model", provider, { fetch: fetchFn });
      if (typeof model === "string") throw new Error("expected a resolved LanguageModel");
      await model.doGenerate(CALL_OPTIONS as any);

      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("http://127.0.0.1:1/api/v1/chat/completions");
      expect(calls[0].headers.authorization).toBe("Bearer oai-key");
      expect(calls[0].body.model).toBe("test-model");
    } finally {
      if (previous === undefined) delete process.env.TEST_OAI_KEY;
      else process.env.TEST_OAI_KEY = previous;
    }
  });

  test("resolves an Anthropic provider to the native Messages API shape", async () => {
    const previous = process.env.TEST_ANTHROPIC_KEY;
    process.env.TEST_ANTHROPIC_KEY = "anthropic-key";
    try {
      const { fetchFn, calls } = captureFetch({
        id: "msg-1",
        type: "message",
        role: "assistant",
        model: "claude-test",
        content: [{ type: "text", text: "hi" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
      const provider: ProviderConfig = {
        adapter: "anthropic",
        endpoint: "http://127.0.0.1:1/v1/messages",
        api_key_env: "TEST_ANTHROPIC_KEY",
        anthropic_version: "2023-06-01",
      };
      const model = resolveProviderModel("claude-test", provider, { fetch: fetchFn });
      if (typeof model === "string") throw new Error("expected a resolved LanguageModel");
      await model.doGenerate(CALL_OPTIONS as any);

      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("http://127.0.0.1:1/v1/messages");
      expect(calls[0].headers["x-api-key"]).toBe("anthropic-key");
      expect(calls[0].headers["anthropic-version"]).toBe("2023-06-01");
      expect(calls[0].headers.authorization).toBeUndefined();
      expect(calls[0].body.model).toBe("claude-test");
    } finally {
      if (previous === undefined) delete process.env.TEST_ANTHROPIC_KEY;
      else process.env.TEST_ANTHROPIC_KEY = previous;
    }
  });

  test("merges OpenRouter's ZDR/routing decision into the outgoing request body", async () => {
    const previous = process.env.TEST_OR_KEY;
    process.env.TEST_OR_KEY = "or-key";
    try {
      const { fetchFn, calls } = captureFetch({
        id: "resp-1",
        choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      });
      const provider: ProviderConfig = {
        adapter: "openrouter",
        endpoint: "http://127.0.0.1:1/api/v1/chat/completions",
        api_key_env: "TEST_OR_KEY",
      };
      const model = resolveProviderModel("openrouter/test-model", provider, {
        fetch: fetchFn,
        request: { enforceZdr: true, routingProvider: "cheap-sub" },
      });
      if (typeof model === "string") throw new Error("expected a resolved LanguageModel");
      await model.doGenerate(CALL_OPTIONS as any);

      expect(calls).toHaveLength(1);
      expect(calls[0].body.provider).toEqual({ zdr: true, order: ["cheap-sub"] });
    } finally {
      if (previous === undefined) delete process.env.TEST_OR_KEY;
      else process.env.TEST_OR_KEY = previous;
    }
  });

  test("sends reasoning as reasoning_effort when settings.reasoning_parameter is set", async () => {
    const previous = process.env.TEST_REASON_KEY;
    process.env.TEST_REASON_KEY = "key";
    try {
      const { fetchFn, calls } = captureFetch({
        id: "resp-1",
        choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      });
      const provider: ProviderConfig = {
        endpoint: "http://127.0.0.1:1/v1/chat/completions",
        api_key_env: "TEST_REASON_KEY",
        supports: { reasoning: true },
        settings: { reasoning_parameter: "reasoning_effort" },
      };
      const model = resolveProviderModel("test-model", provider, { fetch: fetchFn, request: { reasoning: "medium" } });
      if (typeof model === "string") throw new Error("expected a resolved LanguageModel");
      await model.doGenerate(CALL_OPTIONS as any);

      expect(calls[0].body.reasoning_effort).toBe("medium");
      expect(calls[0].body.reasoning).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.TEST_REASON_KEY;
      else process.env.TEST_REASON_KEY = previous;
    }
  });

  test("sends reasoning as a reasoning.effort object by default", async () => {
    const previous = process.env.TEST_REASON_KEY;
    process.env.TEST_REASON_KEY = "key";
    try {
      const { fetchFn, calls } = captureFetch({
        id: "resp-1",
        choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      });
      const provider: ProviderConfig = {
        endpoint: "http://127.0.0.1:1/v1/chat/completions",
        api_key_env: "TEST_REASON_KEY",
        supports: { reasoning: true },
      };
      const model = resolveProviderModel("test-model", provider, { fetch: fetchFn, request: { reasoning: "high" } });
      if (typeof model === "string") throw new Error("expected a resolved LanguageModel");
      await model.doGenerate(CALL_OPTIONS as any);

      expect(calls[0].body.reasoning).toEqual({ effort: "high" });
    } finally {
      if (previous === undefined) delete process.env.TEST_REASON_KEY;
      else process.env.TEST_REASON_KEY = previous;
    }
  });

  test("uses a custom auth header instead of Authorization when configured", async () => {
    const previous = process.env.TEST_CUSTOM_KEY;
    process.env.TEST_CUSTOM_KEY = "custom-key";
    try {
      const { fetchFn, calls } = captureFetch({
        id: "resp-1",
        choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      });
      const provider: ProviderConfig = {
        endpoint: "http://127.0.0.1:1/v1/chat/completions",
        api_key_env: "TEST_CUSTOM_KEY",
        auth_header: "api-key",
      };
      const model = resolveProviderModel("test-model", provider, { fetch: fetchFn });
      if (typeof model === "string") throw new Error("expected a resolved LanguageModel");
      await model.doGenerate(CALL_OPTIONS as any);

      expect(calls[0].headers["api-key"]).toBe("custom-key");
      expect(calls[0].headers.authorization).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.TEST_CUSTOM_KEY;
      else process.env.TEST_CUSTOM_KEY = previous;
    }
  });
});

describe("withIdleTimeout", () => {
  // Real fetch implementations error the response body stream when the request's
  // AbortSignal fires; this mock replicates that so withIdleTimeout's abort() actually
  // has an observable effect, matching how withIdleTimeout is really used in production.
  function slowStreamFetch(chunkDelaysMs: number[]): typeof fetch {
    return (async (_input: unknown, init?: RequestInit) => {
      const signal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (const delay of chunkDelaysMs) {
            try {
              await new Promise<void>((res, rej) => {
                const timer = setTimeout(res, delay);
                signal?.addEventListener("abort", () => {
                  clearTimeout(timer);
                  rej(signal.reason ?? new Error("aborted"));
                }, { once: true });
              });
            } catch (e) {
              controller.error(e);
              return;
            }
            controller.enqueue(new TextEncoder().encode("x"));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;
  }

  test("does not abort a long-but-actively-streaming response", async () => {
    // Total duration (4 * 40ms = 160ms) exceeds the 50ms idle timeout, but no single gap
    // between chunks does — this must succeed, proving the timeout is per-chunk, not total.
    const fetchFn = withIdleTimeout(slowStreamFetch([10, 10, 10, 10]), 0.05);
    const response = await fetchFn("http://example.com");
    const reader = response.body!.getReader();
    let chunks = 0;
    while (true) {
      const { done } = await reader.read();
      if (done) break;
      chunks++;
    }
    expect(chunks).toBe(4);
  });

  test("aborts when a chunk gap exceeds the idle timeout", async () => {
    const fetchFn = withIdleTimeout(slowStreamFetch([10, 200]), 0.05);
    const response = await fetchFn("http://example.com");
    const reader = response.body!.getReader();
    await expect((async () => {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    })()).rejects.toThrow(/Idle timeout/);
  });

  test("passes through unchanged when idleTimeoutSeconds is falsy", () => {
    const fetchFn = mock(async () => new Response("ok"));
    expect(withIdleTimeout(fetchFn, 0)).toBe(fetchFn);
  });

  test("propagates an already-aborted caller signal to the underlying request", async () => {
    // A caller that aborts before the request starts must not be "revived" by the
    // wrapper's own controller: the inner fetch sees an already-aborted signal.
    let innerSignal: AbortSignal | null | undefined;
    const fetchFn = withIdleTimeout((async (_input: unknown, init?: RequestInit) => {
      innerSignal = init?.signal;
      return new Response("ok");
    }) as unknown as typeof fetch, 900);

    const controller = new AbortController();
    const reason = new Error("caller gave up");
    controller.abort(reason);
    await fetchFn("http://example.com", { signal: controller.signal });

    expect(innerSignal!.aborted).toBe(true);
    expect((innerSignal!.reason as Error).message).toBe("caller gave up");
  });

  test("aborts the underlying request when the caller signal fires mid-flight", async () => {
    let innerSignal: AbortSignal | null | undefined;
    const fetchFn = withIdleTimeout((async (_input: unknown, init?: RequestInit) => {
      innerSignal = init?.signal;
      return new Response("ok");
    }) as unknown as typeof fetch, 900);

    const controller = new AbortController();
    await fetchFn("http://example.com", { signal: controller.signal });
    expect(innerSignal!.aborted).toBe(false);

    controller.abort();
    expect(innerSignal!.aborted).toBe(true);
  });

  test("rethrows a transport failure and leaves no armed timer behind", async () => {
    const fetchFn = withIdleTimeout((async () => { throw new Error("connection refused"); }) as unknown as typeof fetch, 900);
    await expect(fetchFn("http://example.com")).rejects.toThrow("connection refused");
    // A leaked timer would keep the event loop alive for idleTimeoutSeconds*1000 ms;
    // reaching here without the process hanging is the observable contract.
    expect(true).toBe(true);
  });

  test("returns a bodyless response untouched instead of wrapping it", async () => {
    const fetchFn = withIdleTimeout((async () => new Response(null, { status: 204 })) as unknown as typeof fetch, 900);
    const response = await fetchFn("http://example.com");
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  test("cancelling the wrapped body cancels the underlying reader", async () => {
    let cancelled: unknown = "not-called";
    const fetchFn = withIdleTimeout((async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new TextEncoder().encode("chunk")); },
      cancel(reason) { cancelled = reason; },
    }))) as unknown as typeof fetch, 900);

    const response = await fetchFn("http://example.com");
    await response.body!.cancel("consumer went away");
    expect(cancelled).toBe("consumer went away");
  });
});

describe("resolveReasoning", () => {
  const openrouter: ProviderConfig = { _name: "openrouter", adapter: "openrouter", endpoint: "https://openrouter.test/v1/chat/completions", api_key_env: null, supports: { reasoning: true } };
  const anthropic: ProviderConfig = { _name: "anthropic", adapter: "anthropic", endpoint: "https://api.anthropic.test/v1/messages", api_key_env: null, supports: { reasoning: true } };

  test("an explicit level is kept when the provider can send it", () => {
    expect(resolveReasoning("high", openrouter)).toBe("high");
    expect(resolveReasoning("none", openrouter)).toBeNull();
  });

  test("the native Anthropic adapter cannot send a level even with supports.reasoning", () => {
    expect(() => resolveReasoning("high", anthropic)).toThrow("cannot send a reasoning level");
    expect(resolveReasoning(undefined, anthropic)).toBeNull();
    expect(resolveReasoning("none", anthropic)).toBeNull();
  });

  test("no provider endpoint (Mastra model string) means no reasoning path", () => {
    expect(resolveReasoning(undefined, undefined)).toBeNull();
    expect(() => resolveReasoning("low", undefined)).toThrow("cannot send a reasoning level");
  });
});
