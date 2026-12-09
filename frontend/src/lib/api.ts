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
    total_assets: number;
    total_liabilities: number;
    invested_value: number;
    current_value: number;
    unrealized_gain: number;
    current_xirr_pct: number | null;
    all_time_xirr_pct: number | null;
    all_time_absolute_return: number;
    emergency_fund_runway_months: number;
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
  is_exited: boolean;
}

export interface MfDeepDive {
  asset: {
    id: number;
    name: string;
    amfi_code: string;
    amc: string | null;
    latest_nav: number;
    equity_pct?: number;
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
  realized_ltcg_in_fy: number;
  remaining_exemption: number;
  total_eligible_ltcg: number;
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
    holder_name: string;
    scheme_name: string;
    folio: string;
    purchase_date: string;
    units_to_redeem: number;
    redeem_amount: number;
    harvested_ltcg: number;
  }>;
}

export interface GoldSummary {
  ibja_999_price: number;
  ibja_999_date: string | null;
  ibja_history_start?: string | null;
  ibja_history_count?: number;
  ibja_history_series?: Array<{ date: string; price: number }>;
  total_24k_grams: number;
  total_value_inr: number;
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

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const isForm = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(isForm ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers || {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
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
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const fetchHealth = () => apiFetch<HealthResponse>("/health");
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

export const fetchMfHoldings = (holderId?: number | null, includeExited = true, includeEquity = false) => {
  const q = new URLSearchParams({
    include_exited: String(includeExited),
    include_equity: String(includeEquity),
  });
  if (holderId) q.set("holder_id", String(holderId));
  return apiFetch<{ holdings: MfHolding[] }>(`/mutual-funds/holdings?${q.toString()}`);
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

export const fetchGoldSummary = (holderId?: number | null) => {
  const q = new URLSearchParams();
  if (holderId) q.set("holder_id", String(holderId));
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
  while (current.status === "RUNNING") {
    await new Promise((r) => setTimeout(r, 350));
    current = await fetchSyncJobStatus(current.job_id);
    onProgress?.(current);
  }
  if (current.status === "FAILED") {
    throw new Error(current.error || current.message || "Price sync failed");
  }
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
  while (current.status === "RUNNING") {
    await new Promise((r) => setTimeout(r, 350));
    current = await fetchCasImportStatus(current.job_id);
    onProgress?.(current);
  }
  if (current.status === "FAILED" || !current.result) {
    throw new Error(current.error || current.message || "CAS import failed");
  }
  return current.result;
}

export const fetchAssets = (assetClass?: string) =>
  apiFetch<AssetItem[]>(`/assets${assetClass ? `?asset_class=${encodeURIComponent(assetClass)}` : ""}`);

export const createAsset = (body: Omit<AssetItem, "id">) =>
  apiFetch<AssetItem>("/assets", { method: "POST", body: JSON.stringify(body) });

export const updateAsset = (
  id: number,
  body: Partial<Pick<AssetItem, "symbol_or_amfi_code" | "name" | "isin" | "amc_or_issuer" | "equity_pct" | "debt_pct" | "gold_pct" | "metadata_json">>,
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
    target_date: string;
    current_funded: number;
    progress_pct: number;
    shortfall: number;
  }>;
}

export interface NomineesResponse {
  entries: Array<{
    entity_type: "BANK_ACCOUNT" | "FD" | "PPF_EPF" | "TRANSACTION_FOLIO";
    entity_id: number;
    holder_name: string;
    category: string;
    account_or_folio: string;
    nominee_name: string | null;
    is_missing: boolean;
  }>;
  total_count: number;
  missing_count: number;
}

export interface PanTimelineResponse {
  holders: Array<{ id: number; name: string; pan: string }>;
  series: Array<{
    date: string;
    consolidated: number;
    invested: number;
    holders: Record<string, number>;
  }>;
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

export const fetchPanTimeline = () => apiFetch<PanTimelineResponse>("/portfolio/pan-timeline");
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
}

export interface ActionCenterResponse {
  count: number;
  alerts: Array<{
    category: string;
    severity: "emerald" | "amber" | "rose";
    title: string;
    detail: string;
    href: string;
  }>;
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

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: "ADMIN" | "USER";
  is_active: boolean;
  totp_enabled: boolean;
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
  return apiFetch<{ restored: boolean; counts: Record<string, number> }>("/system/restore/json", {
    method: "POST",
    body: fd,
  });
};
