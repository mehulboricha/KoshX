from __future__ import annotations

from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal

from dateutil.relativedelta import relativedelta

from app.engine.xirr import CashFlow

INFLOW_TYPES = frozenset({
    "BUY",
    "PURCHASE",
    "SIP",
    "SWITCH_IN",
    "STP_IN",
    "DIVIDEND_REINVEST",
    "BONUS",
    "OPENING_BALANCE",
    "TRANSFER_IN",
    "ALLOTMENT",
})

OUTFLOW_TYPES = frozenset({
    "SELL",
    "REDEMPTION",
    "SWITCH_OUT",
    "STP_OUT",
    "TRANSFER_OUT",
    "SGB_MATURITY",
    "SGB_PREMATURE_REDEMPTION",
})

CORPORATE_SPLIT_TYPES = frozenset({"SPLIT"})

NON_UNIT_TYPES = frozenset({
    "IDCW_PAYOUT",
    "DIVIDEND_PAYOUT",
    "STAMP_DUTY",
    "IGNORE",
})

GRANDFATHERING_CUTOFF = date(2018, 2, 1)


def to_pure_date(value: date | datetime) -> date:
    """Strip any time/timezone component to a pure calendar date."""
    if isinstance(value, datetime):
        return value.date()
    return value


def is_ltcg_eligible(
    purchase_date: date | datetime,
    eval_date: date | datetime,
    ltcg_months: int = 12,
) -> bool:
    """
    Indian tax LTCG exact-anniversary rule.

    Units qualify as LTCG ONLY if held strictly more than `ltcg_months` calendar months:
        (purchase_date + relativedelta(months=ltcg_months)) < eval_date
    Selling on the exact anniversary date returns False (STCG).
    """
    p_date = to_pure_date(purchase_date)
    e_date = to_pure_date(eval_date)
    anniversary = p_date + relativedelta(months=ltcg_months)
    return anniversary < e_date


def ltcg_eligibility_date(purchase_date: date | datetime, ltcg_months: int = 12) -> date:
    """First calendar date on which units from `purchase_date` qualify for LTCG."""
    p_date = to_pure_date(purchase_date)
    return p_date + relativedelta(months=ltcg_months, days=1)


def resolve_effective_amount(
    tx_type: str,
    units: Decimal | float | int,
    nav_or_price: Decimal | float | int,
    amount: Decimal | float | int | None,
) -> Decimal:
    """
    CAS edge-case rule:
    If a DIVIDEND_REINVEST row has amount 0 or None, compute abs(units) * abs(nav_or_price).
    """
    amt = Decimal(str(amount)) if amount is not None else Decimal("0")
    if tx_type.upper() == "DIVIDEND_REINVEST" and amt == Decimal("0"):
        u = abs(Decimal(str(units)))
        p = abs(Decimal(str(nav_or_price)))
        return u * p
    return amt


def apply_cas_sign_rule(
    units: Decimal | float | int,
    amount: Decimal | float | int,
    sign_rule: str,
) -> tuple[Decimal, Decimal]:
    """Apply configurable CAS sign rule: INVERT_SIGN, KEEP_AS_IS, or CONSIDER_ZERO."""
    u = Decimal(str(units))
    a = Decimal(str(amount))
    rule = sign_rule.upper()
    if rule == "INVERT_SIGN":
        return -u, -a
    if rule == "CONSIDER_ZERO":
        return Decimal("0"), Decimal("0")
    return u, a


@dataclass(frozen=True)
class LedgerTx:
    tx_id: int
    date: date
    tx_type: str
    units: Decimal
    nav_or_price: Decimal
    amount: Decimal
    charges: Decimal = Decimal("0")
    sign_rule: str = "KEEP_AS_IS"
    notes: str = ""


@dataclass
class OpenLot:
    tx_id: int
    purchase_date: date
    original_units: Decimal
    remaining_units: Decimal
    cost_per_unit: Decimal

    @property
    def cost_basis(self) -> Decimal:
        return self.remaining_units * self.cost_per_unit


@dataclass(frozen=True)
class RealizedLot:
    buy_tx_id: int
    sell_tx_id: int
    buy_date: date
    sell_date: date
    units: Decimal
    cost_per_unit: Decimal
    cost_basis: Decimal
    grandfathered_cost_basis: Decimal
    sale_price_per_unit: Decimal
    sale_proceeds: Decimal
    gain: Decimal
    grandfathered_gain: Decimal
    holding_days: int
    is_ltcg: bool
    sell_tx_type: str = "SELL"


