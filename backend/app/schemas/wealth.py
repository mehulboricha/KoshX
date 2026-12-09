from __future__ import annotations

import datetime as dt
from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class BankAccountCreate(BaseModel):
    holder_id: int
    bank_name: str = Field(min_length=1, max_length=120)
    account_number_masked: str = ""
    account_type: str = Field(default="SAVINGS", pattern="^(SAVINGS|SALARY|CURRENT|SWEEP)$")
    ifsc: str | None = None
    is_liquid: bool = True
    nominee_name: str | None = None
    notes: str | None = None
    initial_balance: Decimal | None = None
    initial_balance_date: date | None = None


class BankBalanceEntry(BaseModel):
    account_id: int
    as_of_date: date
    balance: Decimal = Field(ge=0)
    notes: str | None = None


class QuickBalanceBatch(BaseModel):
    as_of_date: date
    entries: list[BankBalanceEntry]


class BankCurrentBalanceUpdate(BaseModel):
    balance: Decimal = Field(ge=0)


class BankFyBalanceUpdate(BaseModel):
    as_of_date: date
    balance: Decimal = Field(ge=0)


class FixedDepositCreate(BaseModel):
    holder_id: int
    fd_type: str = Field(default="FD", pattern="^(FD|RD|TAX_SAVER|FLEXI)$")
    bank: str = Field(min_length=1, max_length=120)
    account_ref: str | None = None
    principal: Decimal = Field(gt=0)
    monthly_installment: Decimal = Decimal("0")
    interest_rate: Decimal = Field(gt=0, le=30)
    compounding_freq: str = Field(default="QUARTERLY", pattern="^(QUARTERLY|MONTHLY|HALF_YEARLY|ANNUALLY|SIMPLE)$")
    payout_type: str = Field(
        default="CUMULATIVE",
        pattern="^(CUMULATIVE|MONTHLY_PAYOUT|QUARTERLY_PAYOUT|HALF_YEARLY_PAYOUT|ANNUAL_PAYOUT|PAYOUT)$",
    )
    periodic_payout: Decimal | None = Field(default=None, gt=0)
    start_date: date
    maturity_date: date
    auto_renew: bool = False
    nominee: str | None = None
    notes: str | None = None
    count: int = Field(default=1, ge=1, le=50)


class PpfAccountCreate(BaseModel):
    holder_id: int
    account_type: str = Field(default="PPF", pattern="^(PPF|EPF|VPF)$")
    institution: str = Field(min_length=1, max_length=120)
    account_number: str | None = None
    start_date: date
    maturity_date: date | None = None
    interest_rate: Decimal = Decimal("7.1")
    nominee: str | None = None
    notes: str | None = None


class PpfLedgerCreate(BaseModel):
    account_id: int
    date: date
    entry_type: str = Field(pattern="^(CONTRIBUTION|INTEREST|WITHDRAWAL|OPENING_BALANCE)$")
    amount: Decimal = Field(gt=0)
    notes: str | None = None


class LoanCreate(BaseModel):
    holder_id: int
    loan_type: str = Field(default="HOME", pattern="^(HOME|CAR|PERSONAL|EDUCATION|TWO_WHEELER|GOLD|OTHER)$")
    lender: str = Field(min_length=1, max_length=120)
    account_ref: str | None = None
    principal: Decimal = Field(gt=0)
    interest_rate: Decimal = Field(gt=0, le=50)
    start_date: date
    first_emi_date: date | None = None
    tenure_months: int = Field(gt=0, le=480)
    emi_day: int = Field(default=5, ge=1, le=28)
    emi_amount: Decimal | None = Field(default=None, gt=0)
    rate_reset_mode: str = Field(default="REDUCE_TENURE", pattern="^(REDUCE_TENURE|REDUCE_EMI)$")
    notes: str | None = None


class LoanRateChangeCreate(BaseModel):
    effective_date: date
    interest_rate: Decimal = Field(gt=0, le=50)
    notes: str | None = None


class LoanPrepaymentCreate(BaseModel):
    date: date
    amount: Decimal = Field(gt=0)
    mode: str = Field(default="REDUCE_TENURE", pattern="^(REDUCE_TENURE|REDUCE_EMI)$")
    notes: str | None = None


class LoanSimulationRequest(BaseModel):
    extra_monthly_emi: Decimal = Decimal("0")
    annual_step_up_pct: float = Field(default=0.0, ge=0, le=50)
    lump_sum_amount: Decimal = Decimal("0")
    lump_sum_date: date | None = None
    mode: str = Field(default="REDUCE_TENURE", pattern="^(REDUCE_TENURE|REDUCE_EMI)$")


