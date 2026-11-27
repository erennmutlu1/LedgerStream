import type { TransferStatus } from './types';

export type Lang = 'en' | 'tr';

export interface Translations {
  // Topbar
  liveApi: string;
  offlineSimulator: string;
  retryApi: string;
  balanced: (drift: string) => string;
  netDrift: (drift: string) => string;
  reconcileTitle: (accounts: number, journals: number) => string;
  reconcileNow: string;
  reconciling: string;
  themeDark: string;
  themeLight: string;
  toggleThemeAria: string;
  langToggleAria: string;

  // Context strip
  contextStrip: string;

  // Quick Scenarios
  quickScenarios: string;
  scenario1Btn: string;
  scenario2Btn: string;
  scenario3Btn: string;
  scenario4Btn: string;
  scenario1Running: string;
  scenario1Success: (httpStatus: number, status: string) => string;
  scenario1Failed: (httpStatus: number, status: string) => string;
  scenarioBaseRunning: string;
  scenarioBaseAborted: (httpStatus: number, status: string) => string;
  scenario2Running: string;
  scenario2Done: (httpStatus: number, status: string) => string;
  scenario3Running: string;
  scenario3Done: (httpStatus: number, status: string) => string;
  scenario4Step1: string;
  scenario4Step2: string;
  scenario4Aborted: (httpStatus: number, status: string) => string;
  scenario4Step3: string;
  scenario4Step4: string;
  scenario4Done: (count: number) => string;
  scenario4Error: string;

  // Accounts & Balances
  accountsBalances: string;
  refresh: string;
  colCode: string;
  colName: string;
  colCurrency: string;
  colBalance: string;
  colVersion: string;
  noAccounts: string;

  // Post Transfer
  postTransfer: string;
  sourceAccount: string;
  destinationAccount: string;
  selectAccountPlaceholder: string;
  noTransferableAccounts: string;
  amountLabel: (currency: string) => string;
  referenceId: string;
  idempotencyKey: string;
  newKey: string;
  reuseLastKey: string;
  mutateAmount: string;
  mutateAmountTitle: string;
  submitTransfer: string;
  submittingTransfer: string;
  errInvalidAmount: string;
  errSameAccount: string;
  journalPrefix: string;

  // Status subtitles
  statusSubtitles: Record<TransferStatus, string>;

  // Chaos & Outbox
  chaosOutboxControls: string;
  replayDlq: string;
  replaying: string;
  outboxPending: string;
  outboxPublished: string;
  outboxDeadLettered: string;
  replayWarnOutage: string;
  replaySuccess: (count: number) => string;
  simulateKafkaOutage: string;
  simulateKafkaOutageSub: string;
  simulateDbFailure: string;
  simulateDbFailureSub: string;
  injectLatency: string;
  injectLatencySub: string;

  // Recent Journal Entries
  recentJournals: string;
  journalsShown: (count: number) => string;
  colTimestamp: string;
  colReference: string;
  colIdempotencyKey: string;
  colLines: string;
  noJournals: string;
}

