# mega-prompt

`mega-prompt` performs RAG-like context assembly for LLMs. It builds a
self-contained first prompt from a JSON configuration and can send that bundle
to one or more models.

This avoids asking the target model to search for the same files on every run.
The configuration can be written by an engineer or created once by a coding
agent. Each later run reads the current files, so the task and context selection
remain reusable as the project changes.

The JSON config defines:

- the instructions for the LLM;
- the files, directories, glob patterns, converted documents, and command
  output to include;
- optional cleanup/redaction rules;
- the provider and models to submit to.

Submission has two modes, both run through [Mastra](https://mastra.ai/): a
`completion` mode (the default) that sends the bundle and returns the model's
reply, and an `agent` mode that additionally gives the model `read`, `bash`,
`edit`, and `write` tools so it can act on the repository — inspecting files
beyond the bundle, running commands, and making edits — before returning.
Tool calling is opt-in per tool and gated by approval by default; see
[Sending a bundle to an LLM](#sending-a-bundle-to-an-llm).

`mega-prompt` builds on a few external projects rather than reimplementing
their concerns: [Mastra](https://mastra.ai/) supplies the agent loop, tool
orchestration, and streaming for both submission modes; [Vercel's AI
SDK](https://ai-sdk.dev/) (`@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`)
supplies the model connections Mastra runs — the native Anthropic Messages API
and an OpenAI-compatible client covering OpenRouter, OpenAI, Google, Ollama,
and custom endpoints; [Zod](https://zod.dev/) defines and validates the
agent-mode tool schemas; and [Bun](https://bun.sh/) is the runtime, package
manager, test runner, and bundler. Optional document conversion shells out to
[Pandoc](https://pandoc.org/) when a `convert` block requests it (see
[Optional document conversion](#optional-document-conversion)) — everything
else in the assembly pipeline is plain TypeScript with no dependency.

Command sections can invoke local applications or helper programs that fetch
additional context from databases, APIs, repositories, or other systems. This
is RAG-like rather than conventional vector-based RAG: source selection is
explicit and reproducible, and `mega-prompt` has no built-in embedding index,
semantic ranking, or vector search.

Whenever assembly succeeds, the bundle is saved to disk before submission,
making it possible to inspect exactly what was sent. Use `--dry-run` to
assemble the bundle without making an API request.

## Paper

The paper describing and evaluating `mega-prompt` is on arXiv:
[Mega-Prompt: Declarative Context Assembly](https://arxiv.org/abs/2612.08599)
(arXiv:2612.08599).

```bibtex
@misc{amiri2026megaprompt,
  title         = {Mega-Prompt: Declarative Context Assembly},
  author        = {Amiri, Max and Eyers, David},
  year          = {2026},
  eprint        = {2612.08599},
  archivePrefix = {arXiv},
  primaryClass  = {cs.SE},
  url           = {https://arxiv.org/abs/2612.08599}
}
```

## Common uses

- Bundle one package, its tests, and its documentation for explanation,
  refactoring, or bug diagnosis.
- Bundle a manuscript, research plan, summaries, scripts, claims, and logs for
  repeated review.
- Keep several configurations in one project for different questions over the
  same files.
- Let a local coding agent prepare the context, request a plan or review from a
  stronger hosted model, and then carry out the work locally.

The last workflow can be automated through MCP. A local or low-cost model may
create or reuse the JSON file, call `mega_return`, consume the hosted model's
response, and continue its edit-and-test loop. This moves repository discovery
away from the expensive model. Reusing the configuration also avoids paying the
same discovery cost on later runs.

## Quickstart

```bash
bun install

# Put API keys in .env, or export them in the shell.
cp .env.example .env

# Assemble and save a prompt without submitting it.
bun run src/cli.ts --config my-prompt.json --dry-run

# Assemble and submit it using the provider and models in the config.
bun run src/cli.ts --config my-prompt.json
```

Environment variables already present in the shell take precedence over values
loaded from `.env`. The tool looks for `.env` beside the config file and then
in the current working directory.

To run it in Docker instead of installing Bun, build the image once and mount
the repository that holds the config (details in
[Running in a container](#running-in-a-container)):

```bash
docker build -t mega-prompt /path/to/mega-prompt
docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD:/repo" \
  -e OPENROUTER_API_KEY mega-prompt --config /repo/my-prompt.json --dry-run
```

## Architecture

Mega-Prompt has two layers. The assembly layer reads a configuration, resolves
paths relative to the configuration directory, collects ordered sections,
optionally converts or executes them, applies final sanitization, and returns a
single prompt string. The CLI and MCP layer saves that string as an inspectable
bundle before optionally submitting it to a provider.

The main implementation is organized as follows:

- `src/mega-prompt.ts` contains configuration types, file/glob/command
  sections, conversion, known-context blocks, sanitization, and
  `assemblePrompt`.
- `src/cli.ts` provides the command-line interface and writes prompt bundles.
- `src/submit.ts` and `src/interactive.ts` handle provider loading, model
  selection, ZDR/context-window checks, usage reporting, and dispatch into the
  shared Mastra runner for both completion and agent mode.
- `src/agent.ts` provides the shared Mastra runner (used by both submission
  modes — with tools for agent mode, without for completion mode) and a
  guarded registry of pi-compatible `read`, `bash`, `edit`, and `write` tools.
- `src/model-resolution.ts` resolves a `providers.json` entry into a real AI
  SDK model Mastra can run — Anthropic-native or OpenAI-compatible, with an
  injectable `fetch` and the idle-timeout wrapper used for streaming. It is
  also the single place the reasoning level is decided (`resolveReasoning`)
  and written into the request, for both modes.
- `src/providers/` contains the provider-adapter interface used for model
  listing, ZDR-eligible-model lookup, and OpenRouter upstream routing (not
  generation, which goes through `model-resolution.ts`) across OpenRouter,
  OpenAI-compatible, and Anthropic implementations. Provider names and
  adapter names are resolved case-insensitively; unknown adapters fall back to
  the OpenAI-compatible implementation.
- `src/mcp.ts` exposes `mega` and `mega_return` through an MCP stdio server,
  while `helpers/` contains optional conversion and command helpers.
- `Dockerfile` packages the CLI (and the MCP server) for running in a
  container; see [Running in a container](#running-in-a-container).

The public library surface is emitted by `tsc` into `dist/` with JavaScript and
declaration files. The package exposes `mega-prompt` and `mega-prompt-mcp`
executables through the `bin` entries in `package.json`. Runtime dependencies
are `@mastra/core`, `@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`, and
`zod`; Bun supplies the runtime, HTTP client, and process execution APIs.

The test suite is offline by default and uses mocked HTTP, filesystem, prompt,
and process boundaries. Provider smoke-test configurations under `test/` are
separate and may contact external services. Run `bun test` and `bun run build`
after implementation changes.

The security boundary is important: `command` sections and document
converters execute local processes with the configuration directory as their
working directory. They are not sandboxed. Sanitization applies to captured
output, not to side effects performed by those processes, so configurations
must be reviewed before execution.

## MCP (Model Context Protocol) server

`mega-prompt` includes an MCP server that exposes prompt assembly and submission
to MCP-compatible clients such as OpenCode, Cursor, and Continue. A local agent
can therefore send a complete first prompt to a hosted model and receive the
result without a manual hand-off.

### Installing as an MCP server

Add the server to your MCP client's configuration:

```json
{
  "mcpServers": {
    "mega-prompt": {
      "command": "bun",
      "args": ["run", "/path/to/mega-prompt/src/mcp.ts"]
    }
  }
}
```

Or if installed globally via npm:

```json
{
  "mcpServers": {
    "mega-prompt": {
      "command": "mega-prompt-mcp"
    }
  }
}
```

### MCP Tools

The server exposes two tools:

| Tool | Description |
|------|-------------|
| `mega` | Assembles a prompt bundle from a config, submits it to the LLM, and returns the **bundle file path** (and list of output files). |
| `mega_return` | Performs the same work as `mega` and also returns the **LLM response content directly**. |

Both tools accept the same arguments:

| Argument | Type | Required | Description |
|----------|------|----------|-------------|
| `config` | string | Yes | Path to the mega-prompt JSON config file |
| `include` | string | No | Comma-separated section tags to include (overrides defaults) |
| `exclude` | string | No | Comma-separated section tags to exclude |
| `provider` | string | No | Override the configured provider name |
| `models` | string or string[] | No | Model IDs to submit to, as a comma-separated string or array |
| `reasoning` | string | No | Reasoning level: `none`, `low`, `medium`, `high` |
| `noZdr` | boolean | No | Disable Zero Data Retention enforcement |
| `maxOutputTokens` | integer | No | Output-token limit per request (overrides `submission.max_output_tokens`) |
| `mode` | string | No | `completion` (default) or `agent` |
| `dryRun` | boolean | No | Assemble and save bundle only, do not submit to LLM |
| `outputDir` | string | No | Override output directory for bundle and responses |
| `known` | string | No | Enable the `<known>` block with this path as its body, overriding the config |
| `noKnown` | boolean | No | Disable the `<known>` block even if the config enables it |

Since a submission call can run for several minutes, a `tools/call` request
that includes the standard MCP `_meta.progressToken` field receives
`notifications/progress` heartbeats on stdout while generation is in
progress (throttled to roughly once per second or every ~500 characters
streamed), so a client watching the call sees it's still alive before the
final response arrives. A request without `_meta.progressToken` behaves as
before — a single blocking call with no intermediate notifications.

### Example: Using mega via MCP

```jsonc
// Call the mega tool
{
  "name": "mega",
  "arguments": {
    "config": "/home/user/my-project/review.json",
    "include": "source,docs",
    "provider": "openrouter",
    "models": ["anthropic/claude-3.5-sonnet"],
    "dryRun": false
  }
}

// Response from mega:
{
  "success": true,
  "bundlePath": "/home/user/my-project/output/mega-prompt-2026-08-22T12-34-56-000Z-a1b2c3d4.txt",
  "outputFiles": [
    "/home/user/my-project/output/mega-prompt-2026-08-22T12-34-56-000Z-a1b2c3d4.txt",
    "/home/user/my-project/output/mega-reply-anthropic-claude-3.5-sonnet-high-2026-08-22T12-34-56-000Z-a1b2c3d4.txt"
  ],
  "responseFiles": [
    "/home/user/my-project/output/mega-reply-anthropic-claude-3.5-sonnet-high-2026-08-22T12-34-56-000Z-a1b2c3d4.txt"
  ]
}
```

### Example: Using mega_return via MCP

```jsonc
// Call the mega_return tool
{
  "name": "mega_return",
  "arguments": {
    "config": "/home/user/my-project/review.json",
    "dryRun": false
  }
}

// Response from mega_return:
{
  "success": true,
  "bundlePath": "/home/user/my-project/output/mega-prompt-2026-08-22T12-34-56-000Z-a1b2c3d4.txt",
  "outputFiles": [
    "/home/user/my-project/output/mega-prompt-2026-08-22T12-34-56-000Z-a1b2c3d4.txt",
    "/home/user/my-project/output/mega-reply-model-high-2026-08-22T12-34-56-000Z-a1b2c3d4.txt"
  ],
  "responseFiles": [
    "/home/user/my-project/output/mega-reply-model-high-2026-08-22T12-34-56-000Z-a1b2c3d4.txt"
  ],
  "content": "Here is my review of your project...\n\n## Issues Found\n1. ..."
}
```

### Programmatic Usage (TypeScript)

```typescript
import { runMegaCLI, runMegaReturnCLI, MegaPromptMCPServer } from "./src/mcp.js";

// Direct function calls
const result = await runMegaCLI({
  config: "./my-config.json",
  dryRun: true,
});

// Or use the MCP server directly
const server = new MegaPromptMCPServer();
const response = await server.handleRequest({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: {
    name: "mega_return",
    arguments: { config: "./my-config.json" }
  }
});
```

### Dry-run mode

Set `"dryRun": true` to assemble the bundle without submitting to any LLM. Both tools will return the bundle file path. This is useful for inspection or when you only need the assembled prompt.

## Config reference

Every configuration is a single JSON object with these top-level fields:

| Field | Required | Description |
|---|---|---|
| `name` | yes | Human-readable label for the configuration. |
| `main_prompt` | yes | The instructions and output contract for the recipient. |
| `sections` | yes | Ordered list of context sections to bundle. |
| `output_instruction` | no | Task-specific output requirement appended to the `[BUNDLE INSTRUCTIONS]` preamble. |
| `sanitization` | no | Ordered regex redactions applied to the finished bundle. |
| `max_file_chars` | no | Global per-file character cap (default 200,000). |
| `inject_section_roles` | no | Prepend a `[SECTIONS]` block listing each section and its `impact`. |
| `output_dir` | no | Where bundles and replies are written (default `output`). |
| `submission` | no | Submission settings; omit for assembly only. |
| `agent` | no | Agent-mode instructions, step budget, and tool permissions. |
| `completion` | no | Completion-mode settings; see [The `completion` block](#the-completion-block). |
| `converters` | no | Custom document-converter command templates. |
| `known` | no | Already-settled context the recipient should not re-litigate. |

Input paths and command working directories resolve relative to the **config
file's directory**, so a configuration stays portable across checkouts and
machines. A relative `output_dir` resolves from the process's current working
directory instead.

### Fields shared by every section

Beyond the per-type fields in [Section types](#section-types), each entry in
`sections` accepts:

| Field | Description |
|---|---|
| `tag` | Unique identifier; used by `--include`/`--exclude` and as the XML wrapper name. |
| `impact` | Free-text description of the section's role, shown by `--list-sections`. |
| `default` | Whether the section is included when no `--include` is given (default `true`). |
| `max_file_chars` | Per-section override of the global character cap. |
| `timeout` | Seconds allowed for a `command` section or a `convert` block (default 120). |
| `env` | Extra environment variables for a `command` section or `convert` block. |
| `convert` | Transcode `single`/`files`/`glob` inputs before injection (see below). |

A `convert` block accepts `engine`, `from` (inferred from the file extension
when omitted), `to` (default `markdown`), `args`, `fallback` (`error` or
`raw`), `timeout`, and `env`.

### The `submission` block

| Key | Description |
|---|---|
| `mode` | `completion` (default) or `agent`. |
| `provider` | Name of an entry in `providers.json`. |
| `models` | Model IDs to submit to. In completion mode on an interactive TTY, omit this to open model selection; agent mode requires at least one model. |
| `reasoning` | `none`, `low`, `medium`, or `high`. Defaults to `medium` when the provider supports reasoning, otherwise `none`; see [Reasoning effort](#reasoning-effort). |
| `interactive` | Allow interactive model selection when `models` is absent. |
| `enforce_zdr` | Require zero-data-retention endpoints; defaults to the provider's setting. |
| `provider_routing` | OpenRouter routing fields (`order`, `allow_fallbacks`, `require_parameters`, `zdr`) sent unchanged as the request's `provider` object in both modes; see [Provider routing](#provider-routing). |
| `min_provider_uptime` | Minimum OpenRouter upstream uptime, in percent (default 90). |
| `request_timeout` | Idle timeout in seconds (default 900); see [Sending a bundle to an LLM](#sending-a-bundle-to-an-llm). |
| `max_output_tokens` | Output-token limit sent as `max_tokens` on every request, in both modes. Falls back to the provider's `default_max_tokens`; when neither is set, no limit is sent. |
| `show_reasoning` | Stream reasoning deltas to the terminal as `[model:reasoning]` lines alongside the answer (default `false`). |
| `default_models` / `default_reasoning` | Fallbacks used when `models` / `reasoning` are absent. |
| `api_key_env` / `endpoint` / `models_endpoint` | Inline provider settings, usable without a `providers.json` entry. |

Model IDs resolve in this order: `--models` on the command line, then
`submission.models` (or `default_models`), then interactive selection on a TTY.
IDs are fuzzy-matched against the provider's live model list, so a partial name
resolves to a full ID.

### The `agent` block

Used when `submission.mode` is `agent`:

| Key | Description |
|---|---|
| `instructions` | System prompt for agent mode, replacing the default opening ("Complete the user's task using the available file and command tools…"). Mega-Prompt's file-path guidance is still appended after it whenever a file tool is enabled. |
| `max_steps` | Maximum agent steps before the run stops (default 100). |
| `tools` | Per-tool settings for `read`, `bash`, `edit`, and `write`. |

Each tool entry accepts `enabled`, `require_approval`, and the `max_file_chars`,
`timeout`, and `env` limits that apply to it. Which limit applies to which tool
is fixed, and the others are read and ignored rather than honoured:

| Tool | `enabled` | `require_approval` | `max_file_chars` | `timeout` | `env` |
|------|-----------|--------------------|------------------|-----------|-------|
| `read` | yes | ignored (read is never gated) | yes (default 200,000) | ignored | ignored |
| `bash` | yes | yes | yes (default 100,000) | yes (default 120s) | yes |
| `edit` | yes | yes | ignored | ignored | ignored |
| `write` | yes | yes | ignored | ignored | ignored |

`read` and `write` are synchronous file operations, so a timeout or an
environment override has nothing to apply to; `edit` and `write` rewrite whole
files and are bounded by the filesystem rather than by a character cap. Any
other key, such as `roots`
or `allowed_commands`, is rejected when the config loads: enabled tools are not
restricted by path or command, and Mega-Prompt does not pretend otherwise. `read` is enabled by default; the
others are off until enabled and require approval unless `require_approval` is
set to `false`. See [Sending a bundle to an LLM](#sending-a-bundle-to-an-llm)
for the security implications.

### The `completion` block

Used when `submission.mode` is `completion` (the default):

| Key | Description |
|---|---|
| `instructions` | System prompt for completion mode, replacing the default ("Answer the user's request from the content provided in the prompt. Follow the task instructions and any requested output format."). |

Completion mode registers no tools, so neither its default system prompt nor
its bundle preamble mentions tools.

## How a prompt is built

The tool starts with `main_prompt`, adds a `[BUNDLE INSTRUCTIONS]` preamble,
then appends the selected sections in the order they appear in `sections`.
The preamble tells the recipient that the following text is a selected,
preassembled input snapshot, explains the `<tag>` and `<file path="...">`
wrappers, and gives guidance for the resolved mode only. In completion mode it
says that files cannot be changed in this run and asks for the task's output
format (unified diff syntax when requested) instead of a claim that files were
changed; it does not mention tools. In agent mode it names the enabled tools,
says to use `read` only for missing, truncated, or post-edit content, says not
to reread bundled files when `read` is off, and asks for the diff fallback when
neither `write` nor `edit` is on. Each section is wrapped in a
tag such as `<source>...</source>`. Paths are resolved relative to the JSON
config file.

```json
{
  "name": "Review a project",
  "main_prompt": "Review the supplied project and identify important issues.",
  "sections": [
    {
      "tag": "source",
      "type": "files",
      "path": "src",
      "extensions": [".ts"],
      "exclude": ["generated.ts"],
      "impact": "The project's TypeScript source"
    },
    {
      "tag": "status",
      "type": "command",
      "command": ["git", "status", "--short"],
      "impact": "Current working-tree changes"
    }
  ],
  "sanitization": [
    { "pattern": "sk-[A-Za-z0-9_-]+", "replacement": "[REDACTED]" }
  ],
  "output_dir": "output"
}
```

### Section types

| Type | Behavior |
|---|---|
| `single` | Includes one file from `path`. |
| `files` | Includes matching files directly inside `path`; supports `extensions` and `exclude`. |
| `glob` | Includes files matching a glob pattern in `path`; supports `*`, `?`, and recursive `**`. A trailing `**` means everything below the directory, so `dir/**` behaves as `dir/**/*` and collects files at any depth. |
| `command` | Runs the argument array as a subprocess and includes stdout; it can invoke a local application or source adapter. |

Commands run with the config directory as their working directory. Their
stdout is included in the bundle. A non-zero exit code becomes an error block
containing the command's stderr. Commands can be given a `timeout` and extra
environment variables through `env`; command timeouts default to 120 seconds.
Review command sections before running an unfamiliar configuration: they run
local programs without a sandbox and may access external systems or expose
their output to the target model.

All file sections support `max_file_chars`; the global default is 200,000
characters. A missing `single` input is represented as a warning block; failed
commands are represented as error blocks. Empty or unmatched directory/glob
sections contribute no file blocks.

## The `known` block

Sections carry the material. `known` carries context *about* it that the material
doesn't state — an ADR, a deprecation timeline, an intentional pattern a fresh
reviewer would flag as a bug, or positions already settled in an earlier pass.
It's injected as a `<known>` block and takes all its wording from the config, so
what the block asserts and how the recipient is told to treat it stay properties
of the config rather than of the tool.

```json
"known": {
  "enabled": true,
  "path": "docs/known_context.md",
  "items": ["The client's retry loop is intentionally unbounded; see ADR-014."],
  "preamble": "Context this repo does not state. Take it as given.",
  "instruction": "Do not raise these as findings."
}
```

| Key | Description |
|---|---|
| `enabled` | Off unless `true`; `--known` / `--no-known` override it |
| `path` | File whose content becomes the block body, resolved relative to the config |
| `items` | Inline bullets; combines with `path`, which is emitted first |
| `position` | `"top"` (after `main_prompt`, default) or `"bottom"` (after the last section) |
| `tag` | XML wrapper name (default `known`) |
| `preamble` / `instruction` | Text placed before / after the body. No built-in defaults |

The block is skipped entirely when `enabled` is not `true`, or when neither
`path` nor `items` supplies a body. A missing `path` file becomes a warning block,
like a missing `single` section. Sanitization applies to it as to everything else.

This matters most when one prompt is re-run over evolving material and each pass
starts with no memory of the last: without it, every pass re-reports what the
previous pass already settled.

When the block asserts *positions* rather than plain facts, write two things into
`instruction`: that the recipient may contest an entry if it has evidence the note
doesn't address, and that the list constrains nothing outside the points it names.
Otherwise it reads as a blanket gag and suppresses genuine findings. Re-run with
`--no-known` periodically — a stale entry is worse than a missing one, because it
hides something that has since become real.

## Cleanup and filtering

`sanitization` applies JavaScript regular-expression replacements to the
final assembled prompt. Rules always replace every match. Supported flag names
include `IGNORECASE`/`I`, `DOTALL`/`S`, and `MULTILINE`/`M`.

This is currently a redaction/cleanup stage, not a general per-file processing
pipeline. Section inclusion is controlled with `default`, `--include`, and
`--exclude`; a section is included by default unless `default` is explicitly
`false`. The `impact` value is shown by `--list-sections` and is included in
the optional `[SECTIONS]` metadata block when `inject_section_roles` is true.

## Optional document conversion

File-based sections can use `convert` to transform input before it is added to
the prompt. This is an optional convenience feature, not required for the core
prompt-bundling workflow.

Supported built-in engines are `pandoc` and `pandac`; custom command
templates can be declared under `converters`. A section-level `timeout` takes
precedence over `convert.timeout`; otherwise conversion defaults to 120
seconds. Environment variables are merged in the opposite direction:
`convert.env` overrides matching values in the section's `env`:

```json
{
  "tag": "document",
  "type": "single",
  "path": "paper.tex",
  "convert": {
    "engine": "pandoc",
    "from": "latex",
    "to": "markdown",
    "fallback": "raw"
  }
}
```

For example, a custom converter registry can be declared at the top level:

```json
{
  "converters": {
    "docx-to-markdown": [
      "pandoc", "{input}", "--from", "{from}", "--to", "{to}", "{args}"
    ]
  }
}
```

Converter command templates support `{input}`, `{from}`, `{to}`, and `{args}`.

See [`helpers/README.md`](helpers/README.md) for converter and helper
details.

## Sending a bundle to an LLM

Submission is optional. Add a `submission` block to the config:

```json
{
  "submission": {
    "mode": "completion",
    "provider": "openrouter",
    "models": ["some-model-id"],
    "reasoning": "none",
    "interactive": false
  }
}
```

Both `completion` and `agent` mode run through Mastra: completion mode runs a
Mastra agent with no tools registered (a single-step, one-shot generation),
and agent mode runs the same Mastra agent with the configured local tools
enabled. The default `mode` is `completion`. Set `mode` to `agent` to let the
agent use the configured local tools after the bundle has been assembled and
saved:

```json
{
  "submission": {
    "mode": "agent",
    "provider": "openrouter",
    "models": ["z-ai/glm-5.3-flash"],
    "reasoning": "medium",
    "interactive": false
  },
  "agent": {
    "instructions": "Inspect files before editing and run relevant tests after changes.",
    "max_steps": 20,
    "tools": {
      "read": { "enabled": true },
      "edit": { "enabled": true, "require_approval": true },
      "write": { "enabled": true, "require_approval": true },
      "bash": {
        "enabled": true,
        "require_approval": true
      }
    }
  }
}
```

Agent mode has no interactive model picker: it requires at least one model from
`submission.models`, `submission.default_models`, or `--models`, and refuses to
run with a second model while `edit`, `write`, or `bash` is enabled, since
concurrent agents could modify the same working tree. When `submission.provider`
resolves to a provider configuration, the model ID is sent to that provider's
endpoint exactly as written, with no prefix. The Mastra `provider/model` format
is required only when no provider configuration is resolved and Mastra has to
resolve the model itself.

The agent-mode tool contract follows pi: `read`, `bash`, `edit`, and `write`.
`read` is enabled by default; the other tools require explicit enablement and
require approval by default. As in pi, these tools are **not sandboxed**: once
a tool is enabled, it has full access to the filesystem and can run any bash
command with the full inherited environment — there is no root containment,
path restriction, or command allowlist. `require_approval` (the default for
`edit`, `write`, and `bash`) is the only gate: in an interactive terminal the
user is prompted to approve each mutating tool call, and in non-interactive
mode an approval-required tool returns a pending result instead of executing.
Only enable `write`/`edit`/`bash`, and only disable approval, for configs and
models you trust — see [`AGENTS.md`](AGENTS.md) and pi's sandbox extension if
you need OS-level containment instead.

Every file included in the assembled prompt is wrapped as `<file path="...">`,
where `path` is relative to the config directory — the same root the file
tools resolve against. The agent's instructions always tell the model to use
that path directly with `read`/`write`/`edit` rather than guessing a path or
searching the filesystem, even when `agent.instructions` is overridden in
config: the override replaces only the default opening sentence, and that
guidance is always appended after it.

If `models` is omitted in an interactive terminal, the tool can fetch and let
you choose from the provider's model list. In completion mode, multiple models
are submitted in parallel; agent mode runs them sequentially. `default_models`
can provide a fallback model list. Models and providers can also be
overridden from the command line.

### Provider routing

For OpenRouter, every request carries a `provider` object, and both modes build
it the same way. Mega-Prompt derives `zdr` from the ZDR decision,
`require_parameters: true` when a reasoning level is sent, and either an
`order` pinned to the cheapest healthy upstream (when `supports.provider_routing`
is on) or `sort: "price"` from `settings.routing: "cheapest-healthy"`. Fields
in `submission.provider_routing` are passed through unchanged and override the
derived ones. When it sets `order`, the cheapest-upstream lookup is skipped.

```json
"provider_routing": { "order": ["deepinfra"], "allow_fallbacks": false }
```

### Reasoning effort

The reasoning level is decided once per submission and sent the same way in
both modes. An explicit level comes from `--reasoning`, then
`submission.reasoning`, then `submission.default_reasoning`. With none of
those set, the level is the provider's `default_reasoning`, else `medium`, but
only when the provider can send one; otherwise no reasoning is sent.

A provider can send a reasoning level when its `supports.reasoning` is `true`
and it uses the OpenAI-compatible request path (OpenRouter and OpenAI in
[`providers.json`](providers.json)). The level goes out as
`{"reasoning": {"effort": "<level>"}}`, or as a flat `"reasoning_effort"`
field when the provider sets `settings.reasoning_parameter: "reasoning_effort"`.
Asking explicitly for a level the provider cannot send is an error, reported
before any request is made; `none` is always accepted. Reasoning for the
native Anthropic adapter, Google, and Ollama is not implemented yet; see
[`FUTURE-PLAN.md`](FUTURE-PLAN.md).

`enforce_zdr` defaults to the provider's setting; OpenRouter enables it by
default in the supplied `providers.json`. Set `enforce_zdr` to `false` or use
`--no-zdr` when ZDR is not required. ZDR enforcement applies the same way in
both modes. `min_provider_uptime` controls the minimum OpenRouter upstream
uptime threshold and defaults to 90 percent.

Both modes stream the model's response rather than waiting for one blocking
call, so a generation can run for several minutes without being killed by an
intermediary that treats a quiet non-streaming connection as dead — as long
as the provider keeps sending chunks, the request keeps running. `request_timeout`
(seconds, default 900) is an **idle** timeout under streaming: it resets on
every chunk received and only fires if the connection goes quiet for that
long, not after a fixed total duration. This is a behavior change from
mega-prompt v1, where `request_timeout` was a total-call deadline on a single
non-streaming request.

Provider definitions live in [`providers.json`](providers.json), or in a file
passed with `--provider-file`. `providers.json` entries cover OpenRouter,
OpenAI, Google, Ollama, Anthropic, and generic OpenAI-compatible endpoints —
model listing, ZDR-eligible-model lookup, and OpenRouter upstream routing are
resolved from these definitions, while the generation request itself goes
through Mastra: an Anthropic-native model for `"adapter": "anthropic"`, and an
OpenAI-compatible model (carrying OpenRouter's ZDR/routing/reasoning request
fields when applicable) for everything else.

The provider configuration controls endpoint URLs, authentication, model-list
support, reasoning support, context limits, and (where available) OpenRouter
zero-data-retention and upstream-provider routing. Provider-specific fields
include `auth_header`, `anthropic_version`, `default_max_tokens` (the
output-token limit used when `submission.max_output_tokens` is unset),
`default_reasoning` (the level used when none is requested and the provider
supports reasoning), and `settings`. OpenRouter settings include `zdr` and `routing`; OpenAI-compatible
providers can use `settings.reasoning_parameter: "reasoning_effort"` when the
endpoint expects that wire format.

The entries shipped in `providers.json`:

| Provider | Endpoint | Auth env var | Capabilities |
|---|---|---|---|
| **OpenRouter** | `https://openrouter.ai/api/v1/chat/completions` | `OPENROUTER_API_KEY` | reasoning, ZDR, upstream routing, context-length checks, model sorting (intelligence / price) |
| **OpenAI** | `https://api.openai.com/v1/chat/completions` | `OPENAI_API_KEY` | reasoning, model listing |
| **Anthropic** | `https://api.anthropic.com/v1/messages` | `ANTHROPIC_API_KEY` | `x-api-key` auth, Messages API, `max_tokens` from `default_max_tokens` (8192) unless `max_output_tokens` is set, model listing; no reasoning yet |
| **Google** | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | `GOOGLE_API_KEY` | OpenAI-compatible mode, no model listing; no reasoning yet |
| **Ollama** | `http://localhost:11434/v1/chat/completions` | none (local) | local models, model listing |
| **custom_openai_compatible** | user-supplied | `LLM_API_KEY` | template for any OpenAI-compatible endpoint |

Adding a provider needs no code change: add an entry to `providers.json`, or
pass a different file with `--provider-file`. An unknown `adapter` falls back
to the OpenAI-compatible implementation.

## CLI

| Flag | Purpose |
|---|---|
| `--config`, `-c` | JSON config to use. |
| `--dry-run` | Assemble and save the bundle without submitting. |
| `--include` | Comma-separated section tags to include. |
| `--exclude` | Comma-separated section tags to exclude. |
| `--provider` | Override the configured provider. |
| `--models` | Comma-separated model IDs to submit to. |
| `--reasoning` | Set reasoning level: `none`, `low`, `medium`, or `high` (default `medium` where supported). |
| `--max-output-tokens` | Output-token limit per request; overrides `submission.max_output_tokens`. |
| `--mode` | Execution mode: `completion` or `agent`. |
| `--no-zdr` | Disable ZDR enforcement where supported. |
| `--show-models` | Fetch and display models for a provider. |
| `--sort` | Sort models by `intelligence`, `price`, or `alphabetical`; intelligence and price require provider support, while alphabetical is always available. |
| `--list-sections` | Display configured sections and their defaults. |
| `--provider-file` | Use a custom provider-definition file. |
| `--bundle` | Submit an existing prompt file instead of assembling sections. |
| `--known` | Enable the `<known>` block with this path as its body, overriding `known.path`/`known.items`. |
| `--no-known` | Disable the `<known>` block even if the config enables it. |
| `--help`, `-h` | Print usage and exit. |

Examples:

```bash
# Inspect the configured sections.
bun run src/cli.ts --config my-prompt.json --list-sections

# Include only selected sections and save the result.
bun run src/cli.ts --config my-prompt.json \
  --include source,status --dry-run

# Submit to a different provider/model without editing JSON.
bun run src/cli.ts --config my-prompt.json \
  --provider openai --models gpt-4o

# Disable the <known> block for a fresh, unconstrained pass.
bun run src/cli.ts --config my-prompt.json --dry-run --no-known

# Submit an already assembled bundle.
# `--config` is not required in bundle mode.
bun run src/cli.ts --bundle output/my-bundle.txt \
  --provider openrouter --models some-model-id
```

## Running in a container

The [`Dockerfile`](Dockerfile) packages the CLI with Bun, Node.js 22, npm, and
git; the CLI is the entrypoint and the working directory is `/repo`. The
image is packaging, not a sandbox: agent-mode tools are exactly as
unrestricted as on the host once enabled, and act on whatever is mounted.

Mega-Prompt reads nothing from the invoking user's home directory or from
global config files. Everything comes from the config file, the CLI flags,
the environment, and an optional `.env` next to the config. Mounting the
target repository, with the config inside it, is all a run needs.

### Build

```bash
cd /path/to/mega-prompt
docker build -t mega-prompt .
```

Rebuild after pulling changes. `providers.json` is baked into the image; to
use a different one, put it in the repository and pass
`--provider-file /repo/providers.json`.

### Run

Run from the repository you want to bundle, mounted at `/repo`:

```bash
docker run --rm -it \
  --user "$(id -u):$(id -g)" \
  -v "$PWD:/repo" \
  -e OPENROUTER_API_KEY \
  mega-prompt --config /repo/mega-config.json
```

- **Config paths:** pass the container path (`/repo/...`). Section paths stay
  relative to the config file, so keep the config inside the mounted
  repository; a config mounted elsewhere would resolve its sections against
  that other directory.
- **Any CLI flag works** after the image name: `--dry-run`, `--list-sections`,
  `--mode agent`, `--models`, `--reasoning`, `--max-output-tokens`, and so on.
- **API keys:** pass them with `-e NAME` (the value comes from your shell), or
  keep a `.env` next to the config in the repository. Nothing else is read.
- **Output:** `/repo` is the working directory, so a relative `output_dir`
  (default `output/`) lands in the mounted repository. `--user` makes the
  files yours rather than root's.
- **Interactive prompts:** `-it` is needed for model selection and for
  approving agent tool calls. Without a terminal, runs are non-interactive: set
  `models` in the config, and approval-required tools return a pending result
  instead of running.
- **Agent mode:** `bash` runs in the container's shell with `node`, `npm`, and
  `git` on `PATH`. Git accepts the mounted repository even though its owner
  differs from the container user. Tools your project needs beyond those
  (Python, a compiler) must be added to the image.

A shell alias saves retyping:

```bash
alias mega-docker='docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD:/repo" -e OPENROUTER_API_KEY mega-prompt'
mega-docker --config /repo/mega-config.json --dry-run
```

### Endpoint on the host

To reach an OpenRouter-compatible gateway running on the host, set it inline
in the `submission` block instead of naming a provider. The model-list, ZDR,
and upstream-routing lookups then use the same base URL, so nothing is sent to
`openrouter.ai`:

```json
"submission": {
  "endpoint": "http://host.docker.internal:18080/api/v1",
  "api_key_env": "HOST_GATEWAY_KEY",
  "models": ["openai/gpt-5"],
  "interactive": false
}
```

```bash
docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD:/repo" \
  -e HOST_GATEWAY_KEY --add-host=host.docker.internal:host-gateway \
  mega-prompt --config /repo/mega-config.json --mode agent
```

Docker Desktop resolves `host.docker.internal` on its own; on Linux,
`--add-host=host.docker.internal:host-gateway` provides it. The gateway must
listen on an address the container can reach, not only on `127.0.0.1`.

### MCP server in a container

Override the entrypoint to run the MCP server over stdio (`-i` keeps stdin
open). Tool arguments then use container paths, such as
`"config": "/repo/mega-config.json"`:

```json
{
  "mcpServers": {
    "mega-prompt": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm", "--user", "1000:1000",
        "-v", "/path/to/repo:/repo", "-e", "OPENROUTER_API_KEY",
        "--entrypoint", "bun", "mega-prompt", "run", "/opt/mega-prompt/src/mcp.ts"
      ]
    }
  }
}
```

Replace `1000:1000` with the output of `id -u` and `id -g`.

## Output

Files are written to `output_dir`, defaulting to `output/`. Relative output
directories are resolved from the process's current working directory, unlike
input paths, which are resolved from the config file's directory:

- `mega-prompt-{timestamp}.txt` — the assembled prompt bundle;
- `mega-reply-{model}-{reasoning}-{timestamp}.txt` — an LLM response;
- `mega-reply-{model}-{reasoning}-{timestamp}_think.txt` — a returned reasoning trace, if present;
- `mega-reply-{model}-{reasoning}-{timestamp}_agent.json` — agent tool calls, results, steps, and usage;
- `mega-reply-{model}-{reasoning}-{timestamp}_debug.txt` — failure details when a request fails. In both modes a
  failing model does not stop the run; the submission fails only if every model fails.

The timestamp format is ISO-like UTC time with colons and periods replaced by
hyphens, for example `2026-08-21T22-45-44`. CLI runs that start in the same
second with the same model and reasoning level write to the same file names,
so the later run overwrites the earlier one; the MCP server adds milliseconds
and a random suffix.

A failed generation is not retried: the error surfaces immediately and is
written to `{base_name}_debug.txt`, including the HTTP status and raw response
body when the provider supplied one. Preflight failures — a missing API key, an
unknown provider, no resolvable model, or a rejected context-length or ZDR
check — are reported without creating a debug file.

Token/cost reporting uses the provider's per-token pricing metadata; unknown
pricing is reported as zero.

## Scope and current behavior

The implementation provides RAG-like context assembly through this pipeline:

```text
JSON config → collect files and external command outputs
           → optional conversion → sanitization
           → saved prompt bundle → optional LLM submission
```

It also does additional submission management: model discovery and fuzzy
matching, context-window checks, token/cost reporting, ZDR checks, and
OpenRouter upstream routing.

Both completion and agent mode delegate model communication to Mastra, which
also drives agent mode's tool loop; mega-prompt keeps local tool enablement
and approval itself (there is no path containment or command allowlist). Completion mode is a Mastra agent run with
no tools registered; agent mode is the same runner with the configured local
tools enabled. Both stream their response and apply an idle (not total-call)
timeout — see "Sending a bundle to an LLM" above. Provider-specific request
drivers are used only for model listing, ZDR-eligible-model lookup, and
OpenRouter upstream routing now, not for the generation request itself; the
per-request retry-on-5xx loop the original provider drivers had was dropped
in that move; a failed generation surfaces immediately with a saved debug
file rather than retrying automatically.

The main capability not currently present is a richer, composable filtering
system. Existing `sanitization` rules handle regex-based cleanup/redaction of
the final bundle, while custom `command` sections can implement specialized
transformations and source retrieval externally. There is also no built-in
embedding index, semantic ranking, prompt templating, or structured
post-processing of model responses.

## Limitations

- `mega-prompt` does not semantically discover or rank context. A person or an
  external agent must create and maintain the configuration. Command sections
  can delegate retrieval to local applications, but those applications and
  their credentials stay outside the tool's control.
- Command sections, document converters, and agent-mode tools run local
  processes without a sandbox. Review unfamiliar configurations before running
  them, especially when they reach external systems or return sensitive data.
- Token savings are not automatic. An over-inclusive bundle can cost more input
  than agent-led discovery would.
- Sanitization is regex-only; context-dependent redactions need a custom helper.
- Each run sends a single user message. There is no multi-turn conversation
  state across runs, though agent mode does loop over tool calls within one run.
- A failed generation is not retried automatically.
- Reasoning effort is sent only to OpenAI-compatible providers with
  `supports.reasoning` (OpenRouter and OpenAI as shipped). Anthropic, Google,
  and Ollama reasoning are recorded in [`FUTURE-PLAN.md`](FUTURE-PLAN.md).
- The container image is packaging, not a sandbox; agent tools inside it can
  change anything mounted into it.

## Further documentation

- [`docs/TEST.md`](docs/TEST.md) — the offline test suite and the live provider
  smoke tests.
- [`helpers/README.md`](helpers/README.md) — bundled converters and command
  helpers, including `bib_summaries.ts` for literature-aware review bundles.
- [`AGENTS.md`](AGENTS.md) — working agreements for agents changing this repo.
- [`CHANGELOG.md`](CHANGELOG.md) — release history.
- [`FUTURE-PLAN.md`](FUTURE-PLAN.md) — known limits deliberately left for later
  (provider reasoning support beyond OpenAI-compatible gateways).
