from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, utcnow


class BankAccount(Base):
    __tablename__ = "bank_accounts"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    bank_name: Mapped[str] = mapped_column(String(120), nullable=False)
    account_number_masked: Mapped[str] = mapped_column(String(32), default="", nullable=False)
    account_type: Mapped[str] = mapped_column(String(20), default="SAVINGS", nullable=False)
    ifsc: Mapped[str | None] = mapped_column(String(20), nullable=True)
    is_liquid: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    nominee_name: Mapped[str | None] = mapped_column(String(150), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )

    balances: Mapped[list[ManualBalance]] = relationship(
        back_populates="account",
        cascade="all, delete-orphan",
    )


class ManualBalance(Base):
    __tablename__ = "manual_balances"
    __table_args__ = (
        Index("ix_manual_balances_account_date", "account_id", "as_of_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(
        ForeignKey("bank_accounts.id", ondelete="CASCADE"),
        nullable=False,
    )
    as_of_date: Mapped[date] = mapped_column(Date, nullable=False)
    balance: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )

    account: Mapped[BankAccount] = relationship(back_populates="balances")


class FixedDeposit(Base):
    __tablename__ = "fixed_deposits"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    fd_type: Mapped[str] = mapped_column(String(10), default="FD", nullable=False)
    bank: Mapped[str] = mapped_column(String(120), nullable=False)
    account_ref: Mapped[str | None] = mapped_column(String(80), nullable=True)
    principal: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    monthly_installment: Mapped[Decimal] = mapped_column(
        Numeric(20, 6),
        default=Decimal("0"),
        nullable=False,
    )
    interest_rate: Mapped[Decimal] = mapped_column(Numeric(8, 4), nullable=False)
    compounding_freq: Mapped[str] = mapped_column(String(20), default="QUARTERLY", nullable=False)
    payout_type: Mapped[str] = mapped_column(String(20), default="CUMULATIVE", nullable=False)
    periodic_payout: Mapped[Decimal | None] = mapped_column(Numeric(20, 6), nullable=True)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    maturity_date: Mapped[date] = mapped_column(Date, nullable=False)
    auto_renew: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    nominee: Mapped[str | None] = mapped_column(String(150), nullable=True)
    is_closed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    closed_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )


class PpfEpfAccount(Base):
    __tablename__ = "ppf_epf_accounts"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    account_type: Mapped[str] = mapped_column(String(10), default="PPF", nullable=False)
    institution: Mapped[str] = mapped_column(String(120), nullable=False)
    account_number: Mapped[str | None] = mapped_column(String(64), nullable=True)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    maturity_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    interest_rate: Mapped[Decimal] = mapped_column(Numeric(8, 4), default=Decimal("7.1"), nullable=False)
    nominee: Mapped[str | None] = mapped_column(String(150), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )

    entries: Mapped[list[PpfEpfLedger]] = relationship(
        back_populates="account",
        cascade="all, delete-orphan",
    )


