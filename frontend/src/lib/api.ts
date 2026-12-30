import { idbDeleteByPrefix, idbGet, idbSet } from "./idb-cache";

export interface HealthResponse {
  status: string;
  app: string;
  version: string;
  timezone: string;
  ist_now: string;
  current_fy: string;
  db_dialect: string;
  sqlite_journal_mode: string | null;
}

export interface Holder {
  id: number;
  name: string;
  pan: string;
  dob: string | null;
  is_senior_citizen: boolean;
  holder_type?: "INDIVIDUAL" | "SENIOR_CITIZEN" | "SUPER_SENIOR" | "HUF";
  default_tax_regime: "OLD" | "NEW";
  is_custom_name?: boolean;
}

export type TaxClassification = "EQUITY_65" | "DEBT_SPECIFIED" | "NON_DEBT_24M";

export interface AssetItem {
  id: number;
  asset_class: "MF" | "NPS" | "GOLD_ETF" | "SGB" | "PHYSICAL_GOLD" | "EQUITY" | "BENCHMARK";
  symbol_or_amfi_code: string;
  isin: string | null;
  name: string;
  amc_or_issuer: string | null;
  equity_pct: number;
  debt_pct: number;
  gold_pct: number;
  tax_classification?: TaxClassification | null;
  is_custom_allocation?: boolean;
  metadata_json: Record<string, unknown> | null;
}

export interface TransactionItem {
  id: number;
  holder_id: number;
  holder_name: string;
  holder_pan: string;
  asset_id: number;
  asset_name: string;
  asset_class: string;
  folio_or_ref: string;
  date: string;
  type: string;
  units: number;
  nav_or_price: number;
  amount: number;
  charges: number;
  nominee_name: string | null;
  notes: string | null;
  source: string;
}

export interface CasTypeRule {
  id: number;
  cas_type: string;
  sign_rule: "INVERT_SIGN" | "KEEP_AS_IS" | "CONSIDER_ZERO";
  internal_type: string;
  description: string | null;
  is_active: boolean;
}

export interface DashboardSummary {
  kpis: {
    total_net_worth: number;
    net_worth_1d_change?: number;
    net_worth_1d_change_pct?: number | null;
    total_assets: number;
    total_liabilities: number;
    invested_value: number;
    current_value: number;
    current_value_1d_change?: number;
    current_value_1d_change_pct?: number | null;
    unrealized_gain: number;
    current_xirr_pct: number | null;
    current_xirr_1d_change_pct?: number | null;
    all_time_xirr_pct: number | null;
    all_time_xirr_1d_change_pct?: number | null;
    all_time_absolute_return: number;
    emergency_fund_runway_months: number;
    liquid_cushion?: number;
    effective_monthly_burn?: number;
    monthly_living_expenses?: number;
    monthly_loan_emi?: number;
    monthly_insurance_burn?: number;
  };
  fi_readiness?: {
    swr_pct: number;
    annual_burn: number;
    fi_target_corpus: number;
    current_net_worth: number;
    fi_progress_pct: number;
  };
  risk_audit?: {
    amc_concentration: Array<{ amc: string; value: number; share_pct: number }>;
    regular_plan_funds: Array<{ asset_id: number; name: string; value: number; est_annual_drag_inr: number }>;
    regular_plan_annual_drag_inr: number;
  };
  family_summary: Array<{
    holder_id: number;
    name: string;
    pan: string;
    invested: number;
    unrealized_gain: number;
    current_value: number;
    bank_balance?: number;
    fd_ppf?: number;
    liabilities: number;
    net_worth: number;
    current_xirr_pct: number | null;
    all_time_xirr_pct: number | null;
    all_time_return: number;
    equity_pct: number;
    debt_pct: number;
    gold_pct: number;
  }>;
  allocation: Array<{
    bucket: string;
    current_value: number;
    current_pct: number;
    target_pct: number;
    target_value: number;
    delta_inr: number;
    sip_routing_pct?: number;
  }>;
  category_breakdown?: Array<{
    key: string;
    label: string;
    value: number;
    pct: number;
    href: string;
    is_liability: boolean;
  }>;
  timeline: Array<{
    date: string;
    equity: number;
    debt: number;
    bank_cash?: number;
    fd_ppf?: number;
    nps: number;
    gold: number;
    liabilities?: number;
    invested: number;
    net_worth: number;
  }>;
  timeline_stats?: {
    timeframe: string;
    start_date: string | null;
    end_date: string | null;
    start_net_worth: number;
    end_net_worth: number;
    net_worth_change: number;
    net_worth_change_pct: number | null;
    window_xirr_pct: number | null;
    days: number;
  };
}

export interface MfHolding {
  holder_id: number;
  holder_name: string;
  holder_pan: string;
  asset_id: number;
  asset_class?: string;
  amfi_code: string;
  scheme_name: string;
  amc: string | null;
  folio: string;
  last_txn_date: string;
  units: number;
  latest_nav: number;
  latest_nav_date: string | null;
  invested_amount: number;
  current_value: number;
  unrealized_gain: number;
  realized_gain: number;
  absolute_return_pct?: number;
  xirr_pct: number | null;
  all_time_xirr_pct: number | null;
  is_short_duration?: boolean;
  equity_pct: number;
  debt_pct: number;
  gold_pct: number;
  tax_classification?: TaxClassification | null;
  is_custom_allocation?: boolean;
  is_exited: boolean;
}

export interface MfSchemeGroup {
  asset_id: number;
  asset_class?: string;
  amfi_code: string;
  scheme_name: string;
  amc: string | null;
  is_exited: boolean;
  folio_count: number;
  holder_count: number;
  last_txn_date: string;
  units: number;
  latest_nav: number;
  latest_nav_date: string | null;
  invested_amount: number;
  current_value: number;
  unrealized_gain: number;
  realized_gain: number;
  absolute_return_pct: number;
  xirr_pct: number | null;
  all_time_xirr_pct: number | null;
  is_short_duration?: boolean;
  portfolio_weight_pct?: number;
  equity_pct: number;
  debt_pct: number;
  gold_pct: number;
  tax_classification?: TaxClassification | null;
  is_custom_allocation?: boolean;
  folios: MfHolding[];
}

export interface MfHoldingsSummary {
  total_invested: number;
  total_current_value: number;
  unrealized_gain: number;
  realized_gain: number;
  current_xirr_pct: number | null;
  all_time_xirr_pct: number | null;
  value_1d_change: number;
  value_1d_change_pct: number | null;
}

export interface MfTimelinePoint {
  date: string;
  invested: number;
  current_value: number;
}

export interface MfTimelineStats {
  timeframe: string;
  start_date: string | null;
  end_date: string | null;
  value_change: number;
  value_change_pct: number | null;
  window_xirr_pct: number | null;
}

export interface MfHoldingsResponse {
  holdings: MfHolding[];
  scheme_groups?: MfSchemeGroup[];
  summary?: MfHoldingsSummary;
  timeline?: MfTimelinePoint[];
  timeline_stats?: MfTimelineStats;
}

export interface MfDeepDive {
  asset: {
    id: number;
    name: string;
    amfi_code: string;
    amc: string | null;
    latest_nav: number;
    equity_pct?: number;
    debt_pct?: number;
    gold_pct?: number;
    tax_classification?: TaxClassification | null;
    is_custom_allocation?: boolean;
    asset_class?: string;
    is_non_debt_fof?: boolean;
    is_idcw?: boolean;
    growth_counterpart?: {
      amfi_code: string;
      name: string;
      source: "AMFI_GROWTH" | "DIVIDEND_ADJUSTED";
    } | null;
  };
  benchmark?: {
    symbol: string;
    name: string;
    has_prices: boolean;
  };
  first_txn_date?: string | null;
  lots: Array<{
    holder_id: number;
    holder_name?: string;
    folio: string;
    purchase_date: string;
    original_units: number;
    remaining_units: number;
    cost_per_unit: number;
    cost_basis: number;
    current_value: number;
    unrealized_gain: number;
    holding_days: number;
    is_ltcg_eligible: boolean;
    ltcg_eligibility_date: string | null;
  }>;
  series: Array<{
    date: string;
    cost_basis: number;
    market_value: number;
    nav: number;
  }>;
  nav_benchmark_series?: Array<{
    date: string;
    nav: number;
    non_idcw_nav?: number | null;
    benchmark_price: number | null;
  }>;
  markers: Array<{
    date: string;
    type: string;
    amount: number;
    units: number;
    nav: number;
  }>;
  cash_flows?: Array<{
    date: string;
    amount: number;
  }>;
  pme: {
    benchmark_symbol: string;
    benchmark_name: string;
    scheme_value: number;
    benchmark_value: number;
    scheme_xirr_pct: number | null;
    benchmark_xirr_pct: number | null;
    alpha_pct: number | null;
  } | null;
}

export interface LtcgHarvestingData {
  fy: string;
  exemption_limit: number;
  per_pan_exemption_limit?: number;
  realized_ltcg_in_fy: number;
  remaining_exemption: number;
  total_eligible_ltcg: number;
  holder_summaries?: Array<{
    holder_id: number;
    holder_name: string;
    exemption_limit: number;
    realized_ltcg_in_fy: number;
    realized_ltcl_in_fy: number;
    realized_stcl_in_fy: number;
    remaining_exemption: number;
  }>;
  eligible_lots: Array<{
    holder_id: number;
    holder_name: string;
    asset_id: number;
    scheme_name: string;
    folio: string;
    purchase_date: string;
    ltcg_eligibility_date: string;
    units: number;
    cost_per_unit: number;
    latest_nav: number;
    cost_basis: number;
    current_value: number;
    unrealized_ltcg: number;
    holding_days: number;
    is_elss?: boolean;
    is_elss_locked?: boolean;
    elss_unlock_date?: string | null;
    exit_load_warning?: boolean;
  }>;
  upcoming_ltcg_lots: Array<{
    holder_id: number;
    holder_name: string;
    asset_id: number;
    scheme_name: string;
    folio: string;
    purchase_date: string;
    ltcg_eligibility_date: string;
    units: number;
    unrealized_ltcg: number;
    days_until_ltcg: number;
  }>;
  harvest_suggestions: Array<{
    holder_id?: number;
    holder_name: string;
    scheme_name: string;
    folio: string;
    purchase_date: string;
    units_to_redeem: number;
    redeem_amount: number;
    harvested_ltcg: number;
    exit_load_warning?: boolean;
  }>;
}

export interface GoldSummary {
  timeframe?: string;
  ibja_999_price: number;
  ibja_999_date: string | null;
  ibja_history_start?: string | null;
  ibja_history_count?: number;
  ibja_history_series?: Array<{ date: string; price: number }>;
  ibja_window_return_pct?: number | null;
  ibja_window_cagr_pct?: number | null;
  gold_portfolio_series?: Array<{ date: string; invested: number; current_value: number }>;
  total_24k_grams: number;
  total_invested_inr?: number;
  total_value_inr: number;
  value_1d_change?: number;
  value_1d_change_pct?: number | null;
  total_gain_inr?: number;
  total_return_pct?: number | null;
  combined_xirr_pct?: number | null;
  sgb_xirr_pct?: number | null;
  physical_xirr_pct?: number | null;
  etf_xirr_pct?: number | null;
  portfolio_window_xirr_pct?: number | null;
  portfolio_window_return_pct?: number | null;
  sgb_tranches: Array<{
    tx_id: number;
    holder_id?: number;
    holder_name: string;
    asset_id: number;
    folio?: string;
    name: string;
    symbol: string;
    issue_date: string;
    purchase_date: string;
    grams: number;
    issue_price: number;
    purchase_price: number;
    issue_value?: number;
    coupon_rate_pct?: number;
    annual_interest?: number;
    first_interest?: number;
    ibja_999_price: number;
    invested_amount: number;
    current_value: number;
    capital_gain: number;
    interest_received: number;
    true_xirr_pct: number | null;
    premature_redemption_start: string;
    maturity_date: string;
    is_premature_eligible: boolean;
    interest_freq: string;
  }>;
  physical_gold: Array<{
    tx_id: number;
    holder_id?: number;
    holder_name: string;
    asset_id: number;
    symbol?: string;
    folio?: string;
    name: string;
    purity: string;
    purity_karat?: number;
    grams: number;
    equivalent_24k_grams: number;
    purchase_date: string;
    unit_price?: number;
    purchase_cost: number;
    making_charges: number;
    total_outlay: number;
    melt_value: number;
    net_gain: number;
    xirr_pct?: number | null;
    locker_location: string;
  }>;
  gold_etfs: Array<{
    tx_id?: number;
    holder_id?: number;
    holder_name: string;
    asset_id: number;
    folio?: string;
    symbol: string;
    name: string;
    purchase_date?: string;
    unit_price?: number;
    charges?: number;
    tx_count?: number;
    units: number;
    estimated_grams: number;
    latest_price: number;
    invested_amount: number;
    current_value: number;
    unrealized_gain: number;
    xirr_pct: number | null;
  }>;
}