export const translations: Record<Lang, Translations> = {
  en: {
    liveApi: 'LIVE API',
    offlineSimulator: 'API OFFLINE - LOCAL SIMULATOR',
    retryApi: 'Retry API',
    balanced: (drift) => `Balanced (${drift} drift)`,
    netDrift: (drift) => `Net Drift: ${drift}`,
    reconcileTitle: (accounts, journals) =>
      `Checked ${accounts} accounts, ${journals} journals`,
    reconcileNow: 'Reconcile Now',
    reconciling: 'Reconciling...',
    themeDark: 'Dark',
    themeLight: 'Light',
    toggleThemeAria: 'Toggle theme',
    langToggleAria: 'Switch language',

    contextStrip:
      'Double-entry ledger with idempotent transfers, transactional outbox, and chaos/DLQ recovery.',

    quickScenarios: 'Quick Scenarios',
    scenario1Btn: '1. Post Transfer (201)',
    scenario2Btn: '2. Replay Same Key (200)',
    scenario3Btn: '3. Mutate Amount (409)',
    scenario4Btn: '4. Outage -> DLQ -> Replay',
    scenario1Running: 'Posting fresh transfer with new Idempotency-Key...',
    scenario1Success: (httpStatus, status) =>
      `1. Posted transfer: HTTP ${httpStatus} (${status}).`,
    scenario1Failed: (httpStatus, status) =>
      `1. Transfer did not complete: HTTP ${httpStatus} (${status}).`,
    scenarioBaseRunning: 'Posting initial transfer first...',
    scenarioBaseAborted: (httpStatus, status) =>
      `Aborted: base transfer returned HTTP ${httpStatus} (${status}).`,
    scenario2Running: 'Replaying transfer with identical Idempotency-Key...',
    scenario2Done: (httpStatus, status) =>
      `2. Replayed same key: HTTP ${httpStatus} (${status}).`,
    scenario3Running: 'Reusing Idempotency-Key with mutated amount (+1.00)...',
    scenario3Done: (httpStatus, status) =>
      `3. Mutated amount: HTTP ${httpStatus} (${status}).`,
    scenario4Step1: 'Step 1/4: Enabling Simulate Kafka Outage...',
    scenario4Step2: 'Step 2/4: Posting transfer (routes to Dead-Lettered)...',
    scenario4Aborted: (httpStatus, status) =>
      `Aborted: transfer returned HTTP ${httpStatus} (${status}); Kafka outage restored.`,
    scenario4Step3: 'Step 3/4: Disabling Simulate Kafka Outage...',
    scenario4Step4: 'Step 4/4: Replaying Dead-Letter Queue...',
    scenario4Done: (count) =>
      `4. Outage -> DLQ -> Replay complete: replayed ${count} message(s).`,
    scenario4Error: 'Scenario 4 failed; Kafka outage state restored.',

    accountsBalances: 'Accounts & Balances',
    refresh: 'Refresh',
    colCode: 'Code',
    colName: 'Name',
    colCurrency: 'Currency',
    colBalance: 'Balance',
    colVersion: 'Version',
    noAccounts: 'No accounts loaded.',

    postTransfer: 'Post Transfer',
    sourceAccount: 'Source Account',
    destinationAccount: 'Destination Account',
    selectAccountPlaceholder: 'Select account',
    noTransferableAccounts: 'No transferable accounts available',
    amountLabel: (currency) => `Amount (${currency})`,
    referenceId: 'Reference ID',
    idempotencyKey: 'Idempotency-Key',
    newKey: 'New Key',
    reuseLastKey: 'Reuse Last Key',
    mutateAmount: 'Mutate Amount',
    mutateAmountTitle:
      'Reuse last Idempotency-Key with a mutated amount to trigger 409 Payload Mismatch',
    submitTransfer: 'Post Transfer',
    submittingTransfer: 'Posting...',
    errInvalidAmount: 'Enter a positive amount with at most 2 decimal places.',
    errSameAccount: 'Source and destination accounts must be different.',
    journalPrefix: 'Journal',

    statusSubtitles: {
      Completed: 'New balanced journal entry committed.',
      DuplicateReplayed: 'Cached response returned; balances unchanged.',
      IdempotencyKeyPayloadMismatch:
        'Payload mismatch; original transfer preserved.',
      ServerError: 'Transient server error; no ledger changes committed.',
      InsufficientFunds: 'Source account balance too low; transfer rejected.',
      InvalidRequest: 'Request validation failed; no changes committed.',
      CurrencyMismatch: 'Account currency mismatch; transfer rejected.',
      AccountNotFound: 'Source or destination account not found.',
      Conflict: 'Concurrency or state conflict; retry with fresh state.',
    },

    chaosOutboxControls: 'Chaos & Outbox Controls',
    replayDlq: 'Replay DLQ',
    replaying: 'Replaying...',
    outboxPending: 'Pending',
    outboxPublished: 'Published',
    outboxDeadLettered: 'Dead-Lettered',
    replayWarnOutage: "Disable 'Simulate Kafka Outage' before replaying DLQ.",
    replaySuccess: (count) => `Replayed ${count} message(s)`,
    simulateKafkaOutage: 'Simulate Kafka Outage',
    simulateKafkaOutageSub: 'Fails outbox publish; routes to Dead-Lettered',
    simulateDbFailure: 'Simulate DB Transient Failure',
    simulateDbFailureSub: 'Throws transient error on transfer commit',
    injectLatency: 'Inject Latency (ms)',
    injectLatencySub: 'Artificial delay before transaction',

    recentJournals: 'Recent Journal Entries',
    journalsShown: (count) => `${count} shown`,
    colTimestamp: 'Timestamp',
    colReference: 'Reference',
    colIdempotencyKey: 'Idempotency Key',
    colLines: 'Lines',
    noJournals: 'No journal entries yet.',
  },

  tr: {
    liveApi: 'CANLI API',
    offlineSimulator: 'API ÇEVRİMDIŞI - YEREL SİMÜLATÖR',
    retryApi: "API'yi Yeniden Dene",
    balanced: (drift) => `Dengeli (${drift} sapma)`,
    netDrift: (drift) => `Net Sapma: ${drift}`,
    reconcileTitle: (accounts, journals) =>
      `${accounts} hesap, ${journals} yevmiye kaydı kontrol edildi`,
    reconcileNow: 'Mutabakat Yap',
    reconciling: 'Mutabakat Yapılıyor...',
    themeDark: 'Koyu',
    themeLight: 'Açık',
    toggleThemeAria: 'Temayı değiştir',
    langToggleAria: 'Dili değiştir',

    contextStrip:
      'İdempotent transferler, transactional outbox ve kaos/DLQ kurtarma destekli çift kayıtlı defter.',

    quickScenarios: 'Hızlı Senaryolar',
    scenario1Btn: '1. Transfer Gönder (201)',
    scenario2Btn: '2. Aynı Anahtarı Tekrarla (200)',
    scenario3Btn: '3. Tutarı Değiştir (409)',
    scenario4Btn: '4. Kesinti -> DLQ -> Yeniden Oynat',
    scenario1Running: 'Yeni Idempotency-Key ile transfer gönderiliyor...',
    scenario1Success: (httpStatus, status) =>
      `1. Transfer gönderildi: HTTP ${httpStatus} (${status}).`,
    scenario1Failed: (httpStatus, status) =>
      `1. Transfer tamamlanamadı: HTTP ${httpStatus} (${status}).`,
    scenarioBaseRunning: 'Önce temel transfer gönderiliyor...',
    scenarioBaseAborted: (httpStatus, status) =>
      `Durduruldu: temel transfer HTTP ${httpStatus} (${status}) döndürdü.`,
    scenario2Running: 'Aynı Idempotency-Key ile transfer tekrarlanıyor...',
    scenario2Done: (httpStatus, status) =>
      `2. Aynı anahtar tekrarlandı: HTTP ${httpStatus} (${status}).`,
    scenario3Running:
      'Idempotency-Key değiştirilmiş tutar (+1.00) ile yeniden kullanılıyor...',
    scenario3Done: (httpStatus, status) =>
      `3. Tutar değiştirildi: HTTP ${httpStatus} (${status}).`,
    scenario4Step1: 'Adım 1/4: Kafka Kesintisi Simülasyonu açılıyor...',
    scenario4Step2: 'Adım 2/4: Transfer gönderiliyor (Dead-Letter kuyruğuna yönlenir)...',
    scenario4Aborted: (httpStatus, status) =>
      `Durduruldu: transfer HTTP ${httpStatus} (${status}) döndürdü; Kafka kesintisi kapatıldı.`,
    scenario4Step3: 'Adım 3/4: Kafka Kesintisi Simülasyonu kapatılıyor...',
    scenario4Step4: 'Adım 4/4: Dead-Letter Kuyruğu yeniden oynatılıyor...',
    scenario4Done: (count) =>
      `4. Kesinti -> DLQ -> Yeniden Oynat tamamlandı: ${count} mesaj oynatıldı.`,
    scenario4Error: 'Senaryo 4 başarısız oldu; Kafka kesinti durumu sıfırlandı.',

    accountsBalances: 'Hesaplar ve Bakiyeler',
    refresh: 'Yenile',
    colCode: 'Kod',
    colName: 'Ad',
    colCurrency: 'Para Birimi',
    colBalance: 'Bakiye',
    colVersion: 'Sürüm',
    noAccounts: 'Hesap yüklenmedi.',

    postTransfer: 'Transfer Gönder',
    sourceAccount: 'Kaynak Hesap',
    destinationAccount: 'Hedef Hesap',
    selectAccountPlaceholder: 'Hesap seçin',
    noTransferableAccounts: 'Transfer edilebilir hesap yok',
    amountLabel: (currency) => `Tutar (${currency})`,
    referenceId: 'Referans No',
    idempotencyKey: 'Idempotency-Key',
    newKey: 'Yeni Anahtar',
    reuseLastKey: 'Son Anahtarı Kullan',
    mutateAmount: 'Tutarı Değiştir',
    mutateAmountTitle:
      '409 Yük Uyuşmazlığı tetiklemek için son Idempotency-Key ile tutarı değiştir',
    submitTransfer: 'Transferi Gönder',
    submittingTransfer: 'Gönderiliyor...',
    errInvalidAmount: 'En fazla 2 ondalık basamaklı pozitif bir tutar girin.',
    errSameAccount: 'Kaynak ve hedef hesap farklı olmalıdır.',
    journalPrefix: 'Yevmiye',

    statusSubtitles: {
      Completed: 'Yeni dengeli yevmiye kaydı işlendi.',
      DuplicateReplayed: 'Önbellekteki yanıt döndürüldü; bakiyeler değişmedi.',
      IdempotencyKeyPayloadMismatch:
        'Yük uyuşmazlığı; ilk transfer korundu.',
      ServerError: 'Geçici sunucu hatası; defterde değişiklik yapılmadı.',
      InsufficientFunds: 'Kaynak hesap bakiyesi yetersiz; transfer reddedildi.',
      InvalidRequest: 'İstek doğrulaması başarısız; değişiklik yapılmadı.',
      CurrencyMismatch: 'Hesap para birimi uyuşmazlığı; transfer reddedildi.',
      AccountNotFound: 'Kaynak veya hedef hesap bulunamadı.',
      Conflict: 'Eşzamanlılık veya durum çakışması; güncel durumla tekrar deneyin.',
    },

    chaosOutboxControls: 'Kaos ve Outbox Kontrolleri',
    replayDlq: 'DLQ Yeniden Oynat',
    replaying: 'Oynatılıyor...',
    outboxPending: 'Bekleyen',
    outboxPublished: 'Yayınlanan',
    outboxDeadLettered: 'Dead-Letter',
    replayWarnOutage:
      "DLQ'yu yeniden oynatmadan önce 'Kafka Kesintisi Simüle Et' seçeneğini kapatın.",
    replaySuccess: (count) => `${count} mesaj yeniden oynatıldı`,
    simulateKafkaOutage: 'Kafka Kesintisi Simüle Et',
    simulateKafkaOutageSub: 'Outbox yayınını başarısız kılar; Dead-Letter kuyruğuna yönlendirir',
    simulateDbFailure: 'Geçici DB Hatası Simüle Et',
    simulateDbFailureSub: 'Transfer kaydı sırasında geçici hata fırlatır',
    injectLatency: 'Gecikme Ekle (ms)',
    injectLatencySub: 'İşlem öncesi yapay gecikme',

    recentJournals: 'Son Yevmiye Kayıtları',
    journalsShown: (count) => `${count} kayıt`,
    colTimestamp: 'Zaman Damgası',
    colReference: 'Referans',
    colIdempotencyKey: 'Idempotency Anahtarı',
    colLines: 'Satırlar',
    noJournals: 'Henüz yevmiye kaydı yok.',
  },
};
