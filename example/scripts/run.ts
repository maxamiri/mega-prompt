#!/usr/bin/env bun
/**
 * Example runner for the two Mega-Prompt examples.
 *
 *   bun run example/scripts/run.ts docs [--dry-run]
 *   bun run example/scripts/run.ts tests [--skip-build]
 *
 * The LLM comes from example/config.json. This file only orchestrates: it
 * resolves the task config, runs the preflight, invokes the CLI, and prints
 * where the artifacts landed. It never interprets the LLM's answer.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const EXAMPLE_DIR = resolve(import.meta.dir, "..");
const REPO_ROOT = resolve(EXAMPLE_DIR, "..");
const TASKS_DIR = join(EXAMPLE_DIR, "tasks");

/** The agent run happens in a container, where the worktree is mounted at
 * /repo. Paths inside the config are therefore /repo-relative rather than host
 * absolute, because the container's own /tmp is not the host's /tmp. */
const CONTAINER_REPO = "/repo";
/** Kept out of the way of the clone's own files, and gitignored. */
const CONTAINER_CONFIG = ".mega-example-agent.json";
const OUT_DIR = join(EXAMPLE_DIR, "output");
const CLI = join(REPO_ROOT, "src", "cli.ts");

type Json = Record<string, any>;

const log = (m = "") => console.log(m);

/** Raised for expected, user-facing problems. Thrown rather than exited so that
 * `finally` blocks still run and cleanup is not skipped by process.exit. */
class ExampleError extends Error {}

function fail(m: string): never {
  throw new ExampleError(m);
}

function sh(cmd: string, args: string[], opts: { cwd?: string; quiet?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    stdio: opts.quiet ? "pipe" : "inherit",
    encoding: "utf8",
    env: opts.env ?? process.env,
  });
  if (r.status !== 0) {
    if (opts.quiet) console.error(r.stdout ?? "", r.stderr ?? "");
    fail(`${cmd} ${args.join(" ")} exited ${r.status}`);
  }
  return r;
}

