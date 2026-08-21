#!/usr/bin/env bun
/**
 * pandac — a generic file-format converter backed by pandoc.
 *
 * Invoked by mega-prompt's `convert` section directive to turn a source file into
 * a target format (default: Markdown) without losing structure. The converted
 * text is written to **stdout** (so mega-prompt can inject it as a section body);
 * diagnostics go to **stderr**.
 *
 * It is tuned for LLM ingestion: math is preserved as LaTeX (`$...$` / `$$...$$`)
 * and tables become pipe tables, so pandoc's Markdown output round-trips advanced
 * math and tables. Extra pandoc flags can be passed via `--args`.
 *
 * Usage:
 *     bun run helpers/pandac.ts --input paper.tex --from latex --to markdown
 *     bun run helpers/pandac.ts --input doc.docx --to markdown --args --wrap=none
 *
 * The `--from` format is inferred from the file extension when omitted. All paths
 * are resolved against the caller's CWD (the config file's directory when run via
 * mega-prompt).
 */
import { existsSync } from "node:fs";
import { join, delimiter, extname } from "node:path";

// Extension -> pandoc format hints (ref: https://pandoc.org/)
const EXT_TO_FORMAT: Record<string, string> = {
  tex: "latex", ltx: "latex",
  md: "markdown", markdown: "markdown",
  docx: "docx", doc: "doc", pdf: "pdf",
  html: "html", htm: "html", rst: "rst",
  org: "org", epub: "epub", odt: "odt", typ: "typst",
};

function findPandoc(): string | null {
  const pathEnv = process.env.PATH ?? "";
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, "pandoc" + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

interface Args {
  input?: string;
  fromFmt?: string;
  toFmt: string;
  pandocBin?: string;
  extra: string[];
}

function parseArgs(argv: string[]): Args {
  const args: Args = { toFmt: "markdown", extra: [] };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case "--input": args.input = argv[++i]; break;
      case "--from": args.fromFmt = argv[++i]; break;
      case "--to": args.toFmt = argv[++i]; break;
      case "--pandoc-bin": args.pandocBin = argv[++i]; break;
      case "--args": args.extra = argv.slice(i + 1); i = argv.length; break;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input) {
    console.error("Error: --input is required");
    process.exit(2);
  }

  let fromFmt = args.fromFmt;
  if (!fromFmt) {
    const ext = extname(args.input).toLowerCase().replace(".", "");
    fromFmt = EXT_TO_FORMAT[ext] ?? (ext || "markdown");
  }

  const binPath = args.pandocBin ?? findPandoc();
  if (!binPath) {
    console.error(`[pandac: pandoc not found on PATH; cannot convert ${args.input}]`);
    process.exit(127);
  }

  const pandocArgs = [args.input, "--from", fromFmt, "--to", args.toFmt, "--wrap=none", ...args.extra];
  const result = Bun.spawnSync([binPath, ...pandocArgs], { stdout: "pipe", stderr: "pipe" });
  const stdout = new TextDecoder().decode(result.stdout);
  const stderr = new TextDecoder().decode(result.stderr);
  if (result.exitCode !== 0) {
    process.stderr.write(stderr.trim() + "\n");
    process.exit(result.exitCode ?? 1);
  }
  process.stdout.write(stdout);
}

main();
