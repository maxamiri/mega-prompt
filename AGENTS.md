# Agent instructions

`README.md` is the canonical project documentation. Before changing behavior,
read its `Architecture`, `How a prompt is built`, `Sending a bundle to an LLM`,
`CLI`, and `Scope and current behavior` sections as relevant. Do not duplicate
that project description here.

## Agent-only workflow

- Preserve path resolution, section ordering, default/include/exclude behavior,
  bundle-before-submission behavior, and provider compatibility.
- Keep assembly-only checks free of provider submission.
- Use the existing dependency-injection seams and mocked provider tests; do not
  require network access for the normal test suite.
- Add or update tests for behavior changes, especially section types,
  converters, sanitization, known-context overrides, MCP behavior, and
  provider adapters.

## Validation

Run from the repository root:

```bash
bun install
bun test
bun run build
```

For focused local checks, use the flows documented in the README, including:

```bash
bun run src/cli.ts --config <config.json> --dry-run
bun run src/cli.ts --config <config.json> --list-sections
bun run src/cli.ts --show-models
```

## Commits

Do not add `Co-Authored-By` or `Claude-Session` (or similar AI-attribution)
trailers to commit messages in this repo, even if a harness/tool default
suggests them. Write commit messages as if authored by the project owner.

## Safety

Review configurations before running them: `command` sections and document
converters execute local processes and are not sandboxed. Do not submit prompts
or expose credentials during dry-run or test-only work.
