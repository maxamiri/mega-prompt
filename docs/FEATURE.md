# mega-prompt feature reference

> This document is the authoritative feature list for the `mega-prompt` tool.
> It describes what the tool does, what it supports, and how it works internally.
> It documents the Bun + TypeScript implementation in this repository.

## 1. Purpose

`mega-prompt` is a Bun and TypeScript tool for RAG-like context assembly. It
collects the context required for a task into the first prompt sent to an LLM.
It can save the prompt for inspection, load it into a coding agent, or submit
it to a local or hosted model. The CLI has no runtime package dependencies.

The context selection is reusable. An engineer or an external coding agent can
create the JSON configuration once, store it with the project, and run it again
as matching files change. A project may keep separate configurations for each
package, review, refactoring task, or research question.

The same interface supports model offloading. A local agent can inspect the
repository, create or reuse a configuration, call a stronger hosted model for a
plan or review, and consume the result locally. `mega-prompt` assembles and
submits the request; the surrounding agent decides when to use it and what to do
with the response.

A JSON config declares:

- the **main prompt** (instructions and output requirements);
- the **sections** to bundle (files, directories, glob patterns, command
  output, or converted documents);
- optional **sanitisation** rules;
- optional **submission** settings.

The approach is RAG-like because it gathers evidence from heterogeneous
sources before a generative-model request. A `command` section can invoke a
local application or helper that retrieves data from a database, API,
repository, or other system. It is not conventional vector-based RAG:
`mega-prompt` does not provide an embedding index, semantic top-k ranking, or
adaptive retrieval loop. Source selection is explicit, declarative, and
inspectable.

Input paths and command working directories are resolved **relative to the
config file's directory**, so a config is portable across checkouts and
machines. Relative `output_dir` values are instead resolved from the process's
current working directory.

## 2. Supported gateways (providers)

Provider definitions live in `providers.json`, a separate file that the tool
reads at runtime. Each entry selects a provider adapter and supplies its
endpoints, credentials, capabilities, and settings. Adapters own provider-
specific request/response behavior.

| Provider | Endpoint | Auth env var | Key capabilities |
|---|---|---|---|
| **OpenRouter** | `https://openrouter.ai/api/v1/chat/completions` | `OPENROUTER_API_KEY` | reasoning, ZDR, provider routing, context-length checks, model sorting (intelligence / price) |
| **OpenAI** | `https://api.openai.com/v1/chat/completions` | `OPENAI_API_KEY` | reasoning, model listing |
| **Anthropic** | `https://api.anthropic.com/v1/messages` | `ANTHROPIC_API_KEY` | `x-api-key` auth, Messages API content blocks, `max_tokens` required |
| **Google** | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | `GOOGLE_API_KEY` | OpenAI-compatible mode, no model listing |
| **Ollama** | `http://localhost:11434/v1/chat/completions` | `null` (local, no key) | local models, model listing |
| **custom_openai_compatible** | user-supplied | `LLM_API_KEY` | template for any OpenAI-compatible endpoint |

The tool normalises responses across providers:
- **OpenAI-compatible** responses use `choices[0].message.content` (+ `reasoning_content` / `reasoning` when present).
- **Anthropic Messages** responses use a top-level `content` list of typed blocks (`text` / `thinking`), which the tool flattens into `content` and `reasoning_content` respectively.

## 3. CLI surface

| Flag | Description |
|---|---|
| `--config, -c` | Path to the JSON config (required, except with `--show-models` or `--bundle`) |
| `--dry-run` | Assemble + save the prompt only; no submission |
| `--include` | Comma-separated section tags to include (overrides defaults) |
| `--exclude` | Comma-separated section tags to exclude |
| `--provider` | Override the config's provider (e.g. `--provider openai`) |
| `--models` | Comma-separated model IDs (overrides config) |
| `--reasoning` | Override reasoning level: `none` / `low` / `medium` / `high` |
| `--no-zdr` | Disable Zero Data Retention enforcement (OpenRouter) |
| `--show-models` | Fetch and display models from the active provider |
| `--sort` | Sort order for `--show-models`: `intelligence` (default), `price`, `alphabetical` |
| `--list-sections` | Display the config's sections with defaults and impacts |
| `--provider-file` | Custom path to `providers.json` |
| `--bundle` | Submit a pre-assembled prompt file instead of building one from sections |
| `--known PATH` | Enable the `<known>` block with `PATH` as its body, overriding `known.path`/`known.items` |
| `--no-known` | Disable the `<known>` block even if the config enables it |

### Agent interfaces

The repository includes two agent integrations:

- The `mega` skill runs the CLI with `--dry-run` and loads the saved bundle
  into the active coding agent. It does not submit to another provider.
- The MCP server exposes `mega` and `mega_return`. Both can assemble and submit;
  `mega_return` also returns the model response to the calling agent.

An external agent may create or update a configuration before using either
interface. Context discovery is not built into `mega-prompt` itself.

## 4. Config structure

Every config has these top-level fields:

