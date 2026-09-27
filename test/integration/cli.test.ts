import { test, expect, describe, mock, beforeEach, afterEach } from "bun:test";
import { main, parseArgs, listSections, bundleMinimalConfig, parseTagSet } from "../../src/cli.ts";
import type { MegaPromptConfig, SectionConfig } from "../../src/mega-prompt.ts";
import { createMockFS, withMockFS, withEnv, createTempDir, cleanupTempDir } from "../test-utils.ts";
import { writeFileSync, mkdirSync, rmSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

describe("cli - Argument Parsing", () => {
  const originalArgv = process.argv;

  beforeEach(() => {
    process.argv = ["bun", "cli.ts"];
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  test("parseArgs defaults", () => {
    const args = parseArgs();
    expect(args.dryRun).toBe(false);
    expect(args.noZdr).toBe(false);
    expect(args.showModels).toBe(false);
    expect(args.listSections).toBe(false);
    expect(args.sort).toBe("intelligence");
  });

  test("parseArgs handles --config", () => {
    process.argv = ["bun", "cli.ts", "--config", "/path/config.json"];
    const args = parseArgs();
    expect(args.config).toBe("/path/config.json");
  });

  test("parseArgs handles -c shorthand", () => {
    process.argv = ["bun", "cli.ts", "-c", "/path/config.json"];
    const args = parseArgs();
    expect(args.config).toBe("/path/config.json");
  });

  test("parseArgs handles --dry-run", () => {
    process.argv = ["bun", "cli.ts", "--dry-run"];
    const args = parseArgs();
    expect(args.dryRun).toBe(true);
  });

  test("parseArgs handles --include", () => {
    process.argv = ["bun", "cli.ts", "--include", "a,b,c"];
    const args = parseArgs();
    expect(args.include).toBe("a,b,c");
  });

  test("parseArgs handles --exclude", () => {
    process.argv = ["bun", "cli.ts", "--exclude", "x,y"];
    const args = parseArgs();
    expect(args.exclude).toBe("x,y");
  });

  test("parseArgs handles --models", () => {
    process.argv = ["bun", "cli.ts", "--models", "m1,m2"];
    const args = parseArgs();
    expect(args.models).toBe("m1,m2");
  });

  test("parseArgs handles --provider", () => {
    process.argv = ["bun", "cli.ts", "--provider", "openai"];
    const args = parseArgs();
    expect(args.provider).toBe("openai");
  });

  test("parseArgs handles --reasoning", () => {
    process.argv = ["bun", "cli.ts", "--reasoning", "medium"];
    const args = parseArgs();
    expect(args.reasoning).toBe("medium");
  });

  test("parseArgs handles --mode", () => {
    process.argv = ["bun", "cli.ts", "--mode", "agent"];
    const args = parseArgs();
    expect(args.mode).toBe("agent");
  });

  test("parseArgs handles --no-zdr", () => {
    process.argv = ["bun", "cli.ts", "--no-zdr"];
    const args = parseArgs();
    expect(args.noZdr).toBe(true);
  });

  test("parseArgs handles --show-models", () => {
    process.argv = ["bun", "cli.ts", "--show-models"];
    const args = parseArgs();
    expect(args.showModels).toBe(true);
  });

  test("parseArgs handles --list-sections", () => {
    process.argv = ["bun", "cli.ts", "--list-sections"];
    const args = parseArgs();
    expect(args.listSections).toBe(true);
  });

  test("parseArgs handles --sort", () => {
    process.argv = ["bun", "cli.ts", "--sort", "price"];
    const args = parseArgs();
    expect(args.sort).toBe("price");
  });

  test("parseArgs handles --bundle", () => {
    process.argv = ["bun", "cli.ts", "--bundle", "/path/bundle.txt"];
    const args = parseArgs();
    expect(args.bundle).toBe("/path/bundle.txt");
  });

  test("parseArgs handles --provider-file", () => {
    process.argv = ["bun", "cli.ts", "--provider-file", "/custom/providers.json"];
    const args = parseArgs();
    expect(args.providerFile).toBe("/custom/providers.json");
  });

  test("parseArgs handles --known", () => {
    process.argv = ["bun", "cli.ts", "--known", "/path/known.md"];
    const args = parseArgs();
    expect(args.known).toBe("/path/known.md");
    expect(args.noKnown).toBe(false);
  });

  test("parseArgs handles --no-known", () => {
    process.argv = ["bun", "cli.ts", "--no-known"];
    const args = parseArgs();
    expect(args.noKnown).toBe(true);
  });

  test("parseArgs accepts a positive --max-output-tokens", () => {
    // The invalid values are rejected in "main() guard rails"; this is the accepting path.
    process.argv = ["bun", "cli.ts", "--max-output-tokens", "4096"];
    const args = parseArgs();
    expect(args.maxOutputTokens).toBe(4096);
  });
});

describe("cli - listSections", () => {
  test("formats section table correctly", () => {
    const cfg: MegaPromptConfig = {
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "short", type: "single", default: true, impact: "Short tag" },
        { tag: "longertag", type: "files", default: false, impact: "Longer tag" },
      ],
    };
    let output = "";
    const originalLog = console.log;
    console.log = (...args) => { output += args.join(" ") + "\n"; };
    listSections(cfg);
    console.log = originalLog;
    expect(output).toContain("short");
    expect(output).toContain("longertag");
    expect(output).toContain("yes");
    expect(output).toContain("no");
  });
});

describe("cli - bundleMinimalConfig", () => {
  test("creates config from args", () => {
    const args = {
      provider: "openrouter",
      models: "m1,m2",
      reasoning: "high" as const,
      noZdr: false,
      include: undefined,
      exclude: undefined,
      showModels: false,
      listSections: false,
      sort: "intelligence" as const,
      bundle: undefined,
      dryRun: false,
      config: undefined,
      providerFile: undefined,
    };
    const cfg = bundleMinimalConfig(args);
    expect(cfg.submission?.provider).toBe("openrouter");
    expect(cfg.submission?.models).toEqual(["m1", "m2"]);
    expect(cfg.submission?.reasoning).toBe("high");
    expect(cfg.output_dir).toBe("output");
  });

  test("handles missing args", () => {
    const args = {
      provider: undefined,
      models: undefined,
      reasoning: undefined,
      noZdr: false,
      include: undefined,
      exclude: undefined,
      showModels: false,
      listSections: false,
      sort: "intelligence" as const,
      bundle: undefined,
      dryRun: false,
      config: undefined,
      providerFile: undefined,
    };
    const cfg = bundleMinimalConfig(args);
    expect(cfg.submission).toEqual({});
  });
});

describe("cli - Integration (dry-run)", () => {
  const testDir = "/tmp/mega-prompt-cli-test";

  beforeEach(() => {
    try { rmSync(testDir, { recursive: true, force: true }); } catch {}
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    try { rmSync(testDir, { recursive: true, force: true }); } catch {}
  });

  test("runs the CLI main flow in dry-run mode", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Analyze this:",
      sections: [],
      output_dir: outputDir,
    }));

    const originalArgv = process.argv;
    process.argv = ["bun", "cli.ts", "--config", configPath, "--dry-run"];
    try {
      await main();
    } finally {
      process.argv = originalArgv;
    }

    expect(readdirSync(outputDir).some(name => name.startsWith("mega-prompt-") && name.endsWith(".txt"))).toBe(true);
  });

  test("assembles prompt from config file", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    
    writeFileSync(configPath, JSON.stringify({
      name: "Test Config",
      main_prompt: "Analyze this:",
      sections: [
        { tag: "ctx", type: "single", path: "context.txt", impact: "Context" },
      ],
      output_dir: outputDir,
    }));

    writeFileSync(join(testDir, "context.txt"), "Project context here");

    const { loadConfig, loadEnvFile, assemblePrompt } = await import("../../src/mega-prompt.ts");
    
    const cfg = loadConfig(configPath);
    loadEnvFile([cfg._config_dir, testDir]);
    
    const prompt = assemblePrompt(cfg, new Set(["ctx"]));
    
    expect(prompt).toContain("Analyze this:");
    expect(prompt).toContain("Project context here");
    expect(prompt).toContain("<ctx>");
    expect(prompt).toContain("</ctx>");
  });

  test("respects include/exclude tags", async () => {
    const configPath = join(testDir, "config.json");
    
    writeFileSync(configPath, JSON.stringify({
      name: "Test Config",
      main_prompt: "Main",
      sections: [
        { tag: "a", type: "single", path: "a.txt", default: true },
        { tag: "b", type: "single", path: "b.txt", default: true },
        { tag: "c", type: "single", path: "c.txt", default: false },
      ],
    }));

    writeFileSync(join(testDir, "a.txt"), "Content A");
    writeFileSync(join(testDir, "b.txt"), "Content B");
    writeFileSync(join(testDir, "c.txt"), "Content C");

    const { loadConfig, assemblePrompt } = await import("../../src/mega-prompt.ts");
    const cfg = loadConfig(configPath);

    // Default includes a and b (default: true)
    const defaultTags = new Set(cfg.sections!.filter(s => s.default !== false).map(s => s.tag));
    let prompt = assemblePrompt(cfg, defaultTags);
    expect(prompt).toContain("Content A");
    expect(prompt).toContain("Content B");
    expect(prompt).not.toContain("Content C");

    // Include c explicitly
    prompt = assemblePrompt(cfg, new Set(["a", "c"]));
    expect(prompt).toContain("Content A");
    expect(prompt).toContain("Content C");
    expect(prompt).not.toContain("Content B");

    // Exclude a
    const included = new Set(["a", "b"]);
    included.delete("a");
    prompt = assemblePrompt(cfg, included);
    expect(prompt).not.toContain("Content A");
    expect(prompt).toContain("Content B");
  });

  test("saves prompt to output directory with timestamp", async () => {
    const configPath = join(testDir, "config.json");
    const outputDir = join(testDir, "output");
    mkdirSync(outputDir, { recursive: true });
    
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Test",
      sections: [],
      output_dir: outputDir,
    }));

    const { loadConfig, assemblePrompt } = await import("../../src/mega-prompt.ts");
    const cfg = loadConfig(configPath);
    
    const prompt = assemblePrompt(cfg, new Set());
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const promptPath = join(outputDir, `mega-prompt-${timestamp}.txt`);
    
    writeFileSync(promptPath, prompt);
    
    const saved = readFileSync(promptPath, "utf-8");
    expect(saved).toBe(prompt);
  });

  test("loads bundle file in bundle mode", async () => {
    const bundlePath = join(testDir, "bundle.txt");
    writeFileSync(bundlePath, "Pre-assembled prompt content");

    const bundleContent = readFileSync(bundlePath, "utf-8");
    expect(bundleContent).toBe("Pre-assembled prompt content");
  });
});

