# Provider smoke tests

These are small integration tests for verifying that each configured provider
can assemble a prompt, authenticate, submit a request, and save a response.
They call real provider APIs; they are not offline unit tests.

For the normal offline suite, run `bun test`. Its coverage and layout are
described in [`../docs/TEST.md`](../docs/TEST.md).

Run commands from the project root:

```bash
bun run src/cli.ts --config test/openrouter.json
bun run src/cli.ts --config test/openai.json
bun run src/cli.ts --config test/anthropic.json
bun run src/cli.ts --config test/google.json
```

Each test uses `question.md`, asks `What is 2 + 2?`, and requests only the
final answer. Results are written to `test/output/` with timestamped filenames.

Current model IDs are `nemotron-3.5-lightning:free` for OpenRouter,
`gpt-5.6-luna` for OpenAI, `claude-haiku-4-5-20251001` for Anthropic, and
`gemini-3.7-flash` for Google. Model availability can change, so use
`--show-models --provider <name>` to refresh them.

Requirements:

- The relevant API key must be present in the project `.env`.
- Network access is required.
- The model ID in the corresponding JSON file must be available to that
  provider account.

The OpenRouter test disables request-level ZDR (`enforce_zdr: false`) because
the free test model may not have a ZDR endpoint. OpenRouter account-level
privacy settings may still apply.

These tests are intentionally smoke tests: a successful HTTP response verifies
the provider integration, while the saved response should be checked for a
small expected answer such as `4`.
