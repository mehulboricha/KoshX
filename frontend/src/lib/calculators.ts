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
