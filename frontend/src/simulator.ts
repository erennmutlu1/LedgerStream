import type {
  Account,
  ChaosState,
  JournalEntry,
  OutboxMessage,
  OutboxResponse,
  PostTransferRequest,
  ReconciliationReport,
  TransferResult,
} from './types';

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function canonicalHash(req: PostTransferRequest): string {
  return [
    req.sourceAccountId,
    req.destinationAccountId,
    req.amountMinorUnits,
    req.currency.trim().toUpperCase(),
    req.referenceId ?? '',
    req.description ?? '',
  ].join('|');
}

interface StoredIdempotency {
  hash: string;
  result: TransferResult;
}

class LocalLedgerSimulator {
  private accounts: Account[];
  private journals: JournalEntry[];
  private outbox: OutboxMessage[];
  private idempotencyMap = new Map<string, StoredIdempotency>();
  private chaos: ChaosState = {
    simulateKafkaOutage: false,
    injectedLatencyMs: 0,
    simulateDbTransientFailure: false,
  };

  constructor() {
    const now = new Date().toISOString();
    const openingId = makeId();
    const treasuryId = makeId();
    const escrowId = makeId();
    const settlementId = makeId();
    const feesId = makeId();
    const openingJournalId = makeId();

    this.accounts = [
      {
        id: treasuryId,
        code: 'TREASURY-USD',
        name: 'Treasury Operating Account (USD)',
        currency: 'USD',
        kind: 'Asset',
        balanceMinorUnits: 1_000_000_00,
        allowNegativeBalance: false,
        version: 1,
        createdAtUtc: now,
      },
      {
        id: escrowId,
        code: 'ESCROW-USD',
        name: 'Customer Escrow Account (USD)',
        currency: 'USD',
        kind: 'Asset',
        balanceMinorUnits: 0,
        allowNegativeBalance: false,
        version: 1,
        createdAtUtc: now,
      },
      {
        id: settlementId,
        code: 'SETTLEMENT-USD',
        name: 'Merchant Settlement Account (USD)',
        currency: 'USD',
        kind: 'Asset',
        balanceMinorUnits: 0,
        allowNegativeBalance: false,
        version: 1,
        createdAtUtc: now,
      },
      {
        id: feesId,
        code: 'FEES-USD',
        name: 'Platform Fees Account (USD)',
        currency: 'USD',
        kind: 'Asset',
        balanceMinorUnits: 0,
        allowNegativeBalance: false,
        version: 1,
        createdAtUtc: now,
      },
      {
        id: openingId,
        code: 'SYSTEM:OPENING',
        name: 'System Opening Equity (USD)',
        currency: 'USD',
        kind: 'Equity',
        balanceMinorUnits: -1_000_000_00,
        allowNegativeBalance: true,
        version: 2,
        createdAtUtc: now,
      },
    ];

    this.journals = [
      {
        id: openingJournalId,
        referenceId: 'OPENING:TREASURY-USD',
        idempotencyKey: `OPENING:${treasuryId}`,
        description: 'Opening balance for TREASURY-USD',
        createdAtUtc: now,
        entries: [
          {
            id: makeId(),
            journalEntryId: openingJournalId,
            accountId: openingId,
            direction: 'Credit',
            amountMinorUnits: 1_000_000_00,
            currency: 'USD',
            createdAtUtc: now,
          },
          {
            id: makeId(),
            journalEntryId: openingJournalId,
            accountId: treasuryId,
            direction: 'Debit',
            amountMinorUnits: 1_000_000_00,
            currency: 'USD',
            createdAtUtc: now,
          },
        ],
      },
    ];

    this.outbox = [];

    this.seedTransfer({
      idempotencyKey: 'seed-tx-001',
      sourceAccountId: treasuryId,
      destinationAccountId: escrowId,
      amountMinorUnits: 250_00,
      currency: 'USD',
      referenceId: 'SEED-TX-001',
      description: 'Seeded escrow allocation',
    });
    this.seedTransfer({
      idempotencyKey: 'seed-tx-002',
      sourceAccountId: treasuryId,
      destinationAccountId: settlementId,
      amountMinorUnits: 500_00,
      currency: 'USD',
      referenceId: 'SEED-TX-002',
      description: 'Seeded merchant settlement',
    });
    this.seedTransfer({
      idempotencyKey: 'seed-tx-003',
      sourceAccountId: settlementId,
      destinationAccountId: feesId,
      amountMinorUnits: 15_00,
      currency: 'USD',
      referenceId: 'SEED-TX-003',
      description: 'Seeded platform fee',
    });
  }