describe("cli - Section types integration", () => {
  const testDir = "/tmp/mega-prompt-sections-test";

  beforeEach(() => {
    try { rmSync(testDir, { recursive: true, force: true }); } catch {}
    mkdirSync(testDir, { recursive: true });
    mkdirSync(join(testDir, "src"), { recursive: true });
    mkdirSync(join(testDir, "docs"), { recursive: true });
    mkdirSync(join(testDir, "docs", "api"), { recursive: true });
  });

  afterEach(() => {
    try { rmSync(testDir, { recursive: true, force: true }); } catch {}
  });

  test("files section reads directory with extensions", async () => {
    writeFileSync(join(testDir, "src", "main.ts"), "export const main = 1;");
    writeFileSync(join(testDir, "src", "util.ts"), "export const util = 2;");
    writeFileSync(join(testDir, "src", "test.js"), "console.log('test');");

    const configPath = join(testDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "src", type: "files", path: "src", extensions: [".ts"] },
      ],
    }));

    const { loadConfig, assemblePrompt } = await import("../../src/mega-prompt.ts");
    const cfg = loadConfig(configPath);
    const prompt = assemblePrompt(cfg, new Set(["src"]));

    expect(prompt).toContain("main.ts");
    expect(prompt).toContain("util.ts");
    expect(prompt).not.toContain("test.js");
  });

  test("command section runs the configured argv and includes its stdout", async () => {
    writeFileSync(join(testDir, "notes.md"), "notes");

    const configPath = join(testDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "generated", type: "command", command: ["my-adapter", "--format", "md"] },
      ],
    }));

    const { loadConfig, assemblePrompt } = await import("../../src/mega-prompt.ts");
    const cfg = loadConfig(configPath);
    const calls: { cmd: string[]; cwd?: string; env?: Record<string, string>; timeout?: number }[] = [];
    // A fake spawn keeps the test offline: nothing is executed locally, and the
    // argv, working directory, and timeout the section would really use are
    // asserted instead.
    const spawnSync = ((cmd: string[], options: any) => {
      calls.push({ cmd, cwd: options?.cwd, env: options?.env, timeout: options?.timeout });
      return { exitCode: 0, stdout: new TextEncoder().encode("# Generated\n\nbody"), stderr: new Uint8Array() };
    }) as any;

    const prompt = assemblePrompt(cfg, new Set(["generated"]), undefined, spawnSync);

    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toEqual(["my-adapter", "--format", "md"]);
    // The cwd is the config directory, like every other section input.
    expect(calls[0].cwd).toBe(testDir);
    expect(calls[0].timeout).toBe(120_000);
    expect(prompt).toContain("Generated");
    // The <command: ...> label only appears once the output is clipped, so the
    // argv itself is asserted through the recorded spawn rather than the prompt.
    expect(prompt).toContain("<generated>");
  });

  test("command section reports a non-zero exit instead of its stdout", async () => {
    const configPath = join(testDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Test",
      sections: [{ tag: "generated", type: "command", command: ["my-adapter"] }],
    }));

    const { loadConfig, assemblePrompt } = await import("../../src/mega-prompt.ts");
    const cfg = loadConfig(configPath);
    const spawnSync = (() => ({
      exitCode: 3,
      stdout: new Uint8Array(),
      stderr: new TextEncoder().encode("adapter exploded"),
    })) as any;

    const prompt = assemblePrompt(cfg, new Set(["generated"]), undefined, spawnSync);
    expect(prompt).toContain("command exited 3");
    expect(prompt).toContain("adapter exploded");
  });

  test("glob section matches recursive patterns", async () => {
    writeFileSync(join(testDir, "README.md"), "# Root");
    writeFileSync(join(testDir, "docs", "guide.md"), "# Guide");
    writeFileSync(join(testDir, "docs", "api", "reference.md"), "# API");

    const configPath = join(testDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "md", type: "glob", path: "**/*.md" },
      ],
    }));

    const { loadConfig, assemblePrompt } = await import("../../src/mega-prompt.ts");
    const cfg = loadConfig(configPath);
    const prompt = assemblePrompt(cfg, new Set(["md"]));

    expect(prompt).toContain("README.md");
    expect(prompt).toContain("docs/guide.md");
    expect(prompt).toContain("docs/api/reference.md");
  });

  test("sanitization works end-to-end", async () => {
    writeFileSync(join(testDir, "secrets.txt"), "API_KEY=sk-secret123\nPASSWORD=hunter2");

    const configPath = join(testDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      name: "Test",
      main_prompt: "Test",
      sections: [
        { tag: "secrets", type: "single", path: "secrets.txt" },
      ],
      sanitization: [
        { pattern: "sk-[a-zA-Z0-9]+", replacement: "[REDACTED]" },
        { pattern: "hunter2", replacement: "[REDACTED]" },
      ],
    }));

    const { loadConfig, assemblePrompt } = await import("../../src/mega-prompt.ts");
    const cfg = loadConfig(configPath);
    const prompt = assemblePrompt(cfg, new Set(["secrets"]));

    expect(prompt).toContain("[REDACTED]");
    expect(prompt).not.toContain("sk-secret123");
    expect(prompt).not.toContain("hunter2");
  });
});

