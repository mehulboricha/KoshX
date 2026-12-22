from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, utcnow


class TaxManualIncome(Base):
    __tablename__ = "tax_manual_incomes"
    __table_args__ = (
        UniqueConstraint("holder_id", "fy", name="uq_tax_manual_income_holder_fy"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        nullable=False,
    )
    fy: Mapped[str] = mapped_column(String(16), nullable=False)
    savings_interest: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    salary_income: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    pension_income: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    gross_rent: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    municipal_tax: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    home_loan_interest_24b: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    is_house_self_occupied: Mapped[bool] = mapped_column(default=True, nullable=False)
    other_income: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    deduction_80c: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    deduction_80d: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    deduction_80ccd_1b: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    deduction_80ccd_2: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    deduction_80tta_ttb: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    other_deductions: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    bf_stcl: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    bf_ltcl: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        onupdate=utcnow,
        nullable=False,
    )


class TaxPaid(Base):
    __tablename__ = "taxes_paid"
    __table_args__ = (
        Index("ix_taxes_paid_holder_fy", "holder_id", "fy"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        nullable=False,
    )
    fy: Mapped[str] = mapped_column(String(16), nullable=False)
    date: Mapped[date] = mapped_column(Date, nullable=False)
    tax_type: Mapped[str] = mapped_column(String(30), nullable=False)
    source_or_challan: Mapped[str] = mapped_column(String(150), default="", nullable=False)
    bsr_code: Mapped[str | None] = mapped_column(String(20), nullable=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )


class FyTaxRule(Base):
    __tablename__ = "fy_tax_rules"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    fy: Mapped[str] = mapped_column(String(16), unique=True, index=True, nullable=False)
    rules_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        onupdate=utcnow,
        nullable=False,
    )


class RecurringIncome(Base):
    __tablename__ = "recurring_incomes"
    __table_args__ = (
        Index("ix_recurring_incomes_holder_active", "holder_id", "is_active"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    holder_id: Mapped[int] = mapped_column(
        ForeignKey("holders.id", ondelete="CASCADE"),
        nullable=False,
    )
    title: Mapped[str] = mapped_column(String(150), nullable=False)
    income_type: Mapped[str] = mapped_column(String(30), nullable=False)  # RENT | PENSION | SALARY | OTHER_INCOME
    frequency: Mapped[str] = mapped_column(String(20), default="MONTHLY", nullable=False)  # MONTHLY | QUARTERLY | HALF_YEARLY | ANNUAL
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        onupdate=utcnow,
        nullable=False,
    )
