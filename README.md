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

Command sections can invoke local applications or helper programs that fetch
additional context from databases, APIs, repositories, or other systems. This
is RAG-like rather than conventional vector-based RAG: source selection is
explicit and reproducible, and `mega-prompt` has no built-in embedding index,
semantic ranking, or vector search.

Whenever assembly succeeds, the bundle is saved to disk before submission,
making it possible to inspect exactly what was sent. Use `--dry-run` to
assemble the bundle without making an API request.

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
  selection, submission, retries, context checks, and usage reporting.
- `src/providers/` contains the provider-adapter interface and OpenRouter,
  OpenAI-compatible, and Anthropic implementations. Provider names and
  adapter names are resolved case-insensitively; unknown adapters fall back to
  the OpenAI-compatible implementation.
- `src/mcp.ts` exposes `mega` and `mega_return` through an MCP stdio server,
  while `helpers/` contains optional conversion and command helpers.

The public library surface is emitted by `tsc` into `dist/` with JavaScript and
declaration files. The package exposes `mega-prompt` and `mega-prompt-mcp`
executables through the `bin` entries in `package.json`. The project has no
runtime npm dependencies; Bun supplies the runtime, HTTP client, and process
execution APIs.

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
| `dryRun` | boolean | No | Assemble and save bundle only, do not submit to LLM |
| `outputDir` | string | No | Override output directory for bundle and responses |
| `known` | string | No | Enable the `<known>` block with this path as its body, overriding the config |
| `noKnown` | boolean | No | Disable the `<known>` block even if the config enables it |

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

## How a prompt is built

The tool starts with `main_prompt`, then appends the selected sections in the
order they appear in `sections`. Each section is wrapped in a tag such as
`<source>...</source>`. Paths are resolved relative to the JSON config file.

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
| `glob` | Includes files matching a glob pattern in `path`; supports `*`, `?`, and recursive `**`. |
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
    "provider": "openrouter",
    "models": ["some-model-id"],
    "reasoning": "none",
    "interactive": false
  }
}
```

If `models` is omitted in an interactive terminal, the tool can fetch and let
you choose from the provider's model list. Multiple models are submitted in
parallel. `default_models` can provide a fallback model list, and the default
reasoning level is `high` unless overridden by `reasoning`, the provider, or
the CLI. Models and providers can also be overridden from the command line.

`enforce_zdr` defaults to the provider's setting; OpenRouter enables it by
default in the supplied `providers.json`. Set `enforce_zdr` to `false` or use
`--no-zdr` when ZDR is not required. `min_provider_uptime` controls the
minimum OpenRouter upstream uptime threshold and defaults to 90 percent.
`request_timeout` sets the API request timeout in seconds and defaults to 900
(15 minutes).

Provider definitions live in [`providers.json`](providers.json), or in a file
passed with `--provider-file`. Built-in adapters cover OpenRouter, OpenAI,
Google, Ollama, Anthropic, and generic OpenAI-compatible endpoints.

The provider configuration controls endpoint URLs, authentication, model-list
support, reasoning support, context limits, and (where available) OpenRouter
zero-data-retention and upstream-provider routing. Provider-specific fields
include `auth_header`, `anthropic_version`, `default_max_tokens`, and
`settings`. OpenRouter settings include `zdr` and `routing`; OpenAI-compatible
providers can use `settings.reasoning_parameter: "reasoning_effort"` when the
endpoint expects that wire format.

## CLI

| Flag | Purpose |
|---|---|
| `--config`, `-c` | JSON config to use. |
| `--dry-run` | Assemble and save the bundle without submitting. |
| `--include` | Comma-separated section tags to include. |
| `--exclude` | Comma-separated section tags to exclude. |
| `--provider` | Override the configured provider. |
| `--models` | Comma-separated model IDs to submit to. |
| `--reasoning` | Set reasoning level: `none`, `low`, `medium`, or `high` (default `high`). |
| `--no-zdr` | Disable ZDR enforcement where supported. |
| `--show-models` | Fetch and display models for a provider. |
| `--sort` | Sort models by `intelligence`, `price`, or `alphabetical`; intelligence and price require provider support, while alphabetical is always available. |
| `--list-sections` | Display configured sections and their defaults. |
| `--provider-file` | Use a custom provider-definition file. |
| `--bundle` | Submit an existing prompt file instead of assembling sections. |
| `--known` | Enable the `<known>` block with this path as its body, overriding `known.path`/`known.items`. |
| `--no-known` | Disable the `<known>` block even if the config enables it. |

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

## Output

Files are written to `output_dir`, defaulting to `output/`. Relative output
directories are resolved from the process's current working directory, unlike
input paths, which are resolved from the config file's directory:

- `mega-prompt-{timestamp}.txt` — the assembled prompt bundle;
- `mega-reply-{model}-{reasoning}-{timestamp}.txt` — an LLM response;
- `mega-reply-{model}-{reasoning}-{timestamp}_think.txt` — a returned reasoning trace, if present;
- `mega-reply-{model}-{reasoning}-{timestamp}_debug.txt` — failure details when a request fails.

The timestamp format is ISO-like UTC time with colons and periods replaced by
hyphens, for example `2026-08-21T22-45-44`. Requests retry once for transient
network errors, HTTP 429, HTTP 5xx responses, empty successful bodies, or JSON
parse failures. Token/cost reporting uses the provider's per-token pricing
metadata; unknown pricing is reported as zero.

## Scope and current behavior

The implementation provides RAG-like context assembly through this pipeline:

```text
JSON config → collect files and external command outputs
           → optional conversion → sanitization
           → saved prompt bundle → optional LLM submission
```

It also does additional submission management: model discovery and fuzzy
matching, context-window checks, token/cost reporting, retries, ZDR checks,
and OpenRouter upstream routing.

The main capability not currently present is a richer, composable filtering
system. Existing `sanitization` rules handle regex-based cleanup/redaction of
the final bundle, while custom `command` sections can implement specialized
transformations and source retrieval externally. There is also no built-in
embedding index, semantic ranking, prompt templating, or structured
post-processing of model responses.
