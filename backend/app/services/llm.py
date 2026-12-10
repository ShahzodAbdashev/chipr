"""One function to ask Claude for JSON. LLM_BACKEND: "" off, "cli" = Claude Code on your subscription (dev only), "api" = Claude API."""
import asyncio
import json
import tempfile

from app.config import Settings


class LLMError(RuntimeError):
    pass


def extract_json(text: str) -> dict:
    a, b = text.find("{"), text.rfind("}")
    if a < 0 or b < a:
        raise LLMError(f"no JSON in answer: {text[:200]}")
    return json.loads(text[a : b + 1])


def _cost(model: str, inp: int, out: int, cache_read: int, cache_write: int, settings: Settings) -> dict:
    usd = ((inp + cache_write * 1.25) * settings.llm_usd_per_mtok_in + out * settings.llm_usd_per_mtok_out
           + cache_read * settings.llm_usd_per_mtok_cache_read) / 1e6
    return {"model": model, "input_tokens": inp, "output_tokens": out, "cache_read_tokens": cache_read,
            "cache_write_tokens": cache_write, "usd": round(usd, 4)}


async def ask_json(prompt: str, settings: Settings, usage: list[dict] | None = None) -> dict:
    """usage: each call appends its tokens and a USD estimate (from config prices) here."""
    if settings.llm_backend == "cli":
        # dev only: subscription terms don't allow serving customers this way.
        # Isolated: no tools, no user/project settings (hooks, plugins), cwd outside any repo so no CLAUDE.md is
        # loaded. Without this every call carried ~40k tokens of unrelated context (measured 2026-12-10).
        proc = await asyncio.create_subprocess_exec(
            "claude", "-p", "--output-format", "json", "--model", settings.llm_model_cli,
            "--tools", "", "--setting-sources", "",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            cwd=tempfile.gettempdir(),
        )
        try:
            out, err = await asyncio.wait_for(proc.communicate(prompt.encode()), timeout=600)
        except BaseException:  # timeout or cancelled: don't leave the CLI running
            proc.kill()
            await proc.wait()
            raise
        if proc.returncode != 0:
            raise LLMError(f"claude cli failed: {err.decode()[-300:]}")
        body = json.loads(out)
        if usage is not None:
            u = body.get("usage") or {}
            usage.append(_cost(settings.llm_model_cli, u.get("input_tokens", 0), u.get("output_tokens", 0),
                               u.get("cache_read_input_tokens", 0), u.get("cache_creation_input_tokens", 0), settings))
        return extract_json(body["result"])
    if settings.llm_backend == "api":
        import anthropic

        client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key or None, timeout=180, max_retries=1)
        msg = await client.messages.create(
            model=settings.llm_model, max_tokens=16000, messages=[{"role": "user", "content": prompt}]
        )
        if usage is not None:
            u = msg.usage
            usage.append(_cost(settings.llm_model, u.input_tokens, u.output_tokens, u.cache_read_input_tokens or 0,
                               u.cache_creation_input_tokens or 0, settings))
        if msg.stop_reason == "max_tokens":
            raise LLMError("answer cut off at max_tokens=16000, JSON is incomplete")
        return extract_json(next(b.text for b in msg.content if b.type == "text"))
    raise LLMError("LLM_BACKEND not set")
