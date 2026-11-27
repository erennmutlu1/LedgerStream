# LedgerStream System Design (RFC)

## 1. Scope and Objectives

LedgerStream is a double-entry financial ledger service built on .NET 10, PostgreSQL, and Apache Kafka. It guarantees strict conservation of funds at the database boundary while decoupling downstream event streaming through a transactional outbox.

Key invariants:
1. Every `JournalEntry` contains at least two `LedgerEntry` lines with strictly positive `AmountMinorUnits` (`> 0`).
2. For every currency in a `JournalEntry`, `SUM(Debit) == SUM(Credit)` enforced by `JournalEntry.ValidateBalanced()`.
3. Stored `Account.BalanceMinorUnits` matches the sum of posted `LedgerEntry` rows (`Debit - Credit`), verified by `ILedgerService.ReconcileAsync`.
4. Transfer execution, idempotency recording, and outbox insertion commit in a single ACID database transaction.

## 2. System Architecture

```mermaid
flowchart LR
    Client["Client / Console UI"] -->|HTTP / gRPC| API["LedgerStream.Api"]
    API -->|ACID Tx| PG["PostgreSQL (LedgerDbContext)"]
    Worker["LedgerStream.Worker"] -->|Poll Pending| PG
    Worker -->|Publish| Kafka["Apache Kafka (ledger.events)"]
    API -->|OTLP / Metrics| Prom["Prometheus & Jaeger"]
    Worker -->|OTLP| Jaeger["Jaeger"]
```

### Components
- **LedgerStream.Core**: Domain entities (`Account`, `JournalEntry`, `LedgerEntry`, `IdempotencyRecord`, `OutboxMessage`), `TransferCommand`/`TransferResult` contracts, and `ILedgerService` / `IOutboxDispatcher` / `IChaosController` abstractions.
- **LedgerStream.Infrastructure**: `LedgerDbContext` (EF Core with PostgreSQL and SQLite test support), `LedgerService`, `CanonicalRequestHasher`, `OutboxDispatcher`, `KafkaOutboxPublisher`, and `ChaosController`.
- **LedgerStream.Api**: HTTP Minimal API (`/api/accounts`, `/api/transfers`, `/api/journals`, `/api/reconcile`, `/api/outbox`, `/api/dlq/replay`, `/api/chaos`, `/health`), gRPC (`LedgerGrpcService`), and Prometheus/OpenTelemetry instrumentation.
- **LedgerStream.Worker**: Background host (`OutboxBackgroundWorker`) polling `OutboxDispatcher.DispatchPendingAsync` to publish events to Kafka.

## 3. Double-Entry & Optimistic Concurrency

### Minor-Unit Integer Arithmetic
All monetary values are stored as `long` (`Int64`) minor units (e.g., USD cents). Floating-point types are excluded from the domain and persistence layers to eliminate rounding drift.

### Optimistic Concurrency (`Account.Version`)
`Account.Version` is configured with `.IsConcurrencyToken()` in `LedgerDbContext`. Every balance mutation increments `Version` by `1`. If two concurrent transactions read the same `Account.Version` and attempt to commit, PostgreSQL/EF Core rejects the second commit with a concurrency conflict (`409 Conflict`).

### Deadlock Prevention
In `LedgerService.PostTransferAsync`, source and destination accounts are loaded in deterministic `Guid` order (`firstId < secondId`) before mutating balances. This prevents lock-ordering cycles when opposing transfers (`A -> B` and `B -> A`) execute concurrently.

## 4. Atomic Idempotency + Transactional Outbox

```mermaid
sequenceDiagram
    participant C as Client
    participant A as LedgerStream.Api
    participant DB as PostgreSQL
    participant W as LedgerStream.Worker
    participant K as Kafka

    C->>A: POST /api/transfers (Idempotency-Key)
    A->>A: CanonicalRequestHasher.ComputeTransferHashSpan
    A->>DB: Check IdempotencyRecords by Key
    alt Key exists & hash matches
        DB-->>A: Stored ResponseJson
        A-->>C: 200 OK (DuplicateReplayed)
    else Key exists & hash differs
        A-->>C: 409 Conflict (IdempotencyKeyPayloadMismatch)
    else New Key
        A->>DB: BEGIN TX
        A->>DB: Update Accounts (Version + 1)
        A->>DB: Insert JournalEntry + 2 LedgerEntries
        A->>DB: Insert OutboxMessage (Pending)
        A->>DB: Insert IdempotencyRecord (Key, RequestHash, ResponseJson)
        A->>DB: COMMIT TX
        A-->>C: 201 Created (Completed)
    end

    loop Background Polling
        W->>DB: SELECT OutboxMessages WHERE Status = Pending
        W->>K: Produce TransferPosted event
        W->>DB: UPDATE Status = Published, PublishedAtUtc
    end
```

### Canonical Request Hashing
`CanonicalRequestHasher.ComputeTransferHashSpan` computes a deterministic SHA-256 digest over `(SourceAccountId, DestinationAccountId, AmountMinorUnits, Currency, ReferenceId, Description)`. Reusing an `Idempotency-Key` with identical parameters replays the stored `TransferResult` (`200 OK`); reusing the key with any altered field returns `409 Conflict` (`IdempotencyKeyPayloadMismatch`).

## 5. Failure & Recovery Scenarios

| Scenario | System Behavior | Recovery / Resolution |
| :--- | :--- | :--- |
| **Kafka Outage** | `LedgerStream.Api` continues committing transfers to PostgreSQL. `OutboxDispatcher.DispatchPendingAsync` catches publish errors, increments `RetryCount`, and after `MaxRetryAttempts = 3` transitions messages to `OutboxStatus.DeadLettered`. | Restore Kafka (or disable `SimulateKafkaOutage`), then invoke `POST /api/dlq/replay` (`ReplayDeadLettersAsync`) to publish dead-lettered events and mark them `Published`. |
| **Concurrent Account Race** | Two transfers debit the same account simultaneously. One commits `Version = N + 1`; the second fails the EF Core concurrency token check. | API returns `409 Conflict`. Client retries with the same `Idempotency-Key`. |
| **Idempotency Payload Mismatch** | Client sends an already-committed `Idempotency-Key` with a different amount, currency, or account pair. | API detects hash mismatch and returns `409 Conflict` (`IdempotencyKeyPayloadMismatch`) without mutating balances. |
| **Transient DB Failure** | Simulated via `ChaosState.SimulateDbTransientFailure` or actual DB interruption before `COMMIT`. | Transaction rolls back atomically; no partial `LedgerEntry`, `OutboxMessage`, or `IdempotencyRecord` is persisted. |

## 6. ACID vs. Eventual Consistency Trade-offs

- **Strong Consistency (ACID) on the Write Path**: Account balances, `JournalEntry` rows, `IdempotencyRecord`, and `OutboxMessage` share a single PostgreSQL transaction. Reads from `/api/accounts`, `/api/journals`, and `/api/reconcile` are immediately consistent.
- **Eventual Consistency on the Event Stream**: Downstream Kafka consumers receive `TransferPosted` events asynchronously via `LedgerStream.Worker`. This avoids two-phase commit (2PC) across PostgreSQL and Kafka while guaranteeing at-least-once event delivery. Consumers should deduplicate using `JournalEntryId` or `IdempotencyKey`.
