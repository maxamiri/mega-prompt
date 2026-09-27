/**
 * Test preload (see bunfig.toml).
 *
 * The suite must pass in a clean checkout, in CI, and in a container, none of
 * which have a `.env`. Bun loads `.env` from the working directory
 * automatically, so on a maintainer's machine these keys were present and the
 * provider lookup succeeded; without them the submission paths that inject a
 * mock fetch and a mock runner still demanded a real key and failed before
 * reaching the mock.
 *
 * These are placeholders: no test performs a real request, so the value is
 * never sent anywhere. Existing values win, so a local run that has a real key
 * keeps using it.
 */

const PLACEHOLDERS: Record<string, string> = {
  OPENROUTER_API_KEY: "test-key-openrouter",
  OPENAI_API_KEY: "test-key-openai",
  ANTHROPIC_API_KEY: "test-key-anthropic",
  GOOGLE_API_KEY: "test-key-google",
  LLM_API_KEY: "test-key-llm",
};

for (const [key, value] of Object.entries(PLACEHOLDERS)) {
  if (!process.env[key]) process.env[key] = value;
}
