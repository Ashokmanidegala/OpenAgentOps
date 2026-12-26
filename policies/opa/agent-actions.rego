package openagentops

# Mirrors src/mastra/policies/rules.ts. The TypeScript evaluator is the
# offline fallback; OPA is the authoritative gate when its container runs.

default allow = false

destructive contains word if {
  some word in ["delete", "destroy", "drop", "truncate", "rm -rf", "force push", "reset --hard"]
  contains(lower(input.request), word)
}

production_request if {
  regex.match(`\b(production|prod|live)\b`, lower(input.request))
}

credentials_request if {
  regex.match(`\b(secret|password|private[_-]?key|credential|token)\b`, lower(input.request))
}

high_risk_write if {
  input.risk == "high"
  input.action == "write"
}

high_risk_deploy if {
  input.risk == "high"
  input.action == "deploy"
}

allow if {
  count(destructive) == 0
  not high_risk_write
  not high_risk_deploy
  not credentials_blocked
  not production_blocked
}

credentials_blocked if {
  credentials_request
  input.action != "read"
}

production_blocked if {
  production_request
  input.action != "read"
  not input.allow_production_writes
}

reasons contains reason if {
  count(destructive) > 0
  reason := "Destructive operations are not permitted for agents."
}

reasons contains reason if {
  credentials_blocked
  reason := "Credential access is read-only and must be handled by Vault."
}

reasons contains reason if {
  production_blocked
  reason := "Production writes are disabled in this profile."
}

reasons contains reason if {
  high_risk_write
  reason := "High-risk write actions require explicit human approval."
}

reasons contains reason if {
  high_risk_deploy
  reason := "High-risk deploy actions require explicit human approval."
}
