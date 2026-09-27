import { test, expect, describe, beforeEach, mock } from "bun:test";
import { loadConfig, parseEnvFile, loadEnvFile, assemblePrompt } from "../../../src/mega-prompt.ts";
import { createMockFS, withMockFS, withEnv, SAMPLE_CONFIG } from "../../test-utils.ts";
import { join } from "node:path";

describe("mega-prompt - Config Loading", () => {
  test("loadConfig reads valid JSON config", () => {
    withMockFS({
      "/config.json": JSON.stringify({
        name: "Test",
        main_prompt: "Hello",
        sections: [],
      }),
    }, (fs) => {
      const cfg = loadConfig("/config.json", fs);
      expect(cfg.name).toBe("Test");
      expect(cfg.main_prompt).toBe("Hello");
      expect(cfg._config_dir).toBe("/");
    });
  });

  test.each(["roots", "allowed_commands"])("loadConfig rejects the unsupported tool key %s", key => {
    withMockFS({
      "/config.json": JSON.stringify({
        name: "Test",
        main_prompt: "Hello",
        sections: [],
        agent: { tools: { bash: { enabled: true, [key]: ["x"] } } },
      }),
    }, (fs) => {
      expect(() => loadConfig("/config.json", fs)).toThrow(`agent.tools.bash.${key} is not supported`);
    });
  });

  test("loadConfig accepts the supported tool keys", () => {
    withMockFS({
      "/config.json": JSON.stringify({
        name: "Test",
        main_prompt: "Hello",
        sections: [],
        agent: { tools: { bash: { enabled: true, max_file_chars: 10, timeout: 5, env: {}, require_approval: false } } },
      }),
    }, (fs) => {
      expect(loadConfig("/config.json", fs).agent?.tools?.bash?.enabled).toBe(true);
    });
  });

  test("loadConfig throws on missing file", () => {
    withMockFS({}, (fs) => {
      expect(() => loadConfig("/missing.json", fs)).toThrow();
    });
  });

  test("loadConfig throws on invalid JSON", () => {
    withMockFS({
      "/bad.json": "{ invalid json }",
    }, (fs) => {
      expect(() => loadConfig("/bad.json", fs)).toThrow();
    });
  });
});

describe("mega-prompt - Env File Parsing", () => {
  test("parseEnvFile handles simple key=value", () => {
    delete process.env.TEST_KEY_1;
    const loaded = parseEnvFile("TEST_KEY_1=abc123\n");
    expect(loaded).toContain("TEST_KEY_1");
    expect(process.env.TEST_KEY_1).toBe("abc123");
  });

  test("parseEnvFile handles quoted values", () => {
    delete process.env.TEST_KEY_2;
    const loaded = parseEnvFile('TEST_KEY_2="abc 123"\n');
    expect(process.env.TEST_KEY_2).toBe("abc 123");
  });

  test("parseEnvFile handles single quoted values", () => {
    delete process.env.TEST_KEY_3;
    const loaded = parseEnvFile("TEST_KEY_3='abc 123'\n");
    expect(process.env.TEST_KEY_3).toBe("abc 123");
  });

  test("parseEnvFile ignores comments", () => {
    delete process.env.TEST_KEY_4;
    parseEnvFile("# This is a comment\nTEST_KEY_4=abc\n");
    expect(process.env.TEST_KEY_4).toBe("abc");
  });

  test("parseEnvFile ignores empty lines", () => {
    delete process.env.TEST_KEY_5;
    parseEnvFile("\n\nTEST_KEY_5=abc\n\n");
    expect(process.env.TEST_KEY_5).toBe("abc");
  });

  test("parseEnvFile handles export prefix", () => {
    delete process.env.TEST_KEY_6;
    parseEnvFile("export TEST_KEY_6=abc\n");
    expect(process.env.TEST_KEY_6).toBe("abc");
  });

  test("parseEnvFile does not override existing env vars", () => {
    process.env.TEST_KEY_7 = "original";
    parseEnvFile("TEST_KEY_7=overridden\n");
    expect(process.env.TEST_KEY_7).toBe("original");
  });

  test("parseEnvFile returns loaded keys", () => {
    delete process.env.KEY1;
    delete process.env.KEY2;
    const loaded = parseEnvFile("KEY1=val1\nKEY2=val2\n");
    expect(loaded).toEqual(["KEY1", "KEY2"]);
  });
});