  private seedTransfer(req: PostTransferRequest): void {
    const src = this.accounts.find((a) => a.id === req.sourceAccountId);
    const dst = this.accounts.find((a) => a.id === req.destinationAccountId);
    if (!src || !dst) return;

    src.balanceMinorUnits -= req.amountMinorUnits;
    src.version += 1;
    dst.balanceMinorUnits += req.amountMinorUnits;
    dst.version += 1;

    const now = new Date().toISOString();
    const journalId = makeId();
    const journal: JournalEntry = {
      id: journalId,
      referenceId: req.referenceId ?? `TX-${journalId.slice(0, 8).toUpperCase()}`,
      idempotencyKey: req.idempotencyKey,
      description: req.description ?? 'Seeded transfer',
      createdAtUtc: now,
      entries: [
        {
          id: makeId(),
          journalEntryId: journalId,
          accountId: src.id,
          direction: 'Credit',
          amountMinorUnits: req.amountMinorUnits,
          currency: req.currency,
          createdAtUtc: now,
        },
        {
          id: makeId(),
          journalEntryId: journalId,
          accountId: dst.id,
          direction: 'Debit',
          amountMinorUnits: req.amountMinorUnits,
          currency: req.currency,
          createdAtUtc: now,
        },
      ],
    };
    this.journals.unshift(journal);

    this.outbox.unshift({
      id: makeId(),
      eventType: 'TransferPosted',
      aggregateId: journalId,
      payload: JSON.stringify({
        JournalEntryId: journalId,
        IdempotencyKey: req.idempotencyKey,
        SourceAccountId: src.id,
        DestinationAccountId: dst.id,
        AmountMinorUnits: req.amountMinorUnits,
        Currency: req.currency,
      }),
      status: 'Published',
      retryCount: 0,
      lastError: null,
      createdAtUtc: now,
      publishedAtUtc: now,
    });

    this.idempotencyMap.set(req.idempotencyKey, {
      hash: canonicalHash(req),
      result: {
        status: 'Completed',
        journalEntryId: journalId,
        sourceBalanceMinorUnits: src.balanceMinorUnits,
        destinationBalanceMinorUnits: dst.balanceMinorUnits,
      },
    });
  }

  getAccounts(): Account[] {
    return this.accounts.map((a) => ({ ...a }));
  }

  getJournals(limit = 25): JournalEntry[] {
    return this.journals.slice(0, limit).map((j) => ({
      ...j,
      entries: j.entries.map((e) => ({ ...e })),
    }));
  }

  getChaos(): ChaosState {
    return { ...this.chaos };
  }

  updateChaos(next: ChaosState): ChaosState {
    this.chaos = {
      simulateKafkaOutage: Boolean(next.simulateKafkaOutage),
      injectedLatencyMs: Math.max(0, Math.min(10000, Number(next.injectedLatencyMs) || 0)),
      simulateDbTransientFailure: Boolean(next.simulateDbTransientFailure),
    };
    return this.getChaos();
  }

  getOutbox(): OutboxResponse {
    let pending = 0;
    let published = 0;
    let deadLettered = 0;
    for (const msg of this.outbox) {
      if (msg.status === 'Pending') pending++;
      else if (msg.status === 'Published') published++;
      else if (msg.status === 'DeadLettered') deadLettered++;
    }
    return {
      summary: {
        pending,
        published,
        deadLettered,
        total: this.outbox.length,
      },
      messages: this.outbox.slice(0, 50).map((m) => ({ ...m })),
    };
  }