class PpfEpfLedger(Base):
    __tablename__ = "ppf_epf_ledger"
    __table_args__ = (
        Index("ix_ppf_epf_ledger_account_date", "account_id", "date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(
        ForeignKey("ppf_epf_accounts.id", ondelete="CASCADE"),
        nullable=False,
    )
    date: Mapped[date] = mapped_column(Date, nullable=False)
    entry_type: Mapped[str] = mapped_column(String(20), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    fy: Mapped[str] = mapped_column(String(16), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )

    account: Mapped[PpfEpfAccount] = relationship(back_populates="entries")


class Loan(Base):
    __tablename__ = "loans"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    loan_type: Mapped[str] = mapped_column(String(20), default="HOME", nullable=False)
    lender: Mapped[str] = mapped_column(String(120), nullable=False)
    account_ref: Mapped[str | None] = mapped_column(String(80), nullable=True)
    principal: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    interest_rate: Mapped[Decimal] = mapped_column(Numeric(8, 4), nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    first_emi_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    tenure_months: Mapped[int] = mapped_column(Integer, nullable=False)
    emi_day: Mapped[int] = mapped_column(Integer, default=5, nullable=False)
    emi_amount: Mapped[Decimal | None] = mapped_column(Numeric(20, 6), nullable=True)
    rate_reset_mode: Mapped[str] = mapped_column(String(20), default="REDUCE_TENURE", nullable=False)
    is_closed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )

    rate_changes: Mapped[list[LoanRateChange]] = relationship(
        back_populates="loan",
        cascade="all, delete-orphan",
    )
    prepayments: Mapped[list[LoanPrepayment]] = relationship(
        back_populates="loan",
        cascade="all, delete-orphan",
    )


class LoanRateChange(Base):
    __tablename__ = "loan_rate_changes"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    loan_id: Mapped[int] = mapped_column(
        ForeignKey("loans.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    effective_date: Mapped[date] = mapped_column(Date, nullable=False)
    interest_rate: Mapped[Decimal] = mapped_column(Numeric(8, 4), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    loan: Mapped[Loan] = relationship(back_populates="rate_changes")


class LoanPrepayment(Base):
    __tablename__ = "loan_prepayments"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    loan_id: Mapped[int] = mapped_column(
        ForeignKey("loans.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    date: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    mode: Mapped[str] = mapped_column(String(20), default="REDUCE_TENURE", nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    loan: Mapped[Loan] = relationship(back_populates="prepayments")


class Goal(Base):
    __tablename__ = "goals"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        default=1,
        index=True,
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    holder_id: Mapped[int | None] = mapped_column(
        ForeignKey("holders.id", ondelete="SET NULL"),
        nullable=True,
    )
    target_corpus: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    target_date: Mapped[date] = mapped_column(Date, nullable=False)
    priority: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )

    allocations: Mapped[list[GoalAllocation]] = relationship(
        back_populates="goal",
        cascade="all, delete-orphan",
    )


class GoalAllocation(Base):
    __tablename__ = "goal_allocations"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    goal_id: Mapped[int] = mapped_column(
        ForeignKey("goals.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    allocation_type: Mapped[str] = mapped_column(String(30), nullable=False)
    holder_id: Mapped[int | None] = mapped_column(
        ForeignKey("holders.id", ondelete="SET NULL"),
        nullable=True,
    )
    asset_id: Mapped[int | None] = mapped_column(
        ForeignKey("assets.id", ondelete="CASCADE"),
        nullable=True,
    )
    folio_or_ref: Mapped[str | None] = mapped_column(String(100), nullable=True)
    fixed_deposit_id: Mapped[int | None] = mapped_column(
        ForeignKey("fixed_deposits.id", ondelete="CASCADE"),
        nullable=True,
    )
    ppf_epf_account_id: Mapped[int | None] = mapped_column(
        ForeignKey("ppf_epf_accounts.id", ondelete="CASCADE"),
        nullable=True,
    )
    bank_account_id: Mapped[int | None] = mapped_column(
        ForeignKey("bank_accounts.id", ondelete="CASCADE"),
        nullable=True,
    )
    allocation_pct: Mapped[Decimal] = mapped_column(
        Numeric(7, 4),
        default=Decimal("100"),
        nullable=False,
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    goal: Mapped[Goal] = relationship(back_populates="allocations")


class NpsContribution(Base):
    __tablename__ = "nps_contributions"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    pran: Mapped[str] = mapped_column(String(32), default="DEFAULT", nullable=False)
    date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    entry_type: Mapped[str] = mapped_column(String(20), default="CONTRIBUTION", nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 4), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )


class NpsValuation(Base):
    __tablename__ = "nps_valuations"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    pran: Mapped[str] = mapped_column(String(32), default="DEFAULT", nullable=False)
    as_of_date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    value: Mapped[Decimal] = mapped_column(Numeric(20, 4), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )
