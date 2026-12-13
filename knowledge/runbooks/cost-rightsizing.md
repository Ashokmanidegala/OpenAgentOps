# Cost and right-sizing review

Tags: finops, cost, karpenter, opencost, resources

1. Read CPU and memory requests vs actual usage over 7 days.
2. Identify workloads with requests above the 95th percentile of usage.
3. Check for idle nodes and unattached volumes.
4. Propose right-sizing changes as a pull request; never apply them automatically.
5. Record the estimated monthly saving and the confidence level.

FinOps recommendations are advisory and always require human approval.
