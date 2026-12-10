export interface LumpsumInput {
  principal: number;
  annualRatePct: number;
  years: number;
  compoundingPerYear?: number;
  inflationPct?: number;
}

export interface LumpsumYearRow {
  year: number;
  invested: number;
  interestEarned: number;
  closingBalance: number;
  realBalance: number;
}

export interface LumpsumResult {
  invested: number;
  futureValue: number;
  wealthGained: number;
  absoluteReturnPct: number;
  realFutureValue: number;
  schedule: LumpsumYearRow[];
}

export interface SipInput {
  initialLumpsum?: number;
  monthlySip: number;
  annualRatePct: number;
  years: number;
  stepUpPct?: number;
  investAtStart?: boolean;
  inflationPct?: number;
}

export interface SipYearRow {
  year: number;
  annualContribution: number;
  cumulativeInvested: number;
  interestEarned: number;
  closingBalance: number;
  realBalance: number;
}

export interface SipResult {
  totalMonths: number;
  monthlyRatePct: number;
  totalLumpsumInvested: number;
  totalSipInvested: number;
  totalInvested: number;
  futureValue: number;
  wealthGained: number;
  absoluteReturnPct: number;
  realFutureValue: number;
  schedule: SipYearRow[];
}

export interface SwpInput {
  initialInvestment: number;
  annualRatePct: number;
  monthlyWithdrawal: number;
  months: number;
  stepUpPct?: number;
  taxPct?: number;
}

export interface SwpLedgerRow {
  month: number;
  openingBalance: number;
  interestEarned: number;
  scheduledWithdrawal: number;
  actualWithdrawal: number;
  taxDeducted: number;
  closingBalance: number;
  shortfall: number;
  cumulativeWithdrawn: number;
  cumulativeInterest: number;
}

export interface SwpResult {
  monthlyRatePct: number;
  initialInvestment: number;
  closingBalance: number;
  totalScheduledWithdrawal: number;
  totalWithdrawn: number;
  totalInterestEarned: number;
  totalTaxPaid: number;
  totalShortfall: number;
  depletedMonth: number | null;
  sustainabilityMonths: number | null; // null => perpetual
  ledger: SwpLedgerRow[];
}

export interface IdcwInput {
  initialInvestment: number;
  growthReturnPct: number;
  idcwYieldPct: number;
  years: number;
  taxSlabPct?: number;
}

export interface IdcwYearRow {
  year: number;
  payoutCorpus: number;
  annualPayout: number;
  cumulativePayout: number;
  payoutTotalWealth: number;
  reinvestCorpus: number;
}

export interface IdcwResult {
  totalMonths: number;
  monthlyRorPct: number;
  monthlyIdcwYieldPct: number;
  monthlyPayout: number;
  annualPayout: number;
  totalPayout: number;
  futureValuePayout: number;
  totalWealthPayoutOption: number;
  futureValueReinvest: number;
  postTaxPayoutNetIncome: number;
  postTaxPayoutTotalWealth: number;
  postTaxReinvestWealth: number;
  schedule: IdcwYearRow[];
}

export interface LoanCalcInput {
  principal: number;
  annualRatePct: number;
  tenureMonths: number;
  extraMonthlyEmi?: number;
  annualPrepayment?: number;
}

export interface LoanAmortRow {
  month: number;
  openingBalance: number;
  emi: number;
  principalPaid: number;
  interestPaid: number;
  extraPaid: number;
  closingBalance: number;
}

export interface LoanCalcResult {
  emi: number;
  baselineTotalInterest: number;
  baselineTotalPayment: number;
  totalInterest: number;
  totalPayment: number;
  effectiveMonths: number;
  interestSaved: number;
  monthsSaved: number;
  schedule: LoanAmortRow[];
}

export type SwpLoanTaxMode = "PRE_TAX" | "EQUITY_MF" | "SLAB_TAX";

export interface SwpVsLoanInput {
  assetCost: number;
  availableCapital: number;
  downPaymentPct?: number;
  loanRatePct: number;
  tenureMonths: number;
  swpReturnPct: number;
  processingFee?: number;
  taxMode?: SwpLoanTaxMode;
  slabTaxPct?: number;
}

export interface SwpVsLoanRow {
  month: number;
  swpOpening: number;
  swpInterest: number;
  swpWithdrawal: number;
  swpTax: number;
  swpClosing: number;
  loanOpening: number;
  emiPaid: number;
  loanPrincipalPaid: number;
  loanInterestPaid: number;
  loanClosing: number;
  netPosition: number;
  shortfall: number;
}

export interface SwpVsLoanResult {
  winner: "LOAN_SWP" | "PAY_CASH" | "TIE";
  downPayment: number;
  loanPrincipal: number;
  swpInitialCorpus: number;
  processingFee: number;
  monthlyEmi: number;
  totalLoanPayment: number;
  totalLoanInterest: number;
  totalSwpInterest: number;
  totalSwpTax: number;
  totalShortfall: number;
  finalSwpBalance: number;
  netAdvantageLoanSwp: number;
  breakEvenSwpReturnPct: number;
  depletedMonth: number | null;
  savedEmiSipValue: number;
  ledger: SwpVsLoanRow[];
}

export interface BuyVsRentInput {
  propertyPrice: number;
  downPaymentPct?: number;
  stampDutyPct?: number;
  interiorAndClosingCost?: number;
  loanRatePct: number;
  loanTenureYears: number;
  propertyAppreciationPct: number;
  monthlyRent: number;
  rentEscalationPct: number;
  securityDepositMonths?: number;
  monthlyMaintenance?: number;
  maintenanceEscalationPct?: number;
  investmentReturnPct: number;
  horizonYears: number;
  inflationPct?: number;
  includeExitTaxAndBrokerage?: boolean;
  useOldRegimeSec24b?: boolean;
  marginalTaxSlabPct?: number;
}

