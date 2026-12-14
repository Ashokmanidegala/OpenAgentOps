# OpenAgentOps

An open-source agentic DevOps platform. Local-first on an 8 GB laptop today, AWS later.
Built with **Mastra** (TypeScript, Apache 2.0) and designed around a small CPU-only model.

## What is implemented

- **8 registered agents** — Supervisor, Knowledge, Code/IaC, Release, Deploy, SRE, Security, FinOps
- **3 durable workflows** — change delivery, incident response, and repo → production intake, all with human approval gates
- **Repo → production pipeline** — give it a GitHub URL or local folder; it clones into an isolated workspace, detects the stack, generates Dockerfile/compose, builds the image, smoke-tests it, hardens it (live Trivy CVE scan, secrets scan, healthcheck/logging override, fix proposals), and bundles the result with a readiness report
- **Delivery (Phase 3)** — generates GitHub Actions CI and ArgoCD/K8s manifests; with `openPr: true` and `GITHUB_TOKEN` set, commits the generated files to a feature branch and opens a PR on the source repo (bundle-only fallback otherwise)
- **Policy engine** — OPA/Rego when available, identical TypeScript rules offline
- **Local RAG** — four markdown runbooks with deterministic keyword retrieval (no embedding model needed)
- **DevOps tools** — OpenTofu plan summary, build proposal, Trivy scan, GitOps proposal, Prometheus SLO query, cost report
- **Audit trail** — append-only JSONL and LibSQL workflow snapshots

## The change workflow

```
request → intake → knowledge → plan → guard → approve → build → verify → deliver
                      │           │       │        │         │        │
                   runbooks   supervisor   OPA    suspend  build+  SLO+
                                                    /resume  scan   FinOps
```

`approve` uses Mastra's native `suspend()` / `resume()`. A suspended run is stored in
LibSQL and can be resumed after a process restart.

## The incident workflow

```
alert → triage → guard → approve → remediate → postmortem → deliver
          │                          │
       SLO + runbook            high severity only
```

Remediation writes a rollback/escalation ticket. It never mutates production.

## Model configuration (Gemini-first)

Agents resolve their model per-agent: `SUPERVISOR_MODEL` / `CODE_IAC_MODEL` /
`SECURITY_MODEL` (strong agents) and `WORKER_MODEL` (routine agents), falling
back to `MASTRA_MODEL`, then to a local Ollama endpoint (`qwen2.5-coder:3b`).

The current `.env` uses Gemini via API key — all agents on
`google/gemini-3.8-flash`. Pro-class models (`gemini-3.1-pro-preview`,
`gemini-2.5-pro`) were tested but returned zero-quota / retired errors on the
free tier; point the strong-agent vars at a Pro model once billing is enabled.
See `.env.example`. The key itself lives only in the gitignored `.env`.

Workflow graphs still own control flow and every external action goes through
a typed MCP tool, so even on a small model the platform stays safe. If the
model endpoint is unreachable, the plan step falls back to a deterministic
plan and the run still completes.

## Quick start

```bash
npm install
npm run check          # TypeScript
npm run evals          # 5 policy + retrieval scenarios
npm run demo           # both workflows, including suspend/resume
npm run check:mcp      # verify MCP server -> client -> agents connection
npm run dev            # Mastra Studio at http://localhost:4111
# offline alternative: unset the *_MODEL vars and run `npm run models:pull`
```

Try a blocked request:

```bash
REQUEST="delete production database" npm run demo
```

Optional services run as Docker Compose profiles:

```bash
npm run services:policy         # OPA on :8181
npm run services:observability  # Prometheus on :9090
npm run services:git            # Gitea on :3000
docker compose --profile vector up -d   # Qdrant on :6333 (later RAG upgrade)
```

## Repo → production (Phase 1)

```
source → intake → analyze → plan → guard → approve → transform → build → verify → deliver
(GitHub URL    clone/copy  stack      LLM      OPA     human     Dockerfile  docker  HTTP    tar.gz
 or local dir)  workspace   detection  plan             gate      + compose   build   smoke   bundle
```

```bash
npm run demo:repo -- https://github.com/<user>/<repo>   # or a local folder path
npm run evals:production                                # e2e on the sample fixture
```

Workspaces land in `.data/workspaces/<session>/repo`, bundles in
`.data/bundles/<session>-production.tar.gz`. Generated files never overwrite
existing ones (`Dockerfile.openagentops` if a Dockerfile already exists).
Build/smoke run when the Docker daemon is up; otherwise the bundle is still
delivered with `buildSkipped: true`. Run the bundle with
`docker compose -f docker-compose.prod.yml up --build`.

**Hardening (Phase 2)** runs after smoke verification:
- **CVE scan** — live Trivy scan of the built image (local binary, else the
  official Docker image against a `docker save` tarball; the ~150 MiB vuln DB
  is cached in `.data/trivy-cache` after the first download)
- **Secrets scan** — built-in credential-pattern scanner (AWS/GitHub/OpenAI/
  Google keys, private keys, secret assignments; findings always redacted)
- **Overrides** — `docker-compose.override.yml` (healthcheck + log rotation)
  and `OBSERVABILITY.md` (per-framework metrics guidance)