async function readJson(p: string): Promise<Json> {
  return JSON.parse(await readFile(p, "utf8"));
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const listDir = (d: string) => readdirSync(d).sort();

/** Locate the docker CLI. Docker Desktop installs it outside the PATH of a
 * non-interactive shell, so fall back to its default location. */
function dockerBin(): string {
  const found = spawnSync("which", ["docker"], { encoding: "utf8" }).stdout.trim();
  if (found) return found;
  const fallback = join(homedir(), ".docker", "bin", "docker");
  if (existsSync(fallback)) return fallback;
  return fail("docker was not found on PATH or at ~/.docker/bin/docker. The tests example needs Docker.");
}

/** Docker Desktop's credential helper lives beside its CLI, so a docker found by
 * the fallback above also needs that directory on the child's PATH; without it
 * the build fails with "error getting credentials". */
function dockerEnv(): NodeJS.ProcessEnv {
  const dir = dirname(dockerBin());
  const path = process.env.PATH ?? "";
  if (path.split(":").includes(dir)) return process.env;
  return { ...process.env, PATH: `${dir}:${path}` };
}

/** Total bytes of tracked files, used only to report the intended snapshot size. */
function trackedBytes(): number {
  const files = spawnSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8" }).stdout.split("\0").filter(Boolean);
  return files.reduce((n, f) => {
    try {
      return n + statSync(join(REPO_ROOT, f)).size;
    } catch {
      return n;
    }
  }, 0);
}

/** Read the API key from the environment, falling back to the repository's .env. */
function loadApiKey(): void {
  if (process.env.OPENROUTER_API_KEY) return;
  const envFile = join(REPO_ROOT, ".env");
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const m = line.match(/^\s*OPENROUTER_API_KEY\s*=\s*(.+?)\s*$/);
      if (m) {
        process.env.OPENROUTER_API_KEY = m[1].replace(/^["']|["']$/g, "");
        return;
      }
    }
  }
  fail("OPENROUTER_API_KEY is not set. Export it, or add it to .env at the repository root.");
}

/**
 * Merge example/config.json into a task file and write the result to `dest`.
 * Section paths in the task files are written relative to `baseDir`, so they are
 * made absolute here; the bundled files are therefore decided by the task file
 * alone and not by where the resolved config happens to sit.
 *
 * `baseDir` is the path baseDir resolves to *inside the process that runs
 * mega-prompt*, which is not the same as where this script runs. The container
 * sees the worktree at CONTAINER_REPO, so for the agent run `baseDir` is
 * CONTAINER_REPO and the config file itself is written to the host worktree
 * through `configDir`.
 */
async function buildConfig(
  example: "docs" | "tests",
  dest: string,
  cfg: Json,
  taskName: string,
  opts: { baseDir?: string; configDir?: string; outputDir?: string } = {},
): Promise<Json> {
  const baseDir = opts.baseDir ?? REPO_ROOT;
  const task = await readJson(join(TASKS_DIR, `${taskName}.json`));

  const sections = (task.sections ?? []).map((s: Json) => ({
    ...s,
    path: s.path ? join(baseDir, s.path) : s.path,
  }));

  const out: Json = {
    ...task,
    sections,
    output_dir: opts.outputDir,
    submission: {
      mode: example === "tests" ? "agent" : "completion",
      provider: cfg.provider,
      models: cfg.models,
      reasoning: cfg.reasoning,
      interactive: false,
      max_output_tokens: cfg.max_output_tokens,
      request_timeout: cfg.request_timeout,
      show_reasoning: cfg.show_reasoning,
      enforce_zdr: cfg.enforce_zdr,
      provider_routing: cfg.provider_routing,
    },
  };

  if (example === "tests") {
    // Inside the mounted worktree as the container sees it, so the reply, the
    // metadata sidecar, and the reasoning trace land on the host and are copied
    // back out after the run.
    out.output_dir = join(baseDir, task.output_dir ?? "example-output");
    out.agent = {
      max_steps: cfg.agent?.max_steps ?? 60,
      tools: {
        read: { enabled: true },
        write: { enabled: true, require_approval: false },
        edit: { enabled: true, require_approval: false },
        bash: { enabled: true, require_approval: false, timeout: cfg.agent?.bash_timeout_seconds ?? 600 },
      },
    };
  }

  await mkdir(resolve(opts.configDir ?? dest, ".."), { recursive: true });
  await writeFile(dest, JSON.stringify(out, null, 2) + "\n");
  return out;
}

// ---------------------------------------------------------------------------
// Preflight: fail before spending a token if the bundle is not what we asked for
// ---------------------------------------------------------------------------

type Preflight = {
  files?: string[];
  markers?: string[];
  must_not_contain?: string[];
  expect_empty?: boolean;
};

function bundledPaths(bundle: string): Set<string> {
  return new Set([...bundle.matchAll(/<file\s+path="([^"]+)"/g)].map((m) => m[1]));
}

function preflight(bundle: string, name: string, expect: Preflight): void {
  log("\n  Preflight");
  const problems: string[] = [];
  const paths = bundledPaths(bundle);

  if (expect.expect_empty) {
    if (paths.size > 0) problems.push(`expected an empty bundle, found ${paths.size} file(s): ${[...paths].join(", ")}`);
    else log("    ok  bundle is empty (agent mode must discover the project itself)");
  }

  if (expect.files?.length) {
    const missing = expect.files.filter((f) => !paths.has(f));
    if (missing.length) problems.push(`${missing.length} expected file(s) missing: ${missing.join(", ")}`);
    else log(`    ok  all ${expect.files.length} expected files are present`);
  }

  if (expect.must_not_contain?.length) {
    const leaked = expect.must_not_contain.filter((f) => paths.has(f));
    if (leaked.length) problems.push(`excluded file(s) leaked into the bundle: ${leaked.join(", ")}`);
    else log("    ok  no excluded file leaked into the bundle");
  }

  if (expect.markers?.length) {
    const missing = expect.markers.filter((m) => !bundle.includes(m));
    if (missing.length) problems.push(`missing required content: ${missing.map((m) => `"${m}"`).join(", ")}`);
    else log(`    ok  all ${expect.markers.length} content markers present`);
  }

  if (problems.length) fail(`preflight failed for ${name}:\n      - ${problems.join("\n      - ")}`);

  const chars = bundle.length;
  log(`    ok  bundle is ${chars.toLocaleString()} characters (~${Math.round(chars / 4).toLocaleString()} tokens)`);
}

/** Newest `mega-prompt-*.txt` bundle in a directory. */
async function newestBundle(dir: string): Promise<string> {
  const entries = (await readdir(dir)).filter((f) => f.startsWith("mega-prompt-") && f.endsWith(".txt"));
  if (!entries.length) return fail(`no bundle was written to ${dir}`);
  entries.sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
  return join(dir, entries[0]);
}

// ---------------------------------------------------------------------------
// Example 1: prompt mode, documentation audit
// ---------------------------------------------------------------------------

async function runDocs(cfg: Json, dryRun: boolean): Promise<void> {
  const runDir = join(OUT_DIR, `docs-${stamp()}`);
  mkdir(runDir, { recursive: true });

  log("\n  Documentation audit (prompt mode / completion)");
  log(`  model   ${cfg.models.join(", ")} via ${cfg.provider}`);
  log(`  snapshot ~${Math.round(trackedBytes() / 4).toLocaleString()} tokens of tracked repository\n`);

  // The resolved config is written to the repository root, not into the run
  // directory, because Mega-Prompt renders bundled paths relative to the config
  // file's directory. From `example/output/...` every path would come out as
  // `../../../src/cli.ts`, and the task depends on the model citing clean
  // `file:line` locations. The file is gitignored and removed afterwards.
  const cfgPath = join(REPO_ROOT, ".mega-example-docs.json");
  try {
    await buildConfig("docs", cfgPath, cfg, "docs-alignment", { outputDir: runDir });

    // Assemble first and check the bundle, so a broken path cannot waste a large run.
    sh("bun", ["run", CLI, "--config", cfgPath, "--dry-run"], { quiet: true });

    const expect = (await readJson(join(EXAMPLE_DIR, "expectations.json")))["docs-alignment"] as Preflight;
    preflight(await readFile(await newestBundle(runDir), "utf8"), "docs-alignment", expect);

    if (dryRun) {
      log("\n  --dry-run given; stopping after the preflight.");
    } else {
      loadApiKey();
      sh("bun", ["run", CLI, "--config", cfgPath]);
    }
  } finally {
    rm(cfgPath, { force: true });
  }

  report(runDir, "Documentation audit", [
    "Confirm every Misaligned finding against the cited `file:line` before editing any documentation.",
    "The Fix line carries the exact replacement wording, so applying a verified finding is mechanical.",
    "Suggested improvements are judgment calls; take them one at a time.",
  ]);
}

// ---------------------------------------------------------------------------
// Example 2: agent mode, test and coverage audit
// ---------------------------------------------------------------------------

async function runTests(cfg: Json, skipBuild: boolean): Promise<void> {
  const runDir = join(OUT_DIR, `tests-${stamp()}`);
  const image: string = cfg.docker?.image ?? "mega-prompt:example";
  const worktree = join("/tmp", `mega-prompt-agent-${stamp()}`);

  log("\n  Test and coverage audit (agent mode)");
  log(`  model   ${cfg.models.join(", ")} via ${cfg.provider}`);

  // Pin the run to a commit so findings are traceable and the agent's own
  // `git diff` is meaningful after it has edited the tree.
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).stdout.trim();
  if (!head) fail("could not resolve HEAD in the repository");
  log(`  head    ${head.slice(0, 12)}`);
  log(`  worktree ${worktree} (full access, containerized)\n`);

  mkdir(runDir, { recursive: true });
  rm(worktree, { recursive: true, force: true });
  sh("git", ["clone", "--quiet", "--no-hardlinks", REPO_ROOT, worktree], { quiet: true });
  sh("git", ["checkout", "--quiet", "--detach", head], { cwd: worktree, quiet: true });
  writeFile(join(runDir, "head.txt"), head + "\n");

  // The resolved config must live inside the mounted worktree: agent tools take
  // their working directory from the config file's directory, so a config kept
  // anywhere else would aim read/edit/write/bash at a different tree.
  const cfgPath = join(worktree, CONTAINER_CONFIG);
  await buildConfig("tests", cfgPath, cfg, "test-coverage", {
    baseDir: CONTAINER_REPO,
    configDir: worktree,
  });

  loadApiKey();
  if (cfg.docker?.build !== false && !skipBuild) {
    log("  building image");
    sh(dockerBin(), ["build", "-t", image, REPO_ROOT], { quiet: true, env: dockerEnv() });
  }

  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;

  // The clone has no node_modules, and the tests import the project's own
  // dependencies. Without this mount the suite resolves whatever happens to be
  // in Bun's global cache rather than the pinned versions, and fails in
  // confusing ways partway through the run, so check it up front.
  const hostModules = join(REPO_ROOT, "node_modules");
  if (!existsSync(hostModules)) fail(`${hostModules} does not exist. Run \`bun install\` in the repository first.`);
  const mounts = [
    "-v", `${worktree}:/repo`,
    "-v", `${hostModules}:/repo/node_modules:ro`,
  ];

  // Confirm the suite is green before the agent starts, so a later failure is
  // attributable to the agent rather than to the environment.
  try {
    log("  preflight: running the suite in the container");
    const suite = spawnSync(dockerBin(), [
      "run", "--rm",
      "--user", `${uid}:${gid}`,
      "-e", "HOME=/tmp",
      ...mounts,
      "--entrypoint", "bun", image, "test",
    ], { cwd: REPO_ROOT, encoding: "utf8", stdio: "pipe", env: dockerEnv() });
    writeFile(join(runDir, "preflight-suite.txt"), (suite.stdout ?? "") + (suite.stderr ?? ""));
    if (suite.error) {
      fail(`could not run docker: ${suite.error.message}. The tests example needs a running Docker daemon.`);
    }
    if (suite.status !== 0) {
      console.error(suite.stdout ?? "", suite.stderr ?? "");
      fail(`the test suite did not pass in the container before the agent run (see ${join(runDir, "preflight-suite.txt")})`);
    }
    const pass = (suite.stdout ?? "").match(/(\d+)\s+pass/);
    log(`    ok  suite passes${pass ? ` (${pass[1]} tests)` : ""}\n`);

    sh(dockerBin(), [
      "run", "--rm",
      "--user", `${uid}:${gid}`,
      // passed by name so the key is never written into argv or the run directory
      "-e", "OPENROUTER_API_KEY",
      "-e", "HOME=/tmp",
      ...mounts,
      image,
      "--config", `/repo/${CONTAINER_CONFIG}`,
    ], { env: dockerEnv() });

    const containerOut = join(worktree, "example-output");
    if (existsSync(containerOut)) await cp(containerOut, join(runDir, "artifacts"), { recursive: true });
  } finally {
    // Record what the agent did using the git history it had access to. This
    // runs even when the run failed, because a partial set of changes is
    // exactly what you want to look at in that case. Every call here must be
    // awaited: the process exits straight after a failure, which would
    // otherwise cancel the pending writes and leave the worktree behind.
    const diff = spawnSync("git", ["diff", "HEAD"], { cwd: worktree, encoding: "utf8" }).stdout;
    const stat = spawnSync("git", ["status", "--short"], { cwd: worktree, encoding: "utf8" }).stdout;
    await writeFile(join(runDir, "agent-changes.diff"), diff || "(no changes)\n");
    await writeFile(join(runDir, "agent-status.txt"), stat || "(clean)\n");
    if (existsSync(cfgPath)) await writeFile(join(runDir, "agent-config.used.json"), await readFile(cfgPath, "utf8"));
    await rm(worktree, { recursive: true, force: true });
  }

  report(runDir, "Test and coverage audit", [
    "agent-changes.diff and agent-status.txt show exactly what the agent changed, via git.",
    "Re-run the suite in the main checkout before adopting any added test.",
    "Coverage numbers come from the runner, not the model; trust the report over the summary.",
  ]);
}

// ---------------------------------------------------------------------------

function report(runDir: string, title: string, next: string[]): void {
  log(`\n  ${title} finished. Artifacts in ${runDir}`);
  for (const f of listDir(runDir)) log(`    ${f}`);
  log("\n  Next:");
  for (const n of next) log(`    - ${n}`);
  log("");
}

async function main(): Promise<void> {
  const [which, ...rest] = process.argv.slice(2);
  if (!which || which === "--help" || which === "-h") {
    log(`
  Mega-Prompt examples

    bun run example/scripts/run.ts docs [--dry-run]       documentation audit, prompt mode
    bun run example/scripts/run.ts tests [--skip-build]   test and coverage audit, agent mode

  The LLM is configured in example/config.json. Requires OPENROUTER_API_KEY.
`);
    return;
  }
  if (which !== "docs" && which !== "tests") fail(`unknown example "${which}". Use "docs" or "tests".`);

  const cfg = await readJson(join(EXAMPLE_DIR, "config.json"));
  mkdir(OUT_DIR, { recursive: true });
  if (which === "docs") await runDocs(cfg, rest.includes("--dry-run"));
  else await runTests(cfg, rest.includes("--skip-build"));
}

try {
  await main();
} catch (e) {
  if (e instanceof ExampleError) {
    console.error(`\n  error: ${e.message}\n`);
    process.exit(1);
  }
  throw e;
}
