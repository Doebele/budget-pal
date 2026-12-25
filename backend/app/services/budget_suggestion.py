"""
Budgetvorschlag aus den echten Ausgaben.

Liest die Buchungen (Reale Angaben) der letzten zwölf vollen Monate und schlägt
je Oberkategorie den Durchschnitt pro Monat vor. Der Durchschnitt und nicht der
Median, weil nur er auch Ferien und Jahresrechnungen deckt; der Median steht
als «typischer Monat» daneben.

Übernommen wird erst auf Wunsch, in die Budgets der Empirischen Angaben.
"""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from statistics import median
from typing import List, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.taxonomy import load_merged_taxonomy_for_user, resolve_super_category_row
from app.models.models import (
    Account, Budget, BudgetPeriod, Transaction, User, counted_in_totals,
)
from app.services.currency_service import convert_with_eur_rates, currency_service
from app.services.month_budget import FIXED_COSTS, NOT_SPENDING, current_budgets
from app.services.plan_schedule import MONTH_STEP

WINDOW_MONTHS = 12
#: Aus weniger Monaten wäre der Vorschlag Zufall
MIN_MONTHS = 3
#: Ein Randmonat gilt als vollständig, wenn die Buchungen bis auf so viele Tage reichen
EDGE_DAYS = 7


def _shift(month_start: date, months: int) -> date:
    year, month0 = divmod(month_start.year * 12 + month_start.month - 1 + months, 12)
    return date(year, month0 + 1, 1)


def full_months(first: date, last: date, today: date) -> tuple[date, date]:
    """Fenster [Start, Ende) der vollen Monate zwischen erster und letzter Buchung.

    Der laufende Monat zählt nie. Endet der letzte Import mitten im Monat, fehlt
    dessen Rest: der Monat sähe zu billig aus.
    """
    end = _shift(last, 1)
    if (end - last).days > EDGE_DAYS:
        end = _shift(last, 0)
    end = min(end, _shift(today, 0))
    start = _shift(first, 0 if first.day <= EDGE_DAYS else 1)
    return max(start, _shift(end, -WINDOW_MONTHS)), end


def round_up(amount: float) -> float:
    """Auf die nächsten 10 Franken aufrunden (unter 100: auf 5)."""
    step = 10 if amount >= 100 else 5
    return float(math.ceil(round(amount, 2) / step) * step)


def _utc(d: date) -> datetime:
    return datetime(d.year, d.month, d.day, tzinfo=timezone.utc)


async def suggest_budgets(user: User, db: AsyncSession, today: date) -> dict:
    own_bookings = (
        Account.user_id == user.id,
        Transaction.is_deleted.isnot(True),
        counted_in_totals(),
    )
    first, last = (await db.execute(
        select(func.min(Transaction.date), func.max(Transaction.date))
        .join(Account, Transaction.account_id == Account.id)
        .where(*own_bookings, Transaction.date < _utc(today + timedelta(days=1)))
    )).one()
    if first is None:
        return _result(0)

    start, end = full_months(first.date(), last.date(), today)
    rows = (await db.execute(
        select(Transaction).join(Account, Transaction.account_id == Account.id)
        .where(*own_bookings, Transaction.date >= _utc(start), Transaction.date < _utc(end))
    )).scalars().all() if start < end else []

    # Ein Monat ganz ohne Buchungen wurde nicht importiert; er senkt den Schnitt nicht.
    n = len({(t.date.year, t.date.month) for t in rows})
    if n < MIN_MONTHS:
        return _result(n)

    taxonomy = await load_merged_taxonomy_for_user(db, user.id)
    rates = await currency_service.get_rates("EUR")
    average: dict[str, float] = defaultdict(float)
    monthly: dict[str, dict] = defaultdict(lambda: defaultdict(float))
    for t in rows:
        if t.amount >= 0:
            continue
        sc_id = resolve_super_category_row(taxonomy, (t.category or "").strip())["id"]
        amount = abs(convert_with_eur_rates(rates, t.amount, (t.currency or "CHF").strip().upper(), "CHF"))
        # Bei wenigen Monaten zählt eine Jahresrechnung trotzdem nur mit einem Zwölftel
        step = MONTH_STEP.get(t.periodicity or "monthly", 1) if t.is_recurring else 1
        average[sc_id] += amount / max(n, step)
        monthly[sc_id][(t.date.year, t.date.month)] += amount

    current: dict[str, float] = defaultdict(float)
    for b in await current_budgets(db, user.id):
        current[_budget_super(taxonomy, b)] += abs(b.amount)

    categories = [
        {
            "id": sc["id"],
            "label": sc["label"],
            "fixed": sc["id"] in FIXED_COSTS,
            "current": round(current[sc["id"]], 2),
            "average": round(average[sc["id"]], 2),
            "typical": round(median([*monthly[sc["id"]].values()] + [0.0] * (n - len(monthly[sc["id"]]))), 2),
            "suggested": round_up(average[sc["id"]]),
        }
        for sc in taxonomy
        # Ohne Buchungen kein Vorschlag: das bestehende Budget bleibt
        if sc["id"] not in NOT_SPENDING and average.get(sc["id"], 0) >= 0.01
    ]
    return _result(n, start, end - timedelta(days=1), categories)