describe("mega-prompt - Env File Loading", () => {
  test("loadEnvFile finds .env in config dir first", () => {
    withMockFS({
      "/config/.env": "CONFIG_KEY=from_config\n",
      "/cwd/.env": "CWD_KEY=from_cwd\n",
    }, (fs) => {
      const result = loadEnvFile(["/config", "/cwd"], fs);
      expect(result).toBe("/config/.env");
      expect(process.env.CONFIG_KEY).toBe("from_config");
    });
  });

  test("loadEnvFile falls back to CWD", () => {
    withMockFS({
      "/cwd/.env": "CWD_KEY=from_cwd\n",
    }, (fs) => {
      const result = loadEnvFile([undefined, "/cwd"], fs);
      expect(result).toBe("/cwd/.env");
      expect(process.env.CWD_KEY).toBe("from_cwd");
    });
  });

  test("loadEnvFile returns null if no .env found", () => {
    withMockFS({}, (fs) => {
      const result = loadEnvFile(["/nonexistent"], fs);
      expect(result).toBeNull();
    });
  });
});

describe("mega-prompt - Section Builders", () => {
  const testConfig = {
    ...SAMPLE_CONFIG,
    _config_dir: "/config",
  };
  const fs = createMockFS({
    "/config/context.txt": "Project context content",
    "/config/src/main.ts": "export const x = 1;",
    "/config/src/utils.ts": "export const y = 2;",
    "/config/README.md": "# Readme",
    "/config/docs/guide.md": "## Guide",
    "/config/.hidden": "hidden",
  });

  test("buildSingle reads single file", () => {
    const section = { tag: "ctx", type: "single" as const, path: "context.txt" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["ctx"]),
      fs
    );
    expect(result).toContain("<file path=\"context.txt\">");
    expect(result).toContain("Project context content");
    expect(result).toContain("</file>");
  });

  test("buildSingle handles missing file gracefully", () => {
    const section = { tag: "ctx", type: "single" as const, path: "missing.txt" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["ctx"]),
      fs
    );
    expect(result).toContain("Warning: File not found");
  });

  test("buildFiles reads all files in directory with extension filter", () => {
    const section = { tag: "src", type: "files" as const, path: "src", extensions: [".ts"] };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["src"]),
      fs
    );
    expect(result).toContain("<file path=\"src/main.ts\">");
    expect(result).toContain("<file path=\"src/utils.ts\">");
    expect(result).toContain("export const x = 1");
    expect(result).toContain("export const y = 2");
  });

  test("buildFiles respects exclude list", () => {
    const testFs = createMockFS({
      "/config/src/main.ts": "export const x = 1;",
      "/config/src/test.ts": "test",
    });
    const section = { tag: "src", type: "files" as const, path: "src", exclude: ["test.ts"] };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["src"]),
      testFs
    );
    expect(result).toContain("main.ts");
    expect(result).not.toContain("test.ts");
  });

  test("buildGlob matches recursive patterns", () => {
    const section = { tag: "md", type: "glob" as const, path: "**/*.md" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["md"]),
      fs
    );
    expect(result).toContain("README.md");
    expect(result).toContain("docs/guide.md");
  });

  test("buildGlob matches single file pattern", () => {
    const testFs = createMockFS({
      "/config/single.md": "Single markdown",
    });
    const section = { tag: "md", type: "glob" as const, path: "single.md" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["md"]),
      testFs
    );
    expect(result).toContain("single.md");
  });
});

