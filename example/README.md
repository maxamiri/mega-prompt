# Examples

Two worked examples that use Mega-Prompt on its own repository. They are not
illustrative snippets: both answer a question worth asking before a release, and
both are cheap enough to re-run whenever the code or the docs change.

| Example | Mode | Question it answers |
|---|---|---|
| `docs` | prompt (`completion`) | Is the documentation still telling the truth about the code? |
| `tests` | agent | Do the tests pass, and what has no coverage? |

Both take the LLM from [`config.json`](config.json). Switching model, provider,
reasoning effort, or routing is a change to that one file.

## Running them

```bash
export OPENROUTER_API_KEY=...      # or put it in .env at the repository root

bun run example/scripts/run.ts docs              # documentation audit
bun run example/scripts/run.ts docs --dry-run    # assemble and preflight only, no tokens spent
bun run example/scripts/run.ts tests             # test and coverage audit, in a container
```

Artifacts land in `example/output/<example>-<timestamp>/`, which is gitignored.
Each run also writes the resolved config it used, so a result can always be
traced back to the exact settings that produced it.

## `docs` — documentation audit (prompt mode)

The whole repository is assembled into one bundle: every source file, every
test, the provider registry, `Dockerfile`, `.env.example`, `VERSION`, and all
seven documentation files. That is roughly 100k tokens, which is why the
configured model needs a large context window — `stealth/space-bunny-alpha`
(1M) is used here precisely to exercise it.

The task is a fixed, adversarial question: *is each documented surface still
true of the code?* The answer must cite `file:line` for every claim about
behavior, separate a real inaccuracy from a stylistic gap, and give the exact
replacement wording for anything it reports wrong.

Before any tokens are spent, the runner assembles the bundle and checks it
against [`expectations.json`](expectations.json): all 27 required files present,
no excluded file leaked in, and the content markers the question depends on
still there. A moved file or a broken glob fails the run immediately instead of
producing a confident answer about nothing.

Two deliberate omissions: `bun.lock` (dependency hashes are noise for a
documentation audit) and `AGENTS.md` (a local working file, not part of the
project, and excluded from the published repository).

## `tests` — test and coverage audit (agent mode)

This one runs against a **throwaway clone in `/tmp`**, inside a container, with
`read`, `write`, `edit`, and `bash` all enabled and approval disabled.

Nothing is bundled. The task manifest has an empty `sections` array on purpose:
the agent has to find the project, work out how it builds and tests itself, run
the suite, and report coverage — which is the point, and is not what an agent
that already had the files handed to it would be exercising. The preflight for
this example therefore asserts that the bundle is *empty*.

Isolation is deliberate and load-bearing:

- The repository is cloned to `/tmp` and pinned to a recorded HEAD, so the
  agent cannot touch your working copy, and the `git diff` it leaves behind
  says exactly what it did.
- The resolved config is written **inside** the clone. Agent tools take their
  working directory from the config file's directory, so a config kept anywhere
  else would aim `read`/`edit`/`write`/`bash` at a different tree while
  appearing to work.
- `node_modules` is mounted read-only rather than copied (160 MB). The tests
  import the project's own dependencies, and without the mount Bun would
  resolve whatever is in its global cache instead of the pinned versions. The
  runner runs the suite in the container first and refuses to start the agent if
  it is not already green, so a later failure is the agent's, not the
  environment's.

The task asks for the real numbers the runner reports, not a model's estimate,
and forbids editing implementation files — a test that fails is to be reported,
not made to pass by changing the source.

## Reviewing the output, and applying it

Both examples produce findings; neither applies them. Applying them is a
deliberate, reviewed step — that is the point of asking an agent to run these
and read the results rather than wiring the results into a write path.

**For the documentation audit.** Confirm each Misaligned finding against the
cited `file:line` before editing anything. The `Fix` line gives the exact
replacement wording, key name, flag, or default value, so a finding you have
verified is mechanical to apply. Leave the Unverifiable and Suggested
improvements sections unless you have independently checked them. A
documentation bug report that cites a flag which does not exist is worse than no
report at all.

**For the test audit.** `agent-changes.diff` and `agent-status.txt` show
precisely what the agent added, using the git history it had access to. Port a
test only after re-running the suite in the main checkout and seeing it pass
there. Coverage numbers come from the test runner, so trust the report over the
model's summary of it.

Record which commit produced the findings — `head.txt` in the run directory, or
the commit you ran against. A finding about a moving codebase is only
actionable while it still holds.

## Files

```
example/
  README.md            this file
  config.json          the LLM and the run settings
  expectations.json    preflight assertions for both examples
  tasks/
    docs-alignment.json  the audit question and output contract
    test-coverage.json   the agent task (empty sections on purpose)
  scripts/run.ts       the runner: resolve config, preflight, invoke, report
  output/              run artifacts (gitignored)
```

## Requirements

Bun, `OPENROUTER_API_KEY`, and — for the `tests` example — Docker plus a
completed `bun install` in the repository.