export interface BuyVsRentYearRow {
  year: number;
  homeValue: number;
  loanRemaining: number;
  annualEmiPaid: number;
  annualMaintPaid: number;
  annualTaxSaved: number;
  annualRentPaid: number;
  buyerSideCorpus: number;
  renterCorpus: number;
  buyerGrossNetWorth: number;
  renterGrossNetWorth: number;
  buyerPostTaxNetWorth: number;
  renterPostTaxNetWorth: number;
  buyerEvalWealth: number;
  renterEvalWealth: number;
  netAdvantageBuy: number;
  monthlyBuyOutflowEnd: number;
  monthlyRentOutflowEnd: number;
}

export interface BuyVsRentResult {
  winner: "BUY" | "RENT" | "TIE";
  downPayment: number;
  stampDutyCost: number;
  interiorAndClosingCost: number;
  upfrontBuyCash: number;
  loanPrincipal: number;
  monthlyEmi: number;
  grossRentalYieldPct: number;
  securityDeposit: number;
  renterInitialCorpus: number;
  totalInterestPaid: number;
  totalMaintenancePaid: number;
  totalSec24bTaxSaved: number;
  totalRentPaid: number;
  finalHomeValue: number;
  finalLoanRemaining: number;
  finalBuyerSideCorpus: number;
  finalRenterCorpus: number;
  buyerGrossNetWorth: number;
  renterGrossNetWorth: number;
  buyerPostTaxNetWorth: number;
  renterPostTaxNetWorth: number;
  buyerEvalWealth: number;
  renterEvalWealth: number;
  buyerRealWealth: number;
  renterRealWealth: number;
  netAdvantageBuy: number;
  crossoverYear: number | null;
  breakEvenAppreciationPct: number;
  schedule: BuyVsRentYearRow[];
}

const clampNonNeg = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0);

/** Compute Lumpsum Future Value with configurable compounding frequency and inflation adjustment. */
export function calculateLumpsum(input: LumpsumInput): LumpsumResult {
  const principal = clampNonNeg(input.principal);
  const annualRate = Number.isFinite(input.annualRatePct) ? input.annualRatePct : 0;
  const years = Math.max(0, Math.round(clampNonNeg(input.years)));
  const freq = Math.max(1, Math.round(input.compoundingPerYear ?? 12));
  const inflation = clampNonNeg(input.inflationPct ?? 0) / 100;
  const periodRate = annualRate / 100 / freq;

  const schedule: LumpsumYearRow[] = [];
  let closing = principal;

  for (let y = 1; y <= years; y += 1) {
    const startBal = closing;
    for (let p = 0; p < freq; p += 1) {
      closing *= 1 + periodRate;
    }
    const realBalance = inflation > 0 ? closing / Math.pow(1 + inflation, y) : closing;
    schedule.push({
      year: y,
      invested: principal,
      interestEarned: closing - startBal,
      closingBalance: closing,
      realBalance,
    });
  }

  const futureValue = years === 0 ? principal : closing;
  const realFutureValue = inflation > 0 && years > 0 ? futureValue / Math.pow(1 + inflation, years) : futureValue;
  const wealthGained = futureValue - principal;
  const absoluteReturnPct = principal > 0 ? (wealthGained / principal) * 100 : 0;

  return {
    invested: principal,
    futureValue,
    wealthGained,
    absoluteReturnPct,
    realFutureValue,
    schedule,
  };
}

/**
 * Combined Lumpsum + SIP calculator matching Excel annuity-due (monthly rate = annual / 12).
 * Supports optional initial lumpsum before SIP starts, annual step-up %, and inflation deflation.
 */
export function calculateSip(input: SipInput): SipResult {
  const initialLumpsum = clampNonNeg(input.initialLumpsum ?? 0);
  const baseMonthlySip = clampNonNeg(input.monthlySip);
  const annualRate = Number.isFinite(input.annualRatePct) ? input.annualRatePct : 0;
  const years = Math.max(0, clampNonNeg(input.years));
  const totalMonths = Math.round(years * 12);
  const monthlyRate = annualRate / 12 / 100;
  const stepUpFactor = 1 + clampNonNeg(input.stepUpPct ?? 0) / 100;
  const investAtStart = input.investAtStart ?? true;
  const inflation = clampNonNeg(input.inflationPct ?? 0) / 100;

  let balance = initialLumpsum;
  let totalSipInvested = 0;
  let currentSip = baseMonthlySip;
  let yearContrib = 0;
  let yearStartBalance = initialLumpsum;

  const schedule: SipYearRow[] = [];

  for (let m = 1; m <= totalMonths; m += 1) {
    if (m > 1 && (m - 1) % 12 === 0) {
      currentSip *= stepUpFactor;
    }

    if (investAtStart) {
      balance = (balance + currentSip) * (1 + monthlyRate);
    } else {
      balance = balance * (1 + monthlyRate) + currentSip;
    }
    totalSipInvested += currentSip;
    yearContrib += currentSip;

    if (m % 12 === 0 || m === totalMonths) {
      const yearNum = Math.ceil(m / 12);
      const totalSoFar = initialLumpsum + totalSipInvested;
      const interestInYear = balance - yearStartBalance - yearContrib;
      const yearFraction = m / 12;
      const realBalance = inflation > 0 ? balance / Math.pow(1 + inflation, yearFraction) : balance;
      schedule.push({
        year: yearNum,
        annualContribution: yearContrib + (yearNum === 1 ? initialLumpsum : 0),
        cumulativeInvested: totalSoFar,
        interestEarned: interestInYear,
        closingBalance: balance,
        realBalance,
      });
      yearStartBalance = balance;
      yearContrib = 0;
    }
  }

  const totalInvested = initialLumpsum + totalSipInvested;
  const futureValue = totalMonths === 0 ? initialLumpsum : balance;
  const realFutureValue = inflation > 0 && years > 0 ? futureValue / Math.pow(1 + inflation, years) : futureValue;
  const wealthGained = futureValue - totalInvested;
  const absoluteReturnPct = totalInvested > 0 ? (wealthGained / totalInvested) * 100 : 0;

  return {
    totalMonths,
    monthlyRatePct: annualRate / 12,
    totalLumpsumInvested: initialLumpsum,
    totalSipInvested,
    totalInvested,
    futureValue,
    wealthGained,
    absoluteReturnPct,
    realFutureValue,
    schedule,
  };
}

