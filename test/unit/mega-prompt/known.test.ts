import { test, expect, describe } from "bun:test";
import { buildKnownBlock, applyKnownOverrides, assemblePrompt } from "../../../src/mega-prompt.ts";
import { withMockFS } from "../../test-utils.ts";
import type { MegaPromptConfig } from "../../../src/mega-prompt.ts";

function cfgWith(known: MegaPromptConfig["known"], sections: MegaPromptConfig["sections"] = []): MegaPromptConfig {
  return { name: "T", main_prompt: "MAIN", sections, known, _config_dir: "/" };
}

describe("known block - construction", () => {
  test("returns null when absent or disabled", () => {
    withMockFS({}, (fs) => {
      expect(buildKnownBlock(cfgWith(undefined), fs)).toBeNull();
      expect(buildKnownBlock(cfgWith({ enabled: false, items: ["x"] }), fs)).toBeNull();
    });
  });

  test("returns null when enabled but no body source", () => {
    withMockFS({}, (fs) => {
      expect(buildKnownBlock(cfgWith({ enabled: true }), fs)).toBeNull();
      expect(buildKnownBlock(cfgWith({ enabled: true, items: [] }), fs)).toBeNull();
    });
  });

  test("reads path relative to the config directory", () => {
    withMockFS({ "/notes/known.md": "already settled\n" }, (fs) => {
      const block = buildKnownBlock(cfgWith({ enabled: true, path: "notes/known.md" }), fs);
      expect(block).toBe("<known>\nalready settled\n</known>");
    });
  });

  test("renders inline items as bullets", () => {
    withMockFS({}, (fs) => {
      const block = buildKnownBlock(cfgWith({ enabled: true, items: ["one", "two"] }), fs);
      expect(block).toBe("<known>\n- one\n- two\n</known>");
    });
  });

  test("path and items combine, in that order", () => {
    withMockFS({ "/k.md": "from file" }, (fs) => {
      const block = buildKnownBlock(cfgWith({ enabled: true, path: "k.md", items: ["inline"] }), fs);
      expect(block).toBe("<known>\nfrom file\n\n- inline\n</known>");
    });
  });

  test("preamble precedes and instruction follows the body", () => {
    withMockFS({}, (fs) => {
      const block = buildKnownBlock(
        cfgWith({ enabled: true, items: ["x"], preamble: "BEFORE", instruction: "AFTER" }),
        fs
      );
      expect(block).toBe("<known>\nBEFORE\n\n- x\n\nAFTER\n</known>");
    });
  });

  test("contributes no wording of its own", () => {
    withMockFS({}, (fs) => {
      const block = buildKnownBlock(cfgWith({ enabled: true, items: ["x"] }), fs)!;
      expect(block).toBe("<known>\n- x\n</known>");
    });
  });

  test("honours a custom tag", () => {
    withMockFS({}, (fs) => {
      const block = buildKnownBlock(cfgWith({ enabled: true, tag: "settled", items: ["x"] }), fs);
      expect(block).toBe("<settled>\n- x\n</settled>");
    });
  });

  test("missing file degrades to a warning rather than throwing", () => {
    withMockFS({}, (fs) => {
      const block = buildKnownBlock(cfgWith({ enabled: true, path: "gone.md" }), fs)!;
      expect(block).toContain("[Warning: File not found");
    });
  });
});

describe("known block - placement", () => {
  const section = { tag: "s", type: "single" as const, path: "f.txt" };

  test("defaults to top, immediately after main_prompt", () => {
    withMockFS({ "/f.txt": "BODY" }, (fs) => {
      const cfg = cfgWith({ enabled: true, items: ["k"] }, [section]);
      const prompt = assemblePrompt(cfg, new Set(["s"]), fs);
      expect(prompt.indexOf("<known>")).toBeGreaterThan(prompt.indexOf("MAIN"));
      expect(prompt.indexOf("<known>")).toBeLessThan(prompt.indexOf("BODY"));
    });
  });

  test("position bottom places it after the last section", () => {
    withMockFS({ "/f.txt": "BODY" }, (fs) => {
      const cfg = cfgWith({ enabled: true, position: "bottom", items: ["k"] }, [section]);
      const prompt = assemblePrompt(cfg, new Set(["s"]), fs);
      expect(prompt.indexOf("<known>")).toBeGreaterThan(prompt.indexOf("BODY"));
    });
  });

  test("absent block leaves the prompt unchanged", () => {
    withMockFS({ "/f.txt": "BODY" }, (fs) => {
      const prompt = assemblePrompt(cfgWith(undefined, [section]), new Set(["s"]), fs);
      expect(prompt).not.toContain("<known>");
    });
  });

  test("sanitisation applies to the known block too", () => {
    withMockFS({}, (fs) => {
      const cfg = cfgWith({ enabled: true, items: ["token sk-abc123"] });
      cfg.sanitization = [{ pattern: "sk-[A-Za-z0-9]+", replacement: "[REDACTED]" }];
      const prompt = assemblePrompt(cfg, new Set(), fs);
      expect(prompt).toContain("[REDACTED]");
      expect(prompt).not.toContain("sk-abc123");
    });
  });
});

describe("known block - CLI overrides", () => {
  const noop = () => {};

  test("--no-known disables a config-enabled block", () => {
    const cfg = cfgWith({ enabled: true, items: ["x"] });
    applyKnownOverrides(cfg, { noKnown: true }, noop);
    expect(cfg.known?.enabled).toBe(false);
  });

  test("--known enables and replaces the body source", () => {
    const cfg = cfgWith({ enabled: false, path: "old.md", items: ["stale"] });
    applyKnownOverrides(cfg, { known: "new.md" }, noop);
    expect(cfg.known).toMatchObject({ enabled: true, path: "new.md", items: [] });
  });

  test("--no-known wins over --known", () => {
    const cfg = cfgWith({ enabled: true, items: ["x"] });
    applyKnownOverrides(cfg, { known: "new.md", noKnown: true }, noop);
    expect(cfg.known?.enabled).toBe(false);
  });

  test("no override leaves the config untouched", () => {
    const cfg = cfgWith({ enabled: true, path: "k.md", position: "bottom" });
    applyKnownOverrides(cfg, {}, noop);
    expect(cfg.known).toMatchObject({ enabled: true, path: "k.md", position: "bottom" });
  });

  test("reports the enabled block and its position", () => {
    const lines: string[] = [];
    applyKnownOverrides(cfgWith({ enabled: true, path: "k.md" }), {}, m => lines.push(m));
    expect(lines[0]).toContain("k.md");
    expect(lines[0]).toContain("top");
  });

  test("stays silent when the block is disabled", () => {
    const lines: string[] = [];
    applyKnownOverrides(cfgWith({ enabled: false }), {}, m => lines.push(m));
    expect(lines).toHaveLength(0);
  });

  test("tolerates a config with no known block", () => {
    const cfg = cfgWith(undefined);
    applyKnownOverrides(cfg, {}, noop);
    expect(cfg.known?.enabled).toBeFalsy();
  });
});
