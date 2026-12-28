from __future__ import annotations

from decimal import Decimal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import assert_holder_owned, get_current_user, require_admin
from app.database import get_db
from app.models import (
    AppSetting,
    Asset,
    CasTypeRule,
    DailyValuationCache,
    Holder,
    MfCatalog,
    PriceHistory,
    Transaction,
    User,
)
from app.schemas.core import (
    AssetCreate,
    AssetOut,
    AssetUpdate,
    CasTypeRuleCreate,
    CasTypeRuleOut,
    HolderCreate,
    HolderOut,
    HolderUpdate,
    PricePointIn,
    TargetAllocationUpdate,
    TransactionCreate,
    TransactionOut,
    TransactionUpdate,
)
from app.services.asset_classification import resolve_asset_tax_bucket, sync_mf_asset_allocations
from app.services.connectivity import is_network_error, is_wan_circuit_open, trip_wan_circuit
from app.services.defaults import DEFAULT_TARGET_ALLOCATION, ensure_default_cas_rules
from app.services.response_cache import serve_cached_json

router = APIRouter(tags=["core"])


async def _compute_holders(user_id: int, db: AsyncSession) -> list[dict]:
    rows = (await db.execute(select(Holder).where(Holder.user_id == user_id).order_by(Holder.id))).scalars().all()
    return [HolderOut.model_validate(r).model_dump(mode="json") for r in rows]


@router.get("/holders", response_model=list[HolderOut])
async def list_holders(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="holders",
        user_id=current_user.id,
        params={},
        compute_fn=lambda: _compute_holders(current_user.id, db),
        persist=False,
    )


