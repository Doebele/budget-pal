"""
Budget-Pal — Budgetwarnungen.

Die Warnung verglich Wizard-Bezeichnungen wörtlich mit Buchungskategorien.
«Bekleidung & Schuhe» heisst als Buchung aber «Kleidung»: 51 der 63
Bezeichnungen konnten deshalb nie eine Warnung auslösen.
"""

from datetime import date, datetime, timezone

import pytest

from app.models.models import Budget, Transaction
from app.services.anomaly_detector import _detect_budget_overrun

pytestmark = pytest.mark.anyio

RATES = {"EUR": 1.0, "CHF": 0.95}
TODAY = date(2026, 6, 15)


def txn(category, amount, **kw):
    return Transaction(
        date=datetime(2026, 6, 10, tzinfo=timezone.utc),
        description="x", category=category, amount=amount, currency="CHF", **kw,
    )


async def run(db, user, budgets, rows):
    for label, amount in budgets:
        db.add(Budget(user_id=user.id, amount=amount, year=2026, notes=label))
    await db.commit()
    return await _detect_budget_overrun(user.id, db, rows, "CHF", RATES, TODAY)


async def test_wizard_label_matches_transaction_category(db_session, test_user):
    found = await run(
        db_session, test_user, [("Bekleidung & Schuhe", 100)], [txn("Kleidung", -150)]
    )
    assert [f.type for f in found] == ["budget_overrun"]
    assert found[0].title == "Budget überschritten: Shopping & Kleidung"
    assert "150.00 von CHF 100.00 (150%)" in found[0].body


async def test_labels_of_one_supercategory_add_up(db_session, test_user):
    """Lebensmittel 600 + Restaurant 400: 700 Ausgaben sind kein Überzug."""
    found = await run(
        db_session, test_user,
        [("Lebensmittel", 600), ("Freizeit & Restaurant", 400)],
        [txn("Lebensmittel", -700)],
    )
    assert found == []


async def test_near_limit_warns(db_session, test_user):
    found = await run(db_session, test_user, [("Lebensmittel", 600)], [txn("Lebensmittel", -540)])
    assert [f.type for f in found] == ["budget_warning"]


async def test_rent_paid_as_planned_is_silent(db_session, test_user):
    found = await run(db_session, test_user, [("Miete", 1850)], [txn("Wohnen", -1850.05)])
    assert found == []


async def test_yearly_premium_counts_per_month(db_session, test_user):
    premium = txn("Versicherungen", -1200, is_recurring=True, periodicity="yearly")
    found = await run(db_session, test_user, [("Autoversicherung", 100)], [premium])
    assert found == []


async def test_taxes_and_uncategorised_are_silent(db_session, test_user):
    found = await run(
        db_session, test_user,
        [("Direkte Steuern", 800), ("Unbekannt XY", 10)],
        [txn("Steuern", -3200), txn(None, -500)],
    )
    assert found == []


async def test_strongest_overrun_comes_first(db_session, test_user):
    found = await run(
        db_session, test_user,
        [("Lebensmittel", 1000), ("Kleidung", 50)],
        [txn("Lebensmittel", -1100), txn("Kleidung", -150)],
    )
    assert [f.amount for f in found] == [150, 1100]
