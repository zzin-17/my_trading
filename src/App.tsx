import {
  lazy,
  Suspense,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SummaryCards } from './components/SummaryCards';
import { MarketPairSummaryCards } from './components/MarketPairSummaryCards';
import { HoldingsTable, type HoldingSortKey, type SortDir } from './components/HoldingsTable';
import { TradeJournal } from './components/TradeJournal';
import { AppSettingsModal } from './components/AppSettingsModal';
import { RealizedPnlPanel } from './components/RealizedPnlPanel';
import { AddTradeModal } from './components/AddTradeModal';
import { AddHoldingModal, type AddHoldingPayload } from './components/AddHoldingModal';
import { MarketTodoList } from './components/MarketTodoList';
import { PositionDetailModal } from './components/PositionDetailModal';
import { MarketTabs, type MarketTab } from './components/MarketTabs';
import { WatchlistPanel } from './components/WatchlistPanel';
import { AlertBell, type BellAlert } from './components/AlertBell';
import { KrIndexBar } from './components/KrIndexBar';
import { MarketSplitCard } from './components/MarketSplitCard';
import { tradeSeed } from './data/tradeSeed';
import {
  buildPortfolioSummary,
  buildPositionMetrics,
  buildTopStockWeights,
  getUnifiedPortfolioCurrency,
  roundMoney,
} from './lib/portfolioMath';
import {
  defaultCurrencyForMarket,
  filterByMarket,
  tickersEqual,
} from './lib/market';
import { computeLedger, ledgerToPositions } from './lib/ledger';
import { withoutRedundantHiddenTrades } from './lib/openingTrades';
import {
  savePersisted,
  clearPersisted,
  getPersistedUpdatedAtMs,
  getCloudBookAcceptedAtMs,
  setCloudBookAcceptedAtMs,
  getSeenTradeIds,
  rememberSeenTradeIds,
  getSeenTodoIds,
  rememberSeenTodoIds,
  rememberSeenWatchIds,
  getSeenWatchIds,
  getOrCreateDeviceId,
  type PersistedPortfolioV1,
} from './lib/persistence';
import {
  getInitialAppState,
  clearInitialAppStateCache,
  normalizeLoadedPortfolio,
} from './lib/portfolioBootstrap';
import {
  buildExportFile,
  downloadJsonFile,
  parsePortfolioImportJson,
} from './lib/portfolioExport';
import {
  buildCloudPortfolioMetaInput,
  buildTodoRecordMap,
  buildTodoFingerprintMap,
  buildTradeRecordMap,
  buildTradeFingerprintMap,
  metaFingerprint,
  portfolioGuardFingerprint,
  planCloudRecordSync,
  buildWatchFingerprintMap,
  buildWatchRecordMap,
  sameWatchLists,
  sameTodoLists,
  sameTradeLists,
  cloudPortfolioStore,
  type CloudDeletedTodoRecord,
  type CloudDeletedTradeRecord,
  type CloudPortfolioSnapshotSummary,
} from './lib/cloudPortfolioStore';
import { useAuth } from './auth/AuthContext';
import { MixedCurrencyBanner } from './components/MixedCurrencyBanner';
import type { Market } from './types/portfolio';
import type { Trade } from './types/trade';
import type { TradePlanTodo } from './types/todo';
import { parseHoldingCsv } from './lib/holdingCsv';
import { applyKrxMetadataToKrTrades, normalizeKrTicker } from './lib/krxLookup';
import { addWatchItem } from './lib/watchItems';
import type { WatchItem, WatchPriceAlert } from './types/watchItem';
import {
  alertItemTitle,
  crossingAlert,
  loadAlertInbox,
  markAlertEventsRead,
  pushAlertEvent,
  saveAlertInbox,
  watchAlertLevel,
  type AlertLevel,
  type StoredAlertEvent,
} from './lib/priceAlerts';
import { adjustOpeningBalanceTrade } from './lib/positionAdjust';
import {
  fetchKrNaverDelayedQuote,
  type KrPriceStatus,
} from './lib/naverKrQuote';
import { formatMoney, formatQuoteUpdatedLabel } from './lib/format';
import { todayIsoLocal, withoutExpiredPendingOrders } from './lib/tradePendingExpiry';
import {
  KR_SELL_TAX_RATE,
  normalizeKrSellCommissionRate,
} from './lib/krTradingAssumptions';
import { humanizeCloudError } from './lib/cloudMessages';
import { formatKrQuoteRefreshAlert } from './lib/krQuoteRefreshAlert';

const APP_PIN_HASH_KEY = 'traderos-app-pin-hash-v1';
const APP_AUTO_LOCK_MS = 5 * 60 * 1000;
const APP_PIN_MAX_FAILS = 5;
const APP_PIN_LOCKOUT_MS = 30 * 1000;
const THEME_MODE_KEY = 'traderos-theme-mode-v1';
const ONBOARDING_DONE_KEY = 'traderos-onboarding-done-v1';
const TODO_ALERTS_ENABLED_KEY = 'traderos-todo-alerts-enabled-v1';
const TODO_NEAR_ALERTS_ENABLED_KEY = 'traderos-todo-near-alerts-enabled-v1';
const WATCH_ALERTS_ENABLED_KEY = 'traderos-watch-alerts-enabled-v1';
const TODO_ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const PERSISTENCE_WARNING_MESSAGE =
  '브라우저에 저장하지 못했습니다. 저장 공간 부족·비공개 모드일 수 있습니다. 이 사이트의 저장 용량을 줄인 뒤 다시 시도해 주세요.';

type ThemeMode = 'dark' | 'light';
type MobileHomeTab = 'portfolio' | 'journal' | 'settings';

