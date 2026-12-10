"""Timeline, planner, templates and voice chain: the pure parts of the edit workflow."""
import random
from itertools import pairwise
from types import SimpleNamespace

import pytest

from app.services import overlays, planner, quality, timeline
from app.services.rules import Op


def op(kind, start, end, mode="auto", decision=None, **params):
    return SimpleNamespace(kind=kind, start=start, end=end, mode=mode, decision=decision, params=params)


WORDS = [{"w": w, "start": i * 1.0, "end": i * 1.0 + 0.6} for i, w in enumerate(
    ["salom", "bugun", "biz", "bugun", "biz", "REST", "API", "yozamiz", "birinchi", "router", "ikkinchi", "handler"])]


def test_overlapping_ops_stay_separate_and_proposed_never_applied():
    # the old merge() turned a proposed 30 s cut into an applied one when an auto filler overlapped it
    ops = [op("cut", 10, 40, mode="proposed"), op("cut", 15, 15.3)]
    tl = timeline.build(ops, 60)
    assert [(s.start, s.end) for s in tl.segs] == [(0, 15), (15.3, 60)]
    ops[0].decision = "keep"
    assert [(s.start, s.end) for s in timeline.build(ops, 60).segs] == [(0, 10), (40, 60)]


def test_undo_speed_zoom_and_time_mapping():
    ops = [op("cut", 0, 2), op("cut", 5, 6, decision="undo"), op("speed", 10, 20, rate=2.0),
           op("emphasis", 30, 32, mode="proposed", decision="keep", zoom=1.1, words=["API"])]
    tl = timeline.build(ops, 40)
    assert [(s.start, s.end, s.rate, s.zoom) for s in tl.segs] == [
        (2, 10, 1.0, 1.0), (10, 20, 2.0, 1.0), (20, 30, 1.0, 1.0), (30, 32, 1.0, 1.1), (32, 40, 1.0, 1.0)]
    assert tl.duration == pytest.approx(33)
    assert tl.to_out(1.0) == 0.0                    # inside the cut: jumps to the next kept frame
    assert tl.to_out(15) == pytest.approx(10.5)     # 8 s before + 5 s at 2x
    assert tl.span(0, 1.5) is None                  # fully cut


def test_cleanup_answer_uses_word_numbers_and_lands_on_word_edges():
    ans = {"edits": [
        {"kind": "cut", "from": 1, "to": 2, "reason": "restart", "why": "first take", "confidence": 0.9},
        {"kind": "cut", "from": 99, "to": 100, "confidence": 0.9},          # bad word number: dropped
        {"kind": "speed", "from": 8, "to": 11, "params": {"rate": 9}, "confidence": 0.6},
        {"kind": "explode", "from": 1, "to": 2}]}
    ops = planner.cleanup_ops(ans, WORDS, 12.0)
    assert [(o.kind, o.mode) for o in ops] == [("cut", "auto"), ("speed", "proposed")]
    cut = ops[0]
    assert WORDS[0]["end"] <= cut.start <= WORDS[1]["start"]  # never into "salom"
    assert WORDS[2]["end"] <= cut.end <= WORDS[3]["start"]    # never into the second "bugun"
    assert ops[1].params == {"rate": 2.0} and ops[0].signals["reason"] == "restart"


def test_huge_ai_cuts_become_proposals():
    # issue #16: one confident cut over the whole video used to be applied: nothing left to render
    everything = {"edits": [{"kind": "cut", "from": 0, "to": 11, "confidence": 0.95}]}
    assert [o.mode for o in planner.cleanup_ops(everything, WORDS, 12.0)] == ["proposed"]
    long_words = [{"w": "so'z", "start": i * 1.0, "end": i * 1.0 + 0.6} for i in range(200)]
    one_long = {"edits": [{"kind": "cut", "from": 10, "to": 40, "confidence": 0.95}]}  # 30 s of a 200 s video
    assert [o.mode for o in planner.cleanup_ops(one_long, long_words, 200.0)] == ["proposed"]
    # total cap: 30% of 12 s = 3.6 s; the two most confident ~1.5 s cuts fit, the third is proposed
    three = {"edits": [{"kind": "cut", "from": a, "to": a + 1, "confidence": c} for a, c in ((1, 0.9), (4, 0.95), (8, 0.86))]}
    assert [o.mode for o in planner.cleanup_ops(three, WORDS, 12.0)] == ["auto", "auto", "proposed"]


