export type TransferStatus =
  | 'Completed'
  | 'DuplicateReplayed'
  | 'Conflict'
  | 'ServerError'
  | 'InsufficientFunds'
  | 'InvalidRequest'
  | 'IdempotencyKeyPayloadMismatch'
  | 'AccountNotFound'
  | 'CurrencyMismatch';

export type EntryDirection = 'Debit' | 'Credit';

export type OutboxStatus = 'Pending' | 'Published' | 'DeadLettered';

export interface Account {
  id: string;
  code: string;
  name: string;
  currency: string;
  kind: string;
  balanceMinorUnits: number;
  allowNegativeBalance: boolean;
  version: number;
  createdAtUtc: string;
}

export interface LedgerEntry {
  id: string;
  journalEntryId: string;
  accountId: string;
  direction: EntryDirection;
  amountMinorUnits: number;
  currency: string;
  createdAtUtc: string;
}

export interface JournalEntry {
  id: string;
  referenceId: string;
  idempotencyKey: string;
  description: string;
  createdAtUtc: string;
  entries: LedgerEntry[];
}

export interface PostTransferRequest {
  idempotencyKey: string;
  sourceAccountId: string;
  destinationAccountId: string;
  amountMinorUnits: number;
  currency: string;
  referenceId?: string;
  description?: string;
}

export interface TransferResult {
  status: TransferStatus;
  journalEntryId: string | null;
  sourceBalanceMinorUnits: number | null;
  destinationBalanceMinorUnits: number | null;
  errorMessage?: string | null;
}

export interface AccountBalanceSnapshot {
  accountId: string;
  code: string;
  name: string;
  currency: string;
  storedBalanceMinorUnits: number;
  computedLedgerSumMinorUnits: number;
  driftMinorUnits: number;
}

export interface ReconciliationReport {
  generatedAtUtc: string;
  accountsChecked: number;
  journalEntriesChecked: number;
  totalDebitsMinorUnits: number;
  totalCreditsMinorUnits: number;
  netLedgerDriftMinorUnits: number;
  isBalanced: boolean;
  driftedAccounts: AccountBalanceSnapshot[];
}

export interface OutboxSummary {
  pending: number;
  published: number;
  deadLettered: number;
  total: number;
}

export interface OutboxMessage {
  id: string;
  eventType: string;
  aggregateId: string;
  payload: string;
  status: OutboxStatus;
  retryCount: number;
  lastError?: string | null;
  createdAtUtc: string;
  publishedAtUtc?: string | null;
}

export interface OutboxResponse {
  summary: OutboxSummary;
  messages: OutboxMessage[];
}

export interface ChaosState {
  simulateKafkaOutage: boolean;
  injectedLatencyMs: number;
  simulateDbTransientFailure: boolean;
}

export interface ApiCallMeta<T> {
  data: T;
  httpStatus: number;
  latencyMs: number;
  mode: 'live' | 'offline';
}