describe("mega-prompt - Glob Matching", () => {
  const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/" };
  const fs = createMockFS({
    "/a.txt": "a",
    "/dir/b.txt": "b",
    "/dir/sub/c.txt": "c",
    "/dir/sub/deep/d.txt": "d",
    "/other/x.txt": "x",
  });
  // The prompt's own instructions show a literal `<file path="...">` example; skip it.
  const includedPaths = (prompt: string) =>
    [...prompt.matchAll(/<file path="([^"]*)">/g)].map(m => m[1]).filter(p => p !== "...");

  test("globWalk matches ** recursively", () => {
    const section = { tag: "all", type: "glob" as const, path: "**/*.txt" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["all"]),
      fs
    );
    expect(result).toContain("a.txt");
    expect(result).toContain("dir/b.txt");
    expect(result).toContain("dir/sub/c.txt");
    expect(result).toContain("dir/sub/deep/d.txt");
    expect(result).toContain("other/x.txt");
  });

  test("a trailing bare ** collects every file below the directory", () => {
    // `dir/**` used to match nothing at all, which is the one thing nobody
    // writing a recursive glob intends. It must behave as `dir/**/*`.
    const section = { tag: "all", type: "glob" as const, path: "dir/**" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["all"]),
      fs
    );
    // Exact list, not toContain: each file must appear once, not once per level.
    expect(includedPaths(result)).toEqual(["dir/b.txt", "dir/sub/c.txt", "dir/sub/deep/d.txt"]);
  });

  test("a bare ** at the root collects every file at any depth", () => {
    const section = { tag: "all", type: "glob" as const, path: "**" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["all"]),
      fs
    );
    expect(includedPaths(result)).toEqual([
      "a.txt",
      "dir/b.txt",
      "dir/sub/c.txt",
      "dir/sub/deep/d.txt",
      "other/x.txt",
    ]);
  });

  test("globWalk matches specific directory", () => {
    const section = { tag: "sub", type: "glob" as const, path: "dir/sub/*.txt" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["sub"]),
      fs
    );
    expect(result).toContain("dir/sub/c.txt");
    expect(result).not.toContain("dir/sub/deep/d.txt");
  });

  test("globWalk handles wildcards in segments", () => {
    const section = { tag: "wild", type: "glob" as const, path: "dir/*/*.txt" };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["wild"]),
      fs
    );
    expect(result).toContain("dir/sub/c.txt");
    expect(result).not.toContain("dir/b.txt");
  });
});

describe("mega-prompt - Command Execution", () => {
  const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config" };
  const fs = createMockFS({});

  test("buildCommand runs command and captures stdout", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("command output"),
      stderr: new TextEncoder().encode(""),
    }));

    const section = { tag: "cmd", type: "command" as const, command: ["echo", "hello"] };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["cmd"]),
      fs,
      mockSpawn
    );
    expect(result).toContain("command output");
    expect(mockSpawn).toHaveBeenCalledWith(["echo", "hello"], expect.any(Object));
  });

  test("buildCommand handles command failure", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 1,
      stdout: new TextEncoder().encode(""),
      stderr: new TextEncoder().encode("error message"),
    }));

    const section = { tag: "cmd", type: "command" as const, command: ["false"] };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["cmd"]),
      fs,
      mockSpawn
    );
    expect(result).toContain("Error: command exited 1");
    expect(result).toContain("error message");
  });

  test("buildCommand handles spawn exception", () => {
    const mockSpawn = mock((cmd: string[]) => { throw new Error("spawn failed"); });

    const section = { tag: "cmd", type: "command" as const, command: ["bad"] };
    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["cmd"]),
      fs,
      mockSpawn
    );
    expect(result).toContain("Error: command failed");
  });
});

