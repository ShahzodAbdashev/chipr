"""Calibration from logged keep/undo decisions (#39): counts in, confidence and mode out."""
from app.services import calibration
from app.services.rules import Op


def rows(k: str, keep: int, undo: int, conf: float = 0.9) -> list:
    sig = {"rule": k}
    return [("p", f"{k}{i}", "cut", conf, "keep" if i < keep else "undo", sig) for i in range(keep + undo)]


def test_key_per_rule_ai_verdict_ai_stage_and_kind():
    assert calibration.key("cut", {"rule": "pause"}) == "rule:pause"
    assert calibration.key("cut", {"rule": "filler_word", "ai_verdict": "cut"}) == "rule:filler_word:ai_cut"
    assert calibration.key("speed", {"source": "claude", "stage": "cleanup"}) == "claude:cleanup:speed"
    assert calibration.key("captions", {}) == "captions"


def test_stats_count_the_latest_decision_per_op():
    log = [("p", "op1", "cut", 0.9, "undo", {"rule": "pause"}), ("p", "op1", "cut", 0.9, "keep", {"rule": "pause"}),
           ("p", "op2", "cut", 0.7, "undo", {"rule": "pause"}), ("p", "op3", "cut", 0.9, "undo", {"rule": "pause"}),
           ("p", "op3", "cut", 0.9, None, {"rule": "pause"}), ("q", "op1", "cut", 0.9, "undo", {"rule": "pause"})]
    assert calibration.stats(log) == {"rule:pause": {"n": 3, "keep": 1, "undo": 2, "undo_rate": 0.667, "confidence": 0.833}}


def test_often_undone_auto_cuts_become_proposals():
    st = calibration.stats(rows("pause", keep=8, undo=12))
    o = calibration.adjust(Op("cut", 1, 2, "Long pause", 0.9, "auto", signals={"rule": "pause"}), st)
    assert o.confidence == round((0.9 * 10 + 8) / 30, 3) == 0.567 and o.mode == "proposed"
    assert o.signals["calibration"] == {"key": "rule:pause", "n": 20, "undo_rate": 0.6, "was": [0.9, "auto"]}
    assert o.why.endswith("only suggested: users undid 60% of these")


def test_too_few_decisions_change_nothing():
    st = calibration.stats(rows("pause", keep=0, undo=19))
    o = calibration.adjust(Op("cut", 1, 2, "Long pause", 0.9, "auto", signals={"rule": "pause"}), st)
    assert (o.confidence, o.mode, "calibration" in o.signals) == (0.9, "auto", False)


def test_mostly_kept_proposals_are_applied_but_never_animations_or_long_ai_cuts():
    st = calibration.stats(rows("filler_word", keep=29, undo=1))
    o = calibration.adjust(Op("cut", 1, 1.3, "Filler", 0.6, "proposed", signals={"rule": "filler_word"}), st)
    assert o.confidence == round((0.6 * 10 + 29) / 40, 3) == 0.875 and o.mode == "auto"
    st = {"title": {"n": 40, "keep": 40, "undo": 0, "undo_rate": 0.0, "confidence": 0.9},
          "claude:cleanup:cut": {"n": 40, "keep": 40, "undo": 0, "undo_rate": 0.0, "confidence": 0.9}}
    t = calibration.adjust(Op("title", 3, 6, "Topic", 0.9, "proposed", "animation", signals={}), st)
    long_cut = calibration.adjust(Op("cut", 0, 60, "Aside", 0.8, "proposed", signals={"source": "claude", "stage": "cleanup"}), st)
    assert t.confidence > 0.85 and t.mode == "proposed" and long_cut.mode == "proposed"
