# Jenkins controller/agent image with the tools OpenAgentOps Jenkinsfile needs:
# Node 24 + npm, Docker CLI (host Docker socket is mounted at runtime), bash, git.
FROM jenkins/jenkins:lts

COPY --from=node:24-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
COPY --from=docker:cli /usr/local/bin/docker /usr/local/bin/docker

USER root
RUN ln -sf /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && \
    ln -sf /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
USER jenkins