describe("mega-prompt - Convert Functionality", () => {
  const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config" };
  const fs = createMockFS({
    "/config/input.txt": "original content",
  });

  test("buildConverted uses custom converter from config", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("converted content"),
      stderr: new TextEncoder().encode(""),
    }));

    const section = {
      tag: "conv",
      type: "single" as const,
      path: "input.txt",
      convert: { engine: "custom", to: "markdown" },
    };

    const cfg = {
      ...testConfig,
      sections: [section],
      converters: { custom: ["my-converter", "{input}", "--to", "{to}"] },
    };

    const result = assemblePrompt(cfg, new Set(["conv"]), fs, mockSpawn);
    expect(result).toContain("converted content");
    expect(mockSpawn).toHaveBeenCalledWith(
      ["my-converter", "/config/input.txt", "--to", "markdown"],
      expect.any(Object)
    );
  });

  test("buildConverted uses built-in pandoc engine", () => {
    const mockSpawn = (cmd: string[]) => {
      console.log("MOCK SPAWN CALLED WITH:", cmd);
      // Match pandoc command with bun and pandac.ts
      if (cmd[0] === "bun" && cmd.includes("--input") && cmd.includes("/config/doc.md")) {
        return { exitCode: 0, stdout: new TextEncoder().encode("# Converted"), stderr: new TextEncoder().encode("") };
      }
      return { exitCode: 1, stdout: new TextEncoder().encode(""), stderr: new TextEncoder().encode(`No mock for command: ${cmd.join(" ")}`) };
    };
    const mockSpawnFn = mock(mockSpawn);

    const testFs = createMockFS({
      "/config/doc.md": "# Original",
    });

    // Use a config without the pandoc converter in registry
    const testConfigNoConverters = { ...testConfig, converters: {} };
    const section = {
      tag: "conv",
      type: "single" as const,
      path: "doc.md",
      convert: { engine: "pandoc", to: "html" },
    };

    const result = assemblePrompt(
      { ...testConfigNoConverters, sections: [section] },
      new Set(["conv"]),
      testFs,
      mockSpawnFn
    );
    expect(result).toContain("# Converted");
    // Just verify it runs pandoc command with bun and pandac.ts
    expect(mockSpawnFn).toHaveBeenCalledWith(
      expect.arrayContaining(["bun", "--input", "/config/doc.md", "--from", "markdown", "--to", "html"]),
      expect.any(Object)
    );
  });

  test("buildConverted falls back to raw on failure", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 1,
      stdout: new TextEncoder().encode(""),
      stderr: new TextEncoder().encode("conversion failed"),
    }));

    const section = {
      tag: "conv",
      type: "single" as const,
      path: "input.txt",
      convert: { engine: "pandoc", fallback: "raw" },
    };

    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["conv"]),
      fs,
      mockSpawn
    );
    expect(result).toContain("original content");
    expect(result).toContain("<file path=\"input.txt\">");
  });

  test("buildConverted returns error when no fallback", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 1,
      stdout: new TextEncoder().encode(""),
      stderr: new TextEncoder().encode("conversion failed"),
    }));

    const section = {
      tag: "conv",
      type: "single" as const,
      path: "input.txt",
      convert: { engine: "pandoc" },
    };

    const result = assemblePrompt(
      { ...testConfig, sections: [section] },
      new Set(["conv"]),
      fs,
      mockSpawn
    );
    expect(result).toContain("Error: converter failed");
    expect(result).not.toContain("original content");
  });

  test("an unconfigured converter engine is reported per file, not silently skipped", () => {
    // Only registry entries and pandoc/pandac have a command; anything else has to
    // surface as a visible error block rather than an empty section.
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("never used"),
      stderr: new TextEncoder().encode(""),
    }));

    const section = {
      tag: "conv",
      type: "single" as const,
      path: "input.txt",
      convert: { engine: "libreoffice", to: "markdown" },
    };

    const result = assemblePrompt(
      { ...testConfig, converters: {}, sections: [section] },
      new Set(["conv"]),
      fs,
      mockSpawn
    );
    expect(result).toContain("[Error: unknown converter engine 'libreoffice']");
    expect(result).not.toContain("never used");
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  test("convert.args are appended after the template's {args} placeholder", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("converted"),
      stderr: new TextEncoder().encode(""),
    }));

    const section = {
      tag: "conv",
      type: "single" as const,
      path: "input.txt",
      convert: { engine: "custom", to: "markdown", args: ["--columns", "80"] },
    };

    assemblePrompt(
      { ...testConfig, sections: [section], converters: { custom: ["my-converter", "{input}", "{args}"] } },
      new Set(["conv"]),
      fs,
      mockSpawn
    );
    expect(mockSpawn).toHaveBeenCalledWith(
      ["my-converter", "/config/input.txt", "--columns", "80"],
      expect.any(Object)
    );
  });

  test("a files convert section converts only the extension-filtered, non-excluded files", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode(`converted ${cmd[1]}`),
      stderr: new TextEncoder().encode(""),
    }));
    const testFs = createMockFS({
      "/config/docs/a.md": "# A",
      "/config/docs/b.md": "# B",
      "/config/docs/skip.md": "# skip",
      "/config/docs/notes.txt": "plain",
    });

    const section = {
      tag: "conv",
      type: "files" as const,
      path: "docs",
      extensions: [".md"],
      exclude: ["skip.md"],
      convert: { engine: "custom", to: "markdown" },
    };

    const result = assemblePrompt(
      { ...testConfig, sections: [section], converters: { custom: ["conv", "{input}"] } },
      new Set(["conv"]),
      testFs,
      mockSpawn
    );
    expect(result).toContain("converted /config/docs/a.md");
    expect(result).toContain("converted /config/docs/b.md");
    expect(result).not.toContain("skip.md");
    expect(result).not.toContain("notes.txt");
  });

  test("a glob convert section converts every match and labels each with its format", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("converted body"),
      stderr: new TextEncoder().encode(""),
    }));
    const testFs = createMockFS({
      "/config/a.md": "# A",
      "/config/docs/b.md": "# B",
    });

    const section = {
      tag: "conv",
      type: "glob" as const,
      path: "**/*.md",
      convert: { engine: "custom", to: "html" },
    };

    const result = assemblePrompt(
      { ...testConfig, sections: [section], converters: { custom: ["conv", "{input}"] } },
      new Set(["conv"]),
      testFs,
      mockSpawn
    );
    // The extension is mapped to a source format and echoed in the provenance comment.
    expect(result).toContain("<!-- converted from a.md (markdown→html) -->");
    expect(result).toContain("<!-- converted from docs/b.md (markdown→html) -->");
    expect(mockSpawn).toHaveBeenCalledTimes(2);
  });

  test("a convert section matching no files reports that instead of an empty block", () => {
    const mockSpawn = mock(() => ({ exitCode: 0, stdout: new TextEncoder().encode(""), stderr: new TextEncoder().encode("") }));
    const testFs = createMockFS({ "/config/other.txt": "unrelated" });

    const section = {
      tag: "conv",
      type: "files" as const,
      path: "empty-dir",
      convert: { engine: "custom", to: "markdown" },
    };

    const result = assemblePrompt(
      { ...testConfig, sections: [section], converters: { custom: ["conv", "{input}"] } },
      new Set(["conv"]),
      testFs,
      mockSpawn
    );
    expect(result).toContain("[Error: no input files matched for convert section 'conv']");
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  test("the pandac engine passes convert.args through as --args", () => {
    const mockSpawn = mock((cmd: string[]) => ({
      exitCode: 0,
      stdout: new TextEncoder().encode("# Converted"),
      stderr: new TextEncoder().encode(""),
    }));
    const testFs = createMockFS({ "/config/doc.md": "# Original" });

    const section = {
      tag: "conv",
      type: "single" as const,
      path: "doc.md",
      convert: { engine: "pandac", to: "html", args: ["--wrap=none"] },
    };

    assemblePrompt({ ...testConfig, converters: {}, sections: [section] }, new Set(["conv"]), testFs, mockSpawn);
    expect(mockSpawn).toHaveBeenCalledWith(
      expect.arrayContaining(["bun", "--input", "/config/doc.md", "--from", "markdown", "--to", "html", "--args", "--wrap=none"]),
      expect.any(Object)
    );
  });
});

