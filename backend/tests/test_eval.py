"""AI eval (opt-in, calls the real LLM: `pytest -m eval`). Uses the planted cases of scripts/make_seed.py.

Run it after changing a prompt: every planted problem must still be found, nothing good may be cut."""
import sys
from pathlib import Path

import pytest

from app.config import Settings
from app.services import llm, planner, rules

sys.path.insert(0, str(Path(__file__).parents[1] / "scripts"))
from make_seed import SCRIPT

pytestmark = pytest.mark.eval


def seed_words() -> list[dict]:
    words, t = [], 2.0
    for sentence, pause in SCRIPT:
        for w in sentence.split():
            words.append({"w": w, "start": round(t, 2), "end": round(t + 0.4, 2)})
            t += 0.47
        t += pause
    return words


def find(words: list[dict], phrase: str, nth: int = 0) -> list[int]:
    """Word numbers of the nth occurrence of phrase."""
    toks = [rules.norm(x) for x in phrase.split()]
    hits = [i for i in range(len(words)) if [rules.norm(w["w"]) for w in words[i:i + len(toks)]] == toks]
    return list(range(hits[nth], hits[nth] + len(toks)))


def cut_words(words: list[dict], ops) -> set[int]:
    cuts = [o for o in ops if o.kind == "cut"]
    return {i for i, w in enumerate(words) if any(c.start <= (w["start"] + w["end"]) / 2 < c.end for c in cuts)}


@pytest.fixture(scope="module")
async def run():
    cfg = Settings()
    if not cfg.llm_backend:
        pytest.skip("LLM_BACKEND is off")
    words = seed_words()
    dur = words[-1]["end"] + 2
    rule_ops = rules.plan_rule_cuts([], words, dur, 0.8, 0.2)
    ans = await llm.ask_json(planner.cleanup_prompt(words, [], rule_ops, dur), cfg)
    ops = planner.apply_verdicts(ans, rule_ops) + planner.cleanup_ops(ans, words, dur)
    notes = planner.cleanup_notes(ans, words)
    ans2 = await llm.ask_json(planner.enhance_prompt(words, ops, notes, dur), cfg)
    return words, ops, notes, planner.enhance_ops(ans2, words, ops, dur), planner.report(ans2, words)


async def test_cleanup_finds_planted_problems(run):
    words, ops, notes, _, _ = run
    gone = cut_words(words, [o for o in ops if o.confidence >= 0.5])
    assert set(find(words, "Kamera yozyaptimi?")) <= gone, "pre-roll talk not cut"
    assert set(find(words, "Bugun biz", 0)) <= gone, "earlier take of the restart not cut"
    assert not set(find(words, "bugun biz Go tilida REST API yozamiz.")) & gone, "good take was cut"
    assert set(find(words, "besh...")) <= gone, "wrong number of the self-correction not cut"
    assert not set(find(words, "olti marta tezroq")) & gone, "corrected number was cut"
    assert not set(find(words, "Buning uchun uchta qadam bor:")) & gone, "lesson content was cut"
    assert any(n["type"] in ("forgot", "move") for n in notes), "forgotten Go version not noted"


async def test_enhance_explains_visually_and_writes_report(run):
    words, _, _, anims, report = run
    assert anims and all(o.mode == "proposed" for o in anims)
    steps = find(words, "birinchi router, ikkinchi handler, uchinchi server.")
    assert any(o.kind in ("steps", "flow") and o.start <= words[steps[-1]]["end"] and o.end >= words[steps[0]]["start"]
               for o in anims), "no steps/flow card on the listed steps"
    assert report["topic"] and report["title"]
    assert report["suggestions"], "no suggestions"
    assert all(s["end"] >= s["at"] for s in report["suggestions"] if s["at"] is not None), "bad suggestion range"
