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
    # issue #15: the audio gate called 4.1-7.4 silent, but a quiet "mana" is spoken at 5-5.4.
    # With a transcript the pauses are the word gaps (#26): the audio's claim doesn't matter
    words = [w("salom", 3, 4), w("mana", 5, 5.4), w("bu", 7.5, 7.8), w("dars", 7.9, 8.4)]
    for silences in ([(4.1, 7.4)], [(5.3, 7.6)], []):
        ops = plan_rule_cuts(silences, words, 10.0, 0.8, 0.2)
        pauses = [(round(o.start, 2), round(o.end, 2)) for o in ops if o.signals["rule"] == "pause"]
        assert pauses == [(0.0, 2.8), (4.2, 4.8), (5.6, 7.3), (8.6, 10.0)]  # around "mana", 200 ms from every word
        assert any(o.signals["rule"] == "filler_word" for o in ops)  # "mana" stays a reviewable proposal


def test_event_cuts_snap_out_of_words():
    words = [w("salom", 0.0, 1.4), w("dars", 2.0, 2.5)]
    ops = plan_rule_cuts([], words, 3.0, 0.8, 0.2, events=[{"w": "(cough)", "start": 1.2, "end": 1.9}])
    assert [(o.start, o.end) for o in ops if o.signals["rule"] == "event"] == [(1.4, 1.9)]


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


def test_silence_threshold_follows_noise_floor_and_speech_level():
    # issue #26: a fixed -35 dB found no pause in a noisy room and called a quiet mic's speech silence
    from app.services.media import silence_threshold

    def lv(noise, speech):  # 70% of the windows are pauses at the noise floor, 30% speech
        return [noise] * 70 + [speech] * 30
    assert silence_threshold(lv(-60, -20)) == -45.0  # studio: speech - 25 (the old fixed -35 was fine here)
    assert silence_threshold(lv(-32, -14)) == -26.0  # noisy room: noise -32 is over -35; threshold 6 dB over the noise
    assert silence_threshold(lv(-85, -50)) == -73.3  # quiet mic: speech -50 is under -35; threshold a third up
    assert silence_threshold(lv(-30, -24)) is None  # speech 6 dB over noise: can't tell pauses by level
    assert silence_threshold([]) is None


def test_silences_from_levels_runs_of_quiet_windows():
    from app.services.media import silences_from_levels
    levels = [-20.0] * 10 + [-50.0] * 20 + [-20.0] * 4 + [-50.0] * 40  # 0.05 s windows
    assert silences_from_levels(levels, -40.0, 0.8, 3.7) == [(0.5, 1.5), (1.7, 3.7)]  # open at the end
    assert silences_from_levels(levels, None, 0.8, 3.7) == []


def test_transcript_pauses_come_from_word_gaps():
    # noisy room: the audio gate found no silence at all, the transcript still shows the 1.5 s pause
    words = [w("salom", 0.0, 1.0), w("eee", 1.3, 1.6), w("bugun", 2.5, 3.0), w("dars", 3.1, 4.0)]
    ops = plan_rule_cuts([], words, 4.0, 0.8, 0.2)
    pauses = [(round(o.start, 2), round(o.end, 2)) for o in ops if o.signals["rule"] == "pause"]
    assert pauses == [(1.2, 2.3)]  # gap 1.0-2.5 (the "eee" inside goes with it), 200 ms from both words
    # laughter is a kept sound, not a pause
    laugh = plan_rule_cuts([], words, 4.0, 0.8, 0.2, events=[{"w": "(laughter)", "start": 1.2, "end": 2.0}])
    assert not [o for o in laugh if o.signals["rule"] == "pause"]


def test_quiet_mic_without_transcript_is_not_cut_away():
    # issue #26 repro: silence (0, 60) on a 60 s video was a 'Silent intro' 0-59.8 -> a 0.2 s draft
    assert plan_rule_cuts([(0.0, 60.0)], [], 60.0, 0.8, 0.2) == []
    assert plan_rule_cuts([(0.0, 50.0)], [], 60.0, 0.8, 0.2) == []  # 83% "silent": still a misread
    assert len(plan_rule_cuts([(0.0, 40.0)], [], 60.0, 0.8, 0.2)) == 1  # 67%: a real long intro