def test_segments_are_whole_frames_so_captions_match_the_render():
    # issue #17: 59 off-frame cuts at 29.97 fps; the render makes whole frames per piece
    fps = 30000 / 1001
    ops = [op("cut", i + 0.513, i + 0.851) for i in range(59)] + [op("speed", 20.1, 30.2, rate=1.25)]
    tl = timeline.build(ops, 60, fps=fps)
    for s in tl.segs:
        assert s.out_len * fps == pytest.approx(round(s.out_len * fps), abs=1e-6)
    assert tl.to_out(59.99, "prev") == pytest.approx(tl.duration, abs=1 / fps)


def test_verdicts_confirm_or_return_rule_cuts():
    filler = Op("cut", 1, 1.3, "Possible filler word 'ya'ni'", 0.6, "proposed", signals={"rule": "filler_word"})
    sound = Op("cut", 2, 2.3, "Filler sound 'eee'", 0.9, "auto", signals={"rule": "filler"})
    pause = Op("cut", 3, 5, "Long pause", 0.9, "auto", signals={"rule": "pause"})  # not shown to Claude
    out = planner.apply_verdicts({"verdicts": {"r1": "cut", "r2": "keep"}}, [filler, sound, pause])
    assert (filler.mode, sound.mode, pause.mode) == ("auto", "proposed", "auto") and len(out) == 3
    out = planner.apply_verdicts({"verdicts": {"r1": "keep"}},
                                 [Op("cut", 1, 2, "x", 0.6, "proposed", signals={"rule": "filler_word"})])
    assert out == []  # a proposal Claude rejects is not worth the user's time


def test_enhance_templates_validated_capped_and_not_overlapping():
    ans = {"edits": [
        {"kind": "title", "from": 0, "to": 1, "params": {"text": "REST API"}, "confidence": 0.9},
        {"kind": "steps", "from": 8, "to": 11, "params": {"heading": "Qadamlar", "items": ["router", "handler"]}, "confidence": 0.8},
        {"kind": "steps", "from": 9, "to": 10, "params": {"heading": "x", "items": ["one"]}, "confidence": 0.99},  # 1 item: invalid
        {"kind": "number", "from": 9, "to": 9, "params": {"value": "2", "label": "x"}, "confidence": 0.5},  # overlaps steps
        {"kind": "term", "from": 0, "to": 1, "params": {"term": "API", "definition": "x"}, "confidence": 0.9},  # first 2 s
    ]}
    ops = planner.enhance_ops(ans, WORDS, [], 12.0)
    assert [o.kind for o in ops] == ["title", "steps"]
    assert all(o.mode == "proposed" for o in ops)
    assert ops[0].end - ops[0].start >= overlays.TEMPLATES["title"].min_s


def test_report_turns_word_numbers_into_seconds():
    r = planner.report({"topic": "REST", "chapters": [{"at": 8, "title": "Router"}, {"at": 500, "title": "bad"}],
                        "suggestions": [{"at": None, "text": "Add captions"}],
                        "format": {"main": "both", "clips": [{"from": 5, "to": 7, "why": "hook"}]}}, WORDS)
    assert r["chapters"] == [{"at": 8.0, "title": "Router"}]
    assert r["format"]["clips"] == [{"start": 5.0, "end": 7.6, "why": "hook"}]
    assert r["suggestions"] == [{"at": None, "end": None, "text": "Add captions"}]


def test_user_text_never_shows_word_numbers():
    # issue #21: Claude wrote "words 60-66" / "after word 15" into notes and suggestions
    assert planner.times("(words 5-7) belongs after word 1; see #9", WORDS) == "(00:05–00:07) belongs after 00:01; see 00:09"
    assert planner.times("Cut words 2 to 3, word 99 stays", WORDS) == "Cut 00:02–00:03, word 99 stays"
    r = planner.report({"suggestions": [{"at": 2, "text": "Re-record words 8-9"}], "format": {"why": "word 10 is the hook"}}, WORDS)
    assert r["suggestions"][0]["text"] == "Re-record 00:08–00:09" and r["format"]["why"] == "00:10 is the hook"
    n = planner.cleanup_notes({"notes": [{"at": 4, "type": "move", "text": "(words 5-6) belongs after word 1"}]}, WORDS)
    assert n[0]["text"] == "(00:05–00:06) belongs after 00:01"
    ops = planner.cleanup_ops({"edits": [{"kind": "cut", "from": 1, "to": 2, "why": "repeat of words 3-4", "confidence": 0.9}]}, WORDS, 60.0)
    assert ops[0].why == "repeat of 00:03–00:04"


