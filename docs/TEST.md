# Testing mega-prompt

The repository has an offline Bun test suite and a separate set of live
provider smoke tests. The offline suite is the normal validation command and
does not require network access or API keys.

## Run the offline suite

From the project root:

```bash
bun test
```

Run one area when working on a specific component:

```bash
bun test test/unit/mega-prompt/
bun test test/unit/providers/
bun test test/unit/submit/
bun test test/unit/interactive/
bun test test/unit/mcp/
bun test test/integration/
```

Use `bun test --watch` during development.

## Test layout

```text
test/
├── unit/
│   ├── mega-prompt/
│   │   ├── assemble.test.ts
│   │   └── known.test.ts
│   ├── agent/
│   │   └── agent.test.ts
│   ├── model-resolution/
│   │   └── model-resolution.test.ts
│   ├── providers/
│   │   ├── anthropic.test.ts
│   │   ├── http.test.ts
│   │   ├── index.test.ts
│   │   ├── openai-compatible.test.ts
│   │   └── openrouter.test.ts
│   ├── submit/
│   │   ├── request-body.test.ts
│   │   └── submission.test.ts
│   ├── interactive/
│   │   └── selection.test.ts
│   └── mcp/
│       └── mcp.test.ts
├── integration/
│   └── cli.test.ts
├── setup.ts
└── test-utils.ts
```

`test/setup.ts` is a Bun test preload (see `bunfig.toml`). It supplies
placeholder provider keys so that the mocked submission tests stay offline and
the suite passes in a clean checkout, in CI, and in a container, none of which
have a `.env`. The values are never sent anywhere.

## What the tests cover

The `mega-prompt` tests cover configuration and environment loading, section
builders, glob matching, command execution, conversion, sanitisation, prompt
assembly, and the optional `known` block.

Provider tests cover HTTP helpers, authentication headers, adapter selection,
model listing, ZDR-eligible-model lookup, and OpenRouter upstream routing across
the OpenAI-compatible, OpenRouter, and Anthropic adapters. Network calls are
mocked.

Agent tests cover the tool registry and its permission gates, tool
behavior, instruction construction, reasoning streaming, the `_agent.json`
sidecar, and partial and all-model failure handling.

The approval continuation loop is tested through `driveApprovalLoop`, which
owns the suspend/resume/continue bookkeeping and takes the stream driver as an
argument, so the loop is exercised without driving Mastra's internal snapshot
protocol: an approval-required call approved in a TTY, a declined approval, the
run and tool-call identifiers the approver is shown, non-interactive suspension
returning the pending result when there is no approver, the original run options
carried into every continuation, a run that keeps asking failing loudly, and
`agent.max_steps` including completion mode's cap of one step. Model-resolution tests cover turning a `providers.json`
entry into an Anthropic-native or OpenAI-compatible model, request-field
mapping, and the idle-timeout transport wrapper.

Submission and interactive tests cover provider loading, model display,
pricing, model matching, reasoning selection, and submission through the shared
Mastra runner in both completion and agent mode. Prompt, fetch, and agent-runner
dependencies are replaced with test doubles.

`test/unit/submit/request-body.test.ts` asserts on the JSON body of every
chat-completions request in both modes; agent mode is driven through one tool
call so each run issues two requests. It covers the output-token limit
(`max_tokens`), the reasoning field and its defaults and errors, and the
OpenRouter `provider` routing object, which must be identical across modes.
Add a case there whenever a setting is meant to reach the request.

MCP tests cover tool definitions, server initialisation, dry-run assembly,
submission, returned response content, file-system integration, and environment
handling.

CLI integration tests cover argument parsing, section listing, bundle mode,
dry runs, single-file sections, directory filtering, recursive globbing, a
`command` section (through an injected `spawnSync`, so nothing is executed
locally), and sanitization.

## Test isolation

Offline tests use temporary directories and mocked network, prompt, process, or
file-system boundaries where required. A test must not depend on a developer's
`.env`, provider account, home directory, or existing output files.

When adding a test:

- keep live API requests out of `test/unit/` and `test/integration/`;
- create temporary files instead of writing fixtures into the repository;
- restore replaced globals and environment variables in cleanup hooks;
- check saved bundles and responses when the behaviour includes file output;
- test both success and failure paths for commands and provider responses.

## Live provider smoke tests

The JSON files at the top of `test/` make real provider requests:

```bash
bun run src/cli.ts --config test/openrouter.json
bun run src/cli.ts --config test/openai.json
bun run src/cli.ts --config test/anthropic.json
bun run src/cli.ts --config test/google.json
```

These checks require network access, a valid API key in `.env`, and an available
model ID. They verify authentication, request construction, response parsing,
and output-file creation. They are not part of the offline suite. See
[`../test/README.md`](../test/README.md) for the current model names and other
provider-specific notes.

One documented live command covers agent mode specifically:

```bash
# Minimal check that the model actually calls the read tool.
bun run src/cli.ts --config test/agent-live.json --no-zdr
```

## Container check

This needs Docker; it is not part of the offline suite. It checks that the
image runs both modes with nothing mounted except a repository and its config,
against an endpoint on the host.

1. Build the image: `docker build -t mega-prompt .`
2. Start an OpenAI-compatible server on the host, listening on all interfaces
   (for example on port 18080 under `/api/v1`). A real gateway works; so does a
   small `Bun.serve` mock that returns streamed chat completions and logs each
   request body.
3. In a scratch repository, write a config with an inline endpoint,
   `"endpoint": "http://host.docker.internal:18080/api/v1"`, an
   `api_key_env`, `"interactive": false`, and `bash` enabled with
   `"require_approval": false`.
4. Run each mode:

   ```bash
   docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/repo" \
     -e HOST_GATEWAY_KEY=test --add-host=host.docker.internal:host-gateway \
     mega-prompt --config /repo/mega-config.json --mode completion
   # then the same with --mode agent
   ```

Expect both runs to exit 0 and write their files to `output/` in the scratch
repository, owned by you. Every request, lookups included, should reach the
host server, none `openrouter.ai`. In agent mode, a `bash` call to
`node --version && git --version` should succeed.

`real-tests/feature-addons/` is a larger end-to-end fixture: a tiny Bun server
the agent must modify with the `read` and `edit` tools, with optional mitmproxy
capture for inspecting the raw provider traffic. See its
[`README.md`](../real-tests/feature-addons/README.md).
