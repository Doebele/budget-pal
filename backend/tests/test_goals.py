"""Sparziele: der Stand folgt dem verknüpften Konto."""

from datetime import date

import pytest

from app.api import accounts as accounts_api
from app.api import goals as api
from app.services import currency_service as cs
from fastapi import HTTPException


@pytest.fixture(autouse=True)
def rates(monkeypatch):
    async def fake(base="EUR"):
        return {"EUR": 1.0, "CHF": 0.95}
    monkeypatch.setattr(cs.currency_service, "get_rates", fake)


async def _create(db, user, **kw):
    return await api.create_goal(api.GoalCreate(**{"name": "Ferien", "target_amount": 20000, **kw}), user, db)


async def _update(db, user, goal_id, **kw):
    return await api.update_goal(goal_id, api.GoalUpdate(**kw), user, db)


async def test_goal_follows_the_account(db_session, test_user, test_account):
    test_account.balance_date = date(2026, 8, 6)
    g = await _create(db_session, test_user, linked_account_id=test_account.id, monthly_contribution=1000)
    assert (g.current_amount, g.progress_pct, g.months_to_target) == (10000, 50, 10)
    assert g.linked_balance_date == date(2026, 8, 6)

    test_account.balance = 20000
    await db_session.flush()
    [g] = await api.list_goals(test_user, db_session)
    assert (g.current_amount, g.is_achieved) == (20000, True)

    # Geld wieder abgehoben: das Ziel ist nicht mehr erreicht
    test_account.balance = -50
    await db_session.flush()
    [g] = await api.list_goals(test_user, db_session)
    assert (g.current_amount, g.is_achieved) == (0, False)


async def test_foreign_currency_is_converted(db_session, test_user, test_account):
    test_account.currency = "EUR"
    g = await _create(db_session, test_user, linked_account_id=test_account.id)
    assert g.current_amount == 9500


async def test_one_goal_per_account(db_session, test_user, test_account):
    first = await _create(db_session, test_user, linked_account_id=test_account.id)
    second = await _create(db_session, test_user, name="Velo")
    with pytest.raises(HTTPException) as e:
        await _update(db_session, test_user, second.id, linked_account_id=test_account.id)
    assert e.value.status_code == 409
    # Das eigene Ziel lässt sich weiter bearbeiten
    assert (await _update(db_session, test_user, first.id, name="Reise")).name == "Reise"


async def test_link_rules(db_session, test_user, test_user_2, test_account):
    with pytest.raises(HTTPException) as e:
        await _create(db_session, test_user_2, linked_account_id=test_account.id)
    assert e.value.status_code == 404
    with pytest.raises(HTTPException) as e:
        await _create(db_session, test_user, goal_type="debt_payoff", linked_account_id=test_account.id)
    assert e.value.status_code == 422


async def test_fields_can_be_cleared(db_session, test_user, test_account):
    g = await _create(db_session, test_user, linked_account_id=test_account.id,
                      deadline=date(2027, 1, 1), notes="x")
    g = await _update(db_session, test_user, g.id, linked_account_id=None, deadline=None, notes=None,
                      name=None, current_amount=300)
    assert (g.linked_account_id, g.deadline, g.notes) == (None, None, None)
    assert (g.name, g.current_amount) == ("Ferien", 300)


async def test_manual_goal_reopens_when_the_target_rises(db_session, test_user):
    g = await _create(db_session, test_user, current_amount=20000)
    assert g.is_achieved
    assert not (await _update(db_session, test_user, g.id, target_amount=30000)).is_achieved


async def test_deleted_account_leaves_its_last_balance(db_session, test_user, test_account):
    await _create(db_session, test_user, linked_account_id=test_account.id)
    await accounts_api.delete_account(test_account.id, test_user, db_session)
    [g] = await api.list_goals(test_user, db_session)
    assert (g.linked_account_id, g.current_amount) == (None, 10000)
