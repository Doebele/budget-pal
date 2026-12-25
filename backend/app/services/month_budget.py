"""
Monatsbudget pro Oberkategorie: Budget (Wizard) gegen Ausgaben (Buchungen).

Eine Rechnung für zwei Verbraucher — die Monatsansicht im Dashboard und die
Budgetwarnungen (`anomaly_detector`). Beide müssen dieselben Zahlen zeigen.

Budget und Ausgaben werden verglichen, nie vermischt: das Budget stammt aus den
Empirischen Angaben, die Ausgaben aus den importierten Buchungen.
"""

from __future__ import annotations

from calendar import monthrange
from datetime import date, datetime, timedelta, timezone
from typing import Iterable, List, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.taxonomy import load_merged_taxonomy_for_user, resolve_super_category_row
from app.models.models import Account, Budget, RecurringPlan, Transaction, User, counted_in_totals
from app.services.currency_service import (
    convert_with_eur_rates,
    currency_service,
    normalize_reference_currency,
)
from app.services.plan_schedule import MONTH_STEP, monthly_equivalent, next_due_date

#: Fixkosten sind nach der Monatszahlung immer (fast) ausgeschöpft. Ihr Rest ist
#: kein Geld für den Alltag: die noch offene Miete ist nicht «verfügbar».
FIXED_COSTS = {"wohnen", "versicherungen", "abos", "steuern"}

#: Sparen ist keine Ausgabe (die Oberkategorie enthält auch Lohn und Anlagen).
NOT_SPENDING = {"sparen"}

#: Kalkulatorische Posten ohne Zahlung. Als Budget mitgezählt, sähe die
#: Rücklage fürs Auto wie frei verfügbares Geld aus.
_NON_CASH_LABELS = {"auto-amortisation"}

UPCOMING_DAYS = 31
UPCOMING_LIMIT = 5


async def current_budgets(db: AsyncSession, user_id: int) -> List[Budget]:
    """Geltende Monatsbudgets: je Wizard-Bezeichnung zählt nur der neueste Eintrag."""
    budgets = (await db.execute(
        select(Budget)
        .where(Budget.user_id == user_id, Budget.notes.isnot(None))
        .order_by(Budget.created_at.desc(), Budget.id.desc())
    )).scalars().all()

    by_label: dict[str, Budget] = {}
    for b in budgets:
        label = (b.notes or "").strip()
        if label and label.lower() not in _NON_CASH_LABELS:
            by_label.setdefault(label, b)
    return list(by_label.values())


async def planned_by_super(
    db: AsyncSession, user_id: int, taxonomy: List[dict], ref: str, rates: dict
) -> dict[str, float]:
    """Monatsbudget je Oberkategorie-ID in `ref` (Budgets sind in CHF gespeichert)."""
    planned: dict[str, float] = {}
    for b in await current_budgets(db, user_id):
        sc_id = resolve_super_category_row(taxonomy, b.notes.strip(), is_wizard=True)["id"]
        amount = convert_with_eur_rates(rates, abs(b.amount), "CHF", ref)
        planned[sc_id] = planned.get(sc_id, 0) + amount
    return planned


def spent_by_super(
    rows: Iterable[Transaction], taxonomy: List[dict], ref: str, rates: dict
) -> dict[str, float]:
    """Ausgaben je Oberkategorie-ID in `ref`; Gutschriften bleiben aussen vor."""
    spent: dict[str, float] = {}
    for t in rows:
        if t.amount >= 0:
            continue
        sc_id = resolve_super_category_row(taxonomy, (t.category or "").strip())["id"]
        currency = (t.currency or "CHF").strip().upper()
        amount = abs(convert_with_eur_rates(rates, t.amount, currency, ref))
        # Das Budget ist ein Monatswert: eine Jahresprämie zählt mit einem Zwölftel.
        if t.is_recurring and MONTH_STEP.get(t.periodicity or "monthly", 1) > 1:
            amount = monthly_equivalent(amount, t.periodicity)
        spent[sc_id] = spent.get(sc_id, 0) + amount
    return spent


