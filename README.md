# OpenAgentOps

An open-source agentic DevOps platform. Local-first on an 8 GB laptop, deployable
to EC2 or locally exposed with a Cloudflare Tunnel.
Built with **Mastra** (TypeScript, Apache 2.0). Primary model: Google Gemini
Flash; small local Ollama model as offline fallback.

## CI/CD workflow (Jenkins)

Code lives in GitHub. A push triggers Jenkins (GitHub webhook or `pollSCM`),
which runs the pipeline in `Jenkinsfile`:

```
GitHub push → Jenkins → npm ci → unit tests (npm run evals)
                              → quality checks (npm run check)
                              → docker build (Dockerfile)
                              → push image to Docker Hub
                              → deploy to EC2  OR  local + Cloudflare Tunnel
```

Setup:
1. Add Jenkins credentials: `dockerhub-creds` (username + token) and
   `ec2-ssh-key` (SSH private key for EC2).
2. Set job env/parameters: `DOCKERHUB_USER`, and for EC2: `EC2_HOST`,
   `EC2_USER`. Choose `DEPLOY_TARGET` = `ec2`, `local-cloudflare`, `both`
   or `none`.
3. Point a GitHub webhook at `http://<jenkins-host>/github-webhook/`
   (push events). `pollSCM` also checks every 5 minutes as fallback.
4. EC2 deploy uses `scripts/deploy-ec2.sh` (SSH + `docker pull` + restart with
   `--restart unless-stopped`, health check on `:4111`).
5. Local deploy uses `scripts/deploy-local-cloudflare.sh` (run the image on the
   Jenkins host at `:4111`, then expose it via `cloudflared`; set
   `CLOUDFLARE_TUNNEL_TOKEN` for a named tunnel, otherwise a temporary quick
   tunnel URL is printed).

No Kubernetes, Argo CD, or monitoring stack is used for this application.

## What is implemented

- **8 pipeline agents** — Supervisor, Repository Analysis, Code Review, Testing & Quality, Security, Build & Package, Registry Publisher, Deploy
- **3 durable workflows** — change delivery, incident response, and repo → production intake, all with human approval gates
- **Repo → production pipeline** — give it a GitHub URL or local folder; it clones into an isolated workspace, detects the stack, generates Dockerfile/compose, builds the image, smoke-tests it, hardens it (live Trivy CVE scan, secrets scan, healthcheck/logging override, fix proposals), and bundles the result with a readiness report
- **Policy engine** — OPA/Rego (`policies/opa/agent-actions.rego`); authoritative fail-closed mode via `OPA_REQUIRED=true` (+ `npm run services:policy`), labelled identical TypeScript rules as offline fallback otherwise
- **Local RAG** — four markdown runbooks with deterministic keyword retrieval (optional Gemini embeddings into LibSQLVector / PgVector / Qdrant)
- **DevOps tools** — gated OpenTofu plan (real `tofu plan`, never apply/init), build proposal, Trivy scan, GitOps proposal, AWS cost report via Cost Explorer CLI (honest unavailable without credentials)
- **Audit trail** — append-only JSONL and workflow snapshots in the configured store (LibSQL locally, PostgreSQL when `DATABASE_URL` is set)

## Technology stack

| Component | Implemented technology |
|---|---|
| AI model | Google Gemini **free tier only**: `gemini-4-hydrogen` (strong agents) + `gemini-3.5-flash-lite` (routine agents); Ollama `qwen2.5-coder:3b` offline fallback |
| Agent framework | Mastra (`@mastra/core`, `mastra`) |
| Programming language | TypeScript |
| Backend | Mastra server / API (`mastra dev/build/start`, `/ui/api/*` routes) |
| Frontend | React + Vite dashboard (`frontend/`, built to `frontend/dist/` and served at `/ui`): repo/folder input, EC2 vs Cloudflare deploy selector, Docker Hub image, live 8-agent stepper, approval gate, Jenkinsfile preview, bundle download |
| Database / memory | PostgreSQL via `@mastra/pg` when `DATABASE_URL` is set (`npm run services:db`, host port 55432); LibSQL file as zero-setup default |
| Infrastructure | OpenTofu (`infra/aws/`: VPC, EC2, IAM, S3; local state) |
| CI/CD | Jenkins (`Jenkinsfile`) triggered from GitHub; image built via `Dockerfile` and pushed to Docker Hub |
| Containers | Docker image + Docker Compose services (Ollama, OPA, Gitea, Qdrant, Postgres, app) |
| Security | Trivy live image scan + secrets scan + OPA policy gate |
| Deployment | EC2 over SSH (`scripts/deploy-ec2.sh`) or local + Cloudflare Tunnel (`scripts/deploy-local-cloudflare.sh`) |

