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
  getApiMode,
  postTransfer,
  probeLiveApi,
  replayDlq,
  runReconcile,
  updateChaos,
} from './api';
import { AccountSelect } from './components/AccountSelect';
import { translations, type Lang } from './i18n';
import type {
  Account,
  ChaosState,
  JournalEntry,
  OutboxSummary,
  PostTransferRequest,
  ReconciliationReport,
  TransferResult,
} from './types';

function newIdempotencyKey(): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `idem-${Date.now()}-${rand}`;
}

export function parseMinorUnits(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+([.,]\d+)?$/.test(trimmed)) return null;
  const normalized = trimmed.replace(',', '.');
  const [wholePart, fracPart = ''] = normalized.split('.');
  if (fracPart.length > 2) return null;
  const paddedFrac = fracPart.padEnd(2, '0');
  const minor = Number(wholePart) * 100 + Number(paddedFrac);
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  return minor;
}

function formatMinorPlain(minor: number): string {
  const whole = Math.floor(minor / 100);
  const frac = String(minor % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').slice(0, 19) + 'Z';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('ledgerstream-theme');
    return saved === 'dark' ? 'dark' : 'light';
  });

  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem('ledgerstream-lang');
    return saved === 'tr' ? 'tr' : 'en';
  });

  const t = translations[lang];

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

  useEffect(() => {
    localStorage.setItem('ledgerstream-lang', lang);
  }, [lang]);

  const transferableAccounts = useMemo(
    () => accounts.filter((a) => a.code !== 'SYSTEM:OPENING' && a.kind !== 'Equity'),
    [accounts]
  );

  const refreshAll = useCallback(async () => {
    const [accRes, jrnRes, outRes, chsRes] = await Promise.all([
      fetchAccounts(),
      fetchJournals(25),
      fetchOutbox(),
      fetchChaos(),
    ]);

    setMode(getApiMode());
    setAccounts(accRes.data);
    setJournals(jrnRes.data);
    setOutboxSummary(outRes.data.summary);
    setChaos(chsRes.data);

    const eligible = accRes.data.filter(
      (a) => a.code !== 'SYSTEM:OPENING' && a.kind !== 'Equity'
    );

    const defaultSrc =
      eligible.find((a) => a.code === 'TREASURY-USD')?.id ?? eligible[0]?.id ?? '';
    const defaultDst =
      eligible.find((a) => a.code === 'SETTLEMENT-USD')?.id ??
      eligible.find((a) => a.id !== defaultSrc)?.id ??
      '';

    setSourceId((prev) => (prev && eligible.some((a) => a.id === prev) ? prev : defaultSrc));
    setDestId((prev) => (prev && eligible.some((a) => a.id === prev) ? prev : defaultDst));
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
      setMode(getApiMode());
      setReconcileReport(res.data);
    } finally {
      setReconciling(false);
    }
  };

  const srcAccount = useMemo(
    () => transferableAccounts.find((a) => a.id === sourceId),
    [transferableAccounts, sourceId]
  );

  const parsedAmountMinor = useMemo(() => parseMinorUnits(amountInput), [amountInput]);
  const isAmountInvalid = parsedAmountMinor === null;
  const isSameAccount = Boolean(sourceId && destId && sourceId === destId);
  const canSubmit =
    !submitting &&
    !scenarioRunning &&
    !isAmountInvalid &&
    !isSameAccount &&
    Boolean(sourceId) &&
    Boolean(destId) &&
    Boolean(idempotencyKey.trim());

  const executeTransfer = async (req: PostTransferRequest) => {
    setSubmitting(true);
    try {
      const res = await postTransfer(req);
      setMode(getApiMode());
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

      if (res.data.status === 'Completed') {
        const recRes = await runReconcile();
        setMode(getApiMode());
        setReconcileReport(recRes.data);
      }

      return res;
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedAmountMinor === null || isSameAccount || !sourceId || !destId) return;

    await executeTransfer({
      idempotencyKey: idempotencyKey.trim(),
      sourceAccountId: sourceId,
      destinationAccountId: destId,
      amountMinorUnits: parsedAmountMinor,
      currency: srcAccount?.currency ?? 'USD',
      referenceId: referenceId.trim() || undefined,
      description: 'Console transfer',
    });
  };

  const handleChaosChange = async (next: ChaosState) => {
    setChaos(next);
    const res = await updateChaos(next);
    setMode(getApiMode());
    setChaos(res.data);
  };

  const handleReplayDlq = async () => {
    setReplaying(true);
    setReplayNote(null);
    try {
      const res = await replayDlq();
      setMode(getApiMode());
      if (chaos.simulateKafkaOutage && res.data.replayedCount === 0) {
        setReplayNote({
          text: t.replayWarnOutage,
          isWarn: true,
        });
      } else {
        setReplayNote({ text: t.replaySuccess(res.data.replayedCount) });
      }
      await refreshAll();
    } finally {
      setReplaying(false);
    }
  };

  const resolveScenarioAccounts = (): { srcId: string; dstId: string } => {
    const validSrc = transferableAccounts.some((a) => a.id === sourceId);
    const validDst = transferableAccounts.some((a) => a.id === destId);
    if (validSrc && validDst && sourceId !== destId) {
      return { srcId: sourceId, dstId: destId };
    }
    const fallbackSrc =
      transferableAccounts.find((a) => a.code === 'TREASURY-USD')?.id ??
      transferableAccounts[0]?.id ??
      '';
    const fallbackDst =
      transferableAccounts.find((a) => a.code === 'SETTLEMENT-USD' && a.id !== fallbackSrc)?.id ??
      transferableAccounts.find((a) => a.id !== fallbackSrc)?.id ??
      '';
    if (fallbackSrc) setSourceId(fallbackSrc);
    if (fallbackDst) setDestId(fallbackDst);
    return { srcId: fallbackSrc, dstId: fallbackDst };
  };

  const buildScenarioPayload = (key: string, amountMinor?: number): PostTransferRequest => {
    const { srcId, dstId } = resolveScenarioAccounts();
    const activeSrc = transferableAccounts.find((a) => a.id === srcId);
    const minor = amountMinor ?? (parsedAmountMinor !== null ? parsedAmountMinor : 25000);
    return {
      idempotencyKey: key,
      sourceAccountId: srcId,
      destinationAccountId: dstId,
      amountMinorUnits: minor,
      currency: activeSrc?.currency ?? 'USD',
      referenceId: referenceId.trim() || 'INV-1001',
      description: 'Console transfer',
    };
  };

  const syncFormToPayload = (payload: PostTransferRequest) => {
    setSourceId(payload.sourceAccountId);
    setDestId(payload.destinationAccountId);
    setReferenceId(payload.referenceId ?? 'INV-1001');
    setAmountInput(formatMinorPlain(payload.amountMinorUnits));
    setIdempotencyKey(payload.idempotencyKey);
  };

  const handleScenarioPost = async () => {
    setScenarioRunning(true);
    try {
      const key = newIdempotencyKey();
      const payload = buildScenarioPayload(key);
      syncFormToPayload(payload);
      setScenarioNote(t.scenario1Running);
      const res = await executeTransfer(payload);
      if (res.data.status === 'Completed') {
        setScenarioNote(t.scenario1Success(res.httpStatus, res.data.status));
      } else {
        setScenarioNote(t.scenario1Failed(res.httpStatus, res.data.status));
      }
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
        basePayload = buildScenarioPayload(key);
        syncFormToPayload(basePayload);
        setScenarioNote(t.scenarioBaseRunning);
        const baseRes = await executeTransfer(basePayload);
        if (baseRes.data.status !== 'Completed') {
          setScenarioNote(t.scenarioBaseAborted(baseRes.httpStatus, baseRes.data.status));
          return;
        }
      } else {
        syncFormToPayload(basePayload);
      }
      setScenarioNote(t.scenario2Running);
      const res = await executeTransfer(basePayload);
      setScenarioNote(t.scenario2Done(res.httpStatus, res.data.status));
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
        basePayload = buildScenarioPayload(key);
        syncFormToPayload(basePayload);
        setScenarioNote(t.scenarioBaseRunning);
        const baseRes = await executeTransfer(basePayload);
        if (baseRes.data.status !== 'Completed') {
          setScenarioNote(t.scenarioBaseAborted(baseRes.httpStatus, baseRes.data.status));
          return;
        }
      } else {
        syncFormToPayload(basePayload);
      }
      const mutatedMinor = basePayload.amountMinorUnits + 100;
      setIdempotencyKey(basePayload.idempotencyKey);
      setAmountInput(formatMinorPlain(mutatedMinor));
      setScenarioNote(t.scenario3Running);
      const res = await executeTransfer({ ...basePayload, amountMinorUnits: mutatedMinor });
      setScenarioNote(t.scenario3Done(res.httpStatus, res.data.status));
    } finally {
      setScenarioRunning(false);
    }
  };

  const handleScenarioOutageDlqReplay = async () => {
    setScenarioRunning(true);
    setReplayNote(null);
    let outageEnabled = false;
    let latestChaos = chaos;
    try {
      setScenarioNote(t.scenario4Step1);
      const enabledRes = await updateChaos({ ...chaos, simulateKafkaOutage: true });
      outageEnabled = true;
      latestChaos = enabledRes.data;
      setMode(getApiMode());
      setChaos(enabledRes.data);

      setScenarioNote(t.scenario4Step2);
      const key = newIdempotencyKey();
      const payload = buildScenarioPayload(key);
      syncFormToPayload(payload);
      const transferRes = await executeTransfer(payload);
      if (transferRes.data.status !== 'Completed') {
        setScenarioNote(t.scenario4Aborted(transferRes.httpStatus, transferRes.data.status));
        return;
      }

      setScenarioNote(t.scenario4Step3);
      const disabledRes = await updateChaos({ ...latestChaos, simulateKafkaOutage: false });
      outageEnabled = false;
      latestChaos = disabledRes.data;
      setMode(getApiMode());
      setChaos(disabledRes.data);

      setScenarioNote(t.scenario4Step4);
      if (getApiMode() === 'live') {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const outRes = await fetchOutbox();
          setMode(getApiMode());
          setOutboxSummary(outRes.data.summary);
          if (outRes.data.summary.deadLettered > 0) break;
          await sleep(200);
        }
      }

      const dlqRes = await replayDlq();
      setMode(getApiMode());
      setReplayNote({ text: t.replaySuccess(dlqRes.data.replayedCount) });
      await refreshAll();
      setScenarioNote(t.scenario4Done(dlqRes.data.replayedCount));
    } catch {
      setScenarioNote(t.scenario4Error);
    } finally {
      if (outageEnabled) {
        try {
          const restored = await updateChaos({ ...latestChaos, simulateKafkaOutage: false });
          setMode(getApiMode());
          setChaos(restored.data);
        } catch {
          // Best-effort restore
        }
      }
      setScenarioRunning(false);
    }
  };

  const handleMutateAmount = () => {
    if (lastUsedKey) {
      setIdempotencyKey(lastUsedKey);
    }
    const nextMinor = parsedAmountMinor !== null ? parsedAmountMinor + 100 : 25100;
    setAmountInput(formatMinorPlain(nextMinor));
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
            <span className="pill pill-ok mono">{t.liveApi}</span>
          ) : (
            <>
              <span className="pill pill-warn mono">{t.offlineSimulator}</span>
              <button type="button" className="btn btn-sm" onClick={handleRetryLive}>
                <RefreshCw size={12} />
                {t.retryApi}
              </button>
            </>
          )}
        </div>

        <div className="topbar-right topbar-actions">
          {reconcileReport && (
            <span
              className={`pill mono ${reconcileReport.isBalanced ? 'pill-ok' : 'pill-danger'}`}
              title={t.reconcileTitle(
                reconcileReport.accountsChecked,
                reconcileReport.journalEntriesChecked
              )}
            >
              {reconcileReport.isBalanced ? (
                <CheckCircle2 size={13} />
              ) : (
                <AlertTriangle size={13} />
              )}
              {reconcileReport.isBalanced
                ? t.balanced((reconcileReport.netLedgerDriftMinorUnits / 100).toFixed(2))
                : t.netDrift((reconcileReport.netLedgerDriftMinorUnits / 100).toFixed(2))}
            </span>
          )}

          <button
            type="button"
            className="btn"
            onClick={handleReconcile}
            disabled={reconciling}
          >
            <ShieldCheck size={14} />
            {reconciling ? t.reconciling : t.reconcileNow}
          </button>

          <button
            type="button"
            className="btn mono"
            onClick={() => setLang((l) => (l === 'en' ? 'tr' : 'en'))}
            aria-label={t.langToggleAria}
          >
            <span style={{ opacity: lang === 'en' ? 1 : 0.45, fontWeight: lang === 'en' ? 700 : 500 }}>
              EN
            </span>
            <span style={{ opacity: 0.4 }}>/</span>
            <span style={{ opacity: lang === 'tr' ? 1 : 0.45, fontWeight: lang === 'tr' ? 700 : 500 }}>
              TR
            </span>
          </button>

          <button
            type="button"
            className="btn"
            onClick={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
            aria-label={t.toggleThemeAria}
          >
            {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
            <span>{theme === 'light' ? t.themeDark : t.themeLight}</span>
          </button>
        </div>
      </header>

      <p className="context-strip">{t.contextStrip}</p>

      <div className="scenarios-bar">
        <span className="scenarios-label">{t.quickScenarios}</span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioPost()}
        >
          {t.scenario1Btn}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioReplay()}
        >
          {t.scenario2Btn}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioMutate()}
        >
          {t.scenario3Btn}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={scenarioRunning || submitting || replaying}
          onClick={() => void handleScenarioOutageDlqReplay()}
        >
          {t.scenario4Btn}
        </button>
        {scenarioNote && <span className="scenarios-note mono">{scenarioNote}</span>}
      </div>

      <main className="grid-main">
        {/* Accounts & Balances */}
        <section className="panel col-7">
          <div className="panel-header">
            <h2 className="panel-title">{t.accountsBalances}</h2>
            <button type="button" className="btn btn-sm" onClick={refreshAll}>
              <RefreshCw size={12} />
              {t.refresh}
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t.colCode}</th>
                  <th>{t.colName}</th>
                  <th>{t.colCurrency}</th>
                  <th className="num-col">{t.colBalance}</th>
                  <th className="num-col">{t.colVersion}</th>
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
                      {t.noAccounts}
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
            <h2 className="panel-title">{t.postTransfer}</h2>
            <span className="mono muted" style={{ fontSize: 11 }}>
              POST /api/transfers
            </span>
          </div>
          <div className="panel-body">
            <form className="form-grid" onSubmit={handleSubmitTransfer}>
              <div className="field">
                <label id="src-account-label" htmlFor="src-account">
                  {t.sourceAccount}
                </label>
                <AccountSelect
                  id="src-account"
                  labelId="src-account-label"
                  accounts={accounts}
                  value={sourceId}
                  onChange={setSourceId}
                  placeholder={t.selectAccountPlaceholder}
                  emptyText={t.noTransferableAccounts}
                  invalid={isSameAccount}
                />
              </div>

              <div className="field">
                <label id="dst-account-label" htmlFor="dst-account">
                  {t.destinationAccount}
                </label>
                <AccountSelect
                  id="dst-account"
                  labelId="dst-account-label"
                  accounts={accounts}
                  value={destId}
                  onChange={setDestId}
                  placeholder={t.selectAccountPlaceholder}
                  emptyText={t.noTransferableAccounts}
                  invalid={isSameAccount}
                />
              </div>

              {isSameAccount && (
                <div className="field field-full">
                  <span className="field-error" role="alert">
                    {t.errSameAccount}
                  </span>
                </div>
              )}

              <div className="field">
                <label htmlFor="amount-input">{t.amountLabel(srcAccount?.currency ?? 'USD')}</label>
                <input
                  id="amount-input"
                  className={`input mono${isAmountInvalid ? ' is-invalid' : ''}`}
                  type="text"
                  inputMode="decimal"
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                />
                {isAmountInvalid && (
                  <span className="field-error" role="alert">
                    {t.errInvalidAmount}
                  </span>
                )}
              </div>

              <div className="field">
                <label htmlFor="ref-input">{t.referenceId}</label>
                <input
                  id="ref-input"
                  className="input mono"
                  type="text"
                  value={referenceId}
                  onChange={(e) => setReferenceId(e.target.value)}
                />
              </div>

              <div className="field field-full">
                <label htmlFor="idem-key">{t.idempotencyKey}</label>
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
                    {t.newKey}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!lastUsedKey}
                    onClick={() => setIdempotencyKey(lastUsedKey)}
                  >
                    {t.reuseLastKey}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!lastUsedKey}
                    onClick={handleMutateAmount}
                    title={t.mutateAmountTitle}
                  >
                    {t.mutateAmount}
                  </button>
                </div>
              </div>

              <div className="field field-full">
                <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
                  <Send size={14} />
                  {submitting ? t.submittingTransfer : t.submitTransfer}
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
                <div className="muted">{t.statusSubtitles[transferMeta.result.status]}</div>
                {transferMeta.result.journalEntryId && (
                  <div className="mono">
                    {t.journalPrefix}: {transferMeta.result.journalEntryId}
                  </div>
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
            <h2 className="panel-title">{t.chaosOutboxControls}</h2>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleReplayDlq}
              disabled={replaying || outboxSummary.deadLettered === 0}
            >
              <RotateCcw size={12} />
              {replaying ? t.replaying : t.replayDlq}
            </button>
          </div>
          <div className="panel-body">
            <div className="outbox-stats">
              <div className="stat-card">
                <div className="stat-label">{t.outboxPending}</div>
                <div className="stat-val mono">{outboxSummary.pending}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">{t.outboxPublished}</div>
                <div className="stat-val mono">{outboxSummary.published}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">{t.outboxDeadLettered}</div>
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
                  <div className="chaos-label">{t.simulateKafkaOutage}</div>
                  <div className="chaos-sub">{t.simulateKafkaOutageSub}</div>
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
                  <div className="chaos-label">{t.simulateDbFailure}</div>
                  <div className="chaos-sub">{t.simulateDbFailureSub}</div>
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
                  <div className="chaos-label">{t.injectLatency}</div>
                  <div className="chaos-sub">{t.injectLatencySub}</div>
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
            <h2 className="panel-title">{t.recentJournals}</h2>
            <span className="mono muted" style={{ fontSize: 11 }}>
              {t.journalsShown(journals.length)}
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t.colTimestamp}</th>
                  <th>{t.colReference}</th>
                  <th>{t.colIdempotencyKey}</th>
                  <th>{t.colLines}</th>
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
                      style={{
                        maxWidth: 180,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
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
                            <span>
                              {accountCodeMap.get(line.accountId) ?? line.accountId.slice(0, 8)}
                            </span>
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
                      {t.noJournals}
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
