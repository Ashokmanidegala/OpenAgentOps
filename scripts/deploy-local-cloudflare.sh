#!/usr/bin/env bash
# Run the pushed OpenAgentOps image locally and expose it through a Cloudflare
# Tunnel (no EC2 needed). Called by Jenkins with DEPLOY_TARGET=local-cloudflare,
# or run manually on the Jenkins host / laptop.
# Required env: IMAGE_NAME, IMAGE_TAG. Optional: CLOUDFLARE_TUNNEL_TOKEN,
# CF_TUNNEL_NAME (quick tunnel when no token is provided).
set -euo pipefail

: "${IMAGE_NAME:?IMAGE_NAME is required}"
: "${IMAGE_TAG:=latest}"

docker pull "${IMAGE_NAME}:${IMAGE_TAG}"
docker rm -f openagentops || true
docker run -d --name openagentops --restart unless-stopped \
  -p 4111:4111 \
  --env-file .env \
  "${IMAGE_NAME}:${IMAGE_TAG}"

# Ensure cloudflared is available (quick tunnel or named token tunnel).
if ! command -v cloudflared >/dev/null 2>&1; then
  echo "cloudflared not found — install it to expose the app via Cloudflare Tunnel." >&2
  echo "  Windows: winget install Cloudflare.cloudflared" >&2
  echo "  Linux:   https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/" >&2
  echo "Local app is still running at http://localhost:4111/ui" >&2
  exit 0
fi

docker rm -f openagentops-cloudflared || true
if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  docker run -d --name openagentops-cloudflared --restart unless-stopped \
    cloudflare/cloudflared:latest tunnel --no-autoupdate run --token "${CLOUDFLARE_TUNNEL_TOKEN}"
  echo "Named Cloudflare Tunnel started; configure its public hostname to http://openagentops:4111"
else
  echo "No CLOUDFLARE_TUNNEL_TOKEN — starting a temporary quick tunnel:"
  docker run --rm --name openagentops-cloudflared \
    cloudflare/cloudflared:latest tunnel --no-autoupdate --url http://host.docker.internal:4111
fi
