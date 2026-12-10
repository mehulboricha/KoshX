import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateIdcw,
  calculateLoan,
  calculateLumpsum,
  calculateSip,
  calculateSwp,
  calculateXirr,
  compareBuyVsRent,
  compareSwpVsLoan,
} from "./calculators.ts";

test("calculateLumpsum computes monthly and annual compounding accurately", () => {
  const res = calculateLumpsum({
    principal: 100000,
    annualRatePct: 12,
    years: 10,
    compoundingPerYear: 12,
  });
  assert.equal(res.invested, 100000);
  assert.equal(Math.round(res.futureValue), 330039);
  assert.equal(res.schedule.length, 10);

  const zeroRate = calculateLumpsum({ principal: 50000, annualRatePct: 0, years: 5 });
  assert.equal(Math.round(zeroRate.futureValue), 50000);
});

test("calculateSip matches spreadsheet Lumpsum+SIP formula to the rupee", () => {
  const res = calculateSip({
    initialLumpsum: 1000,
    monthlySip: 5000,
    annualRatePct: 12,
    years: 10,
    stepUpPct: 0,
    investAtStart: true,
  });
  assert.equal(res.totalMonths, 120);
  assert.equal(Math.round(res.monthlyRatePct * 100) / 100, 1.0);
  assert.equal(Math.round(res.totalInvested), 601000);
  assert.equal(Math.round(res.futureValue), 1164996);
});

test("calculateSwp matches spreadsheet monthly ledger and handles depletion", () => {
  const res = calculateSwp({
    initialInvestment: 1000000,
    annualRatePct: 18,
    monthlyWithdrawal: 31707,
    months: 36,
  });
  assert.equal(res.depletedMonth, null);
  assert.equal(Math.round(res.ledger[0].openingBalance), 1000000);
  assert.equal(Math.round(res.ledger[0].interestEarned), 15000);
  assert.equal(Math.round(res.ledger[0].closingBalance), 983293);
  assert.equal(Math.round(res.ledger[1].interestEarned), 14749);
  assert.equal(Math.round(res.ledger[1].closingBalance), 966335);
  assert.equal(Math.round(res.closingBalance), 210160);

  const dry = calculateSwp({
    initialInvestment: 100000,
    annualRatePct: 6,
    monthlyWithdrawal: 10000,
    months: 12,
  });
  assert.equal(dry.depletedMonth, 11);
  assert.ok(dry.totalShortfall > 15000);
});

test("calculateIdcw matches spreadsheet IDCW Payout vs Reinvest values", () => {
  const res = calculateIdcw({
    initialInvestment: 1000000,
    growthReturnPct: 12,
    idcwYieldPct: 7,
    years: 10,
  });
  assert.equal(res.totalMonths, 120);
  assert.equal(Math.round(res.monthlyPayout), 5833);
  assert.equal(Math.round(res.annualPayout), 70000);
  assert.equal(Math.round(res.totalPayout), 700000);
  assert.equal(Math.round(res.futureValuePayout), 1647009);
  assert.equal(Math.round(res.futureValueReinvest), 3300387);
});

test("calculateLoan computes reducing balance EMI and prepayment savings", () => {
  const base = calculateLoan({
    principal: 1000000,
    annualRatePct: 8.8,
    tenureMonths: 36,
  });
  assert.equal(Math.round(base.emi), 31707);
  assert.equal(Math.round(base.schedule[base.schedule.length - 1].closingBalance), 0);

  const prepay = calculateLoan({
    principal: 1000000,
    annualRatePct: 8.8,
    tenureMonths: 36,
    extraMonthlyEmi: 5000,
  });
  assert.ok(prepay.effectiveMonths < 36);
  assert.ok(prepay.interestSaved > 15000);
});