/**
 * Systematic Withdrawal Plan (SWP) calculator with complete monthly ledger.
 * Uses monthly rate = annual / 12, exact opening + interest - withdrawal loop.
 */
export function calculateSwp(input: SwpInput): SwpResult {
  const initialInvestment = clampNonNeg(input.initialInvestment);
  const annualRate = Number.isFinite(input.annualRatePct) ? input.annualRatePct : 0;
  const monthlyRate = annualRate / 12 / 100;
  const baseWithdrawal = clampNonNeg(input.monthlyWithdrawal);
  const months = Math.max(0, Math.round(clampNonNeg(input.months)));
  const stepUpFactor = 1 + clampNonNeg(input.stepUpPct ?? 0) / 100;
  const taxRate = clampNonNeg(input.taxPct ?? 0) / 100;

  let opening = initialInvestment;
  let costBasisRemaining = initialInvestment;
  let scheduled = baseWithdrawal;
  let totalScheduledWithdrawal = 0;
  let totalWithdrawn = 0;
  let totalInterestEarned = 0;
  let totalTaxPaid = 0;
  let totalShortfall = 0;
  let depletedMonth: number | null = null;
  const ledger: SwpLedgerRow[] = [];

  for (let m = 1; m <= months; m += 1) {
    if (m > 1 && (m - 1) % 12 === 0) {
      scheduled *= stepUpFactor;
    }
    totalScheduledWithdrawal += scheduled;

    const interestEarned = opening > 0 ? opening * monthlyRate : 0;
    const preWithdrawal = opening + interestEarned;

    let actualWithdrawal = 0;
    let shortfall = 0;
    let closing = 0;
    let taxDeducted = 0;

    if (preWithdrawal >= scheduled) {
      actualWithdrawal = scheduled;
      closing = preWithdrawal - scheduled;
    } else {
      actualWithdrawal = Math.max(0, preWithdrawal);
      shortfall = scheduled - actualWithdrawal;
      closing = 0;
      if (depletedMonth === null && shortfall > 0.01) {
        depletedMonth = m;
      }
    }

    if (actualWithdrawal > 0 && preWithdrawal > 0 && costBasisRemaining > 0) {
      const ratio = Math.min(1, actualWithdrawal / preWithdrawal);
      const costUsed = costBasisRemaining * ratio;
      const gain = Math.max(0, actualWithdrawal - costUsed);
      costBasisRemaining = Math.max(0, costBasisRemaining - costUsed);
      taxDeducted = gain * taxRate;
    } else if (actualWithdrawal > 0 && costBasisRemaining <= 0) {
      taxDeducted = actualWithdrawal * taxRate;
    }

    totalInterestEarned += interestEarned;
    totalWithdrawn += actualWithdrawal;
    totalTaxPaid += taxDeducted;
    totalShortfall += shortfall;

    ledger.push({
      month: m,
      openingBalance: opening,
      interestEarned,
      scheduledWithdrawal: scheduled,
      actualWithdrawal,
      taxDeducted,
      closingBalance: closing,
      shortfall,
      cumulativeWithdrawn: totalWithdrawn,
      cumulativeInterest: totalInterestEarned,
    });

    opening = closing;
  }

  // Estimate how many months the corpus lasts overall (up to 600 months = 50 yrs)
  let sustainabilityMonths: number | null = null;
  if (depletedMonth !== null) {
    sustainabilityMonths = depletedMonth - 1;
  } else if (baseWithdrawal > 0) {
    let simBal = initialInvestment;
    let simW = baseWithdrawal;
    for (let m = 1; m <= 600; m += 1) {
      if (m > 1 && (m - 1) % 12 === 0) simW *= stepUpFactor;
      simBal = simBal * (1 + monthlyRate) - simW;
      if (simBal <= 0) {
        sustainabilityMonths = m - 1;
        break;
      }
    }
  }

  return {
    monthlyRatePct: annualRate / 12,
    initialInvestment,
    closingBalance: ledger.length > 0 ? ledger[ledger.length - 1].closingBalance : initialInvestment,
    totalScheduledWithdrawal,
    totalWithdrawn,
    totalInterestEarned,
    totalTaxPaid,
    totalShortfall,
    depletedMonth,
    sustainabilityMonths,
    ledger,
  };
}

