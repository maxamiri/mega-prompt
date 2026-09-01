# Changelog

All notable changes to Mega-Prompt are documented here.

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
