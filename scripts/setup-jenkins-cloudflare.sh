#!/usr/bin/env bash
# Configure Jenkins for the Local + Cloudflare Tunnel deployment:
#  1. Create/update global credential "dockerhub-creds" (Docker Hub user + token)
#  2. Create/update the "openagentops" Pipeline job from GitHub (Jenkinsfile)
#     with DEPLOY_TARGET=local-cloudflare
#  3. Optionally trigger the first build
#
# Required env: JENKINS_URL (e.g. http://127.0.0.1:8081), JENKINS_USER,
# JENKINS_PASSWORD, DOCKERHUB_USER, DOCKERHUB_TOKEN.
# Optional env: GITHUB_REPO (HTTPS clone URL; when set, creates job + build),
#               DEPLOY_TARGET (default local-cloudflare).
# Secrets are sent over HTTP to the local Jenkins API only and never echoed.
set -euo pipefail

: "${JENKINS_URL:?JENKINS_URL is required}"
: "${JENKINS_USER:?JENKINS_USER is required}"
: "${JENKINS_PASSWORD:?JENKINS_PASSWORD is required}"
: "${DOCKERHUB_USER:?DOCKERHUB_USER is required}"
: "${DOCKERHUB_TOKEN:?DOCKERHUB_TOKEN is required}"
DEPLOY_TARGET="${DEPLOY_TARGET:-local-cloudflare}"

AUTH=(-u "${JENKINS_USER}:${JENKINS_PASSWORD}")
COOKIE="$(mktemp)"
trap 'rm -f "${COOKIE}"' EXIT
crumb_json="$(curl -fsS -c "${COOKIE}" -b "${COOKIE}" "${AUTH[@]}" "${JENKINS_URL}/crumbIssuer/api/json")"
crumb_field="$(printf '%s' "${crumb_json}" | sed -n 's/.*"crumbRequestField":"\([^"]*\)".*/\1/p')"
crumb_value="$(printf '%s' "${crumb_json}" | sed -n 's/.*"crumb":"\([^"]*\)".*/\1/p')"
CRUMB=(-H "${crumb_field}: ${crumb_value}")

# 1. Docker Hub credential (exact ID expected by Jenkinsfile).
creds_json="$(printf '{"credentials":{"$class":"com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl","scope":"GLOBAL","id":"dockerhub-creds","description":"Docker Hub credentials for OpenAgentOps CI/CD","username":"%s","password":"%s"}}' \
  "${DOCKERHUB_USER}" "${DOCKERHUB_TOKEN}")"
curl -fsS -b "${COOKIE}" -X POST "${AUTH[@]}" "${CRUMB[@]}" \
  --data-urlencode "json=${creds_json}" \
  "${JENKINS_URL}/credentials/store/system/domain/_/createCredentials" >/dev/null
echo "PASS credential dockerhub-creds configured for ${DOCKERHUB_USER}"

if [ -n "${GITHUB_REPO:-}" ]; then
  # 2. Pipeline job from SCM.
  job_xml="$(printf '<?xml version="1.1" encoding="UTF-8"?>\
<flow-definition plugin="workflow-job">\
  <description>OpenAgentOps CI/CD — GitHub to Docker Hub to local Cloudflare Tunnel</description>\
  <keepDependencies>false</keepDependencies>\
  <properties>\
    <hudson.model.ParametersDefinitionProperty>\
      <parameterDefinitions>\
        <hudson.model.ChoiceParameterDefinition>\
          <name>DEPLOY_TARGET</name>\
          <choices class="java.util.Arrays$ArrayList"><a class="string-array">\
            <string>local-cloudflare</string><string>none</string><string>ec2</string><string>both</string>\
          </a></choices>\
          <description>Where to deploy</description>\
        </hudson.model.ChoiceParameterDefinition>\
        <hudson.model.StringParameterDefinition>\
          <name>DOCKERHUB_USER</name><defaultValue>%s</defaultValue>\
          <description>Docker Hub namespace</description>\
        </hudson.model.StringParameterDefinition>\
      </parameterDefinitions>\
    </hudson.model.ParametersDefinitionProperty>\
  </properties>\
  <triggers class="vector"><hudson.triggers.SCMTrigger><spec>H/5 * * * *</spec></hudson.triggers.SCMTrigger></triggers>\
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps">\
    <scm class="hudson.plugins.git.GitSCM" plugin="git">\
      <configVersion>2</configVersion>\
      <userRemoteConfigs><hudson.plugins.git.UserRemoteConfig><url>%s</url></hudson.plugins.git.UserRemoteConfig></userRemoteConfigs>\
      <branches><hudson.plugins.git.BranchSpec><name>*/main</name></hudson.plugins.git.BranchSpec></branches>\
      <doGenerateSubmoduleConfigurations>false</doGenerateSubmoduleConfigurations>\
      <submoduleCfg class="list"/>\
      <extensions/>\
    </scm>\
    <scriptPath>Jenkinsfile</scriptPath><lightweight>true</lightweight>\
  </definition>\
  <quietPeriod>0</quietPeriod>\
</flow-definition>' "${DOCKERHUB_USER}" "${GITHUB_REPO}")"
  curl -fsS -b "${COOKIE}" -X POST "${AUTH[@]}" "${CRUMB[@]}" \
    --data-urlencode "name=openagentops" \
    --data-urlencode "config.xml=${job_xml}" \
    "${JENKINS_URL}/createItem" >/dev/null || \
  curl -fsS -b "${COOKIE}" -X POST "${AUTH[@]}" "${CRUMB[@]}" \
    --data-urlencode "config.xml=${job_xml}" \
    "${JENKINS_URL}/job/openagentops/config.xml" >/dev/null
  echo "PASS job openagentops configured from ${GITHUB_REPO}"

  # 3. First build with local-cloudflare.
  curl -fsS -b "${COOKIE}" -X POST "${AUTH[@]}" "${CRUMB[@]}" \
    --data-urlencode "DEPLOY_TARGET=${DEPLOY_TARGET}" \
    --data-urlencode "DOCKERHUB_USER=${DOCKERHUB_USER}" \
    "${JENKINS_URL}/job/openagentops/buildWithParameters" >/dev/null
  echo "PASS build triggered (DEPLOY_TARGET=${DEPLOY_TARGET})"
else
  echo "NOTE: GITHUB_REPO not set — credential configured, job creation skipped."
fi