Kubernetes, Argo CD, Prometheus, Grafana and Loki are intentionally **not**
used for this application.

## Agents (8 pipeline agents)

Registered in `src/mastra/agents/index.ts`, mapped to the Jenkins workflow:

```
GitHub → Repository Analysis → Code Review → Testing & Quality → Security
       → Build & Package → Registry Publisher → Deploy (EC2 / Cloudflare)
                      Supervisor plans/coordinates; Jenkinsfile executes
```

| Agent id | Display name | Responsibility & tools |
|---|---|---|
| `supervisor` | Supervisor | Bounded read-only plan (max 5 steps) across pipeline stages; `inspect-repo` |
| `repositoryAnalysis` | Repository Analysis | Understands the repo: `inspect-repo` + `detect-stack`, read-only |
| `codeReview` | Code Review | Reviews git changes: `review-diff` + `inspect-repo`, read-only |
| `testingQuality` | Testing & Quality | Runs allowlisted `test/lint/typecheck/check` npm scripts with secret-stripped env |
| `security` | Security | Trivy CVE + secrets scan + security runbooks before packaging |
| `buildPackage` | Build & Package | Packages app + dependencies into a Docker image and smoke-tests it (`docker-build`, `smoke-test`, `generate-production`, `detect-stack`) |
| `registryPublisher` | Registry Publisher | Pushes the packaged image to Docker Hub (`docker-hub-push`) |
| `deploy` | Deploy | Deploys to EC2 (`deploy-ec2`) or locally via Cloudflare Tunnel (`deploy-local-cloudflare`) |

Removed (not part of the new workflow): Knowledge, Infrastructure (Code/IaC),
Incident Response, Cost Optimization, Monitoring, Release.

## The change workflow

```
request → intake → knowledge → plan → guard → approve → build → verify → deliver
                       │           │       │        │         │        │
                    runbooks   supervisor   OPA    suspend  build+  cost
                                                     /resume  scan   report
```

`approve` uses Mastra's native `suspend()` / `resume()`. A suspended run is stored in
the configured storage backend (LibSQL locally, PostgreSQL when `DATABASE_URL`
is set) and can be resumed after a process restart.

## The incident workflow

```
alert → triage → guard → approve → remediate → postmortem → deliver
          │                          │
      runbook                 high severity only
```

Runbook-based diagnosis only (no live metrics source). Remediation writes a
rollback/escalation ticket and never mutates production.

## Model configuration (Gemini free tier only)

No billing required. Agents resolve their model per-agent: `SUPERVISOR_MODEL` /
`CODE_IAC_MODEL` / `SECURITY_MODEL` use `google/gemini-4-hydrogen`, while
`WORKER_MODEL` / `MASTRA_MODEL` use the lighter `google/gemini-3.5-flash-lite`
to reduce free-tier 429s. Unset all `*_MODEL` vars to use the local Ollama
endpoint (`qwen2.5-coder:3b`) with zero API calls. See `.env.example`; the API
key lives only in the gitignored `.env`.

Free-tier limits are **per Google Cloud project** (not per key) and reset at
midnight Pacific time. `agentSummary()` in `src/mastra/workflows/agent-runner.ts`
retries `429 RESOURCE_EXHAUSTED` up to twice with backoff before falling back
to deterministic tool results — so a quota hiccup never breaks a run.

Workflow graphs own control flow and every external action goes through a
typed MCP tool, so even on a small model the platform stays safe.

## Quick start

```bash
npm install
npm run check          # TypeScript (backend + frontend)
npm run evals          # deterministic scenario checks
npm run demo           # both workflows, including suspend/resume
npm run check:mcp      # verify MCP server -> client -> agents connection
npm run build          # React frontend + Mastra build
npm run dev            # Mastra Studio at http://localhost:4111
npm run dev:frontend   # React UI dev server at http://localhost:5173/ui (proxies /ui/api to :4111)
npm run services:app   # run the Docker image locally at :4111
# offline alternative: unset the *_MODEL vars and run `npm run models:pull`
```

