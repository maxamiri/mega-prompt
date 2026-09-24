import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { handleSubmissionLib } from "../../../src/interactive.ts";
import type { MegaPromptConfig, ProviderConfig, SubmissionConfig } from "../../../src/mega-prompt.ts";
import { cleanupTempDir, createTempDir, sseChatResponse } from "../../test-utils.ts";

// Asserts on the JSON body of every chat-completions request, in both modes. Agent mode
// is driven through one tool call so that it issues two requests; each must carry the
// same settings as the single completion-mode request.

const PROVIDER: ProviderConfig = {
  adapter: "openrouter",
  endpoint: "https://openrouter.test/api/v1/chat/completions",
  api_key_env: "REQUEST_BODY_TEST_KEY",
  supports: { reasoning: true, zdr: false, provider_routing: false, context_length: false },
  _name: "openrouter",
};

type Mode = "completion" | "agent";

let root: string;
let outputDir: string;
beforeEach(() => {
  root = createTempDir("mega-request-body-");
  outputDir = createTempDir("mega-request-body-out-");
  writeFileSync(`${root}/main.ts`, "export const value = 1;\n");
  process.env.REQUEST_BODY_TEST_KEY = "test-key";
});
afterEach(() => {
  cleanupTempDir(root);
  cleanupTempDir(outputDir);
  delete process.env.REQUEST_BODY_TEST_KEY;
});

async function captureBodies(
  mode: Mode,
  submission: Partial<SubmissionConfig> = {},
  provider: Partial<ProviderConfig> = {},
  args: { reasoning?: string } = {},
  onRequest: (url: string) => void = () => {}
): Promise<{ bodies: any[]; result: Awaited<ReturnType<typeof handleSubmissionLib>> }> {
  const bodies: any[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    onRequest(url);
    if (!url.endsWith("/chat/completions")) return new Response("[]", { status: 404 });
    const body = JSON.parse(String(init?.body ?? "{}"));
    bodies.push(body);
    const hasToolResult = body.messages.some((message: any) => message.role === "tool");
    if (mode === "agent" && !hasToolResult) {
      return sseChatResponse([
        { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "read", arguments: '{"path":"main.ts"}' } }] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]);
    }
    return sseChatResponse([
      { choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]);
  }) as unknown as typeof fetch;

  const cfg: MegaPromptConfig = {
    name: "request-body",
    main_prompt: "test",
    sections: [],
    _config_dir: root,
    agent: { tools: { read: { enabled: true } } },
    submission: { mode, provider: "openrouter", models: ["test/model"], interactive: false, ...submission },
  };
  const result = await handleSubmissionLib(
    "prompt",
    { noZdr: false, ...args },
    cfg,
    "2026-01-01T00-00-00",
    outputDir,
    { openrouter: { ...PROVIDER, ...provider } },
    fetchFn
  );
  return { bodies, result };
}

describe.each(["completion", "agent"] as Mode[])("%s mode request body", mode => {
  const expectedRequests = mode === "agent" ? 2 : 1;

  test("carries submission.max_output_tokens on every request", async () => {
    const { bodies, result } = await captureBodies(mode, { max_output_tokens: 32000 });
    expect(result.success).toBe(true);
    expect(bodies).toHaveLength(expectedRequests);
    for (const body of bodies) expect(body.max_tokens).toBe(32000);
  });

  test("falls back to the provider's default_max_tokens", async () => {
    const { bodies } = await captureBodies(mode, {}, { default_max_tokens: 4096 });
    expect(bodies).toHaveLength(expectedRequests);
    for (const body of bodies) expect(body.max_tokens).toBe(4096);
  });

  test("sends no output-token limit when none is configured", async () => {
    const { bodies } = await captureBodies(mode);
    expect(bodies).toHaveLength(expectedRequests);
    for (const body of bodies) {
      expect(body).not.toHaveProperty("max_tokens");
      expect(body).not.toHaveProperty("max_completion_tokens");
    }
  });
});

