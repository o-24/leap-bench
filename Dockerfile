# Image for one eval run: the run controller (src/run/controller.ts) and the runner it spawns (src/run/runner.ts).
# Build with `bun run runner:build`; the host daemon (LEAP_RUN_MODE=docker) starts one container per run from it.
# Secrets are not baked in: the host daemon mounts the agent's .env at /app/.env.
FROM oven/bun:1.4.3-debian

ARG STEEL_VERSION=v0.4.4
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && arch=$([ "$TARGETARCH" = "arm64" ] && echo aarch64 || echo x86_64) \
 && curl -fsSL "https://github.com/steel-dev/cli/releases/download/${STEEL_VERSION}/steel-cli-${arch}-unknown-linux-gnu.tar.gz" \
    | tar -xz -C /tmp \
 && install -m 755 "$(find /tmp -name steel -type f | head -1)" /usr/local/bin/steel \
 && rm -rf /tmp/* /var/lib/apt/lists/* \
 && steel --version

# Claude Code CLI: the browser subagents and the browser reviewer run on `claude -p` (src/agent/claude-cli.ts).
# Auth comes from CLAUDE_CODE_OAUTH_TOKEN (`claude setup-token`) in the mounted .env.
ARG CLAUDE_VERSION=2.1.330
RUN curl -fsSL https://claude.ai/install.sh | bash -s "${CLAUDE_VERSION}" \
 && install -m 755 "$(readlink -f /root/.local/bin/claude)" /usr/local/bin/claude \
 && rm -rf /root/.local /root/.claude /root/.claude.json \
 && claude --version

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY src ./src

# The container runs as the host daemon's uid (so run folders stay owned by it), which has no home here.
ENV HOME=/tmp NODE_ENV=production PORT=8080 DISABLE_AUTOUPDATER=1
EXPOSE 8080
CMD ["bun", "src/run/controller.ts"]
