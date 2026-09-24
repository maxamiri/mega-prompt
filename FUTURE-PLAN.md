# Future plan

Known limits that are deliberately left in place because no current use needs
them. The priority provider is OpenRouter (OpenAI-compatible chat
completions); revisit an entry here when a configuration actually needs that
provider or feature.

## Reasoning effort beyond OpenAI-compatible gateways

Mega-Prompt sends reasoning effort only through the OpenAI-compatible request
body (`{"reasoning": {"effort": …}}`, or the flat `reasoning_effort` field
selected by `settings.reasoning_parameter`). A provider whose
`supports.reasoning` is `false` cannot receive a reasoning level: an explicit
`--reasoning` / `submission.reasoning` fails, and the default resolves to
`none`.

| Provider | Current | What enabling it would take |
|---|---|---|
| `anthropic` | `supports.reasoning: false` | Requests use the native Messages API adapter, which never sees the OpenAI-style body. Anthropic expects `thinking: {"type": "enabled", "budget_tokens": N}`, not an effort level, so this needs an effort-to-budget mapping and the AI SDK Anthropic provider options. |
| `google` | `supports.reasoning: false` | Uses Google's OpenAI-compatible endpoint, which documents `reasoning_effort`. Likely only needs `supports.reasoning: true` plus `settings.reasoning_parameter: "reasoning_effort"`; verify against a live request first. |
| `ollama` | `supports.reasoning: false` | Depends on the local model and Ollama version. Check what the installed Ollama accepts on its OpenAI-compatible endpoint before enabling. |
| `custom_openai_compatible` | `supports.reasoning: false` | The endpoint is unknown; users enable it per configuration once they know the gateway's field. |

## Mastra `modelSettings.reasoning`

Mastra's `modelSettings.reasoning` is documented as effective only with
LanguageModelV4 (AI SDK v7) providers. The installed AI SDK providers
(`@ai-sdk/openai-compatible` 1.0.x, `@ai-sdk/anthropic` 2.0.x) are older, and a
captured request body showed the setting has no effect, so Mega-Prompt does not
use it. Reconsider when upgrading to AI SDK v7; it may then replace the
provider-specific request-body code for some adapters.