@dataclass
class FifoResult:
    open_lots: list[OpenLot] = field(default_factory=list)
    realized_lots: list[RealizedLot] = field(default_factory=list)
    cash_flows: list[CashFlow] = field(default_factory=list)
    idcw_payouts: Decimal = Decimal("0")
    unmatched_sell_units: Decimal = Decimal("0")

    @property
    def total_units(self) -> Decimal:
        return sum((lot.remaining_units for lot in self.open_lots), Decimal("0"))

    @property
    def total_cost_basis(self) -> Decimal:
        return sum((lot.cost_basis for lot in self.open_lots), Decimal("0"))

    @property
    def realized_stcg(self) -> Decimal:
        return sum((r.grandfathered_gain for r in self.realized_lots if not r.is_ltcg), Decimal("0"))

    @property
    def realized_ltcg(self) -> Decimal:
        return sum((r.grandfathered_gain for r in self.realized_lots if r.is_ltcg), Decimal("0"))


def run_fifo(
    transactions: Iterable[LedgerTx],
    as_of_date: date | datetime | None = None,
    ltcg_months: int = 12,
    fmv_2018_01_31: Decimal | float | None = None,
) -> FifoResult:
    """
    Run strict FIFO lot matching on a sequence of transactions for a single
    (holder_id, asset_id, folio_or_ref) bucket.
    """
    cutoff = to_pure_date(as_of_date) if as_of_date is not None else None
    fmv_2018 = Decimal(str(fmv_2018_01_31)) if fmv_2018_01_31 is not None else None

    def _priority(tx_type: str) -> int:
        t = tx_type.upper()
        if t in INFLOW_TYPES:
            return 0
        if t in CORPORATE_SPLIT_TYPES:
            return 1
        if t in NON_UNIT_TYPES:
            return 2
        return 3

    normalized: list[LedgerTx] = []
    for tx in transactions:
        d = to_pure_date(tx.date)
        if cutoff is not None and d > cutoff:
            continue
        normalized.append(
            LedgerTx(
                tx_id=tx.tx_id,
                date=d,
                tx_type=tx.tx_type.upper(),
                units=Decimal(str(tx.units)),
                nav_or_price=Decimal(str(tx.nav_or_price)),
                amount=Decimal(str(tx.amount)),
                charges=Decimal(str(tx.charges)),
                sign_rule=tx.sign_rule,
            )
        )

    normalized.sort(key=lambda t: (t.date, _priority(t.tx_type), t.tx_id))

    lots: deque[OpenLot] = deque()
    realized: list[RealizedLot] = []
    cash_flows: list[CashFlow] = []
    idcw_total = Decimal("0")
    unmatched = Decimal("0")

    for tx in normalized:
        units, amount = apply_cas_sign_rule(tx.units, tx.amount, tx.sign_rule)
        eff_amount = resolve_effective_amount(tx.tx_type, units, tx.nav_or_price, amount)

        if tx.tx_type in NON_UNIT_TYPES:
            if tx.tx_type in {"IDCW_PAYOUT", "DIVIDEND_PAYOUT"}:
                payout = abs(eff_amount)
                idcw_total += payout
                if payout > 0:
                    cash_flows.append(CashFlow(date=tx.date, amount=float(payout)))
            continue

        if tx.tx_type in CORPORATE_SPLIT_TYPES:
            # Preserve purchase_date on every open lot while scaling units and cost_per_unit
            current_total = sum((lot.remaining_units for lot in lots), Decimal("0"))
            if current_total > Decimal("0"):
                if units > Decimal("0"):
                    multiplier = (current_total + units) / current_total
                elif tx.nav_or_price > Decimal("0"):
                    multiplier = tx.nav_or_price
                else:
                    multiplier = Decimal("1")
                if multiplier > Decimal("0") and multiplier != Decimal("1"):
                    for lot in lots:
                        lot.original_units *= multiplier
                        lot.remaining_units *= multiplier
                        lot.cost_per_unit /= multiplier
            continue

        # Determine whether this transaction is a purchase or redemption
        is_inflow = tx.tx_type in INFLOW_TYPES or (tx.tx_type not in OUTFLOW_TYPES and units > 0)
        is_outflow = tx.tx_type in OUTFLOW_TYPES or (tx.tx_type not in INFLOW_TYPES and units < 0)

        abs_units = abs(units)
        if is_inflow and abs_units > Decimal("0"):
            if tx.tx_type == "BONUS":
                total_cost = Decimal("0")
            else:
                base_amt = abs(eff_amount) if eff_amount != Decimal("0") else abs_units * abs(tx.nav_or_price)
                total_cost = base_amt + abs(tx.charges)
            cost_per_unit = total_cost / abs_units
            lots.append(
                OpenLot(
                    tx_id=tx.tx_id,
                    purchase_date=tx.date,
                    original_units=abs_units,
                    remaining_units=abs_units,
                    cost_per_unit=cost_per_unit,
                )
            )
            # Reinvested dividend is not external fresh capital in some conventions,
            # or for scheme XIRR, external outflows exclude internal dividend reinvest.
            # Standard Kuvera/Groww convention: cash_flows include purchases (negative);
            # DIVIDEND_REINVEST is both payout (+amt) and reinvest (-amt) -> net 0 external cashflow.
            if tx.tx_type not in {"DIVIDEND_REINVEST", "BONUS"}:
                outflow_amt = abs(eff_amount) if eff_amount != Decimal("0") else abs_units * abs(tx.nav_or_price)
                outflow_amt += abs(tx.charges)
                if outflow_amt > 0:
                    cash_flows.append(CashFlow(date=tx.date, amount=-float(outflow_amt)))

        elif is_outflow and abs_units > Decimal("0"):
            gross_proceeds = abs(eff_amount) if eff_amount != Decimal("0") else abs_units * abs(tx.nav_or_price)
            net_proceeds = gross_proceeds - abs(tx.charges)
            sale_price_per_unit = net_proceeds / abs_units

            if net_proceeds != Decimal("0"):
                cash_flows.append(CashFlow(date=tx.date, amount=float(net_proceeds)))

            units_to_deplete = abs_units
            while units_to_deplete > Decimal("0") and lots:
                head = lots[0]
                matched = min(head.remaining_units, units_to_deplete)
                cost_basis = matched * head.cost_per_unit

                # Sec 112A Jan 31, 2018 grandfathering for LTCG equity
                ltcg = is_ltcg_eligible(head.purchase_date, tx.date, ltcg_months=ltcg_months)
                gf_cost_per_unit = head.cost_per_unit
                if ltcg and fmv_2018 is not None and head.purchase_date < GRANDFATHERING_CUTOFF:
                    stepped = min(fmv_2018, sale_price_per_unit)
                    gf_cost_per_unit = max(head.cost_per_unit, stepped)

                gf_cost_basis = matched * gf_cost_per_unit
                proceeds_slice = matched * sale_price_per_unit
                realized.append(
                    RealizedLot(
                        buy_tx_id=head.tx_id,
                        sell_tx_id=tx.tx_id,
                        buy_date=head.purchase_date,
                        sell_date=tx.date,
                        units=matched,
                        cost_per_unit=head.cost_per_unit,
                        cost_basis=cost_basis,
                        grandfathered_cost_basis=gf_cost_basis,
                        sale_price_per_unit=sale_price_per_unit,
                        sale_proceeds=proceeds_slice,
                        gain=proceeds_slice - cost_basis,
                        grandfathered_gain=proceeds_slice - gf_cost_basis,
                        holding_days=(tx.date - head.purchase_date).days,
                        is_ltcg=ltcg,
                        sell_tx_type=tx.tx_type,
                    )
                )

                head.remaining_units -= matched
                units_to_deplete -= matched
                if head.remaining_units <= Decimal("1e-9"):
                    lots.popleft()

            if units_to_deplete > Decimal("1e-9"):
                unmatched += units_to_deplete

    return FifoResult(
        open_lots=list(lots),
        realized_lots=realized,
        cash_flows=cash_flows,
        idcw_payouts=idcw_total,
        unmatched_sell_units=unmatched,
    )


