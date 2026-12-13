# AWS foundation (OpenTofu)

Open-source tooling on AWS infrastructure. This module creates the substrate;
the Mastra application is deployed onto the self-managed Kubernetes workers.

## Apply

```bash
cd infra/aws
tofu init
tofu plan -out=tfplan
tofu apply tfplan
```

OpenTofu is the MIT-licensed fork of Terraform. No proprietary IaC tooling.

## What it creates

- VPC with two public subnets and an internet gateway
- Worker security group (SSH from `admin_cidr`, node ports from the VPC)
- IAM role with SSM core, attached to worker instances
- Versioned, private S3 bucket for artifacts
- Two EC2 workers with Docker and kubectl — bootstrap kops/kubeadm here

## Before production

- Set `admin_cidr` to your IP, not `0.0.0.0/0`
- Change `artifacts_bucket` to a globally unique name
- Move state to S3 with a DynamoDB lock table
- Add KMS encryption and VPC endpoints
- Add a GPU node group (g5.xlarge) for vLLM when running models on AWS
