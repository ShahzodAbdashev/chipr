"""Confidences from the users' keep/undo history (#39). Deterministic and explainable: counts, no model.

Every op has a key: its rule + the AI verdict on it (rule:filler_word:ai_cut), the AI stage + kind
(claude:cleanup:cut), or its kind (voice, captions, title...). The latest decision per op counts once (a user may
press keep, then undo). keep = the op was right, undo = it was wrong. Ops nobody touched are not counted.
With at least MIN_N decisions for a key, the op's confidence is pulled toward the keep rate:
    confidence' = (confidence * PRIOR + keeps) / (PRIOR + n)
and the mode follows it: an applied op below AUTO becomes a proposal; a proposal at or above AUTO is applied,
except animations (always proposals) and AI cuts longer than planner.MAX_AUTO_CUT_S."""
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import DecisionLog
from app.services.planner import MAX_AUTO_CUT_S
from app.services.rules import Op

MIN_N, PRIOR, AUTO = 20, 10, 0.85


def key(kind: str, signals: dict) -> str:
    if rule := signals.get("rule"):
        return f"rule:{rule}" + (f":ai_{v}" if (v := signals.get("ai_verdict")) else "")
    if signals.get("source") == "claude":
        return f"claude:{signals.get('stage')}:{kind}"
    return kind


def stats(rows: list[tuple[str, str, str, float, str | None, dict]]) -> dict[str, dict]:
    """rows in log order: (project_id, op_id, kind, confidence, decision, signals) -> per key counts."""
    latest = {(pid, op_id): (key(kind, sig or {}), conf, d) for pid, op_id, kind, conf, d, sig in rows}
    out: dict[str, dict] = {}
    for k, conf, d in latest.values():
        if d not in ("keep", "undo"):
            continue
        s = out.setdefault(k, {"n": 0, "keep": 0, "undo": 0, "conf_sum": 0.0})
        s["n"] += 1
        s[d] += 1
        s["conf_sum"] += conf
    for s in out.values():
        s["undo_rate"] = round(s["undo"] / s["n"], 3)
        s["confidence"] = round(s.pop("conf_sum") / s["n"], 3)  # mean logged confidence
    return dict(sorted(out.items()))


def blend(confidence: float, s: dict) -> float:
    return round((confidence * PRIOR + s["keep"]) / (PRIOR + s["n"]), 3)


def adjust(op: Op, st: dict[str, dict]) -> Op:
    """Set op's confidence and mode from the stats of its key (in place). Too few decisions: unchanged."""
    k = key(op.kind, op.signals)
    s = st.get(k)
    if not s or s["n"] < MIN_N:
        return op
    was = (op.confidence, op.mode)
    op.confidence = blend(op.confidence, s)
    if op.mode == "auto" and op.confidence < AUTO:
        op.mode = "proposed"
    elif (op.mode == "proposed" and op.confidence >= AUTO and op.agent != "animation"
          and not (op.signals.get("source") == "claude" and op.end - op.start > MAX_AUTO_CUT_S)):
        op.mode = "auto"
    op.signals["calibration"] = {"key": k, "n": s["n"], "undo_rate": s["undo_rate"], "was": list(was)}
    if op.mode != was[1]:
        op.why += f" · {'applied' if op.mode == 'auto' else 'only suggested'}: users undid {s['undo_rate']:.0%} of these"
    return op


async def load(s: AsyncSession) -> dict[str, dict]:
    # ponytail: reads the whole log; aggregate in SQL (or keep a running table) once it is large
    q = select(DecisionLog.project_id, DecisionLog.op_id, DecisionLog.kind, DecisionLog.confidence,
               DecisionLog.decision, DecisionLog.signals).order_by(DecisionLog.id)
    return stats([tuple(r) for r in (await s.execute(q)).all()])
