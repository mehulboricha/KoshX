from __future__ import annotations

from datetime import date

from sqlalchemy import Boolean, Date, ForeignKey, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin


class Holder(TimestampMixin, Base):
    __tablename__ = "holders"
    __table_args__ = (
        UniqueConstraint("user_id", "pan", name="uq_holder_user_pan"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        default=1,
        index=True,
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    pan: Mapped[str] = mapped_column(String(10), index=True, nullable=False)
    dob: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_senior_citizen: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    holder_type: Mapped[str] = mapped_column(String(20), default="INDIVIDUAL", nullable=False)
    default_tax_regime: Mapped[str] = mapped_column(String(10), default="NEW", nullable=False)
    is_custom_name: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
