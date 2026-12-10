"""AI eval of caption proofreading (#80, opt-in, calls the real LLM: `pytest -m eval`) on the user's real seed video
(video5429263700697591292, 98 s Uzbek channel intro). Run it after changing the proofreading prompt."""
import json
from pathlib import Path

import pytest

from app.config import Settings
from app.services import llm, proofread

pytestmark = pytest.mark.eval
SEED = Path(__file__).parents[1] / "data" / "seeds" / \
    "2c45ef7780cb8f3d63cb32c4577cec1a91c62bf139e4d9050875f5e169c18162.transcript.json"
KNOWN = {5, 37, 63, 85}  # "Plus," "Plus," "Westminster'di" "yuzdim,": transcript mistakes found by the user


async def test_proofreading_finds_known_mistakes_and_leaves_the_rest():
    cfg = Settings()
    if not cfg.llm_backend:
        pytest.skip("LLM_BACKEND is off")
    if not SEED.is_file():
        pytest.skip(f"seed transcript missing: {SEED}")
    words = json.loads(SEED.read_text())["words"]
    keep = set(range(len(words)))
    ans = await llm.ask_json(proofread.prompt(words, keep), cfg)
    auto, sug = proofread.fixes(ans, words, keep)
    fixed = {**proofread.safe_fixes(words, keep), **auto, **sug}
    print("\n".join(f"{i}: {f['orig']} -> {f['w']} · {f.get('why', '')}" for i, f in sorted(fixed.items())))
    assert fixed.get(63, {}).get("w") == "Westminster'da", "Westminster'di not fixed"
    others = set(fixed) - KNOWN
    assert len(others) <= 0.05 * (len(words) - len(KNOWN)), f"too many other words changed: {sorted(others)}"
