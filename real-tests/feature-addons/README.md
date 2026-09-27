# Feature-addon agent test

A small, self-contained fixture for exercising mega-prompt's **agent mode**
end to end against a real LLM: pack a tiny Bun HTTP server into a bundle, ask
the model to add one new route, and let it use the `read`/`edit` tools to do
it. Used to sanity-check that agent mode actually works, and to inspect
exactly what the model does — both at mega-prompt's own application level
(the `_agent.json` tool-activity log it always writes) and, optionally, at
the raw HTTP wire level via mitmproxy.

## What's here

- `package.json`, `index.ts`, `tsconfig.json` — a minimal Bun server with one
  route, `GET /hello` → `"hello world"`.
- `mega-config.json` — the mega-prompt bundle config. Packs `package.json`
  and `index.ts` as sections, asks the model (in `main_prompt`) to add
  `GET /bye` → `"good bye"` following the existing style, and runs in
  `submission.mode: "agent"` with only `read` and `edit` enabled (`write`
  and `bash` are off, and `edit.require_approval` is `false` so it can
  actually run non-interactively).
- `dump_addon.py` — a mitmproxy script that decodes a captured `.flow` file
  into readable JSON (method, url, headers, parsed request/response bodies).
  Only needed for the "with proxy" run below.
- `.gitignore` — ignores `output/`, which every run below creates.

## Prerequisites

- `OPENROUTER_API_KEY` set to your own key. mega-prompt only auto-loads
  `.env` from the config's own directory or the current working directory
  (not the repo root), so either `export OPENROUTER_API_KEY=...` yourself, or
  create a `.env` file in this directory with that line in it.
- For the proxy run only: `mitmproxy`/`mitmdump` installed
  (`brew install mitmproxy`), and its CA cert trusted at least once
  (`mitmproxy`'s first run generates `~/.mitmproxy/mitmproxy-ca-cert.pem`).

Run everything from **this folder** so `mega-config.json`'s relative
`output_dir: "output"` resolves here and not somewhere else (mega-prompt
resolves `output_dir` against the current working directory, not the config
file's directory):

```bash
cd real-tests/feature-addons
```

## Run without a proxy

```bash
bun run ../../src/cli.ts --config mega-config.json --no-zdr
```

`--no-zdr` is needed because the configured model isn't on OpenRouter's
current ZDR-eligible list — agent mode applies the same ZDR-enforcement
policy completion mode does and skips a non-eligible model otherwise
(non-interactively; running without `--no-zdr` from a TTY prompts instead).
If the configured model (`nvidia/nemotron-3-ultra-550b-a55b:free`)
is disabled on OpenRouter's end, override it: add
`--models "nemotron-3.5-lightning:free"` (or any other current OpenRouter
model id — no `openrouter/` prefix, that's only for Mastra's own
provider-string routing when no `providers.json` entry is resolved, which
isn't the case here).

This calls OpenRouter directly. Artifacts land in `output/`:

- `mega-prompt-*.txt` — the exact bundle sent to the model.
- `mega-reply-*.txt` — the model's final text reply.
- `mega-reply-*_agent.json` — the full tool-call/tool-result/reasoning/usage
  trace, as mega-prompt itself recorded it (see "What to expect" below).

## Run with a proxy (mitmproxy)

Start mitmdump in the background, capturing to a flow file:

```bash
mitmdump -p 8080 -w output/mitm-capture.flow &
```

Then run the CLI through it, trusting mitmproxy's CA:

```bash
HTTPS_PROXY=http://127.0.0.1:8080 \
HTTP_PROXY=http://127.0.0.1:8080 \
NODE_EXTRA_CA_CERTS=~/.mitmproxy/mitmproxy-ca-cert.pem \
bun run ../../src/cli.ts --config mega-config.json
```

Stop mitmdump once the run finishes (`kill %1`, or `pkill -f "mitmdump -p 8080"`).

Decode the captured flow into readable JSON:

```bash
mitmdump -n -r output/mitm-capture.flow -s dump_addon.py
```

This writes `output/mitm-decoded.json`: one entry per HTTP round trip, with
the exact request headers (including whether the `Authorization` header was
sent — don't print its value), the full JSON request body (`model`,
`messages`, `tools`), and the full JSON response body.

The `_agent.json` from either run type tells you what mega-prompt/Mastra
*believe* happened (parsed, in-process). `mitm-decoded.json` tells you what
actually went over the wire — use it to catch anything the application-level
log wouldn't show, e.g. unexpected extra requests, a tool schema you didn't
enable in config, or the exact `model` string OpenRouter received.

## What to expect

- **2-4 HTTP round trips** to `https://openrouter.ai/api/v1/chat/completions`,
  each carrying a growing message history as the agent loop feeds tool
  results back in.
- **Tool schema sent = exactly `read` and `edit`** — never `write` or `bash`
  (they're disabled in `mega-config.json`).
- The model typically calls `read` on `index.ts` (even though its content is
  already in the prompt as `<file path="index.ts">` — this is normal, some
  models double-check), then `edit` with a minimal `oldText`/`newText`
  replacement that inserts the `/bye` block right after the `/hello` block.
- **Result:** `index.ts` gets modified in place to add
  ```ts
  if (url.pathname === "/bye") {
    return new Response("good bye");
  }
  ```
  Verify with `git diff index.ts` from the repo root.
- **Cost:** a few thousand tokens total, on the order of $0.0002-0.0003 per
  run on this model (see the `usage`/`cost` fields in `_agent.json`).
- Occasionally the model may skip the extra `read` and edit directly, or
  phrase the diff slightly differently while still landing on the same
  observable behavior (`/bye` → `"good bye"`). Model behavior isn't fully
  deterministic between runs; the file-level outcome is what to check, not
  the exact tool-call sequence.

## Resetting for the next run

Every run mutates `index.ts` in place (that's the point — it's exercising
the `edit` tool for real). Before repeating the test, reset the fixture:

```bash
git checkout -- real-tests/feature-addons/index.ts
```

`output/` is gitignored, so it's safe to leave between runs or delete it
(`rm -rf output`) — nothing in it needs to be committed.

## Safety note

`mega-config.json` enables `edit` with `require_approval: false`, and
mega-prompt's agent-mode tools have **no path containment** by design (they
match pi's tool-execution model — see the README's agent-mode section at the
repo root). In this fixture the blast radius is limited
because only `read`/`edit` are enabled (no `write`, no `bash`), and the task
is small and specific enough that a well-behaved model has no reason to
touch anything outside `index.ts`. That's a property of this specific config
and prompt, not a guarantee enforced by the tool layer — don't assume the
same is true if you repurpose this fixture with a looser prompt, `write`, or
`bash` enabled. Review `git diff` after every run before trusting the result.