  replayDlq(maxCount = 50): { replayedCount: number } {
    if (this.chaos.simulateKafkaOutage) {
      let touched = 0;
      for (const msg of this.outbox) {
        if (msg.status === 'DeadLettered' && touched < maxCount) {
          msg.retryCount += 1;
          msg.lastError = 'Simulated Kafka broker outage (chaos enabled).';
          touched++;
        }
      }
      return { replayedCount: 0 };
    }

    let replayedCount = 0;
    const now = new Date().toISOString();
    for (const msg of this.outbox) {
      if (msg.status === 'DeadLettered' && replayedCount < maxCount) {
        msg.status = 'Published';
        msg.publishedAtUtc = now;
        msg.lastError = null;
        replayedCount++;
      }
    }
    return { replayedCount };
  }

  reconcile(): ReconciliationReport {
    let totalDebits = 0;
    let totalCredits = 0;
    const computedByAccount = new Map<string, number>();

    for (const j of this.journals) {
      for (const e of j.entries) {
        if (e.direction === 'Debit') {
          totalDebits += e.amountMinorUnits;
          computedByAccount.set(e.accountId, (computedByAccount.get(e.accountId) ?? 0) + e.amountMinorUnits);
        } else {
          totalCredits += e.amountMinorUnits;
          computedByAccount.set(e.accountId, (computedByAccount.get(e.accountId) ?? 0) - e.amountMinorUnits);
        }
      }
    }

    const driftedAccounts = [];
    for (const acc of this.accounts) {
      const computed = computedByAccount.get(acc.id) ?? 0;
      const drift = acc.balanceMinorUnits - computed;
      if (drift !== 0) {
        driftedAccounts.push({
          accountId: acc.id,
          code: acc.code,
          name: acc.name,
          currency: acc.currency,
          storedBalanceMinorUnits: acc.balanceMinorUnits,
          computedLedgerSumMinorUnits: computed,
          driftMinorUnits: drift,
        });
      }
    }

    const netDrift = totalDebits - totalCredits;
    return {
      generatedAtUtc: new Date().toISOString(),
      accountsChecked: this.accounts.length,
      journalEntriesChecked: this.journals.length,
      totalDebitsMinorUnits: totalDebits,
      totalCreditsMinorUnits: totalCredits,
      netLedgerDriftMinorUnits: netDrift,
      isBalanced: netDrift === 0 && driftedAccounts.length === 0,
      driftedAccounts,
    };
  }