export interface SyncStatusResponse {
  schedule: string;
  sources: Array<{
    source: string;
    status: string;
    assets_updated: number;
    prices_inserted: number;
    error_message: string | null;
    started_at: string;
    finished_at: string | null;
  }>;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "/api";

const _API_GET_CACHE = new Map<string, { data: unknown; etag?: string; expiresAt: number }>();
const _API_INFLIGHT_GETS = new Map<string, Promise<unknown>>();
const _MAX_CLIENT_CACHE_ENTRIES = 120;
let _API_CACHE_EPOCH = 0;
let _ACTIVE_CACHE_USER_ID: number | null = null;

export function setApiCacheUser(userId: number | null): void {
  if (_ACTIVE_CACHE_USER_ID === userId) return;
  _ACTIVE_CACHE_USER_ID = userId;
  _API_CACHE_EPOCH += 1;
  _API_GET_CACHE.clear();
  _API_INFLIGHT_GETS.clear();
}

let _CACHE_SYNC_CHANNEL: BroadcastChannel | null = null;
if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
  try {
    _CACHE_SYNC_CHANNEL = new BroadcastChannel("koshx_cache_sync");
    _CACHE_SYNC_CHANNEL.onmessage = (ev: MessageEvent<{ type?: string; userId?: number | null; prefix?: string }>) => {
      const msg = ev.data;
      if (!msg || msg.type !== "INVALIDATE") return;
      if (msg.userId !== _ACTIVE_CACHE_USER_ID) return;
      _API_CACHE_EPOCH += 1;
      if (!msg.prefix) {
        _API_GET_CACHE.clear();
        _API_INFLIGHT_GETS.clear();
      } else {
        for (const key of _API_GET_CACHE.keys()) {
          if (key.startsWith(msg.prefix)) _API_GET_CACHE.delete(key);
        }
        for (const key of _API_INFLIGHT_GETS.keys()) {
          if (key.startsWith(msg.prefix)) _API_INFLIGHT_GETS.delete(key);
        }
      }
    };
  } catch {
    _CACHE_SYNC_CHANNEL = null;
  }
}

export function clearSwUserCaches(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage({ type: "CLEAR_USER_CACHES" });
  } catch {
    // ignore SW messaging failures
  }
}

export async function clearApiClientCacheAsync(prefix?: string): Promise<void> {
  _API_CACHE_EPOCH += 1;
  if (!prefix) {
    _API_GET_CACHE.clear();
    _API_INFLIGHT_GETS.clear();
    try {
      _CACHE_SYNC_CHANNEL?.postMessage({ type: "INVALIDATE", userId: _ACTIVE_CACHE_USER_ID });
    } catch {}
    await idbDeleteByPrefix(_ACTIVE_CACHE_USER_ID);
    return;
  }
  for (const key of _API_GET_CACHE.keys()) {
    if (key.startsWith(prefix)) {
      _API_GET_CACHE.delete(key);
    }
  }
  for (const key of _API_INFLIGHT_GETS.keys()) {
    if (key.startsWith(prefix)) {
      _API_INFLIGHT_GETS.delete(key);
    }
  }
  try {
    _CACHE_SYNC_CHANNEL?.postMessage({ type: "INVALIDATE", userId: _ACTIVE_CACHE_USER_ID, prefix });
  } catch {}
  await idbDeleteByPrefix(_ACTIVE_CACHE_USER_ID, prefix);
}

export function clearApiClientCache(prefix?: string): void {
  void clearApiClientCacheAsync(prefix);
}

function _clientCacheTtlMs(path: string): number {
  if (
    path.startsWith("/auth/") ||
    path.startsWith("/health") ||
    path.startsWith("/sync/") ||
    path.startsWith("/cas/import/status") ||
    path.startsWith("/system/backup") ||
    path.startsWith("/system/storage") ||
    path.startsWith("/system/export") ||
    path.startsWith("/system/connectivity") ||
    path.startsWith("/admin/audit-logs") ||
    path.startsWith("/mf-research/screener/enrich-status")
  ) {
    return 0;
  }
  if (
    path.startsWith("/mf-research/") ||
    path.startsWith("/assets") ||
    path.startsWith("/tax/") ||
    path.startsWith("/holders") ||
    path.startsWith("/portfolio/") ||
    path.startsWith("/wealth/") ||
    path.startsWith("/credit-cards/summary") ||
    path.startsWith("/vehicles") ||
    path.startsWith("/insurance")
  ) {
    return 300_000;
  }
  return 90_000;
}

function _invalidationPrefixes(path: string, method: string): string[] | null | false {
  if (method === "GET" || method === "HEAD") return false;
  if (
    path.startsWith("/auth/pin/verify") ||
    path.startsWith("/system/preferences") ||
    path.startsWith("/system/connectivity/check") ||
    path.startsWith("/mf-research/compare") ||
    path.startsWith("/mf-research/screener/enrich") ||
    (path.startsWith("/mf-research/schemes/") && path.endsWith("/backtest")) ||
    (path.startsWith("/loans/") && path.endsWith("/simulate"))
  ) {
    return false;
  }
  if (path.startsWith("/credit-cards")) return ["/credit-cards", "/action-center"];
  if (path.startsWith("/vehicles")) return ["/vehicles", "/action-center"];
  if (path.startsWith("/insurance")) return ["/insurance", "/action-center", "/nominees", "/vehicles"];
  if (path.startsWith("/action-center")) return ["/action-center"];
  return null;
}

function _setClientCache(key: string, data: unknown, ttlMs: number, etag?: string): void {
  if (ttlMs <= 0) return;
  if (_API_GET_CACHE.size >= _MAX_CLIENT_CACHE_ENTRIES) {
    const oldestKey = _API_GET_CACHE.keys().next().value;
    if (oldestKey !== undefined) _API_GET_CACHE.delete(oldestKey);
  }
  _API_GET_CACHE.set(key, { data, etag, expiresAt: Date.now() + ttlMs });
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const ttlMs = method === "GET" && !init?.signal ? _clientCacheTtlMs(path) : 0;

  let staleIdbEntry: { data: unknown; etag?: string; savedAt: number } | null = null;

  if (ttlMs > 0) {
    const cached = _API_GET_CACHE.get(path);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data as T;
    }
    if (cached) {
      staleIdbEntry = { data: cached.data, etag: cached.etag, savedAt: 0 };
      _API_GET_CACHE.delete(path);
    }
    const inflight = _API_INFLIGHT_GETS.get(path);
    if (inflight) {
      return (await inflight) as T;
    }
  }

  const reqEpoch = _API_CACHE_EPOCH;
  const run = (async (): Promise<T> => {
    if (ttlMs > 0 && !staleIdbEntry && _ACTIVE_CACHE_USER_ID !== null) {
      const idbHit = await idbGet(_ACTIVE_CACHE_USER_ID, path);
      if (idbHit) {
        if (Date.now() - idbHit.savedAt < ttlMs && reqEpoch === _API_CACHE_EPOCH) {
          _setClientCache(path, idbHit.data, ttlMs - (Date.now() - idbHit.savedAt), idbHit.etag);
          return idbHit.data as T;
        }
        staleIdbEntry = idbHit;
      }
    }
    const isForm = typeof FormData !== "undefined" && init?.body instanceof FormData;
    const extraHeaders: Record<string, string> = {};
    if (ttlMs > 0 && staleIdbEntry?.etag) {
      extraHeaders["If-None-Match"] = staleIdbEntry.etag;
    }
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        ...init,
        credentials: "same-origin",
        headers: {
          ...(isForm ? {} : { "Content-Type": "application/json" }),
          ...extraHeaders,
          ...(init?.headers || {}),
        },
        cache: "no-store",
      });
    } catch (networkErr) {
      if (ttlMs > 0 && staleIdbEntry && reqEpoch === _API_CACHE_EPOCH) {
        return staleIdbEntry.data as T;
      }
      throw networkErr;
    }
    if (res.status === 304 && staleIdbEntry) {
      const etag = res.headers.get("etag") ?? staleIdbEntry.etag;
      if (ttlMs > 0 && reqEpoch === _API_CACHE_EPOCH) {
        _setClientCache(path, staleIdbEntry.data, ttlMs, etag);
        if (_ACTIVE_CACHE_USER_ID !== null) {
          void idbSet(_ACTIVE_CACHE_USER_ID, path, staleIdbEntry.data, etag);
        }
      }
      return staleIdbEntry.data as T;
    }
    if (!res.ok) {
      if (
        res.status === 401 &&
        !path.startsWith("/auth/") &&
        !path.startsWith("/system/auth/") &&
        typeof window !== "undefined"
      ) {
        window.dispatchEvent(new CustomEvent("koshx:unauthorized"));
      }
      const text = await res.text();
      let msg = text;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.detail === "string") msg = parsed.detail;
      } catch {
        // keep raw text
      }
      throw new Error(msg || `API error ${res.status}`);
    }
    const data = res.status === 204 ? (undefined as T) : ((await res.json()) as T);
    const etag = res.headers.get("etag") ?? undefined;
    const invPrefixes = _invalidationPrefixes(path, method);
    if (invPrefixes !== false) {
      if (invPrefixes === null) {
        await clearApiClientCacheAsync();
      } else {
        await Promise.all(invPrefixes.map((p) => clearApiClientCacheAsync(p)));
      }
      if (
        typeof window !== "undefined" &&
        (invPrefixes === null || invPrefixes.includes("/action-center"))
      ) {
        window.dispatchEvent(new CustomEvent("koshx:alerts-dirty"));
      }
    } else if (ttlMs > 0 && reqEpoch === _API_CACHE_EPOCH) {
      _setClientCache(path, data, ttlMs, etag);
      if (_ACTIVE_CACHE_USER_ID !== null) {
        void idbSet(_ACTIVE_CACHE_USER_ID, path, data, etag);
      }
      if (staleIdbEntry && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("koshx:swr-updated", { detail: { path, data } }));
      }
    }
    return data;
  })();

  if (ttlMs > 0) {
    _API_INFLIGHT_GETS.set(path, run);
    const cleanupRun = run.finally(() => {
      _API_INFLIGHT_GETS.delete(path);
    });
    if (
      staleIdbEntry &&
      staleIdbEntry.savedAt > 0 &&
      Date.now() - staleIdbEntry.savedAt < 86_400_000
    ) {
      // True Stale-While-Revalidate: return cached IndexedDB snapshot in 0ms while revalidating via ETag in background
      void cleanupRun.catch(() => undefined);
      return staleIdbEntry.data as T;
    }
    return await cleanupRun;
  }
  return await run;
}

export function onSwrUpdated(prefixes: string[], cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (ev: Event) => {
    const path = (ev as CustomEvent<{ path?: string }>).detail?.path;
    if (typeof path === "string" && prefixes.some((p) => path.startsWith(p))) {
      cb();
    }
  };
  window.addEventListener("koshx:swr-updated", handler);
  return () => window.removeEventListener("koshx:swr-updated", handler);
}

export const fetchHealth = () => apiFetch<HealthResponse>("/health");
export async function fetchBootstrap(): Promise<AuthMeResponse> {
  const res = await apiFetch<{
    auth: AuthMeResponse;
    holders: Holder[];
    preferences: Record<string, unknown>;
    connectivity: ConnectivityStatus | null;
  }>("/system/bootstrap");
  if (res.auth?.authenticated && res.auth.user?.id) {
    setApiCacheUser(res.auth.user.id);
    _setClientCache("/holders", res.holders, 300_000);
    _setClientCache("/system/preferences", { preferences: res.preferences }, 300_000);
    if (res.connectivity) {
      _setClientCache("/system/connectivity", res.connectivity, 30_000);
    }
    void idbSet(res.auth.user.id, "/holders", res.holders);
    void idbSet(res.auth.user.id, "/system/preferences", { preferences: res.preferences });
  }
  return res.auth;
}
export const fetchHolders = () => apiFetch<Holder[]>("/holders");
export const createHolder = (body: Omit<Holder, "id" | "is_custom_name">) =>
  apiFetch<Holder>("/holders", { method: "POST", body: JSON.stringify(body) });
