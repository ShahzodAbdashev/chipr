"""Confidences from the users' keep/undo history (#39). Deterministic and explainable: counts, no model.

Every op has a key: its rule + the AI verdict on it (rule:filler_word:ai_cut), the AI stage + kind
(claude:cleanup:cut), or its kind (voice, captions, title...). The latest decision per op counts once (a user may
press keep, then undo). keep = the op was right, undo = it was wrong. An applied op the user left alone counts as
a keep once its project was exported (#68): they saw it in the draft and shipped it. Other untouched ops count nothing.

With at least MIN_N decisions for a key the mode changes only when users clearly disagree with it, judged by the
Wilson lower bound (one-sided 95 %) of the rate, so a small or mixed sample never flips it:
    applied -> proposal  when the undo rate is surely above DEMOTE (40 %); 20-30 % undo is normal for pause cuts
    proposal -> applied  when the keep rate is surely above PROMOTE (85 %); never animations or AI cuts longer
                         than planner.MAX_AUTO_CUT_S
The shown confidence is pulled toward the keep rate: (confidence * PRIOR + keeps) / (PRIOR + n).
Settings: calibration_enabled=false (e2e, verify) ignores the log; calibration_since starts learning at a date, so
rows from old automated runs stop counting without deleting them."""
import math
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import DecisionLog, EditOp, Project
from app.services.planner import MAX_AUTO_CUT_S
from app.services.rules import Op

MIN_N, PRIOR, Z, DEMOTE, PROMOTE = 20, 10, 1.645, 0.40, 0.85
EXPORTS = ("export", "export_916")


def key(kind: str, signals: dict) -> str:
    if rule := signals.get("rule"):
        return f"rule:{rule}" + (f":ai_{v}" if (v := signals.get("ai_verdict")) else "")
    if signals.get("source") == "claude":
        return f"claude:{signals.get('stage')}:{kind}"
    return kind


def wilson_low(k: int, n: int) -> float:
    """Lower bound of the true rate behind k of n: with 95 % confidence the rate is at least this."""
    p, z2 = k / n, Z * Z
    return round((p + z2 / (2 * n) - Z * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / (1 + z2 / n), 3)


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
        s["keep_low"], s["undo_low"] = wilson_low(s["keep"], s["n"]), wilson_low(s["undo"], s["n"])
    return dict(sorted(out.items()))


def blend(confidence: float, s: dict) -> float:
    return round((confidence * PRIOR + s["keep"]) / (PRIOR + s["n"]), 3)


def mode(m: str, s: dict, may_apply: bool = True) -> str:
    """The mode an op of mode m gets from its key's stats s (with n >= MIN_N)."""
    if m == "auto" and s["undo_low"] > DEMOTE:
        return "proposed"
    if m == "proposed" and may_apply and s["keep_low"] > PROMOTE:
        return "auto"
    return m


def adjust(op: Op, st: dict[str, dict]) -> Op:
    """Set op's confidence and mode from the stats of its key (in place). Too few decisions: unchanged."""
    k = key(op.kind, op.signals)
    s = st.get(k)
    if not s or s["n"] < MIN_N:
        return op
    was = (op.confidence, op.mode)
    op.confidence = blend(op.confidence, s)
    op.mode = mode(op.mode, s, op.agent != "animation"
                   and not (op.signals.get("source") == "claude" and op.end - op.start > MAX_AUTO_CUT_S))
    op.signals["calibration"] = {"key": k, "n": s["n"], "undo_rate": s["undo_rate"], "keep_low": s["keep_low"],
                                 "undo_low": s["undo_low"], "was": list(was)}
    if op.mode != was[1]:
        op.why += (f" · applied: users kept {s['keep'] / s['n']:.0%} of {s['n']} of these" if op.mode == "auto" else
                   f" · only suggested: users undid {s['undo_rate']:.0%} of {s['n']} of these")
    return op


def exported(renders: dict | None) -> bool:
    return any((renders or {}).get(w, {}).get("state") == "ready" for w in EXPORTS)


async def load(s: AsyncSession, since: datetime | None = None) -> dict[str, dict]:
    # ponytail: reads the whole log; aggregate in SQL (or keep a running table) once it is large
    q = select(DecisionLog.project_id, DecisionLog.op_id, DecisionLog.kind, DecisionLog.confidence,
               DecisionLog.decision, DecisionLog.signals).order_by(DecisionLog.id)
    pq = select(Project.id, Project.renders)
    if since:
        q, pq = q.where(DecisionLog.created_at >= since), pq.where(Project.created_at >= since)
    rows = [tuple(r) for r in (await s.execute(q)).all()]
    # #68: applied ops nobody touched in an exported project are implicit keeps. They come last, so they also win
    # over a keep/undo that was taken back later (decision None again): the op shipped applied either way.
    # ponytail: lives in edit_op, so it goes when retention deletes the project; log it at export if that matters
    done = [pid for pid, renders in (await s.execute(pq)).all() if exported(renders)]
    if done:
        oq = select(EditOp.project_id, EditOp.op_id, EditOp.kind, EditOp.confidence, EditOp.signals).where(
            EditOp.project_id.in_(done), EditOp.mode == "auto", EditOp.decision.is_(None))
        rows += [(pid, op_id, kind, conf, "keep", sig) for pid, op_id, kind, conf, sig in (await s.execute(oq)).all()]
    return stats(rows)
