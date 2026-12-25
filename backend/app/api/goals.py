"""
Goals API — Financial targets with progress tracking.

GET    /goals                — list all goals for current user
POST   /goals                — create a new goal
PUT    /goals/{id}           — update
DELETE /goals/{id}           — delete

Verknüpftes Konto: Der Stand des Ziels ist dann der Kontostand (in CHF
umgerechnet) und wird bei jedem Abruf neu gelesen, nicht gespeichert. So folgt er
jedem Import und jeder Änderung am Konto. Ein Konto gehört zu höchstens einem
Ziel, sonst zählte dasselbe Geld mehrfach. Für Schulden gibt es keine
Verknüpfung: dort ist der Stand der abbezahlte Betrag, nicht der Kontostand.
"""
from datetime import date, datetime
from typing import Dict, List, Optional
from math import ceil

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.models import Goal, GoalType, Account, User
from app.services.currency_service import convert_with_eur_rates, currency_service

router = APIRouter()

#: Beträge der Sparziele
GOAL_CURRENCY = "CHF"


# ── Schemas ───────────────────────────────────────────────────

class GoalCreate(BaseModel):
    name: str
    goal_type: GoalType = GoalType.savings
    target_amount: float
    current_amount: float = 0.0
    monthly_contribution: float = 0.0
    deadline: Optional[date] = None
    linked_account_id: Optional[int] = None
    notes: Optional[str] = None


class GoalUpdate(BaseModel):
    name: Optional[str] = None
    goal_type: Optional[GoalType] = None
    target_amount: Optional[float] = None
    current_amount: Optional[float] = None
    monthly_contribution: Optional[float] = None
    deadline: Optional[date] = None
    linked_account_id: Optional[int] = None
    notes: Optional[str] = None
    is_achieved: Optional[bool] = None


class GoalResponse(BaseModel):
    id: int
    name: str
    goal_type: GoalType
    target_amount: float
    current_amount: float
    monthly_contribution: float
    deadline: Optional[date]
    linked_account_id: Optional[int]
    linked_account_name: Optional[str]
    # Datum des Kontoauszugs, aus dem der Stand stammt (None: von Hand gepflegt)
    linked_balance_date: Optional[date]
    notes: Optional[str]
    is_achieved: bool
    # Computed
    progress_pct: float
    remaining: float
    months_to_target: Optional[int]
    eta: Optional[date]
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


def account_amount(account: Account, rates: Dict[str, float]) -> float:
    """Kontostand als Stand eines Ziels; ein überzogenes Konto zählt als 0."""
    return max(0.0, convert_with_eur_rates(rates, account.balance or 0.0, account.currency, GOAL_CURRENCY))


def _compute_projection(target: float, current: float, contribution: float) -> dict:
    remaining = max(0.0, target - current)
    progress_pct = min(100.0, (current / target * 100) if target > 0 else 0)

    months_to_target: Optional[int] = None
    eta: Optional[date] = None

    if remaining <= 0:
        months_to_target = 0
    elif contribution and contribution > 0:
        months_to_target = ceil(remaining / contribution)
        today = date.today()
        month = today.month + months_to_target - 1
        year = today.year + month // 12
        month = month % 12 + 1
        try:
            eta = date(year, month, 1)
        except ValueError:
            eta = None

    return {
        "progress_pct": round(progress_pct, 1),
        "remaining": round(remaining, 2),
        "months_to_target": months_to_target,
        "eta": eta,
    }


def _to_response(goal: Goal, rates: Dict[str, float]) -> GoalResponse:
    account = goal.linked_account
    if account is not None:
        current = account_amount(account, rates)
        achieved = goal.target_amount > 0 and current >= goal.target_amount
    else:
        current, achieved = goal.current_amount, goal.is_achieved
    return GoalResponse(
        id=goal.id,
        name=goal.name,
        goal_type=goal.goal_type,
        target_amount=goal.target_amount,
        current_amount=current,
        monthly_contribution=goal.monthly_contribution,
        deadline=goal.deadline,
        linked_account_id=goal.linked_account_id,
        linked_account_name=account.name if account else None,
        linked_balance_date=account.balance_date if account else None,
        notes=goal.notes,
        is_achieved=achieved,
        created_at=goal.created_at,
        updated_at=goal.updated_at,
        **_compute_projection(goal.target_amount, current, goal.monthly_contribution),
    )