def test_fillers_uzbek_russian_variants_and_phrases():
    # issue #28
    from app.services.rules import filler_cuts
    said = ["Э", "эм", "hmm", "Eeee", "э-э", "ммм", "yani", "xosh", "haligi", "Yaʼni,", "XO‘SH", "anaqa", "mana", "ну",
            "короче", "Как", "бы", "типа", "вот", "в", "общем,", "это", "самое", "salom"]
    words = [w(x, k * 1.0, k * 1.0 + 0.5) for k, x in enumerate(said)]
    ops = filler_cuts(words)
    auto = [o.signals["word"] for o in ops if o.mode == "auto"]
    proposed = [o.signals["word"] for o in ops if o.mode == "proposed"]
    assert auto == ["э", "эм", "hmm", "eeee", "ээ", "ммм"]
    assert proposed == ["yani", "xosh", "haligi", "ya'ni", "xo'sh", "anaqa", "mana", "ну", "короче", "как бы", "типа",
                        "вот", "в общем", "это самое"]
    phrase = next(o for o in ops if o.signals["word"] == "как бы")
    assert (phrase.start, phrase.end) == (14.96, 16.54)  # both words, never into "короче" or "типа"
    # real words stay: one-letter words, a lone "в" or "это"
    assert filler_cuts([w(x, k, k + 0.5) for k, x in enumerate(["a", "а", "e", "в", "это", "salom"])]) == []


def test_uzbek_aa_no_is_only_proposed():
    # issue #56: "a-a" (= no) was cut automatically as a filler sound. Now Claude judges it in context;
    # a drawn-out "aaa" is still a sound. It stays speech, so a pause cut never swallows it.
    from app.services.rules import filler_cuts, sound_filler
    ops = filler_cuts([w(x, k, k + 0.5) for k, x in enumerate(["A-a,", "aa", "а-а", "Aaa", "аааа"])])
    assert [(o.signals["word"], o.mode, o.signals["rule"]) for o in ops] == [
        ("aa", "proposed", "filler_word"), ("aa", "proposed", "filler_word"), ("аа", "proposed", "filler_word"),
        ("aaa", "auto", "filler"), ("аааа", "auto", "filler")]
    assert not sound_filler("a-a")


def test_camera_moved_without_speech_is_one_proposal():
    """#84: camera moved while nobody speaks -> one 'Camera moved' card (it absorbs the 'moving around' one);
    moved during speech -> no cut, a reframe note; inside the silent intro -> nothing new to review."""
    from app.services.rules import reframes
    still, bump = [0.0, 0.0, 0.0], [12.0, 9.0, 3.0]
    camera = [still] * 10 + [bump, bump] + [still] * 8 + [[30.0, 8.0, 0.0]] + [still] * 9
    words = [w("salom", 0.5, 1.0), w("do'stlar", 14.0, 15.0), w("bugun", 19.5, 21.5), w("dars", 29.0, 29.5)]
    motion = [0.0] * 9 + [0.3] * 3 + [0.0] * 18
    laugh = [{"w": "(laughter)", "start": 9.0, "end": 12.0}]  # kept sound: no pause cut there
    ops = plan_rule_cuts([], words, 30.0, 0.8, 0.2, motion, laugh, picture={"camera": camera})
    cams = [o for o in ops if o.signals.get("rule") in ("camera", "motion")]
    assert [(o.start, o.end, o.why, o.confidence, o.mode) for o in cams] == [
        (9.0, 12.0, "Camera moved, no speech (3 s)", 0.75, "proposed")]  # the motion stretch 9-12 merged in
    assert reframes(camera, words) == [20.0]  # moved while talking at 00:20 and stayed shifted
    # a silent intro or long pause (auto cuts) already removes it: nothing to add, and the motion card goes too
    assert not [o for o in plan_rule_cuts([], words, 30.0, 0.8, 0.2, motion, picture={"camera": camera})
                if o.signals.get("rule") in ("camera", "motion")]
    intro = [bump, bump] + [still] * 3
    assert not [o for o in plan_rule_cuts([], [w("salom", 4.2, 4.8)], 5.0, 0.8, 0.2, picture={"camera": intro})
                if o.signals.get("rule") == "camera"]


def test_reframe_note_only_when_the_framing_changed():
    from app.services.rules import reframes
    words = [w("gap", 0.0, 6.0)]
    shifted = [[0.0, 0.0, 0.0], [12.0, 9.0, 3.0], [0.0, 0.0, 0.0]]
    back = [[0.0, 0.0, 0.0], [12.0, 6.0, 0.0], [12.0, -6.0, 0.0]]  # bumped and put back
    assert reframes(shifted, words) == [1.0]
    assert reframes(back, words) == []
    assert reframes(shifted, [w("x", 4.0, 5.0)]) == []  # nobody talking: a cut proposal instead


def test_stabilize_proposed_only_on_shaky_stretches():
    shake = [0.5] * 4 + [7.0, 9.4] + [6.0] * 14
    st = [o for o in plan_rule_cuts([], [], 20.0, 0.8, 0.2, picture={"shaky": [[4.0, 9.0]], "shake": shake})
          if o.kind == "stabilize"]
    assert [(o.start, o.end, o.mode, o.agent) for o in st] == [(4.0, 9.0, "proposed", "cut")]
    assert "9%" in st[0].why and st[0].signals == {"rule": "shake", "shake_max": 9.4}
    assert not [o for o in plan_rule_cuts([], [], 20.0, 0.8, 0.2, picture={"shaky": [], "shake": [0.5] * 20})
                if o.kind == "stabilize"]