export const updateHolder = (
  id: number,
  body: Partial<Pick<Holder, "name" | "holder_type" | "default_tax_regime" | "is_senior_citizen">>,
) => apiFetch<Holder>(`/holders/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const fetchDashboardSummary = (params: {
  holderId?: number | null;
  liquidOnly?: boolean;
  timeframe?: string;
}) => {
  const q = new URLSearchParams();
  if (params.holderId) q.set("holder_id", String(params.holderId));
  if (params.liquidOnly) q.set("liquid_only", "true");
  if (params.timeframe) q.set("timeframe", params.timeframe);
  return apiFetch<DashboardSummary>(`/portfolio/summary?${q.toString()}`);
};

export const fetchMfHoldings = (
  holderId?: number | null,
  includeExited = true,
  includeEquity = false,
  timeframe = "ALL",
) => {
  const q = new URLSearchParams({
    include_exited: String(includeExited),
    include_equity: String(includeEquity),
  });
  if (holderId) q.set("holder_id", String(holderId));
  if (timeframe) q.set("timeframe", timeframe);
  return apiFetch<MfHoldingsResponse>(`/mutual-funds/holdings?${q.toString()}`);
};

export const fetchMfDeepDive = (assetId: number, holderId?: number | null, benchmark = "^NSEI") => {
  const q = new URLSearchParams({ benchmark });
  if (holderId) q.set("holder_id", String(holderId));
  return apiFetch<MfDeepDive>(`/mutual-funds/${assetId}/deep-dive?${q.toString()}`);
};

export const fetchLtcgHarvesting = (holderId?: number | null) => {
  const q = new URLSearchParams();
  if (holderId) q.set("holder_id", String(holderId));
  return apiFetch<LtcgHarvestingData>(`/mutual-funds/ltcg-harvesting?${q.toString()}`);
};

export const fetchGoldSummary = (holderId?: number | null, timeframe = "ALL") => {
  const q = new URLSearchParams();
  if (holderId) q.set("holder_id", String(holderId));
  if (timeframe) q.set("timeframe", timeframe);
  return apiFetch<GoldSummary>(`/gold/summary?${q.toString()}`);
};

export interface JobStatusResponse<T = Record<string, unknown>> {
  job_id: string;
  kind: string;
  status: "RUNNING" | "DONE" | "FAILED";
  stage: string;
  percent: number;
  processed: number;
  total: number;
  message: string;
  result: T | null;
  error: string | null;
}

export interface CasImportResult {
  rows_parsed: number;
  transactions_imported: number;
  skipped_duplicates: number;
  skipped_ignored: number;
  skipped_no_holder?: number;
  created_holders: string[];
  created_assets: string[];
  warnings?: string[];
}

export const fetchSyncStatus = () => apiFetch<SyncStatusResponse>("/sync/status");
export const startSyncAll = (sources?: string[]) => {
  const q = new URLSearchParams();
  for (const s of sources ?? []) q.append("sources", s);
  const qs = q.toString();
  return apiFetch<JobStatusResponse<{ results: unknown[] }>>(`/sync/run/start${qs ? `?${qs}` : ""}`, {
    method: "POST",
  });
};
export const fetchSyncJobStatus = (jobId: string) =>
  apiFetch<JobStatusResponse<{ results: unknown[] }>>(`/sync/run/status/${jobId}`);

export async function triggerSyncAll(
  onProgress?: (job: JobStatusResponse<{ results: unknown[] }>) => void,
  sources?: string[],
) {
  const initial = await startSyncAll(sources);
  onProgress?.(initial);
  let current = initial;
  const maxPolls = 600; // 6 minutes max @ 600ms
  for (let i = 0; i < maxPolls && current.status === "RUNNING"; i++) {
    await new Promise((r) => setTimeout(r, 600));
    current = await fetchSyncJobStatus(current.job_id);
    onProgress?.(current);
  }
  if (current.status === "RUNNING") {
    throw new Error("Price sync timed out while waiting for background job.");
  }
  if (current.status === "FAILED") {
    throw new Error(current.error || current.message || "Price sync failed");
  }
  clearApiClientCache();
  return current.result ?? { results: [] };
}

export const seedDemoData = () => apiFetch<{ seeded: boolean; message?: string }>("/demo/seed", { method: "POST" });

export const startCasImport = (file: File, fallbackHolderId?: number | null, password?: string) => {
  const fd = new FormData();
  fd.append("file", file);
  if (fallbackHolderId) fd.append("fallback_holder_id", String(fallbackHolderId));
  if (password) fd.append("password", password);
  return apiFetch<JobStatusResponse<CasImportResult>>("/cas/import/start", { method: "POST", body: fd });
};

export const fetchCasImportStatus = (jobId: string) =>
  apiFetch<JobStatusResponse<CasImportResult>>(`/cas/import/status/${jobId}`);

export async function uploadCasFile(
  file: File,
  fallbackHolderId?: number | null,
  password?: string,
  onProgress?: (job: JobStatusResponse<CasImportResult>) => void,
): Promise<CasImportResult> {
  const initial = await startCasImport(file, fallbackHolderId, password);
  onProgress?.(initial);
  let current = initial;
  const maxPolls = 600; // 6 minutes max @ 600ms
  for (let i = 0; i < maxPolls && current.status === "RUNNING"; i++) {
    await new Promise((r) => setTimeout(r, 600));
    current = await fetchCasImportStatus(current.job_id);
    onProgress?.(current);
  }
  if (current.status === "RUNNING") {
    throw new Error("CAS import timed out while waiting for background job.");
  }
  if (current.status === "FAILED" || !current.result) {
    throw new Error(current.error || current.message || "CAS import failed");
  }
  clearApiClientCache();
  return current.result;
}

export const fetchAssets = (assetClass?: string) =>
  apiFetch<AssetItem[]>(`/assets${assetClass ? `?asset_class=${encodeURIComponent(assetClass)}` : ""}`);

export const createAsset = (body: Omit<AssetItem, "id">) =>
  apiFetch<AssetItem>("/assets", { method: "POST", body: JSON.stringify(body) });

export const updateAsset = (
  id: number,
  body: Partial<
    Pick<
      AssetItem,
      | "symbol_or_amfi_code"
      | "name"
      | "isin"
      | "amc_or_issuer"
      | "equity_pct"
      | "debt_pct"
      | "gold_pct"
      | "tax_classification"
      | "is_custom_allocation"
      | "metadata_json"
    >
  >,
) => apiFetch<AssetItem>(`/assets/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const searchMfSchemes = (q: string) =>
  apiFetch<Array<{ schemeCode: string; schemeName: string }>>(`/assets/search-mf?q=${encodeURIComponent(q)}`);

export const fetchTransactions = (holderId?: number | null, assetId?: number | null) => {
  const q = new URLSearchParams();
  if (holderId) q.set("holder_id", String(holderId));
  if (assetId) q.set("asset_id", String(assetId));
  return apiFetch<TransactionItem[]>(`/transactions?${q.toString()}`);
};

export const createTransaction = (body: Record<string, unknown>) =>
  apiFetch<TransactionItem>("/transactions", { method: "POST", body: JSON.stringify(body) });

export const updateTransaction = (id: number, body: Record<string, unknown>) =>
  apiFetch("/transactions/" + id, { method: "PATCH", body: JSON.stringify(body) });

export const deleteTransaction = (id: number) =>
  apiFetch("/transactions/" + id, { method: "DELETE" });

export const createBankAccount = (body: Record<string, unknown>) =>
  apiFetch("/bank-accounts", { method: "POST", body: JSON.stringify(body) });
export const updateBankAccount = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/bank-accounts/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteBankAccount = (id: number) =>
  apiFetch(`/bank-accounts/${id}`, { method: "DELETE" });
export const updateBankCurrentBalance = (id: number, balance: number) =>
  apiFetch<{ account_id: number; balance: number; as_of_date: string }>(
    `/bank-accounts/${id}/current-balance`,
    { method: "PUT", body: JSON.stringify({ balance }) },
  );
export const updateBankFyBalance = (id: number, as_of_date: string, balance: number) =>
  apiFetch<{ account_id: number; fy: string; as_of_date: string; balance: number }>(
    `/bank-accounts/${id}/fy-balance`,
    { method: "PUT", body: JSON.stringify({ as_of_date, balance }) },
  );
export const deleteBankFyBalance = (id: number, as_of_date: string) =>
  apiFetch(`/bank-accounts/${id}/fy-balance?as_of_date=${encodeURIComponent(as_of_date)}`, {
    method: "DELETE",
  });

export const createFixedDeposit = (body: Record<string, unknown>) =>
  apiFetch("/fixed-deposits", { method: "POST", body: JSON.stringify(body) });
export const updateFixedDeposit = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/fixed-deposits/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteFixedDeposit = (id: number) =>
  apiFetch(`/fixed-deposits/${id}`, { method: "DELETE" });

export const createPpfAccount = (body: Record<string, unknown>) =>
  apiFetch("/ppf-epf", { method: "POST", body: JSON.stringify(body) });
export const updatePpfAccount = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/ppf-epf/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deletePpfAccount = (id: number) =>
  apiFetch(`/ppf-epf/${id}`, { method: "DELETE" });

export const addPpfLedgerEntry = (body: Record<string, unknown>) =>
  apiFetch("/ppf-epf/ledger", { method: "POST", body: JSON.stringify(body) });

export const createLoan = (body: Record<string, unknown>) =>
  apiFetch("/loans", { method: "POST", body: JSON.stringify(body) });
export const updateLoan = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/loans/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteLoan = (id: number) =>
  apiFetch(`/loans/${id}`, { method: "DELETE" });

export const createGoal = (body: Record<string, unknown>) =>
  apiFetch("/goals", { method: "POST", body: JSON.stringify(body) });
export const updateGoal = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/goals/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const deleteGoal = (id: number) =>
  apiFetch(`/goals/${id}`, { method: "DELETE" });

export const addGoalAllocation = (goalId: number, body: Record<string, unknown>) =>
  apiFetch(`/goals/${goalId}/allocations`, { method: "POST", body: JSON.stringify(body) });

export const addLoanRateChange = (loanId: number, body: Record<string, unknown>) =>
  apiFetch(`/loans/${loanId}/rate-changes`, { method: "POST", body: JSON.stringify(body) });
export const deleteLoanRateChange = (loanId: number, rcId: number) =>
  apiFetch(`/loans/${loanId}/rate-changes/${rcId}`, { method: "DELETE" });

export const addLoanPrepayment = (loanId: number, body: Record<string, unknown>) =>
  apiFetch(`/loans/${loanId}/prepayments`, { method: "POST", body: JSON.stringify(body) });
export const deleteLoanPrepayment = (loanId: number, ppId: number) =>
  apiFetch(`/loans/${loanId}/prepayments/${ppId}`, { method: "DELETE" });

export const uploadIbjaCsv = (file: File) => {
  const fd = new FormData();
  fd.append("file", file);
  return apiFetch<{ imported_points: number; assets_updated: number; rows_upserted: number }>("/sync/ibja-csv", {
    method: "POST",
    body: fd,
  });
};

export const fetchCasRules = () => apiFetch<CasTypeRule[]>("/cas-rules");
export const upsertCasRule = (rule: Omit<CasTypeRule, "id">) =>
  apiFetch<CasTypeRule>("/cas-rules", { method: "POST", body: JSON.stringify(rule) });

export const fetchTargetAllocation = () =>
  apiFetch<{
    equity_pct: number;
    debt_pct: number;
    gold_pct: number;
    cash_pct: number;
    monthly_expenses: number;
  }>("/settings/target-allocation");

export const updateTargetAllocation = (body: {
  equity_pct: number;
  debt_pct: number;
  gold_pct: number;
  cash_pct: number;
  monthly_expenses: number;
}) =>
  apiFetch("/settings/target-allocation", { method: "PUT", body: JSON.stringify(body) });

// --- Phase 3 Types & Endpoints ---
export interface BankAccountsResponse {
  accounts: Array<{
    id: number;
    holder_id: number;
    holder_name: string;
    holder_pan: string;
    bank_name: string;
    account_number_masked: string;
    account_type: string;
    ifsc?: string | null;
    is_liquid: boolean;
    nominee_name: string | null;
    latest_balance: number;
    latest_as_of_date: string | null;
    fy_balances?: Record<string, number>;
    history: Array<{ id: number; as_of_date: string; balance: number; notes: string | null }>;
  }>;
  total_balance: number;
  preceding_fys?: Array<{ fy: string; date: string }>;
}

export interface FixedDepositsResponse {
  deposits: Array<{
    id: number;
    holder_id: number;
    holder_name: string;
    fd_type: string;
    bank: string;
    account_ref: string | null;
    principal: number;
    monthly_installment?: number;
    interest_rate: number;
    compounding_freq: string;
    payout_type: string;
    periodic_payout?: number | null;
    annual_interest?: number;
    start_date: string;
    maturity_date: string;
    tenure_days?: number;
    days_to_maturity: number;
    accrued_interest: number;
    current_value: number;
    maturity_value: number;
    effective_yield_pct: number;
    post_tax_yield_pct: number;
    auto_renew?: boolean;
    nominee: string | null;
    notes?: string | null;
    is_closed: boolean;
  }>;
  total_current_value: number;
  dicgc_warnings: Array<{
    holder_id: number;
    holder_name: string;
    bank: string;
    total_exposure: number;
    excess_above_5l: number;
  }>;
}

export interface PpfEpfResponse {
  accounts: Array<{
    id: number;
    holder_name: string;
    account_type: string;
    institution: string;
    account_number: string | null;
    interest_rate: number;
    nominee: string | null;
    balance: number;
    total_contributed: number;
    total_interest: number;
  }>;
  total_balance: number;
  timeline?: Array<{ date: string; contributions: number; interest: number; balance: number }>;
}

export interface NpsSummaryResponse {
  total_value: number;
  total_invested: number;
  simple_total_value?: number;
  simple_total_invested?: number;
  simple_annual_interest?: number;
  tier_split: Record<string, number>;
  scheme_split: Record<string, number>;
  accounts?: Array<{
    holder_id: number;
    holder_name: string;
    pran: string;
    invested: number;
    projected_value: number;
    xirr_pct: number | null;
    annual_interest: number;
    latest_manual_value: number | null;
    latest_manual_date: string | null;
    is_projected: boolean;
    contributions: Array<{
      id: number;
      holder_id: number;
      holder_name: string;
      pran: string;
      date: string;
      entry_type: string;
      amount: number;
      xirr_pct: number | null;
      annual_interest: number;
      projected_value: number;
      notes: string | null;
    }>;
    valuations: Array<{
      id: number;
      holder_id: number;
      holder_name: string;
      pran: string;
      as_of_date: string;
      value: number;
      notes: string | null;
    }>;
  }>;
  simple_timeline?: Array<{ date: string; invested: number; value: number }>;
  schemes: Array<{
    holder_name: string;
    pran: string;
    asset_id: number;
    tx_id?: number | null;
    tx_ids?: number[];
    symbol?: string;
    name: string;
    pfm: string;
    tier: string;
    scheme_type: string;
    units: number;
    latest_nav: number;
    invested: number;
    current_value: number;
    gain: number;
    xirr_pct: number | null;
  }>;
  nav_history?: Array<{
    asset_id: number;
    name: string;
    points: Array<{ date: string; nav: number }>;
  }>;
}

export interface LoansResponse {
  loans: Array<{
    id: number;
    holder_id?: number;
    holder_name: string;
    loan_type: string;
    lender: string;
    account_ref?: string | null;
    principal: number;
    initial_rate?: number;
    interest_rate: number;
    start_date: string;
    first_emi_date?: string | null;
    emi_day?: number;
    tenure_months: number;
    rate_reset_mode?: string;
    emi: number;
    outstanding: number;
    principal_paid_to_date?: number;
    total_interest: number;
    payoff_months: number;
    payoff_date: string;
    rate_changes: Array<{ id?: number; effective_date: string; interest_rate: number }>;
    prepayments?: Array<{ id?: number; date: string; amount: number; mode: string }>;
    schedule_preview?: Array<{
      month: number;
      date: string;
      rate_pct?: number;
      opening: number;
      emi: number;
      interest: number;
      principal: number;
      prepayment: number;
      closing: number;
      cumulative_interest?: number;
    }>;
  }>;
  total_outstanding: number;
}

export interface LoanSimulationResponse {
  baseline_total_interest: number;
  simulated_total_interest: number;
  interest_saved: number;
  baseline_payoff_months: number;
  simulated_payoff_months: number;
  months_saved: number;
  baseline_payoff_date: string;
  simulated_payoff_date: string;
}

export interface GoalsResponse {
  goals: Array<{
    id: number;
    name: string;
    target_corpus: number;
    inflation_adjusted_target?: number;
    target_date: string;
    current_funded: number;
    progress_pct: number;
    shortfall: number;
    required_monthly_sip?: number;
    required_monthly_sip_inflation_adj?: number;
    allocations_count?: number;
  }>;
  over_allocated_assets?: Array<{
    allocation_type: string;
    ref: string;
    total_pct: number;
  }>;
}

export interface NomineesResponse {
  entries: Array<{
    entity_type: "BANK_ACCOUNT" | "FD" | "PPF_EPF" | "TRANSACTION_FOLIO" | "INSURANCE";
    entity_id: number;
    holder_name: string;
    category: string;
    account_or_folio: string;
    nominee_name: string | null;
    value_inr?: number;
    is_missing: boolean;
    read_only?: boolean;
  }>;
  total_count: number;
  missing_count: number;
  total_unassigned_value_inr?: number;
}

export interface PanTimelineResponse {
  timeframe?: string;
  holders: Array<{ id: number; name: string; pan: string }>;
  series: Array<{
    date: string;
    consolidated: number;
    invested: number;
    holders: Record<string, number>;
    holders_mkt?: Record<string, number>;
  }>;
  holder_cash_flows?: Record<string, Array<{ date: string; amount: number }>>;
}

export interface FySnapshotsResponse {
  holders: Array<{ id: number; name: string; pan: string }>;
  snapshots: Array<{
    fy: string;
    as_of_date: string;
    is_ytd: boolean;
    holder_net_worth: Record<string, number>;
    total_assets: number;
    total_liabilities: number;
    consolidated_net_worth: number;
    yoy_growth_inr: number | null;
    yoy_growth_pct: number | null;
    fresh_capital_added: number;
    market_gains_and_interest: number | null;
    sensex_open?: number | null;
    sensex_close?: number | null;
    sensex_gain_pct?: number | null;
    nifty50_open?: number | null;
    nifty50_close?: number | null;
    nifty50_gain_pct?: number | null;
    india_inflation_pct?: number | null;
    breakdown_rows?: Array<{
      label: string;
      key: string;
      values: Record<string, number>;
      total: number;
      is_liability: boolean;
    }>;
  }>;
  return_windows?: Record<
    string,
    {
      timeframe: string;
      start_fy: string;
      end_fy: string;
      start_date: string;
      end_date: string;
      start_net_worth: number;
      end_net_worth: number;
      xirr_pct: number | null;
      avg_annual_return_inr: number | null;
      avg_monthly_return_inr: number | null;
    }
  >;
}

export const fetchBankAccounts = (holderId?: number | null) =>
  apiFetch<BankAccountsResponse>(`/bank-accounts${holderId ? `?holder_id=${holderId}` : ""}`);

export const saveQuickBankBalances = (body: {
  as_of_date: string;
  entries: Array<{ account_id: number; as_of_date: string; balance: number; notes?: string }>;
}) => apiFetch("/bank-accounts/quick-balances", { method: "POST", body: JSON.stringify(body) });

export const fetchFixedDeposits = (holderId?: number | null) =>
  apiFetch<FixedDepositsResponse>(`/fixed-deposits${holderId ? `?holder_id=${holderId}` : ""}`);

export const fetchPpfEpf = (holderId?: number | null) =>
  apiFetch<PpfEpfResponse>(`/ppf-epf${holderId ? `?holder_id=${holderId}` : ""}`);

export const fetchNpsSummary = (holderId?: number | null) =>
  apiFetch<NpsSummaryResponse>(`/nps/summary${holderId ? `?holder_id=${holderId}` : ""}`);

export const fetchNpsAllocation = () =>
  apiFetch<{ equity_pct: number; debt_pct: number; gold_pct: number }>("/nps/allocation");

export const updateNpsAllocation = (body: { equity_pct: number; debt_pct: number; gold_pct: number }) =>
  apiFetch<{ equity_pct: number; debt_pct: number; gold_pct: number }>("/nps/allocation", {
    method: "PUT",
    body: JSON.stringify(body),
  });

export const createNpsContribution = (body: {
  holder_id: number;
  pran: string;
  date: string;
  entry_type?: "CONTRIBUTION" | "WITHDRAWAL";
  amount: number;
  notes?: string | null;
}) => apiFetch("/nps/contributions", { method: "POST", body: JSON.stringify(body) });

export const updateNpsContribution = (
  id: number,
  body: Partial<{ holder_id: number; pran: string; date: string; entry_type: string; amount: number; notes: string | null }>,
) => apiFetch(`/nps/contributions/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteNpsContribution = (id: number) =>
  apiFetch(`/nps/contributions/${id}`, { method: "DELETE" });

export const createNpsValuation = (body: {
  holder_id: number;
  pran: string;
  as_of_date: string;
  value: number;
  notes?: string | null;
}) => apiFetch("/nps/valuations", { method: "POST", body: JSON.stringify(body) });

export const updateNpsValuation = (
  id: number,
  body: Partial<{ holder_id: number; pran: string; as_of_date: string; value: number; notes: string | null }>,
) => apiFetch(`/nps/valuations/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteNpsValuation = (id: number) =>
  apiFetch(`/nps/valuations/${id}`, { method: "DELETE" });

export const updateFyInflation = (fy: string, inflation_pct: number | null) =>
  apiFetch("/fy-snapshots/inflation", { method: "PUT", body: JSON.stringify({ fy, inflation_pct }) });

export const fetchLoans = (holderId?: number | null) =>
  apiFetch<LoansResponse>(`/loans${holderId ? `?holder_id=${holderId}` : ""}`);

export const simulateLoanPrepayment = (
  loanId: number,
  body: {
    extra_monthly_emi: number;
    annual_step_up_pct: number;
    lump_sum_amount: number;
    mode: "REDUCE_TENURE" | "REDUCE_EMI";
  },
) => apiFetch<LoanSimulationResponse>(`/loans/${loanId}/simulate`, { method: "POST", body: JSON.stringify(body) });

export const fetchGoals = () => apiFetch<GoalsResponse>("/goals");

export const fetchNominees = (holderId?: number | null) =>
  apiFetch<NomineesResponse>(`/nominees${holderId ? `?holder_id=${holderId}` : ""}`);

export const updateNominee = (body: {
  entity_type: "BANK_ACCOUNT" | "FD" | "PPF_EPF" | "TRANSACTION_FOLIO";
  entity_id: number;
  nominee_name: string;
}) => apiFetch("/nominees", { method: "PATCH", body: JSON.stringify(body) });

export const fetchPanTimeline = (timeframe = "ALL") => {
  const q = new URLSearchParams();
  if (timeframe) q.set("timeframe", timeframe);
  return apiFetch<PanTimelineResponse>(`/portfolio/pan-timeline?${q.toString()}`);
};
export const fetchFySnapshots = () => apiFetch<FySnapshotsResponse>("/fy-snapshots");

// --- Phase 4 Types & Endpoints ---
export interface TaxRuleRecord {
  fy: string;
  rules_json: Record<string, unknown>;
  updated_at: string;
}

export interface TaxRegimeCalc {
  regime: "NEW" | "OLD";
  standard_deduction: number;
  deduction_80ccd_2?: number;
  deductions_chapter_via: number;
  normal_taxable_income: number;
  basic_exemption_shift_used?: number;
  slab_tax: number;
  rebate_87a: number;
  stcg_tax: number;
  ltcg_tax: number;
  surcharge: number;
  cess_4pct: number;
  total_tax_liability: number;
  slab_breakdown: Array<{ slab: string; rate_pct: number; taxable_in_slab: number; tax: number }>;
}

export interface TaxSummaryResponse {
  holder: {
    id: number;
    name: string;
    pan: string;
    holder_type?: string;
    default_regime: string;
    is_senior_citizen: boolean;
  };
  fy: string;
  auto_income: {
    equity_stcg: number;
    equity_ltcg: number;
    non_equity_stcg: number;
    non_equity_ltcg: number;
    idcw_income: number;
    sgb_interest: number;
    sgb_exempt_gain?: number;
    fd_interest: number;
  };
  manual_income: {
    savings_interest: number;
    salary_income: number;
    pension_income: number;
    gross_rent: number;
    municipal_tax: number;
    home_loan_interest_24b: number;
    is_house_self_occupied: boolean;
    other_income: number;
    deduction_80c: number;
    deduction_80d: number;
    deduction_80ccd_1b: number;
    deduction_80ccd_2: number;
    deduction_80tta_ttb: number;
    other_deductions: number;
    bf_stcl: number;
    bf_ltcl: number;
    effective_80tta_ttb: number;
    net_rental_new: number;
    net_rental_old: number;
  };
  recurring_income?: {
    salary_income: number;
    pension_income: number;
    gross_rent: number;
    other_income: number;
    total: number;
    items: Array<{
      id: number;
      title: string;
      income_type: string;
      frequency: string;
      per_period_amount: number;
      occurrences_in_fy: number;
      fy_total: number;
    }>;
  };
  comparison: {
    new_regime: TaxRegimeCalc;
    old_regime: TaxRegimeCalc;
    recommended_regime: "NEW" | "OLD";
    tax_savings: number;
  };
  taxes_paid: Array<{
    id: number;
    date: string;
    tax_type: string;
    source_or_challan: string;
    bsr_code: string | null;
    amount: number;
  }>;
  reconciliation: {
    selected_regime: string;
    selected_tax_liability: number;
    total_tds_tcs: number;
    total_advance_tax: number;
    total_self_assessment: number;
    total_taxes_paid: number;
    net_tax_payable: number;
    estimated_234c_interest?: number;
  };
  advance_tax_milestones: Array<{
    milestone: string;
    due_date: string;
    cumulative_pct: number;
    required_cumulative: number;
    paid_cumulative: number;
    shortfall: number;
    status: "MET" | "DUE" | "UPCOMING";
  }>;
  carry_forward?: {
    stcl: number;
    ltcl: number;
  };
  warnings?: string[];
}

export interface ActionCenterAlert {
  id: string;
  category: string;
  severity: "emerald" | "amber" | "rose";
  title: string;
  detail: string;
  href: string;
  read_at?: string;
  due_date?: string | null;
  days_left?: number | null;
  snoozed_until?: string | null;
  action_type?: string | null;
  entity_id?: number | null;
  metadata?: Record<string, unknown> | null;
}

export interface AlertPreferences {
  puc_alert_days: number;
  fastag_alert_days: number;
  fd_alert_days: number;
  ltcg_alert_days: number;
  cc_alert_days: number;
  include_credit_cards: boolean;
}

export interface ActionCenterResponse {
  count: number;
  urgent_count?: number;
  alerts: ActionCenterAlert[];
  snoozed_count?: number;
  snoozed_alerts?: ActionCenterAlert[];
  read_count: number;
  read_alerts: ActionCenterAlert[];
  preferences?: AlertPreferences;
}

export const fetchTaxRules = () => apiFetch<TaxRuleRecord[]>("/tax/rules");
export const updateTaxRule = (fy: string, rules_json: Record<string, unknown>) =>
  apiFetch<TaxRuleRecord>(`/tax/rules/${encodeURIComponent(fy)}`, {
    method: "PUT",
    body: JSON.stringify({ rules_json }),
  });

export const fetchTaxSummary = (holderId: number, fy: string) =>
  apiFetch<TaxSummaryResponse>(`/tax/summary?holder_id=${holderId}&fy=${encodeURIComponent(fy)}`);

export const saveTaxManualIncome = (body: Record<string, unknown>) =>
  apiFetch("/tax/manual-income", { method: "PUT", body: JSON.stringify(body) });

export const addTaxPaid = (body: Record<string, unknown>) =>
  apiFetch("/tax/taxes-paid", { method: "POST", body: JSON.stringify(body) });

export const updateTaxPaid = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/tax/taxes-paid/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export interface TaxesPaidHistoryResponse {
  entries: Array<{
    id: number;
    holder_id: number;
    holder_name: string;
    holder_pan: string;
    fy: string;
    date: string;
    tax_type: string;
    source_or_challan: string;
    bsr_code: string | null;
    amount: number;
    notes: string | null;
  }>;
  holders: Array<{ id: number; name: string; pan: string }>;
  fys: string[];
  matrix: Array<{
    fy: string;
    total: number;
    by_holder: Record<string, number>;
  }>;
  grand_total_by_holder: Record<string, number>;
  grand_total: number;
}

export const fetchTaxesPaidHistory = (holderId?: number | null, fy?: string | null) => {
  const q = new URLSearchParams();
  if (holderId) q.set("holder_id", String(holderId));
  if (fy) q.set("fy", fy);
  const qs = q.toString();
  return apiFetch<TaxesPaidHistoryResponse>(`/tax/taxes-paid${qs ? `?${qs}` : ""}`);
};

export const deleteTaxPaid = (id: number) => apiFetch(`/tax/taxes-paid/${id}`, { method: "DELETE" });

export interface RecurringIncomeItem {
  id: number;
  holder_id: number;
  holder_name: string;
  holder_pan: string;
  title: string;
  income_type: "RENT" | "PENSION" | "SALARY" | "OTHER_INCOME";
  frequency: "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "ANNUAL";
  amount: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
  notes: string | null;
  occurrences_in_fy: number;
  fy_total: number;
}

export interface RecurringIncomesResponse {
  fy: string;
  items: RecurringIncomeItem[];
  holders: Array<{ id: number; name: string; pan: string }>;
  totals_by_type: Record<string, number>;
  grand_total_fy: number;
}

export const fetchRecurringIncomes = (holderId?: number | null, fy?: string | null) => {
  const q = new URLSearchParams();
  if (holderId) q.set("holder_id", String(holderId));
  if (fy) q.set("fy", fy);
  const qs = q.toString();
  return apiFetch<RecurringIncomesResponse>(`/tax/recurring-incomes${qs ? `?${qs}` : ""}`);
};

export const createRecurringIncome = (body: {
  holder_id: number;
  title: string;
  income_type: string;
  frequency: string;
  amount: number;
  start_date: string;
  end_date?: string | null;
  is_active?: boolean;
  notes?: string | null;
}) => apiFetch<{ id: number }>("/tax/recurring-incomes", { method: "POST", body: JSON.stringify(body) });

export const updateRecurringIncome = (
  id: number,
  body: Partial<{
    holder_id: number;
    title: string;
    income_type: string;
    frequency: string;
    amount: number;
    start_date: string;
    end_date: string | null;
    is_active: boolean;
    notes: string | null;
  }>,
) => apiFetch<{ id: number }>(`/tax/recurring-incomes/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteRecurringIncome = (id: number) =>
  apiFetch(`/tax/recurring-incomes/${id}`, { method: "DELETE" });

export interface CapitalGainsDetailItem {
  asset_id: number;
  asset_name: string;
  folio: string;
  category: "Debt STCG" | "Debt LTCG" | "Equity STCG" | "Equity LTCG" | "Dividend";
  tx_type: string;
  buy_date: string | null;
  date: string;
  units: number;
  cost: number;
  proceeds: number;
  amount: number;
}

export interface CapitalGainsMatrixRow {
  fy: string;
  holder_id: number;
  holder_name: string;
  holder_pan: string;
  debt_stcg: number;
  debt_ltcg: number;
  equity_stcg: number;
  equity_ltcg: number;
  dividend: number;
  total: number;
  has_activity: boolean;
  details: CapitalGainsDetailItem[];
}

export interface CapitalGainsTotals {
  debt_stcg: number;
  debt_ltcg: number;
  equity_stcg: number;
  equity_ltcg: number;
  dividend: number;
  total: number;
}

export interface CapitalGainsMatrixResponse {
  holders: Array<{ id: number; name: string; pan: string }>;
  fys: string[];
  rows: CapitalGainsMatrixRow[];
  fy_totals: Record<string, CapitalGainsTotals>;
  grand_total: CapitalGainsTotals;
}

export const fetchCapitalGainsMatrix = (holderId?: number | null) =>
  apiFetch<CapitalGainsMatrixResponse>(
    `/tax/capital-gains-matrix${holderId ? `?holder_id=${holderId}` : ""}`,
  );
export const fetchActionCenter = (holderId?: number | null) =>
  apiFetch<ActionCenterResponse>(`/action-center${holderId ? `?holder_id=${holderId}` : ""}`);

export const markActionCenterRead = (alertIds: string[]) =>
  apiFetch<{ ok: boolean; read_ids: string[] }>("/action-center/read", {
    method: "POST",
    body: JSON.stringify({ alert_ids: alertIds }),
  });

export const markActionCenterUnread = (alertIds: string[]) =>
  apiFetch<{ ok: boolean; read_ids: string[] }>("/action-center/unread", {
    method: "POST",
    body: JSON.stringify({ alert_ids: alertIds }),
  });

export const snoozeAlerts = (body: { alert_ids: string[]; days?: number; until_date?: string }) =>
  apiFetch<{ ok: boolean; snoozed: Record<string, string> }>("/action-center/snooze", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const unsnoozeAlerts = (alertIds: string[]) =>
  apiFetch<{ ok: boolean; snoozed: Record<string, string> }>("/action-center/unsnooze", {
    method: "POST",
    body: JSON.stringify({ alert_ids: alertIds }),
  });

export const fetchAlertPreferences = () =>
  apiFetch<AlertPreferences>("/action-center/preferences");

export const updateAlertPreferences = (body: Partial<AlertPreferences>) =>
  apiFetch<AlertPreferences>("/action-center/preferences", {
    method: "PUT",
    body: JSON.stringify(body),
  });

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: "ADMIN" | "USER";
  is_active: boolean;
  totp_enabled: boolean;
  pin_enabled?: boolean;
  backup_codes_remaining: number;
  last_login_at: string | null;
  created_at: string | null;
}

export interface AuthMeResponse {
  authenticated: boolean;
  setup_required: boolean;
  user: AuthUser | null;
  impersonating: boolean;
  impersonator: AuthUser | null;
}

export interface AdminUserItem extends AuthUser {
  holder_count: number;
}

export const fetchAuthMe = () => apiFetch<AuthMeResponse>("/auth/me");
export const setupFirstAdmin = (body: { email: string; name: string; password: string }) =>
  apiFetch<{ authenticated: boolean; user: AuthUser }>("/auth/setup", {
    method: "POST",
    body: JSON.stringify(body),
  });
export const loginWithPassword = (body: { email: string; password: string }) =>
  apiFetch<{
    authenticated: boolean;
    requires_2fa?: boolean;
    challenge_token?: string;
    user?: AuthUser;
  }>("/auth/login", { method: "POST", body: JSON.stringify(body) });
export const verifyLogin2fa = (body: { challenge_token: string; code: string }) =>
  apiFetch<{ authenticated: boolean; user: AuthUser }>("/auth/verify-2fa", {
    method: "POST",
    body: JSON.stringify(body),
  });
export const logoutUser = () => apiFetch<{ authenticated: boolean }>("/auth/logout", { method: "POST" });
export const updateOwnProfile = (body: { name?: string; email?: string }) =>
  apiFetch<AuthUser>("/auth/profile", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
export const changePassword = (body: { current_password: string; new_password: string }) =>
  apiFetch<{ updated: boolean; message: string }>("/auth/change-password", {
    method: "POST",
    body: JSON.stringify(body),
  });
export const setup2fa = (password: string) =>
  apiFetch<{ secret: string; otpauth_uri: string; qr_data_uri: string }>("/auth/2fa/setup", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
export const confirm2fa = (code: string) =>
  apiFetch<{ totp_enabled: boolean; backup_codes: string[] }>("/auth/2fa/confirm", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
export const disable2fa = (body: { password: string; code: string }) =>
  apiFetch<{ totp_enabled: boolean }>("/auth/2fa/disable", {
    method: "POST",
    body: JSON.stringify(body),
  });
export const setupUserPin = (body: { pin: string; password: string }) =>
  apiFetch<{ pin_enabled: boolean; timeout_minutes: number }>("/auth/pin/setup", {
    method: "POST",
    body: JSON.stringify(body),
  });
export const verifyUserPin = (pin: string) =>
  apiFetch<{ unlocked: boolean; pin_enabled: boolean; timeout_minutes: number }>("/auth/pin/verify", {
    method: "POST",
    body: JSON.stringify({ pin }),
  });
export const disableUserPin = (body: { password?: string; pin?: string }) =>
  apiFetch<{ pin_enabled: boolean }>("/auth/pin/disable", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const fetchAdminUsers = () => apiFetch<AdminUserItem[]>("/admin/users");
export const createAdminUser = (body: {
  email: string;
  name: string;
  password: string;
  role: "ADMIN" | "USER";
  is_active: boolean;
}) => apiFetch<AdminUserItem>("/admin/users", { method: "POST", body: JSON.stringify(body) });
export const updateAdminUser = (
  userId: number,
  body: Partial<{ name: string; email: string; role: "ADMIN" | "USER"; is_active: boolean; password: string }>,
) => apiFetch<AdminUserItem>(`/admin/users/${userId}`, { method: "PATCH", body: JSON.stringify(body) });
export const adminResetUser2fa = (userId: number) =>
  apiFetch<{ reset: boolean; user_id: number }>(`/admin/users/${userId}/reset-2fa`, { method: "POST" });
export const deleteAdminUser = (userId: number) =>
  apiFetch<void>(`/admin/users/${userId}`, { method: "DELETE" });
export const impersonateUser = (userId: number) =>
  apiFetch<{ impersonating: boolean; user: AuthUser; impersonator: AuthUser }>(
    `/admin/users/${userId}/impersonate`,
    { method: "POST" },
  );
export const stopImpersonation = () =>
  apiFetch<{ impersonating: boolean; user: AuthUser }>("/admin/impersonation/stop", {
    method: "POST",
  });

export interface AuditLogItem {
  id: number;
  actor_user_id: number | null;
  actor_email: string | null;
  target_user_id: number | null;
  target_email: string | null;
  action: string;
  ip_address: string | null;
  user_agent: string | null;
  details: string | null;
  created_at: string | null;
}

export const fetchAdminAuditLogs = (limit = 100, action?: string) => {
  const q = new URLSearchParams({ limit: String(limit) });
  if (action) q.set("action", action);
  return apiFetch<AuditLogItem[]>(`/admin/audit-logs?${q.toString()}`);
};

export const fetchAuthStatus = () => apiFetch<{ pin_enabled: boolean }>("/system/auth/status");
export const setAuthPin = (pin: string) =>
  apiFetch("/system/auth/set-pin", { method: "POST", body: JSON.stringify({ pin }) });
export const verifyAuthPin = (pin: string) =>
  apiFetch<{ authenticated: boolean }>("/system/auth/verify", { method: "POST", body: JSON.stringify({ pin }) });
export const disableAuthPin = () => apiFetch("/system/auth/disable", { method: "POST" });

export const restoreJsonBackup = (file: File) => {
  const fd = new FormData();
  fd.append("file", file);
  return apiFetch<{ restored: boolean; counts: Record<string, number>; reauth_required?: boolean }>(
    "/system/restore/json",
    {
      method: "POST",
      body: fd,
    },
  );
};

export const restoreSqliteBackup = (file: File) => {
  const fd = new FormData();
  fd.append("file", file);
  return apiFetch<{ restored: boolean; format: string; size_bytes: number; reauth_required?: boolean }>(
    "/system/restore/sqlite",
    {
      method: "POST",
      body: fd,
    },
  );
};

export const importMyDataJson = (file: File) => {
  const fd = new FormData();
  fd.append("file", file);
  return apiFetch<{ imported: boolean; counts: Record<string, number> }>("/system/import/my-data", {
    method: "POST",
    body: fd,
  });
};

export const deleteMyFinanceData = (confirm_text: string) =>
  apiFetch<{ deleted: boolean; counts: Record<string, number> }>("/system/delete/my-data", {
    method: "POST",
    body: JSON.stringify({ confirm_text }),
  });

// --- Mutual Fund Research & Quant Screener ---
export interface MfCatalogScheme {
  scheme_code: string;
  isin_growth: string | null;
  scheme_name: string;
  full_scheme_name?: string | null;
  amc: string | null;
  broad_category: string | null;
  sebi_category: string | null;
  plan: "DIRECT" | "REGULAR" | string;
  option: "GROWTH" | "IDCW" | string;
  option_label?: string | null;
  latest_nav: number | null;
  nav_date: string | null;
  kuvera_code: string | null;
  return_1y: number | null;
  return_3y: number | null;
  return_5y: number | null;
  return_inception: number | null;
  volatility: number | null;
  expense_ratio: number | null;
  aum_cr: number | null;
  fund_manager: string | null;
  fund_rating: number | null;
  crisil_rating: string | null;
  inception_date: string | null;
  portfolio_turnover: number | null;
  quant_score: number | null;
  quant_stale?: boolean;
  quant_computed_at?: string | null;
  has_holdings: boolean;
  is_held: boolean;
  is_watched: boolean;
}

export interface MfResearchFilters {
  catalog_count: number;
  last_synced_at: string | null;
  amcs: string[];
  broad_categories: string[];
  sebi_categories: string[];
  watchlist_count: number;
}

export interface MfRollingSummary {
  window_years: number;
  observations: number;
  min_pct?: number;
  max_pct?: number;
  mean_pct?: number;
  median_pct?: number;
  pct_positive?: number;
  pct_above_8?: number;
  pct_above_12?: number;
  pct_beat_benchmark?: number | null;
  series: Array<{ date: string; fund_pct: number; benchmark_pct: number | null }>;
}

export interface MfRiskMetrics {
  months_sampled: number;
  lookback_years?: number;
  volatility_pct?: number;
  downside_deviation_pct?: number;
  sharpe_ratio?: number | null;
  sortino_ratio?: number | null;
  beta?: number | null;
  alpha_pct?: number | null;
  r_squared_pct?: number | null;
  tracking_error_pct?: number | null;
  information_ratio?: number | null;
  up_capture_pct?: number | null;
  down_capture_pct?: number | null;
  max_drawdown_pct?: number | null;
  peak_date?: string | null;
  trough_date?: string | null;
  recovery_days?: number | null;
}

export interface MfHoldingsAnalytics {
  has_holdings: boolean;
  total_stocks: number;
  top10_concentration_pct?: number;
  top_holdings: Array<{
    name: string;
    isin?: string | null;
    sector?: string;
    weight_pct: number;
    pe?: number | null;
    market_cap?: string | null;
  }>;
  sectors: Array<{ sector: string; weight_pct: number }>;
  market_cap_split: Record<string, number>;
  weighted_pe: number | null;
  as_of_date?: string;
  source?: string;
}

export interface IdcwPayoutEvent {
  date: string;
  pre_nav: number;
  cum_nav: number;
  ex_nav: number;
  payout_per_unit: number;
  payout_pct_nav: number;
}

export interface IdcwFyBreakdownRow {
  fy: string;
  is_ytd: boolean;
  opening_nav: number;
  closing_nav: number;
  payout_count: number;
  total_payout_per_unit: number;
  annual_payout_yield_pct: number;
  nav_change_pct: number;
  total_return_pct: number;
  payout_source: string;
}

export interface IdcwTaxComparisonRow {
  slab_pct: number;
  idcw_gross_cash: number;
  idcw_tax_paid: number;
  idcw_net_cash: number;
  idcw_end_corpus: number;
  idcw_post_tax_xirr_pct: number | null;
  swp_tax_paid: number;
  swp_net_cash: number;
  swp_end_corpus: number;
  swp_post_tax_xirr_pct: number | null;
  tax_saved_with_swp: number;
  annual_tax_saved_per_10l: number;
  post_tax_yield_pct: number;
}

export interface IdcwAnalysis {
  available: boolean;
  reason?: string;
  detection_method?: string;
  as_of_date?: string;
  latest_nav?: number;
  frequency?: {
    label: string;
    expected_per_year: number;
    median_interval_days: number | null;
    avg_interval_days: number | null;
    payouts_12m: number;
    payouts_3y: number;
    consistency_3y_pct: number;
  };
  last_payout?: (IdcwPayoutEvent & { days_since: number }) | null;
  payout_stats?: {
    total_events_detected: number;
    avg_payout_pct_nav: number | null;
    min_payout_pct_nav: number | null;
    max_payout_pct_nav: number | null;
    avg_payout_per_unit: number | null;
    payout_stability: string;
    ttm_payout_per_unit: number;
    ttm_payout_yield_pct: number;
    ttm_yield_on_current_nav_pct: number;
    avg_annual_yield_3y_pct: number | null;
    avg_annual_yield_5y_pct: number | null;
  };
  return_attribution?: {
    window: string;
    raw_nav_trailing: Record<string, number | null>;
    total_return_trailing: Record<string, number | null>;
    growth_twin_trailing: Record<string, number | null>;
    nav_price_cagr_pct: number | null;
    total_return_cagr_pct: number | null;
    implied_yield_drag_pct: number | null;
    nav_sustainability: string;
  };
  fy_breakdown?: IdcwFyBreakdownRow[];
  recent_payouts?: IdcwPayoutEvent[];
  tax_comparison?: {
    available: boolean;
    sample_amount?: number;
    window_start?: string;
    window_end?: string;
    window_years?: number;
    tax_regime_note?: string;
    is_equity_taxed?: boolean;
    slabs?: IdcwTaxComparisonRow[];
  };
  suitability?: {
    verdict: string;
    label: string;
    summary: string;
    reasons: Array<{ tone: "positive" | "warning" | "negative" | "info" | string; text: string }>;
  };
}

export interface MfFactsheetResponse {
  scheme: MfCatalogScheme;
  held_asset_id?: number | null;
  benchmark_name: string;
  is_total_return_adjusted?: boolean;
  meta: {
    full_scheme_name?: string | null;
    investment_objective?: string | null;
    lump_min?: number | null;
    sip_min?: number | null;
    lock_in_period?: number | null;
    jan_31_nav?: number | null;
    detail_info?: string | null;
    expense_ratio_date?: string | null;
    peers: Array<{
      name: string;
      short_name?: string;
      code?: string;
      "1y"?: number;
      "3y"?: number;
      "5y"?: number;
      volatility?: number;
      expense_ratio?: number;
      aum?: number;
      info_ratio?: number;
    }>;
    nav_history_days: number;
    nav_start_date: string | null;
    nav_end_date: string | null;
  };
  counterpart_plan: {
    scheme_code: string;
    scheme_name: string;
    plan: string;
    latest_nav: number | null;
    return_1y: number | null;
    return_3y: number | null;
    return_5y: number | null;
    expense_ratio: number | null;
    annual_drag_pct: number | null;
  } | null;
  growth_counterpart?: {
    scheme_code: string;
    scheme_name: string;
    latest_nav: number | null;
    return_1y: number | null;
    return_3y: number | null;
    return_5y: number | null;
  } | null;
  idcw_analysis?: IdcwAnalysis | null;
  trailing_returns: Record<string, number | null>;
  benchmark_trailing: Record<string, number | null>;
  fy_returns: Array<{
    fy: string;
    is_ytd: boolean;
    fund_return_pct: number;
    benchmark_return_pct: number | null;
    alpha_pct: number | null;
  }>;
  risk_metrics: MfRiskMetrics;
  rolling_returns: Record<"1Y" | "3Y" | "5Y", MfRollingSummary>;
  quant_score: {
    total: number;
    consistency: number;
    risk_adjusted: number;
    downside_protection: number;
    cost_efficiency: number;
    track_record: number;
  };
  signals: Array<{ level: "GOOD" | "WARN" | "CAUTION" | string; title: string; detail: string }>;
  chart_series: Array<{ date: string; fund_10k: number; bench_10k: number | null }>;
  holdings: MfHoldingsAnalytics;
  held_portfolio_fit: Array<{
    scheme_code: string;
    scheme_name: string;
    correlation: number | null;
    stock_overlap_pct: number | null;
    common_stocks_count: number;
  }>;
  category_peers?: MfCatalogScheme[];
}

export interface MfBacktestResponse {
  scheme_code: string;
  scheme_name: string;
  mode: string;
  effective_start: string;
  effective_end: string;
  invested: number;
  current_value: number;
  profit: number;
  absolute_return_pct: number;
  xirr_pct: number | null;
  units: number;
  latest_nav: number;
  curve: Array<{ date: string; invested: number; value: number }>;
}

export interface MfCompareResponse {
  schemes: Array<
    MfCatalogScheme & {
      trailing_returns: Record<string, number | null>;
      risk_metrics: MfRiskMetrics;
      rolling_3y_summary: Omit<MfRollingSummary, "series">;
      quant_score_detail: MfFactsheetResponse["quant_score"];
      holdings_summary: MfHoldingsAnalytics;
    }
  >;
  rebased_series: Array<Record<string, string | number>>;
  rolling_3y_series: Array<Record<string, string | number | null>>;
  correlation: { keys: string[]; matrix: Array<Array<number | null>> };
  stock_overlap_matrix: Array<Array<number | null>>;
}

export interface MfPortfolioOverlapResponse {
  schemes: Array<{ scheme_code: string; scheme_name: string }>;
  correlation: { keys: string[]; matrix: Array<Array<number | null>> };
  stock_overlap_matrix: Array<Array<number | null>>;
}

export const fetchMfResearchFilters = (broadCategory = "") =>
  apiFetch<MfResearchFilters>(
    `/mf-research/filters${broadCategory ? `?broad_category=${encodeURIComponent(broadCategory)}` : ""}`,
  );

export const syncMfResearchCatalog = (force = false) =>
  apiFetch<{ status: string; catalog_count?: number; inserted?: number; updated?: number; matched_kuvera?: number; message?: string }>(
    `/mf-research/catalog/sync?force=${force}`,
    { method: "POST" },
  );

export const fetchMfScreener = (params: Record<string, string | number | boolean | null | undefined>) => {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "" && v !== false) {
      sp.set(k, String(v));
    }
  });
  return apiFetch<{ total: number; scored_count?: number; items: MfCatalogScheme[]; refresh_interval_days?: number }>(
    `/mf-research/screener?${sp.toString()}`,
  );
};

export const enqueueMfScreenerEnrich = (schemeCodes: string[]) =>
  apiFetch<{ queued: string[]; pending_codes: string[]; refresh_interval_days: number }>(
    "/mf-research/screener/enrich",
    {
      method: "POST",
      body: JSON.stringify({ scheme_codes: schemeCodes }),
    },
  );

export const enqueueFilteredMfEnrich = (body: {
  q?: string;
  broad_category?: string;
  sebi_category?: string;
  amc?: string;
  plan?: string;
  option?: string;
  watchlist_only?: boolean;
  held_only?: boolean;
  holder_id?: number | null;
  max_items?: number;
}) =>
  apiFetch<{
    queued: string[];
    pending_codes: string[];
    total_matching: number;
    target_codes: string[];
    refresh_interval_days: number;
  }>("/mf-research/screener/enrich-filtered", {
    method: "POST",
    body: JSON.stringify(body),
  });

export const fetchMfScreenerEnrichStatus = (codes: string[], holderId?: number | null) => {
  const qs = new URLSearchParams({ codes: codes.join(",") });
  if (holderId !== undefined && holderId !== null) qs.set("holder_id", String(holderId));
  return apiFetch<{ pending_codes: string[]; items: MfCatalogScheme[]; refresh_interval_days: number }>(
    `/mf-research/screener/enrich-status?${qs.toString()}`,
  );
};

export const fetchMfFactsheet = (schemeCode: string, refresh = false, holderId?: number | null) => {
  const qs = new URLSearchParams({ refresh: String(refresh) });
  if (holderId !== undefined && holderId !== null) qs.set("holder_id", String(holderId));
  return apiFetch<MfFactsheetResponse>(`/mf-research/schemes/${encodeURIComponent(schemeCode)}?${qs.toString()}`);
};

export const runMfBacktest = (
  schemeCode: string,
  body: { mode: "SIP" | "LUMPSUM"; amount: number; start_date: string; end_date?: string; step_up_pct?: number },
) =>
  apiFetch<MfBacktestResponse>(`/mf-research/schemes/${encodeURIComponent(schemeCode)}/backtest`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const importMfHoldings = (
  schemeCode: string,
  body: { raw_text: string; as_of_date?: string; source?: string },
) =>
  apiFetch<MfHoldingsAnalytics>(`/mf-research/schemes/${encodeURIComponent(schemeCode)}/holdings`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const compareMfSchemes = (schemeCodes: string[]) =>
  apiFetch<MfCompareResponse>("/mf-research/compare", {
    method: "POST",
    body: JSON.stringify({ scheme_codes: schemeCodes }),
  });

export const fetchHeldPortfolioOverlap = (holderId?: number | null) =>
  apiFetch<MfPortfolioOverlapResponse>(
    `/mf-research/portfolio-overlap${holderId !== undefined && holderId !== null ? `?holder_id=${holderId}` : ""}`,
  );

export const addMfWatchlist = (schemeCode: string) =>
  apiFetch<{ watched: boolean }>(`/mf-research/watchlist/${encodeURIComponent(schemeCode)}`, { method: "POST" });

export const removeMfWatchlist = (schemeCode: string) =>
  apiFetch<{ watched: boolean }>(`/mf-research/watchlist/${encodeURIComponent(schemeCode)}`, { method: "DELETE" });

export interface UserUiPreferences {
  selectedHolderId?: number | null;
  liquidOnly?: boolean;
  dashboard_timeframe?: string;
  dashboard_cost_overlay?: boolean;
  dashboard_legend?: Record<string, boolean>;
  pan_timeframe?: string;
  pan_cost_overlay?: boolean;
  pan_legend?: Record<string, boolean>;
  gold_timeframe?: string;
  gold_chart_mode?: "IBJA" | "PORTFOLIO";
  mf_timeframe?: string;
  mf_cost_overlay?: boolean;
  mf_deep_timeframe?: string;
  cc_include_closed?: boolean;
  cc_view_mode?: "cards" | "table";
  cc_group_mode?: "membership_year" | "fy" | "calendar_year";
  veh_summary_mode?: "yearly" | "fy" | "all_time";
  mobile_nav_slot2?: string;
  mobile_nav_slot4?: string;
  always_blur_values?: boolean;
  post_unlock_page?: string;
  hide_lifestyle_nav?: boolean;
  veh_service_components?: Array<{
    key: string;
    label: string;
    interval_km?: number | null;
    interval_months?: number | null;
  }>;
  [key: string]: unknown;
}

export const fetchUserPreferences = () =>
  apiFetch<{ preferences: UserUiPreferences }>("/system/preferences");

export const saveUserPreferences = (preferences: Partial<UserUiPreferences>) =>
  apiFetch<{ preferences: UserUiPreferences }>("/system/preferences", {
    method: "PUT",
    body: JSON.stringify({ preferences }),
  });

// --- Credit Cards ("Cards" — strictly isolated from Net Worth & Tax) ---
export interface CreditCardPacing {
  cycle_start: string;
  cycle_end: string;
  cycle_start_ym: string;
  cycle_end_ym: string;
  current_cycle_spend: number;
  remaining_waiver_spend: number;
  months_remaining: number;
  required_monthly_spend: number;
  effective_annual_fee_inr: number;
  status_badge: "LTF" | "WAIVER_HIT" | "ON_TRACK" | "ACTION_NEEDED" | "CLOSED";
}

export interface CreditCardItem {
  id: number;
  holder_id: number | null;
  holder_name: string | null;
  name: string;
  issuer_bank: string;
  network: "VISA" | "MASTERCARD" | "RUPAY" | "AMEX" | "DINERS" | "OTHER";
  last_4_digits: string;
  issuance_or_renewal_date: string;
  statement_day: number | null;
  due_day: number | null;
  is_ltf: boolean;
  annual_fee: number;
  include_gst_on_fee: boolean;
  annual_waiver_target: number | null;
  primary_reward_name: string;
  primary_point_value_inr: number;
  secondary_reward_name: string | null;
  secondary_point_value_inr: number | null;
  status: "ACTIVE" | "CLOSED";
  closed_date: string | null;
  closed_reason: string | null;
  notes: string | null;
  card_color: string | null;
  pacing: CreditCardPacing;
  all_time_spend: number;
  all_time_gross_reward_inr: number;
  all_time_friend_giveaway_inr: number;
  all_time_fees_inr: number;
  all_time_net_reward_inr: number;
  all_time_arr_pct: number;
  current_cycle_arr_pct: number;
  latest_log_month: string | null;
}

export interface CreditCardsSummaryResponse {
  counts: { active: number; closed: number };
  kpis: {
    total_spend_all_time: number;
    total_spend_ytd: number;
    total_spend_fy: number;
    total_gross_reward_inr: number;
    total_friend_giveaway_inr: number;
    total_fees_inr: number;
    total_net_reward_inr: number;
    blended_net_arr_pct: number;
    blended_gross_arr_pct: number;
    waivers_hit: number;
    waivers_total: number;
  };
  cards: CreditCardItem[];
  monthly_trend: Array<{
    year_month: string;
    spend: number;
    gross_reward_inr: number;
    net_reward_inr: number;
    net_arr_pct: number;
  }>;
  holders: Array<{ id: number; name: string; pan: string }>;
}

export interface CreditCardLogRow {
  id: number;
  year_month: string;
  total_debits: number;
  reward_points_earned: number;
  secondary_coins_earned: number;
  cashback_earned_inr: number;
  reward_points_given_to_friends: number;
  cashback_given_to_friends_inr: number;
  annual_fee_charged_inr: number;
  notes: string | null;
  primary_point_value_inr: number;
  secondary_point_value_inr: number;
  gross_reward_inr: number;
  friend_giveaway_inr: number;
  net_reward_inr: number;
  gross_arr_pct: number;
  net_arr_pct: number;
}

export interface CreditCardLogGroup {
  label: string;
  is_current?: boolean;
  spend: number;
  gross_reward_inr: number;
  friend_giveaway_inr: number;
  annual_fee_charged_inr: number;
  net_reward_inr: number;
  net_arr_pct: number;
  logs: CreditCardLogRow[];
}

export interface CreditCardDetailResponse {
  card: Omit<
    CreditCardItem,
    | "pacing"
    | "all_time_spend"
    | "all_time_gross_reward_inr"
    | "all_time_friend_giveaway_inr"
    | "all_time_fees_inr"
    | "all_time_net_reward_inr"
    | "all_time_arr_pct"
    | "current_cycle_arr_pct"
    | "latest_log_month"
  >;
  holders?: Array<{ id: number; name: string; pan: string }>;
  pacing: CreditCardPacing;
  grand_total: {
    spend: number;
    gross_reward_inr: number;
    friend_giveaway_inr: number;
    annual_fee_charged_inr: number;
    net_reward_inr: number;
    net_arr_pct: number;
  };
  point_value_history: Array<{
    id: number;
    currency_slot: "PRIMARY" | "SECONDARY";
    value_inr: number;
    effective_from_month: string;
  }>;
  milestones: Array<{
    id: number;
    label: string;
    target_spend: number;
    period_type: "MEMBERSHIP_YEAR" | "CALENDAR_YEAR" | "QUARTER";
    reward_description: string | null;
    current_spend: number;
    progress_pct: number;
    achieved: boolean;
  }>;
  logs: CreditCardLogRow[];
  grouped: {
    calendar_year: CreditCardLogGroup[];
    membership_year: CreditCardLogGroup[];
    fy: CreditCardLogGroup[];
  };
}

export const fetchCreditCardsSummary = (params?: {
  status?: "ACTIVE" | "CLOSED" | "ALL";
  holderId?: number | null;
  includeClosedInTotals?: boolean;
}) => {
  const q = new URLSearchParams();
  if (params?.status) q.set("status", params.status);
  if (params?.holderId) q.set("holder_id", String(params.holderId));
  if (params?.includeClosedInTotals) q.set("include_closed_in_totals", "true");
  const qs = q.toString();
  return apiFetch<CreditCardsSummaryResponse>(`/credit-cards/summary${qs ? `?${qs}` : ""}`);
};

export const createCreditCard = (body: Record<string, unknown>) =>
  apiFetch("/credit-cards", { method: "POST", body: JSON.stringify(body) });

export const updateCreditCard = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/credit-cards/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteCreditCard = (id: number) =>
  apiFetch(`/credit-cards/${id}`, { method: "DELETE" });

export const fetchCreditCardDetail = (id: number) =>
  apiFetch<CreditCardDetailResponse>(`/credit-cards/${id}`);

export const createCreditCardLog = (cardId: number, body: Record<string, unknown>) =>
  apiFetch<{ id: number; year_month: string }>(`/credit-cards/${cardId}/logs`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const updateCreditCardLog = (cardId: number, logId: number, body: Record<string, unknown>) =>
  apiFetch<{ id: number; year_month: string }>(`/credit-cards/${cardId}/logs/${logId}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });

export const upsertCreditCardLog = (cardId: number, body: Record<string, unknown>) =>
  apiFetch(`/credit-cards/${cardId}/logs`, { method: "PUT", body: JSON.stringify(body) });

export const fetchCreditCardLogsByMonth = (yearMonth: string) =>
  apiFetch<{
    year_month: string;
    logs: Record<
      string,
      {
        id: number;
        total_debits: number;
        reward_points_earned: number;
        secondary_coins_earned: number;
        cashback_earned_inr: number;
        reward_points_given_to_friends: number;
        cashback_given_to_friends_inr: number;
        annual_fee_charged_inr: number;
        notes: string | null;
      }
    >;
  }>(`/credit-cards/logs/by-month?year_month=${encodeURIComponent(yearMonth)}`);

export const batchUpsertCreditCardLogs = (body: {
  year_month: string;
  entries: Array<Record<string, unknown>>;
}) => apiFetch<{ saved: number; year_month: string }>("/credit-cards/logs/batch", { method: "POST", body: JSON.stringify(body) });

export const deleteCreditCardLog = (cardId: number, logId: number) =>
  apiFetch(`/credit-cards/${cardId}/logs/${logId}`, { method: "DELETE" });

export const upsertCreditCardPointValue = (cardId: number, body: Record<string, unknown>) =>
  apiFetch(`/credit-cards/${cardId}/point-values`, { method: "POST", body: JSON.stringify(body) });

export const updateCreditCardPointValue = (cardId: number, ruleId: number, body: Record<string, unknown>) =>
  apiFetch(`/credit-cards/${cardId}/point-values/${ruleId}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteCreditCardPointValue = (cardId: number, ruleId: number) =>
  apiFetch(`/credit-cards/${cardId}/point-values/${ruleId}`, { method: "DELETE" });

export const createCreditCardMilestone = (cardId: number, body: Record<string, unknown>) =>
  apiFetch(`/credit-cards/${cardId}/milestones`, { method: "POST", body: JSON.stringify(body) });

export const updateCreditCardMilestone = (cardId: number, milestoneId: number, body: Record<string, unknown>) =>
  apiFetch(`/credit-cards/${cardId}/milestones/${milestoneId}`, { method: "PATCH", body: JSON.stringify(body) });

export const uploadCreditCardCsv = (cardId: number, file: File, dryRun: boolean) => {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("dry_run", String(dryRun));
  return apiFetch<{ parsed_count: number; errors?: string[] }>(`/credit-cards/${cardId}/import-csv`, {
    method: "POST",
    body: fd,
  });
};

export const deleteCreditCardMilestone = (cardId: number, milestoneId: number) =>
  apiFetch(`/credit-cards/${cardId}/milestones/${milestoneId}`, { method: "DELETE" });

// --- Vehicles ("Garage" — strictly isolated from Net Worth & Action Center) ---
export interface VehicleLinkedInsurance {
  id: number;
  policy_name: string;
  insurer: string;
  policy_number: string;
  sum_insured: number;
  premium_amount: number;
  expiry_date: string;
  days_left: number;
  ncb_pct: number | null;
  tpa_or_helpline: string | null;
  status: string;
}

export interface VehicleServiceRuleItem {
  id: number;
  vehicle_id: number;
  component_key: string;
  label: string;
  interval_km: number | null;
  interval_months: number | null;
  alert_days_before: number;
  alert_km_before: number;
  is_active: boolean;
}

export interface VehicleServicePrediction {
  rule_id: number;
  component_key: string;
  label: string;
  last_service_date: string;
  last_service_odo: number;
  is_never_serviced: boolean;
  due_date_by_time: string | null;
  due_odo_by_km: number | null;
  due_date_by_km: string | null;
  effective_due_date: string | null;
  days_until_due: number | null;
  km_until_due: number | null;
  trigger_reason: string;
  severity: "OK" | "UPCOMING" | "DUE_SOON" | "OVERDUE";
  explanation: string;
}

export interface VehicleSummaryItem {
  id: number;
  name: string;
  registration_no: string;
  make: string;
  model: string;
  year: number | null;
  fuel_type: "PETROL" | "DIESEL" | "CNG" | "EV";
  tank_capacity: number | null;
  purchase_date: string | null;
  purchase_odometer: number;
  current_odometer: number | null;
  current_odometer_updated_at: string | null;
  puc_expiry_date: string | null;
  puc_number: string | null;
  rc_expiry_date: string | null;
  is_archived: boolean;
  live_odometer: number;
  effective_odometer_date: string | null;
  is_odometer_stale: boolean;
  km_per_day: number | null;
  estimated_odometer_today: number | null;
  distance_driven: number;
  weighted_mileage_kmpl: number | null;
  gross_total: number;
  net_total: number;
  gross_ppkm: number | null;
  net_ppkm: number | null;
  fuel_count: number;
  service_count: number;
  linked_insurance: VehicleLinkedInsurance | null;
}

export interface FuelSummaryBucket {
  label: string;
  total_distance_km: number;
  total_litres: number;
  total_cost: number;
  weighted_mileage_kmpl: number | null;
  cost_per_km: number | null;
}

export interface VehicleDetailResponse {
  vehicle: {
    id: number;
    name: string;
    registration_no: string;
    make: string;
    model: string;
    year: number | null;
    fuel_type: "PETROL" | "DIESEL" | "CNG" | "EV";
    tank_capacity: number | null;
    purchase_date: string | null;
    purchase_odometer: number;
    current_odometer: number | null;
    current_odometer_updated_at: string | null;
    puc_expiry_date: string | null;
    puc_number: string | null;
    rc_expiry_date: string | null;
    is_archived: boolean;
  };
  live_odometer: number;
  effective_odometer_date: string | null;
  is_odometer_stale: boolean;
  km_per_day: number | null;
  estimated_odometer_today: number | null;
  linked_insurance: VehicleLinkedInsurance | null;
  service_rules: VehicleServiceRuleItem[];
  service_predictions: VehicleServicePrediction[];
  distance_driven: number;
  totals: {
    fuel_total: number;
    fastag_total: number;
    maintenance_total: number;
    accessories_total: number;
    gross_total: number;
    reimbursements_total: number;
    net_total: number;
    gross_ppkm: number | null;
    net_ppkm: number | null;
  };
  fuel_summaries: {
    yearly: FuelSummaryBucket[];
    fy: FuelSummaryBucket[];
    all_time: FuelSummaryBucket[];
  };
  monthly_chart: Array<{
    year_month: string;
    distance_km: number;
    litres: number;
    cost: number;
    mileage_kmpl: number | null;
  }>;
  fuel_logs: Array<{
    id: number;
    date: string;
    odometer: number;
    litres: number;
    total_cost: number;
    price_per_litre: number;
    is_full_tank: boolean;
    missed_previous_fill: boolean;
    distance_km: number | null;
    mileage_kmpl: number | null;
    cost_per_km: number | null;
    fy: string;
    year: number;
    notes: string | null;
  }>;
  fastag_logs: Array<{
    id: number;
    date: string;
    entry_type: "TOLL" | "PARKING" | "ANNUAL_PASS" | "RECHARGE" | "OTHER";
    description: string;
    amount: number;
    pass_expiry_date: string | null;
    notes: string | null;
  }>;
  service_visits: Array<{
    id: number;
    date: string;
    odometer: number;
    title: string;
    workshop: string | null;
    notes: string | null;
    visit_total: number;
    line_items: Array<{
      id: number;
      component_key: string | null;
      item_type: string;
      description: string;
      amount: number;
      occurrence_no: number | null;
      km_since_prev: number | null;
      days_since_prev: number | null;
    }>;
  }>;
  component_summary?: Array<{
    component_key: string;
    count: number;
    last_date: string;
    last_odometer: number;
    km_since_last: number;
  }>;
  accessories: Array<{
    id: number;
    item_name: string;
    date: string;
    amount: number;
    category: string | null;
    notes: string | null;
  }>;
  reimbursements: Array<{
    id: number;
    date: string;
    payer_name: string | null;
    description: string | null;
    amount: number;
    notes: string | null;
  }>;
  notes: Array<{
    id: number;
    title: string;
    content: string;
    tag: string | null;
    is_pinned: boolean;
    updated_at: string;
  }>;
}

export const fetchVehicles = (includeArchived = false) =>
  apiFetch<{ vehicles: VehicleSummaryItem[] }>(`/vehicles${includeArchived ? "?include_archived=true" : ""}`);

export const createVehicle = (body: Record<string, unknown>) =>
  apiFetch("/vehicles", { method: "POST", body: JSON.stringify(body) });

export const updateVehicle = (id: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteVehicle = (id: number) =>
  apiFetch(`/vehicles/${id}`, { method: "DELETE" });

export const fetchVehicleDetail = (id: number) =>
  apiFetch<VehicleDetailResponse>(`/vehicles/${id}`);

export const addFuelLog = (vehicleId: number, body: Record<string, unknown>) =>
  apiFetch<{ id: number; warnings: string[] }>(`/vehicles/${vehicleId}/fuel-logs`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const updateFuelLog = (vehicleId: number, logId: number, body: Record<string, unknown>) =>
  apiFetch<{ id: number; warnings: string[] }>(`/vehicles/${vehicleId}/fuel-logs/${logId}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });

