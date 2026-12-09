import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateIdcw,
  calculateLoan,
  calculateLumpsum,
  calculateSip,
  calculateSwp,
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
