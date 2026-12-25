"""Budgetvorschlag aus echten Ausgaben."""

from datetime import date, datetime, timezone

import pytest
from sqlalchemy import select

from app.models.models import Account, Budget, Transaction
from app.services import month_budget
from app.services.budget_suggestion import (
    apply_budgets, full_months, round_up, suggest_budgets,
)
from app.services.month_budget import planned_by_super
from app.core.taxonomy import load_base_super_categories

pytestmark = pytest.mark.anyio

TODAY = date(2026, 6, 21)
RUN = datetime(2026, 1, 5, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def fixed_rates(monkeypatch):
    async def rates(*_a, **_k):
        return {"EUR": 1.0, "CHF": 0.95}
    monkeypatch.setattr(month_budget.currency_service, "get_rates", rates)


async def setup(db, user, txns=(), budgets=()):
    acc = Account(user_id=user.id, name="Konto", bank="UBS", currency="CHF")
    db.add(acc)
    await db.flush()
    for label, amount in budgets:
        db.add(Budget(user_id=user.id, amount=amount, year=2026, notes=label, created_at=RUN))
    for i, (day, category, amount, extra) in enumerate(txns):
        db.add(Transaction(**{
            "account_id": acc.id, "date": datetime(*day, tzinfo=timezone.utc), "description": f"x{i}",
            "category": category, "amount": amount, "currency": "CHF", "import_hash": str(i), **extra,
        }))
    await db.commit()


def food(*months, amount=-600):
    return [((y, m, d), "Lebensmittel", amount / 2, {}) for y, m in months for d in (2, 28)]


MAR_TO_MAY = [(2026, 3), (2026, 4), (2026, 5)]


@pytest.mark.parametrize("first,last,expected", [
    # laufender Monat zählt nie, höchstens zwölf Monate
    (date(2020, 1, 1), date(2026, 6, 20), (date(2025, 6, 1), date(2026, 6, 1))),
    # Import endet mitten im April, beginnt mitten im Januar
    (date(2026, 1, 15), date(2026, 4, 10), (date(2026, 2, 1), date(2026, 4, 1))),
    (date(2025, 10, 3), date(2025, 12, 30), (date(2025, 10, 1), date(2026, 1, 1))),
])
def test_full_months(first, last, expected):
    assert full_months(first, last, TODAY) == expected


def test_round_up():
    assert [round_up(x) for x in (600, 600.001, 601, 12, 100)] == [600, 600, 610, 15, 100]


async def test_average_typical_and_current(db_session, test_user):
    await setup(db_session, test_user, food(*MAR_TO_MAY) + [
        ((2026, 4, 9), "Kleidung", -300, {}),
        ((2026, 6, 9), "Lebensmittel", -999, {}),          # laufender Monat
        ((2026, 4, 9), "Lebensmittel", -999, {"is_transfer": True}),
        ((2026, 4, 9), "Lebensmittel", -999, {"is_ignored": True}),
        ((2026, 4, 9), "Gehalt", 6000, {}),
        ((2026, 4, 9), "Säule 3A", -500, {}),
    ], [("Lebensmittel", 400), ("Freizeit & Restaurant", 100), ("Miete", 1800)])
    r = await suggest_budgets(test_user, db_session, TODAY)
    assert (r["months"], r["period_start"], r["period_end"]) == (3, date(2026, 3, 1), date(2026, 5, 31))
    by_id = {c["id"]: c for c in r["categories"]}
    assert set(by_id) == {"essen", "shopping"}  # Miete ohne Buchung: kein Vorschlag
    assert (by_id["essen"]["current"], by_id["essen"]["suggested"]) == (500, 600)
    assert (by_id["shopping"]["average"], by_id["shopping"]["typical"]) == (100, 0)


async def test_yearly_bill_counts_a_twelfth(db_session, test_user):
    await setup(db_session, test_user, food(*MAR_TO_MAY) + [
        ((2026, 4, 9), "Versicherungen", -1200, {"is_recurring": True, "periodicity": "yearly"})])
    r = await suggest_budgets(test_user, db_session, TODAY)
    assert {c["id"]: c["average"] for c in r["categories"]}["versicherungen"] == 100


async def test_month_without_import_is_skipped(db_session, test_user):
    await setup(db_session, test_user, food((2026, 1), (2026, 2), (2026, 5)))
    r = await suggest_budgets(test_user, db_session, TODAY)
    assert (r["months"], r["categories"][0]["average"]) == (3, 600)


async def test_too_few_months(db_session, test_user):
    r = await suggest_budgets(test_user, db_session, TODAY)
    assert (r["months"], r["categories"]) == (0, [])
    await setup(db_session, test_user, food((2026, 4), (2026, 5)))
    r = await suggest_budgets(test_user, db_session, TODAY)
    assert (r["months"], r["categories"]) == (2, [])


async def test_foreign_currency(db_session, test_user):
    await setup(db_session, test_user, [
        ((y, m, d), "Lebensmittel", -100, {"currency": "EUR"}) for y, m in MAR_TO_MAY for d in (1, 30)])
    r = await suggest_budgets(test_user, db_session, TODAY)
    assert r["categories"][0]["average"] == 190


async def test_apply_keeps_ratio_and_batch(db_session, test_user):
    await setup(db_session, test_user, budgets=[
        ("Miete", 1500), ("Nebenkosten", 300), ("Benzin / Strom (Auto)", 100), ("Auto-Amortisation", 300)])
    await apply_budgets(test_user, db_session, {"wohnen": 1900, "mobilitaet": 200, "shopping": 80})
    await db_session.commit()
    rows = (await db_session.execute(select(Budget))).scalars().all()
    assert {b.notes: b.amount for b in rows} == {
        "Miete": 1583.33, "Nebenkosten": 316.67, "Benzin / Strom (Auto)": 200,
        "Auto-Amortisation": 300, "Shopping & Kleidung": 80}
    assert len({b.created_at for b in rows}) == 1
    planned = await planned_by_super(
        db_session, test_user.id, load_base_super_categories(), "CHF", {"EUR": 1.0, "CHF": 0.95})
    assert planned == pytest.approx({"wohnen": 1900, "mobilitaet": 200, "shopping": 80})


async def test_apply_without_any_budget_twice(db_session, test_user):
    await apply_budgets(test_user, db_session, {"essen": 500})
    await apply_budgets(test_user, db_session, {"essen": 650})
    rows = (await db_session.execute(select(Budget))).scalars().all()
    assert [(b.notes, b.amount) for b in rows] == [("Essen & Trinken", 650)]


async def test_routes(client, test_token):
    h = {"Authorization": f"Bearer {test_token}"}
    url = "/api/budget/suggestion"
    assert client.get(url, headers=h).json()["months_needed"] == 3
    assert client.post(url, headers=h, json={"amounts": {"essen": 500}}).status_code == 204
    for bad in ({}, {"essen": 0}, {"essen": -5}, {"sparen": 100}, {"gibtsnicht": 100}):
        assert client.post(url, headers=h, json={"amounts": bad}).status_code == 422