| Field | Required | Description |
|---|---|---|
| `name` | yes | Human-readable label |
| `main_prompt` | yes | Core instructions + output contract for the LLM |
| `sections` | yes | Ordered list of data sections to bundle |
| `sanitization` | no | Regex redactions (pattern → replacement) |
| `max_file_chars` | no | Per-file character cap (default 200k) |
| `inject_section_roles` | no | Prepend a `[SECTIONS]` block listing each section + its impact |
| `output_dir` | no | Where to save the prompt/reply files (default: `output`) |
| `submission` | no | Submission settings referencing a provider (omit = assembly only) |
| `converters` | no | Command templates for custom document converters |
| `known` | no | Already-settled context the recipient should not re-litigate (see §6) |

### Section types

| Type | Description | Required fields |
|---|---|---|
| `single` | One file | `path` |
| `files` | All top-level files in a directory; optional `extensions` and `exclude` basename filters | `path` |
| `glob` | Arbitrary glob pattern (recursive, e.g. `src/**/*.py`) | `path` |
| `command` | Run a subprocess, inject its stdout (CWD = config dir); can invoke a local source adapter | `command` (list of strings) |

Every `single`/`files`/`glob` section may also carry a `convert` block to
transcode its input file(s) to another format before injection (e.g. LaTeX →
Markdown via the built-in `pandoc`/`pandac` engine, which preserves math as
`$…$`/`$$…$$` and tables as pipe tables). `convert` fields: `engine`, `from`
(inferred from extension if omitted), `to` (default `markdown`), `args`,
`fallback` (`error` | `raw`), `timeout`, `env`. Custom engines are added via the
top-level `converters` registry (command templates with `{input}`, `{from}`,
`{to}`, `{args}` tokens).

Every section also supports:
- `tag` — unique identifier (used by `--include`/`--exclude` and as the XML wrapper)
- `impact` — a free-text description of the section's role
- `default` — whether it is included by default (default: `true`)
- `max_file_chars` — per-section override of the global character cap
- `timeout` / `env` — for `command` sections and `convert` blocks

### `submission` block

| Key | Description |
|---|---|
| `provider` | Name of a provider in `providers.json` |
| `models` | Array of model IDs; omit for interactive selection |
| `reasoning` | `none` / `low` / `medium` / `high` (default: `high`) |
| `interactive` | Allow interactive model selection when no models configured |
| `enforce_zdr` | Require Zero Data Retention endpoints (OpenRouter) |

### Model resolution

1. `--models` (CLI) overrides everything.
2. Else `submission.models` (or legacy `default_models`).
3. Else interactive selection (TTY only).
Model IDs are **fuzzy-matched** against the provider's live model list so partial names resolve to full IDs.

## 5. Sanitisation

`mega-prompt` applies ordered regex redactions to the fully assembled prompt before it
is saved or submitted. Each rule has a `pattern`, a `replacement`, and optional
`flags` (`IGNORECASE`, `DOTALL`, `MULTILINE`). This is used to strip
confidential identifiers (site names, internal codenames, file-system paths)
before the prompt leaves the machine.

## 6. The `known` block

Sections carry the material; `known` carries **context about it that the material
does not state**. It is injected as its own `<known>` block and is otherwise
unopinionated — the tool contributes no wording of its own, so what the block
asserts and how the recipient is told to treat it are entirely properties of the
config.

Typical uses:

- Facts the source tree omits — an ADR, a deprecation timeline, an ownership
  boundary, a constraint imposed from outside the repo.
- Deliberate decisions a fresh reviewer would otherwise flag as defects
  (an unbounded retry loop, a module left untyped on purpose).
- Accepted limitations and already-adjudicated findings, when the same prompt is
  run repeatedly over evolving material and each pass starts with no memory of
  the last.

```json
"known": {
  "enabled": true,
  "path": "docs/known_context.md",
  "items": ["The client's retry loop is intentionally unbounded; see ADR-014."],
  "position": "top",
  "tag": "known",
  "preamble": "Context on this codebase the source tree does not state. Take it as given.",
  "instruction": "Do not raise these as findings. ..."
}
```

`path` and `items` combine; either alone is sufficient, and the block is skipped
when neither is present or when `enabled` is not `true`. `path` resolves relative
to the config directory and degrades to a warning block when missing, like a
`single` section. `preamble` and `instruction` are optional text placed before and
after the body — there are no built-in defaults, deliberately, so a config cannot
inherit framing it did not choose.

`position` places the block after `main_prompt` (`"top"`, default) or after the
last section (`"bottom"`, for recency in very large bundles). `tag` renames the
XML wrapper (default `known`).

| Flag | Effect |
|---|---|
| `--known PATH` | Enable the block with `PATH` as its body, overriding `known.path`/`known.items` |
| `--no-known` | Disable the block even if the config enables it |

Two things worth writing into your `instruction`, when the block asserts
positions rather than plain facts: let the recipient contest an entry **if it has
evidence the note does not address**, and say the list constrains nothing outside
the points it names. Without that, the block reads as a blanket gag and
suppresses genuine findings.

Re-run with `--no-known` periodically. The block is only as good as its last
update, and a stale entry is worse than a missing one: it hides something that
has since become real.

