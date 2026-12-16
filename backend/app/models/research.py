from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, utcnow


class MfCatalog(Base):
    __tablename__ = "mf_catalog"
    __table_args__ = {"schema": "cache_db"}

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    scheme_code: Mapped[str] = mapped_column(String(20), unique=True, index=True, nullable=False)
    isin_growth: Mapped[str | None] = mapped_column(String(24), index=True, nullable=True)
    isin_reinvest: Mapped[str | None] = mapped_column(String(24), nullable=True)
    scheme_name: Mapped[str] = mapped_column(String(300), index=True, nullable=False)
    amc: Mapped[str | None] = mapped_column(String(160), index=True, nullable=True)
    broad_category: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    sebi_category: Mapped[str | None] = mapped_column(String(120), index=True, nullable=True)
    plan: Mapped[str] = mapped_column(String(20), default="DIRECT", index=True, nullable=False)
    option: Mapped[str] = mapped_column(String(20), default="GROWTH", index=True, nullable=False)
    latest_nav: Mapped[Decimal | None] = mapped_column(Numeric(20, 4), nullable=True)
    nav_date: Mapped[date | None] = mapped_column(Date, nullable=True)

    kuvera_code: Mapped[str | None] = mapped_column(String(40), index=True, nullable=True)
    return_1y: Mapped[float | None] = mapped_column(Float, nullable=True)
    return_3y: Mapped[float | None] = mapped_column(Float, nullable=True)
    return_5y: Mapped[float | None] = mapped_column(Float, nullable=True)
    return_inception: Mapped[float | None] = mapped_column(Float, nullable=True)
    volatility: Mapped[float | None] = mapped_column(Float, nullable=True)

    expense_ratio: Mapped[float | None] = mapped_column(Float, nullable=True)
    aum_cr: Mapped[float | None] = mapped_column(Float, nullable=True)
    fund_manager: Mapped[str | None] = mapped_column(Text, nullable=True)
    fund_rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    crisil_rating: Mapped[str | None] = mapped_column(String(64), nullable=True)
    inception_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    portfolio_turnover: Mapped[float | None] = mapped_column(Float, nullable=True)
    quant_score: Mapped[float | None] = mapped_column(Float, nullable=True)

    details_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    holdings_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        onupdate=utcnow,
        nullable=False,
    )


class MfWatchlist(Base):
    __tablename__ = "mf_watchlist"
    __table_args__ = (
        UniqueConstraint("user_id", "scheme_code", name="uq_mf_watchlist_user_scheme"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    scheme_code: Mapped[str] = mapped_column(String(20), index=True, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        nullable=False,
    )
