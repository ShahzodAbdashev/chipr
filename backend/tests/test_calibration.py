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
    assert calibration.stats(log) == {"rule:pause": {"n": 3, "keep": 1, "undo": 2, "undo_rate": 0.667, "confidence": 0.833,
                                                     "keep_low": 0.078, "undo_low": 0.254}}


def test_often_undone_auto_cuts_become_proposals():
    # 12 of 20 undone: the undo rate is at least 41.9 % (Wilson, 95 %) > 40 %
    st = calibration.stats(rows("pause", keep=8, undo=12))
    o = calibration.adjust(Op("cut", 1, 2, "Long pause", 0.9, "auto", signals={"rule": "pause"}), st)
    assert o.confidence == round((0.9 * 10 + 8) / 30, 3) == 0.567 and o.mode == "proposed"
    assert o.signals["calibration"] == {"key": "rule:pause", "n": 20, "undo_rate": 0.6, "keep_low": 0.242,
                                        "undo_low": 0.419, "was": [0.9, "auto"]}
    assert o.why.endswith("only suggested: users undid 60% of 20 of these")


def test_normal_undo_rate_keeps_pause_cuts_applied():
    # the dev DB on 2026-12-10: 26 of 34 pause cuts kept (24 % undone). The old rule blended 0.90 -> 0.795 < 0.85 and
    # made every pause cut a proposal (1 auto cut on a 98 s video). Undo is at least 13.8 % here, far from 40 %.
    st = calibration.stats(rows("pause", keep=26, undo=8))
    o = calibration.adjust(Op("cut", 1, 2, "Long pause", 0.9, "auto", signals={"rule": "pause"}), st)
    assert (o.mode, o.confidence, o.why) == ("auto", 0.795, "Long pause")
    assert o.signals["calibration"]["undo_low"] == 0.138
    # 13 of 34 undone (38 %) is still not clearly rejected; 19 of 34 (56 %) is
    assert calibration.adjust(Op("cut", 1, 2, "p", 0.9, "auto", signals={"rule": "pause"}),
                              calibration.stats(rows("pause", keep=21, undo=13))).mode == "auto"
    assert calibration.adjust(Op("cut", 1, 2, "p", 0.9, "auto", signals={"rule": "pause"}),
                              calibration.stats(rows("pause", keep=15, undo=19))).mode == "proposed"


def test_too_few_decisions_change_nothing():
    st = calibration.stats(rows("pause", keep=0, undo=19))
    o = calibration.adjust(Op("cut", 1, 2, "Long pause", 0.9, "auto", signals={"rule": "pause"}), st)
    assert (o.confidence, o.mode, "calibration" in o.signals) == (0.9, "auto", False)


def test_mostly_kept_proposals_are_applied_but_never_animations_or_long_ai_cuts():
    st = calibration.stats(rows("filler_word", keep=29, undo=1))
    o = calibration.adjust(Op("cut", 1, 1.3, "Filler", 0.6, "proposed", signals={"rule": "filler_word"}), st)
    assert o.confidence == round((0.6 * 10 + 29) / 40, 3) == 0.875 and o.mode == "auto"
    assert o.why.endswith("applied: users kept 97% of 30 of these")
    # 26 of 30 kept (87 %): keep rate only surely above 73 %, so it stays a proposal
    p = calibration.adjust(Op("cut", 1, 1.3, "Filler", 0.6, "proposed", signals={"rule": "filler_word"}),
                           calibration.stats(rows("filler_word", keep=26, undo=4)))
    assert p.mode == "proposed" and p.signals["calibration"]["keep_low"] == 0.734
    st = calibration.stats(rows("x", 40, 0))["rule:x"]
    st = {"title": st, "claude:cleanup:cut": st}
    t = calibration.adjust(Op("title", 3, 6, "Topic", 0.9, "proposed", "animation", signals={}), st)
    long_cut = calibration.adjust(Op("cut", 0, 60, "Aside", 0.8, "proposed", signals={"source": "claude", "stage": "cleanup"}), st)
    assert t.confidence > 0.85 and t.mode == "proposed" and long_cut.mode == "proposed"
