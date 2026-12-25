"""«Was wäre wenn»: Varianten werden mit dem Prognose-Szenario gespeichert."""

import pytest

pytestmark = pytest.mark.anyio

GONE = {"category": "Transport", "label": "", "income": False, "mode": "gone", "amount": 0}
KITA = {"category": None, "label": "Kita", "income": False, "mode": "more", "amount": 1500}


async def test_variants_are_saved_with_the_scenario(client, test_token):
    h = {"Authorization": f"Bearer {test_token}"}
    r = client.post("/api/forecasting/scenario", headers=h, json={
        "horizon_months": 3, "save_as": "Ohne Auto", "what_if": [[GONE], [GONE, KITA]]})
    assert r.status_code == 200
    saved = client.get("/api/forecasting/scenarios", headers=h).json()[0]
    assert saved["parameters"]["what_if"] == [[GONE], [GONE, KITA]]


@pytest.mark.parametrize("bad", [
    [[GONE]],                                # nur eine Variante
    [[{**KITA, "amount": -5}], []],
    [[{**KITA, "mode": "vielleicht"}], []],
    [[KITA] * 21, []],
])
async def test_invalid_variants_are_rejected(client, test_token, bad):
    r = client.post("/api/forecasting/scenario", headers={"Authorization": f"Bearer {test_token}"},
                    json={"horizon_months": 3, "what_if": bad})
    assert r.status_code == 422
