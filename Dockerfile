# Mega-Prompt CLI image. Packaging only, not a sandbox: agent-mode tools stay
# unrestricted once enabled and act on whatever is mounted at /repo.
#
#   docker build -t mega-prompt .
#   docker run --rm -it --user "$(id -u):$(id -g)" \
#     -v "$PWD:/repo" -e OPENROUTER_API_KEY \
#     --add-host=host.docker.internal:host-gateway \
#     mega-prompt --config /repo/mega-config.json

FROM oven/bun:1 AS bun

FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  # The mounted repository is usually owned by another uid than the container user.
  && git config --system --add safe.directory '*'
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun

WORKDIR /opt/mega-prompt
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY providers.json tsconfig.json ./
COPY src ./src

# Relative output_dir values resolve from here, so replies land in the mounted repository.
WORKDIR /repo
ENTRYPOINT ["bun", "run", "/opt/mega-prompt/src/cli.ts"]
