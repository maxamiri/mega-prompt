#!/usr/bin/env bun
/**
 * Build <paper id="key"> summary blocks from a .bib index and sibling .txt summaries.
 *
 * Used by the supporting_literature section in paper-review.json via the
 * `command` section type: the main tool shells out to this script and wraps the
 * output in <supporting_literature>...</supporting_literature>.
 *
 * Usage:
 *     bun run helpers/bib_summaries.ts --bib paper/ref.bib --lit-dir literature
 *
 * All paths are relative to the config file's directory (set by the caller).
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, basename } from "node:path";

// Only the cite key (BibTeX's "ID") is needed here, so entries are matched with
// a plain regex instead of pulling in a full BibTeX-parsing dependency.
function extractCiteKeys(bibText: string): string[] {
  const keys: string[] = [];
  const re = /@\s*\w+\s*\{\s*([^,\s}]+)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bibText))) {
    keys.push(m[1]);
  }
  return keys;
}

function buildIndex(litDir: string): Map<string, string> {
  const index = new Map<string, string>();
  if (!existsSync(litDir)) return index;
  for (const fname of readdirSync(litDir)) {
    if (!fname.endsWith(".bib")) continue;
    const bibPath = join(litDir, fname);
    try {
      const text = readFileSync(bibPath, "utf-8");
      const txtPath = bibPath.slice(0, -4) + ".txt";
      for (const key of extractCiteKeys(text)) index.set(key, txtPath);
    } catch (e) {
      console.error(`  Warning: could not parse ${basename(bibPath)}: ${e}`);
    }
  }
  return index;
}

interface Args {
  bib?: string;
  litDir?: string;
  missingText: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { missingText: "[No summary available]" };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case "--bib": args.bib = argv[++i]; break;
      case "--lit-dir": args.litDir = argv[++i]; break;
      case "--missing-text": args.missingText = argv[++i]; break;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.bib) {
    console.log("[Error: --bib is required]");
    process.exit(1);
  }
  if (!args.litDir) {
    console.log("[Error: --lit-dir is required]");
    process.exit(1);
  }
  if (!existsSync(args.bib)) {
    console.log(`[Error: --bib file not found: ${args.bib}]`);
    process.exit(1);
  }
  if (!existsSync(args.litDir) || !statSync(args.litDir).isDirectory()) {
    console.log(`[Error: --lit-dir not found: ${args.litDir}]`);
    process.exit(1);
  }

  const index = buildIndex(args.litDir);
  const bibText = readFileSync(args.bib, "utf-8");
  const keys = extractCiteKeys(bibText);

  for (const key of keys) {
    const txtPath = index.get(key);
    let text: string;
    if (txtPath && existsSync(txtPath)) {
      text = readFileSync(txtPath, "utf-8");
    } else {
      console.error(`  Warning: no summary for ${key}`);
      text = args.missingText;
    }
    console.log(`  <paper id="${key}">`);
    console.log(text);
    console.log("  </paper>");
  }
}

main();