async def apply_budgets(user: User, db: AsyncSession, amounts: dict[str, float]) -> None:
    """Monatsbudgets je Oberkategorie setzen (CHF). Commit macht der Aufrufer.

    Hat eine Oberkategorie mehrere Budgets (Miete + Nebenkosten), behalten sie
    ihr Verhältnis; ohne Budget entsteht eines mit dem Namen der Oberkategorie.
    """
    taxonomy = await load_merged_taxonomy_for_user(db, user.id)
    labels = {sc["id"]: sc["label"] for sc in taxonomy if sc["id"] not in NOT_SPENDING}
    unknown = set(amounts) - set(labels)
    if unknown:
        raise ValueError(f"Unbekannte Kategorie: {', '.join(sorted(unknown))}")

    budgets = await current_budgets(db, user.id)
    by_super: dict[str, List[Budget]] = defaultdict(list)
    for b in budgets:
        by_super[_budget_super(taxonomy, b)].append(b)

    # Frontend und Analyse zeigen nur den neuesten Satz (höchstes created_at):
    # neue Zeilen gehören zum selben Satz, sonst verschwänden die übrigen Budgets.
    batch = (await db.execute(
        select(func.max(Budget.created_at))
        .where(Budget.user_id == user.id, Budget.notes.isnot(None))
    )).scalar_one_or_none() or datetime.now(timezone.utc)

    for sc_id, amount in amounts.items():
        rows = by_super.get(sc_id, [])
        total = sum(abs(b.amount) for b in rows)
        if not rows:
            db.add(Budget(
                user_id=user.id, amount=round(amount, 2), period=BudgetPeriod.monthly,
                year=date.today().year, notes=labels[sc_id], created_at=batch,
            ))
            continue
        rows.sort(key=lambda b: abs(b.amount))
        left = round(amount, 2)
        for b in rows[:-1]:
            b.amount = round(amount * abs(b.amount) / total, 2) if total else 0.0
            left -= b.amount
        rows[-1].amount = round(left, 2)  # der grösste Posten nimmt den Rundungsrest
    await db.flush()


def _budget_super(taxonomy: List[dict], budget: Budget) -> str:
    return resolve_super_category_row(taxonomy, budget.notes.strip(), is_wizard=True)["id"]


def _result(
    months: int,
    start: Optional[date] = None,
    end: Optional[date] = None,
    categories: Optional[List[dict]] = None,
) -> dict:
    return {
        "months": months,
        "months_needed": MIN_MONTHS,
        "period_start": start,
        "period_end": end,
        "categories": categories or [],
    }
