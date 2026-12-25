from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import (
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, utcnow

if TYPE_CHECKING:
    from app.models.vehicle import Vehicle


class InsurancePolicy(TimestampMixin, Base):
    __tablename__ = "insurance_policies"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    holder_id: Mapped[int | None] = mapped_column(
        ForeignKey("holders.id", ondelete="SET NULL"),
        index=True,
        nullable=True,
    )
    vehicle_id: Mapped[int | None] = mapped_column(
        ForeignKey("vehicles.id", ondelete="SET NULL"),
        index=True,
        nullable=True,
    )
    policy_type: Mapped[str] = mapped_column(String(30), index=True, nullable=False)
    policy_name: Mapped[str] = mapped_column(String(160), nullable=False)
    insurer: Mapped[str] = mapped_column(String(120), nullable=False)
    policy_number: Mapped[str] = mapped_column(String(100), nullable=False)
    covered_members: Mapped[str | None] = mapped_column(String(240), nullable=True)
    sum_insured: Mapped[Decimal] = mapped_column(Numeric(20, 2), default=Decimal("0"), nullable=False)
    premium_amount: Mapped[Decimal] = mapped_column(Numeric(20, 2), default=Decimal("0"), nullable=False)
    premium_frequency: Mapped[str] = mapped_column(String(20), default="ANNUAL", nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    expiry_date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    grace_period_days: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    alert_days_before: Mapped[int] = mapped_column(Integer, default=90, nullable=False)
    nominee_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    ncb_pct: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    tpa_or_helpline: Mapped[str | None] = mapped_column(String(200), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE", index=True, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    renewals: Mapped[list[InsuranceRenewal]] = relationship(
        back_populates="policy",
        cascade="all, delete-orphan",
        order_by="InsuranceRenewal.renewed_on.desc(), InsuranceRenewal.id.desc()",
    )
    vehicle: Mapped[Vehicle | None] = relationship()


class InsuranceRenewal(Base):
    __tablename__ = "insurance_renewals"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    policy_id: Mapped[int] = mapped_column(
        ForeignKey("insurance_policies.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    renewed_on: Mapped[date] = mapped_column(Date, nullable=False)
    previous_expiry_date: Mapped[date] = mapped_column(Date, nullable=False)
    new_start_date: Mapped[date] = mapped_column(Date, nullable=False)
    new_expiry_date: Mapped[date] = mapped_column(Date, nullable=False)
    premium_paid: Mapped[Decimal] = mapped_column(Numeric(20, 2), default=Decimal("0"), nullable=False)
    sum_insured: Mapped[Decimal] = mapped_column(Numeric(20, 2), default=Decimal("0"), nullable=False)
    ncb_pct: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    policy: Mapped[InsurancePolicy] = relationship(back_populates="renewals")
