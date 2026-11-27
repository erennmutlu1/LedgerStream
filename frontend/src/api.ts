import { simulator } from './simulator';
import type {
  Account,
  ApiCallMeta,
  ChaosState,
  JournalEntry,
  OutboxResponse,
  PostTransferRequest,
  ReconciliationReport,
  TransferResult,
} from './types';

let currentMode: 'live' | 'offline' = 'live';

export function getApiMode(): 'live' | 'offline' {
  return currentMode;
}

async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit, timeoutMs = 4000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function withFallback<T>(
  liveCall: () => Promise<{ data: T; httpStatus: number }>,
  offlineCall: () => Promise<{ data: T; httpStatus: number }> | { data: T; httpStatus: number },
  timeoutMs = 4000
): Promise<ApiCallMeta<T>> {
  const start = performance.now();
  if (currentMode === 'live') {
    try {
      const res = await liveCall();
      return {
        data: res.data,
        httpStatus: res.httpStatus,
        latencyMs: Math.round(performance.now() - start),
        mode: 'live',
      };
    } catch {
      currentMode = 'offline';
    }
  } else {
    void timeoutMs;
  }

  const fallbackStart = performance.now();
  const offlineRes = await offlineCall();
  return {
    data: offlineRes.data,
    httpStatus: offlineRes.httpStatus,
    latencyMs: Math.round(performance.now() - fallbackStart),
    mode: 'offline',
  };
}

export async function probeLiveApi(): Promise<boolean> {
  try {
    const res = await fetchWithTimeout('/api/accounts', undefined, 2000);
    if (res.ok) {
      currentMode = 'live';
      return true;
    }
  } catch {
    // stay offline
  }
  currentMode = 'offline';
  return false;
}

export async function fetchAccounts(): Promise<ApiCallMeta<Account[]>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout('/api/accounts', undefined, 2500);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: (await res.json()) as Account[], httpStatus: res.status };
    },
    () => ({ data: simulator.getAccounts(), httpStatus: 200 })
  );
}

export async function fetchJournals(limit = 25): Promise<ApiCallMeta<JournalEntry[]>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout(`/api/journals?limit=${limit}`, undefined, 2500);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: (await res.json()) as JournalEntry[], httpStatus: res.status };
    },
    () => ({ data: simulator.getJournals(limit), httpStatus: 200 })
  );
}

export async function fetchOutbox(): Promise<ApiCallMeta<OutboxResponse>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout('/api/outbox', undefined, 2500);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: (await res.json()) as OutboxResponse, httpStatus: res.status };
    },
    () => ({ data: simulator.getOutbox(), httpStatus: 200 })
  );
}

export async function fetchChaos(): Promise<ApiCallMeta<ChaosState>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout('/api/chaos', undefined, 2500);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: (await res.json()) as ChaosState, httpStatus: res.status };
    },
    () => ({ data: simulator.getChaos(), httpStatus: 200 })
  );
}

export async function updateChaos(state: ChaosState): Promise<ApiCallMeta<ChaosState>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout('/api/chaos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: (await res.json()) as ChaosState, httpStatus: res.status };
    },
    () => ({ data: simulator.updateChaos(state), httpStatus: 200 })
  );
}

export async function postTransfer(req: PostTransferRequest): Promise<ApiCallMeta<TransferResult>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout(
        '/api/transfers',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': req.idempotencyKey,
          },
          body: JSON.stringify(req),
        },
        15000
      );

      if (res.status >= 500) {
        const text = await res.text();
        return {
          httpStatus: res.status,
          data: {
            status: 'ServerError',
            journalEntryId: null,
            sourceBalanceMinorUnits: null,
            destinationBalanceMinorUnits: null,
            errorMessage: text || `Server error (${res.status})`,
          },
        };
      }

      const data = (await res.json()) as TransferResult;
      return { data, httpStatus: res.status };
    },
    async () => {
      const sim = await simulator.postTransfer(req);
      return { data: sim.result, httpStatus: sim.httpStatus };
    }
  );
}

export async function runReconcile(): Promise<ApiCallMeta<ReconciliationReport>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout('/api/reconcile', undefined, 5000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: (await res.json()) as ReconciliationReport, httpStatus: res.status };
    },
    () => ({ data: simulator.reconcile(), httpStatus: 200 })
  );
}

export async function replayDlq(): Promise<ApiCallMeta<{ replayedCount: number }>> {
  return withFallback(
    async () => {
      const res = await fetchWithTimeout('/api/dlq/replay?maxCount=50', { method: 'POST' }, 5000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: (await res.json()) as { replayedCount: number }, httpStatus: res.status };
    },
    () => ({ data: simulator.replayDlq(50), httpStatus: 200 })
  );
}
