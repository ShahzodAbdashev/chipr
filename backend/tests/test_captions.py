"""Caption proofreading (#80), caption style (#81) and the user-edit follow-ups (#79)."""
import json

import pytest

from app.services import overlays, proofread, timeline
from tests.test_edit import op

WORDS = ["Salom", "do'stlar.", "bugun", "o'zim", "Westminster'di", "o‘qiyman", "o'qidim"]


def words() -> list[dict]:
    return [{"w": w, "start": 2.0 + i * 0.25, "end": 2.2 + i * 0.25} for i, w in enumerate(WORDS)]


def test_safe_fixes_follow_the_videos_apostrophes_and_capitalize_sentence_starts():
    ws = words()
    assert proofread.style(ws) == ("'", "'")  # o' twice, o‘ once
    fixed = proofread.safe_fixes(ws, set(range(len(ws))))
    assert {i: f["w"] for i, f in fixed.items()} == {2: "Bugun", 5: "o'qiyman"}
    assert fixed[5]["orig"] == "o‘qiyman" and "Apostrophe" in fixed[5]["why"]
    assert proofread.safe_fixes(ws, {0, 1}) == {}  # only kept words


def test_claude_fixes_are_validated_capped_and_split_into_safe_and_suggested():
    ws = words()
    keep = set(range(len(ws))) - {3}
    ans = {"fixes": [
        {"i": 4, "w": "Westminster'da", "why": "wrong suffix", "confidence": 0.9},
        {"i": 5, "w": "oʻqiyman", "why": "apostrophe", "confidence": 0.9},     # only the apostrophe: safe
        {"i": 6, "w": "kitobni", "why": "context", "confidence": 0.95},         # a different word, not "misheard"
        {"i": 1, "w": "aka-ukalar.", "why": "misheard", "confidence": 0.5},    # misheard but not sure enough
        {"i": 0, "w": "Assalomu alaykum", "why": "x", "confidence": 0.9},      # two words
        {"i": 3, "w": "o'zing", "why": "x", "confidence": 0.9},                # a cut word
        {"i": 99, "w": "x"}, {"i": "a", "w": "x"}, {"i": 2, "w": ""}, {"i": 2, "w": "x" * 41}, {"i": 2},
        {"i": 6, "w": "o'qidim"},                                               # no change
        "junk",
    ]}
    safe, sug = proofread.fixes(ans, ws, keep)
    assert safe == {5: {"w": "o'qiyman", "orig": "o‘qiyman", "why": "apostrophe"}}
    assert sug == {4: {"w": "Westminster'da", "orig": "Westminster'di", "why": "wrong suffix", "confidence": 0.9}}
    # a misheard word far from the transcript's needs a sure "misheard"
    ans = {"fixes": [{"i": 1, "w": "aka-ukalar.", "why": "Misheard: context", "confidence": 0.85}]}
    assert list(proofread.fixes(ans, ws, keep)[1]) == [1]
    assert proofread.fixes({"fixes": "nope"}, ws, keep) == ({}, {})
    # capped: at most max(5, 10 % of the kept words), most confident first
    many = [{"w": f"w{i}", "start": i, "end": i + .5} for i in range(30)]
    ans = {"fixes": [{"i": i, "w": f"v{i}", "why": "misheard", "confidence": 0.8 + i / 1000} for i in range(30)]}
    assert sorted(proofread.fixes(ans, many, set(range(30)))[1]) == [25, 26, 27, 28, 29]


def test_prompt_numbers_kept_words_only():
    p = proofread.prompt(words(), {0, 1, 2})
    assert "0:Salom" in p and "2:bugun" in p and "4:Westminster" not in p