describe("mega-prompt - Sanitization", () => {
  const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config" };

  test("assemblePrompt applies sanitization rules", () => {
    const testFs = createMockFS({
      "/config/secret.txt": "API_KEY=sk-12345",
    });
    const cfg = {
      ...testConfig,
      sections: [{ tag: "sec", type: "single" as const, path: "secret.txt" }],
      sanitization: [
        { pattern: "sk-[a-z0-9]+", replacement: "[REDACTED]" },
      ],
    };
    const result = assemblePrompt(cfg, new Set(["sec"]), testFs);
    expect(result).toContain("[REDACTED]");
    expect(result).not.toContain("sk-12345");
  });

  test("sanitization supports case-insensitive flag", () => {
    const testFs = createMockFS({
      "/config/file.txt": "SECRET_PASSWORD=abc",
    });
    const cfg = {
      ...testConfig,
      sections: [{ tag: "f", type: "single" as const, path: "file.txt" }],
      sanitization: [
        { pattern: "secret", replacement: "[HIDDEN]", flags: "i" },
      ],
    };
    const result = assemblePrompt(cfg, new Set(["f"]), testFs);
    expect(result).toContain("[HIDDEN]");
  });

  test("sanitization supports multiline flag", () => {
    const testFs = createMockFS({
      "/config/file.txt": "line1\nline2\nline3",
    });
    const cfg = {
      ...testConfig,
      sections: [{ tag: "f", type: "single" as const, path: "file.txt" }],
      sanitization: [
        { pattern: "^line2$", replacement: "REPLACED", flags: "m" },
      ],
    };
    const result = assemblePrompt(cfg, new Set(["f"]), testFs);
    expect(result).toContain("REPLACED");
    expect(result).toContain("line1");
    expect(result).toContain("line3");
  });
});