/** IDCW Payout vs Reinvest / Growth Option calculator matching Excel formulas. */
export function calculateIdcw(input: IdcwInput): IdcwResult {
  const initial = clampNonNeg(input.initialInvestment);
  const growthRate = Number.isFinite(input.growthReturnPct) ? input.growthReturnPct : 0;
  const yieldRate = clampNonNeg(input.idcwYieldPct);
  const years = Math.max(0, Math.round(clampNonNeg(input.years)));
  const totalMonths = years * 12;
  const slabRate = clampNonNeg(input.taxSlabPct ?? 30) / 100;

  const monthlyRor = growthRate / 12 / 100;
  const monthlyYield = yieldRate / 12 / 100;
  const netMonthlyPayoutRate = (growthRate - yieldRate) / 12 / 100;

  const monthlyPayout = initial * monthlyYield;
  const annualPayout = monthlyPayout * 12;
  const totalPayout = annualPayout * years;

  const futureValuePayout = initial * Math.pow(1 + netMonthlyPayoutRate, totalMonths);
  const futureValueReinvest = initial * Math.pow(1 + monthlyRor, totalMonths);
  const totalWealthPayoutOption = futureValuePayout + totalPayout;

  // Post-tax comparison (IDCW taxed at marginal slab * 1.04 cess; Growth taxed at 12.5% LTCG above ₹1.25L)
  const effectiveSlabWithCess = slabRate * 1.04;
  const postTaxPayoutNetIncome = totalPayout * (1 - effectiveSlabWithCess);
  const payoutCapGain = Math.max(0, futureValuePayout - initial);
  const payoutCapTax = Math.max(0, payoutCapGain - 125_000) * 0.125 * 1.04;
  const postTaxPayoutTotalWealth = futureValuePayout - payoutCapTax + postTaxPayoutNetIncome;

  const reinvestGain = Math.max(0, futureValueReinvest - initial);
  const reinvestLtcgTax = Math.max(0, reinvestGain - 125_000) * 0.125 * 1.04;
  const postTaxReinvestWealth = futureValueReinvest - reinvestLtcgTax;

  const schedule: IdcwYearRow[] = [];
  for (let y = 1; y <= years; y += 1) {
    const payoutCorpus = initial * Math.pow(1 + netMonthlyPayoutRate, y * 12);
    const cumulativePayout = annualPayout * y;
    schedule.push({
      year: y,
      payoutCorpus,
      annualPayout,
      cumulativePayout,
      payoutTotalWealth: payoutCorpus + cumulativePayout,
      reinvestCorpus: initial * Math.pow(1 + monthlyRor, y * 12),
    });
  }

  return {
    totalMonths,
    monthlyRorPct: growthRate / 12,
    monthlyIdcwYieldPct: yieldRate / 12,
    monthlyPayout,
    annualPayout,
    totalPayout,
    futureValuePayout,
    totalWealthPayoutOption,
    futureValueReinvest,
    postTaxPayoutNetIncome,
    postTaxPayoutTotalWealth,
    postTaxReinvestWealth,
    schedule,
  };
}

/** Standard reducing-balance Loan EMI + prepayment amortization calculator. */
export function calculateLoan(input: LoanCalcInput): LoanCalcResult {
  const principal = clampNonNeg(input.principal);
  const annualRate = clampNonNeg(input.annualRatePct);
  const tenureMonths = Math.max(1, Math.round(clampNonNeg(input.tenureMonths)));
  const extraMonthly = clampNonNeg(input.extraMonthlyEmi ?? 0);
  const annualPrepay = clampNonNeg(input.annualPrepayment ?? 0);
  const r = annualRate / 12 / 100;

  const computeEmi = (p: number, rate: number, n: number): number => {
    if (p <= 0 || n <= 0) return 0;
    if (rate === 0) return p / n;
    const factor = Math.pow(1 + rate, n);
    return (p * rate * factor) / (factor - 1);
  };

  const emi = computeEmi(principal, r, tenureMonths);
  const baselineTotalPayment = emi * tenureMonths;
  const baselineTotalInterest = Math.max(0, baselineTotalPayment - principal);

  const schedule: LoanAmortRow[] = [];
  let bal = principal;
  let totalInterest = 0;
  let totalPayment = 0;

  for (let m = 1; m <= tenureMonths && bal > 0.005; m += 1) {
    const opening = bal;
    const interest = opening * r;
    const scheduledPrincipal = Math.max(0, Math.min(opening, emi - interest));
    const emiPaid = interest + scheduledPrincipal;

    let extra = extraMonthly;
    if (annualPrepay > 0 && m % 12 === 0) {
      extra += annualPrepay;
    }
    extra = Math.min(extra, Math.max(0, opening - scheduledPrincipal));

    const closing = Math.max(0, opening - scheduledPrincipal - extra);
    totalInterest += interest;
    totalPayment += emiPaid + extra;

    schedule.push({
      month: m,
      openingBalance: opening,
      emi: emiPaid,
      principalPaid: scheduledPrincipal,
      interestPaid: interest,
      extraPaid: extra,
      closingBalance: closing,
    });

    bal = closing;
  }

  const effectiveMonths = schedule.length;
  return {
    emi,
    baselineTotalInterest,
    baselineTotalPayment,
    totalInterest,
    totalPayment,
    effectiveMonths,
    interestSaved: Math.max(0, baselineTotalInterest - totalInterest),
    monthsSaved: Math.max(0, tenureMonths - effectiveMonths),
    schedule,
  };
}