class GoalCreate(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    holder_id: int | None = None
    target_corpus: Decimal = Field(gt=0)
    target_date: date
    priority: int = 1
    notes: str | None = None


class GoalAllocationCreate(BaseModel):
    allocation_type: str = Field(pattern="^(ASSET_FOLIO|FD|PPF_EPF|BANK_ACCOUNT)$")
    holder_id: int | None = None
    asset_id: int | None = None
    folio_or_ref: str | None = None
    fixed_deposit_id: int | None = None
    ppf_epf_account_id: int | None = None
    bank_account_id: int | None = None
    allocation_pct: Decimal = Field(default=Decimal("100"), gt=0, le=100)
    notes: str | None = None


class NomineeUpdate(BaseModel):
    entity_type: str = Field(pattern="^(BANK_ACCOUNT|FD|PPF_EPF|TRANSACTION_FOLIO)$")
    entity_id: int
    nominee_name: str = Field(min_length=1, max_length=150)


class BankAccountUpdate(BaseModel):
    bank_name: str | None = Field(default=None, min_length=1, max_length=120)
    account_number_masked: str | None = None
    account_type: str | None = Field(default=None, pattern="^(SAVINGS|SALARY|CURRENT|SWEEP)$")
    ifsc: str | None = None
    is_liquid: bool | None = None
    nominee_name: str | None = None
    notes: str | None = None


class FixedDepositUpdate(BaseModel):
    fd_type: str | None = Field(default=None, pattern="^(FD|RD|TAX_SAVER|FLEXI)$")
    bank: str | None = Field(default=None, min_length=1, max_length=120)
    account_ref: str | None = None
    principal: Decimal | None = Field(default=None, gt=0)
    monthly_installment: Decimal | None = None
    interest_rate: Decimal | None = Field(default=None, gt=0, le=30)
    compounding_freq: str | None = Field(default=None, pattern="^(QUARTERLY|MONTHLY|HALF_YEARLY|ANNUALLY|SIMPLE)$")
    payout_type: str | None = Field(
        default=None,
        pattern="^(CUMULATIVE|MONTHLY_PAYOUT|QUARTERLY_PAYOUT|HALF_YEARLY_PAYOUT|ANNUAL_PAYOUT|PAYOUT)$",
    )
    periodic_payout: Decimal | None = Field(default=None, ge=0)
    start_date: date | None = None
    maturity_date: date | None = None
    auto_renew: bool | None = None
    is_closed: bool | None = None
    nominee: str | None = None
    notes: str | None = None


class PpfAccountUpdate(BaseModel):
    account_type: str | None = Field(default=None, pattern="^(PPF|EPF|VPF)$")
    institution: str | None = Field(default=None, min_length=1, max_length=120)
    account_number: str | None = None
    start_date: date | None = None
    maturity_date: date | None = None
    interest_rate: Decimal | None = None
    nominee: str | None = None
    notes: str | None = None


class LoanUpdate(BaseModel):
    loan_type: str | None = Field(default=None, pattern="^(HOME|CAR|PERSONAL|EDUCATION|TWO_WHEELER|GOLD|OTHER)$")
    lender: str | None = Field(default=None, min_length=1, max_length=120)
    account_ref: str | None = None
    principal: Decimal | None = Field(default=None, gt=0)
    interest_rate: Decimal | None = Field(default=None, gt=0, le=50)
    start_date: date | None = None
    first_emi_date: date | None = None
    tenure_months: int | None = Field(default=None, gt=0, le=480)
    emi_day: int | None = Field(default=None, ge=1, le=28)
    emi_amount: Decimal | None = Field(default=None, gt=0)
    rate_reset_mode: str | None = Field(default=None, pattern="^(REDUCE_TENURE|REDUCE_EMI)$")
    is_closed: bool | None = None
    notes: str | None = None


class GoalUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=150)
    holder_id: int | None = None
    target_corpus: Decimal | None = Field(default=None, gt=0)
    target_date: date | None = None
    priority: int | None = None
    notes: str | None = None


class NpsContributionCreate(BaseModel):
    holder_id: int
    pran: str = Field(default="DEFAULT", max_length=32)
    date: dt.date
    entry_type: str = Field(default="CONTRIBUTION", pattern="^(CONTRIBUTION|WITHDRAWAL)$")
    amount: Decimal = Field(gt=0)
    notes: str | None = None


class NpsContributionUpdate(BaseModel):
    holder_id: int | None = None
    pran: str | None = Field(default=None, max_length=32)
    date: dt.date | None = None
    entry_type: str | None = Field(default=None, pattern="^(CONTRIBUTION|WITHDRAWAL)$")
    amount: Decimal | None = Field(default=None, gt=0)
    notes: str | None = None


class NpsValuationCreate(BaseModel):
    holder_id: int
    pran: str = Field(default="DEFAULT", max_length=32)
    as_of_date: date
    value: Decimal = Field(ge=0)
    notes: str | None = None


class NpsValuationUpdate(BaseModel):
    holder_id: int | None = None
    pran: str | None = Field(default=None, max_length=32)
    as_of_date: date | None = None
    value: Decimal | None = Field(default=None, ge=0)
    notes: str | None = None


class FyInflationUpdate(BaseModel):
    fy: str = Field(min_length=7, max_length=16)
    inflation_pct: float | None = Field(default=None, ge=-20, le=100)


class OutBase(BaseModel):
    model_config = ConfigDict(from_attributes=True)
