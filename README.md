# LedgerStream

Double-entry financial ledger and event-streaming platform built with .NET 10, PostgreSQL, Apache Kafka, OpenTelemetry, and a React 19 + TypeScript operational console.

## Architecture Overview

- **`src/LedgerStream.Core`**: Domain entities (`Account`, `JournalEntry`, `LedgerEntry`, `IdempotencyRecord`, `OutboxMessage`), transfer contracts, and service abstractions.
- **`src/LedgerStream.Infrastructure`**: EF Core persistence (`LedgerDbContext`), atomic double-entry transfer execution (`LedgerService`), canonical SHA-256 request hashing (`CanonicalRequestHasher`), transactional outbox dispatcher (`OutboxDispatcher`), Kafka publisher (`KafkaOutboxPublisher`), and runtime chaos toggles (`ChaosController`).
- **`src/LedgerStream.Api`**: HTTP Minimal API (`/api/accounts`, `/api/transfers`, `/api/journals`, `/api/reconcile`, `/api/outbox`, `/api/dlq/replay`, `/api/chaos`, `/health`), gRPC service (`LedgerGrpcService`), and Prometheus/OTLP telemetry.
- **`src/LedgerStream.Worker`**: Background worker (`OutboxBackgroundWorker`) dispatching pending outbox events to Kafka with retry and dead-letter handling.
- **`frontend/`**: Live Ledger & Chaos Console (React 19, Vite, TypeScript) with automatic offline simulator fallback when the backend is not running.

For detailed architecture diagrams, concurrency semantics, and failure recovery analysis, see [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md).

## Quickstart

### 1. Run Unit & Integration Tests
```bash
dotnet test
```

### 2. Start the Full Stack (PostgreSQL, Kafka, Jaeger, Prometheus, Grafana, API, Worker)
```bash
docker compose -f deploy/docker-compose.yml up --build
```
- API: `http://localhost:8080`
- Jaeger UI: `http://localhost:16686`
- Prometheus: `http://localhost:9090`
- Grafana: `http://localhost:3000` (`admin` / `admin`)

### 3. Run the Frontend Console
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Vite proxies `/api` requests to `http://localhost:8080`. If the API is offline, the console automatically switches to `API OFFLINE - LOCAL SIMULATOR` mode so you can still test double-entry transfers, idempotency replay, `409` payload mismatch, chaos injection, DLQ replay, and reconciliation.

### 4. Run Load Tests (k6)
```bash
k6 run load-tests/k6/transfers.js
```

### 5. Run Benchmarks (BenchmarkDotNet)
```bash
dotnet run -c Release --project benchmarks/LedgerStream.Benchmarks
```

Measured on Apple M3 (.NET 10.0.7, Arm64 RyuJIT, `BenchmarkDotNet v0.14.0`):

| Method | Mean | Ratio | Gen0 | Allocated | Alloc Ratio |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `NaiveStringInterpolation` | 284.0 ns | 1.00 | 0.0820 | 688 B | 1.00 |
| `SpanZeroIntermediateAlloc` | 265.2 ns | 0.93 | 0.0181 | 152 B | 0.22 |

`SpanZeroIntermediateAlloc` eliminates intermediate string/byte-array allocations via `stackalloc` + `SHA256.TryHashData` (77.9% less heap allocation; the remaining 152 B is solely the returned hex `string`).

## Key API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/accounts` | List accounts with balances and optimistic concurrency versions |
| `POST` | `/api/accounts` | Create an account with optional opening balance |
| `POST` | `/api/transfers` | Execute an idempotent double-entry transfer (`Idempotency-Key` header) |
| `GET` | `/api/journals?limit=25` | Fetch recent balanced journal entries and ledger lines |
| `GET` | `/api/reconcile` | Verify `SUM(Debits) == SUM(Credits)` and per-account ledger drift |
| `GET` | `/api/outbox` | Inspect outbox summary (`pending`, `published`, `deadLettered`) and recent messages |
| `POST` | `/api/dlq/replay` | Replay dead-lettered outbox messages to Kafka |
| `GET` / `POST` | `/api/chaos` | Read or update runtime chaos flags (`simulateKafkaOutage`, `injectedLatencyMs`, `simulateDbTransientFailure`) |
