output "worker_public_ips" {
  description = "Public IPs of the self-managed Kubernetes workers"
  value       = aws_instance.worker[*].public_ip
}

output "artifacts_bucket" {
  description = "S3 bucket for build artifacts and Terraform state"
  value       = aws_s3_bucket.artifacts.bucket
}

output "vpc_id" {
  description = "VPC id"
  value       = aws_vpc.main.id
}
