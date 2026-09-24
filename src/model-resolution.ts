import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ProviderConfig } from "./mega-prompt.js";
import { buildOpenRouterProviderOptions } from "./providers/openrouter.js";

/** A resolved Mastra-compatible model: either a magic "provider/model" string (left for
 * Mastra's own gateway to resolve) or a real AI SDK LanguageModelV2 instance. */
export type ResolvedModel = string | ReturnType<ReturnType<typeof createOpenAICompatible>>;

export interface ModelResolutionRequest {
  /** Present when the caller wants ZDR enforced/relaxed; falls back to the provider's
   * own `settings.zdr` when omitted (see buildOpenRouterProviderOptions). */
  enforceZdr?: boolean;
  reasoning?: string | null;
  /** A specific OpenRouter subprovider to pin via `provider.order`, from fetchBestSubprovider. */
  routingProvider?: string | null;
  /** submission.provider_routing, merged over the derived fields unchanged. */
  routing?: Record<string, unknown>;
}

export interface ModelResolutionOptions {
  /** Injectable transport for tests / idle-timeout wrapping. Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  request?: ModelResolutionRequest;
  /** Abort the request if no new response chunk arrives within this many seconds
   * (resets on every chunk, not just once) — was `request_timeout`'s old meaning of "total
   * call deadline"; streaming makes an idle deadline the correct semantics instead, since a
   * long-but-actively-streaming generation should not be killed just because it's slow
   * overall. Defaults to 900s, matching the old total-deadline default. Set 0/undefined-safe:
   * pass a falsy value to disable. */
  idleTimeoutSeconds?: number;
}

export function endpointBase(endpoint: string): string {
  return endpoint.replace(/\/(?:chat\/completions|responses|messages)\/?$/, "");
}

/** Wraps a fetch implementation so the request is aborted only if the response body goes
 * quiet for `idleTimeoutSeconds` — not on total duration. Every chunk read from the body
 * resets the timer, so a generation that keeps streaming can run indefinitely; one that
 * stalls (a dead connection, a hung upstream) gets aborted promptly. This is what lets
 * multi-minute generations survive without a giant blanket timeout. */
export function withIdleTimeout(fetchFn: typeof fetch, idleTimeoutSeconds: number): typeof fetch {
  if (!idleTimeoutSeconds) return fetchFn;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => controller.abort(new Error(`Idle timeout: no response data for ${idleTimeoutSeconds}s`)),
        idleTimeoutSeconds * 1000
      );
    };
    const callerSignal = init?.signal;
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort(callerSignal.reason);
      else callerSignal.addEventListener("abort", () => controller.abort(callerSignal.reason), { once: true });
    }

    armTimer();
    let response: Response;
    try {
      response = await fetchFn(input, { ...init, signal: controller.signal });
    } catch (e) {
      clearTimeout(timer);
      throw e;
    }
    if (!response.body) {
      clearTimeout(timer);
      return response;
    }

    const reader = response.body.getReader();
    const idleTrackedBody = new ReadableStream<Uint8Array>({
      async pull(streamController) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            clearTimeout(timer);
            streamController.close();
            return;
          }
          armTimer();
          streamController.enqueue(value);
        } catch (e) {
          clearTimeout(timer);
          streamController.error(e);
        }
      },
      cancel(reason) {
        clearTimeout(timer);
        return reader.cancel(reason);
      },
    });
    return new Response(idleTrackedBody, { status: response.status, statusText: response.statusText, headers: response.headers });
  }) as typeof fetch;
}

function adapterName(provider: ProviderConfig): string {
  return provider.adapter ?? provider._name ?? "provider";
}

/** Whether a reasoning level can reach this provider at all. Only the OpenAI-compatible
 * request body carries one (see buildReasoningBody); the native Anthropic adapter and
 * providers without `supports.reasoning` have no path for it (see FUTURE-PLAN.md). */
export function canSendReasoning(provider: ProviderConfig | undefined): boolean {
  return Boolean(provider?.endpoint && provider.supports?.reasoning && adapterName(provider) !== "anthropic");
}