def test_prompts_number_words_and_hide_cut_words():
    cut = Op("cut", 0.9, 2.7, "restart", 0.9, "auto")
    p = planner.enhance_prompt(WORDS, [cut], [], 12.0)
    assert "0:salom" in p and "1:bugun" not in p and "3:bugun" in p and '"steps"' in p


def test_ass_has_captions_templates_and_uzbek_apostrophe():
    words = [{"w": "Oʻzbek", "start": 0.0, "end": 0.5}, {"w": "eee", "start": 0.6, "end": 0.9},
             {"w": "tili", "start": 1.0, "end": 1.4}, {"w": "{x}", "start": 1.5, "end": 1.8}]
    ops = [op("captions", 0, 3), op("title", 0, 2, text="Oʻzbek tili"), op("cut", 0.55, 0.95)]
    tl = timeline.build(ops, 3, frozenset(overlays.TEMPLATES))
    ass = overlays.build_ass(tl, words, 1280, 720)
    assert "O‘zbek" in ass and "ʻ" not in ass
    assert "eee" not in ass and "{x}" not in ass and "(x)" in ass
    assert ass.count(",Cap,") == 3  # one event per spoken word (active-word highlight)
    assert ",Accent," in ass
    assert "1\n00:00:00,000 --> " in overlays.build_srt(tl, words)


def test_every_template_renders():
    samples = {"title": {"text": "A"}, "term": {"term": "A", "definition": "B"},
               "steps": {"heading": "H", "items": ["a", "b"]}, "compare": {"a": "A", "b": "B", "a_items": ["x"], "b_items": ["y"]},
               "number": {"value": "50%", "label": "L"}, "flow": {"nodes": ["a", "b", "c"]}, "note": {"text": "N"},
               "recap": {"heading": "H", "points": ["a", "b"]}, "emphasis": {"zoom": 1.1, "words": ["a"]}}
    assert set(samples) == set(overlays.TEMPLATES)
    for kind, params in samples.items():
        assert overlays.clean_params(kind, params) is not None, kind
        if kind != "emphasis":
            assert overlays._render(kind, params, 1, 4, 1280, 720), kind


def test_voice_chain_fixes_only_what_was_measured():
    clean, why = quality.voice_chain({"noise_db": -75, "hum": False, "clipped": False})
    assert not any(f.startswith(("afftdn", "equalizer", "adeclip")) for f in clean) and why == ["voice leveled"]
    noisy, why = quality.voice_chain({"noise_db": -40, "hum": True, "clipped": True})
    assert any(f.startswith("afftdn=nr=20") for f in noisy) and "adeclip" in noisy and len(why) == 4
    assert quality.quality_report({"width": 640, "height": 360}, {"noise_db": -40}, {"brightness": 40})["overall"] < 70


def test_list_card_dims_left_half_in_16x9_whole_frame_in_9x16():
    # 16:9: the speaker sits in the middle, the list takes the left half. 9:16: no free side, so it becomes a slide.
    wide = overlays._list(0, 4, 1280, 720, "Plan", ["a", "b"])
    tall = overlays._list(0, 4, 720, 1280, "Plan", ["a", "b"])
    assert len([e for e in wide if r"\p1" in e]) > 1
    assert [e for e in tall if r"\p1" in e] == overlays._dim(0, 4, 720, 1280)