def compute_fifo_timeline(
    transactions: Iterable[LedgerTx],
    sample_dates: Iterable[date],
) -> dict[date, tuple[Decimal, Decimal]]:
    """
    Single-pass O(N + D) streaming FIFO evaluator returning {date: (total_units, total_cost_basis)}
    for every date in `sample_dates`. Avoids re-running FIFO from scratch for each chart point.
    """
    sorted_dates = sorted({to_pure_date(d) for d in sample_dates})
    if not sorted_dates:
        return {}

    def _priority(tx_type: str) -> int:
        t = tx_type.upper()
        if t in INFLOW_TYPES:
            return 0
        if t in CORPORATE_SPLIT_TYPES:
            return 1
        if t in NON_UNIT_TYPES:
            return 2
        return 3

    cutoff = sorted_dates[-1]
    normalized: list[LedgerTx] = []
    for tx in transactions:
        d = to_pure_date(tx.date)
        if d <= cutoff:
            normalized.append(
                LedgerTx(
                    tx_id=tx.tx_id,
                    date=d,
                    tx_type=tx.tx_type.upper(),
                    units=Decimal(str(tx.units)),
                    nav_or_price=Decimal(str(tx.nav_or_price)),
                    amount=Decimal(str(tx.amount)),
                    charges=Decimal(str(tx.charges)),
                    sign_rule=tx.sign_rule,
                )
            )
    normalized.sort(key=lambda t: (t.date, _priority(t.tx_type), t.tx_id))

    lots: deque[OpenLot] = deque()
    running_units = Decimal("0")
    running_cost = Decimal("0")
    out: dict[date, tuple[Decimal, Decimal]] = {}
    tx_idx = 0
    n_tx = len(normalized)

    for dt in sorted_dates:
        while tx_idx < n_tx and normalized[tx_idx].date <= dt:
            tx = normalized[tx_idx]
            tx_idx += 1

            units, amount = apply_cas_sign_rule(tx.units, tx.amount, tx.sign_rule)
            eff_amount = resolve_effective_amount(tx.tx_type, units, tx.nav_or_price, amount)

            if tx.tx_type in NON_UNIT_TYPES:
                continue

            if tx.tx_type in CORPORATE_SPLIT_TYPES:
                if running_units > Decimal("0"):
                    if units > Decimal("0"):
                        multiplier = (running_units + units) / running_units
                    elif tx.nav_or_price > Decimal("0"):
                        multiplier = tx.nav_or_price
                    else:
                        multiplier = Decimal("1")
                    if multiplier > Decimal("0") and multiplier != Decimal("1"):
                        for lot in lots:
                            lot.original_units *= multiplier
                            lot.remaining_units *= multiplier
                            lot.cost_per_unit /= multiplier
                        running_units *= multiplier
                continue

            is_inflow = tx.tx_type in INFLOW_TYPES or (tx.tx_type not in OUTFLOW_TYPES and units > 0)
            is_outflow = tx.tx_type in OUTFLOW_TYPES or (tx.tx_type not in INFLOW_TYPES and units < 0)
            abs_units = abs(units)

            if is_inflow and abs_units > Decimal("0"):
                if tx.tx_type == "BONUS":
                    total_cost = Decimal("0")
                else:
                    base_amt = abs(eff_amount) if eff_amount != Decimal("0") else abs_units * abs(tx.nav_or_price)
                    total_cost = base_amt + abs(tx.charges)
                lots.append(
                    OpenLot(
                        tx_id=tx.tx_id,
                        purchase_date=tx.date,
                        original_units=abs_units,
                        remaining_units=abs_units,
                        cost_per_unit=total_cost / abs_units,
                    )
                )
                running_units += abs_units
                running_cost += total_cost
            elif is_outflow and abs_units > Decimal("0"):
                units_to_deplete = abs_units
                while units_to_deplete > Decimal("0") and lots:
                    head = lots[0]
                    matched = min(head.remaining_units, units_to_deplete)
                    cost_slice = matched * head.cost_per_unit
                    head.remaining_units -= matched
                    units_to_deplete -= matched
                    running_units -= matched
                    running_cost -= cost_slice
                    if head.remaining_units <= Decimal("1e-9"):
                        lots.popleft()
                if running_units < Decimal("1e-9"):
                    running_units = Decimal("0")
                    running_cost = Decimal("0")

        out[dt] = (running_units, running_cost)

    return out
