#!/usr/bin/env bash
# Deploy the pushed OpenAgentOps image onto an EC2 host over SSH.
# Called by Jenkins with sshagent(['ec2-ssh-key']); can also be run manually.
# Required env: EC2_HOST, EC2_USER, IMAGE_NAME, IMAGE_TAG.
set -euo pipefail

: "${EC2_HOST:?EC2_HOST is required}"
: "${EC2_USER:=ec2-user}"
: "${IMAGE_NAME:?IMAGE_NAME is required}"
: "${IMAGE_TAG:=latest}"

ssh -o StrictHostKeyChecking=accept-new "${EC2_USER}@${EC2_HOST}" bash -s -- "${IMAGE_NAME}" "${IMAGE_TAG}" <<'REMOTE'
set -euo pipefail
IMAGE_NAME="$1"
IMAGE_TAG="$2"

# Install Docker if missing (Amazon Linux 2023).
if ! command -v docker >/dev/null 2>&1; then
  sudo dnf install -y docker
  sudo systemctl enable --now docker
  sudo usermod -aG docker "$USER" || true
fi

# Docker Hub credentials come from the environment on the host.
if [ -n "${DOCKERHUB_LOGIN:-}" ] && [ -n "${DOCKERHUB_TOKEN:-}" ]; then
  echo "$DOCKERHUB_TOKEN" | sudo docker login -u "$DOCKERHUB_LOGIN" --password-stdin
fi

sudo docker pull "${IMAGE_NAME}:${IMAGE_TAG}"
sudo docker tag "${IMAGE_NAME}:${IMAGE_TAG}" "${IMAGE_NAME}:latest"

# Zero-downtime-ish restart: stop old, start new with restart policy.
sudo docker rm -f openagentops || true
sudo docker run -d --name openagentops --restart unless-stopped \
  -p 4111:4111 \
  --env-file /opt/openagentops/.env \
  "${IMAGE_NAME}:${IMAGE_TAG}"

# Health check (best effort).
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:4111/ui >/dev/null 2>&1; then
    echo "OpenAgentOps healthy on ${EC2_HOST}:4111"
    exit 0
  fi
  sleep 3
done
echo "WARNING: /ui did not answer within 60s — check 'sudo docker logs openagentops'" >&2
REMOTE
