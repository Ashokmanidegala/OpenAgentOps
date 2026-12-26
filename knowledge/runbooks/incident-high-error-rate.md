# High error rate incident

Tags: sre, monitoring, incident, incident-response, error-rate, rollback, slo

1. Confirm the alert against Prometheus: error rate over 5 minutes.
2. Correlate with the most recent deployment in the change log.
3. Check Loki logs and Tempo traces for the failing span.
4. If a deploy happened within 30 minutes, roll it back first.
5. If no deploy correlates, check dependency health and resource saturation.
6. Open an incident with the ranked root-cause hypothesis and a drafted postmortem.
7. Add the outcome to the vector store so future triage starts with this evidence.
