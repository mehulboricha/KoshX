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
    Integer,
    Numeric,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, utcnow


class Vehicle(TimestampMixin, Base):
    __tablename__ = "vehicles"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    registration_no: Mapped[str] = mapped_column(String(30), nullable=False)
    make: Mapped[str] = mapped_column(String(60), nullable=False)
    model: Mapped[str] = mapped_column(String(60), nullable=False)
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fuel_type: Mapped[str] = mapped_column(String(20), default="PETROL", nullable=False)
    tank_capacity: Mapped[Decimal | None] = mapped_column(Numeric(10, 3), nullable=True)
    purchase_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    purchase_odometer: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal("0"), nullable=False)
    current_odometer: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    current_odometer_updated_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    puc_expiry_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    puc_number: Mapped[str | None] = mapped_column(String(60), nullable=True)
    rc_expiry_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    metadata_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)

    fuel_logs: Mapped[list[FuelLog]] = relationship(back_populates="vehicle", cascade="all, delete-orphan")
    fastag_logs: Mapped[list[FastagLog]] = relationship(back_populates="vehicle", cascade="all, delete-orphan")
    service_visits: Mapped[list[ServiceVisit]] = relationship(back_populates="vehicle", cascade="all, delete-orphan")
    service_rules: Mapped[list[VehicleServiceRule]] = relationship(
        back_populates="vehicle",
        cascade="all, delete-orphan",
    )
    accessories: Mapped[list[VehicleAccessory]] = relationship(back_populates="vehicle", cascade="all, delete-orphan")
    reimbursements: Mapped[list[VehicleSharedReimbursement]] = relationship(
        back_populates="vehicle",
        cascade="all, delete-orphan",
    )
    notes: Mapped[list[VehicleNote]] = relationship(back_populates="vehicle", cascade="all, delete-orphan")


class FuelLog(Base):
    __tablename__ = "fuel_logs"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    odometer: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    litres: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    total_cost: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    price_per_litre: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    is_full_tank: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    missed_previous_fill: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    vehicle: Mapped[Vehicle] = relationship(back_populates="fuel_logs")


class FastagLog(Base):
    __tablename__ = "fastag_logs"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    entry_type: Mapped[str] = mapped_column(String(30), nullable=False)  # TOLL | PARKING | ANNUAL_PASS | RECHARGE | OTHER
    description: Mapped[str] = mapped_column(String(200), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    pass_expiry_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    vehicle: Mapped[Vehicle] = relationship(back_populates="fastag_logs")


class ServiceVisit(Base):
    __tablename__ = "service_visits"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    odometer: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    title: Mapped[str] = mapped_column(String(150), nullable=False)
    workshop: Mapped[str | None] = mapped_column(String(120), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    vehicle: Mapped[Vehicle] = relationship(back_populates="service_visits")
    line_items: Mapped[list[ServiceLineItem]] = relationship(back_populates="visit", cascade="all, delete-orphan")


class ServiceLineItem(Base):
    __tablename__ = "service_line_items"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    visit_id: Mapped[int] = mapped_column(
        ForeignKey("service_visits.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    component_key: Mapped[str | None] = mapped_column(String(60), index=True, nullable=True)
    item_type: Mapped[str] = mapped_column(String(30), default="PART", nullable=False)
    description: Mapped[str] = mapped_column(String(200), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)

    visit: Mapped[ServiceVisit] = relationship(back_populates="line_items")


class VehicleServiceRule(Base):
    __tablename__ = "vehicle_service_rules"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    component_key: Mapped[str] = mapped_column(String(60), index=True, nullable=False)
    label: Mapped[str] = mapped_column(String(120), nullable=False)
    interval_km: Mapped[int | None] = mapped_column(Integer, nullable=True)
    interval_months: Mapped[int | None] = mapped_column(Integer, nullable=True)
    alert_days_before: Mapped[int] = mapped_column(Integer, default=90, nullable=False)
    alert_km_before: Mapped[int] = mapped_column(Integer, default=1000, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    vehicle: Mapped[Vehicle] = relationship(back_populates="service_rules")


class VehicleAccessory(Base):
    __tablename__ = "vehicle_accessories"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    item_name: Mapped[str] = mapped_column(String(150), nullable=False)
    date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    category: Mapped[str | None] = mapped_column(String(60), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    vehicle: Mapped[Vehicle] = relationship(back_populates="accessories")


class VehicleSharedReimbursement(Base):
    __tablename__ = "vehicle_shared_reimbursements"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    date: Mapped[date] = mapped_column(Date, index=True, nullable=False)
    payer_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    description: Mapped[str | None] = mapped_column(String(200), nullable=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    vehicle: Mapped[Vehicle] = relationship(back_populates="reimbursements")


class VehicleNote(TimestampMixin, Base):
    __tablename__ = "vehicle_notes"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    vehicle_id: Mapped[int] = mapped_column(
        ForeignKey("vehicles.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    title: Mapped[str] = mapped_column(String(150), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    tag: Mapped[str | None] = mapped_column(String(40), nullable=True)
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    vehicle: Mapped[Vehicle] = relationship(back_populates="notes")
