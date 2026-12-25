"""Monatsansicht im Dashboard: was ist diesen Monat noch verfügbar?"""

from datetime import date, datetime, timezone

import pytest

from app.models.models import Account, Budget, RecurringPlan, Transaction
from app.services import month_budget
from app.services.month_budget import month_overview

pytestmark = pytest.mark.anyio

TODAY = date(2026, 6, 21)  # noch 10 Tage inkl. heute


@pytest.fixture(autouse=True)
def fixed_rates(monkeypatch):
    async def rates(*_a, **_k):
        return {"EUR": 1.0, "CHF": 0.95}
    monkeypatch.setattr(month_budget.currency_service, "get_rates", rates)


async def setup(db, user, budgets=(), txns=(), plans=()):
    acc = Account(user_id=user.id, name="Konto", bank="UBS", currency="CHF")
    db.add(acc)
    await db.flush()
    for label, amount in budgets:
        db.add(Budget(user_id=user.id, amount=amount, year=2026, notes=label))
    for i, (day, category, amount, extra) in enumerate(txns):
        db.add(Transaction(
            account_id=acc.id, date=datetime(*day, tzinfo=timezone.utc), description=f"x{i}",
            category=category, amount=amount, currency="CHF", import_hash=str(i), **extra,
        ))
    for desc, amount, periodicity, start in plans:
        db.add(RecurringPlan(
            user_id=user.id, description=desc, amount=amount,
            periodicity=periodicity, start_date=start, currency="CHF",
        ))
    await db.commit()


async def test_open_rent_is_not_available_money(db_session, test_user):
    await setup(db_session, test_user, [("Miete", 1800), ("Lebensmittel", 600)],
                [((2026, 6, 10), "Lebensmittel", -400, {})])
    r = await month_overview(test_user, db_session, 2026, 6, TODAY)
    assert (r["budget"], r["spent"], r["remaining"]) == (600, 400, 200)
    assert (r["days_left"], r["per_day"]) == (10, 20)
    assert {c["id"]: c["fixed"] for c in r["categories"]} == {"wohnen": True, "essen": False}


async def test_spending_without_budget_reduces_the_rest(db_session, test_user):
    await setup(db_session, test_user, [("Lebensmittel", 600)],
                [((2026, 6, 5), None, -150, {}), ((2026, 6, 5), "Kleidung", -50, {})])
    r = await month_overview(test_user, db_session, 2026, 6, TODAY)
    assert r["remaining"] == 400


async def test_only_counted_bookings_of_the_month(db_session, test_user):
    await setup(db_session, test_user, [("Lebensmittel", 600)], [
        ((2026, 5, 31, 23, 59), "Lebensmittel", -1, {}),
        ((2026, 6, 1), "Lebensmittel", -10, {}),
        ((2026, 6, 30, 23, 59), "Lebensmittel", -20, {}),
        ((2026, 7, 1), "Lebensmittel", -2, {}),
        ((2026, 6, 9), "Lebensmittel", -100, {"is_transfer": True}),
        ((2026, 6, 9), "Lebensmittel", -100, {"is_ignored": True}),
        ((2026, 6, 9), "Lebensmittel", -100, {"is_deleted": True}),
        ((2026, 6, 9), "Säule 3A", -500, {}),
        ((2026, 6, 9), "Gehalt", 6000, {}),
    ])
    r = await month_overview(test_user, db_session, 2026, 6, TODAY)
    assert r["spent"] == 30
    assert r["last_booking"] == date(2026, 7, 1)


async def test_overspent_month_has_no_daily_amount_left(db_session, test_user):
    await setup(db_session, test_user, [("Lebensmittel", 100)],
                [((2026, 6, 5), "Lebensmittel", -130, {})])
    r = await month_overview(test_user, db_session, 2026, 6, TODAY)
    assert (r["remaining"], r["per_day"]) == (-30, 0)


async def test_car_reserve_is_not_spendable(db_session, test_user):
    await setup(db_session, test_user, [("Benzin / Strom (Auto)", 120), ("Auto-Amortisation", 300)])
    r = await month_overview(test_user, db_session, 2026, 6, TODAY)
    assert r["budget"] == 120


async def test_past_month_and_december(db_session, test_user):
    await setup(db_session, test_user, [("Lebensmittel", 600)],
                [((2025, 12, 31), "Lebensmittel", -50, {})],
                [("Miete", -1800, "monthly", date(2025, 1, 1))])
    r = await month_overview(test_user, db_session, 2025, 12, TODAY)
    assert (r["spent"], r["is_current"], r["per_day"], r["upcoming"]) == (50, False, None, [])


async def test_upcoming_payments_sorted_and_limited_to_expenses(db_session, test_user):
    await setup(db_session, test_user, plans=[
        ("Miete", -1800, "monthly", date(2026, 1, 1)),
        ("Handy", -49, "monthly", date(2026, 1, 25)),
        ("Versicherung", -900, "yearly", date(2026, 1, 15)),
        ("Lohn", 6000, "monthly", date(2026, 1, 25)),
    ])
    r = await month_overview(test_user, db_session, 2026, 6, TODAY)
    assert [(u["description"], u["due_date"]) for u in r["upcoming"]] == [
        ("Handy", date(2026, 6, 25)), ("Miete", date(2026, 7, 1))]


async def test_route(client, test_token):
    auth_headers = {"Authorization": f"Bearer {test_token}"}
    r = client.get("/api/budget/month?year=2026&month=6", headers=auth_headers)
    assert r.status_code == 200 and r.json()["has_budget"] is False
    assert client.get("/api/budget/month?month=13", headers=auth_headers).status_code == 422