async def _get_goal(goal_id: int, user: User, db: AsyncSession) -> Goal:
    result = await db.execute(
        select(Goal)
        .options(selectinload(Goal.linked_account))
        .where(Goal.id == goal_id, Goal.user_id == user.id)
        .execution_options(populate_existing=True)
    )
    g = result.scalar_one_or_none()
    if g is None:
        raise HTTPException(status_code=404, detail="Goal not found.")
    return g


async def _check_link(
    account_id: int, goal_type: GoalType, user: User, db: AsyncSession, goal_id: Optional[int] = None
) -> None:
    """Konto gehört dem Nutzer, ist aktiv und noch keinem anderen Ziel zugeordnet."""
    if goal_type == GoalType.debt_payoff:
        raise HTTPException(status_code=422, detail="A debt goal cannot follow an account balance.")
    acc = (await db.execute(
        select(Account.id).where(
            Account.id == account_id, Account.user_id == user.id, Account.is_active.is_(True)
        )
    )).scalar_one_or_none()
    if acc is None:
        raise HTTPException(status_code=404, detail="Linked account not found.")
    taken = select(Goal.id).where(Goal.user_id == user.id, Goal.linked_account_id == account_id)
    if goal_id is not None:
        taken = taken.where(Goal.id != goal_id)
    if (await db.execute(taken.limit(1))).first():
        raise HTTPException(status_code=409, detail="This account is already linked to another goal.")


async def unlink_account(account: Account, db: AsyncSession) -> None:
    """Vor dem Löschen eines Kontos: Ziele behalten den letzten Stand."""
    goals = (await db.execute(select(Goal).where(Goal.linked_account_id == account.id))).scalars().all()
    if not goals:
        return
    rates = await currency_service.get_rates("EUR")
    for g in goals:
        g.current_amount = account_amount(account, rates)
        g.is_achieved = g.current_amount >= g.target_amount
        g.linked_account_id = None


# ── Routes ────────────────────────────────────────────────────

@router.get("", response_model=List[GoalResponse])
async def list_goals(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Goal)
        .options(selectinload(Goal.linked_account))
        .where(Goal.user_id == current_user.id)
        .order_by(Goal.created_at.desc())
    )
    goals = result.scalars().all()
    rates = await currency_service.get_rates("EUR")
    return [_to_response(g, rates) for g in goals]


@router.post("", response_model=GoalResponse, status_code=201)
async def create_goal(
    payload: GoalCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if payload.linked_account_id is not None:
        await _check_link(payload.linked_account_id, payload.goal_type, current_user, db)

    g = Goal(
        user_id=current_user.id,
        **payload.model_dump(),
    )
    g.is_achieved = g.target_amount > 0 and g.current_amount >= g.target_amount
    db.add(g)
    await db.commit()
    return _to_response(await _get_goal(g.id, current_user, db), await currency_service.get_rates("EUR"))


@router.put("/{goal_id}", response_model=GoalResponse)
async def update_goal(
    goal_id: int,
    payload: GoalUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    g = await _get_goal(goal_id, current_user, db)
    # Nur diese Felder lassen sich leeren; null in den übrigen heisst «unverändert»
    clearable = {"deadline", "linked_account_id", "notes"}
    data = {
        k: v for k, v in payload.model_dump(exclude_unset=True).items()
        if v is not None or k in clearable
    }

    link = data.get("linked_account_id", g.linked_account_id)
    if link is not None:
        await _check_link(link, data.get("goal_type", g.goal_type), current_user, db, goal_id)

    for k, v in data.items():
        setattr(g, k, v)

    if "is_achieved" not in data:
        g.is_achieved = g.target_amount > 0 and g.current_amount >= g.target_amount

    await db.commit()
    return _to_response(await _get_goal(goal_id, current_user, db), await currency_service.get_rates("EUR"))


@router.delete("/{goal_id}", status_code=204)
async def delete_goal(
    goal_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    g = await _get_goal(goal_id, current_user, db)
    await db.delete(g)
    await db.commit()
