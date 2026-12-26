#!/usr/bin/env bash
# Run the pushed OpenAgentOps image locally and expose it through a Cloudflare
# Tunnel (no EC2 needed). Called by Jenkins with DEPLOY_TARGET=local-cloudflare,
# or run manually on the Docker host.
# Required env: IMAGE_NAME, IMAGE_TAG. Optional: CLOUDFLARE_TUNNEL_TOKEN
# (named tunnel when set; otherwise a temporary quick tunnel is started).
# cloudflared runs as a Docker container, so no local binary installation is
# needed — this works inside the Jenkins container too.
set -euo pipefail

: "${IMAGE_NAME:?IMAGE_NAME is required}"
: "${IMAGE_TAG:=latest}"

if [ "${SKIP_PULL:-false}" = "true" ]; then
  echo "SKIP_PULL=true — using local image ${IMAGE_NAME}:${IMAGE_TAG}"
else
  docker pull "${IMAGE_NAME}:${IMAGE_TAG}"
fi
docker rm -f openagentops || true

# .env is gitignored, so it is absent from a fresh Jenkins checkout. Pass it
# through only when present; otherwise rely on container/Jenkins env vars.
ENV_ARGS=()
if [ -f .env ]; then
  ENV_ARGS=(--env-file .env)
fi
# Optional host-level env file (e.g. GITHUB_TOKEN for private repo cloning),
# kept outside the git repo and passed through to the deployed container.
if [ -n "${OAO_ENV_FILE:-}" ] && [ -f "${OAO_ENV_FILE}" ]; then
  ENV_ARGS+=(--env-file "${OAO_ENV_FILE}")
fi
docker run -d --name openagentops --restart unless-stopped \
  -p 4111:4111 \
  "${ENV_ARGS[@]}" \
  "${IMAGE_NAME}:${IMAGE_TAG}"

for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:4111/ui >/dev/null 2>&1; then
    echo "OpenAgentOps healthy at http://localhost:4111/ui"
    break
  fi
  sleep 2
done

docker rm -f openagentops-cloudflared || true
if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  docker run -d --name openagentops-cloudflared --restart unless-stopped \
    cloudflare/cloudflared:latest tunnel --no-autoupdate run --token "${CLOUDFLARE_TUNNEL_TOKEN}"
  echo "Named Cloudflare Tunnel started; point its public hostname at http://host.docker.internal:4111"
else
  echo "No CLOUDFLARE_TUNNEL_TOKEN — starting a temporary quick tunnel:"
  docker run -d --name openagentops-cloudflared --restart unless-stopped \
    cloudflare/cloudflared:latest tunnel --no-autoupdate --url http://host.docker.internal:4111
  for i in $(seq 1 15); do
    URL="$(docker logs openagentops-cloudflared 2>&1 | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | head -1 || true)"
    if [ -n "${URL}" ]; then
      echo "Public URL: ${URL}/ui"
      exit 0
    fi
    sleep 2
  done
  echo "Tunnel started; check 'docker logs openagentops-cloudflared' for the public URL." >&2
fi