def test_caption_style_in_the_ass():
    ws = [{"w": w, "start": i * .5, "end": i * .5 + .4} for i, w in enumerate(["bir", "ikki"])]

    def ass(**style):
        return overlays.build_ass(timeline.build([op("captions", 0, 2, **style)], 2), ws, 1280, 720)

    default = ass()
    assert "Style: Cap,Manrope,39," in default and ",2,76,76,50,1" in default  # 5.5 % of 720, bottom, 7 % margin
    assert rf"{{\1c{overlays.ACCENT}}}bir" in default
    y = ass(highlight="yellow", size="l", position="top")
    assert rf"{{\1c{overlays.YELLOW}}}bir" in y and overlays.ACCENT not in y.split("[Events]")[1]
    assert "Style: Cap,Manrope,48," in y and ",8,76,76,50,1" in y
    assert ",2,76,76,144,1" in ass(position="lower")  # lower third: 20 % from the bottom
    assert overlays.ACCENT not in ass(highlight="none").split("[Events]")[1]
    assert overlays.GREY in ass(highlight="white")
    assert ass(highlight="pink", size="xl") == default  # bad stored values fall back to the default look


async def _ready(client, sample_video, monkeypatch, answer):
    from app.services import llm, scribe

    async def fake_transcribe(*_):
        return {"language": "uzb", "text": "", "words": words(), "events": []}

    async def fake_ask(prompt, _settings, usage=None):
        if "proofread the captions" in prompt:
            return answer()
        if "clean up a raw" in prompt:
            return {"summary": "", "verdicts": {}, "edits": [], "notes": []}
        return {"edits": []}

    monkeypatch.setattr(scribe, "transcribe", fake_transcribe)
    monkeypatch.setattr(llm, "ask_json", fake_ask)
    cfg = client.app.state.settings
    monkeypatch.setattr(cfg, "elevenlabs_api_key", "fake")
    monkeypatch.setattr(cfg, "llm_backend", "cli")
    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["status"] == "ready", p
    return pid, p, cfg.data_dir / "projects" / pid


def said(lines: list[dict]) -> dict[int, dict]:
    return {w["i"]: w for ln in lines for w in ln["words"]}


async def test_caption_fixes_applied_suggested_accepted_rejected_and_logged(client, sample_video, monkeypatch):
    from sqlalchemy import select

    from app.db import DecisionLog

    pid, p, d = await _ready(client, sample_video, monkeypatch, lambda: {"fixes": [
        {"i": 4, "w": "Westminster'da", "why": "wrong suffix", "confidence": 0.9},
        {"i": 6, "w": "o'qidik", "why": "context", "confidence": 0.7}]})
    assert p["report"]["degraded"] == []
    edits = json.loads((d / "words_edits.json").read_text())
    assert {k: v["w"] for k, v in edits.items()} == {"2": "Bugun", "5": "o'qiyman"} and edits["2"]["auto"] is True
    assert set(json.loads((d / "word_suggestions.json").read_text())) == {"4", "6"}

    url = f"/api/projects/{pid}"
    w = said((await client.get(f"{url}/timeline")).json()["lines"])
    assert w[2]["w"] == "Bugun" and "suggest" not in w[2]
    assert w[4]["suggest"] == {"w": "Westminster'da", "why": "wrong suffix"} and w[4]["w"] == "Westminster'di"

    assert (await client.patch(f"{url}/words", json={"edits": [{"i": 4, "w": "Westminster'da"}]})).status_code == 200
    r = await client.post(f"{url}/word-suggestions/reject", json={"i": 6})
    assert r.json() == {"left": 0}
    assert (await client.post(f"{url}/word-suggestions/reject", json={"i": 6})).status_code == 404
    w = said((await client.get(f"{url}/timeline")).json()["lines"])
    assert w[4]["w"] == "Westminster'da" and "suggest" not in w[6] and w[6]["w"] == "o'qidim"
    await client.post(f"{url}/render/draft")
    assert "Westminster'da" in (await client.get(f"{url}/media/draft.srt")).text

    async with client.app.state.sessionmaker() as s:
        rows = (await s.execute(select(DecisionLog).where(DecisionLog.project_id == pid, DecisionLog.kind == "word_fix")
                                .order_by(DecisionLog.id))).scalars().all()
    assert [(r.op_id, r.decision, r.confidence) for r in rows] == [("w4", "accept", 0.9), ("w6", "reject", 0.7)]
    assert rows[0].signals == {"orig": "Westminster'di", "suggested": "Westminster'da", "why": "wrong suffix"}


