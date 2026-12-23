export interface FormatINROptions {
  decimals?: number;
  showSign?: boolean;
  showSymbol?: boolean;
}

const indianFormatters = new Map<number, Intl.NumberFormat>();

function getIndianFormatter(decimals: number): Intl.NumberFormat {
  let fmt = indianFormatters.get(decimals);
  if (!fmt) {
    fmt = new Intl.NumberFormat("en-IN", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    indianFormatters.set(decimals, fmt);
  }
  return fmt;
}

/**
 * Format an amount strictly in Indian numbering system (en-IN):
 * e.g., 1234567 -> ₹12,34,567
 */
export function formatINR(
  value: number | string | null | undefined,
  options: FormatINROptions = {},
): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const num = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(num)) {
    return "—";
  }
  const { decimals = 0, showSign = false, showSymbol = true } = options;
  const absFormatted = getIndianFormatter(decimals).format(Math.abs(num));
  const symbol = showSymbol ? "₹" : "";
  if (num < 0) {
    return `-${symbol}${absFormatted}`;
  }
  if (showSign && num > 0) {
    return `+${symbol}${absFormatted}`;
  }
  return `${symbol}${absFormatted}`;
}

/**
 * Compact Indian currency format:
 * >= 1 Crore -> ₹1.25 Cr
 * >= 1 Lakh  -> ₹45.20 L
 * >= 1,000   -> ₹18.5 K
 * < 1,000    -> ₹850
 */
export function formatINRCompact(
  value: number | string | null | undefined,
  showSign = false,
): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const num = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(num)) {
    return "—";
  }
  const abs = Math.abs(num);
  const sign = num < 0 ? "-" : showSign && num > 0 ? "+" : "";

  if (abs >= 1_00_00_000) {
    const cr = abs / 1_00_00_000;
    return `${sign}₹${cr.toFixed(cr >= 100 ? 1 : 2)} Cr`;
  }
  if (abs >= 1_00_000) {
    const lakh = abs / 1_00_000;
    return `${sign}₹${lakh.toFixed(lakh >= 100 ? 1 : 2)} L`;
  }
  if (abs >= 1_000) {
    const k = abs / 1_000;
    return `${sign}₹${k.toFixed(1)} K`;
  }
  return `${sign}₹${Math.round(abs).toLocaleString("en-IN")}`;
}

export function formatPercent(
  value: number | string | null | undefined,
  decimals = 2,
  showSign = true,
): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const num = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(num)) {
    return "—";
  }
  const sign = showSign && num > 0 ? "+" : "";
  return `${sign}${num.toFixed(decimals)}%`;
}

export function getTodayIST(dateInput: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(dateInput);
  const y = parts.find((p) => p.type === "year")?.value ?? String(dateInput.getFullYear());
  const m = parts.find((p) => p.type === "month")?.value ?? String(dateInput.getMonth() + 1).padStart(2, "0");
  const d = parts.find((p) => p.type === "day")?.value ?? String(dateInput.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getCurrentYearMonthIST(dateInput: Date = new Date()): string {
  return getTodayIST(dateInput).slice(0, 7);
}

export function formatYearMonthIN(ym: string | null | undefined): string {
  if (!ym) return "—";
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!m) return ym;
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const idx = Number(m[2]) - 1;
  return `${names[idx] ?? m[2]} ${m[1]}`;
}

export function getIndianFY(dateInput: Date | string = new Date()): string {
  const d = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(d);

  const year = Number(parts.find((p) => p.type === "year")?.value ?? d.getFullYear());
  const month = Number(parts.find((p) => p.type === "month")?.value ?? d.getMonth() + 1);
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, "0");
  return `FY ${startYear}-${endShort}`;
}

export function formatDateIN(dateInput: Date | string | null | undefined): string {
  if (!dateInput) return "—";
  if (typeof dateInput === "string") {
    const trimmed = dateInput.trim();
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (isoMatch) {
      return `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}`;
    }
  }
  const d = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  })
    .format(d)
    .replace(/\//g, "-");
}

/**
 * Parse user-entered Indian date string (DD-MM-YYYY, DD/MM/YYYY, DDMMYYYY, or YYYY-MM-DD)
 * into a validated YYYY-MM-DD ISO string, returning null if invalid.
 */
export function parseDateINToISO(raw: string): string | null {
  const s = raw.trim();
  let dd = 0;
  let mm = 0;
  let yyyy = 0;

  let m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(s);
  if (m) {
    dd = Number(m[1]);
    mm = Number(m[2]);
    yyyy = Number(m[3]);
  } else if ((m = /^(\d{2})(\d{2})(\d{4})$/.exec(s))) {
    dd = Number(m[1]);
    mm = Number(m[2]);
    yyyy = Number(m[3]);
  } else if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) {
    yyyy = Number(m[1]);
    mm = Number(m[2]);
    dd = Number(m[3]);
  } else {
    return null;
  }

  if (yyyy < 1900 || yyyy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return null;
  }
  const probe = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (
    probe.getUTCFullYear() !== yyyy ||
    probe.getUTCMonth() !== mm - 1 ||
    probe.getUTCDate() !== dd
  ) {
    return null;
  }
  return `${String(yyyy).padStart(4, "0")}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/**
 * Exact Indian LTCG anniversary rule matching backend dateutil.relativedelta:
 * Returns true strictly when (purchase_date + ltcgMonths) < eval_date.
 */
export function isLtcgEligible(
  purchaseIso: string,
  evalIso: string,
  ltcgMonths = 12,
): boolean {
  const pm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(purchaseIso.trim());
  const em = /^(\d{4})-(\d{2})-(\d{2})$/.exec(evalIso.trim());
  if (!pm || !em) return false;
  const py = Number(pm[1]);
  const pMo = Number(pm[2]);
  const pd = Number(pm[3]);
  const totalMonths = py * 12 + (pMo - 1) + ltcgMonths;
  const ty = Math.floor(totalMonths / 12);
  const tMo = (totalMonths % 12) + 1;
  const maxDay = new Date(Date.UTC(ty, tMo, 0)).getUTCDate();
  const td = Math.min(pd, maxDay);
  const anniversaryIso = `${String(ty).padStart(4, "0")}-${String(tMo).padStart(2, "0")}-${String(td).padStart(2, "0")}`;
  return anniversaryIso < evalIso.trim();
}
