variable "aws_region" {
  type        = string
  description = "AWS region for LedgerStream deployment"
  default     = "us-east-1"
}

variable "project_name" {
  type        = string
  description = "Resource name prefix"
  default     = "ledgerstream"
}

variable "vpc_cidr" {
  type        = string
  description = "VPC CIDR block"
  default     = "10.20.0.0/16"
}

variable "availability_zones" {
  type        = list(string)
  description = "Availability zones for subnets and MSK brokers"
  default     = ["us-east-1a", "us-east-1b"]
}

variable "db_instance_class" {
  type        = string
  description = "RDS PostgreSQL 17 instance class"
  default     = "db.t4g.medium"
}

variable "db_username" {
  type        = string
  description = "RDS master username"
  default     = "ledger"
}

variable "db_password" {
  type        = string
  description = "RDS master password"
  sensitive   = true
}

variable "msk_instance_type" {
  type        = string
  description = "MSK Kafka broker instance type"
  default     = "kafka.t3.small"
}

variable "api_image" {
  type        = string
  description = "Container image URI for LedgerStream.Api"
  default     = "ledgerstream/api:latest"
}