describe("mega-prompt - Prompt Assembly", () => {
  test("assemblePrompt includes main prompt", () => {
    const cfg = { ...SAMPLE_CONFIG, main_prompt: "Main prompt here", _config_dir: "/test" };
    const result = assemblePrompt(cfg, new Set(), createMockFS({}));
    expect(result).toContain("Main prompt here");
  });

  test("assemblePrompt includes only selected sections", () => {
    const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config" };
    const testFs = createMockFS({
      "/config/a.txt": "Content A",
      "/config/b.txt": "Content B",
    });
    const cfg = {
      ...testConfig,
      sections: [
        { tag: "a", type: "single" as const, path: "a.txt" },
        { tag: "b", type: "single" as const, path: "b.txt" },
      ],
    };
    const result = assemblePrompt(cfg, new Set(["a"]), testFs);
    expect(result).toContain("Content A");
    expect(result).not.toContain("Content B");
  });

  test("assemblePrompt injects section roles when enabled", () => {
    const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config" };
    const testFs = createMockFS({
      "/config/a.txt": "Content A",
    });
    const cfg = {
      ...testConfig,
      sections: [
        { tag: "a", type: "single" as const, path: "a.txt", impact: "Important context" },
      ],
      inject_section_roles: true,
    };
    const result = assemblePrompt(cfg, new Set(["a"]), testFs);
    expect(result).toContain("[SECTIONS]");
    expect(result).toContain("<a> — Important context");
  });

  const bundledFileConfig = (extra: Record<string, unknown> = {}) => ({
    ...SAMPLE_CONFIG,
    _config_dir: "/config",
    sections: [{ tag: "a", type: "single" as const, path: "a.txt", impact: "Important context" }],
    ...extra,
  });
  const bundledFs = () => createMockFS({ "/config/a.txt": "Content A" });

  test("assemblePrompt explains that selected files are already bundled", () => {
    const result = assemblePrompt(bundledFileConfig(), new Set(["a"]), bundledFs());
    expect(result).toContain("[BUNDLE INSTRUCTIONS]");
    expect(result).toContain("preassembled snapshot of the configured input files");
    expect(result).toContain("using unified diff syntax");
    expect(result).toContain('<file path="a.txt">');
    expect(result.indexOf("[BUNDLE INSTRUCTIONS]")).toBeLessThan(result.indexOf('<file path="a.txt">'));
  });

  test("the completion-mode preamble does not mention tools", () => {
    const result = assemblePrompt(bundledFileConfig({ submission: { mode: "completion" } }), new Set(["a"]), bundledFs());
    const preamble = result.slice(result.indexOf("[BUNDLE INSTRUCTIONS]"), result.indexOf("[/BUNDLE INSTRUCTIONS]"));
    expect(preamble).toContain("Execution mode: one-shot completion");
    expect(preamble).toContain("do not claim that they were made");
    expect(preamble.toLowerCase()).not.toContain("tool");
    expect(preamble).not.toContain("reread");
  });

  test("the agent-mode preamble names the enabled tools without conditionals", () => {
    const readOnly = assemblePrompt(bundledFileConfig({ submission: { mode: "agent" } }), new Set(["a"]), bundledFs());
    expect(readOnly).toContain("agent run with these tools: read.");
    expect(readOnly).toContain("do not fetch or reread an item merely to retrieve content that is shown below");
    expect(readOnly).toContain("Use the read tool only for inputs not included here");
    expect(readOnly).toContain("There are no write or edit tools");
    expect(readOnly).not.toContain("If a read tool is available");
    expect(readOnly).not.toContain("are unavailable");

    const full = assemblePrompt(
      bundledFileConfig({ submission: { mode: "agent" }, agent: { tools: { read: { enabled: false }, bash: { enabled: true }, edit: { enabled: true } } } }),
      new Set(["a"]),
      bundledFs()
    );
    expect(full).toContain("agent run with these tools: bash, edit.");
    expect(full).toContain("There is no read tool");
    expect(full).not.toContain("There are no write or edit tools");
  });

  test("assemblePrompt does not inject roles when disabled", () => {
    const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config" };
    const testFs = createMockFS({
      "/config/a.txt": "Content A",
    });
    const cfg = {
      ...testConfig,
      sections: [
        { tag: "a", type: "single" as const, path: "a.txt", impact: "Important context" },
      ],
      inject_section_roles: false,
    };
    const result = assemblePrompt(cfg, new Set(["a"]), testFs);
    expect(result).not.toContain("[SECTIONS]");
  });

  test("assemblePrompt respects max_file_chars clipping", () => {
    const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config", max_file_chars: 100 };
    const longContent = "x".repeat(1000);
    const testFs = createMockFS({
      "/config/long.txt": longContent,
    });
    const cfg = {
      ...testConfig,
      sections: [{ tag: "long", type: "single" as const, path: "long.txt" }],
    };
    const result = assemblePrompt(cfg, new Set(["long"]), testFs);
    expect(result).toContain("truncated");
    expect(result).not.toContain(longContent);

    // Bound the rendered section against a short-content baseline (same preamble/wrapper
    // overhead) plus max_file_chars, so this catches a truncation regression regardless of
    // unrelated preamble-text changes.
    const shortFs = createMockFS({ "/config/long.txt": "x" });
    const baseline = assemblePrompt(cfg, new Set(["long"]), shortFs);
    expect(result.length).toBeLessThan(baseline.length + testConfig.max_file_chars + 100);
  });

  test("assemblePrompt uses section-specific max_file_chars", () => {
    const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config", max_file_chars: 1000 };
    const content = "x".repeat(500);
    const testFs = createMockFS({
      "/config/section.txt": content,
    });
    const cfg = {
      ...testConfig,
      sections: [{ tag: "s", type: "single" as const, path: "section.txt", max_file_chars: 100 }],
    };
    const result = assemblePrompt(cfg, new Set(["s"]), testFs);
    expect(result).toContain("truncated");
  });

  test("assemblePrompt uses default section inclusion", () => {
    const testConfig = { ...SAMPLE_CONFIG, _config_dir: "/config" };
    const testFs = createMockFS({
      "/config/default.txt": "Default section",
      "/config/optional.txt": "Optional section",
    });
    const cfg = {
      ...testConfig,
      sections: [
        { tag: "default", type: "single" as const, path: "default.txt", default: true },
        { tag: "optional", type: "single" as const, path: "optional.txt", default: false },
      ],
    };
    // Empty set = use defaults (this is handled by CLI, not assemblePrompt directly)
    // assemblePrompt itself doesn't auto-include defaults; that's done by the CLI
    // So we test that when we explicitly include default tags, they work
    const defaultTags = new Set(cfg.sections!.filter(s => s.default !== false).map(s => s.tag));
    const result = assemblePrompt(cfg, defaultTags, testFs);
    expect(result).toContain("Default section");
    expect(result).not.toContain("Optional section");
  });
});

