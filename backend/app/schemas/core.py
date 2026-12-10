from __future__ import annotations

from datetime import date as DateType
from datetime import datetime
from decimal import Decimal
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class HolderBase(BaseModel):
    name: str = Field(default="", max_length=120)
    pan: str = Field(min_length=10, max_length=10)
    dob: DateType | None = None
    is_senior_citizen: bool = False
    holder_type: str = Field(
        default="INDIVIDUAL",
        pattern="^(INDIVIDUAL|SENIOR_CITIZEN|SUPER_SENIOR|HUF)$",
    )
    default_tax_regime: str = Field(default="NEW", pattern="^(OLD|NEW)$")

    @field_validator("pan")
    @classmethod
    def normalize_pan(cls, v: str) -> str:
        return v.strip().upper()


class HolderCreate(HolderBase):
    pass


class HolderUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    dob: DateType | None = None
    is_senior_citizen: bool | None = None
    holder_type: str | None = Field(
        default=None,
        pattern="^(INDIVIDUAL|SENIOR_CITIZEN|SUPER_SENIOR|HUF)$",
    )
    default_tax_regime: str | None = Field(default=None, pattern="^(OLD|NEW)$")


class HolderOut(HolderBase):
    model_config = ConfigDict(from_attributes=True)
    id: int
    is_custom_name: bool
    created_at: datetime
    updated_at: datetime


class AssetBase(BaseModel):
    asset_class: str = Field(pattern="^(MF|NPS|GOLD_ETF|SGB|PHYSICAL_GOLD|EQUITY|BENCHMARK)$")
    symbol_or_amfi_code: str = Field(min_length=1, max_length=64)
    isin: str | None = None
    name: str = Field(min_length=1, max_length=255)
    amc_or_issuer: str | None = None
    equity_pct: Decimal = Field(default=Decimal("0"), ge=0, le=100)
    debt_pct: Decimal = Field(default=Decimal("0"), ge=0, le=100)
    gold_pct: Decimal = Field(default=Decimal("0"), ge=0, le=100)
    tax_classification: str | None = Field(
        default=None,
        pattern="^(EQUITY_65|DEBT_SPECIFIED|NON_DEBT_24M)$",
    )
    is_custom_allocation: bool = False
    metadata_json: dict[str, Any] | None = None


class AssetCreate(AssetBase):
    pass


class AssetUpdate(BaseModel):
    symbol_or_amfi_code: str | None = Field(default=None, min_length=1, max_length=64)
    name: str | None = Field(default=None, min_length=1, max_length=255)
    isin: str | None = None
    amc_or_issuer: str | None = None
    equity_pct: Decimal | None = Field(default=None, ge=0, le=100)
    debt_pct: Decimal | None = Field(default=None, ge=0, le=100)
    gold_pct: Decimal | None = Field(default=None, ge=0, le=100)
    tax_classification: str | None = Field(
        default=None,
        pattern="^(EQUITY_65|DEBT_SPECIFIED|NON_DEBT_24M)$",
    )
    is_custom_allocation: bool | None = None
    metadata_json: dict[str, Any] | None = None


class AssetOut(AssetBase):
    model_config = ConfigDict(from_attributes=True)
    symbol_or_amfi_code: str = ""
    name: str = ""
    id: int
    created_at: datetime
    updated_at: datetime


class TransactionCreate(BaseModel):
    holder_id: int
    asset_id: int
    folio_or_ref: str = ""
    date: DateType
    type: str = Field(min_length=1, max_length=40)
    units: Decimal = Decimal("0")
    nav_or_price: Decimal = Decimal("0")
    amount: Decimal = Decimal("0")
    charges: Decimal = Decimal("0")
    nominee_name: str | None = None
    notes: str | None = None
    source: str = "MANUAL"


class TransactionUpdate(BaseModel):
    holder_id: int | None = None
    folio_or_ref: str | None = None
    date: DateType | None = None
    type: str | None = Field(default=None, min_length=1, max_length=40)
    units: Decimal | None = None
    nav_or_price: Decimal | None = None
    amount: Decimal | None = None
    charges: Decimal | None = None
    nominee_name: str | None = None
    notes: str | None = None


class TransactionOut(TransactionCreate):
    model_config = ConfigDict(from_attributes=True)
    id: int
    created_at: datetime


class CasTypeRuleCreate(BaseModel):
    cas_type: str = Field(min_length=1, max_length=80)
    sign_rule: str = Field(default="KEEP_AS_IS", pattern="^(INVERT_SIGN|KEEP_AS_IS|CONSIDER_ZERO)$")
    internal_type: str = Field(min_length=1, max_length=40)
    description: str | None = None
    is_active: bool = True


class CasTypeRuleOut(CasTypeRuleCreate):
    model_config = ConfigDict(from_attributes=True)
    id: int


class PricePointIn(BaseModel):
    date: DateType
    price: Decimal = Field(gt=0)


class TargetAllocationUpdate(BaseModel):
    equity_pct: float = Field(ge=0, le=100)
    debt_pct: float = Field(ge=0, le=100)
    gold_pct: float = Field(ge=0, le=100)
    cash_pct: float = Field(default=0, ge=0, le=100)
    monthly_expenses: float = Field(default=100000, ge=0)