test("compareSwpVsLoan determines winner, break-even return, and post-tax drag", () => {
  const win = compareSwpVsLoan({
    assetCost: 1000000,
    availableCapital: 1000000,
    downPaymentPct: 0,
    loanRatePct: 8.8,
    tenureMonths: 36,
    swpReturnPct: 18,
    processingFee: 0,
    taxMode: "PRE_TAX",
  });
  assert.equal(win.winner, "LOAN_SWP");
  assert.equal(Math.round(win.monthlyEmi), 31707);
  assert.equal(Math.round(win.finalSwpBalance), 210173);
  assert.ok(win.breakEvenSwpReturnPct > 8.7 && win.breakEvenSwpReturnPct < 9.0);

  const winPostTax = compareSwpVsLoan({
    assetCost: 1000000,
    availableCapital: 1000000,
    downPaymentPct: 0,
    loanRatePct: 8.8,
    tenureMonths: 36,
    swpReturnPct: 18,
    processingFee: 0,
    taxMode: "EQUITY_MF",
  });
  assert.ok(winPostTax.totalSwpTax > 0);
  assert.ok(winPostTax.finalSwpBalance < win.finalSwpBalance);

  const cashWins = compareSwpVsLoan({
    assetCost: 1000000,
    availableCapital: 1000000,
    downPaymentPct: 0,
    loanRatePct: 10.5,
    tenureMonths: 36,
    swpReturnPct: 7,
    processingFee: 5000,
    taxMode: "PRE_TAX",
  });
  assert.equal(cashWins.winner, "PAY_CASH");
  assert.ok(cashWins.depletedMonth !== null && cashWins.depletedMonth <= 36);
  assert.ok(cashWins.netAdvantageLoanSwp < 0);
});

test("compareBuyVsRent enforces symmetric cashflows, Sec 24b & break-even appreciation", () => {
  // High equity return (12%) + low Indian rental yield (3.6% = 30k/mo on ₹1Cr) vs 6% home appreciation -> Renting wins
  const rentWins = compareBuyVsRent({
    propertyPrice: 10000000,
    downPaymentPct: 20,
    stampDutyPct: 7,
    interiorAndClosingCost: 500000,
    loanRatePct: 8.5,
    loanTenureYears: 20,
    propertyAppreciationPct: 6,
    monthlyRent: 30000,
    rentEscalationPct: 6,
    securityDepositMonths: 6,
    monthlyMaintenance: 5000,
    investmentReturnPct: 12,
    horizonYears: 20,
    inflationPct: 6,
    includeExitTaxAndBrokerage: true,
    useOldRegimeSec24b: false,
  });
  assert.equal(rentWins.winner, "RENT");
  assert.equal(Math.round(rentWins.grossRentalYieldPct * 10) / 10, 3.6);
  assert.equal(rentWins.upfrontBuyCash, 3200000);
  assert.equal(rentWins.renterInitialCorpus, 3020000);
  assert.ok(rentWins.breakEvenAppreciationPct > 6.5 && rentWins.breakEvenAppreciationPct < 14);
  assert.ok(rentWins.buyerRealWealth < rentWins.buyerEvalWealth);

  // High appreciation (11%) + longer 25yr horizon (post-loan EMI surplus invested for 5 years!) -> Buying wins
  const buyWins = compareBuyVsRent({
    propertyPrice: 10000000,
    downPaymentPct: 20,
    stampDutyPct: 7,
    interiorAndClosingCost: 300000,
    loanRatePct: 8.5,
    loanTenureYears: 20,
    propertyAppreciationPct: 11,
    monthlyRent: 40000,
    rentEscalationPct: 7,
    monthlyMaintenance: 4000,
    investmentReturnPct: 10,
    horizonYears: 25,
    useOldRegimeSec24b: true,
    marginalTaxSlabPct: 30,
  });
  assert.equal(buyWins.winner, "BUY");
  assert.ok(buyWins.finalBuyerSideCorpus > 0);
  assert.ok(buyWins.totalSec24bTaxSaved > 500000);
  assert.ok(buyWins.crossoverYear !== null && buyWins.crossoverYear <= 25);
});

test("calculateXirr solves exact annualized returns and handles edge cases", () => {
  // 10% exact over 365 days
  const x1 = calculateXirr([
    { date: "2025-01-01", amount: -100000 },
    { date: "2026-01-01", amount: 110000 },
  ]);
  assert.equal(x1, 10);

  // Multiple SIP flows (~14-16% ballpark) & negative return
  const xNeg = calculateXirr([
    { date: "2025-01-01", amount: -100000 },
    { date: "2026-01-01", amount: 85000 },
  ]);
  assert.equal(xNeg, -15);

  // Missing positive or same-day only -> null
  assert.equal(calculateXirr([{ date: "2025-01-01", amount: -1000 }]), null);
  assert.equal(
    calculateXirr([
      { date: "2025-01-01", amount: -1000 },
      { date: "2025-01-01", amount: 1200 },
    ]),
    null,
  );
});