function sameFingerprintMapValues(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function loadAppPinHash(): string | null {
  try {
    return window.localStorage.getItem(APP_PIN_HASH_KEY);
  } catch {
    return null;
  }
}

function loadThemeMode(): ThemeMode {
  try {
    const v = window.localStorage.getItem(THEME_MODE_KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* ignore */
  }
  return 'dark';
}

function loadBooleanPreference(key: string, fallback = false): boolean {
  try {
    const v = window.localStorage.getItem(key);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch {
    /* ignore */
  }
  return fallback;
}

function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

function isOnboardingDone(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

function markOnboardingDone(done: boolean): void {
  try {
    if (done) window.localStorage.setItem(ONBOARDING_DONE_KEY, '1');
    else window.localStorage.removeItem(ONBOARDING_DONE_KEY);
  } catch {
    /* ignore */
  }
}

function applyThemeVariables(mode: ThemeMode): void {
  const root = document.documentElement;
  const body = document.body;
  const target = mode === 'light'
    ? {
        '--color-background': '255 255 255',
        '--color-surface': '255 255 255',
        '--color-border': '218 223 233',
        '--color-text-main': '17 24 39',
        '--color-text-muted': '75 85 99',
        '--color-positive': '16 163 127',
        '--color-negative': '225 29 72',
        '--color-accent': '37 99 235',
        '--color-warning': '217 119 6',
        '--color-ui-hover': '17 24 39',
        '--ui-hover-alpha': '0.06',
      }
    : {
        '--color-background': '15 17 21',
        '--color-surface': '23 26 33',
        '--color-border': '38 43 54',
        '--color-text-main': '232 234 237',
        '--color-text-muted': '160 163 189',
        '--color-positive': '20 199 132',
        '--color-negative': '255 77 79',
        '--color-accent': '76 125 255',
        '--color-warning': '255 159 28',
        '--color-ui-hover': '255 255 255',
        '--ui-hover-alpha': '0.05',
      };
  for (const [k, v] of Object.entries(target)) {
    root.style.setProperty(k, v);
    body.style.setProperty(k, v);
  }
}

async function verifyCurrentPinOrAlert(storedHash: string): Promise<boolean> {
  const current = window.prompt('현재 PIN 4자리를 입력하세요.');
  if (current === null) return false;
  const pin = current.trim();
  if (!/^\d{4}$/.test(pin)) {
    window.alert('현재 PIN 형식이 올바르지 않습니다.');
    return false;
  }
  const hash = await sha256Hex(pin);
  if (hash !== storedHash) {
    window.alert('현재 PIN이 일치하지 않습니다.');
    return false;
  }
  return true;
}

const StockBarChart = lazy(() =>
  import('./components/StockBarChart').then((m) => ({
    default: m.StockBarChart,
  })),
);

const RealizedDailyBarChart = lazy(() =>
  import('./components/RealizedDailyBarChart').then((m) => ({
    default: m.RealizedDailyBarChart,
  })),
);

function ChartSkeleton({ label }: { label: string }) {
  return (
    <div className="flex min-h-[300px] flex-col rounded-lg border border-border/70 bg-surface p-3.5">
      <div className="h-4 w-28 animate-pulse rounded bg-border" />
      <div className="mt-2 h-3 w-44 max-w-full animate-pulse rounded bg-border/70" />
      <div className="mt-6 flex flex-1 items-center justify-center">
        <span className="text-[12px] text-textMuted">{label}</span>
      </div>
    </div>
  );
}

function MobileBottomTabButton({
  label,
  hint,
  active,
  badgeCount = 0,
  onClick,
}: {
  label: string;
  hint: string;
  active: boolean;
  badgeCount?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`relative flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-2 text-center transition ${
        active
          ? 'bg-white/6 text-textMain'
          : 'text-textMuted hover:text-textMain'
      }`}
    >
      <span className="text-[13px] font-semibold leading-none">{label}</span>
      {badgeCount > 0 ? (
        <span className="absolute right-2 top-1.5 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-negative px-1 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-white">
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      ) : null}
      <span
        className={`text-[10px] leading-none ${
          active ? 'text-textMuted/90' : 'text-textMuted/75'
        }`}
      >
        {hint}
      </span>
      <span
        className={`absolute inset-x-3 bottom-0 h-[2px] rounded-full transition ${
          active ? 'bg-textMain/80' : 'bg-transparent'
        }`}
        aria-hidden
      />
    </button>
  );
}

function getTodoAlertStatus(
  todo: TradePlanTodo,
  quotes: Record<string, number>,
): 'reached' | 'near' | 'waiting' {
  const quoteKey =
    todo.market === 'KR' ? normalizeKrTicker(todo.ticker) ?? todo.ticker : todo.ticker;
  const current = quotes[quoteKey];
  if (!Number.isFinite(current)) return 'waiting';
  const threshold = 0.02;
  if (todo.action === 'buy') {
    if (current <= todo.targetPrice) return 'reached';
    if (current <= todo.targetPrice * (1 + threshold)) return 'near';
    return 'waiting';
  }
  if (current >= todo.targetPrice) return 'reached';
  if (current >= todo.targetPrice * (1 - threshold)) return 'near';
  return 'waiting';
}

function getKstDateParts(date: Date): { weekday: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    weekday: get('weekday'),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  };
}

function isKrMarketOpen(now = new Date()): boolean {
  const { weekday, hour, minute } = getKstDateParts(now);
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 9 * 60 && totalMinutes <= 15 * 60 + 30;
}

export default function App() {
  const enabledTabs: MarketTab[] = ['KR'];
  const [trades, setTrades] = useState<Trade[]>(
    () => getInitialAppState().trades,
  );
  const [quotes, setQuotes] = useState<Record<string, number>>(
    () => getInitialAppState().quotes,
  );
  const [positionIds, setPositionIds] = useState<Record<string, string>>(
    () => getInitialAppState().positionIds,
  );
  const [todos, setTodos] = useState<TradePlanTodo[]>(
    () => getInitialAppState().todos,
  );
  const [notes, setNotes] = useState<Record<string, string>>(
    () => getInitialAppState().notes,
  );
  const [quoteUpdatedAt, setQuoteUpdatedAt] = useState<Record<string, string>>(
    () => getInitialAppState().quoteUpdatedAt,
  );
  const [lastKrQuoteBulkAt, setLastKrQuoteBulkAt] = useState<string | null>(
    () => getInitialAppState().lastKrQuoteBulkAt,
  );
  const [krSellCommissionRate, setKrSellCommissionRate] = useState(() =>
    normalizeKrSellCommissionRate(getInitialAppState().krSellCommissionRate),
  );
  const [krPreferExtendedQuote, setKrPreferExtendedQuote] = useState(
    () => getInitialAppState().krPreferExtendedQuote === true,
  );
  /** 한국장 시세 갱신 시 수집한 당일 시가(시초가) — 시가 대비 ±7% 이상이면 보유표 강조 */
  const [krDayOpenByTicker, setKrDayOpenByTicker] = useState<
    Record<string, number>
  >(() => getInitialAppState().krDayOpenByTicker ?? {});
  const [krPrevCloseByTicker, setKrPrevCloseByTicker] = useState<
    Record<string, number>
  >(() => getInitialAppState().krPrevCloseByTicker ?? {});
  const [watchItems, setWatchItems] = useState<WatchItem[]>(
    () => getInitialAppState().watchItems ?? [],
  );
  const [assetView, setAssetView] = useState<'holdings' | 'watch'>('holdings');
  const [holdingSortKey, setHoldingSortKey] = useState<HoldingSortKey>('name');
  const [holdingSortDir, setHoldingSortDir] = useState<SortDir>('asc');
  const handleHoldingSort = useCallback((key: HoldingSortKey) => {
    if (holdingSortKey === key) {
      setHoldingSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
    } else {
      setHoldingSortKey(key);
      setHoldingSortDir('asc');
    }
  }, [holdingSortKey]);
  const [holdingSeed, setHoldingSeed] = useState<{ ticker: string; name: string } | null>(
    null,
  );
  const [krPriceStatusByTicker, setKrPriceStatusByTicker] = useState<
    Record<string, KrPriceStatus>
  >({});

  const [marketTab, setMarketTab] = useState<MarketTab>('KR');
  const [mobileHomeTab, setMobileHomeTab] = useState<MobileHomeTab>('portfolio');
  const [mobileChartsOpen, setMobileChartsOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [addTradeOpen, setAddTradeOpen] = useState(false);
  const [tradeToEdit, setTradeToEdit] = useState<Trade | null>(null);
  const [tradeDraft, setTradeDraft] = useState<Omit<Trade, 'id'> | null>(null);
  const [tradeDraftTodoId, setTradeDraftTodoId] = useState<string | null>(null);
  const [addHoldingOpen, setAddHoldingOpen] = useState(false);
  const [krQuoteRefreshing, setKrQuoteRefreshing] = useState(false);
  const [krxSectorSyncing, setKrxSectorSyncing] = useState(false);
  const [persistenceWarning, setPersistenceWarning] = useState<string | null>(
    null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(() => !isOnboardingDone());
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [todoAlertsEnabled, setTodoAlertsEnabled] = useState(() =>
    loadBooleanPreference(TODO_ALERTS_ENABLED_KEY, false),
  );
  const [todoNearAlertsEnabled, setTodoNearAlertsEnabled] = useState(() =>
    loadBooleanPreference(TODO_NEAR_ALERTS_ENABLED_KEY, false),
  );
  const [watchAlertsEnabled, setWatchAlertsEnabled] = useState(() =>
    loadBooleanPreference(WATCH_ALERTS_ENABLED_KEY, false),
  );
  const [alertInbox, setAlertInbox] = useState<StoredAlertEvent[]>(() => loadAlertInbox());
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => getBrowserNotificationPermission());
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [appLockEnabled, setAppLockEnabled] = useState(
    () => !!loadAppPinHash(),
  );
  const [appLocked, setAppLocked] = useState(
    () => !!loadAppPinHash(),
  );
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockFailCount, setUnlockFailCount] = useState(0);
  const [unlockBlockedUntil, setUnlockBlockedUntil] = useState(0);
  const [unlockNowTs, setUnlockNowTs] = useState(() => Date.now());
  const autoLockTimerRef = useRef<number | null>(null);
  const lastAutoKrQuoteRefreshAtRef = useRef(0);
  const todoAlertStatusRef = useRef<Record<string, 'reached' | 'near' | 'waiting'>>({});
  const todoAlertBaselineReadyRef = useRef(false);
  const todoAlertCooldownRef = useRef<Record<string, number>>({});
  const watchAlertLevelRef = useRef<Record<string, AlertLevel>>({});
  const watchAlertBaselineReadyRef = useRef(false);
  const watchAlertCooldownRef = useRef<Record<string, number>>({});

  const {
    user,
    authReady,
    firebaseConfigured,
    signInWithGoogle,
    signOutUser,
  } = useAuth();

  const initialPortfolio = useMemo(() => getInitialAppState(), []);
  const portfolioRef = useRef<PersistedPortfolioV1>({
    trades: initialPortfolio.trades,
    quotes: initialPortfolio.quotes,
    positionIds: initialPortfolio.positionIds,
    todos: initialPortfolio.todos,
    notes: initialPortfolio.notes,
    quoteUpdatedAt: initialPortfolio.quoteUpdatedAt,
    lastKrQuoteBulkAt: initialPortfolio.lastKrQuoteBulkAt,
    krSellCommissionRate: initialPortfolio.krSellCommissionRate,
    krPreferExtendedQuote: initialPortfolio.krPreferExtendedQuote,
    krDayOpenByTicker: initialPortfolio.krDayOpenByTicker ?? {},
    krPrevCloseByTicker: initialPortfolio.krPrevCloseByTicker ?? {},
    watchItems: initialPortfolio.watchItems ?? [],
  });
  const importFileRef = useRef<HTMLInputElement>(null);
  const hadUserRef = useRef(false);
  const cloudHydratedRef = useRef(false);
  const cloudTradeFingerprintsRef = useRef<Record<string, string>>({});
  const cloudTodoFingerprintsRef = useRef<Record<string, string>>({});
  const cloudTradeRecordsRef = useRef<Record<string, Trade>>({});
  const cloudTodoRecordsRef = useRef<Record<string, TradePlanTodo>>({});
  const pendingTradeSyncRef = useRef(false);
  const pendingTodoSyncRef = useRef(false);
  const pendingTradeFingerprintsRef = useRef<Record<string, string> | null>(null);
  const pendingTodoFingerprintsRef = useRef<Record<string, string> | null>(null);
  const pendingMetaSyncRef = useRef<string | null>(null);
  const cloudMetaFingerprintRef = useRef('');
  const autoSnapshotTimerRef = useRef<number | null>(null);
  const lastAutoSnapshotAtRef = useRef(0);
  const lastAutoSnapshotFingerprintRef = useRef('');
  const lastForegroundBootstrapAtRef = useRef(0);
  const lastTodoDeleteRequestRef = useRef<{ id: string; at: number } | null>(null);
  const lastNetworkOnlineRef = useRef(
    typeof navigator !== 'undefined' ? navigator.onLine : false,
  );
  const deviceIdRef = useRef(getOrCreateDeviceId());
  const syncedTradeIdsRef = useRef<Set<string> | null>(null);
  const syncedTodoIdsRef = useRef<Set<string> | null>(null);
  const syncedWatchIdsRef = useRef<Set<string> | null>(null);
  const cloudWatchFingerprintsRef = useRef<Record<string, string>>({});
  const cloudWatchRecordsRef = useRef<Record<string, WatchItem>>({});
  const pendingWatchSyncRef = useRef(false);
  const pendingWatchFingerprintsRef = useRef<Record<string, string> | null>(null);
  const notesDirtyRef = useRef(false);
  const [cloudSessionReady, setCloudSessionReady] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [cloudBootstrapRevision, setCloudBootstrapRevision] = useState(0);
  const [snapshotItems, setSnapshotItems] = useState<CloudPortfolioSnapshotSummary[]>([]);
  const [deletedTradeItems, setDeletedTradeItems] = useState<CloudDeletedTradeRecord[]>([]);
  const [deletedTodoItems, setDeletedTodoItems] = useState<CloudDeletedTodoRecord[]>([]);
  const [networkOnline, setNetworkOnline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine,
  );

  const flushPortfolioToLocalStorage = useCallback((updateWarning = true) => {
    const ok = savePersisted(portfolioRef.current);
    if (updateWarning) {
      setPersistenceWarning(ok ? null : PERSISTENCE_WARNING_MESSAGE);
    }
    return ok;
  }, []);

  const applyLocalTradeChange = useCallback((next: SetStateAction<Trade[]>) => {
    setTrades((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      pendingTradeSyncRef.current = true;
      pendingTradeFingerprintsRef.current = buildTradeFingerprintMap(resolved);
      return resolved;
    });
  }, []);

  const applyLocalTodoChange = useCallback((next: SetStateAction<TradePlanTodo[]>) => {
    setTodos((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      pendingTodoSyncRef.current = true;
      pendingTodoFingerprintsRef.current = buildTodoFingerprintMap(resolved);
      return resolved;
    });
  }, []);

  useLayoutEffect(() => {
    portfolioRef.current = {
      trades,
      quotes,
      positionIds,
      todos,
      notes,
      quoteUpdatedAt,
      lastKrQuoteBulkAt,
      krSellCommissionRate,
      krPreferExtendedQuote,
      krDayOpenByTicker,
      krPrevCloseByTicker,
      watchItems,
    };
    flushPortfolioToLocalStorage();
  }, [
    trades,
    quotes,
    positionIds,
    todos,
    notes,
    quoteUpdatedAt,
    lastKrQuoteBulkAt,
    krSellCommissionRate,
    krPreferExtendedQuote,
    krDayOpenByTicker,
    krPrevCloseByTicker,
    watchItems,
    flushPortfolioToLocalStorage,
  ]);

  useEffect(() => {
    if (!firebaseConfigured) {
      setCloudSessionReady(true);
      setCloudBusy(false);
      setCloudError(null);
    }
  }, [firebaseConfigured]);

  useEffect(() => {
    if (firebaseConfigured && !user) {
      setCloudSessionReady(true);
      setCloudBusy(false);
      setCloudError(null);
    }
  }, [firebaseConfigured, user]);

  const applyNormalizedPortfolio = useCallback((h: PersistedPortfolioV1) => {
    clearInitialAppStateCache();
    setTrades(h.trades);
    setQuotes(h.quotes);
    setPositionIds(h.positionIds);
    setTodos(h.todos);
    setNotes(h.notes);
    setQuoteUpdatedAt(h.quoteUpdatedAt);
    setLastKrQuoteBulkAt(h.lastKrQuoteBulkAt);
    setKrSellCommissionRate(normalizeKrSellCommissionRate(h.krSellCommissionRate));
    setKrPreferExtendedQuote(h.krPreferExtendedQuote === true);
    setKrDayOpenByTicker(h.krDayOpenByTicker ?? {});
    setKrPrevCloseByTicker(h.krPrevCloseByTicker ?? {});
    if (Array.isArray(h.watchItems)) setWatchItems(h.watchItems);
  }, []);

  /** 로그아웃 시 개인정보(보유·일지·계획·메모 등) 로컬 흔적 제거 */
  const wipePrivatePortfolio = useCallback(() => {
    cloudHydratedRef.current = false;
    cloudTradeFingerprintsRef.current = {};
    cloudTodoFingerprintsRef.current = {};
    cloudTradeRecordsRef.current = {};
    cloudTodoRecordsRef.current = {};
    pendingTradeSyncRef.current = false;
    pendingTodoSyncRef.current = false;
    pendingTradeFingerprintsRef.current = null;
    pendingTodoFingerprintsRef.current = null;
    pendingMetaSyncRef.current = null;
    cloudMetaFingerprintRef.current = '';
    lastAutoSnapshotFingerprintRef.current = '';
    if (autoSnapshotTimerRef.current) {
      window.clearTimeout(autoSnapshotTimerRef.current);
      autoSnapshotTimerRef.current = null;
    }
    clearPersisted();
    clearInitialAppStateCache();
    setTrades([]);
    setQuotes({});
    setPositionIds({});
    setTodos([]);
    setNotes({});
    setQuoteUpdatedAt({});
    setLastKrQuoteBulkAt(null);
    setDetailId(null);
    setKrSellCommissionRate(normalizeKrSellCommissionRate(undefined));
    setKrPreferExtendedQuote(false);
    setKrDayOpenByTicker({});
    setKrPrevCloseByTicker({});
    setWatchItems([]);
    setSnapshotItems([]);
    setDeletedTradeItems([]);
    setDeletedTodoItems([]);
  }, []);

  const refreshRecoveryItems = useCallback(async () => {
    if (!firebaseConfigured || !user) return;
    const recovery = await cloudPortfolioStore.listRecoveryItems(user.uid);
    setSnapshotItems(recovery.snapshots);
    setDeletedTradeItems(recovery.deletedTrades);
    setDeletedTodoItems(recovery.deletedTodos);
  }, [firebaseConfigured, user]);

  const createGuardSnapshot = useCallback(
    async (reason: string) => {
      if (!firebaseConfigured || !user || !networkOnline) return null;
      const snapshotId = await cloudPortfolioStore.createSnapshot(
        user.uid,
        portfolioRef.current,
        reason,
        deviceIdRef.current,
      );
      if (settingsOpen) {
        await refreshRecoveryItems().catch(() => undefined);
      }
      lastAutoSnapshotAtRef.current = Date.now();
      lastAutoSnapshotFingerprintRef.current = portfolioGuardFingerprint(portfolioRef.current);
      return snapshotId;
    },
    [firebaseConfigured, networkOnline, refreshRecoveryItems, settingsOpen, user],
  );

  useEffect(() => {
    if (!firebaseConfigured || !authReady) return;
    if (user) {
      hadUserRef.current = true;
      return;
    }
    if (hadUserRef.current) {
      wipePrivatePortfolio();
      hadUserRef.current = false;
    }
  }, [firebaseConfigured, authReady, user, wipePrivatePortfolio]);

  useEffect(() => {
    if (!settingsOpen || !firebaseConfigured || !user) return;
    let cancelled = false;
    setRecoveryBusy(true);
    void refreshRecoveryItems()
      .catch((e) => {
        if (!cancelled) setCloudError(humanizeCloudError(e));
      })
      .finally(() => {
        if (!cancelled) setRecoveryBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [firebaseConfigured, refreshRecoveryItems, settingsOpen, user]);

  useEffect(() => {
    if (!firebaseConfigured || !user || !authReady) return;
    cloudHydratedRef.current = false;
    syncedTradeIdsRef.current = null;
    syncedTodoIdsRef.current = null;
    syncedWatchIdsRef.current = null;
    setCloudSessionReady(false);
    let cancelled = false;
    const cleanupFns: Array<() => void> = [];
    void (async () => {
      setCloudBusy(true);
      setCloudError(null);
      let hydratedOk = false;
      try {
        const localPersistedAtMs = getPersistedUpdatedAtMs();
        const localPortfolio = portfolioRef.current;
        const bootstrapStartedAtMs = Date.now();
        const bootstrap = await cloudPortfolioStore.loadBootstrap({
          uid: user.uid,
          localPortfolio,
          localPersistedAtMs,
          acceptedCloudAtMs: getCloudBookAcceptedAtMs(),
          seenTradeIds: getSeenTradeIds(),
          seenTodoIds: getSeenTodoIds(),
          seenWatchIds: getSeenWatchIds(),
        });
        if (cancelled) return;
        const nextPortfolio = bootstrap.portfolio;
        const nextMetaState = buildCloudPortfolioMetaInput(nextPortfolio);
        cloudTradeRecordsRef.current = bootstrap.remoteTradeRecords;
        cloudTodoRecordsRef.current = bootstrap.remoteTodoRecords;
        cloudWatchRecordsRef.current = bootstrap.remoteWatchRecords;

        if (bootstrap.shouldApplyPortfolio) {
          applyNormalizedPortfolio(nextPortfolio);
        } else {
          setQuotes((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextPortfolio.quotes)
              ? prev
              : nextPortfolio.quotes,
          );
          setPositionIds((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextPortfolio.positionIds)
              ? prev
              : nextPortfolio.positionIds,
          );
          setNotes((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextPortfolio.notes)
              ? prev
              : nextPortfolio.notes,
          );
          setQuoteUpdatedAt((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextPortfolio.quoteUpdatedAt)
              ? prev
              : nextPortfolio.quoteUpdatedAt,
          );
          setLastKrQuoteBulkAt((prev) =>
            prev === nextMetaState.lastKrQuoteBulkAt ? prev : nextMetaState.lastKrQuoteBulkAt,
          );
          setKrSellCommissionRate((prev) =>
            prev === nextMetaState.krSellCommissionRate
              ? prev
              : nextMetaState.krSellCommissionRate,
          );
          setKrPreferExtendedQuote((prev) =>
            prev === nextMetaState.krPreferExtendedQuote
              ? prev
              : nextMetaState.krPreferExtendedQuote,
          );
          setKrDayOpenByTicker((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextMetaState.krDayOpenByTicker)
              ? prev
              : nextMetaState.krDayOpenByTicker,
          );
          setKrPrevCloseByTicker((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextPortfolio.krPrevCloseByTicker ?? {})
              ? prev
              : (nextPortfolio.krPrevCloseByTicker ?? {}),
          );
          setTrades((prev) =>
            sameTradeLists(prev, nextPortfolio.trades) ? prev : nextPortfolio.trades,
          );
          setTodos((prev) =>
            sameTodoLists(prev, nextPortfolio.todos) ? prev : nextPortfolio.todos,
          );
          setWatchItems((prev) =>
            sameWatchLists(prev, nextPortfolio.watchItems ?? [])
              ? prev
              : (nextPortfolio.watchItems ?? []),
          );
        }

        await Promise.all([
          bootstrap.missingTradeDocs.length > 0 || bootstrap.staleTradeDeletes.length > 0
            ? cloudPortfolioStore.syncTrades(
                user.uid,
                bootstrap.missingTradeDocs,
                bootstrap.staleTradeDeletes,
                deviceIdRef.current,
              )
            : Promise.resolve(),
          bootstrap.missingTodoDocs.length > 0 || bootstrap.staleTodoDeletes.length > 0
            ? cloudPortfolioStore.syncTodos(
                user.uid,
                bootstrap.missingTodoDocs,
                bootstrap.staleTodoDeletes,
                deviceIdRef.current,
              )
            : Promise.resolve(),
          bootstrap.missingWatchDocs.length > 0 || bootstrap.staleWatchDeletes.length > 0
            ? cloudPortfolioStore.syncWatchItems(
                user.uid,
                bootstrap.missingWatchDocs,
                bootstrap.staleWatchDeletes,
                deviceIdRef.current,
              )
            : Promise.resolve(),
        ]);
        setCloudBookAcceptedAtMs(bootstrapStartedAtMs);
        rememberSeenTradeIds(Object.keys(bootstrap.remoteTradeRecords));
        rememberSeenTodoIds(Object.keys(bootstrap.remoteTodoRecords));
        rememberSeenWatchIds(Object.keys(bootstrap.remoteWatchRecords));
        rememberSeenTradeIds(bootstrap.missingTradeDocs.map((trade) => trade.id));
        rememberSeenTodoIds(bootstrap.missingTodoDocs.map((todo) => todo.id));
        rememberSeenWatchIds(bootstrap.missingWatchDocs.map((item) => item.id));

        cloudTradeFingerprintsRef.current = bootstrap.nextTradeFingerprints;
        cloudTodoFingerprintsRef.current = bootstrap.nextTodoFingerprints;
        cloudWatchFingerprintsRef.current = bootstrap.nextWatchFingerprints;
        const tradeSyncPending =
          bootstrap.missingTradeDocs.length > 0 || bootstrap.staleTradeDeletes.length > 0;
        pendingTradeSyncRef.current = tradeSyncPending;
        pendingTodoSyncRef.current = bootstrap.missingTodoDocs.length > 0;
        pendingWatchSyncRef.current =
          bootstrap.missingWatchDocs.length > 0 || bootstrap.staleWatchDeletes.length > 0;
        pendingTradeFingerprintsRef.current = tradeSyncPending
          ? bootstrap.nextTradeFingerprints
          : null;
        pendingTodoFingerprintsRef.current = pendingTodoSyncRef.current
          ? bootstrap.nextTodoFingerprints
          : null;
        pendingWatchFingerprintsRef.current = pendingWatchSyncRef.current
          ? bootstrap.nextWatchFingerprints
          : null;
        pendingMetaSyncRef.current = null;
        lastAutoSnapshotFingerprintRef.current = portfolioGuardFingerprint(nextPortfolio);
        cloudMetaFingerprintRef.current = bootstrap.remoteMetaFingerprint;

        cleanupFns.push(
          cloudPortfolioStore.subscribeTrades(
            user.uid,
            (remoteTrades) => {
              const remoteFingerprints = buildTradeFingerprintMap(remoteTrades);
              if (
                pendingTradeSyncRef.current &&
                !sameFingerprintMapValues(
                  pendingTradeFingerprintsRef.current ?? buildTradeFingerprintMap(portfolioRef.current.trades),
                  remoteFingerprints,
                )
              ) {
                return;
              }
              pendingTradeSyncRef.current = false;
              pendingTradeFingerprintsRef.current = null;
              cloudTradeFingerprintsRef.current = remoteFingerprints;
              cloudTradeRecordsRef.current = buildTradeRecordMap(remoteTrades);
              rememberSeenTradeIds(remoteTrades.map((trade) => trade.id));
              const bookTrades = withoutRedundantHiddenTrades(remoteTrades);
              setTrades((prev) =>
                sameTradeLists(prev, bookTrades) ? prev : bookTrades,
              );
            },
            (e) => setCloudError(humanizeCloudError(e)),
          ),
        );
        cleanupFns.push(
          cloudPortfolioStore.subscribeTodos(
            user.uid,
            (remoteTodos) => {
              const remoteFingerprints = buildTodoFingerprintMap(remoteTodos);
              if (
                pendingTodoSyncRef.current &&
                !sameFingerprintMapValues(
                  pendingTodoFingerprintsRef.current ?? buildTodoFingerprintMap(portfolioRef.current.todos),
                  remoteFingerprints,
                )
              ) {
                return;
              }
              pendingTodoSyncRef.current = false;
              pendingTodoFingerprintsRef.current = null;
              cloudTodoFingerprintsRef.current = remoteFingerprints;
              cloudTodoRecordsRef.current = buildTodoRecordMap(remoteTodos);
              rememberSeenTodoIds(remoteTodos.map((todo) => todo.id));
              setTodos((prev) =>
                sameTodoLists(prev, remoteTodos) ? prev : remoteTodos,
              );
            },
            (e) => setCloudError(humanizeCloudError(e)),
          ),
        );
        cleanupFns.push(
          cloudPortfolioStore.subscribeWatchItems(
            user.uid,
            (remoteItems) => {
              const remoteFingerprints = buildWatchFingerprintMap(remoteItems);
              if (
                pendingWatchSyncRef.current &&
                !sameFingerprintMapValues(
                  pendingWatchFingerprintsRef.current ??
                    buildWatchFingerprintMap(portfolioRef.current.watchItems ?? []),
                  remoteFingerprints,
                )
              ) {
                return;
              }
              pendingWatchSyncRef.current = false;
              pendingWatchFingerprintsRef.current = null;
              cloudWatchFingerprintsRef.current = remoteFingerprints;
              cloudWatchRecordsRef.current = buildWatchRecordMap(remoteItems);
              rememberSeenWatchIds(remoteItems.map((item) => item.id));
              setWatchItems((prev) => (sameWatchLists(prev, remoteItems) ? prev : remoteItems));
            },
            (e) => setCloudError(humanizeCloudError(e)),
          ),
        );
        cleanupFns.push(
          cloudPortfolioStore.subscribeMeta(
            user.uid,
            (remoteMeta) => {
              if (!remoteMeta) return;
              const remoteFingerprint = metaFingerprint({
                quotes: remoteMeta.quotes,
                positionIds: remoteMeta.positionIds,
                notes: remoteMeta.notes,
                quoteUpdatedAt: remoteMeta.quoteUpdatedAt,
                lastKrQuoteBulkAt: remoteMeta.lastKrQuoteBulkAt,
                krSellCommissionRate: remoteMeta.krSellCommissionRate,
                krPreferExtendedQuote: remoteMeta.krPreferExtendedQuote,
                krDayOpenByTicker: remoteMeta.krDayOpenByTicker,
              });
              if (
                pendingMetaSyncRef.current &&
                pendingMetaSyncRef.current !== remoteFingerprint
              ) {
                return;
              }
              pendingMetaSyncRef.current = null;
              cloudMetaFingerprintRef.current = remoteFingerprint;
              setQuotes((prev) =>
                JSON.stringify(prev) === JSON.stringify(remoteMeta.quotes)
                  ? prev
                  : remoteMeta.quotes,
              );
              setPositionIds((prev) =>
                JSON.stringify(prev) === JSON.stringify(remoteMeta.positionIds)
                  ? prev
                  : remoteMeta.positionIds,
              );
              setNotes((prev) =>
                JSON.stringify(prev) === JSON.stringify(remoteMeta.notes)
                  ? prev
                  : remoteMeta.notes,
              );
              setQuoteUpdatedAt((prev) =>
                JSON.stringify(prev) === JSON.stringify(remoteMeta.quoteUpdatedAt)
                  ? prev
                  : remoteMeta.quoteUpdatedAt,
              );
              setLastKrQuoteBulkAt((prev) =>
                prev === remoteMeta.lastKrQuoteBulkAt ? prev : remoteMeta.lastKrQuoteBulkAt,
              );
              setKrSellCommissionRate((prev) =>
                prev === remoteMeta.krSellCommissionRate
                  ? prev
                  : remoteMeta.krSellCommissionRate,
              );
              setKrPreferExtendedQuote((prev) =>
                prev === remoteMeta.krPreferExtendedQuote
                  ? prev
                  : remoteMeta.krPreferExtendedQuote,
              );
              setKrDayOpenByTicker((prev) =>
                JSON.stringify(prev) === JSON.stringify(remoteMeta.krDayOpenByTicker)
                  ? prev
                  : remoteMeta.krDayOpenByTicker,
              );
            },
            (e) => setCloudError(humanizeCloudError(e)),
          ),
        );
        if (cancelled) {
          cleanupFns.forEach((fn) => fn());
          return;
        }
        hydratedOk = true;
      } catch (e) {
        if (!cancelled) {
          setCloudError(humanizeCloudError(e));
        }
      } finally {
        if (!cancelled) {
          cloudHydratedRef.current = hydratedOk;
          setCloudBusy(false);
          setCloudSessionReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
      cleanupFns.forEach((fn) => fn());
    };
  }, [
    firebaseConfigured,
    user?.uid,
    authReady,
    applyNormalizedPortfolio,
    cloudBootstrapRevision,
  ]);

  useEffect(() => {
    if (!firebaseConfigured || !user || !cloudSessionReady || !networkOnline) return;
    if (!cloudHydratedRef.current) return;
    const plan = planCloudRecordSync({
      localRecords: trades,
      remoteFingerprints: cloudTradeFingerprintsRef.current,
      remoteRecords: cloudTradeRecordsRef.current,
      seenIds: getSeenTradeIds(),
      previousLocalIds: syncedTradeIdsRef.current,
      fingerprintOf: (trade) => buildTradeFingerprintMap([trade])[trade.id] ?? '',
      normalize: withoutRedundantHiddenTrades,
    });
    if (plan.replaceLocal) {
      setTrades(plan.replaceLocal);
      return;
    }
    syncedTradeIdsRef.current = new Set(trades.map((trade) => trade.id));
    const { upserts, deletes } = plan;
    if (upserts.length === 0 && deletes.length === 0) return;
    pendingTradeSyncRef.current = true;
    let cancelled = false;
    void cloudPortfolioStore.syncTrades(user.uid, upserts, deletes, deviceIdRef.current)
      .then(() => {
        if (cancelled) return;
        rememberSeenTradeIds(upserts.map((trade) => trade.id));
        setCloudError(null);
      })
      .catch((e) => {
        if (!cancelled) setCloudError(humanizeCloudError(e));
      });
    return () => {
      cancelled = true;
    };
  }, [
    firebaseConfigured,
    user?.uid,
    cloudSessionReady,
    trades,
    networkOnline,
  ]);

  useEffect(() => {
    if (!firebaseConfigured || !user || !cloudSessionReady || !networkOnline) return;
    if (!cloudHydratedRef.current) return;
    const plan = planCloudRecordSync({
      localRecords: todos,
      remoteFingerprints: cloudTodoFingerprintsRef.current,
      remoteRecords: cloudTodoRecordsRef.current,
      seenIds: getSeenTodoIds(),
      previousLocalIds: syncedTodoIdsRef.current,
      fingerprintOf: (todo) => buildTodoFingerprintMap([todo])[todo.id] ?? '',
    });
    if (plan.replaceLocal) {
      setTodos(plan.replaceLocal);
      return;
    }
    syncedTodoIdsRef.current = new Set(todos.map((todo) => todo.id));
    const { upserts, deletes } = plan;
    if (upserts.length === 0 && deletes.length === 0) return;
    pendingTodoSyncRef.current = true;
    let cancelled = false;
    void cloudPortfolioStore.syncTodos(user.uid, upserts, deletes, deviceIdRef.current)
      .then(() => {
        if (cancelled) return;
        rememberSeenTodoIds(upserts.map((todo) => todo.id));
        setCloudError(null);
      })
      .catch((e) => {
        if (!cancelled) setCloudError(humanizeCloudError(e));
      });
    return () => {
      cancelled = true;
    };
  }, [
    firebaseConfigured,
    user?.uid,
    cloudSessionReady,
    todos,
    networkOnline,
  ]);

  useEffect(() => {
    if (!firebaseConfigured || !user || !cloudSessionReady || !networkOnline) return;
    if (!cloudHydratedRef.current) return;
    const plan = planCloudRecordSync({
      localRecords: watchItems,
      remoteFingerprints: cloudWatchFingerprintsRef.current,
      remoteRecords: cloudWatchRecordsRef.current,
      seenIds: getSeenWatchIds(),
      previousLocalIds: syncedWatchIdsRef.current,
      fingerprintOf: (item) => buildWatchFingerprintMap([item])[item.id] ?? '',
    });
    if (plan.replaceLocal) {
      setWatchItems(plan.replaceLocal);
      return;
    }
    syncedWatchIdsRef.current = new Set(watchItems.map((item) => item.id));
    const { upserts, deletes } = plan;
    if (upserts.length === 0 && deletes.length === 0) return;
    pendingWatchSyncRef.current = true;
    pendingWatchFingerprintsRef.current = buildWatchFingerprintMap(watchItems);
    let cancelled = false;
    void cloudPortfolioStore.syncWatchItems(user.uid, upserts, deletes, deviceIdRef.current)
      .then(() => {
        if (cancelled) return;
        rememberSeenWatchIds(upserts.map((item) => item.id));
        setCloudError(null);
      })
      .catch((e) => {
        if (!cancelled) setCloudError(humanizeCloudError(e));
      });
    return () => {
      cancelled = true;
    };
  }, [
    firebaseConfigured,
    user?.uid,
    cloudSessionReady,
    watchItems,
    networkOnline,
  ]);

  useEffect(() => {
    if (!firebaseConfigured || !user || !cloudSessionReady || !networkOnline) return;
    if (!cloudHydratedRef.current) return;
    const localMeta = buildCloudPortfolioMetaInput(portfolioRef.current);
    const localFingerprint = metaFingerprint(localMeta);
    if (cloudMetaFingerprintRef.current === localFingerprint) return;
    pendingMetaSyncRef.current = localFingerprint;
    let cancelled = false;
    const preserveRemoteNotes = !notesDirtyRef.current;
    void cloudPortfolioStore.syncMeta(user.uid, localMeta, { preserveRemoteNotes })
      .then(() => {
        if (!cancelled && !preserveRemoteNotes) notesDirtyRef.current = false;
      })
      .then(() => {
        if (!cancelled) setCloudError(null);
      })
      .catch((e) => {
        if (!cancelled) {
          pendingMetaSyncRef.current = null;
          setCloudError(humanizeCloudError(e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    firebaseConfigured,
    user?.uid,
    cloudSessionReady,
    networkOnline,
    quotes,
    positionIds,
    notes,
    quoteUpdatedAt,
    lastKrQuoteBulkAt,
    krSellCommissionRate,
    krPreferExtendedQuote,
    krDayOpenByTicker,
  ]);

  useEffect(() => {
    if (!firebaseConfigured || !user || !cloudSessionReady || !networkOnline) return;
    const nextFingerprint = portfolioGuardFingerprint(portfolioRef.current);
    if (lastAutoSnapshotFingerprintRef.current === nextFingerprint) return;
    if (autoSnapshotTimerRef.current) {
      window.clearTimeout(autoSnapshotTimerRef.current);
      autoSnapshotTimerRef.current = null;
    }
    autoSnapshotTimerRef.current = window.setTimeout(() => {
      autoSnapshotTimerRef.current = null;
      const now = Date.now();
      if (now - lastAutoSnapshotAtRef.current < 5 * 60 * 1000) {
        lastAutoSnapshotFingerprintRef.current = nextFingerprint;
        return;
      }
      void createGuardSnapshot('auto-guard')
        .then(() => setCloudError(null))
        .catch((e) => setCloudError(humanizeCloudError(e)));
    }, 4000);
    return () => {
      if (autoSnapshotTimerRef.current) {
        window.clearTimeout(autoSnapshotTimerRef.current);
        autoSnapshotTimerRef.current = null;
      }
    };
  }, [
    firebaseConfigured,
    user?.uid,
    cloudSessionReady,
    networkOnline,
    trades,
    todos,
    notes,
    krSellCommissionRate,
    krPreferExtendedQuote,
    createGuardSnapshot,
  ]);

  const handleRestoreSnapshot = useCallback(
    async (snapshotId: string) => {
      if (!user) return;
      const ok = window.confirm(
        '선택한 백업 시점으로 현재 포트폴리오를 되돌립니다. 현재 상태는 복구용 스냅샷으로 한 번 더 저장됩니다. 계속할까요?',
      );
      if (!ok) return;
      setRecoveryBusy(true);
      try {
        await createGuardSnapshot('restore-before-apply');
        const portfolio = await cloudPortfolioStore.fetchSnapshot(user.uid, snapshotId);
        if (!portfolio) {
          window.alert('선택한 스냅샷을 읽을 수 없습니다.');
          return;
        }
        applyNormalizedPortfolio(normalizeLoadedPortfolio(portfolio));
        await refreshRecoveryItems();
        setCloudError(null);
        window.alert('백업 시점으로 복구했습니다.');
      } catch (e) {
        setCloudError(humanizeCloudError(e));
      } finally {
        setRecoveryBusy(false);
      }
    },
    [applyNormalizedPortfolio, createGuardSnapshot, refreshRecoveryItems, user],
  );

  const handleRestoreDeletedTrade = useCallback(
    async (trashId: string) => {
      if (!user) return;
      setRecoveryBusy(true);
      try {
        const restored = await cloudPortfolioStore.restoreDeletedTrade(
          user.uid,
          trashId,
          deviceIdRef.current,
        );
        if (!restored) {
          window.alert('삭제 보관함에서 거래를 복구하지 못했습니다.');
          return;
        }
        await refreshRecoveryItems();
        setCloudError(null);
      } catch (e) {
        setCloudError(humanizeCloudError(e));
      } finally {
        setRecoveryBusy(false);
      }
    },
    [refreshRecoveryItems, user],
  );

  const handleRestoreDeletedTodo = useCallback(
    async (trashId: string) => {
      if (!user) return;
      setRecoveryBusy(true);
      try {
        const restored = await cloudPortfolioStore.restoreDeletedTodo(
          user.uid,
          trashId,
          deviceIdRef.current,
        );
        if (!restored) {
          window.alert('삭제 보관함에서 계획을 복구하지 못했습니다.');
          return;
        }
        await refreshRecoveryItems();
        setCloudError(null);
      } catch (e) {
        setCloudError(humanizeCloudError(e));
      } finally {
        setRecoveryBusy(false);
      }
    },
    [refreshRecoveryItems, user],
  );

  const handleExportPortfolio = useCallback(() => {
    const file = buildExportFile(portfolioRef.current);
    const d = new Date().toISOString().slice(0, 10);
    downloadJsonFile(`traderos-backup-${d}.json`, file);
  }, []);

  const handleImportPortfolioFiles = useCallback(
    (list: FileList | null) => {
      const f = list?.[0];
      if (!f) return;
      void (async () => {
        const text = await f.text();
        const parsed = parsePortfolioImportJson(text);
        if (!parsed) {
          window.alert(
            '지원하지 않는 백업 형식이거나 데이터가 손상되었습니다.',
          );
          return;
        }
        if (
          !window.confirm(
            '현재 이 기기의 포트폴리오를 백업 파일 내용으로 바꿉니다. 계속할까요?',
          )
        ) {
          return;
        }
        if (user && networkOnline) {
          await createGuardSnapshot('import-before-apply');
        }
        applyNormalizedPortfolio(normalizeLoadedPortfolio(parsed));
        await refreshRecoveryItems().catch(() => undefined);
        window.alert('가져오기를 완료했습니다.');
      })();
    },
    [applyNormalizedPortfolio, createGuardSnapshot, networkOnline, refreshRecoveryItems, user],
  );

  const handleCloudPushNow = useCallback(async () => {
    if (!user) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      window.alert(
        '오프라인입니다. 네트워크 연결 후 「지금 다른 기기와 동기화」를 다시 눌러 주세요.',
      );
      return;
    }
    setCloudBusy(true);
    setCloudError(null);
    try {
      const portfolio = portfolioRef.current;
      const meta = buildCloudPortfolioMetaInput(portfolio);
      const seenTrades = getSeenTradeIds();
      const seenTodos = getSeenTodoIds();
      const seenWatches = getSeenWatchIds();
      const remoteTradeIds = new Set(Object.keys(cloudTradeFingerprintsRef.current));
      const remoteTodoIds = new Set(Object.keys(cloudTodoFingerprintsRef.current));
      const remoteWatchIds = new Set(Object.keys(cloudWatchFingerprintsRef.current));
      const tradesToPush = portfolio.trades.filter(
        (trade) => remoteTradeIds.has(trade.id) || !seenTrades.has(trade.id),
      );
      const todosToPush = portfolio.todos.filter(
        (todo) => remoteTodoIds.has(todo.id) || !seenTodos.has(todo.id),
      );
      const watchesToPush = (portfolio.watchItems ?? []).filter(
        (item) => remoteWatchIds.has(item.id) || !seenWatches.has(item.id),
      );
      await Promise.all([
        cloudPortfolioStore.syncTrades(
          user.uid,
          tradesToPush,
          [],
          deviceIdRef.current,
        ),
        cloudPortfolioStore.syncTodos(
          user.uid,
          todosToPush,
          [],
          deviceIdRef.current,
        ),
        cloudPortfolioStore.syncWatchItems(
          user.uid,
          watchesToPush,
          [],
          deviceIdRef.current,
        ),
        cloudPortfolioStore.syncMeta(user.uid, meta),
      ]);
      cloudTradeFingerprintsRef.current = buildTradeFingerprintMap(portfolio.trades);
      cloudTodoFingerprintsRef.current = buildTodoFingerprintMap(portfolio.todos);
      cloudWatchFingerprintsRef.current = buildWatchFingerprintMap(portfolio.watchItems ?? []);
      cloudTradeRecordsRef.current = buildTradeRecordMap(portfolio.trades);
      cloudTodoRecordsRef.current = buildTodoRecordMap(portfolio.todos);
      cloudWatchRecordsRef.current = buildWatchRecordMap(portfolio.watchItems ?? []);
      cloudMetaFingerprintRef.current = metaFingerprint(meta);
      await cloudPortfolioStore.pushLegacyBackup(user.uid, portfolio);
      await createGuardSnapshot('manual-backup');
      window.alert(
        '현재 매매·계획·관심종목·설정을 클라우드에 올렸습니다. 다른 기기에서 새로고침 후 같은 계정으로 확인하세요.',
      );
    } catch (e) {
      setCloudError(humanizeCloudError(e));
    } finally {
      setCloudBusy(false);
    }
  }, [createGuardSnapshot, user]);

  const handleCloudSignIn = useCallback(async () => {
    setCloudError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setCloudError(
        '오프라인이라 Google 로그인을 할 수 없습니다. 연결을 확인해 주세요.',
      );
      return;
    }
    try {
      await signInWithGoogle();
    } catch (e) {
      setCloudError(humanizeCloudError(e));
    }
  }, [signInWithGoogle]);

  const handleCloudSignOut = useCallback(async () => {
    setCloudError(null);
    setCloudBusy(true);
    try {
      if (user) {
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          await cloudPortfolioStore.pushLegacyBackup(user.uid, portfolioRef.current);
        } else {
          const ok = window.confirm(
            '지금 오프라인이라 클라우드에 마지막 저장을 할 수 없습니다. 로그아웃하면 이 브라우저의 포트폴리오 데이터가 삭제됩니다. 계속할까요?\n\n(권장: 연결 복구 후 다시 시도하거나, 설정에서 「백업 파일 보내기」)',
          );
          if (!ok) {
            setCloudBusy(false);
            return;
          }
        }
      }
      await signOutUser();
      wipePrivatePortfolio();
    } catch (e) {
      setCloudError(
        `로그아웃 처리 중 오류: ${humanizeCloudError(e)}`,
      );
    } finally {
      setCloudBusy(false);
    }
  }, [signOutUser, wipePrivatePortfolio, user]);

  const handleSetAppPin = useCallback(async () => {
    const stored = loadAppPinHash();
    if (stored) {
      const okCurrent = await verifyCurrentPinOrAlert(stored);
      if (!okCurrent) return;
    }
    const first = window.prompt('설정할 4자리 PIN을 입력하세요.');
    if (first === null) return;
    const pin = first.trim();
    if (!/^\d{4}$/.test(pin)) {
      window.alert('PIN은 숫자 4자리로 입력해 주세요.');
      return;
    }
    const second = window.prompt('확인을 위해 같은 PIN을 다시 입력하세요.');
    if (second === null) return;
    if (pin !== second.trim()) {
      window.alert('PIN이 일치하지 않습니다.');
      return;
    }
    try {
      const hash = await sha256Hex(pin);
      window.localStorage.setItem(APP_PIN_HASH_KEY, hash);
      setAppLockEnabled(true);
      setAppLocked(false);
      setUnlockPin('');
      setUnlockError(null);
      setUnlockFailCount(0);
      setUnlockBlockedUntil(0);
      window.alert('앱 잠금 PIN을 저장했습니다.');
    } catch {
      window.alert('PIN 저장 중 오류가 발생했습니다.');
    }
  }, []);

  const handleDisableAppPin = useCallback(async () => {
    const stored = loadAppPinHash();
    if (!stored) {
      setAppLockEnabled(false);
      setAppLocked(false);
      return;
    }
    const okCurrent = await verifyCurrentPinOrAlert(stored);
    if (!okCurrent) return;
    const ok = window.confirm('앱 잠금 PIN을 제거할까요?');
    if (!ok) return;
    try {
      window.localStorage.removeItem(APP_PIN_HASH_KEY);
    } catch {
      /* ignore */
    }
    setAppLockEnabled(false);
    setAppLocked(false);
    setUnlockPin('');
    setUnlockError(null);
    setUnlockFailCount(0);
    setUnlockBlockedUntil(0);
  }, []);

  const requestNotificationAccess = useCallback(async (): Promise<boolean> => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      setNotificationError('이 브라우저는 알림 기능을 지원하지 않습니다.');
      return false;
    }
    if (Notification.permission === 'granted') {
      setNotificationPermission('granted');
      setNotificationError(null);
      return true;
    }
    if (Notification.permission === 'denied') {
      setNotificationPermission('denied');
      setNotificationError(
        '브라우저에서 알림이 차단되어 있습니다. 주소창의 사이트 설정에서 알림을 허용한 뒤 다시 켜 주세요.',
      );
      return false;
    }
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission === 'granted') {
        setNotificationError(null);
        return true;
      }
      setNotificationError(
        permission === 'denied'
          ? '알림 권한이 거부되었습니다. 브라우저 설정에서 다시 허용할 수 있습니다.'
          : '알림 권한 요청이 취소되었습니다.',
      );
      return false;
    } catch {
      setNotificationError('알림 권한 요청 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
      return false;
    }
  }, []);

  const handleToggleTodoAlerts = useCallback(
    async (nextEnabled: boolean) => {
      if (!nextEnabled) {
        setTodoAlertsEnabled(false);
        setNotificationError(null);
        return;
      }
      setTodoAlertsEnabled(await requestNotificationAccess());
    },
    [requestNotificationAccess],
  );

  const handleToggleWatchAlerts = useCallback(
    async (nextEnabled: boolean) => {
      if (!nextEnabled) {
        setWatchAlertsEnabled(false);
        setNotificationError(null);
        return;
      }
      setWatchAlertsEnabled(await requestNotificationAccess());
    },
    [requestNotificationAccess],
  );

  const handleLockNow = useCallback(() => {
    if (!appLockEnabled) return;
    setSettingsOpen(false);
    setAppLocked(true);
    setUnlockPin('');
    setUnlockError(null);
    setUnlockFailCount(0);
    setUnlockBlockedUntil(0);
  }, [appLockEnabled]);

  const handleUnlockApp = useCallback(async () => {
    const now = Date.now();
    if (unlockBlockedUntil > now) {
      const sec = Math.ceil((unlockBlockedUntil - now) / 1000);
      setUnlockError(`잠시 후 다시 시도해 주세요. (${sec}초)`);
      return;
    }
    if (!appLockEnabled) {
      setAppLocked(false);
      return;
    }
    const stored = loadAppPinHash();
    if (!stored) {
      setAppLockEnabled(false);
      setAppLocked(false);
      return;
    }
    if (!/^\d{4}$/.test(unlockPin.trim())) {
      setUnlockError('PIN은 숫자 4자리입니다.');
      return;
    }
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const hash = await sha256Hex(unlockPin.trim());
      if (hash !== stored) {
        const nextFail = unlockFailCount + 1;
        setUnlockFailCount(nextFail);
        if (nextFail >= APP_PIN_MAX_FAILS) {
          const until = Date.now() + APP_PIN_LOCKOUT_MS;
          setUnlockBlockedUntil(until);
          setUnlockNowTs(Date.now());
          setUnlockError('실패 횟수 초과로 30초 동안 잠금 해제 시도가 제한됩니다.');
        } else {
          setUnlockError(
            `PIN이 일치하지 않습니다. (${nextFail}/${APP_PIN_MAX_FAILS})`,
          );
        }
        return;
      }
      setAppLocked(false);
      setUnlockPin('');
      setUnlockError(null);
      setUnlockFailCount(0);
      setUnlockBlockedUntil(0);
      setUnlockNowTs(Date.now());
    } finally {
      setUnlockBusy(false);
    }
  }, [appLockEnabled, unlockPin, unlockFailCount, unlockBlockedUntil]);

  useEffect(() => {
    document.documentElement.dataset.theme = themeMode;
    document.body.dataset.theme = themeMode;
    applyThemeVariables(themeMode);
    try {
      window.localStorage.setItem(THEME_MODE_KEY, themeMode);
    } catch {
      /* ignore */
    }
  }, [themeMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(TODO_ALERTS_ENABLED_KEY, todoAlertsEnabled ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [todoAlertsEnabled]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        TODO_NEAR_ALERTS_ENABLED_KEY,
        todoNearAlertsEnabled ? '1' : '0',
      );
    } catch {
      /* ignore */
    }
  }, [todoNearAlertsEnabled]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        WATCH_ALERTS_ENABLED_KEY,
        watchAlertsEnabled ? '1' : '0',
      );
    } catch {
      /* ignore */
    }
  }, [watchAlertsEnabled]);

  useEffect(() => {
    saveAlertInbox(alertInbox);
  }, [alertInbox]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    const syncPermission = () => setNotificationPermission(Notification.permission);
    syncPermission();
    window.addEventListener('focus', syncPermission);
    document.addEventListener('visibilitychange', syncPermission);
    return () => {
      window.removeEventListener('focus', syncPermission);
      document.removeEventListener('visibilitychange', syncPermission);
    };
  }, []);

  const closeOnboarding = useCallback((remember: boolean) => {
    if (remember) markOnboardingDone(true);
    setOnboardingOpen(false);
  }, []);

  const unlockBlockedSec = Math.max(
    0,
    Math.ceil((unlockBlockedUntil - unlockNowTs) / 1000),
  );

  useEffect(() => {
    if (unlockBlockedUntil <= Date.now()) return;
    const id = window.setInterval(() => {
      setUnlockNowTs(Date.now());
    }, 500);
    return () => window.clearInterval(id);
  }, [unlockBlockedUntil]);

  useEffect(() => {
    if (!appLockEnabled || appLocked) {
      if (autoLockTimerRef.current) {
        window.clearTimeout(autoLockTimerRef.current);
        autoLockTimerRef.current = null;
      }
      return;
    }

    const armAutoLock = () => {
      if (autoLockTimerRef.current) {
        window.clearTimeout(autoLockTimerRef.current);
      }
      autoLockTimerRef.current = window.setTimeout(() => {
        setAppLocked(true);
        setUnlockPin('');
        setUnlockError(null);
      }, APP_AUTO_LOCK_MS);
    };

    const onActivity = () => armAutoLock();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setAppLocked(true);
        setUnlockPin('');
        setUnlockError(null);
      } else {
        armAutoLock();
      }
    };

    armAutoLock();
    window.addEventListener('mousedown', onActivity);
    window.addEventListener('keydown', onActivity);
    window.addEventListener('touchstart', onActivity, { passive: true });
    window.addEventListener('scroll', onActivity, { passive: true });
    window.addEventListener('focus', onActivity);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (autoLockTimerRef.current) {
        window.clearTimeout(autoLockTimerRef.current);
        autoLockTimerRef.current = null;
      }
      window.removeEventListener('mousedown', onActivity);
      window.removeEventListener('keydown', onActivity);
      window.removeEventListener('touchstart', onActivity);
      window.removeEventListener('scroll', onActivity);
      window.removeEventListener('focus', onActivity);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [appLockEnabled, appLocked]);

  /** 미체결 주문: 일지에 적은 날(local)이 지나면 자동 삭제(당일 자정 이후 미체결 = 무효) */
  useEffect(() => {
    const sweep = () => {
      applyLocalTradeChange((prev) => {
        const today = todayIsoLocal();
        const next = withoutExpiredPendingOrders(prev, today);
        return next.length === prev.length ? prev : next;
      });
    };
    sweep();
    const id = window.setInterval(sweep, 60_000);
    const onFocus = () => sweep();
    const onVisible = () => {
      if (document.visibilityState === 'visible') sweep();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [applyLocalTradeChange]);

  useEffect(() => {
    const flushOnHide = () => {
      flushPortfolioToLocalStorage(false);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPortfolioToLocalStorage(false);
      }
    };
    window.addEventListener('pagehide', flushOnHide);
    window.addEventListener('beforeunload', flushOnHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushOnHide);
      window.removeEventListener('beforeunload', flushOnHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushPortfolioToLocalStorage]);

  useEffect(() => {
    const on = () => setNetworkOnline(true);
    const off = () => setNetworkOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    const wasOnline = lastNetworkOnlineRef.current;
    lastNetworkOnlineRef.current = networkOnline;
    if (!firebaseConfigured || !user || !authReady) return;
    if (!wasOnline && networkOnline) {
      setCloudSessionReady(false);
      setCloudBootstrapRevision((prev) => prev + 1);
    }
  }, [authReady, firebaseConfigured, networkOnline, user]);

  useEffect(() => {
    if (!firebaseConfigured || !user || !authReady) return;
    const requestBootstrapRefresh = () => {
      if (!networkOnline) return;
      const now = Date.now();
      if (now - lastForegroundBootstrapAtRef.current < 15_000) return;
      lastForegroundBootstrapAtRef.current = now;
      setCloudSessionReady(false);
      setCloudBootstrapRevision((prev) => prev + 1);
    };
    const onFocus = () => requestBootstrapRefresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        requestBootstrapRefresh();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authReady, firebaseConfigured, networkOnline, user]);

  const ledger = useMemo(() => computeLedger(trades), [trades]);
  const positions = useMemo(
    () => ledgerToPositions(ledger, quotes, positionIds),
    [ledger, quotes, positionIds],
  );

  const pendingTodoCountByPositionId = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of positions) {
      if (p.quantity <= 0) continue;
      let c = 0;
      for (const t of todos) {
        if (t.done) continue;
        if (t.market !== p.market) continue;
        if (tickersEqual(t.ticker, p.ticker, p.market)) c += 1;
      }
      if (c > 0) map[p.id] = c;
    }
    return map;
  }, [positions, todos]);

  const reachedTodoCountByPositionId = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of positions) {
      if (p.quantity <= 0) continue;
      map[p.id] = todos.filter(
        (todo) =>
          !todo.done &&
          todo.market === p.market &&
          tickersEqual(todo.ticker, p.ticker, p.market) &&
          getTodoAlertStatus(todo, quotes) === 'reached',
      ).length;
    }
    return map;
  }, [positions, quotes, todos]);

  const reachedTodoBadgeCount = useMemo(
    () =>
      todos.filter((todo) => !todo.done && getTodoAlertStatus(todo, quotes) === 'reached')
        .length,
    [quotes, todos],
  );

  const bellAlerts = useMemo(() => {
    const rows: BellAlert[] = [];
    for (const item of watchItems) {
      const ticker = normalizeKrTicker(item.ticker) ?? item.ticker;
      if (watchAlertLevel(item, quotes[ticker]) !== 'reached' || !item.alert) continue;
      rows.push({
        key: `watch-${item.id}`,
        source: 'watch',
        sourceId: item.id,
        ticker,
        market: 'KR',
        title: item.name,
        detail: `${formatMoney(item.alert.price, 'KRW')} ${
          item.alert.direction === 'above' ? '이상' : '이하'
        } · 현재 ${formatMoney(quotes[ticker], 'KRW')}`,
        status: 'reached',
      });
    }
    for (const todo of todos) {
      if (todo.done) continue;
      const level = getTodoAlertStatus(todo, quotes);
      if (level === 'waiting') continue;
      if (level === 'near' && !todoNearAlertsEnabled) continue;
      const quoteKey =
        todo.market === 'KR' ? normalizeKrTicker(todo.ticker) ?? todo.ticker : todo.ticker;
      const currency = defaultCurrencyForMarket(todo.market);
      rows.push({
        key: `todo-${todo.id}`,
        source: 'todo',
        sourceId: todo.id,
        ticker: todo.ticker,
        market: todo.market,
        title: todo.name?.trim() || todo.ticker,
        detail: `${todo.action === 'buy' ? '매수 이하' : '매도 이상'} ${formatMoney(
          todo.targetPrice,
          currency,
        )} · 현재 ${formatMoney(quotes[quoteKey], currency)}`,
        status: level,
      });
    }
    rows.sort((a, b) =>
      a.status === b.status ? a.title.localeCompare(b.title, 'ko') : a.status === 'reached' ? -1 : 1,
    );
    return rows;
  }, [quotes, todoNearAlertsEnabled, todos, watchItems]);

  const handleOpenBellItem = useCallback((item: BellAlert) => {
    if (item.source === 'watch') {
      setMobileHomeTab('portfolio');
      setAssetView('watch');
      return;
    }
    if (item.market === 'KR' || item.market === 'US') setMarketTab(item.market);
    setMobileHomeTab('journal');
  }, []);

  const krQuoteTargetTickers = useMemo(() => {
    const priorityByTicker = new Map<string, number>();
    todos.forEach((todo) => {
      if (todo.done || todo.market !== 'KR') return;
      const ticker = normalizeKrTicker(todo.ticker);
      if (!ticker) return;
      const status = getTodoAlertStatus(todo, quotes);
      const priority = status === 'reached' ? 0 : status === 'near' ? 1 : 2;
      const prev = priorityByTicker.get(ticker);
      if (prev === undefined || priority < prev) {
        priorityByTicker.set(ticker, priority);
      }
    });
    positions.forEach((position) => {
      if (position.market !== 'KR') return;
      const ticker = normalizeKrTicker(position.ticker);
      if (!ticker) return;
      if (!priorityByTicker.has(ticker)) {
        priorityByTicker.set(ticker, 3);
      }
    });
    watchItems.forEach((item) => {
      const ticker = normalizeKrTicker(item.ticker);
      if (!ticker) return;
      const level = watchAlertLevel(item, quotes[ticker]);
      const priority = level === 'reached' ? 0 : item.alert?.enabled ? 2 : 4;
      const prev = priorityByTicker.get(ticker);
      if (prev === undefined || priority < prev) priorityByTicker.set(ticker, priority);
    });
    return [...priorityByTicker.entries()]
      .sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : a[0].localeCompare(b[0])))
      .map(([ticker]) => ticker);
  }, [positions, quotes, todos, watchItems]);

  const availableQuantityByPositionId = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of positions) {
      if (p.quantity <= 0) continue;
      const pendingSellQty = trades
        .filter(
          (tr) =>
            tr.market === p.market &&
            tickersEqual(tr.ticker, p.ticker, p.market) &&
            tr.side === 'sell' &&
            tr.executionStatus === 'pending',
        )
        .reduce((sum, tr) => sum + tr.quantity, 0);
      map[p.id] = Math.max(0, p.quantity - pendingSellQty);
    }
    return map;
  }, [positions, trades]);

  const openHoldingDetailByTicker = useCallback(
    (
      ticker: string,
      market: Market,
      options?: { alertIfMissing?: boolean; focusPortfolioTab?: boolean },
    ) => {
      const alertIfMissing = options?.alertIfMissing ?? true;
      const focusPortfolioTab = options?.focusPortfolioTab ?? false;
      const pos = positions.find(
        (p) =>
          p.market === market &&
          tickersEqual(p.ticker, ticker, market) &&
          p.quantity > 0,
      );
      if (!pos) {
        if (focusPortfolioTab) {
          setMobileHomeTab('journal');
        }
        if (alertIfMissing) {
          window.alert(
            '해당 종목의 보유 내역이 없습니다. 보유종목을 먼저 추가해 주세요.',
          );
        }
        return false;
      }
      if (focusPortfolioTab) {
        setMobileHomeTab('portfolio');
      }
      setDetailId(pos.id);
      return true;
    },
    [positions],
  );

  const handleOpenHoldingFromTodo = useCallback(
    (ticker: string, market: Market) => {
      openHoldingDetailByTicker(ticker, market, { alertIfMissing: true });
    },
    [openHoldingDetailByTicker],
  );

  const getAvailableQuantity = useCallback(
    (ticker: string, excludeTradeId?: string) => {
      const trs = excludeTradeId
        ? trades.filter((t) => t.id !== excludeTradeId)
        : trades;
      const led = computeLedger(trs);
      const q = led.get(ticker)?.quantity ?? 0;
      const pendingSell = trs
        .filter(
          (tr) =>
            tr.ticker === ticker &&
            tr.side === 'sell' &&
            tr.executionStatus === 'pending',
        )
        .reduce((sum, tr) => sum + tr.quantity, 0);
      return Math.max(0, q - pendingSell);
    },
    [trades],
  );

  const handleMarkTradeFilled = useCallback((id: string) => {
    applyLocalTradeChange((prev) =>
      prev.map((tr) =>
        tr.id === id ? { ...tr, executionStatus: 'filled' as const } : tr,
      ),
    );
  }, [applyLocalTradeChange]);

  const handleAdjustPosition = useCallback(
    (
      ticker: string,
      qty: number,
      avg: number,
      meta: Pick<Trade, 'name' | 'sector' | 'market' | 'currency'>,
    ): boolean => {
      const r = adjustOpeningBalanceTrade(trades, ticker, qty, avg, meta);
      if (!r.ok) {
        window.alert(r.message);
        return false;
      }
      applyLocalTradeChange(r.trades);
      return true;
    },
    [applyLocalTradeChange, trades],
  );

  const handleAddTrade = useCallback((t: Trade) => {
    applyLocalTradeChange((prev) => [...prev, t]);
    setPositionIds((prev) =>
      prev[t.ticker] ? prev : { ...prev, [t.ticker]: `p-${Date.now()}` },
    );
    setQuotes((prev) =>
      prev[t.ticker] !== undefined ? prev : { ...prev, [t.ticker]: t.price },
    );
    if (tradeDraftTodoId) {
      applyLocalTodoChange((prev) =>
        prev.map((todo) =>
          todo.id === tradeDraftTodoId && !todo.done ? { ...todo, done: true } : todo,
        ),
      );
      setTradeDraftTodoId(null);
      setTradeDraft(null);
    }
  }, [applyLocalTodoChange, applyLocalTradeChange, tradeDraftTodoId]);

  const handleUpdateTrade = useCallback((updated: Trade) => {
    applyLocalTradeChange((prev) =>
      prev.map((tr) => (tr.id === updated.id ? updated : tr)),
    );
    setQuotes((prev) =>
      prev[updated.ticker] !== undefined
        ? prev
        : { ...prev, [updated.ticker]: updated.price },
    );
    setPositionIds((prev) =>
      prev[updated.ticker]
        ? prev
        : { ...prev, [updated.ticker]: `p-${Date.now()}` },
    );
  }, [applyLocalTradeChange]);

  const handleDeleteTrade = useCallback((trade: Trade): boolean => {
    const sideLabel = trade.side === 'buy' ? '매수' : '매도';
    const ok = window.confirm(
      `${trade.date} ${trade.ticker} ${trade.name} ${sideLabel} ${trade.quantity}주 거래를 삭제할까요?`,
    );
    if (!ok) return false;
    applyLocalTradeChange((prev) => prev.filter((tr) => tr.id !== trade.id));
    setTradeToEdit((prev) => (prev?.id === trade.id ? null : prev));
    setAddTradeOpen((prev) => (tradeToEdit?.id === trade.id ? false : prev));
    return true;
  }, [applyLocalTradeChange, tradeToEdit?.id]);

  const handleDeleteTodo = useCallback((id: string): boolean => {
    const target = todos.find((todo) => todo.id === id);
    if (!target) return false;
    const now = Date.now();
    if (
      lastTodoDeleteRequestRef.current?.id === id &&
      now - lastTodoDeleteRequestRef.current.at < 1500
    ) {
      return false;
    }
    lastTodoDeleteRequestRef.current = { id, at: now };
    const ok = window.confirm(
      `${target.ticker} ${target.name ?? ''} ${target.action === 'buy' ? '매수' : '매도'} 계획을 삭제할까요?`,
    );
    if (!ok) return false;
    applyLocalTodoChange((prev) => prev.filter((todo) => todo.id !== id));
    return true;
  }, [applyLocalTodoChange, todos]);

  const handleOpenAddTrade = useCallback(() => {
    setTradeToEdit(null);
    setTradeDraft(null);
    setTradeDraftTodoId(null);
    setAddTradeOpen(true);
  }, []);

  const handleOpenEditTrade = useCallback((trade: Trade) => {
    setTradeToEdit(trade);
    setTradeDraft(null);
    setTradeDraftTodoId(null);
    setAddTradeOpen(true);
  }, []);

  const handleCloseAddTradeModal = useCallback(() => {
    setAddTradeOpen(false);
    setTradeToEdit(null);
    setTradeDraft(null);
    setTradeDraftTodoId(null);
  }, []);

  const handleCreateTradeFromTodo = useCallback((todo: TradePlanTodo) => {
    const row = ledger.get(todo.ticker);
    const recentTrade = [...trades]
      .reverse()
      .find((trade) => trade.market === todo.market && trade.ticker === todo.ticker);
    const displayName =
      todo.name?.trim() || (row?.market === todo.market ? row.name.trim() : '') || recentTrade?.name || todo.ticker;
    const sector =
      (row?.market === todo.market ? row.sector.trim() : '') ||
      recentTrade?.sector ||
      '기타';
    const currency = defaultCurrencyForMarket(todo.market);
    setTradeToEdit(null);
    setTradeDraft({
      date: todayIsoLocal(),
      ticker: todo.ticker,
      name: displayName,
      sector,
      market: todo.market,
      side: todo.action,
      quantity: todo.quantity,
      price: roundMoney(todo.targetPrice, currency),
      currency,
      ...(todo.note?.trim() ? { note: todo.note.trim() } : {}),
    });
    setTradeDraftTodoId(todo.id);
    setAddTradeOpen(true);
  }, [ledger, trades]);

  const handleAddHolding = useCallback(
    (payload: AddHoldingPayload) => {
      const m = payload.market;
      const existing = positions.find(
        (p) =>
          p.market === m &&
          tickersEqual(p.ticker, payload.ticker, m) &&
          p.quantity > 0,
      );
      if (existing) {
        const ok = window.confirm(
          '이미 보유 중인 종목입니다.\n\n보유 종목을 수정하시겠습니까?',
        );
        setAddHoldingOpen(false);
        if (ok) setDetailId(existing.id);
        return;
      }

      const trade: Trade = {
        id: `tr-user-holding-${Date.now()}`,
        date: payload.date,
        ticker: payload.ticker,
        name: payload.name,
        sector: payload.sector,
        market: payload.market,
        side: 'buy',
        quantity: payload.quantity,
        price: payload.avgPrice,
        currency: payload.market === 'KR' ? 'KRW' : 'USD',
        excludeFromJournal: true,
        note: '보유종목 추가(일지 제외)',
      };
      applyLocalTradeChange((prev) => [...prev, trade]);
      setPositionIds((prev) =>
        prev[payload.ticker]
          ? prev
          : { ...prev, [payload.ticker]: `p-${Date.now()}` },
      );
      setQuotes((prev) => ({ ...prev, [payload.ticker]: payload.currentPrice }));
    },
    [applyLocalTradeChange, positions],
  );

  const handleUploadCsv = useCallback(async (file: File) => {
    const text = await file.text();
    const { rows, errors } = parseHoldingCsv(text);
    if (rows.length === 0) {
      window.alert(
        `업로드 실패: 유효한 행이 없습니다.\n${errors.slice(0, 5).join('\n')}`,
      );
      return;
    }

    const now = Date.now();
    const importedTrades: Trade[] = rows.map((r, idx) => {
      const currency = defaultCurrencyForMarket(r.market);
      return {
        id: `tr-csv-${now}-${idx}`,
        date: r.date,
        ticker: r.ticker,
        name: r.name,
        sector: r.sector,
        market: r.market,
        side: 'buy',
        quantity: r.quantity,
        price: roundMoney(r.avgPrice, currency),
        currency,
        excludeFromJournal: true,
      };
    });

    applyLocalTradeChange((prev) => [...prev, ...importedTrades]);
    setPositionIds((prev) => {
      const next = { ...prev };
      rows.forEach((r, idx) => {
        if (!next[r.ticker]) next[r.ticker] = `p-csv-${now}-${idx}`;
      });
      return next;
    });
    setQuotes((prev) => {
      const next = { ...prev };
      rows.forEach((r) => {
        const currency = defaultCurrencyForMarket(r.market);
        next[r.ticker] = roundMoney(r.currentPrice, currency);
      });
      return next;
    });

    const doneMsg = `CSV 업로드 완료: ${rows.length}건 반영`;
    if (errors.length > 0) {
      window.alert(`${doneMsg}\n(건너뜀 ${errors.length}건)\n${errors.slice(0, 5).join('\n')}`);
      return;
    }
    window.alert(doneMsg);
  }, [applyLocalTradeChange]);

  const handleResetData = useCallback(async () => {
    if (user && networkOnline) {
      await createGuardSnapshot('reset-to-sample-before-apply');
    }
    clearPersisted();
    clearInitialAppStateCache();
    applyLocalTradeChange([...tradeSeed.trades]);
    setQuotes({ ...tradeSeed.quotes });
    setPositionIds({ ...tradeSeed.positionIds });
    applyLocalTodoChange([]);
    setNotes({});
    setQuoteUpdatedAt({});
    setLastKrQuoteBulkAt(null);
    setKrSellCommissionRate(normalizeKrSellCommissionRate(undefined));
    setKrPreferExtendedQuote(false);
    setKrDayOpenByTicker({});
    setKrPriceStatusByTicker({});
    setWatchItems([]);
  }, [applyLocalTodoChange, applyLocalTradeChange, createGuardSnapshot, networkOnline, user]);

  /** 매매·보유·시세 등 전부 비움 (샘플 아님) */
  const handleClearHoldings = useCallback(async () => {
    if (user && networkOnline) {
      await createGuardSnapshot('clear-holdings-before-apply');
    }
    clearInitialAppStateCache();
    applyLocalTradeChange([]);
    setQuotes({});
    setPositionIds({});
    applyLocalTodoChange([]);
    setNotes({});
    setQuoteUpdatedAt({});
    setLastKrQuoteBulkAt(null);
    setKrDayOpenByTicker({});
    setKrPriceStatusByTicker({});
    setWatchItems([]);
  }, [applyLocalTodoChange, applyLocalTradeChange, createGuardSnapshot, networkOnline, user]);

  const refreshKrQuotes = useCallback(async (options?: { silent?: boolean; extraTickers?: string[] }) => {
    const silent = options?.silent === true;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (!silent) {
        window.alert(
          '네트워크에 연결되어 있지 않습니다. 연결 후 시세 갱신을 다시 시도해 주세요.',
        );
      }
      return false;
    }
    const extra = (options?.extraTickers ?? [])
      .map((ticker) => normalizeKrTicker(ticker))
      .filter((ticker) => ticker.length > 0);
    const tickers = [...new Set([...krQuoteTargetTickers, ...extra])];
    if (tickers.length === 0) {
      if (!silent) {
        window.alert('시세 갱신 대상인 한국장 종목이 없습니다.');
      }
      return false;
    }
    setKrQuoteRefreshing(true);
    let ok = 0;
    const failed = new Map<string, string>();
    const nextQuotes: Record<string, number> = {};
    const nextAt: Record<string, string> = {};
    const nextOpen: Record<string, number> = {};
    const nextPrevClose: Record<string, number> = {};
    const nextPriceStatus: Record<string, KrPriceStatus> = {};
    const nameByTicker = new Map<string, string>();
    const rememberName = (ticker: string, name?: string) => {
      const code = normalizeKrTicker(ticker);
      const label = name?.trim();
      if (!code || !label || nameByTicker.has(code)) return;
      nameByTicker.set(code, label);
    };
    positions.forEach((position) => rememberName(position.ticker, position.name));
    todos.forEach((todo) => rememberName(todo.ticker, todo.name));
    watchItems.forEach((item) => rememberName(item.ticker, item.name));

    const pullMany = async (list: string[]) => {
      const chunk = 5;
      for (let i = 0; i < list.length; i += chunk) {
        const part = list.slice(i, i + chunk);
        await Promise.all(
          part.map(async (t) => {
            try {
              const r = await fetchKrNaverDelayedQuote(t, {
                preferExtendedQuote: krPreferExtendedQuote,
              });
              nextQuotes[t] = roundMoney(r.price, 'KRW');
              nextAt[t] = r.fetchedAt;
              if (r.priceStatus) {
                nextPriceStatus[t] = r.priceStatus;
              }
              if (
                r.openPrice !== undefined &&
                Number.isFinite(r.openPrice) &&
                r.openPrice > 0
              ) {
                nextOpen[t] = roundMoney(r.openPrice, 'KRW');
              }
              if (
                r.prevClose !== undefined &&
                Number.isFinite(r.prevClose) &&
                r.prevClose > 0
              ) {
                nextPrevClose[t] = roundMoney(r.prevClose, 'KRW');
              }
              failed.delete(t);
              ok += 1;
            } catch (error) {
              failed.set(
                t,
                error instanceof Error && error.message
                  ? error.message
                  : '시세 조회 실패',
              );
            }
          }),
        );
      }
    };

    await pullMany(tickers);
    if (failed.size > 0) {
      const retryTickers = [...failed.keys()].filter(
        (ticker) => !failed.get(ticker)?.includes('6자리'),
      );
      if (retryTickers.length > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        await pullMany(retryTickers);
      }
    }
    const fail = failed.size;
    setQuotes((prev) => ({ ...prev, ...nextQuotes }));
    if (Object.keys(nextOpen).length > 0) {
      setKrDayOpenByTicker((prev) => ({ ...prev, ...nextOpen }));
    }
    if (Object.keys(nextPrevClose).length > 0) {
      setKrPrevCloseByTicker((prev) => ({ ...prev, ...nextPrevClose }));
    }
    setKrPriceStatusByTicker((prev) => {
      const next = { ...prev };
      tickers.forEach((ticker) => {
        delete next[ticker];
      });
      return { ...next, ...nextPriceStatus };
    });
    setQuoteUpdatedAt((prev) => ({ ...prev, ...nextAt }));
    if (ok > 0) {
      setLastKrQuoteBulkAt(new Date().toISOString());
    }
    setKrQuoteRefreshing(false);
    if (fail > 0 && !silent) {
      const text = formatKrQuoteRefreshAlert(
        ok,
        [...failed.entries()].map(([ticker, message]) => ({
          ticker,
          name: nameByTicker.get(ticker),
          message,
        })),
      );
      window.setTimeout(() => window.alert(text), 0);
    }
    return ok > 0;
  }, [krPreferExtendedQuote, krQuoteTargetTickers, positions, todos, watchItems]);

  useEffect(() => {
    if (marketTab !== 'KR') return;
    const maybeAutoRefresh = () => {
      if (!networkOnline || krQuoteRefreshing) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (!isKrMarketOpen()) return;
      const now = Date.now();
      if (now - lastAutoKrQuoteRefreshAtRef.current < 2 * 60 * 1000) return;
      lastAutoKrQuoteRefreshAtRef.current = now;
      void refreshKrQuotes({ silent: true }).catch(() => {});
    };
    maybeAutoRefresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') maybeAutoRefresh();
    };
    const id = window.setInterval(maybeAutoRefresh, 30_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', maybeAutoRefresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', maybeAutoRefresh);
    };
  }, [krQuoteRefreshing, marketTab, networkOnline, refreshKrQuotes]);

  useEffect(() => {
    const activeTodos = todos.filter((todo) => !todo.done);
    const nextStatusMap = Object.fromEntries(
      activeTodos.map((todo) => [todo.id, getTodoAlertStatus(todo, quotes)]),
    ) as Record<string, 'reached' | 'near' | 'waiting'>;
    const alertsActive =
      todoAlertsEnabled &&
      notificationPermission === 'granted' &&
      typeof window !== 'undefined' &&
      typeof Notification !== 'undefined';

    if (!alertsActive) {
      todoAlertStatusRef.current = nextStatusMap;
      todoAlertBaselineReadyRef.current = false;
      return;
    }

    if (!todoAlertBaselineReadyRef.current) {
      todoAlertStatusRef.current = nextStatusMap;
      todoAlertBaselineReadyRef.current = true;
      return;
    }

    activeTodos.forEach((todo) => {
      const currentStatus = nextStatusMap[todo.id];
      const prevStatus = todoAlertStatusRef.current[todo.id];
      if (!prevStatus || currentStatus === prevStatus) return;

      const shouldNotifyReached =
        currentStatus === 'reached' && prevStatus !== 'reached';
      const shouldNotifyNear =
        todoNearAlertsEnabled &&
        currentStatus === 'near' &&
        prevStatus === 'waiting';
      if (!shouldNotifyReached && !shouldNotifyNear) return;
      const cooldownKey = `${todo.id}:${currentStatus}`;
      const now = Date.now();
      const lastNotifiedAt = todoAlertCooldownRef.current[cooldownKey] ?? 0;
      if (now - lastNotifiedAt < TODO_ALERT_COOLDOWN_MS) return;

      const quoteKey =
        todo.market === 'KR' ? normalizeKrTicker(todo.ticker) ?? todo.ticker : todo.ticker;
      const currentPrice = quotes[quoteKey];
      const currency = defaultCurrencyForMarket(todo.market);
      const label = todo.name?.trim() || todo.ticker;
      const title = alertItemTitle('todo', label);
      const body = `${todo.action === 'buy' ? '매수' : '매도'} 목표가 ${formatMoney(
        todo.targetPrice,
        currency,
      )} · 현재가 ${formatMoney(currentPrice, currency)}`;
      setAlertInbox((prev) =>
        pushAlertEvent(prev, {
          source: 'todo',
          sourceId: todo.id,
          title,
          body,
          status: shouldNotifyReached ? 'reached' : 'near',
          at: new Date(now).toISOString(),
        }),
      );
      try {
        const notification = new Notification(title, {
          body,
          tag: `todo-${todo.id}-${currentStatus}`,
        });
        notification.onclick = () => {
          window.focus();
          openHoldingDetailByTicker(todo.ticker, todo.market, {
            alertIfMissing: false,
            focusPortfolioTab: true,
          });
          notification.close();
        };
        todoAlertCooldownRef.current[cooldownKey] = now;
      } catch {
        setNotificationError(
          '브라우저 알림을 보내지 못했습니다. 브라우저 권한과 운영체제 알림 설정을 확인해 주세요.',
        );
      }
    });

    todoAlertStatusRef.current = nextStatusMap;
  }, [
    notificationPermission,
    openHoldingDetailByTicker,
    quotes,
    todoAlertsEnabled,
    todoNearAlertsEnabled,
    todos,
  ]);

  useEffect(() => {
    const nextStatusMap = Object.fromEntries(
      watchItems.map((item) => {
        const ticker = normalizeKrTicker(item.ticker) ?? item.ticker;
        return [item.id, watchAlertLevel(item, quotes[ticker])];
      }),
    ) as Record<string, AlertLevel>;
    const alertsActive =
      watchAlertsEnabled &&
      notificationPermission === 'granted' &&
      typeof window !== 'undefined' &&
      typeof Notification !== 'undefined';

    if (!alertsActive) {
      watchAlertLevelRef.current = nextStatusMap;
      watchAlertBaselineReadyRef.current = false;
      return;
    }
    if (!watchAlertBaselineReadyRef.current) {
      watchAlertLevelRef.current = nextStatusMap;
      watchAlertBaselineReadyRef.current = true;
      return;
    }

    watchItems.forEach((item) => {
      const currentStatus = nextStatusMap[item.id];
      const crossed = crossingAlert(watchAlertLevelRef.current[item.id], currentStatus, false);
      if (crossed !== 'reached' || !item.alert) return;
      const cooldownKey = `${item.id}:reached`;
      const now = Date.now();
      const lastNotifiedAt = watchAlertCooldownRef.current[cooldownKey] ?? 0;
      if (now - lastNotifiedAt < TODO_ALERT_COOLDOWN_MS) return;
      const ticker = normalizeKrTicker(item.ticker) ?? item.ticker;
      const phrase = `${formatMoney(item.alert.price, 'KRW')} ${
        item.alert.direction === 'above' ? '이상' : '이하'
      }`;
      const title = alertItemTitle('watch', item.name);
      const body = `${phrase} · 현재가 ${formatMoney(quotes[ticker], 'KRW')}`;
      setAlertInbox((prev) =>
        pushAlertEvent(prev, {
          source: 'watch',
          sourceId: item.id,
          title,
          body,
          status: 'reached',
          at: new Date(now).toISOString(),
        }),
      );
      try {
        const notification = new Notification(title, {
          body,
          tag: `watch-${item.id}-reached`,
        });
        notification.onclick = () => {
          window.focus();
          setMobileHomeTab('portfolio');
          setAssetView('watch');
          notification.close();
        };
        watchAlertCooldownRef.current[cooldownKey] = now;
      } catch {
        setNotificationError(
          '브라우저 알림을 보내지 못했습니다. 브라우저 권한과 운영체제 알림 설정을 확인해 주세요.',
        );
      }
    });

    watchAlertLevelRef.current = nextStatusMap;
  }, [notificationPermission, quotes, watchAlertsEnabled, watchItems]);

  const handleSyncKrxSectors = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      window.alert(
        '네트워크에 연결되어 있지 않습니다. 연결 후 KRX 동기화를 다시 시도해 주세요.',
      );
      return;
    }
    setKrxSectorSyncing(true);
    try {
      const next = await applyKrxMetadataToKrTrades(trades);
      let changed = 0;
      next.forEach((t, i) => {
        const o = trades[i];
        if (t.sector !== o.sector || t.name !== o.name) changed += 1;
      });
      applyLocalTradeChange(next);
      window.alert(
        `KRX 상장목록 기준으로 종목명·섹터(업종)를 맞췄습니다. 변경: ${changed}건`,
      );
    } catch {
      window.alert(
        'KRX 목록을 불러오지 못했습니다. 개발 서버 재시작 후 다시 시도해 주세요.',
      );
    } finally {
      setKrxSectorSyncing(false);
    }
  }, [applyLocalTradeChange, trades]);

  const visibleTodos = useMemo(
    () =>
      marketTab === 'all'
        ? []
        : todos.filter((x) => x.market === marketTab),
    [todos, marketTab],
  );

  const marketCounts = useMemo(
    () => ({
      all: positions.length,
      KR: positions.filter((p) => p.market === 'KR').length,
      US: positions.filter((p) => p.market === 'US').length,
    }),
    [positions],
  );

  const visiblePositions = useMemo(
    () => filterByMarket(positions, marketTab),
    [positions, marketTab],
  );

  const krQuoteDisclaimer = useMemo(() => {
    if (marketTab !== 'KR') return null;
    const suffix = '(시차·지연 가능, 예상 손익은 참고용)';
    const pnlNote =
      `한국장 평가손익은 키움 잔고와 같이 (현재가−평단)×수량에서 매수·매도 수수료 ${(krSellCommissionRate * 100).toFixed(3)}%와 매도세 ${(KR_SELL_TAX_RATE * 100).toFixed(2)}%를 뺀 금액입니다. 매입금액은 평단×수량, 평가금액은 현재가×수량입니다.`;
    let head: string;
    const extLine = krPreferExtendedQuote
      ? '갱신 시 네이버 모바일 API로 장외(Over market·NXT 등) 호가를 우선하며, 없으면 PC 지연 시세로 대체합니다. KRX 「시간외 단일가」 전용 표기와 숫자가 다를 수 있습니다.'
      : '';
    if (lastKrQuoteBulkAt) {
      head = `시세: 네이버 증권 지연 시세 · 마지막 일괄 갱신 ${formatQuoteUpdatedLabel(lastKrQuoteBulkAt)} ${suffix}`;
    } else {
      const times = visiblePositions
        .map((p) => (p.market === 'KR' ? normalizeKrTicker(p.ticker) : ''))
        .filter(Boolean)
        .map((ticker) => quoteUpdatedAt[ticker])
        .filter(Boolean) as string[];
      if (times.length === 0) {
        head =
          '시세는 네이버 증권 지연 시세입니다. 「시세 갱신」으로 불러오세요. 장 운영·지연에 따라 실제 체결가와 다를 수 있습니다.';
      } else {
        const latest = times.reduce((a, b) => (a > b ? a : b));
        head = `시세: 네이버 증권 지연 시세 · 시세 기준 ${formatQuoteUpdatedLabel(latest)} ${suffix}`;
      }
    }
    const lines = [head, pnlNote];
    if (extLine) lines.push(extLine);
    return lines.join('\n');
  }, [
    marketTab,
    visiblePositions,
    quoteUpdatedAt,
    lastKrQuoteBulkAt,
    krSellCommissionRate,
    krPreferExtendedQuote,
  ]);

  const krPnlCostFootnote = useMemo(
    () =>
      `한국장 손익: 매도 시 세금 ${(KR_SELL_TAX_RATE * 100).toFixed(2)}% + 수수료 ${(krSellCommissionRate * 100).toFixed(3)}%(설정) 반영.`,
    [krSellCommissionRate],
  );
  const visibleTrades = useMemo(
    () =>
      marketTab === 'all'
        ? trades
        : trades.filter((t) => t.market === marketTab),
    [trades, marketTab],
  );

  const metrics = useMemo(
    () =>
      buildPositionMetrics(visiblePositions, {
        krSellCommissionRate,
      }),
    [visiblePositions, krSellCommissionRate],
  );
  const summary = useMemo(
    () => buildPortfolioSummary(visiblePositions, metrics),
    [visiblePositions, metrics],
  );
  const topStocks = useMemo(
    () => buildTopStockWeights(visiblePositions, metrics, 10),
    [visiblePositions, metrics],
  );

  const allKrPositions = useMemo(
    () => positions.filter((p) => p.market === 'KR'),
    [positions],
  );
  const allUsPositions = useMemo(
    () => positions.filter((p) => p.market === 'US'),
    [positions],
  );
  const krMetricsAll = useMemo(
    () =>
      buildPositionMetrics(allKrPositions, {
        krSellCommissionRate,
      }),
    [allKrPositions, krSellCommissionRate],
  );
  const usMetricsAll = useMemo(
    () => buildPositionMetrics(allUsPositions),
    [allUsPositions],
  );
  const krSummaryAll = useMemo(
    () =>
      allKrPositions.length === 0
        ? null
        : buildPortfolioSummary(allKrPositions, krMetricsAll),
    [allKrPositions, krMetricsAll],
  );
  const usSummaryAll = useMemo(
    () =>
      allUsPositions.length === 0
        ? null
        : buildPortfolioSummary(allUsPositions, usMetricsAll),
    [allUsPositions, usMetricsAll],
  );

  const marketSplitWeights = useMemo(() => {
    const total = metrics.reduce((s, m) => s + m.market_value, 0);
    let kr = 0;
    let us = 0;
    visiblePositions.forEach((p, i) => {
      const mv = metrics[i]?.market_value ?? 0;
      if (p.market === 'KR') kr += mv;
      else us += mv;
    });
    return {
      KR: total > 0 ? (kr / total) * 100 : 0,
      US: total > 0 ? (us / total) * 100 : 0,
    } as const;
  }, [visiblePositions, metrics]);

  const detailPosition = detailId
    ? (positions.find((p) => p.id === detailId) ?? null)
    : null;
  const metricById = useMemo(
    () => new Map(metrics.map((m) => [m.positionId, m])),
    [metrics],
  );
  const detailMetric = detailPosition
    ? metricById.get(detailPosition.id) ?? null
    : null;
  const detailTrades = useMemo(
    () =>
      detailPosition
        ? trades.filter(
            (t) =>
              t.ticker === detailPosition.ticker &&
              t.market === detailPosition.market,
          )
        : [],
    [detailPosition, trades],
  );
  const detailTodos = useMemo(
    () =>
      detailPosition
        ? todos.filter(
            (x) =>
              x.ticker === detailPosition.ticker &&
              x.market === detailPosition.market,
          )
        : [],
    [detailPosition, todos],
  );
  const detailNoteKey = detailPosition
    ? `${detailPosition.market}:${detailPosition.ticker}`
    : '';

  const heldPositionIdByTicker = useMemo(() => {
    const map: Record<string, string> = {};
    for (const position of positions) {
      if (position.market !== 'KR' || position.quantity <= 0) continue;
      const ticker = normalizeKrTicker(position.ticker);
      if (ticker) map[ticker] = position.id;
    }
    return map;
  }, [positions]);

  const handleAddWatch = useCallback(
    (ticker: string, name: string) => {
      const result = addWatchItem(watchItems, { ticker, name });
      if (result.error) return result.error;
      setWatchItems(result.items);
      const code = normalizeKrTicker(ticker);
      if (code) void refreshKrQuotes({ silent: true, extraTickers: [code] });
      return null;
    },
    [refreshKrQuotes, watchItems],
  );

  const handleWatchAlert = useCallback((id: string, alert: WatchPriceAlert | null) => {
    setWatchItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        if (!alert) {
          const next = { ...item };
          delete next.alert;
          return next;
        }
        return { ...item, alert };
      }),
    );
  }, []);

  const unifiedCurrency = useMemo(
    () => getUnifiedPortfolioCurrency(visiblePositions),
    [visiblePositions],
  );

  const unifiedCurrencyAll = useMemo(
    () => getUnifiedPortfolioCurrency(positions),
    [positions],
  );

  const showMixedBanner =
    marketTab === 'all' &&
    unifiedCurrency === null &&
    visiblePositions.length > 0;

  const showSplitSummary =
    marketTab === 'all' &&
    positions.length > 0 &&
    unifiedCurrencyAll === null;

  useEffect(() => {
    if (!enabledTabs.includes(marketTab)) {
      setMarketTab(enabledTabs[0]);
    }
  }, [marketTab, enabledTabs]);

  const assetTabs = (
    <div
      role="tablist"
      aria-label="종목 목록"
      className="inline-flex w-fit max-w-full shrink-0 gap-1 self-start rounded-full border border-border bg-background/70 p-1"
    >
      <button
        type="button"
        role="tab"
        aria-selected={assetView === 'holdings'}
        onClick={() => setAssetView('holdings')}
        className={`shrink-0 rounded-full px-3 py-1.5 text-[13px] font-medium ${
          assetView === 'holdings' ? 'bg-accent text-white' : 'text-textMuted'
        }`}
      >
        보유종목
        <span className="ml-1.5 tabular-nums opacity-80">({visiblePositions.length})</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={assetView === 'watch'}
        onClick={() => setAssetView('watch')}
        className={`shrink-0 rounded-full px-3 py-1.5 text-[13px] font-medium ${
          assetView === 'watch' ? 'bg-accent text-white' : 'text-textMuted'
        }`}
      >
        관심종목
        <span className="ml-1.5 tabular-nums opacity-80">({watchItems.length})</span>
      </button>
    </div>
  );

  return (
    <div className="min-h-screen min-h-[100dvh] bg-background">
      <div
        className={
          appLocked
            ? 'pointer-events-none select-none blur-[2px]'
            : undefined
        }
      >
      <header className="border-b border-border/70 bg-surface/80 px-4 pb-2.5 pt-[max(0.875rem,env(safe-area-inset-top,0px))] backdrop-blur sm:px-6 md:pb-1.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-lg font-semibold tracking-tight text-textMain">
            TraderOS — Portfolio Visual
          </h1>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <AlertBell
              reached={bellAlerts}
              recent={alertInbox}
              onOpenItem={handleOpenBellItem}
              onMarkRead={() => setAlertInbox((prev) => markAlertEventsRead(prev))}
            />
            {user ? (
              <p className="max-w-[16rem] truncate text-[12px] text-textMuted">
                {user.email ?? user.displayName ?? '로그인됨'}
              </p>
            ) : null}
            <div
              role="tablist"
              aria-label="거래 시장"
              className="hidden items-center gap-1 rounded-full border border-border bg-background/70 p-1 md:inline-flex"
            >
              <button
                type="button"
                role="tab"
                aria-selected={marketTab === 'KR'}
                onClick={() => setMarketTab('KR')}
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  marketTab === 'KR'
                    ? 'bg-accent text-white'
                    : 'text-textMuted hover:bg-white/5 hover:text-textMain'
                }`}
              >
                한국장
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={marketTab === 'US'}
                disabled={!enabledTabs.includes('US')}
                onClick={() => setMarketTab('US')}
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  marketTab === 'US'
                    ? 'bg-accent text-white'
                    : 'text-textMuted hover:bg-white/5 hover:text-textMain'
                } disabled:cursor-not-allowed disabled:opacity-45`}
                title={
                  enabledTabs.includes('US') ? '미국장 보기' : '아직 미국장 환경은 준비되지 않았습니다.'
                }
              >
                미국장
              </button>
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="hidden min-h-[44px] min-w-[44px] rounded-md border border-border px-3 py-2 text-sm font-medium text-textMuted hover:bg-white/5 hover:text-textMain md:inline-flex md:min-h-0 md:min-w-0"
            >
              설정
            </button>
          </div>
        </div>
      </header>
      {!networkOnline ? (
        <div
          role="status"
          className="border-b border-warning/45 bg-warning/15 px-4 py-2.5 text-center text-[12px] leading-snug text-warning sm:px-6"
        >
          오프라인입니다. 시세 갱신·KRX 동기화·클라우드 저장은 연결 후 다시 시도해
          주세요. 이 기기의 편집은 로컬에만 반영됩니다.
        </div>
      ) : null}
      <main
        className={`mx-auto flex max-w-7xl flex-col gap-3 px-0 py-3 md:px-4 md:pt-0 lg:px-6 ${
          marketTab === 'US'
            ? 'pb-24 md:pb-6'
            : 'pb-32 md:pb-12'
        }`}
      >
        <div className="md:hidden">
          <MarketTabs
            value={marketTab}
            onChange={setMarketTab}
            counts={marketCounts}
            enabledTabs={enabledTabs}
          />
        </div>

        {persistenceWarning ? (
          <div
            role="alert"
            className="rounded-lg border border-warning/50 bg-warning/15 px-3 py-2.5 text-[12px] leading-snug text-warning"
          >
            {persistenceWarning}
          </div>
        ) : null}

        <div className={mobileHomeTab === 'portfolio' ? 'md:block' : 'hidden md:block'}>
          <div className="space-y-3 md:space-y-2">
          {visiblePositions.length > 0 ? (
            <>
              {showMixedBanner && <MixedCurrencyBanner />}
              {showSplitSummary ? (
                <MarketPairSummaryCards
                  krSummary={krSummaryAll}
                  usSummary={usSummaryAll}
                  krFootnote={krPnlCostFootnote}
                />
              ) : (
                <SummaryCards
                  summary={summary}
                  quoteDisclaimer={krQuoteDisclaimer}
                />
              )}
            </>
          ) : null}
          {assetView === 'watch' ? (
            <section className="rounded-lg border border-border bg-surface p-3 md:rounded-none md:border-x-0 md:border-y md:bg-transparent md:px-0 md:py-2">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                {assetTabs}
                {lastKrQuoteBulkAt ? (
                  <p className="shrink-0 text-[11px] tabular-nums text-textMuted/90 sm:pt-0.5 sm:text-right">
                    시세 갱신 {formatQuoteUpdatedLabel(lastKrQuoteBulkAt)}
                  </p>
                ) : null}
              </div>
              <div className="mt-2 md:hidden">
                <WatchlistPanel
                  bare
                  presentation="mobile"
                  items={watchItems}
                  quotes={quotes}
                  krPrevCloseByTicker={krPrevCloseByTicker}
                  heldPositionIdByTicker={heldPositionIdByTicker}
                  onAdd={handleAddWatch}
                  onRemove={(id) => setWatchItems((prev) => prev.filter((item) => item.id !== id))}
                  onMemo={(id, memo) =>
                    setWatchItems((prev) =>
                      prev.map((item) => (item.id === id ? { ...item, memo: memo.slice(0, 80) } : item)),
                    )
                  }
                  onAlert={handleWatchAlert}
                  onOpenHolding={setDetailId}
                  onAddHolding={(ticker, name) => {
                    setHoldingSeed({ ticker, name });
                    setAddHoldingOpen(true);
                  }}
                />
              </div>
              <div className="mt-2 hidden md:block">
                <WatchlistPanel
                  bare
                  presentation="desktop"
                  items={watchItems}
                  quotes={quotes}
                  krPrevCloseByTicker={krPrevCloseByTicker}
                  heldPositionIdByTicker={heldPositionIdByTicker}
                  onAdd={handleAddWatch}
                  onRemove={(id) => setWatchItems((prev) => prev.filter((item) => item.id !== id))}
                  onMemo={(id, memo) =>
                    setWatchItems((prev) =>
                      prev.map((item) => (item.id === id ? { ...item, memo: memo.slice(0, 80) } : item)),
                    )
                  }
                  onAlert={handleWatchAlert}
                  onOpenHolding={setDetailId}
                  onAddHolding={(ticker, name) => {
                    setHoldingSeed({ ticker, name });
                    setAddHoldingOpen(true);
                  }}
                />
              </div>
            </section>
          ) : visiblePositions.length === 0 ? (
            <div className="space-y-3">
            <div className="px-4 md:px-0">{assetTabs}</div>
            <div className="rounded-lg border border-border bg-surface px-4 py-12 text-center">
              <p className="text-sm text-textMuted">
                {marketTab === 'all'
                  ? '보유 종목이 없습니다. 매매일지에서 거래를 추가하세요.'
                  : marketTab === 'KR'
                    ? '한국장에 해당하는 종목이 없습니다.'
                    : '미국장에 해당하는 종목이 없습니다.'}
              </p>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => setAddHoldingOpen(true)}
                  className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                >
                  + 보유종목 추가
                </button>
              </div>
            </div>
            </div>
          ) : (
            <HoldingsTable
                heading={assetTabs}
                positions={visiblePositions}
                metrics={metrics}
                summary={summary}
                filterText={filterText}
                onFilterChange={setFilterText}
                onOpenDetail={setDetailId}
                onOpenAddHolding={() => setAddHoldingOpen(true)}
                onUploadCsv={handleUploadCsv}
                krQuoteRefreshing={krQuoteRefreshing}
                onRefreshKrQuotes={() => void refreshKrQuotes()}
                lastKrQuoteBulkAt={lastKrQuoteBulkAt}
                krDayOpenByTicker={krDayOpenByTicker}
                krPrevCloseByTicker={krPrevCloseByTicker}
                krPriceStatusByTicker={krPriceStatusByTicker}
                pendingTodoCountByPositionId={pendingTodoCountByPositionId}
                reachedTodoCountByPositionId={reachedTodoCountByPositionId}
                availableQuantityByPositionId={availableQuantityByPositionId}
                sortKey={holdingSortKey}
                sortDir={holdingSortDir}
                onSort={handleHoldingSort}
              />
          )}
          </div>
        </div>

        <div className={mobileHomeTab === 'journal' ? 'space-y-3 md:block' : 'hidden space-y-3 md:block'}>
          {marketTab !== 'all' ? (
            <MarketTodoList
              market={marketTab}
              items={visibleTodos}
              quotes={quotes}
              ledger={ledger}
              trades={trades}
              onCreateTrade={handleCreateTradeFromTodo}
              onAdd={(payload) =>
                applyLocalTodoChange((prev) => [
                  ...prev,
                  {
                    id: `todo-${Date.now()}`,
                    done: false,
                    createdAt: new Date().toISOString(),
                    ...payload,
                  },
                ])
              }
              onToggleDone={(id) =>
                applyLocalTodoChange((prev) =>
                  prev.map((x) => (x.id === id ? { ...x, done: !x.done } : x)),
                )
              }
              onDelete={(id) =>
                handleDeleteTodo(id)
              }
              onUpdate={(id, updates) =>
                applyLocalTodoChange((prev) =>
                  prev.map((x) => (x.id === id ? { ...x, ...updates } : x)),
                )
              }
              onOpenHoldingDetail={handleOpenHoldingFromTodo}
            />
          ) : null}
          <RealizedPnlPanel
            trades={visibleTrades}
            krSellCommissionRate={krSellCommissionRate}
          />
          <TradeJournal
            trades={visibleTrades}
            ledger={ledger}
            quotes={quotes}
            onOpenAddTrade={handleOpenAddTrade}
            onEditTrade={handleOpenEditTrade}
            onDeleteTrade={handleDeleteTrade}
            onMarkTradeFilled={handleMarkTradeFilled}
            krSellCommissionRate={krSellCommissionRate}
          />

          <Suspense
            fallback={
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                <ChartSkeleton label="종목 비중 차트 불러오는 중…" />
                <ChartSkeleton label="실현손익 차트 불러오는 중…" />
              </div>
            }
          >
            <div className="space-y-3">
              <div className="md:hidden">
                <button
                  type="button"
                  onClick={() => setMobileChartsOpen((prev) => !prev)}
                  className="w-full rounded-lg border border-border/60 bg-surface/55 px-3 py-2 text-left text-[13px] font-medium text-textMain"
                >
                  {mobileChartsOpen ? '차트 접기' : '차트 보기'}
                </button>
              </div>
              <div className={mobileChartsOpen ? 'space-y-3' : 'hidden space-y-3 md:block'}>
                {marketTab === 'all' ? (
                  <MarketSplitCard weights={marketSplitWeights} />
                ) : null}
                <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                  <StockBarChart
                    data={topStocks}
                    currency={summary.currency}
                  />
                  <RealizedDailyBarChart
                    trades={visibleTrades}
                    krSellCommissionRate={krSellCommissionRate}
                    marketTab={marketTab}
                  />
                </div>
              </div>
            </div>
          </Suspense>
        </div>

        <div className={mobileHomeTab === 'settings' ? 'space-y-6 md:hidden' : 'hidden'}>
          <section className="rounded-lg border border-border/70 bg-surface p-4">
            <h2 className="text-sm font-semibold text-textMain">앱 설정</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-textMuted">
              테마, 잠금, 동기화, 백업 관리
            </p>
            <div className="mt-2.5 rounded-md border border-border/50 bg-background/40 px-3 py-2 text-[12px] text-textMuted">
              계정: {user?.email ?? user?.displayName ?? '로그인 안 됨'}
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="mt-2.5 w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white hover:opacity-90"
            >
              상세 설정 열기
            </button>
          </section>
        </div>
      </main>
      <div
        className={`fixed inset-x-0 bottom-0 z-40 border-t border-border/70 bg-background/96 backdrop-blur ${
          marketTab === 'US' ? 'md:hidden' : ''
        }`}
      >
        {marketTab !== 'US' ? (
          <div className="mx-auto max-w-7xl px-3 pt-1.5 md:px-4 md:py-2 lg:px-6">
            <KrIndexBar />
          </div>
        ) : null}
      <nav className="px-2 pb-[max(0.625rem,env(safe-area-inset-bottom,0px))] pt-1.5 md:hidden">
        <div className="mx-auto flex max-w-7xl items-center gap-1 rounded-2xl bg-surface/72 p-1 shadow-[0_-8px_24px_rgba(0,0,0,0.18)]">
          <MobileBottomTabButton
            label="자산"
            hint="요약·보유"
            active={mobileHomeTab === 'portfolio'}
            onClick={() => setMobileHomeTab('portfolio')}
          />
          <MobileBottomTabButton
            label="기록"
            hint="To-do·일지"
            active={mobileHomeTab === 'journal'}
            badgeCount={reachedTodoBadgeCount}
            onClick={() => setMobileHomeTab('journal')}
          />
          <MobileBottomTabButton
            label="설정"
            hint="동기화·테마"
            active={mobileHomeTab === 'settings'}
            onClick={() => setMobileHomeTab('settings')}
          />
        </div>
      </nav>
      </div>
      <input
        ref={importFileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-hidden
        onChange={(e) => {
          handleImportPortfolioFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <AppSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onConfirmResetSample={handleResetData}
        onSyncKrxSectors={handleSyncKrxSectors}
        krxSectorSyncing={krxSectorSyncing}
        onConfirmClearHoldings={handleClearHoldings}
        firebaseCloudEnabled={firebaseConfigured}
        cloudAuthReady={authReady}
        cloudUserEmail={user?.email ?? user?.displayName ?? null}
        cloudBusy={cloudBusy}
        cloudSessionReady={cloudSessionReady}
        cloudError={cloudError}
        networkOnline={networkOnline}
        onCloudSignIn={handleCloudSignIn}
        onCloudSignOut={handleCloudSignOut}
        onCloudPushNow={handleCloudPushNow}
        onExportPortfolio={handleExportPortfolio}
        onImportPortfolioPick={() => importFileRef.current?.click()}
        recoveryBusy={recoveryBusy}
        snapshotItems={snapshotItems}
        deletedTradeItems={deletedTradeItems}
        deletedTodoItems={deletedTodoItems}
        onRestoreSnapshot={handleRestoreSnapshot}
        onRestoreDeletedTrade={handleRestoreDeletedTrade}
        onRestoreDeletedTodo={handleRestoreDeletedTodo}
        onOpenTutorial={() => {
          markOnboardingDone(false);
          setSettingsOpen(false);
          setOnboardingOpen(true);
        }}
        themeMode={themeMode}
        onThemeModeChange={setThemeMode}
        appLockEnabled={appLockEnabled}
        onSetAppPin={handleSetAppPin}
        onDisableAppPin={handleDisableAppPin}
        onLockNow={handleLockNow}
        notificationPermission={notificationPermission}
        todoAlertsEnabled={todoAlertsEnabled}
        todoNearAlertsEnabled={todoNearAlertsEnabled}
        watchAlertsEnabled={watchAlertsEnabled}
        notificationError={notificationError}
        onToggleTodoAlerts={handleToggleTodoAlerts}
        onToggleTodoNearAlerts={setTodoNearAlertsEnabled}
        onToggleWatchAlerts={handleToggleWatchAlerts}
        krSellCommissionRate={krSellCommissionRate}
        onKrSellCommissionRateChange={setKrSellCommissionRate}
        krPreferExtendedQuote={krPreferExtendedQuote}
        onKrPreferExtendedQuoteChange={setKrPreferExtendedQuote}
      />
      <AddTradeModal
        open={addTradeOpen}
        contextMarket={marketTab === 'KR' ? 'KR' : undefined}
        initialTrade={tradeToEdit}
          initialDraft={tradeDraft}
        onClose={handleCloseAddTradeModal}
        onAdd={handleAddTrade}
        onUpdate={handleUpdateTrade}
        getAvailableQuantity={getAvailableQuantity}
      />
      <AddHoldingModal
        open={addHoldingOpen}
        market={marketTab === 'all' ? 'KR' : marketTab}
        seed={holdingSeed}
        onClose={() => {
          setAddHoldingOpen(false);
          setHoldingSeed(null);
        }}
        onAdd={handleAddHolding}
      />
      <PositionDetailModal
        position={detailPosition}
        metric={detailMetric}
        trades={detailTrades}
        todos={detailTodos}
        note={detailNoteKey ? notes[detailNoteKey] ?? '' : ''}
        prevClose={
          detailPosition?.market === 'KR'
            ? krPrevCloseByTicker[detailPosition.ticker]
            : undefined
        }
        onSaveNote={(next) => {
          if (!detailNoteKey) return;
          notesDirtyRef.current = true;
          setNotes((prev) => ({ ...prev, [detailNoteKey]: next }));
        }}
        onAddTodo={(payload) =>
          applyLocalTodoChange((prev) => [
            ...prev,
            {
              id: `todo-${Date.now()}`,
              done: false,
              createdAt: new Date().toISOString(),
              ...payload,
            },
          ])
        }
        onClose={() => setDetailId(null)}
        onAdjustPosition={
          detailPosition
            ? (qty, avg) =>
                handleAdjustPosition(detailPosition.ticker, qty, avg, {
                  name: detailPosition.name,
                  sector: detailPosition.sector,
                  market: detailPosition.market,
                  currency: detailPosition.currency,
                })
            : undefined
        }
        onMarkTradeFilled={handleMarkTradeFilled}
        krSellCommissionRate={krSellCommissionRate}
      />
      {onboardingOpen && !appLocked ? (
        <div className="fixed inset-0 z-[190] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-lg border border-border bg-surface p-5 shadow-2xl">
            <h2 className="text-base font-semibold text-textMain">처음 사용 가이드</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-textMuted">
              30초만 보면 바로 쓸 수 있어요.
            </p>
            <ol className="mt-4 space-y-2 text-[13px] text-textMain">
              <li>1) 「+ 보유종목」으로 현재 보유를 먼저 입력하세요.</li>
              <li>2) 「시세 갱신」으로 현재가/당일 시가를 동기화하세요.</li>
              <li>3) 하단 To-do에서 매수/매도 계획을 기록하세요.</li>
              <li>4) 설정의 「백업 파일 보내기」로 정기 백업하세요.</li>
            </ol>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => closeOnboarding(false)}
                className="rounded-md border border-border px-3 py-2 text-sm text-textMain hover:bg-white/5"
              >
                나중에
              </button>
              <button
                type="button"
                onClick={() => closeOnboarding(true)}
                className="rounded-md border border-border px-3 py-2 text-sm text-textMain hover:bg-white/5"
              >
                다시 보지 않기
              </button>
              <button
                type="button"
                onClick={() => closeOnboarding(true)}
                className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-white hover:opacity-90"
              >
                시작하기
              </button>
            </div>
          </div>
        </div>
      ) : null}
      </div>
      {appLocked ? (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-lg border border-border bg-surface p-5 shadow-2xl">
            <h2 className="text-base font-semibold text-textMain">앱 잠금</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-textMuted">
              이 기기의 개인정보 보호를 위해 PIN을 입력해 잠금을 해제하세요.
            </p>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void handleUnlockApp();
              }}
            >
              <input
                value={unlockPin}
                onChange={(e) => {
                  setUnlockPin(e.target.value);
                  if (unlockError) setUnlockError(null);
                }}
                disabled={unlockBusy || unlockBlockedSec > 0}
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                placeholder="PIN 4자리"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-textMain outline-none focus:border-accent"
              />
              {unlockError ? (
                <p className="text-[12px] text-negative">{unlockError}</p>
              ) : null}
              {unlockBlockedSec > 0 ? (
                <p className="text-[12px] text-warning">
                  잠금 해제 시도 제한 중: {unlockBlockedSec}초 후 다시 시도
                </p>
              ) : null}
              <button
                type="submit"
                disabled={unlockBusy || unlockBlockedSec > 0}
                className="w-full rounded-md bg-accent px-3 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {unlockBusy ? '확인 중…' : '잠금 해제'}
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