  async postTransfer(req: PostTransferRequest): Promise<{ result: TransferResult; httpStatus: number }> {
    if (this.chaos.injectedLatencyMs > 0) {
      await sleep(this.chaos.injectedLatencyMs);
    }

    if (this.chaos.simulateDbTransientFailure) {
      return {
        httpStatus: 500,
        result: {
          status: 'ServerError',
          journalEntryId: null,
          sourceBalanceMinorUnits: null,
          destinationBalanceMinorUnits: null,
          errorMessage: 'Simulated database transient failure (chaos enabled).',
        },
      };
    }

    const key = req.idempotencyKey.trim();
    if (!key) {
      return {
        httpStatus: 400,
        result: {
          status: 'InvalidRequest',
          journalEntryId: null,
          sourceBalanceMinorUnits: null,
          destinationBalanceMinorUnits: null,
          errorMessage: 'Idempotency-Key is required.',
        },
      };
    }

    if (req.amountMinorUnits <= 0 || !Number.isFinite(req.amountMinorUnits)) {
      return {
        httpStatus: 400,
        result: {
          status: 'InvalidRequest',
          journalEntryId: null,
          sourceBalanceMinorUnits: null,
          destinationBalanceMinorUnits: null,
          errorMessage: 'Amount must be greater than zero.',
        },
      };
    }

    if (req.sourceAccountId === req.destinationAccountId) {
      return {
        httpStatus: 400,
        result: {
          status: 'InvalidRequest',
          journalEntryId: null,
          sourceBalanceMinorUnits: null,
          destinationBalanceMinorUnits: null,
          errorMessage: 'Source and destination accounts must differ.',
        },
      };
    }

    const hash = canonicalHash(req);
    const existing = this.idempotencyMap.get(key);
    if (existing) {
      if (existing.hash !== hash) {
        return {
          httpStatus: 409,
          result: {
            status: 'IdempotencyKeyPayloadMismatch',
            journalEntryId: existing.result.journalEntryId,
            sourceBalanceMinorUnits: null,
            destinationBalanceMinorUnits: null,
            errorMessage: 'Idempotency-Key was already used with a different transfer payload.',
          },
        };
      }
      return {
        httpStatus: 200,
        result: {
          ...existing.result,
          status: 'DuplicateReplayed',
        },
      };
    }

    const src = this.accounts.find((a) => a.id === req.sourceAccountId);
    const dst = this.accounts.find((a) => a.id === req.destinationAccountId);
    if (!src || !dst) {
      return {
        httpStatus: 404,
        result: {
          status: 'AccountNotFound',
          journalEntryId: null,
          sourceBalanceMinorUnits: null,
          destinationBalanceMinorUnits: null,
          errorMessage: 'Source or destination account was not found.',
        },
      };
    }

    const normCurrency = req.currency.trim().toUpperCase();
    if (src.currency !== normCurrency || dst.currency !== normCurrency) {
      return {
        httpStatus: 422,
        result: {
          status: 'CurrencyMismatch',
          journalEntryId: null,
          sourceBalanceMinorUnits: src.balanceMinorUnits,
          destinationBalanceMinorUnits: dst.balanceMinorUnits,
          errorMessage: 'Account currency does not match transfer currency.',
        },
      };
    }

    if (!src.allowNegativeBalance && src.balanceMinorUnits < req.amountMinorUnits) {
      return {
        httpStatus: 422,
        result: {
          status: 'InsufficientFunds',
          journalEntryId: null,
          sourceBalanceMinorUnits: src.balanceMinorUnits,
          destinationBalanceMinorUnits: dst.balanceMinorUnits,
          errorMessage: 'Insufficient funds in source account.',
        },
      };
    }

    src.balanceMinorUnits -= req.amountMinorUnits;
    src.version += 1;
    dst.balanceMinorUnits += req.amountMinorUnits;
    dst.version += 1;

    const now = new Date().toISOString();
    const journalId = makeId();
    const journal: JournalEntry = {
      id: journalId,
      referenceId: req.referenceId?.trim() || `TX-${journalId.slice(0, 8).toUpperCase()}`,
      idempotencyKey: key,
      description: req.description?.trim() || 'Console transfer',
      createdAtUtc: now,
      entries: [
        {
          id: makeId(),
          journalEntryId: journalId,
          accountId: src.id,
          direction: 'Credit',
          amountMinorUnits: req.amountMinorUnits,
          currency: normCurrency,
          createdAtUtc: now,
        },
        {
          id: makeId(),
          journalEntryId: journalId,
          accountId: dst.id,
          direction: 'Debit',
          amountMinorUnits: req.amountMinorUnits,
          currency: normCurrency,
          createdAtUtc: now,
        },
      ],
    };
    this.journals.unshift(journal);

    const outboxMsg: OutboxMessage = {
      id: makeId(),
      eventType: 'TransferPosted',
      aggregateId: journalId,
      payload: JSON.stringify({
        JournalEntryId: journalId,
        IdempotencyKey: key,
        SourceAccountId: src.id,
        DestinationAccountId: dst.id,
        AmountMinorUnits: req.amountMinorUnits,
        Currency: normCurrency,
      }),
      status: this.chaos.simulateKafkaOutage ? 'DeadLettered' : 'Published',
      retryCount: this.chaos.simulateKafkaOutage ? 3 : 0,
      lastError: this.chaos.simulateKafkaOutage
        ? 'Simulated Kafka broker outage (chaos enabled).'
        : null,
      createdAtUtc: now,
      publishedAtUtc: this.chaos.simulateKafkaOutage ? null : now,
    };
    this.outbox.unshift(outboxMsg);

    const result: TransferResult = {
      status: 'Completed',
      journalEntryId: journalId,
      sourceBalanceMinorUnits: src.balanceMinorUnits,
      destinationBalanceMinorUnits: dst.balanceMinorUnits,
    };

    this.idempotencyMap.set(key, { hash, result });
    return { httpStatus: 201, result };
  }
}

export const simulator = new LocalLedgerSimulator();