@pytest.mark.logged_errors("caption check failed")
async def test_failed_caption_check_keeps_safe_fixes_and_the_draft(client, sample_video, monkeypatch):
    def down():
        raise TimeoutError

    pid, p, d = await _ready(client, sample_video, monkeypatch, down)
    assert p["renders"]["draft"]["state"] == "ready" and p["report"]["degraded"] == ["AI caption check"]
    assert set(json.loads((d / "words_edits.json").read_text())) == {"2", "5"}
    assert json.loads((d / "word_suggestions.json").read_text()) == {}


async def test_caption_style_reset_hidden_words_and_draft_ass(client, sample_video, monkeypatch):
    pid, p, d = await _ready(client, sample_video, monkeypatch, lambda: {"fixes": []})
    url = f"/api/projects/{pid}"
    cap = next(o for o in p["ops"] if o["kind"] == "captions")
    curl = f"{url}/ops/{cap['op_id']}"
    from sqlalchemy import update

    from app.db import EditOp
    async with client.app.state.sessionmaker() as s:  # a real video: the stored end, rounded to 1 ms, is past the duration
        await s.execute(update(EditOp).where(EditOp.project_id == pid, EditOp.op_id == cap["op_id"])
                        .values(end=p["duration"] + 0.0004))
        await s.commit()
    for bad in ({"highlight": "pink"}, {"size": "xl"}, {"position": "left"}, {"font": "Arial"}, {"highlight": None}):
        r = await client.patch(curl, json={"params": bad})
        assert r.status_code == 422 and "Caption style" in r.json()["detail"], bad
    o = (await client.patch(curl, json={"params": {"highlight": "yellow", "size": "l", "position": "top"}})).json()
    assert o["params"] == {"highlight": "yellow", "size": "l", "position": "top"} and o["edited"] is True
    await client.post(f"{url}/render/draft")
    ass = (d / "draft.ass").read_text()  # kept next to draft.mp4 (#79)
    assert overlays.YELLOW in ass and ",8,38,38,25,1" in ass  # 640x360 sample: top, margins 6 % of the width, 7 % of the height
    assert (await client.get(f"{url}/media/draft.ass")).status_code == 200

    # Reset to AI: back to the original values -> not edited any more (#79)
    o = (await client.patch(curl, json={"params": {}})).json()
    assert o["params"] == {} and o["edited"] is False and o["original"] is None
    cut = next(x for x in p["ops"] if x["kind"] == "cut")
    curl = f"{url}/ops/{cut['op_id']}"
    assert (await client.patch(curl, json={"end": cut["end"] + 0.3})).json()["edited"] is True
    o = (await client.patch(curl, json={"start": cut["start"] + 0.004, "end": cut["end"]})).json()
    assert o["edited"] is False and o["original"] is None

    # a hidden word comes back in its line, struck through, with its text: the Captions tab can restore it (#79)
    await client.patch(f"{url}/words", json={"edits": [{"i": 3, "w": ""}]})
    lines = (await client.get(f"{url}/timeline")).json()["lines"]
    ln = next(x for x in lines if any(w["i"] == 3 for w in x["words"]))
    assert {"i": 3, "w": "o'zim", "hidden": True} in ln["words"] and "o'zim" not in ln["text"]
    assert [w["i"] for w in ln["words"]] == sorted(w["i"] for w in ln["words"])
    await client.patch(f"{url}/words", json={"edits": [{"i": 3, "w": "o'zim"}]})
    assert "hidden" not in said((await client.get(f"{url}/timeline")).json()["lines"])[3]