def test_animation_cap_counts_the_edited_length():
    # issue #27: 120 s raw with 40 s auto-cut = 80 s draft -> 3 animations (2/min), not 4 (raw length)
    words = [{"w": f"w{i}", "start": i * 1.0, "end": i * 1.0 + 0.6} for i in range(120)]
    cuts = [Op("cut", 10.7, 30.7, "pause", 0.9, "auto"), Op("cut", 60.7, 80.7, "pause", 0.9, "auto"),
            Op("cut", 90.7, 110.7, "restart", 0.7, "proposed")]  # proposals don't shorten the draft
    ans = {"edits": [{"kind": "number", "from": k, "to": k, "params": {"value": "1", "label": "x"}, "confidence": 0.9}
                     for k in (5, 35, 50, 85, 115)]}
    assert len(planner.enhance_ops(ans, words, [], 120.0)) == 4
    assert len(planner.enhance_ops(ans, words, cuts, 120.0)) == 3
    assert "at most 3 in total" in planner.enhance_prompt(words, cuts, [], 120.0)


def test_render_rechecks_animation_length_and_cap_on_the_kept_draft():
    # issue #57: 90 s raw; the user keeps two proposed cuts -> 83.7 s draft -> cap 3 (2/min)
    def card(op_id, kind, a, b, conf, decision="keep", mode="proposed"):
        o = op(kind, a, b, mode=mode, decision=decision)
        o.op_id, o.confidence = op_id, conf
        return o

    ops = [op("cut", 10.5, 11.8, mode="proposed", decision="keep"), op("cut", 49, 54, mode="proposed", decision="keep"),
           card("a", "number", 10, 12, 0.6),  # 2 s card, the kept cut leaves 0.5 s of it in the draft
           card("b", "title", 20, 24, 0.9), card("c", "term", 30, 35, 0.7),
           card("e", "note", 50, 53, 0.5),  # all of it was cut
           card("d", "term", 40, 45, 0.95, decision=None, mode="auto"),  # not kept by the user: loses the cap
           card("x", "term", 60, 65, 0.99, decision="undo")]  # undone: not in the video, not counted
    built, dropped = planner.fit_animations(ops, 90.0)
    assert dropped == [{"op_id": "e", "kind": "note", "why": "its words were cut"},
                       {"op_id": "d", "kind": "term", "why": "over the limit of 3 for a 84 s draft"}]
    tl = timeline.build(built, 90.0, frozenset(overlays.TEMPLATES))
    a = next(o for o in tl.overlays if o.kind == "number")
    assert a.end == pytest.approx(13.3) and tl.span(a.start, a.end) == pytest.approx((10.0, 12.0))  # 2 s in the draft
    assert ops[2].end == 12  # the op itself is never changed
    assert [o.kind for o in tl.overlays] == ["number", "title", "term"]
    # no room left: a 3 s note 1 s before the end is dropped, not cut short
    late = [card("n", "note", 88.5, 90, 0.8)]
    assert planner.fit_animations(late, 90.0)[1] == [{"op_id": "n", "kind": "note", "why": "shorter than 3 s and the video ends"}]


def test_animation_never_starts_or_ends_on_a_cut_word():
    # issue #27: the anchor word was cut, the card started over the next kept sentence
    cut = Op("cut", 4.9, 7.7, "restart", 0.9, "auto")  # words 5, 6, 7 gone
    ans = {"edits": [{"kind": "term", "from": 6, "to": 8, "params": {"term": "API", "definition": "x"}, "confidence": 0.9},
                     {"kind": "term", "from": 3, "to": 6, "params": {"term": "API", "definition": "x"}, "confidence": 0.9},
                     {"kind": "number", "from": 8, "to": 9, "params": {"value": "2", "label": "x"}, "confidence": 0.8}]}
    assert [(o.kind, o.signals["words"]) for o in planner.enhance_ops(ans, WORDS, [cut], 12.0)] == [("number", [8, 9])]


