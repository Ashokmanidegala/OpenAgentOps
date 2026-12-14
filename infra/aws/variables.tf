variable "region" {
  description = "AWS region"
  type        = string
  default     = "us-east-1"
}

variable "vpc_cidr" {
  description = "VPC CIDR block"
  type        = string
  default     = "10.20.0.0/16"
}

variable "availability_zones" {
  description = "AZs for worker subnets"
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b"]
}

variable "admin_cidr" {
  description = "CIDR allowed to SSH to workers"
  type        = string
  default     = "0.0.0.0/0"
}

variable "worker_count" {
  description = "Number of self-managed Kubernetes workers"
  type        = number
  default     = 2
}

variable "worker_type" {
  description = "EC2 instance type for workers"
  type        = string
  default     = "t3.large"
}

variable "key_name" {
  description = "EC2 key pair name for SSH grants (create with: aws ec2 create-key-pair --key-name openagentops-dev). Empty = no SSH key (SSM only)."
  type        = string
  default     = ""
}

variable "artifacts_bucket" {
  description = "Globally unique S3 bucket name for artifacts"
  type        = string
  default     = "openagentops-artifacts-change-me"
}