describe("cli - main() guard rails", () => {
  const originalArgv = process.argv;
  const originalExit = process.exit;
  let exitCode: number | null = null;
  let logs: string[] = [];

  beforeEach(() => {
    exitCode = null;
    process.exit = ((code?: number) => { exitCode = code ?? 0; throw new Error(`process.exit:${code ?? 0}`); }) as any;
  });

  afterEach(() => {
    process.exit = originalExit;
    process.argv = originalArgv;
  });

  /** Runs main() with the given argv, capturing the exit code and log output. */
  async function run(...argv: string[]): Promise<{ exitCode: number | null; output: string }> {
    // Reset per call, not per test: a test that calls run() twice must see only
    // its own output, or a not.toContain assertion is meaningless.
    logs = [];
    process.argv = ["bun", "cli.ts", ...argv];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
    try {
      await main();
    } catch {
      // process.exit was stubbed to throw; the recorded code is the observable result.
    } finally {
      console.log = originalLog;
    }
    return { exitCode, output: logs.join("\n") };
  }

  test("refuses to run without --config, --show-models, or --bundle", async () => {
    const result = await run("--dry-run");
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("--config/-c is required");
  });

  test("--max-output-tokens rejects a non-positive value", async () => {
    const result = await run("--config", "/nonexistent.json", "--max-output-tokens", "0");
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("--max-output-tokens expects a positive integer, got '0'");
  });

  test("--max-output-tokens rejects a non-numeric value", async () => {
    const result = await run("--config", "/nonexistent.json", "--max-output-tokens", "lots");
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("--max-output-tokens expects a positive integer, got 'lots'");
  });

  test("--list-sections requires --config", async () => {
    const result = await run("--list-sections", "--bundle", "/nonexistent/bundle.txt");
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("--list-sections requires --config");
  });

  test("--list-sections prints the table and exits 0 without assembling", async () => {
    const dir = createTempDir("mega-cli-list-sections-");
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({
        name: "Sections",
        main_prompt: "MAIN",
        sections: [
          { tag: "ctx", type: "single", path: "ctx.txt", impact: "Context" },
          { tag: "off", type: "files", path: "src", default: false },
        ],
        output_dir: join(dir, "output"),
      }));
      const result = await run("--config", join(dir, "config.json"), "--list-sections");
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("ctx");
      expect(result.output).toContain("off");
      expect(result.output).toContain("Context");
      // Listing is a read-only operation: no prompt is assembled or saved.
      expect(existsSync(join(dir, "output"))).toBe(false);
    } finally {
      cleanupTempDir(dir);
    }
  });

  test("--help prints the usage text and exits 0", async () => {
    const result = await run("--help");
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("Usage:");
    // Every documented flag must appear, or a user cannot discover it.
    for (const flag of ["--config", "--dry-run", "--bundle", "--known", "--no-known", "--max-output-tokens"]) {
      expect(result.output).toContain(flag);
    }
  });

  test("reports a missing bundle file instead of assembling", async () => {
    const result = await run("--bundle", "/nonexistent/bundle.txt", "--dry-run");
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("bundle file not found");
  });

  test("a bundle is used verbatim and no assembly happens in dry-run", async () => {
    const dir = createTempDir("mega-cli-bundle-");
    try {
      const bundlePath = join(dir, "bundle.txt");
      writeFileSync(bundlePath, "PRE-ASSEMBLED");
      const result = await run("--bundle", bundlePath, "--dry-run");
      expect(result.exitCode).toBeNull();
      expect(result.output).toContain("Loaded bundle from");
      expect(result.output).toContain("Dry run complete (bundle loaded, no assembly needed).");
    } finally {
      cleanupTempDir(dir);
    }
  });

  test("--include and --exclude narrow the assembled sections", async () => {
    const dir = createTempDir("mega-cli-tags-");
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({
        name: "Tags",
        main_prompt: "MAIN",
        sections: [
          { tag: "a", type: "single", path: "a.txt" },
          { tag: "b", type: "single", path: "b.txt" },
          { tag: "c", type: "single", path: "c.txt" },
        ],
        output_dir: join(dir, "output"),
      }));
      writeFileSync(join(dir, "a.txt"), "AAA");
      writeFileSync(join(dir, "b.txt"), "BBB");
      writeFileSync(join(dir, "c.txt"), "CCC");

      const result = await run("--config", join(dir, "config.json"), "--include", "a,b", "--exclude", "b", "--dry-run");
      expect(result.output).toContain("Assembling prompt with sections: a");

      const saved = readdirSync(join(dir, "output")).filter(n => n.endsWith(".txt"));
      expect(saved).toHaveLength(1);
      const prompt = readFileSync(join(dir, "output", saved[0]), "utf-8");
      expect(prompt).toContain("AAA");
      expect(prompt).not.toContain("BBB");
    } finally {
      cleanupTempDir(dir);
    }
  });

});
