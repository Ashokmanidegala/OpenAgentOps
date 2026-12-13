# Deploy a canary release

Tags: deploy, release, canary, staging, rollout

1. Build the image from the pinned commit and scan it before publishing.
2. Sign the image with cosign and push it to the registry.
3. Update the GitOps repository with the new image tag; do not commit directly to the cluster.
4. Let ArgoCD sync, then shift traffic 10% → 50% → 100% with Argo Rollouts.
5. Watch the SLOs at each step. Roll back automatically if the error rate exceeds 2%.
6. Record the rollout outcome in the change session.

Never skip the image scan. Never deploy an unsigned image.
