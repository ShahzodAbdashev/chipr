from app.services.media import parse_silences
from app.services.rules import norm, plan_rule_cuts


def w(text, start, end):
    return {"w": text, "start": start, "end": end}


def test_norm_handles_uzbek_apostrophes():
    assert norm("Yaʻni,") == "ya'ni"
    assert norm("XO’SH") == "xo'sh"


def test_intro_pause_and_ending_cuts_without_transcript():
    ops = plan_rule_cuts([(0.0, 3.0), (10.0, 11.5), (20.0, 20.5), (28.0, 30.0)], [], 30.0, 0.8, 0.2)
    assert [(o.start, o.end) for o in ops] == [(0.0, 2.8), (10.2, 11.3), (28.2, 30.0)]  # 0.5 s pause kept
    assert ops[0].why.startswith("Silent intro") and ops[-1].why.startswith("Silent ending")


def test_fillers_auto_vs_proposed_and_never_cut_words():
    words = [w("Salom", 0.0, 0.5), w("eee", 0.6, 1.0), w("yaʼni", 1.1, 1.4), w("bugun", 1.5, 1.9)]
    # silence detector wrongly claims 1.7-3.0 is silent, but "bugun" ends at 1.9
    ops = plan_rule_cuts([(1.7, 3.0)], words, 3.0, 0.8, 0.2)
    by_why = {o.why.split(" '")[0]: o for o in ops}
    assert by_why["Filler sound"].mode == "auto"
    assert by_why["Possible filler word"].mode == "proposed"
    ending = next(o for o in ops if o.why.startswith("Silent ending"))
    assert ending.start >= 1.9


def test_pause_cuts_never_contain_words_and_keep_padding():
    # issue #15: silencedetect calls 4.1-7.4 silent, but a quiet "mana" is spoken at 5-5.4
    words = [w("salom", 3, 4), w("mana", 5, 5.4), w("bu", 7.5, 7.8), w("dars", 7.9, 8.4)]
    ops = plan_rule_cuts([(4.1, 7.4)], words, 10.0, 0.8, 0.2)
    pauses = [(round(o.start, 2), round(o.end, 2)) for o in ops if o.signals["rule"] == "pause"]
    assert pauses == [(4.3, 4.8), (5.6, 7.2)]  # split around "mana", 200 ms from every word
    assert any(o.signals["rule"] == "filler_word" for o in ops)  # "mana" stays a reviewable proposal
    # silence edges right next to words: the cut still keeps 200 ms on both sides
    ops = plan_rule_cuts([(5.3, 7.6)], words, 10.0, 0.8, 0.2)
    assert [(round(o.start, 2), round(o.end, 2)) for o in ops if o.signals["rule"] == "pause"] == [(5.6, 7.3)]


def test_event_cuts_snap_out_of_words():
    words = [w("salom", 0.0, 1.4), w("dars", 2.0, 2.5)]
    ops = plan_rule_cuts([], words, 3.0, 0.8, 0.2, events=[{"w": "(cough)", "start": 1.2, "end": 1.9}])
    assert [(o.start, o.end) for o in ops if o.signals["rule"] == "event"] == [(1.4, 1.9)]


def test_parse_silences_open_ended():
    err = "silence_start: 0\nsilence_end: 2.01 | silence_duration: 2.01\nsilence_start: 5.5\n"
    assert parse_silences(err, 8.0) == [(0.0, 2.01), (5.5, 8.0)]


def test_moving_without_speech_is_proposed():
    from app.services.media import parse_motion
    from app.services.rules import moving_cuts
    text = "".join(f"frame:{i} pts:{i} pts_time:{i/2}\nlavfi.scene_score={0.3 if 6 <= i < 12 else 0.01}\n" for i in range(20))
    motion = parse_motion(text)
    assert motion[3:6] == [0.3, 0.3, 0.3]
    words = [{"w": "salom", "start": 0.2, "end": 1.0}, {"w": "do'stlar", "start": 8.0, "end": 9.0}]
    ops = moving_cuts(motion, words)
    assert [(o.start, o.end, o.mode) for o in ops] == [(3.0, 6.0, "proposed")]
    assert moving_cuts(motion, [{"w": "gap", "start": 3.0, "end": 5.5}]) == []  # talking while moving: keep
    # no face during the stretch, but one elsewhere: off camera, more sure. No face anywhere (screen): unchanged
    face = [0.5, 0.4, 0.1]
    off = moving_cuts(motion, words, [face] * 3 + [None] * 3 + [face] * 4)[0]
    assert off.why.startswith("Off camera") and off.confidence == 0.8 and off.signals["off_camera"]
    assert moving_cuts(motion, words, [face] * 10)[0].confidence == 0.7
    assert moving_cuts(motion, words, [None] * 10)[0].confidence == 0.7


def test_llm_backend_must_fit_env():
    import pytest

    from app.config import Settings

    assert Settings(_env_file=None, llm_backend="cli").llm_backend == "cli"
    with pytest.raises(ValueError):
        Settings(_env_file=None, app_env="production", llm_backend="cli")
    with pytest.raises(ValueError):
        Settings(_env_file=None, llm_backend="api", anthropic_api_key="")
    assert Settings(_env_file=None, app_env="production", llm_backend="api", anthropic_api_key="k").llm_backend == "api"