describe.each(["completion", "agent"] as Mode[])("%s mode reasoning", mode => {
  const expectedRequests = mode === "agent" ? 2 : 1;

  test("--reasoning medium sends {reasoning: {effort: medium}} on every request", async () => {
    const { bodies, result } = await captureBodies(mode, {}, {}, { reasoning: "medium" });
    expect(result.success).toBe(true);
    expect(bodies).toHaveLength(expectedRequests);
    for (const body of bodies) {
      expect(body.reasoning).toEqual({ effort: "medium" });
      expect(body).not.toHaveProperty("reasoning_effort");
    }
  });

  test("reasoning_parameter selects the flat reasoning_effort form", async () => {
    const { bodies } = await captureBodies(mode, { reasoning: "high" }, { settings: { reasoning_parameter: "reasoning_effort" } });
    expect(bodies).toHaveLength(expectedRequests);
    for (const body of bodies) {
      expect(body.reasoning_effort).toBe("high");
      expect(body).not.toHaveProperty("reasoning");
    }
  });

  test("defaults to medium when nothing is requested and the provider supports reasoning", async () => {
    const { bodies } = await captureBodies(mode);
    for (const body of bodies) expect(body.reasoning).toEqual({ effort: "medium" });
  });

  test("the provider's default_reasoning overrides the medium default", async () => {
    const { bodies } = await captureBodies(mode, {}, { default_reasoning: "low" });
    for (const body of bodies) expect(body.reasoning).toEqual({ effort: "low" });
  });

  test("reasoning none sends no reasoning field", async () => {
    const { bodies } = await captureBodies(mode, { reasoning: "none" });
    expect(bodies).toHaveLength(expectedRequests);
    for (const body of bodies) {
      expect(body).not.toHaveProperty("reasoning");
      expect(body).not.toHaveProperty("reasoning_effort");
    }
  });

  test("sends no reasoning by default when the provider cannot send it", async () => {
    const { bodies, result } = await captureBodies(mode, {}, { supports: { reasoning: false } });
    expect(result.success).toBe(true);
    for (const body of bodies) expect(body).not.toHaveProperty("reasoning");
  });

  test("an explicit level the provider cannot send fails before any request", async () => {
    const { bodies, result } = await captureBodies(mode, { reasoning: "high" }, { supports: { reasoning: false } });
    expect(result.success).toBe(false);
    expect(result.error).toContain("cannot send a reasoning level");
    expect(bodies).toHaveLength(0);
  });
});

describe("provider routing object", () => {
  const routing = { order: ["deepinfra"], allow_fallbacks: false, require_parameters: false, zdr: true };

  test("is identical in both modes, on every request", async () => {
    const completion = await captureBodies("completion", { reasoning: "medium" });
    const agent = await captureBodies("agent", { reasoning: "medium" });
    expect(completion.bodies[0].provider).toEqual({ zdr: false, require_parameters: true });
    for (const body of agent.bodies) expect(body.provider).toEqual(completion.bodies[0].provider);
  });

  test("reasoning none adds neither require_parameters nor an effort in either mode", async () => {
    for (const mode of ["completion", "agent"] as Mode[]) {
      const { bodies } = await captureBodies(mode, { reasoning: "none" });
      for (const body of bodies) expect(body.provider).toEqual({ zdr: false });
    }
  });

  test.each(["completion", "agent"] as Mode[])("submission.provider_routing is passed through unchanged in %s mode", async mode => {
    const { bodies } = await captureBodies(mode, { reasoning: "medium", provider_routing: routing });
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) expect(body.provider).toEqual(routing);
  });

  test.each(["completion", "agent"] as Mode[])("a configured order skips the cheapest-upstream lookup in %s mode", async mode => {
    const lookups: string[] = [];
    const { bodies } = await captureBodies(
      mode,
      { provider_routing: { order: ["deepinfra"] } },
      {
        supports: { reasoning: true, provider_routing: true },
        provider_endpoint_template: "https://openrouter.test/api/v1/models/{model_id}/endpoints",
      },
      {},
      url => lookups.push(url)
    );
    expect(lookups.filter(url => url.includes("/endpoints"))).toHaveLength(0);
    for (const body of bodies) expect(body.provider.order).toEqual(["deepinfra"]);
  });
});