/** The one place the reasoning level for a submission is decided, for both modes.
 * `requested` is the user's explicit choice (--reasoning / MCP `reasoning`, then
 * submission.reasoning, then submission.default_reasoning). An explicit level the provider
 * cannot send is an error rather than being silently dropped. With nothing requested, the
 * level defaults to the provider's `default_reasoning`, else "medium" — but only when the
 * provider can send one; otherwise no reasoning is sent. Returns null for "no reasoning". */
export function resolveReasoning(requested: string | null | undefined, provider: ProviderConfig | undefined): string | null {
  if (requested) {
    if (requested === "none") return null;
    if (!canSendReasoning(provider)) {
      const name = provider?._name ?? "(none)";
      throw new Error(
        `Reasoning level '${requested}' was requested, but provider '${name}' cannot send a reasoning level ` +
        `(its supports.reasoning is not enabled). Use --reasoning none or remove submission.reasoning.`
      );
    }
    return requested;
  }
  if (!canSendReasoning(provider)) return null;
  const fallback = provider?.default_reasoning ?? "medium";
  return fallback === "none" ? null : fallback;
}

/** Mirrors openai-compatible.ts's old prepareRequest: some gateways expect a top-level
 * `reasoning_effort` string, others a `{ reasoning: { effort } }` object. */
function buildReasoningBody(provider: ProviderConfig, reasoning?: string | null): Record<string, unknown> {
  if (!reasoning || reasoning === "none" || !provider.supports?.reasoning) return {};
  return provider.settings?.reasoning_parameter === "reasoning_effort"
    ? { reasoning_effort: reasoning }
    : { reasoning: { effort: reasoning } };
}

/** Resolve a model id + mega-prompt ProviderConfig into whatever Mastra's `Agent({model})`
 * accepts: a real AI SDK LanguageModel when an explicit provider endpoint is configured
 * (used by both completion and agent mode, and by tests via the `fetch` seam), or the bare
 * model string when no endpoint is configured (left for Mastra's own model-string resolution). */
export function resolveProviderModel(
  model: string,
  provider: ProviderConfig | undefined,
  opts: ModelResolutionOptions = {}
): ResolvedModel {
  if (!provider?.endpoint) return model;

  const baseURL = endpointBase(provider.endpoint);
  const apiKey = provider.api_key_env ? process.env[provider.api_key_env] ?? "" : "";
  const name = adapterName(provider);
  const idleTimeoutSeconds = opts.idleTimeoutSeconds ?? 900;
  const transport = withIdleTimeout(opts.fetch ?? globalThis.fetch, idleTimeoutSeconds);

  if (name === "anthropic") {
    const headers: Record<string, string> = { ...(provider.headers ?? {}) };
    if (provider.anthropic_version) headers["anthropic-version"] = provider.anthropic_version;
    const anthropic = createAnthropic({ baseURL, apiKey: apiKey || undefined, headers, fetch: transport });
    return anthropic(model);
  }

  const usesCustomAuthHeader = Boolean(provider.auth_header && provider.auth_header !== "Authorization");
  const headers: Record<string, string> = { ...(provider.headers ?? {}) };
  if (usesCustomAuthHeader && apiKey) headers[provider.auth_header!] = apiKey;

  const openRouterProvider = name === "openrouter" && opts.request
    ? buildOpenRouterProviderOptions(provider, opts.request)
    : undefined;
  const extraBody: Record<string, unknown> = {
    ...buildReasoningBody(provider, opts.request?.reasoning),
    ...(openRouterProvider ? { provider: openRouterProvider } : {}),
  };

  const openaiCompatible = createOpenAICompatible({
    name,
    baseURL,
    apiKey: usesCustomAuthHeader ? undefined : (apiKey || undefined),
    headers,
    fetch: transport,
    transformRequestBody: Object.keys(extraBody).length ? (body) => ({ ...body, ...extraBody }) : undefined,
  });
  return openaiCompatible(model);
}