def test_tidy_drops_redundant_links_nested_and_flags_conflicting_animations():
    # the user's video (#82), the ops as the pipeline planned them
    def cut(a, b, mode, c, why):
        return Op("cut", a, b, why, c, mode)
    words = [{"w": "w", "start": t / 2, "end": t / 2 + 0.4} for t in range(200)]
    ops = [Op("voice", 0, 98.37, "voice", 0.9, "auto", "sound"),
           cut(0.0, 3.92, "auto", 0.89, "Silent intro"),
           cut(2.0, 4.0, "proposed", 0.70, "Moving around, no speech"),
           cut(4.04, 4.60, "proposed", 0.40, "Opening exclamation 'Ayyo'"),
           cut(11.46, 13.0, "proposed", 0.60, "said again later"),
           cut(13.5, 25.17, "proposed", 0.50, "early hesitant list of topics"),
           cut(16.46, 16.76, "proposed", 0.60, "Possible filler word 'Mana'"),
           cut(19.28, 21.36, "auto", 0.89, "Long pause"),
           cut(53.22, 54.04, "proposed", 0.35, "rephrase"),
           cut(85.56, 96.96, "auto", 0.85, "talks to someone off camera"),
           cut(93.28, 95.66, "auto", 0.89, "Long pause"),
           cut(97.08, 98.37, "auto", 0.89, "Silent ending"),
           cut(96.8, 97.1, "proposed", 0.6, "Sound: (cough)"),  # half outside the cuts around it
           Op("emphasis", 11.5, 12.92, "key hook", 0.7, "proposed", "animation", {"zoom": 1.2}),
           Op("title", 88.0, 90.0, "on cut words", 0.8, "proposed", "animation", {"text": "x"}),
           Op("captions", 0, 98.37, "captions", 0.9, "auto", "captions")]
    out = planner.tidy(ops, words)
    got = {o.why: o for o in out}
    assert "Moving around, no speech" not in got  # inside the auto silent intro (but for 0.08 s)
    assert [o.start for o in out if o.why == "Long pause"] == [19.28]  # 93.28 is inside the auto 85.56 cut
    assert "on cut words" not in got  # an animation on words an auto cut removes
    assert "Sound: (cough)" in got  # 0.14 of its 0.3 s are in no cut: over 10 %
    assert len(out) == len(ops) - 3
    ids = {o.why: f"op{i}" for i, o in enumerate(out, 1)}  # the ids the pipeline saves them under
    assert got["Possible filler word 'Mana'"].signals["inside"] == ids["early hesitant list of topics"]
    assert "inside" not in got["Opening exclamation 'Ayyo'"].signals
    assert "inside" not in got["Long pause"].signals  # auto ops are never linked
    hook = next(o for o in out if o.kind == "emphasis")
    assert hook.signals["conflicts_with"] == ids["said again later"]
    assert hook.why == "key hook · dropped if you keep the cut at 00:11"
    for o in ops:  # the draft is the same with or without the dropped ops
        o.decision = None
    assert timeline.build(out, 98.37).segs == timeline.build(ops, 98.37).segs


def test_first_two_seconds_count_in_the_draft():
    # word 3 starts at 3.0 s raw, but a 2 s intro cut puts it at 1.0 s in the draft: only a title may go there
    intro = Op("cut", 0.0, 2.0, "Silent intro", 0.95, "auto")
    ans = {"edits": [{"kind": "number", "from": 3, "to": 3, "params": {"value": "2", "label": "x"}, "confidence": 0.8}]}
    assert len(planner.enhance_ops(ans, WORDS, [], 12.0)) == 1
    assert planner.enhance_ops(ans, WORDS, [intro], 12.0) == []


def test_caption_lines_never_overlap():
    # issue #27: the last word was held 0.15 s past its end even when the next line had started -> 2 lines stacked
    words = [{"w": f"so'z{i}", "start": i * 0.3, "end": i * 0.3 + 0.28} for i in range(7)]  # a full 7-word line
    words += [{"w": "keyingi", "start": 2.12, "end": 2.5}, {"w": "qator", "start": 2.55, "end": 2.9}]
    ass = overlays.build_ass(timeline.build([op("captions", 0, 4)], 4), words, 1280, 720)

    def sec(ts):
        h, m, s = ts.split(":")
        return int(h) * 3600 + int(m) * 60 + float(s)
    spans = sorted((sec(a), sec(b)) for a, b in (ln.split(",")[1:3] for ln in ass.splitlines() if ",Cap," in ln))
    assert len(spans) == 9 and all(b <= c for (_, b), (c, _) in pairwise(spans))
    assert spans[6] == (1.8, 2.12)  # was 1.8-2.23, over "keyingi" from 2.12
    assert spans[-1][1] == pytest.approx(3.05)  # the very last word still lingers 0.15 s