## 7. Environment handling

The tool loads the first `.env` file found in the **config file's directory**
or the **current working directory**. Existing process variables take
precedence. API keys may therefore be stored beside a configuration or exported
by the calling process. `.env.example` lists the supported keys.

## 8. Internal logic (assembly pipeline)

1. Load the JSON config; record `_config_dir` (the config file's directory).
2. Load the first `.env` found beside the config or in the current working
   directory. Existing process variables take precedence. JSON parsing has
   already occurred, so JSON values cannot refer to variables from `.env`.
3. Resolve the included tag set: explicit `--include` overrides; otherwise the
   `default: true` sections; `--exclude` subtracts from that set.
4. Build the RAG-like context assembly prompt:
   - `main_prompt` first.
   - The `<known>` block, when enabled and `position` is `top` (the default).
   - Optionally a `[SECTIONS]` role-injection block.
   - Each included section wrapped as `<tag> ... </tag>`:
     - `single` → reads one file
     - `files` → reads top-level dir files matching extensions (minus `exclude`)
     - `glob` → recursive glob
     - `command` → runs a subprocess or local source adapter, captures stdout
     - A `convert` block on `single`/`files`/`glob` runs the configured engine
       (e.g. `pandac`) on the input file(s) and injects the converted output.
   - The `<known>` block last, when enabled and `position` is `bottom`.
   - Per-file truncation at `max_file_chars` with an explicit omission note.
5. Apply sanitisation rules in order.
6. Save the prompt to `mega-prompt-{timestamp}.txt`.

### Submission pipeline

1. Resolve the provider from `providers.json` (or a custom `--provider-file`).
2. Verify the required API key is present.
3. Resolve model IDs (CLI / config / interactive).
4. For each model, in parallel:
   - check the **context limit** (provider supports `context_length`) and warn/ask before over-length submission;
   - enforce **ZDR** when configured (OpenRouter), asking before submitting without it;
   - pick the **cheapest healthy sub-provider** (OpenRouter
     `provider_routing`), falling back to the cheapest listed endpoint when none
     meets the health threshold;
   - POST the prompt; **retry once** on transient failure;
   - parse the response across provider formats;
   - save `mega-reply-{model}-{reasoning}-{timestamp}.txt` and, if present,
     `mega-reply-..._think.txt` (reasoning trace).

### Error handling & retry

The submission layer guards against the "HTTP 200 with an empty body" failure
mode (observed with OpenRouter when the upstream model yields nothing): an
empty/whitespace body is treated as a transient failure and **retried exactly
once**. Network errors, HTTP 5xx, HTTP 429, and JSON-parse errors are also
retried once. Permanent 4xx errors (auth, unknown model) are **not** retried.
Failures that occur while making or parsing an API request are written to a
`{base_name}_debug.txt` file for inspection. Preflight failures such as missing
credentials, invalid providers, absent models, or rejected context/ZDR checks
are reported without creating a debug file.

## 9. Smoke-test configs included

| Config | Task | Provider | Submission |
|---|---|---|---|
| `test/openrouter.json` | Minimal provider smoke test | OpenRouter | yes |
| `test/openai.json` | Minimal provider smoke test | OpenAI | yes |
| `test/anthropic.json` | Minimal provider smoke test | Anthropic | yes |
| `test/google.json` | Minimal provider smoke test | Google | yes |

The `command` section type enables dynamic content. The bundled helper
`helpers/bib_summaries.ts` turns a `.bib` index + sibling `.txt` summaries into
`<paper id="key">` blocks for literature-aware paper review. It extracts the
citation keys directly and has no package dependency.

## 10. Output files

- `mega-prompt-{timestamp}.txt` — the assembled prompt (always saved).
- `mega-reply-{model}-{reasoning}-{timestamp}.txt` — the LLM response.
- `mega-reply-{model}-{reasoning}-{timestamp}_think.txt` — reasoning trace.
- `mega-reply-{model}-..._debug.txt` — raw failing response (on error).

## 11. Extensibility

- **Providers**: add an entry to `providers.json` (or a custom file via
  `--provider-file`); no code change needed.
- **Section types**: the four built-ins cover most needs; `command` sections
  can shell out to any script, so new data sources (DB dumps, API pulls) are
  just helper scripts.
- **Helpers**: standalone executables invoked via `command` sections; stdout is
  captured on success. Successful-command stderr is discarded; failed-command
  stderr is included in the generated error block.

## 12. Limitations

- `mega-prompt` does not semantically discover or rank context. A person or
  external agent must create and maintain the configuration. Command sections
  can delegate retrieval to local applications, but those applications and
  their credentials remain outside the tool's control.
- Command sections and converters run local processes without a sandbox. Review
  unfamiliar configurations before execution, especially when they access
  external systems or return sensitive data.
- Token savings are not automatic. An over-inclusive bundle may use more input
  than agent-led discovery.
- No streaming of API responses (the full reply is buffered then saved).
- Sanitisation is regex-only; context-dependent redactions need a custom helper.
- No multi-turn / conversation support (single user-message prompts only).