export const deleteFuelLog = (vehicleId: number, logId: number) =>
  apiFetch(`/vehicles/${vehicleId}/fuel-logs/${logId}`, { method: "DELETE" });

export const addFastagLog = (vehicleId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/fastag-logs`, { method: "POST", body: JSON.stringify(body) });

export const updateFastagLog = (vehicleId: number, logId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/fastag-logs/${logId}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteFastagLog = (vehicleId: number, logId: number) =>
  apiFetch(`/vehicles/${vehicleId}/fastag-logs/${logId}`, { method: "DELETE" });

export const addServiceVisit = (vehicleId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/service-visits`, { method: "POST", body: JSON.stringify(body) });

export const updateServiceVisit = (vehicleId: number, visitId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/service-visits/${visitId}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteServiceVisit = (vehicleId: number, visitId: number) =>
  apiFetch(`/vehicles/${vehicleId}/service-visits/${visitId}`, { method: "DELETE" });

export const addVehicleAccessory = (vehicleId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/accessories`, { method: "POST", body: JSON.stringify(body) });

export const updateVehicleAccessory = (vehicleId: number, accId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/accessories/${accId}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteVehicleAccessory = (vehicleId: number, accId: number) =>
  apiFetch(`/vehicles/${vehicleId}/accessories/${accId}`, { method: "DELETE" });

export const addVehicleReimbursement = (vehicleId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/reimbursements`, { method: "POST", body: JSON.stringify(body) });

export const updateVehicleReimbursement = (vehicleId: number, reimbId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/reimbursements/${reimbId}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteVehicleReimbursement = (vehicleId: number, reimbId: number) =>
  apiFetch(`/vehicles/${vehicleId}/reimbursements/${reimbId}`, { method: "DELETE" });

export const addVehicleNote = (vehicleId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/notes`, { method: "POST", body: JSON.stringify(body) });

export const updateVehicleNote = (vehicleId: number, noteId: number, body: Record<string, unknown>) =>
  apiFetch(`/vehicles/${vehicleId}/notes/${noteId}`, { method: "PATCH", body: JSON.stringify(body) });

export const uploadVehicleFuelCsv = (vehicleId: number, file: File, dryRun: boolean) => {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("dry_run", String(dryRun));
  return apiFetch<{ parsed_count: number; errors?: string[] }>(`/vehicles/${vehicleId}/fuel-logs/import-csv`, {
    method: "POST",
    body: fd,
  });
};

export interface SystemStorageResponse {
  config_db_bytes: number;
  cache_db_bytes: number;
  backup_count: number;
  backup_total_bytes: number;
  backups: Array<{
    filename: string;
    size_bytes: number;
    created_at: string;
  }>;
  last_verification?: {
    filename: string;
    ok: boolean;
    detail: string;
    checked_at: string;
  } | null;
}

export const fetchSystemStorage = () => apiFetch<SystemStorageResponse>("/system/storage");

export const optimizeSystemCache = () =>
  apiFetch<SystemStorageResponse & { optimized: boolean }>("/system/optimize", { method: "POST" });

export const verifyLatestBackup = () =>
  apiFetch<
    SystemStorageResponse & {
      verified: boolean;
      verification: NonNullable<SystemStorageResponse["last_verification"]>;
    }
  >("/system/backup/verify-latest", { method: "POST" });

export const deleteNightlyBackup = (filename: string) =>
  apiFetch<SystemStorageResponse & { deleted: string }>(
    `/system/backups/${encodeURIComponent(filename)}`,
    { method: "DELETE" },
  );

export interface SystemBackupConfig {
  enabled: boolean;
  frequency: "DAILY" | "WEEKLY" | "INTERVAL_HOURS";
  hour: number;
  minute: number;
  day_of_week: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
  interval_hours: number;
  keep_last: number;
}

export const fetchBackupConfig = () => apiFetch<SystemBackupConfig>("/system/backup-config");

export const updateBackupConfig = (body: SystemBackupConfig) =>
  apiFetch<SystemBackupConfig>("/system/backup-config", {
    method: "PUT",
    body: JSON.stringify(body),
  });

export const runBackupNow = () =>
  apiFetch<SystemStorageResponse & { created: string }>("/system/backup/run-now", {
    method: "POST",
  });

export interface SystemLogRetentionConfig {
  retention_days: number;
}

export const fetchLogRetention = () =>
  apiFetch<SystemLogRetentionConfig>("/system/log-retention");

export const updateLogRetention = (retention_days: number) =>
  apiFetch<SystemLogRetentionConfig>("/system/log-retention", {
    method: "PUT",
    body: JSON.stringify({ retention_days }),
  });

export const pruneLogsNow = () =>
  apiFetch<{ retention_days: number; audit_deleted: number; sync_deleted: number }>(
    "/system/log-retention/prune-now",
    { method: "POST" },
  );

export interface HttpsStatusResponse {
  configured: boolean;
  https_only: boolean;
  https_port?: number;
  sans: string[];
  leaf_expires_at: string | null;
  ca_expires_at: string | null;
  ca_fingerprint_sha256: string | null;
  urls_input?: string | null;
}

export const fetchHttpsStatus = () =>
  apiFetch<HttpsStatusResponse>("/system/https/status");

export const generateHttpsCert = (urls: string) =>
  apiFetch<HttpsStatusResponse>("/system/https/generate", {
    method: "POST",
    body: JSON.stringify({ urls }),
  });

export const updateHttpsSettings = (https_only: boolean) =>
  apiFetch<HttpsStatusResponse>("/system/https/settings", {
    method: "PUT",
    body: JSON.stringify({ https_only }),
  });

export const deleteVehicleNote = (vehicleId: number, noteId: number) =>
  apiFetch(`/vehicles/${vehicleId}/notes/${noteId}`, { method: "DELETE" });

export const updateVehicleOdometer = (
  vehicleId: number,
  body: { odometer: number; updated_at?: string | null },
) =>
  apiFetch<{ ok: boolean; current_odometer: number; current_odometer_updated_at: string }>(
    `/vehicles/${vehicleId}/odometer`,
    { method: "PATCH", body: JSON.stringify(body) },
  );

export const updateVehiclePuc = (
  vehicleId: number,
  body: { puc_expiry_date: string; puc_number?: string | null },
) =>
  apiFetch<{ ok: boolean; puc_expiry_date: string; puc_number: string | null }>(
    `/vehicles/${vehicleId}/puc`,
    { method: "PATCH", body: JSON.stringify(body) },
  );

export const createVehicleServiceRule = (
  vehicleId: number,
  body: Omit<VehicleServiceRuleItem, "id" | "vehicle_id">,
) =>
  apiFetch<VehicleServiceRuleItem>(`/vehicles/${vehicleId}/service-rules`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const updateVehicleServiceRule = (
  vehicleId: number,
  ruleId: number,
  body: Partial<Omit<VehicleServiceRuleItem, "id" | "vehicle_id">>,
) =>
  apiFetch<VehicleServiceRuleItem>(`/vehicles/${vehicleId}/service-rules/${ruleId}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });

export const deleteVehicleServiceRule = (vehicleId: number, ruleId: number) =>
  apiFetch(`/vehicles/${vehicleId}/service-rules/${ruleId}`, { method: "DELETE" });

// --- Standalone Insurance ---
export type InsurancePolicyType =
  | "HEALTH"
  | "TERM_LIFE"
  | "LIFE_ENDOWMENT"
  | "MOTOR"
  | "HOME"
  | "PERSONAL_ACCIDENT"
  | "TRAVEL"
  | "OTHER";

export type InsuranceFrequency =
  | "ANNUAL"
  | "SEMI_ANNUAL"
  | "QUARTERLY"
  | "MONTHLY"
  | "SINGLE"
  | "MULTI_YEAR";

export interface InsuranceRenewalItem {
  id: number;
  policy_id: number;
  renewal_date: string;
  new_expiry_date: string;
  premium_paid: number;
  sum_insured: number | null;
  ncb_pct: number | null;
  notes: string | null;
  created_at: string;
}

export interface InsurancePolicyItem {
  id: number;
  holder_id: number | null;
  holder_name: string | null;
  vehicle_id: number | null;
  vehicle_name: string | null;
  vehicle_registration_no: string | null;
  policy_type: InsurancePolicyType;
  policy_name: string;
  insurer: string;
  policy_number: string;
  covered_members: string | null;
  sum_insured: number;
  premium_amount: number;
  annualized_premium: number;
  premium_frequency: InsuranceFrequency;
  start_date: string;
  expiry_date: string;
  grace_period_days: number;
  alert_days_before: number;
  nominee_name: string | null;
  ncb_pct: number | null;
  tpa_or_helpline: string | null;
  status: "ACTIVE" | "EXPIRED" | "ARCHIVED";
  computed_state: "ACTIVE" | "EXPIRING_SOON" | "GRACE_PERIOD" | "EXPIRED" | "ARCHIVED";
  days_left: number;
  notes: string | null;
  renewals: InsuranceRenewalItem[];
}

export interface InsuranceListResponse {
  kpis: {
    active_count: number;
    archived_count: number;
    annualized_premium: number;
    expiring_90d_count: number;
    health_cover_total: number;
    term_cover_total: number;
  };
  policies: InsurancePolicyItem[];
  holders: Array<{ id: number; name: string; pan: string }>;
  vehicles: Array<{ id: number; name: string; registration_no: string }>;
}

export const fetchInsurancePolicies = (params?: {
  status?: string;
  policy_type?: string;
  holder_id?: number | null;
  vehicle_id?: number | null;
  q?: string;
}) => {
  const q = new URLSearchParams();
  if (params?.status) q.set("status", params.status);
  if (params?.policy_type) q.set("policy_type", params.policy_type);
  if (params?.holder_id) q.set("holder_id", String(params.holder_id));
  if (params?.vehicle_id) q.set("vehicle_id", String(params.vehicle_id));
  if (params?.q) q.set("q", params.q);
  const qs = q.toString();
  return apiFetch<InsuranceListResponse>(`/insurance${qs ? `?${qs}` : ""}`);
};

export const createInsurancePolicy = (body: Record<string, unknown>) =>
  apiFetch<{ id: number }>("/insurance", { method: "POST", body: JSON.stringify(body) });

export const updateInsurancePolicy = (id: number, body: Record<string, unknown>) =>
  apiFetch<{ ok: boolean }>(`/insurance/${id}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteInsurancePolicy = (id: number) =>
  apiFetch<{ ok: boolean }>(`/insurance/${id}`, { method: "DELETE" });

export const renewInsurancePolicy = (
  id: number,
  body: {
    renewal_date: string;
    new_expiry_date: string;
    premium_paid: number;
    sum_insured?: number | null;
    ncb_pct?: number | null;
    notes?: string | null;
  },
) => apiFetch<{ ok: boolean }>(`/insurance/${id}/renew`, { method: "POST", body: JSON.stringify(body) });

export const exportInsuranceCsvUrl = () => `${API_BASE}/insurance/export-csv`;

// --- WAN / LAN Connectivity ---
export interface ConnectivityStatus {
  wan_online: boolean;
  circuit_open: boolean;
  checked_at: string | null;
  last_error: string | null;
  last_successful_sync_at: string | null;
}

export const fetchConnectivityStatus = () =>
  apiFetch<ConnectivityStatus>("/system/connectivity");

export const checkConnectivityNow = () =>
  apiFetch<ConnectivityStatus>("/system/connectivity/check", { method: "POST" });

export function prefetchCommonRoutes(): void {
  if (typeof window === "undefined" || _ACTIVE_CACHE_USER_ID === null) return;
  if (typeof document !== "undefined" && document.hidden) return;
  const run = () => {
    void fetchActionCenter().catch(() => {});
    void fetchInsurancePolicies({ status: "ACTIVE" }).catch(() => {});
    void fetchMfHoldings(null, false, false, "ALL").catch(() => {});
  };
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof w.requestIdleCallback === "function") {
    w.requestIdleCallback(run, { timeout: 2500 });
  } else {
    setTimeout(run, 1200);
  }
}
