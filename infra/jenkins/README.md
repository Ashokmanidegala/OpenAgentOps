# Jenkins for OpenAgentOps (local Docker)

`Dockerfile` extends `jenkins/jenkins:lts` with **Node 24 + npm** and the
**Docker CLI**, so the repository's `Jenkinsfile` (`npm ci`, `npm run evals`,
`npm run check`, `docker build`, `docker push`, `bash scripts/deploy-*.sh`) can
run inside the container against the host Docker daemon.

## Start (Git Bash on Windows)

`MSYS_NO_PATHCONV=1` is required in Git Bash — otherwise MSYS rewrites
`/var/run/docker.sock` into `C:\Program Files\Git\var\...` and Docker fails
with `mkdir ... Access is denied`.

Port **8081** is used because `8080` is taken by `wslrelay` on this machine.
`--user root` is used because the host Docker socket is root-owned; root
inside this local container can build/push images through it.

```bash
docker build -t openagentops/jenkins:lts -f infra/jenkins/Dockerfile .
MSYS_NO_PATHCONV=1 docker run -d --name jenkins --user root \
  -p 8081:8080 \
  -v jenkins_home:/var/jenkins_home \
  -v /var/run/docker.sock:/var/run/docker.sock \
  --restart unless-stopped \
  openagentops/jenkins:lts
```

Open **http://localhost:8081** and unlock with:
```bash
docker exec jenkins cat /var/jenkins_home/secrets/initialAdminPassword
```

Verify tooling inside Jenkins:
```bash
docker exec jenkins sh -c 'node --version; npm --version; docker info --format {{.ServerVersion}}'
```

## Next steps in the Jenkins UI

1. Install suggested plugins.
2. **Manage Jenkins → Credentials → System → Global:**
   - `dockerhub-creds` (Username with password: Docker Hub user + Access Token)
   - `ec2-ssh-key` (SSH Username with private key: EC2 `.pem`, only for EC2 deploy)
3. **New Item → Pipeline → Pipeline script from SCM → Git** → your GitHub repo,
   branch `*/main`, script path `Jenkinsfile`.
4. Set parameters `DOCKERHUB_USER`, `DEPLOY_TARGET` (`none` for a first test,
   then `ec2` / `local-cloudflare` / `both`), and `EC2_HOST` / `EC2_USER` for EC2.
5. GitHub webhook: `http://<host>:8081/github-webhook/` (push events), or rely
   on the `pollSCM('H/5 * * * *')` fallback every 5 minutes.

### Local + Cloudflare Tunnel (no EC2 key needed)

Only `dockerhub-creds` is required. `scripts/setup-jenkins-cloudflare.sh`
creates it in Jenkins and optionally creates/triggers the `openagentops`
Pipeline job from your GitHub repo:

```bash
export JENKINS_URL=http://127.0.0.1:8081
export JENKINS_USER=ashokmanidegala
export JENKINS_PASSWORD='<your-jenkins-password>'
export DOCKERHUB_USER='<your-dockerhub-user>'
export DOCKERHUB_TOKEN='<your-dockerhub-access-token>'
export GITHUB_REPO='https://github.com/<you>/openAgentOps.git'
bash scripts/setup-jenkins-cloudflare.sh
```

`scripts/deploy-local-cloudflare.sh` runs the pushed image locally on `:4111`
and starts `cloudflare/cloudflared` as a Docker container (no local binary
needed). With no `CLOUDFLARE_TUNNEL_TOKEN` it prints a temporary public
`https://<name>.trycloudflare.com/ui` URL; with a token it runs a named tunnel.

Stop / remove:
```bash
docker rm -f jenkins
```
