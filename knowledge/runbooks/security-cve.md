# Critical CVE response

Tags: security, cve, trivy, falco, policy

1. Scan the image with Trivy and capture the CVE list.
2. Check whether the affected package is reachable at runtime.
3. Look for anomalous process behaviour with Falco.
4. Verify Kyverno/OPA policies were not bypassed.
5. Patch the base image or dependency, then rebuild and rescan.
6. If exploitation is suspected, isolate the workload and escalate to a human immediately.

Security agents may propose fixes but may not disable a policy to make a scan pass.