Try a blocked request:

```bash
REQUEST="delete production database" npm run demo
```

Optional services run as Docker Compose profiles:

```bash
npm run services:db             # PostgreSQL (+pgvector) on :55432 — opt-in via DATABASE_URL
npm run services:policy         # OPA on :8181 — required when OPA_REQUIRED=true (fail-closed)
npm run services:git            # Gitea on :3000
docker compose --profile vector up -d   # Qdrant on :6333
```

## Repo → production pipeline

```
source → intake → analyze → plan → guard → approve → transform → build → verify → deliver
(GitHub URL    clone/copy  stack      LLM      OPA     human     Dockerfile  docker  cost   tar.gz
 or local dir)  workspace   detection  plan             gate      + compose   build   report  bundle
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

**Hardening** runs after smoke verification:
- **CVE scan** — live Trivy scan of the built image (local binary, else official
  Docker image against a `docker save` tarball; vuln DB cached in `.data/trivy-cache`)
- **Secrets scan** — credential-pattern scanner (AWS/GitHub/OpenAI/Google keys,
  private keys, secret assignments; findings always redacted)
- **Overrides** — `docker-compose.override.yml` (healthcheck + log rotation)
  and `OBSERVABILITY.md` (per-framework metrics guidance for target apps)
- **Reports** — `SECURITY-FIXES.md` and `PRODUCTION-READINESS.md`, included in the bundle

**Delivery** — the transform step generates a declarative **`Jenkinsfile`**
for target repos (Checkout → stack-aware unit tests → quality checks →
Docker build → push to Docker Hub with `dockerhub-creds` → deploy via
`DEPLOY_TARGET` = `ec2` / `local-cloudflare` / `both` / `none`, triggered by
GitHub `pollSCM`). A final `deliver-pr` step honors the optional `openPr`
input: with a GitHub source and `GITHUB_TOKEN` in `.env`, it commits the
generated files to `openagentops/production-<session>` and opens a PR (never
the default branch). Without those, it degrades to bundle-only with an
explicit `prReason`.

**Agents in the pipeline** — `repo-to-production-workflow.ts` invokes all 8
registered agents via `agentSummary()` / `withTimeout()` in
`src/mastra/workflows/agent-runner.ts` (30s bound, deterministic fallback so
offline runs still complete). Tool results stay authoritative; agent summaries
are advisory and recorded in the audit log. Mapping: `repository-analysis`
→ `analyze`, `supervisor` → `plan`, `code-review` + `build-package` →
`transform`, `testing-quality` + `build-package` → `verify`, `security` →
`harden`, `registry-publisher` → `deliver-pr`, `deploy` → `deploy-aws`.

**AWS EC2 substrate** — `infra/aws` (OpenTofu) creates VPC, EC2 worker(s) with
Docker + Compose preinstalled, IAM role, and private S3 bucket. Plan/apply with
`scripts/aws-plan.ps1` (creates the SSH key pair, pins SSH to your IP /32,
dev size 1× t3.medium; set `$env:WORKER_TYPE=t3.micro` for free-tier). The
repo→production workflow's `deploy-aws` step ships a bundle to EC2 over SSH;
the Jenkins pipeline deploys the Docker Hub image to EC2 directly.

## MCP connection

Agents get their tools through the Model Context Protocol instead of imports:

```
src/mastra/mcp/server.ts   MCPServer exposing the DevOps tools
src/mastra/mcp/stdio.ts    stdio entry point (node src/mastra/mcp/stdio.ts)
src/mastra/mcp/client.ts   MCPClient -> listTools() -> passed to agents
```

`src/mastra/index.ts` loads the tools at startup and builds all 8 pipeline agents with
them (`devops_inspect-repo`, `devops_search-runbooks`, …). If the MCP server
cannot start, agents fall back to the same tool implementations imported
directly. The server is also registered on the Mastra instance, so external
MCP clients can reach `/api/mcp/devops/mcp` when the server runs.

Note: the stdio client spawns `stdio.ts` from the source tree, so it works in
dev/demo. In a bundled production build (`mastra build`), swap the stdio
command for the HTTP endpoint of a deployed MCP server.

## React dashboard (`/ui`)

The frontend in `frontend/` is a React + Vite dashboard served by the Mastra
server at `/ui` (`npm run build` builds it first; `npm run dev:frontend` gives
hot reload on :5173 with `/ui/api` proxied to :4111).

- **Launch panel** — paste a GitHub URL or local folder, pick a deploy target
  (`EC2`, `Local + Cloudflare`, `Both`, `Bundle only`), set the Docker Hub
  namespace, optionally open a PR, and preview the target image reference
- **Live 8-agent stepper** — maps workflow audit events to the registered
  agents (Supervisor, Repository Analysis, Code Review, Testing & Quality,
  Security, Build & Package, Registry Publisher, Deploy)
- **Approval gate** — approve or reject the generated plan before files are
  generated, built or deployed
- **Tabs** — run log, generated `Jenkinsfile` preview (read from the produced
  bundle via `/ui/api/jenkinsfile`), and full result JSON; plus bundle download

Backend routes live in `src/mastra/ui/routes.ts`:
`/ui/api/run`, `/ui/api/status`, `/ui/api/approve`, `/ui/api/jenkinsfile`,
`/ui/api/bundles/:file`.

## Layout

```
openAgentOps/
├── Dockerfile, .dockerignore   app image for Docker Hub / EC2 / local deploy
├── Jenkinsfile                 CI/CD: tests → quality → build → push → deploy
├── docker-compose.yml          local app + optional db / policy / vector services
├── package.json                scripts and dependencies
├── README.md, .env.example     docs and configuration template
├── frontend/                   React + Vite UI (built to frontend/dist, served at /ui)
├── src/mastra/                 agents, tools, workflows, policies, MCP, UI routes
├── evals/                      test scenarios and sample-app fixture
├── scripts/                    Jenkins deploy scripts + aws-plan.ps1 + rag-index.ts
├── policies/opa/               Rego policy rules
├── knowledge/runbooks/         operational runbooks
├── infra/aws/                  OpenTofu: VPC, EC2, IAM, S3
└── infra/jenkins/              Jenkins Docker image + setup instructions
```

To run Jenkins locally on Windows (port 8081, with Node 24 + Docker CLI), see
`infra/jenkins/README.md`.

Detailed `src/mastra/` layout:

```
Dockerfile          application image for Docker Hub / EC2 / local deploy
Jenkinsfile         CI/CD pipeline (tests, quality, package, push, deploy)
scripts/            deploy-ec2.sh, deploy-local-cloudflare.sh, aws-plan.ps1, rag-index.ts
frontend/           React + Vite UI (built to frontend/dist, served at /ui)
src/mastra/
  agents/           8 pipeline agents
  workflows/        change-workflow.ts, incident-workflow.ts, repo-to-production-workflow.ts
  tools/            inspect-repo.ts, devops-tools.ts, code-review.ts, quality-tools.ts, ...
  policies/         rules.ts, opa.ts (offline fallback + authoritative OPA client)
  mcp/              server.ts, stdio.ts, client.ts
  knowledge/        runbooks.ts, embeddings.ts, rag.ts, vector-store.ts
  config/           model.ts, services.ts
  audit.ts          append-only JSONL
  index.ts          Mastra instance: agents, workflows, storage
  ui/               /ui routes serving the React build
knowledge/runbooks/ four operational runbooks
policies/opa/       agent-actions.rego
evals/run.ts        scenario checks
infra/aws/          OpenTofu: VPC, workers, IAM, S3
```

## Local → EC2

| Local | EC2 / Cloudflare |
|---|---|
| LibSQL file (`.data/openagentops.db`) by default; PostgreSQL when `DATABASE_URL` is set | PostgreSQL on the EC2 host (`npm run services:db`) |
| `npm run dev` / `npm run services:app` | Jenkins pushes image to Docker Hub → `deploy-ec2.sh` or `deploy-local-cloudflare.sh` |
| Ollama offline fallback | Gemini Flash API via `.env` |
| React UI at `http://localhost:4111/ui` | EC2 `:4111` or Cloudflare Tunnel public URL |
