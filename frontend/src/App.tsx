import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Moon,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import {
  fetchAccounts,
  fetchChaos,
  fetchJournals,
  fetchOutbox,
  postTransfer,
  probeLiveApi,
  replayDlq,
  runReconcile,
  updateChaos,
} from './api';
import type {
  Account,
  ChaosState,
  JournalEntry,
  OutboxSummary,
  PostTransferRequest,
  ReconciliationReport,
  TransferResult,
  TransferStatus,
} from './types';

function newIdempotencyKey(): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `idem-${Date.now()}-${rand}`;
}

function formatMinorUnits(minor: number, currency = 'USD'): string {
  const major = (minor / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${major} ${currency}`;
}

function getStatusSubtitle(status: TransferStatus): string {
  switch (status) {
    case 'Completed':
      return 'New balanced journal entry committed.';
    case 'DuplicateReplayed':
      return 'Cached response returned; balances unchanged.';
    case 'IdempotencyKeyPayloadMismatch':
      return 'Payload mismatch; original transfer preserved.';
    case 'ServerError':
      return 'Transient server error; no ledger changes committed.';
    case 'InsufficientFunds':
      return 'Source account balance too low; transfer rejected.';
    case 'InvalidRequest':
      return 'Request validation failed; no changes committed.';
    case 'CurrencyMismatch':
      return 'Account currency mismatch; transfer rejected.';
    case 'AccountNotFound':
      return 'Source or destination account not found.';
    case 'Conflict':
      return 'Concurrency or state conflict; retry with fresh state.';
  }
}

function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').slice(0, 19) + 'Z';
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('ledgerstream-theme');
    return saved === 'dark' ? 'dark' : 'light';
  });

  const [mode, setMode] = useState<'live' | 'offline'>('live');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [journals, setJournals] = useState<JournalEntry[]>([]);
  const [outboxSummary, setOutboxSummary] = useState<OutboxSummary>({
    pending: 0,
    published: 0,
    deadLettered: 0,
    total: 0,
  });
  const [chaos, setChaos] = useState<ChaosState>({
    simulateKafkaOutage: false,
    injectedLatencyMs: 0,
    simulateDbTransientFailure: false,
  });

  const [reconcileReport, setReconcileReport] = useState<ReconciliationReport | null>(null);
  const [reconciling, setReconciling] = useState(false);

  // Transfer form state
  const [sourceId, setSourceId] = useState('');
  const [destId, setDestId] = useState('');
  const [amountInput, setAmountInput] = useState('250.00');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => newIdempotencyKey());
  const [lastUsedKey, setLastUsedKey] = useState<string>('');
  const [lastTransferPayload, setLastTransferPayload] = useState<PostTransferRequest | null>(null);
  const [referenceId, setReferenceId] = useState('INV-1001');
  const [submitting, setSubmitting] = useState(false);
  const [transferMeta, setTransferMeta] = useState<{
    result: TransferResult;
    httpStatus: number;
    latencyMs: number;
  } | null>(null);

  const [replaying, setReplaying] = useState(false);
  const [replayNote, setReplayNote] = useState<{ text: string; isWarn?: boolean } | null>(null);
  const [scenarioRunning, setScenarioRunning] = useState(false);
  const [scenarioNote, setScenarioNote] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('ledgerstream-theme', theme);
  }, [theme]);

  const refreshAll = useCallback(async () => {
    const [accRes, jrnRes, outRes, chsRes] = await Promise.all([
      fetchAccounts(),
      fetchJournals(25),
      fetchOutbox(),
      fetchChaos(),
    ]);

    setMode(accRes.mode);
    setAccounts(accRes.data);
    setJournals(jrnRes.data);
    setOutboxSummary(outRes.data.summary);
    setChaos(chsRes.data);

    setSourceId((prev) => {
      if (prev && accRes.data.some((a) => a.id === prev)) return prev;
      return accRes.data.find((a) => a.code === 'TREASURY-USD')?.id ?? accRes.data[0]?.id ?? '';
    });

    setDestId((prev) => {
      if (prev && accRes.data.some((a) => a.id === prev)) return prev;
      return accRes.data.find((a) => a.code === 'SETTLEMENT-USD')?.id ?? accRes.data[1]?.id ?? '';
    });
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const accountCodeMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of accounts) {
      map.set(a.id, a.code);
    }
    return map;
  }, [accounts]);

  const handleRetryLive = async () => {
    await probeLiveApi();
    await refreshAll();
  };

  const handleReconcile = async () => {
    setReconciling(true);
    try {
      const res = await runReconcile();
      setMode(res.mode);
      setReconcileReport(res.data);
    } finally {
      setReconciling(false);
    }
  };

  const srcAccount = useMemo(() => accounts.find((a) => a.id === sourceId), [accounts, sourceId]);

  const executeTransfer = async (req: PostTransferRequest) => {
    setSubmitting(true);
    try {
      const res = await postTransfer(req);
      setMode(res.mode);
      setTransferMeta({
        result: res.data,
        httpStatus: res.httpStatus,
        latencyMs: res.latencyMs,
      });

      if (res.data.status === 'Completed' || res.data.status === 'DuplicateReplayed') {
        setLastUsedKey(req.idempotencyKey);
        setLastTransferPayload(req);
      }

      await refreshAll();
      return res;
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedMajor = Number.parseFloat(amountInput);
    const amountMinorUnits = Number.isFinite(parsedMajor) ? Math.round(parsedMajor * 100) : 0;

    await executeTransfer({
      idempotencyKey: idempotencyKey.trim(),
      sourceAccountId: sourceId,
      destinationAccountId: destId,
      amountMinorUnits,
      currency: srcAccount?.currency ?? 'USD',
      referenceId: referenceId.trim() || undefined,
      description: 'Console transfer',
    });
  };

  const handleChaosChange = async (next: ChaosState) => {
    setChaos(next);
    const res = await updateChaos(next);
    setMode(res.mode);
    setChaos(res.data);
  };

  const handleReplayDlq = async () => {
    setReplaying(true);
    setReplayNote(null);
    try {
      const res = await replayDlq();
      setMode(res.mode);
      if (chaos.simulateKafkaOutage && res.data.replayedCount === 0) {
        setReplayNote({
          text: "Disable 'Simulate Kafka Outage' before replaying DLQ.",
          isWarn: true,
        });
      } else {
        setReplayNote({ text: `Replayed ${res.data.replayedCount} message(s)` });
      }
      await refreshAll();
    } finally {
      setReplaying(false);
    }
  };

  const buildCurrentPayload = (key: string, amountMinor?: number): PostTransferRequest => {
    const fallbackSrc = accounts.find((a) => a.code === 'TREASURY-USD')?.id ?? accounts[0]?.id ?? '';
    const fallbackDst = accounts.find((a) => a.code === 'SETTLEMENT-USD')?.id ?? accounts[1]?.id ?? '';
    const activeSrcId = sourceId || fallbackSrc;
    const activeDstId = destId || fallbackDst;
    const activeSrc = accounts.find((a) => a.id === activeSrcId);
    const parsedMajor = Number.parseFloat(amountInput);
    const minor = amountMinor ?? (Number.isFinite(parsedMajor) && parsedMajor > 0 ? Math.round(parsedMajor * 100) : 250_00);
    return {
      idempotencyKey: key,
      sourceAccountId: activeSrcId,
      destinationAccountId: activeDstId,
      amountMinorUnits: minor,
      currency: activeSrc?.currency ?? 'USD',
      referenceId: referenceId.trim() || 'INV-1001',
      description: 'Console transfer',
    };
  };

  const handleScenarioPost = async () => {
    setScenarioRunning(true);
    try {
      const key = newIdempotencyKey();
      setIdempotencyKey(key);
      setScenarioNote('Posting fresh transfer with new Idempotency-Key...');
      const res = await executeTransfer(buildCurrentPayload(key));
      setScenarioNote(`1. Posted transfer: HTTP ${res.httpStatus} (${res.data.status}).`);
    } finally {
      setScenarioRunning(false);
    }
  };

  const handleScenarioReplay = async () => {
    setScenarioRunning(true);
    try {
      let basePayload = lastTransferPayload;
      if (!basePayload) {
        const key = newIdempotencyKey();
        setIdempotencyKey(key);
        setScenarioNote('Posting initial transfer before replaying...');
        basePayload = buildCurrentPayload(key);
        await executeTransfer(basePayload);
      }
      setIdempotencyKey(basePayload.idempotencyKey);
      setScenarioNote('Replaying transfer with identical Idempotency-Key...');
      const res = await executeTransfer(basePayload);
      setScenarioNote(`2. Replayed same key: HTTP ${res.httpStatus} (${res.data.status}).`);
    } finally {
      setScenarioRunning(false);
    }
  };

  const handleScenarioMutate = async () => {
    setScenarioRunning(true);
    try {
      let basePayload = lastTransferPayload;
      if (!basePayload) {
        const key = newIdempotencyKey();
        setIdempotencyKey(key);
        setScenarioNote('Posting initial transfer before mutating amount...');
        basePayload = buildCurrentPayload(key);
        await executeTransfer(basePayload);
      }
      const mutatedMinor = basePayload.amountMinorUnits + 100;
      setIdempotencyKey(basePayload.idempotencyKey);
      setAmountInput((mutatedMinor / 100).toFixed(2));
      setScenarioNote('Reusing Idempotency-Key with mutated amount (+1.00)...');
      const res = await executeTransfer({ ...basePayload, amountMinorUnits: mutatedMinor });
      setScenarioNote(`3. Mutated amount: HTTP ${res.httpStatus} (${res.data.status}).`);
    } finally {
      setScenarioRunning(false);
    }
  };

  const handleScenarioOutageDlqReplay = async () => {
    setScenarioRunning(true);
    setReplayNote(null);
    try {
      setScenarioNote('Step 1/4: Enabling Simulate Kafka Outage...');
      const enabledRes = await updateChaos({ ...chaos, simulateKafkaOutage: true });
      setMode(enabledRes.mode);
      setChaos(enabledRes.data);

      setScenarioNote('Step 2/4: Posting transfer (routes to Dead-Lettered)...');
      const key = newIdempotencyKey();
      setIdempotencyKey(key);
      await executeTransfer(buildCurrentPayload(key));

      setScenarioNote('Step 3/4: Disabling Simulate Kafka Outage...');
      const disabledRes = await updateChaos({ ...enabledRes.data, simulateKafkaOutage: false });
      setMode(disabledRes.mode);
      setChaos(disabledRes.data);

      setScenarioNote('Step 4/4: Replaying Dead-Letter Queue...');
      const dlqRes = await replayDlq();
      setMode(dlqRes.mode);
      setReplayNote({ text: `Replayed ${dlqRes.data.replayedCount} message(s)` });
      await refreshAll();
      setScenarioNote(`4. Outage -> DLQ -> Replay complete: replayed ${dlqRes.data.replayedCount} message(s).`);
    } finally {
      setScenarioRunning(false);
    }
  };

  const handleMutateAmount = () => {
    if (lastUsedKey) {
      setIdempotencyKey(lastUsedKey);
    }
    const current = Number.parseFloat(amountInput);
    const next = Number.isFinite(current) ? (current + 1.0).toFixed(2) : '251.00';
    setAmountInput(next);
  };

  const statusTone = useMemo(() => {
    if (!transferMeta) return 'ok';
    const { status } = transferMeta.result;
    if (status === 'Completed') return 'ok';
    if (status === 'DuplicateReplayed') return 'warn';
    return 'err';
  }, [transferMeta]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <Activity size={18} />
            <span>LedgerStream</span>
          </div>
          {mode === 'live' ? (
            <span className="pill pill-ok mono">LIVE API</span>
          ) : (
            <>
              <span className="pill pill-warn mono">API OFFLINE - LOCAL SIMULATOR</span>
              <button type="button" className="btn btn-sm" onClick={handleRetryLive}>
                <RefreshCw size={12} />
                Retry API
              </button>
            </>
          )}
        </div>

        <div className="topbar-right">
          {reconcileReport && (
            <span
              className={`pill mono ${reconcileReport.isBalanced ? 'pill-ok' : 'pill-danger'}`}
              title={`Checked ${reconcileReport.accountsChecked} accounts, ${reconcileReport.journalEntriesChecked} journals`}
            >
              {reconcileReport.isBalanced ? (
                <CheckCircle2 size={13} />
              ) : (
                <AlertTriangle size={13} />
              )}
              {reconcileReport.isBalanced
                ? `Balanced (${(reconcileReport.netLedgerDriftMinorUnits / 100).toFixed(2)} drift)`
                : `Net Drift: ${(reconcileReport.netLedgerDriftMinorUnits / 100).toFixed(2)}`}
            </span>
          )}

          <button
            type="button"
            className="btn"
            onClick={handleReconcile}
            disabled={reconciling}
          >
            <ShieldCheck size={14} />
            {reconciling ? 'Reconciling...' : 'Reconcile Now'}
          </button>

          <button
            type="button"
            className="btn"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            aria-label="Toggle theme"
          >
            {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
            <span>{theme === 'light' ? 'Dark' : 'Light'}</span>
          </button>
        </div>
      </header>

      <p className="context-strip">
        Double-entry ledger with idempotent transfers, transactional outbox, and chaos/DLQ recovery.
      </p>

      <div className="scenarios-bar">
        <span className="scenarios-label">Quick Scenarios</span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioPost()}
        >
          1. Post Transfer (201)
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioReplay()}
        >
          2. Replay Same Key (200)
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioMutate()}
        >
          3. Mutate Amount (409)
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioOutageDlqReplay()}
        >
          4. Outage -&gt; DLQ -&gt; Replay
        </button>
        {scenarioNote && <span className="scenarios-note mono">{scenarioNote}</span>}
      </div>

      <main className="grid-main">
        {/* Accounts & Balances */}
        <section className="panel col-7">
          <div className="panel-header">
            <h2 className="panel-title">Accounts &amp; Balances</h2>
            <button type="button" className="btn btn-sm" onClick={refreshAll}>
              <RefreshCw size={12} />
              Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Currency</th>
                  <th className="num-col">Balance</th>
                  <th className="num-col">Version</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => (
                  <tr key={acc.id}>
                    <td className="mono">{acc.code}</td>
                    <td>{acc.name}</td>
                    <td className="mono">{acc.currency}</td>
                    <td className="num-col mono">
                      {(acc.balanceMinorUnits / 100).toLocaleString('en-US', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </td>
                    <td className="num-col mono">v{acc.version}</td>
                  </tr>
                ))}
                {accounts.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      No accounts loaded.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Post Transfer */}
        <section className="panel col-5">
          <div className="panel-header">
            <h2 className="panel-title">Post Transfer</h2>
            <span className="mono muted" style={{ fontSize: 11 }}>
              POST /api/transfers
            </span>
          </div>
          <div className="panel-body">
            <form className="form-grid" onSubmit={handleSubmitTransfer}>
              <div className="field">
                <label htmlFor="src-account">Source Account</label>
                <select
                  id="src-account"
                  className="select"
                  value={sourceId}
                  onChange={(e) => setSourceId(e.target.value)}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} ({formatMinorUnits(a.balanceMinorUnits, a.currency)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="dst-account">Destination Account</label>
                <select
                  id="dst-account"
                  className="select"
                  value={destId}
                  onChange={(e) => setDestId(e.target.value)}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} ({formatMinorUnits(a.balanceMinorUnits, a.currency)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="amount-input">Amount ({srcAccount?.currency ?? 'USD'})</label>
                <input
                  id="amount-input"
                  className="input mono"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="ref-input">Reference ID</label>
                <input
                  id="ref-input"
                  className="input mono"
                  type="text"
                  value={referenceId}
                  onChange={(e) => setReferenceId(e.target.value)}
                />
              </div>

              <div className="field field-full">
                <label htmlFor="idem-key">Idempotency-Key</label>
                <div className="key-row">
                  <input
                    id="idem-key"
                    className="input mono"
                    type="text"
                    value={idempotencyKey}
                    onChange={(e) => setIdempotencyKey(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setIdempotencyKey(newIdempotencyKey())}
                  >
                    New Key
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!lastUsedKey}
                    onClick={() => setIdempotencyKey(lastUsedKey)}
                  >
                    Reuse Last Key
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!lastUsedKey}
                    onClick={handleMutateAmount}
                    title="Reuse last Idempotency-Key with a mutated amount to trigger 409 Payload Mismatch"
                  >
                    Mutate Amount
                  </button>
                </div>
              </div>

              <div className="field field-full">
                <button type="submit" className="btn btn-primary" disabled={submitting || scenarioRunning}>
                  <Send size={14} />
                  {submitting ? 'Posting...' : 'Post Transfer'}
                </button>
              </div>
            </form>

            {transferMeta && (
              <div className={`status-box ${statusTone}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong className="mono">
                    HTTP {transferMeta.httpStatus} / {transferMeta.result.status}
                  </strong>
                  <span className="mono">{transferMeta.latencyMs} ms</span>
                </div>
                <div className="muted">{getStatusSubtitle(transferMeta.result.status)}</div>
                {transferMeta.result.journalEntryId && (
                  <div className="mono">Journal: {transferMeta.result.journalEntryId}</div>
                )}
                {transferMeta.result.errorMessage && (
                  <div>{transferMeta.result.errorMessage}</div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Chaos & Outbox Controls */}
        <section className="panel col-5">
          <div className="panel-header">
            <h2 className="panel-title">Chaos &amp; Outbox Controls</h2>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleReplayDlq}
              disabled={replaying || outboxSummary.deadLettered === 0}
            >
              <RotateCcw size={12} />
              {replaying ? 'Replaying...' : 'Replay DLQ'}
            </button>
          </div>
          <div className="panel-body">
            <div className="outbox-stats">
              <div className="stat-card">
                <div className="stat-label">Pending</div>
                <div className="stat-val mono">{outboxSummary.pending}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Published</div>
                <div className="stat-val mono">{outboxSummary.published}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Dead-Lettered</div>
                <div
                  className="stat-val mono"
                  style={{ color: outboxSummary.deadLettered > 0 ? 'var(--danger)' : undefined }}
                >
                  {outboxSummary.deadLettered}
                </div>
              </div>
            </div>

            {replayNote && (
              <div
                className={`mono replay-note ${replayNote.isWarn ? 'replay-note-warn' : 'muted'}`}
                style={{ marginBottom: 12, marginTop: 0 }}
              >
                {replayNote.text}
              </div>
            )}

            <div className="chaos-list">
              <label className="chaos-row" style={{ cursor: 'pointer' }}>
                <div>
                  <div className="chaos-label">Simulate Kafka Outage</div>
                  <div className="chaos-sub">Fails outbox publish; routes to Dead-Lettered</div>
                </div>
                <input
                  type="checkbox"
                  checked={chaos.simulateKafkaOutage}
                  onChange={(e) =>
                    void handleChaosChange({ ...chaos, simulateKafkaOutage: e.target.checked })
                  }
                />
              </label>

              <label className="chaos-row" style={{ cursor: 'pointer' }}>
                <div>
                  <div className="chaos-label">Simulate DB Transient Failure</div>
                  <div className="chaos-sub">Throws transient error on transfer commit</div>
                </div>
                <input
                  type="checkbox"
                  checked={chaos.simulateDbTransientFailure}
                  onChange={(e) =>
                    void handleChaosChange({
                      ...chaos,
                      simulateDbTransientFailure: e.target.checked,
                    })
                  }
                />
              </label>

              <div className="chaos-row">
                <div>
                  <div className="chaos-label">Inject Latency (ms)</div>
                  <div className="chaos-sub">Artificial delay before transaction</div>
                </div>
                <input
                  type="number"
                  className="input mono"
                  style={{ width: 96, textAlign: 'right' }}
                  min={0}
                  max={10000}
                  step={50}
                  value={chaos.injectedLatencyMs}
                  onChange={(e) =>
                    void handleChaosChange({
                      ...chaos,
                      injectedLatencyMs: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </div>
            </div>
          </div>
        </section>

        {/* Recent Journal Entries */}
        <section className="panel col-7">
          <div className="panel-header">
            <h2 className="panel-title">Recent Journal Entries</h2>
            <span className="mono muted" style={{ fontSize: 11 }}>
              {journals.length} shown
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Reference</th>
                  <th>Idempotency Key</th>
                  <th>Lines</th>
                </tr>
              </thead>
              <tbody>
                {journals.map((j) => (
                  <tr key={j.id}>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                      {formatUtc(j.createdAtUtc)}
                    </td>
                    <td className="mono">{j.referenceId}</td>
                    <td
                      className="mono"
                      style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={j.idempotencyKey}
                    >
                      {j.idempotencyKey}
                    </td>
                    <td>
                      <div className="entry-chips">
                        {j.entries.map((line) => (
                          <span key={line.id} className="entry-chip mono">
                            <span className={line.direction === 'Debit' ? 'dir-dr' : 'dir-cr'}>
                              {line.direction === 'Debit' ? 'DR' : 'CR'}
                            </span>
                            <span>{accountCodeMap.get(line.accountId) ?? line.accountId.slice(0, 8)}</span>
                            <span>{(line.amountMinorUnits / 100).toFixed(2)}</span>
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
                {journals.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      No journal entries yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