function runSwpVsLoanSim(
  loanResult: LoanCalcResult,
  swpInitial: number,
  swpReturnPct: number,
  tenureMonths: number,
  taxMode: SwpLoanTaxMode,
  slabTaxPct: number,
): {
  ledger: SwpVsLoanRow[];
  finalSwpBalance: number;
  totalSwpInterest: number;
  totalSwpTax: number;
  totalShortfall: number;
  depletedMonth: number | null;
} {
  const swpRate = swpReturnPct / 12 / 100;
  const slabEff = clampNonNeg(slabTaxPct) / 100;

  let swpBal = swpInitial;
  let costBasis = swpInitial;
  let totalSwpInterest = 0;
  let totalSwpTax = 0;
  let totalShortfall = 0;
  let depletedMonth: number | null = null;
  let fyLtcgExemptionLeft = 125_000;

  const ledger: SwpVsLoanRow[] = [];

  for (let m = 1; m <= tenureMonths; m += 1) {
    if (m > 1 && (m - 1) % 12 === 0) {
      fyLtcgExemptionLeft = 125_000;
    }

    const loanRow = loanResult.schedule[m - 1];
    const emiDue = loanRow ? loanRow.emi : 0;
    const swpOpening = swpBal;
    const swpInterest = swpOpening > 0 ? swpOpening * swpRate : 0;
    const preW = swpOpening + swpInterest;

    // Effective gain ratio on withdrawal & marginal tax rate for gross-up
    const gainRatio = preW > 0 ? Math.max(0, (preW - costBasis) / preW) : 0;
    let taxRateOnGain = 0;
    if (taxMode === "SLAB_TAX") {
      taxRateOnGain = slabEff;
    } else if (taxMode === "EQUITY_MF") {
      taxRateOnGain = m <= 12 ? 0.2 : 0.125;
    }

    // Gross withdrawal required so net cash-in-hand equals emiDue
    let grossNeeded = emiDue;
    let tax = 0;

    if (taxMode === "EQUITY_MF" && m > 12) {
      // First check if gain portion fits inside ₹1.25L annual LTCG exemption
      const naiveGain = emiDue * gainRatio;
      if (naiveGain <= fyLtcgExemptionLeft) {
        tax = 0;
        grossNeeded = emiDue;
      } else {
        // Gain above exemption is taxed at 12.5%
        const denom = Math.max(0.05, 1 - gainRatio * taxRateOnGain);
        grossNeeded = (emiDue - fyLtcgExemptionLeft * taxRateOnGain) / denom;
        const actualGain = grossNeeded * gainRatio;
        tax = Math.max(0, actualGain - fyLtcgExemptionLeft) * taxRateOnGain;
      }
    } else if (taxRateOnGain > 0 && gainRatio > 0) {
      const denom = Math.max(0.05, 1 - gainRatio * taxRateOnGain);
      grossNeeded = emiDue / denom;
      tax = grossNeeded - emiDue;
    }

    let actualGross = grossNeeded;
    let shortfall = 0;
    let swpClosing = 0;

    if (preW >= grossNeeded) {
      swpClosing = preW - grossNeeded;
    } else {
      actualGross = Math.max(0, preW);
      // Adjust tax proportionally if depleted mid-month
      const netFraction = actualGross > 0 && grossNeeded > 0 ? actualGross / grossNeeded : 0;
      tax *= netFraction;
      shortfall = Math.max(0, emiDue - (actualGross - tax));
      swpClosing = 0;
      if (depletedMonth === null && shortfall > 0.01) {
        depletedMonth = m;
      }
    }

    if (preW > 0 && costBasis > 0) {
      const unitRatio = Math.min(1, actualGross / preW);
      const costUsed = costBasis * unitRatio;
      const gainRealized = Math.max(0, actualGross - costUsed);
      costBasis = Math.max(0, costBasis - costUsed);
      if (taxMode === "EQUITY_MF" && m > 12) {
        fyLtcgExemptionLeft = Math.max(0, fyLtcgExemptionLeft - gainRealized);
      }
    }

    totalSwpInterest += swpInterest;
    totalSwpTax += tax;
    totalShortfall += shortfall;

    const loanClosing = loanRow ? loanRow.closingBalance : 0;
    ledger.push({
      month: m,
      swpOpening,
      swpInterest,
      swpWithdrawal: actualGross,
      swpTax: tax,
      swpClosing,
      loanOpening: loanRow ? loanRow.openingBalance : 0,
      emiPaid: emiDue,
      loanPrincipalPaid: loanRow ? loanRow.principalPaid : 0,
      loanInterestPaid: loanRow ? loanRow.interestPaid : 0,
      loanClosing,
      netPosition: swpClosing - loanClosing,
      shortfall,
    });

    swpBal = swpClosing;
  }

  return {
    ledger,
    finalSwpBalance: ledger.length > 0 ? ledger[ledger.length - 1].swpClosing : swpInitial,
    totalSwpInterest,
    totalSwpTax,
    totalShortfall,
    depletedMonth,
  };
}

/**
 * Compares "Pay Cash Outright" vs "Take Loan & Self-Fund EMI via SWP from Existing Capital".
 * Finds net ending surplus/shortfall, break-even SWP return %, and full monthly comparison ledger.
 */