describe("mega-prompt - Integration", () => {
  test("full config assembles correctly", () => {
    const testFs = createMockFS({
      "/config/main.txt": "Main content",
      "/config/src/a.ts": "export const a = 1;",
      "/config/src/b.ts": "export const b = 2;",
      "/config/docs/readme.md": "# Docs",
      "/config/secrets.env": "API_KEY=test",
    });

    const cfg = {
      ...SAMPLE_CONFIG,
      _config_dir: "/config",
      main_prompt: "Analyze this project:",
      sections: [
        { tag: "main", type: "single" as const, path: "main.txt", impact: "Main entry point" },
        { tag: "src", type: "files" as const, path: "src", extensions: [".ts"], impact: "Source files" },
        { tag: "docs", type: "glob" as const, path: "**/*.md", impact: "Documentation" },
        { tag: "secrets", type: "single" as const, path: "secrets.env", impact: "Secrets" },
      ],
      sanitization: [{ pattern: "API_KEY=\\w+", replacement: "API_KEY=[REDACTED]" }],
      inject_section_roles: true,
    };

    const result = assemblePrompt(cfg, new Set(["main", "src", "docs", "secrets"]), testFs);
    
    expect(result).toContain("Analyze this project:");
    expect(result).toContain("[SECTIONS]");
    expect(result).toContain("<main> — Main entry point");
    expect(result).toContain("<src> — Source files");
    expect(result).toContain("<docs> — Documentation");
    expect(result).toContain("Main content");
    expect(result).toContain("export const a = 1");
    expect(result).toContain("export const b = 2");
    expect(result).toContain("# Docs");
    expect(result).toContain("API_KEY=[REDACTED]");
    expect(result).not.toContain("API_KEY=test");
  });
});