def test_suggestions_carry_a_time_range_to_seek_to():
    r = planner.report({"suggestions": [{"from": 5, "to": 7, "text": "Re-record the API part"},
                                        {"at": 2, "text": "old shape"}, {"from": 5, "to": 1, "text": "bad to"}]}, WORDS)
    assert r["suggestions"] == [{"at": 5.0, "end": 7.6, "text": "Re-record the API part"},
                                {"at": 2.0, "end": 2.6, "text": "old shape"}, {"at": 5.0, "end": 5.6, "text": "bad to"}]


def test_measured_problems_become_timed_suggestions_and_issues():
    audio = {"lufs": -18, "clipped": True, "clips": [[130.0, 160.0]]}
    picture = {"brightness": 120, "blur": 5.0, "dark": [[10.0, 20.0]], "blurry": [[300.0, 305.0]]}
    s = quality.suggestions(audio, picture)
    assert [(x["at"], x["end"]) for x in s] == [(10.0, 20.0), (130.0, 160.0), (300.0, 305.0)]
    assert s[1]["text"].startswith("Re-record 02:10–02:40")
    assert "distorted, too-loud peaks at 02:10–02:40" in quality.audio_score(audio)[1]
    v, issues = quality.video_score({"width": 1280, "height": 720}, picture)
    assert issues == ["dark at 00:10–00:20", "out of focus at 05:00–05:05"] and v == 80
    assert quality.video_score({"width": 1280, "height": 720}, {"blur": 9.5})[1] == ["picture is out of focus or soft"]
    assert quality.suggestions(None, {}) == []
    shaky = {"shaky": [[40.0, 52.0]]}  # #67: hand-held stretches
    assert quality.video_score({"width": 1280, "height": 720}, shaky) == (90, ["shaky camera at 00:40–00:52"])
    assert quality.suggestions(None, shaky)[0]["text"].startswith("00:40–00:52 the camera shakes")
    assert quality.suggestions(None, {"reframed": [75.0]}) == [  # #84: camera moved while talking
        {"at": 75.0, "text": "Camera was moved at 01:15, framing changed: keep it still while you talk"}]


def test_recommended_length_per_platform_and_parts_for_long_lessons():
    assert quality.recommended_length(300, 400, "youtube", [])["recommended"] == 300
    assert quality.recommended_length(300, 400, "reels", [])["recommended"] == 60
    assert quality.recommended_length(60, 80, "reels", [])["recommended"] == 60
    chapters = [{"at": 0.0, "title": "Kirish"}, {"at": 500.0, "title": "Router"}, {"at": 1190.0, "title": "Handler"},
                {"at": 1700.0, "title": "Test"}]
    r = quality.recommended_length(1700, 2000, "youtube", chapters)  # 28 min draft -> 3 parts of ~9.4 min
    assert r["recommended"] == pytest.approx(566.67, abs=0.01) and "3 parts" in r["why"]
    assert r["parts"] == [{"start": 0.0, "end": 500.0, "title": "Kirish"}, {"start": 500.0, "end": 1190.0, "title": "Router"},
                          {"start": 1190.0, "end": 2000.0, "title": "Handler"}]
    r = quality.recommended_length(1700, 2000, "youtube", [])
    assert r["parts"] == [] and "add chapters" in r["why"]


def test_build_property_ordered_no_overlap_length_is_duration_minus_cuts():
    rng = random.Random(7)
    for _ in range(300):
        dur = rng.randint(10, 600) / 10
        ops = []
        for _ in range(rng.randint(0, 12)):
            a = rng.randint(0, int(dur * 10)) / 10
            b = min(dur, a + rng.randint(1, 100) / 10)
            ops.append(op("cut", a, b, mode=rng.choice(["auto", "proposed"]), decision=rng.choice([None, "keep", "undo"])))
        tl = timeline.build(ops, dur)
        cut, t = 0.0, 0.0  # union of the active cuts
        for a, b in sorted((o.start, o.end) for o in ops if timeline.active(o)):
            cut += max(0.0, b - max(a, t))
            t = max(t, b)
        assert all(0 <= s.start < s.end <= dur for s in tl.segs)
        assert all(x.end <= y.start for x, y in zip(tl.segs, tl.segs[1:], strict=False))
        assert tl.duration == pytest.approx(dur - cut, abs=1e-6), (dur, ops)
