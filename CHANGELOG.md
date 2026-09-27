# Changelog

All notable changes to Mega-Prompt are documented here.

## [3.0.0] - Shared reasoning handling, output limits, and container support

Mastra-backed submission from 2.0.0 is kept, but reasoning effort is now
resolved and transmitted the same way in both modes, providers gain a
configurable output-token limit and OpenRouter upstream routing, and the CLI
ships a container image.

Two changes are breaking under [Semantic Versioning 2.0.0](https://semver.org/):
the default reasoning effort when nothing is requested moves from `high` to
`medium`, and an explicit reasoning level a provider cannot send is now an
error rather than being silently discarded. A config that relied on either
behavior should set `submission.reasoning` explicitly or drop the requested
level.

### Added

- `submission.max_output_tokens` (CLI `--max-output-tokens`, MCP
  `maxOutputTokens`), falling back to the provider's `default_max_tokens`,
  sent as `max_tokens` on every request in both modes.
- `submission.provider_routing`: OpenRouter routing fields (`order`,
  `allow_fallbacks`, `require_parameters`, `zdr`) passed through unchanged in
  both modes; a configured `order` skips the cheapest-upstream lookup.
- `completion.instructions`, and a default completion-mode system prompt that
  does not mention tools.
- `submission.show_reasoning`: stream reasoning deltas as `[model:reasoning]`
  lines.
- A `Dockerfile` for running the CLI in a container, documented in the README.
- `FUTURE-PLAN.md`, recording provider reasoning support that is deliberately
  not implemented yet.

### Changed

- Reasoning effort is decided in one place and sent identically in both
  modes. With nothing requested it defaults to `medium` (was `high`) when the
  provider can send a level, and to none otherwise. An explicit level the
  provider cannot send is now an error instead of being silently dropped.
- The bundle preamble emits only the guidance for the resolved mode: no tool
  sentences in completion mode, and the enabled tools by name in agent mode.
- Agent mode: a failing model writes a `_debug.txt` file and the remaining
  models still run; the submission fails only if every model fails.
- Inline (`submission.endpoint`) providers derive their model-list, ZDR, and
  upstream-routing lookup URLs from the configured endpoint instead of always
  using `openrouter.ai`.
- Agent tool entries with keys other than `enabled`, `require_approval`,
  `max_file_chars`, `timeout`, and `env` (for example `roots` or
  `allowed_commands`) are rejected when the config loads.

### Fixed

- Agent mode with reasoning `none` sent `{"reasoning": {"effort": "none"}}`
  and `require_parameters: true`; it now sends neither, like completion mode.
- A `glob` section whose pattern ended in a bare `**`, such as `dir/**`,
  matched nothing and produced an empty section. A trailing `**` now collects
  every file below that directory, so it behaves as `dir/**/*`. Patterns
  ending in anything else, including `**/*.md`, are unchanged.

### Removed

- Mastra `modelSettings.reasoning`, which had no effect with the installed AI
  SDK providers.

## [2.0.0] - Mastra-backed submission for both modes, streaming

Both `completion` and `agent` submission modes now run through Mastra, and
both stream.

### Added

- Completion mode now runs through the same Mastra-backed runner as agent
  mode (a tool-less, single-step run), instead of the original per-provider
  HTTP drivers — bringing all Mastra-supported providers within reach and
  giving completion mode the same ZDR-enforcement policy agent mode now also
  gets consistently.
- Native Anthropic Messages API support in Mastra model resolution
  (`src/model-resolution.ts`, via `@ai-sdk/anthropic`), alongside the
  existing OpenAI-compatible path (`@ai-sdk/openai-compatible`) used by
  OpenRouter, OpenAI, Google, Ollama, and generic OpenAI-compatible
  providers.
- Streaming generation in both modes (`agent.stream()`), with an idle-timeout
  transport wrapper that aborts only when the response goes quiet — not on
  total call duration — so a multi-minute generation survives as long as the
  provider keeps sending chunks.
- Live token output in the CLI, labeled per model.
- MCP `notifications/progress` heartbeats during a `tools/call` submission
  when the request supplies the standard `_meta.progressToken`.
- A metadata sidecar (`_agent.json`) and reasoning-trace file (`_think.txt`,
  when present) for completion-mode responses too, matching agent mode's
  existing output-file conventions.

### Changed

- `request_timeout` is now an idle timeout (resets per response chunk), not a
  total-call deadline — a user-visible behavior change from the original
  agent-mode migration.
- Agent mode now applies the same ZDR-enforcement policy (`enforce_zdr`,
  `--no-zdr`) completion mode already applied; previously it ignored it.
- Agent mode's provider resolution no longer requires a populated
  `providers.json` for inline (`api_key_env`/`endpoint`) submission configs.

### Removed

- The per-provider HTTP generation drivers (`submitToApi` and each adapter's
  `prepareRequest`/`parseResponse`) — provider adapters now cover only model
  listing, ZDR-eligible-model lookup, and OpenRouter upstream routing.
- The 2-attempt retry-on-5xx/429 loop those drivers had; a failed generation
  now surfaces immediately with a saved debug file.
- `docs/FEATURE.md`. `README.md` is now the single, canonical feature
  reference; the config, section, submission, agent, and provider tables it
  carried have moved there.

## [1.0.0] - Initial release

Mega-Prompt is a Bun/TypeScript tool for declarative context assembly and
optional LLM submission.

### Added

- JSON-configured prompt assembly from files, directories, globs, converted
  documents, and command output.
- Ordered sections with default, include, and exclude controls.
- Optional known-context blocks and section-role metadata.
- Regex-based cleanup and redaction of assembled prompt content.
- Inspectable prompt bundles saved before model submission.
- Provider adapters for OpenRouter, OpenAI-compatible providers, and
  Anthropic-compatible requests.
- Model discovery, selection, reasoning controls, context checks, retries,
  zero-data-retention checks, and token/cost reporting.
- Command-line and MCP server interfaces, including `mega` and `mega_return`.
- Optional Pandoc-backed document conversion with raw-text fallback support.
- Offline unit and integration tests with mocked provider, filesystem, prompt,
  and process boundaries.