export function compareSwpVsLoan(input: SwpVsLoanInput): SwpVsLoanResult {
  const assetCost = clampNonNeg(input.assetCost);
  const availableCapital = clampNonNeg(input.availableCapital);
  const downPct = Math.min(100, clampNonNeg(input.downPaymentPct ?? 0));
  const processingFee = clampNonNeg(input.processingFee ?? 0);
  const downPayment = Math.min(availableCapital, assetCost * (downPct / 100));
  const loanPrincipal = Math.max(0, assetCost - downPayment);
  const swpInitialCorpus = Math.max(0, availableCapital - downPayment - processingFee);
  const tenureMonths = Math.max(1, Math.round(clampNonNeg(input.tenureMonths)));
  const taxMode: SwpLoanTaxMode = input.taxMode ?? "PRE_TAX";
  const slabTaxPct = clampNonNeg(input.slabTaxPct ?? 30);

  const loanResult = calculateLoan({
    principal: loanPrincipal,
    annualRatePct: input.loanRatePct,
    tenureMonths,
  });

  const sim = runSwpVsLoanSim(
    loanResult,
    swpInitialCorpus,
    input.swpReturnPct,
    tenureMonths,
    taxMode,
    slabTaxPct,
  );

  // Binary search break-even SWP return where finalSwpBalance >= 0 and totalShortfall == 0
  let lo = 0;
  let hi = 50;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    const probe = runSwpVsLoanSim(loanResult, swpInitialCorpus, mid, tenureMonths, taxMode, slabTaxPct);
    if (probe.totalShortfall > 0.01 || probe.finalSwpBalance < 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const breakEvenSwpReturnPct = (lo + hi) / 2;

  const netAdvantageLoanSwp = sim.finalSwpBalance - sim.totalShortfall;
  const winner: SwpVsLoanResult["winner"] =
    Math.abs(netAdvantageLoanSwp) < 1 ? "TIE" : netAdvantageLoanSwp > 0 ? "LOAN_SWP" : "PAY_CASH";

  // Alternative framing: if paying cash & investing saved EMI as monthly SIP instead
  const savedEmiSipValue = calculateSip({
    initialLumpsum: Math.max(0, availableCapital - assetCost),
    monthlySip: loanResult.emi,
    annualRatePct: input.swpReturnPct,
    years: tenureMonths / 12,
    investAtStart: false,
  }).futureValue;

  return {
    winner,
    downPayment,
    loanPrincipal,
    swpInitialCorpus,
    processingFee,
    monthlyEmi: loanResult.emi,
    totalLoanPayment: loanResult.totalPayment,
    totalLoanInterest: loanResult.totalInterest,
    totalSwpInterest: sim.totalSwpInterest,
    totalSwpTax: sim.totalSwpTax,
    totalShortfall: sim.totalShortfall,
    finalSwpBalance: sim.finalSwpBalance,
    netAdvantageLoanSwp,
    breakEvenSwpReturnPct,
    depletedMonth: sim.depletedMonth,
    savedEmiSipValue,
    ledger: sim.ledger,
  };
}

function runBuyVsRentSim(input: BuyVsRentInput, appreciationOverridePct?: number) {
  const propertyPrice = clampNonNeg(input.propertyPrice);
  const downPct = Math.min(100, clampNonNeg(input.downPaymentPct ?? 20));
  const stampPct = clampNonNeg(input.stampDutyPct ?? 7);
  const interiorCost = clampNonNeg(input.interiorAndClosingCost ?? 0);
  const downPayment = propertyPrice * (downPct / 100);
  const stampDutyCost = propertyPrice * (stampPct / 100);
  const upfrontBuyCash = downPayment + stampDutyCost + interiorCost;
  const loanPrincipal = Math.max(0, propertyPrice - downPayment);
  const loanTenureMonths = Math.max(1, Math.round(clampNonNeg(input.loanTenureYears) * 12));
  const horizonYears = Math.max(1, Math.round(clampNonNeg(input.horizonYears)));
  const horizonMonths = horizonYears * 12;

  const baseRent = clampNonNeg(input.monthlyRent);
  const rentEsc = clampNonNeg(input.rentEscalationPct) / 100;
  const depositMonths = clampNonNeg(input.securityDepositMonths ?? 6);
  const securityDeposit = baseRent * depositMonths;
  const baseMaint = clampNonNeg(input.monthlyMaintenance ?? 0);
  const maintEsc = clampNonNeg(input.maintenanceEscalationPct ?? 5) / 100;

  const appreciationRate =
    (appreciationOverridePct !== undefined
      ? appreciationOverridePct
      : Number.isFinite(input.propertyAppreciationPct)
        ? input.propertyAppreciationPct
        : 0) / 100;
  const invMonthlyRate =
    (Number.isFinite(input.investmentReturnPct) ? input.investmentReturnPct : 0) / 12 / 100;
  const inflationRate = clampNonNeg(input.inflationPct ?? 0) / 100;
  const includeExitTax = input.includeExitTaxAndBrokerage ?? true;
  const useSec24b = input.useOldRegimeSec24b ?? false;
  const effSlabRate = (Math.min(45, clampNonNeg(input.marginalTaxSlabPct ?? 30)) / 100) * 1.04;

  const loanRes = calculateLoan({
    principal: loanPrincipal,
    annualRatePct: input.loanRatePct,
    tenureMonths: loanTenureMonths,
  });

  // Symmetric Day-0 cash parity
  let renterCorpus = Math.max(0, upfrontBuyCash - securityDeposit);
  let renterInvested = renterCorpus;
  let buyerSideCorpus = Math.max(0, securityDeposit - upfrontBuyCash);
  let buyerSideInvested = buyerSideCorpus;

  let totalInterestPaid = 0;
  let totalMaintenancePaid = 0;
  let totalSec24bTaxSaved = 0;
  let totalRentPaid = 0;

  let yrEmi = 0;
  let yrMaint = 0;
  let yrTaxSaved = 0;
  let yrRent = 0;
  let yrInterestPaid = 0;
  let crossoverYear: number | null = null;
  const schedule: BuyVsRentYearRow[] = [];

  for (let m = 1; m <= horizonMonths; m += 1) {
    const yearIdx = Math.ceil(m / 12);
    if (m > 1 && (m - 1) % 12 === 0) {
      yrEmi = 0;
      yrMaint = 0;
      yrTaxSaved = 0;
      yrRent = 0;
      yrInterestPaid = 0;
    }

    const loanRow = m <= loanRes.schedule.length ? loanRes.schedule[m - 1] : null;
    const emiM = loanRow ? loanRow.principalPaid + loanRow.interestPaid : 0;
    const interestM = loanRow ? loanRow.interestPaid : 0;
    const maintM = baseMaint * Math.pow(1 + maintEsc, yearIdx - 1);
    const rentM = baseRent * Math.pow(1 + rentEsc, yearIdx - 1);

    let taxSavedM = 0;
    if (useSec24b && interestM > 0) {
      const capLeft = Math.max(0, 200000 - yrInterestPaid);
      const deductible = Math.min(interestM, capLeft);
      taxSavedM = deductible * effSlabRate;
      yrInterestPaid += interestM;
    }

    const netBuyOutflow = Math.max(0, emiM + maintM - taxSavedM);
    const diff = netBuyOutflow - rentM;

    renterCorpus *= 1 + invMonthlyRate;
    buyerSideCorpus *= 1 + invMonthlyRate;

    if (diff >= 0) {
      renterCorpus += diff;
      renterInvested += diff;
    } else {
      const buyerSurplus = -diff;
      buyerSideCorpus += buyerSurplus;
      buyerSideInvested += buyerSurplus;
    }

    totalInterestPaid += interestM;
    totalMaintenancePaid += maintM;
    totalSec24bTaxSaved += taxSavedM;
    totalRentPaid += rentM;
    yrEmi += emiM;
    yrMaint += maintM;
    yrTaxSaved += taxSavedM;
    yrRent += rentM;

    if (m % 12 === 0 || m === horizonMonths) {
      const homeValue = propertyPrice * Math.pow(1 + appreciationRate, m / 12);
      const loanRemaining = loanRow ? loanRow.closingBalance : 0;
      const buyerGrossNetWorth = homeValue - loanRemaining + buyerSideCorpus;
      const renterGrossNetWorth = renterCorpus + securityDeposit;

      // Realizable post-exit wealth: 1% brokerage + 12.5% RE LTCG (>24m) & 12.5% Equity LTCG > ₹1.25L
      const brokerage = homeValue * 0.01;
      const propBasis = propertyPrice + stampDutyCost + interiorCost;
      const propGain = Math.max(0, homeValue - brokerage - propBasis);
      const propTax = propGain * (m > 24 ? 0.125 : effSlabRate || 0.3);
      const buyerSideGain = Math.max(0, buyerSideCorpus - buyerSideInvested);
      const buyerSideTax = Math.max(0, buyerSideGain - (m > 12 ? 125000 : 0)) * (m > 12 ? 0.125 : 0.2);
      const buyerPostTaxNetWorth =
        homeValue - brokerage - propTax - loanRemaining + (buyerSideCorpus - buyerSideTax);

      const renterGain = Math.max(0, renterCorpus - renterInvested);
      const renterTax = Math.max(0, renterGain - (m > 12 ? 125000 : 0)) * (m > 12 ? 0.125 : 0.2);
      const renterPostTaxNetWorth = renterCorpus - renterTax + securityDeposit;

      const buyerEvalWealth = includeExitTax ? buyerPostTaxNetWorth : buyerGrossNetWorth;
      const renterEvalWealth = includeExitTax ? renterPostTaxNetWorth : renterGrossNetWorth;

      if (crossoverYear === null && buyerEvalWealth >= renterEvalWealth) {
        crossoverYear = yearIdx;
      }

      schedule.push({
        year: yearIdx,
        homeValue,
        loanRemaining,
        annualEmiPaid: yrEmi,
        annualMaintPaid: yrMaint,
        annualTaxSaved: yrTaxSaved,
        annualRentPaid: yrRent,
        buyerSideCorpus,
        renterCorpus,
        buyerGrossNetWorth,
        renterGrossNetWorth,
        buyerPostTaxNetWorth,
        renterPostTaxNetWorth,
        buyerEvalWealth,
        renterEvalWealth,
        netAdvantageBuy: buyerEvalWealth - renterEvalWealth,
        monthlyBuyOutflowEnd: netBuyOutflow,
        monthlyRentOutflowEnd: rentM,
      });
    }
  }

  const last = schedule[schedule.length - 1];
  const buyerEvalWealth = last ? last.buyerEvalWealth : 0;
  const renterEvalWealth = last ? last.renterEvalWealth : 0;
  const deflate = inflationRate > 0 ? Math.pow(1 + inflationRate, horizonYears) : 1;

  return {
    downPayment,
    stampDutyCost,
    interiorAndClosingCost: interiorCost,
    upfrontBuyCash,
    loanPrincipal,
    monthlyEmi: loanRes.emi,
    grossRentalYieldPct: propertyPrice > 0 ? ((baseRent * 12) / propertyPrice) * 100 : 0,
    securityDeposit,
    renterInitialCorpus: Math.max(0, upfrontBuyCash - securityDeposit),
    totalInterestPaid,
    totalMaintenancePaid,
    totalSec24bTaxSaved,
    totalRentPaid,
    finalHomeValue: last ? last.homeValue : propertyPrice,
    finalLoanRemaining: last ? last.loanRemaining : 0,
    finalBuyerSideCorpus: buyerSideCorpus,
    finalRenterCorpus: renterCorpus,
    buyerGrossNetWorth: last ? last.buyerGrossNetWorth : 0,
    renterGrossNetWorth: last ? last.renterGrossNetWorth : 0,
    buyerPostTaxNetWorth: last ? last.buyerPostTaxNetWorth : 0,
    renterPostTaxNetWorth: last ? last.renterPostTaxNetWorth : 0,
    buyerEvalWealth,
    renterEvalWealth,
    buyerRealWealth: buyerEvalWealth / deflate,
    renterRealWealth: renterEvalWealth / deflate,
    netAdvantageBuy: buyerEvalWealth - renterEvalWealth,
    crossoverYear,
    schedule,
  };
}

/**
 * Compares Buying a Home (via Home Loan) vs. Renting & Investing the Difference in India.
 * Uses symmetric Day-0 & monthly cash-flow parity, optional Sec 24(b) & post-exit LTCG modeling,
 * and solves the exact break-even annual property appreciation rate via bisection.
 */
export function compareBuyVsRent(input: BuyVsRentInput): BuyVsRentResult {
  const sim = runBuyVsRentSim(input);

  let lo = -5;
  let hi = 30;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    const probe = runBuyVsRentSim(input, mid);
    if (probe.netAdvantageBuy < 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const breakEvenAppreciationPct = (lo + hi) / 2;

  const winner: BuyVsRentResult["winner"] =
    Math.abs(sim.netAdvantageBuy) < 1000 ? "TIE" : sim.netAdvantageBuy > 0 ? "BUY" : "RENT";

  return {
    winner,
    ...sim,
    breakEvenAppreciationPct,
  };
}

export interface XirrCashFlow {
  date: string;
  amount: number;
}

/**
 * Computes annualized XIRR (as a percentage, e.g. 14.52 for 14.52% p.a.)
 * using Actual/365 day count and Newton-Raphson with bisection fallback.
 */
export function calculateXirr(flows: XirrCashFlow[]): number | null {
  if (!flows || flows.length < 2) return null;

  const byDate = new Map<string, number>();
  for (const f of flows) {
    if (!f.date || !Number.isFinite(f.amount) || Math.abs(f.amount) < 1e-9) continue;
    byDate.set(f.date, (byDate.get(f.date) ?? 0) + f.amount);
  }
  const merged = Array.from(byDate.entries())
    .filter(([, amt]) => Math.abs(amt) > 1e-6)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (merged.length < 2) return null;

  const hasNeg = merged.some(([, amt]) => amt < 0);
  const hasPos = merged.some(([, amt]) => amt > 0);
  if (!hasNeg || !hasPos) return null;

  const toUtcDays = (iso: string): number => {
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
    return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000);
  };
  const d0 = toUtcDays(merged[0][0]);
  const yearsAndAmts = merged.map(([dt, amt]) => ({
    t: (toUtcDays(dt) - d0) / 365.0,
    amt,
  }));
  if (yearsAndAmts[yearsAndAmts.length - 1].t <= 0) return null;

  const npv = (rate: number): number => {
    if (rate <= -0.999999) return Number.POSITIVE_INFINITY;
    let sum = 0;
    for (const p of yearsAndAmts) {
      sum += p.amt / Math.pow(1 + rate, p.t);
    }
    return sum;
  };
  const dNpv = (rate: number): number => {
    if (rate <= -0.999999) return Number.NaN;
    let sum = 0;
    for (const p of yearsAndAmts) {
      if (p.t !== 0) {
        sum += (-p.t * p.amt) / Math.pow(1 + rate, p.t + 1);
      }
    }
    return sum;
  };

  for (const seed of [0.12, 0.05, 0.25, -0.1, 0.5, -0.5, 1.0]) {
    let r = seed;
    for (let i = 0; i < 60; i += 1) {
      const f = npv(r);
      if (Math.abs(f) < 1e-4) {
        return Number.isFinite(r) && r > -1 && r < 50 ? Math.round(r * 10000) / 100 : null;
      }
      const df = dNpv(r);
      if (!Number.isFinite(df) || Math.abs(df) < 1e-12) break;
      const next = r - f / df;
      if (!Number.isFinite(next) || next <= -0.9999 || next > 100) break;
      if (Math.abs(next - r) < 1e-7) {
        return next > -1 && next < 50 ? Math.round(next * 10000) / 100 : null;
      }
      r = next;
    }
  }

  // Bisection fallback across [-0.999, 10]
  const grid = [-0.99, -0.9, -0.75, -0.5, -0.25, -0.1, 0, 0.05, 0.1, 0.2, 0.4, 0.8, 1.5, 3, 6, 10];
  for (let i = 0; i < grid.length - 1; i += 1) {
    let lo = grid[i];
    let hi = grid[i + 1];
    let fLo = npv(lo);
    let fHi = npv(hi);
    if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) continue;
    for (let iter = 0; iter < 80; iter += 1) {
      const mid = (lo + hi) / 2;
      const fMid = npv(mid);
      if (Math.abs(fMid) < 1e-4 || Math.abs(hi - lo) < 1e-7) {
        return Math.round(mid * 10000) / 100;
      }
      if (fLo * fMid <= 0) {
        hi = mid;
        fHi = fMid;
      } else {
        lo = mid;
        fLo = fMid;
      }
    }
  }

  return null;
}
