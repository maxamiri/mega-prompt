# Changelog

All notable changes to Mega-Prompt are documented here.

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