- **Reports** — `SECURITY-FIXES.md` (upgrade paths + secret remediation) and
  `PRODUCTION-READINESS.md` (stack, build/smoke results, scan counts,
  go-live checklist), both included in the bundle

**AWS deploy (Phase 4)** — with `deployAws: true` the workflow's final
`deploy-aws` step ships the bundle to EC2 over SSH and starts it with Docker
Compose (remote health check included). Infrastructure lives in `infra/aws`
(OpenTofu): VPC, EC2 worker(s) with Docker + Compose preinstalled, IAM role,
private S3 bucket. Plan/apply with `scripts/aws-plan.ps1` (creates the SSH
key pair, pins SSH to your IP /32, dev size 1× t3.medium; set `$env:WORKER_TYPE=t3.micro`
for free-tier). Deploy target comes from `.env` (`AWS_DEPLOY_HOST`,
`AWS_DEPLOY_USER`, `AWS_SSH_KEY`). Verified live in ap-south-1: sample app
deployed and answering HTTP 200 on the instance. Tear down with
`tofu destroy` in `infra/aws`.

**Polish (Phase 5)**
- **Custom UI** at `/ui` on the Mastra server: paste a repo URL, toggle PR/AWS, approve at the gate, watch status by polling, download the bundle. Async jobs (`/ui/api/run|status|approve|bundles`) keep long builds off the server request timeout
- **Vector RAG** — runbooks embedded with Gemini (`gemini-embedding-001`) into LibSQLVector by default or Qdrant when `QDRANT_URL` is set (`npm run rag:index`); `search-runbooks` uses hybrid vector→keyword fallback. Docker not required for the default store
- **Scored evals** (`npm run evals:scored`) — Supervisor scenarios scored deterministically (schema validity, step bounds, risk sanity, destructive-request handling), each call bounded by a 45–60s timeout with fallback

**Delivery (Phase 3)** — the transform step also generates
`.github/workflows/ci.yml` (test → build → Trivy scan → GHCR push on main)
and `argocd/application.yaml` + `k8s/` manifests. A final `deliver-pr` step
honors the optional `openPr` input: with a GitHub source and `GITHUB_TOKEN`
in `.env`, it commits the generated files to `openagentops/production-<session>`
and opens a PR (never the default branch). Without those, it degrades to
bundle-only with an explicit `prReason`. Try it:
`OPEN_PR=true npm run demo:repo -- https://github.com/<user>/<repo>`

## MCP connection

Agents get their tools through the Model Context Protocol instead of imports:

```
src/mastra/mcp/server.ts   MCPServer exposing the 8 DevOps tools
src/mastra/mcp/stdio.ts    stdio entry point (node src/mastra/mcp/stdio.ts)
src/mastra/mcp/client.ts   MCPClient -> listTools() -> passed to agents
```

`src/mastra/index.ts` loads the tools at startup and builds all 8 agents with
them (`devops_inspect-repo`, `devops_search-runbooks`, …). If the MCP server
cannot start, agents fall back to the same tool implementations imported
directly. The server is also registered on the Mastra instance, so external
MCP clients can reach it at `/api/mcp/devops/mcp` when the server runs.

Note: the stdio client spawns `stdio.ts` from the source tree, so it works in
dev/demo. In a bundled production build (`mastra build`), swap the stdio
command for the HTTP endpoint of a deployed MCP server.

## Layout

```
src/mastra/
  agents/           8 narrow agents
  workflows/        change-workflow.ts, incident-workflow.ts
  tools/            inspect-repo.ts, devops-tools.ts
  policies/         rules.ts, opa.ts (offline fallback + OPA client)
  mcp/              server.ts, stdio.ts, client.ts
  knowledge/        runbooks.ts (local retriever)
  config/           model.ts, services.ts
  audit.ts          append-only JSONL
  index.ts          Mastra instance: agents, workflows, storage
knowledge/runbooks/ four operational runbooks
policies/opa/       agent-actions.rego
observability/      prometheus.yml
evals/run.ts        scenario checks
infra/aws/          OpenTofu: VPC, workers, IAM, S3
```

## Local → AWS

| Local | AWS |
|---|---|
| Ollama `/v1` | vLLM on a g5.xlarge with an internal ALB |
| LibSQL file | PostgreSQL on EC2 |
| Markdown runbooks + keyword search | Qdrant + embeddings |
| Regex/OPA fallback | OPA as an authoritative gate |
| `registry.local` demo | Harbor with S3 backend |
| `gitopsChange` proposal file | Gitea PR + ArgoCD sync |
| Docker Compose | Self-managed Kubernetes on EC2 (kops/kubeadm) |

Agent and workflow code does not change — only endpoint configuration.

Apply the AWS substrate with OpenTofu:

```bash
cd infra/aws && tofu init && tofu plan && tofu apply
```

## Remaining work

- Replace keyword retrieval with Qdrant + embeddings
- Replace simulated build/scan/deploy with real Tekton, Trivy, cosign, Harbor, ArgoCD
- Run OPA authoritatively in the delivery workflow
- Add scored datasets and experiments for agent quality
