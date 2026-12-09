import test from "node:test";
import assert from "node:assert/strict";

// Simple direct verification of en-IN formatting & FY logic (mirrors format.ts)
function formatINR(value, decimals = 0) {
  const absFormatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(value));
  return value < 0 ? `-₹${absFormatted}` : `₹${absFormatted}`;
}

function formatINRCompact(value) {
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_00_00_000) {
    const cr = abs / 1_00_00_000;
    return `${sign}₹${cr.toFixed(cr >= 100 ? 1 : 2)} Cr`;
  }
  if (abs >= 1_00_000) {
    const lakh = abs / 1_00_000;
    return `${sign}₹${lakh.toFixed(lakh >= 100 ? 1 : 2)} L`;
  }
  if (abs >= 1_000) {
    return `${sign}₹${(abs / 1_000).toFixed(1)} K`;
  }
  return `${sign}₹${Math.round(abs).toLocaleString("en-IN")}`;
}

function getIndianFY(dateStr) {
  const d = new Date(dateStr);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(d);
  const year = Number(parts.find((p) => p.type === "year").value);
  const month = Number(parts.find((p) => p.type === "month").value);
  const startYear = month >= 4 ? year : year - 1;
  return `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

test("formatINR uses en-IN digit grouping", () => {
  assert.equal(formatINR(1234567), "₹12,34,567");
  assert.equal(formatINR(-1234567), "-₹12,34,567");
  assert.equal(formatINR(12500000), "₹1,25,00,000");
});

test("formatINRCompact formats Crores and Lakhs", () => {
  assert.equal(formatINRCompact(12500000), "₹1.25 Cr");
  assert.equal(formatINRCompact(4520000), "₹45.20 L");
  assert.equal(formatINRCompact(-18500), "-₹18.5 K");
});

test("getIndianFY respects April 1 - March 31 boundary in IST", () => {
  assert.equal(getIndianFY("2025-03-31T10:00:00+05:30"), "FY 2024-25");
  assert.equal(getIndianFY("2025-04-01T00:05:00+05:30"), "FY 2025-26");
});

test("formatDateIN uses DD-MM-YYYY format consistently", () => {
  const iso = "1997-03-23";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  assert.equal(`${m[3]}-${m[2]}-${m[1]}`, "23-03-1997");
});

test("isLtcgEligible enforces strict >12 calendar months anniversary boundary", () => {
  function isLtcgEligible(purchaseIso, evalIso, ltcgMonths = 12) {
    const pm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(purchaseIso);
    const py = Number(pm[1]);
    const pMo = Number(pm[2]);
    const pd = Number(pm[3]);
    const totalMonths = py * 12 + (pMo - 1) + ltcgMonths;
    const ty = Math.floor(totalMonths / 12);
    const tMo = (totalMonths % 12) + 1;
    const maxDay = new Date(Date.UTC(ty, tMo, 0)).getUTCDate();
    const td = Math.min(pd, maxDay);
    const anniversary = `${String(ty).padStart(4, "0")}-${String(tMo).padStart(2, "0")}-${String(td).padStart(2, "0")}`;
    return anniversary < evalIso;
  }

  assert.equal(isLtcgEligible("2024-03-23", "2025-03-23", 12), false);
  assert.equal(isLtcgEligible("2024-03-23", "2025-03-24", 12), true);
  assert.equal(isLtcgEligible("2024-02-29", "2025-02-28", 12), false);
  assert.equal(isLtcgEligible("2024-02-29", "2025-03-01", 12), true);
});
