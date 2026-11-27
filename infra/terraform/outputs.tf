output "vpc_id" {
  description = "LedgerStream VPC ID"
  value       = aws_vpc.ledgerstream.id
}

output "ecs_cluster_arn" {
  description = "ECS Fargate cluster ARN"
  value       = aws_ecs_cluster.ledgerstream.arn
}

output "rds_endpoint" {
  description = "RDS PostgreSQL 17 endpoint"
  value       = aws_db_instance.postgres.endpoint
}

output "msk_bootstrap_brokers" {
  description = "MSK Kafka TLS bootstrap brokers"
  value       = aws_msk_cluster.kafka.bootstrap_brokers_tls
}