async def month_overview(
    user: User, db: AsyncSession, year: int, month: int, today: Optional[date] = None
) -> dict:
    """Alles für die Monatsansicht: verfügbarer Rest, Kategorien, nächste Zahlungen."""
    today = today or date.today()
    ref = normalize_reference_currency(user.currency)
    rates = await currency_service.get_rates("EUR")
    taxonomy = await load_merged_taxonomy_for_user(db, user.id)

    first = datetime(year, month, 1, tzinfo=timezone.utc)
    next_month = datetime(year + month // 12, month % 12 + 1, 1, tzinfo=timezone.utc)
    own_bookings = (
        Account.user_id == user.id,
        Transaction.is_deleted.isnot(True),
        counted_in_totals(),
    )
    rows = (await db.execute(
        select(Transaction).join(Account, Transaction.account_id == Account.id)
        .where(*own_bookings, Transaction.date >= first, Transaction.date < next_month)
    )).scalars().all()
    last_booking = (await db.execute(
        select(func.max(Transaction.date)).join(Account, Transaction.account_id == Account.id)
        .where(*own_bookings)
    )).scalar_one_or_none()

    planned = await planned_by_super(db, user.id, taxonomy, ref, rates)
    spent = spent_by_super(rows, taxonomy, ref, rates)

    categories = []
    for sc in taxonomy:
        sc_id = sc["id"]
        budget, used = planned.get(sc_id, 0.0), spent.get(sc_id, 0.0)
        if sc_id in NOT_SPENDING or (budget <= 0 and used <= 0):
            continue
        categories.append({
            "id": sc_id,
            "label": sc["label"],
            "fixed": sc_id in FIXED_COSTS,
            "budget": round(budget, 2),
            "spent": round(used, 2),
            "remaining": round(budget - used, 2),
        })

    # Auch Ausgaben ohne Budget (z. B. «Sonstiges») verkleinern den Rest
    flexible = [c for c in categories if not c["fixed"]]
    budget = sum(c["budget"] for c in flexible)
    used = sum(c["spent"] for c in flexible)
    remaining = budget - used

    is_current = (year, month) == (today.year, today.month)
    days_left = monthrange(year, month)[1] - today.day + 1 if is_current else 0

    return {
        "year": year,
        "month": month,
        "is_current": is_current,
        "reference_currency": ref,
        "has_budget": budget > 0,
        "has_bookings": bool(rows),
        "last_booking": last_booking.date() if last_booking else None,
        "budget": round(budget, 2),
        "spent": round(used, 2),
        "remaining": round(remaining, 2),
        "days_left": days_left,
        "per_day": round(max(remaining, 0) / days_left, 2) if days_left else None,
        "categories": categories,
        "upcoming": await _upcoming(db, user.id, ref, rates, today) if is_current else [],
    }


async def _upcoming(
    db: AsyncSession, user_id: int, ref: str, rates: dict, today: date
) -> List[dict]:
    """Die nächsten Zahlungen aus dem Budgetplan, früheste zuerst."""
    plans = (await db.execute(
        select(RecurringPlan).where(
            RecurringPlan.user_id == user_id,
            RecurringPlan.amount < 0,
            RecurringPlan.is_future.is_(True),
        )
    )).scalars().all()

    horizon = today + timedelta(days=UPCOMING_DAYS)
    due = []
    for p in plans:
        when = next_due_date(p.periodicity, p.start_date, p.end_date, today)
        if when is None or when > horizon:
            continue
        currency = (p.currency or "CHF").strip().upper()
        due.append({
            "id": p.id,
            "description": p.description,
            "amount": round(abs(convert_with_eur_rates(rates, p.amount, currency, ref)), 2),
            "due_date": when,
        })
    due.sort(key=lambda d: (d["due_date"], -d["amount"]))
    return due[:UPCOMING_LIMIT]
