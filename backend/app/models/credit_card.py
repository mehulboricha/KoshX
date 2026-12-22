from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, utcnow


class CreditCard(TimestampMixin, Base):
    __tablename__ = "credit_cards"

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
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    issuer_bank: Mapped[str] = mapped_column(String(100), nullable=False)
    network: Mapped[str] = mapped_column(String(30), default="VISA", nullable=False)
    last_4_digits: Mapped[str] = mapped_column(String(4), nullable=False)
    issuance_or_renewal_date: Mapped[date] = mapped_column(Date, nullable=False)
    statement_day: Mapped[int | None] = mapped_column(Integer, nullable=True)
    due_day: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_ltf: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    annual_fee: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    include_gst_on_fee: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    annual_waiver_target: Mapped[Decimal | None] = mapped_column(Numeric(20, 6), nullable=True)
    primary_reward_name: Mapped[str] = mapped_column(String(60), default="Reward Points", nullable=False)
    primary_point_value_inr: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0.25"), nullable=False)
    secondary_reward_name: Mapped[str | None] = mapped_column(String(60), nullable=True)
    secondary_point_value_inr: Mapped[Decimal | None] = mapped_column(Numeric(20, 6), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE", index=True, nullable=False)
    closed_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    closed_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    card_color: Mapped[str | None] = mapped_column(String(40), nullable=True)

    point_value_history: Mapped[list[CreditCardPointValueHistory]] = relationship(
        back_populates="card",
        cascade="all, delete-orphan",
    )
    monthly_logs: Mapped[list[CreditCardMonthlyLog]] = relationship(
        back_populates="card",
        cascade="all, delete-orphan",
    )
    milestones: Mapped[list[CreditCardMilestone]] = relationship(
        back_populates="card",
        cascade="all, delete-orphan",
    )


class CreditCardPointValueHistory(Base):
    __tablename__ = "credit_card_point_value_history"
    __table_args__ = (
        UniqueConstraint("card_id", "currency_slot", "effective_from_month", name="uq_cc_pv_card_slot_month"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    card_id: Mapped[int] = mapped_column(
        ForeignKey("credit_cards.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    currency_slot: Mapped[str] = mapped_column(String(20), nullable=False)  # PRIMARY | SECONDARY
    value_inr: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    effective_from_month: Mapped[str] = mapped_column(String(7), nullable=False)  # YYYY-MM
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    card: Mapped[CreditCard] = relationship(back_populates="point_value_history")


class CreditCardMonthlyLog(TimestampMixin, Base):
    __tablename__ = "credit_card_monthly_logs"
    __table_args__ = (
        UniqueConstraint("card_id", "year_month", name="uq_cc_log_card_ym"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    card_id: Mapped[int] = mapped_column(
        ForeignKey("credit_cards.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    year_month: Mapped[str] = mapped_column(String(7), index=True, nullable=False)
    total_debits: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    reward_points_earned: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    secondary_coins_earned: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    cashback_earned_inr: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    reward_points_given_to_friends: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    cashback_given_to_friends_inr: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    annual_fee_charged_inr: Mapped[Decimal] = mapped_column(Numeric(20, 6), default=Decimal("0"), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    card: Mapped[CreditCard] = relationship(back_populates="monthly_logs")


class CreditCardMilestone(Base):
    __tablename__ = "credit_card_milestones"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    card_id: Mapped[int] = mapped_column(
        ForeignKey("credit_cards.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    label: Mapped[str] = mapped_column(String(150), nullable=False)
    target_spend: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    period_type: Mapped[str] = mapped_column(String(30), default="MEMBERSHIP_YEAR", nullable=False)
    reward_description: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    card: Mapped[CreditCard] = relationship(back_populates="milestones")
