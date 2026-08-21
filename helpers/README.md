# Helpers

Helper scripts invoked via the `command` section type in your JSON config.
Each helper is a standalone source adapter or transformation that the main tool
shells out to; stdout is captured and injected into the prompt as the section
body. Helpers can retrieve or derive context from local files and external
systems such as databases, APIs, or repositories.

## Contract

- Print your output to **stdout**. The main tool wraps it in `<tag>...</tag>`.
- Use **stderr** for failure diagnostics. The main tool discards stderr when a
  command succeeds; when it fails, stderr is included in the section's error
  block. Write progress that must remain visible through another channel or
  run the helper directly while debugging.
- Exit code **0** on success, non-zero on failure. On failure the main tool
  discards stdout and inlines an error block containing the exit code and
  stderr.
- Paths are resolved **relative to the config file's directory**. If your
  helper needs absolute paths, resolve them from its current working directory.

## Included helpers

| Script | Purpose | Deps |
|---|---|---|
| `bib_summaries.ts` | Build `<paper id="key">` blocks from .bib + sibling .txt summaries | none |
| `pandac.ts` | Generic pandoc-backed file converter: turn a source file (e.g. LaTeX) into a target format (e.g. Markdown) without losing math/tables | `pandoc` (external) |

## `pandac.ts` — the generic "convert X → Y" converter

`pandac.ts` is the engine behind a config's `convert` directive (used
automatically for `"engine": "pandoc"` / `"pandac"` — you don't need to
reference it directly in a `command` section). It wraps
[pandoc](https://pandoc.org/) and is tuned for LLM ingestion:

- **Math is preserved as LaTeX** — `$…$` for inline, `$$…$$` for display
  (including `equation`, `align`, `cases`, …).
- **Tables become pipe tables** (e.g. `booktabs`/`tabular`), keeping math
  inside cells.
- The `--from` format is inferred from the file extension when omitted.

Usage:

```bash
bun run helpers/pandac.ts --input paper.tex --from latex --to markdown
bun run helpers/pandac.ts --input doc.docx --to markdown --args --wrap=none
```

Contract: converted text on **stdout**, diagnostics on **stderr**, exit `0` on
success. Converter stderr is captured by the caller rather than forwarded on a
successful conversion. Exit `127` when pandoc is missing (letting the caller
fall back to raw text via `convert.fallback: "raw"`).

## Writing your own source adapter or helper

1. Create a `.ts` (or any executable) in this directory.
2. Add a `command`-type section in your config:
   ```json
   {
     "tag": "my_section",
     "type": "command",
     "command": ["bun", "helpers/my_helper.ts", "--arg", "value"],
     "timeout": 60,
     "env": {"MY_VAR": "value"}
   }
   ```
3. Run: `bun run src/cli.ts --config my-config.json --dry-run`