@router.post("/holders", response_model=HolderOut, status_code=201)
async def create_holder(
    payload: HolderCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    dup = (
        await db.execute(
            select(Holder).where(Holder.user_id == current_user.id, Holder.pan == payload.pan)
        )
    ).scalar_one_or_none()
    if dup:
        raise HTTPException(status_code=409, detail=f"Holder with PAN {payload.pan} already exists")
    data = payload.model_dump()
    raw_name = (data.get("name") or "").strip()
    if raw_name:
        data["name"] = raw_name
        data["is_custom_name"] = True
    else:
        data["name"] = payload.pan
        data["is_custom_name"] = False
    holder = Holder(user_id=current_user.id, **data)
    db.add(holder)
    await db.commit()
    await db.refresh(holder)
    return holder


@router.patch("/holders/{holder_id}", response_model=HolderOut)
async def update_holder(
    holder_id: int,
    payload: HolderUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    holder = await assert_holder_owned(db, holder_id, current_user.id)
    updates = payload.model_dump(exclude_unset=True)
    if "name" in updates:
        raw_name = (updates["name"] or "").strip()
        if raw_name:
            updates["name"] = raw_name
            updates["is_custom_name"] = True
        else:
            updates["name"] = holder.pan
            updates["is_custom_name"] = False
    for k, v in updates.items():
        setattr(holder, k, v)
    await db.commit()
    await db.refresh(holder)
    return holder


@router.delete("/holders/{holder_id}", status_code=204)
async def delete_holder(
    holder_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    holder = await assert_holder_owned(db, holder_id, current_user.id)
    await db.execute(delete(DailyValuationCache).where(DailyValuationCache.holder_id == holder_id))
    await db.delete(holder)
    await db.commit()


async def _compute_assets(asset_class: str | None, db: AsyncSession) -> list[dict]:
    stmt = select(Asset).order_by(Asset.asset_class, Asset.name)
    if asset_class:
        stmt = stmt.where(Asset.asset_class == asset_class)
    rows = (await db.execute(stmt)).scalars().all()
    for a in rows:
        if not (a.name or "").strip():
            a.name = (a.symbol_or_amfi_code or "").strip() or f"Asset #{a.id}"
    return [AssetOut.model_validate(a).model_dump(mode="json") for a in rows]


@router.get("/assets", response_model=list[AssetOut])
async def list_assets(
    request: Request,
    asset_class: str | None = Query(default=None),
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="assets",
        user_id=None,
        params={"asset_class": asset_class},
        compute_fn=lambda: _compute_assets(asset_class, db),
        persist=False,
    )


@router.post("/assets", response_model=AssetOut, status_code=201)
async def create_asset(
    payload: AssetCreate,
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    dup = (
        await db.execute(
            select(Asset).where(
                Asset.asset_class == payload.asset_class,
                Asset.symbol_or_amfi_code == payload.symbol_or_amfi_code,
            )
        )
    ).scalar_one_or_none()
    if dup:
        raise HTTPException(status_code=409, detail="Asset with same class and code already exists")
    asset = Asset(**payload.model_dump())
    if asset.asset_class == "MF":
        is_default_alloc = (
            Decimal(str(asset.equity_pct)),
            Decimal(str(asset.debt_pct)),
            Decimal(str(asset.gold_pct)),
        ) in {(Decimal("100"), Decimal("0"), Decimal("0")), (Decimal("0"), Decimal("0"), Decimal("0"))}
        if not is_default_alloc and not payload.is_custom_allocation:
            asset.is_custom_allocation = True
        if asset.tax_classification is None:
            asset.tax_classification = resolve_asset_tax_bucket(asset)
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    if asset.asset_class == "MF" and not asset.is_custom_allocation:
        await sync_mf_asset_allocations(db, asset_ids=[asset.id])
        await db.refresh(asset)
    return asset


@router.patch("/assets/{asset_id}", response_model=AssetOut)
async def update_asset(
    asset_id: int,
    payload: AssetUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    asset = await db.get(Asset, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="Asset not found")
    if current_user.role != "ADMIN":
        owner_user_ids = (
            await db.execute(
                select(Holder.user_id)
                .join(Transaction, Transaction.holder_id == Holder.id)
                .where(Transaction.asset_id == asset.id)
                .distinct()
            )
        ).scalars().all()
        if owner_user_ids and any(uid != current_user.id for uid in owner_user_ids):
            raise HTTPException(status_code=403, detail="Shared market asset can only be edited by an admin")
    updates = payload.model_dump(exclude_unset=True)
    if "name" in updates:
        clean_name = (updates["name"] or "").strip()
        if not clean_name:
            raise HTTPException(status_code=422, detail="Asset name cannot be empty")
        updates["name"] = clean_name
    if "symbol_or_amfi_code" in updates:
        clean_code = (updates["symbol_or_amfi_code"] or "").strip()
        if not clean_code:
            raise HTTPException(status_code=422, detail="Asset code cannot be empty")
        updates["symbol_or_amfi_code"] = clean_code
    new_code = updates.get("symbol_or_amfi_code")
    if new_code and new_code != asset.symbol_or_amfi_code:
        dup = (
            await db.execute(
                select(Asset).where(
                    Asset.asset_class == asset.asset_class,
                    Asset.symbol_or_amfi_code == new_code,
                    Asset.id != asset.id,
                )
            )
        ).scalar_one_or_none()
        if dup:
            raise HTTPException(status_code=409, detail="Asset with same class and code already exists")
    unlocking = updates.get("is_custom_allocation") is False
    explicit_alloc_edit = any(
        k in updates for k in ("equity_pct", "debt_pct", "gold_pct", "tax_classification")
    )
    for k, v in updates.items():
        setattr(asset, k, v)
    if unlocking:
        asset.is_custom_allocation = False
    elif explicit_alloc_edit and "is_custom_allocation" not in updates:
        asset.is_custom_allocation = True

    await db.execute(delete(DailyValuationCache).where(DailyValuationCache.asset_id == asset.id))
    await db.commit()
    if unlocking and asset.asset_class == "MF":
        await sync_mf_asset_allocations(db, asset_ids=[asset.id])
    await db.refresh(asset)
    return asset


@router.post("/assets/{asset_id}/prices", status_code=201)
async def upsert_asset_prices(
    asset_id: int,
    points: list[PricePointIn],
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    asset = await db.get(Asset, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="Asset not found")
    if current_user.role != "ADMIN":
        if asset.asset_class == "BENCHMARK":
            raise HTTPException(status_code=403, detail="Benchmark prices can only be edited by an admin")
        owner_user_ids = (
            await db.execute(
                select(Holder.user_id)
                .join(Transaction, Transaction.holder_id == Holder.id)
                .where(Transaction.asset_id == asset.id)
                .distinct()
            )
        ).scalars().all()
        if owner_user_ids and any(uid != current_user.id for uid in owner_user_ids):
            raise HTTPException(status_code=403, detail="Shared market asset prices can only be edited by an admin")
    count = 0
    for pt in points:
        existing = (
            await db.execute(
                select(PriceHistory).where(
                    PriceHistory.asset_id == asset_id,
                    PriceHistory.date == pt.date,
                )
            )
        ).scalar_one_or_none()
        if existing:
            existing.price = pt.price
            existing.source = "MANUAL"
        else:
            db.add(PriceHistory(asset_id=asset_id, date=pt.date, price=pt.price, source="MANUAL"))
        count += 1
    if points:
        earliest_pt = min(pt.date for pt in points)
        await db.execute(
            delete(DailyValuationCache).where(
                DailyValuationCache.asset_id == asset_id,
                DailyValuationCache.date >= earliest_pt,
            )
        )
    await db.commit()
    return {"asset_id": asset_id, "upserted": count}


@router.get("/assets/search-mf")
async def search_mf_schemes(
    q: str = Query(min_length=2, max_length=80),
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict]:
    """Search AMFI mutual fund schemes via mfapi.in, falling back to local MfCatalog when WAN is offline."""
    if not is_wan_circuit_open():
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get("https://api.mfapi.in/mf/search", params={"q": q})
                resp.raise_for_status()
                rows = resp.json()
                return [
                    {"schemeCode": str(r.get("schemeCode")), "schemeName": str(r.get("schemeName"))}
                    for r in rows[:25]
                ]
        except Exception as exc:
            if is_network_error(exc):
                trip_wan_circuit(exc)

    like = f"%{q.strip()}%"
    local_rows = (
        await db.execute(
            select(MfCatalog.scheme_code, MfCatalog.scheme_name)
            .where(MfCatalog.scheme_name.ilike(like))
            .limit(25)
        )
    ).all()
    return [{"schemeCode": str(code), "schemeName": str(name)} for code, name in local_rows]


@router.get("/transactions")
async def list_transactions(
    holder_id: int | None = None,
    asset_id: int | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if holder_id is not None:
        await assert_holder_owned(db, holder_id, current_user.id)
    stmt = (
        select(Transaction, Holder.name, Holder.pan, Asset.name, Asset.asset_class)
        .join(Holder, Transaction.holder_id == Holder.id)
        .join(Asset, Transaction.asset_id == Asset.id)
        .where(Holder.user_id == current_user.id)
        .order_by(Transaction.date.desc(), Transaction.id.desc())
    )
    if holder_id is not None:
        stmt = stmt.where(Transaction.holder_id == holder_id)
    if asset_id is not None:
        stmt = stmt.where(Transaction.asset_id == asset_id)
    rows = (await db.execute(stmt)).all()
    return [
        {
            "id": tx.id,
            "holder_id": tx.holder_id,
            "holder_name": h_name,
            "holder_pan": h_pan,
            "asset_id": tx.asset_id,
            "asset_name": a_name,
            "asset_class": a_cls,
            "folio_or_ref": tx.folio_or_ref,
            "date": tx.date.isoformat(),
            "type": tx.type,
            "units": float(tx.units),
            "nav_or_price": float(tx.nav_or_price),
            "amount": float(tx.amount),
            "charges": float(tx.charges),
            "nominee_name": tx.nominee_name,
            "notes": tx.notes,
            "source": tx.source,
            "created_at": tx.created_at.isoformat(),
        }
        for tx, h_name, h_pan, a_name, a_cls in rows
    ]


async def _seed_tx_price_if_missing(db: AsyncSession, asset_id: int, tx_date, tx_type: str, nav_or_price) -> None:
    if nav_or_price is None or nav_or_price <= 0:
        return
    if tx_type.upper() in {"STAMP_DUTY", "STT", "SPLIT", "BONUS", "IGNORE"}:
        return
    existing = (
        await db.execute(
            select(PriceHistory.id).where(PriceHistory.asset_id == asset_id, PriceHistory.date == tx_date)
        )
    ).scalar_one_or_none()
    if existing is None:
        db.add(PriceHistory(asset_id=asset_id, date=tx_date, price=nav_or_price, source="MANUAL"))


@router.post("/transactions", response_model=TransactionOut, status_code=201)
async def create_transaction(
    payload: TransactionCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await assert_holder_owned(db, payload.holder_id, current_user.id)
    if not await db.get(Asset, payload.asset_id):
        raise HTTPException(status_code=404, detail="Asset not found")
    tx = Transaction(**payload.model_dump())
    db.add(tx)
    await _seed_tx_price_if_missing(db, payload.asset_id, payload.date, payload.type, payload.nav_or_price)
    await db.execute(
        delete(DailyValuationCache).where(
            DailyValuationCache.holder_id == payload.holder_id,
            DailyValuationCache.asset_id == payload.asset_id,
            DailyValuationCache.date >= payload.date,
        )
    )
    await db.commit()
    await db.refresh(tx)
    return tx


@router.patch("/transactions/{tx_id}", response_model=TransactionOut)
async def update_transaction(
    tx_id: int,
    payload: TransactionUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    tx = await db.get(Transaction, tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    await assert_holder_owned(db, tx.holder_id, current_user.id)
    old_date = tx.date
    updates = payload.model_dump(exclude_unset=True)
    if "holder_id" in updates:
        await assert_holder_owned(db, updates["holder_id"], current_user.id)
    for k, v in updates.items():
        setattr(tx, k, v)
    await _seed_tx_price_if_missing(db, tx.asset_id, tx.date, tx.type, tx.nav_or_price)
    inv_date = min(old_date, tx.date)
    await db.execute(
        delete(DailyValuationCache).where(
            DailyValuationCache.holder_id == tx.holder_id,
            DailyValuationCache.asset_id == tx.asset_id,
            DailyValuationCache.date >= inv_date,
        )
    )
    await db.commit()
    await db.refresh(tx)
    return tx


@router.delete("/transactions/{tx_id}", status_code=204)
async def delete_transaction(
    tx_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    tx = await db.get(Transaction, tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    await assert_holder_owned(db, tx.holder_id, current_user.id)
    await db.execute(
        delete(DailyValuationCache).where(
            DailyValuationCache.holder_id == tx.holder_id,
            DailyValuationCache.asset_id == tx.asset_id,
            DailyValuationCache.date >= tx.date,
        )
    )
    await db.delete(tx)
    await db.commit()


@router.get("/cas-rules", response_model=list[CasTypeRuleOut])
async def list_cas_rules(
    _current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await ensure_default_cas_rules(db)
    return (await db.execute(select(CasTypeRule).order_by(CasTypeRule.cas_type))).scalars().all()


@router.post("/cas-rules", response_model=CasTypeRuleOut, status_code=201)
async def upsert_cas_rule(
    payload: CasTypeRuleCreate,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    key = payload.cas_type.strip().upper()
    existing = (await db.execute(select(CasTypeRule).where(CasTypeRule.cas_type == key))).scalar_one_or_none()
    if existing:
        existing.sign_rule = payload.sign_rule
        existing.internal_type = payload.internal_type.upper()
        existing.description = payload.description
        existing.is_active = payload.is_active
        await db.commit()
        await db.refresh(existing)
        return existing
    rule = CasTypeRule(
        cas_type=key,
        sign_rule=payload.sign_rule,
        internal_type=payload.internal_type.upper(),
        description=payload.description,
        is_active=payload.is_active,
    )
    db.add(rule)
    await db.commit()
    await db.refresh(rule)
    return rule


async def _compute_target_allocation(user_id: int, db: AsyncSession) -> dict:
    row = await db.get(AppSetting, f"target_allocation:u{user_id}")
    if row is None and user_id == 1:
        row = await db.get(AppSetting, "target_allocation")
    return row.value_json if row else DEFAULT_TARGET_ALLOCATION


@router.get("/settings/target-allocation")
async def get_target_allocation(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await serve_cached_json(
        request,
        db,
        namespace="target_allocation",
        user_id=current_user.id,
        params={},
        compute_fn=lambda: _compute_target_allocation(current_user.id, db),
        persist=False,
    )


@router.put("/settings/target-allocation")
async def update_target_allocation(
    payload: TargetAllocationUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    total = payload.equity_pct + payload.debt_pct + payload.gold_pct + payload.cash_pct
    if abs(total - 100.0) > 0.01:
        raise HTTPException(status_code=400, detail="Target allocation percentages must sum to 100%")
    key = f"target_allocation:u{current_user.id}"
    row = await db.get(AppSetting, key)
    data = payload.model_dump()
    if row:
        row.value_json = data
    else:
        db.add(AppSetting(key=key, value_json=data))
    await db.commit()
    return data
