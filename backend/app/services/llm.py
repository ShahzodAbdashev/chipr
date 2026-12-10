"""One function to ask Claude for JSON. LLM_BACKEND: "" off, "cli" = Claude Code on your subscription (dev only), "api" = Claude API."""
import asyncio
import json

from app.config import Settings


class LLMError(RuntimeError):
    pass


def extract_json(text: str) -> dict:
    a, b = text.find("{"), text.rfind("}")
    if a < 0 or b < a:
        raise LLMError(f"no JSON in answer: {text[:200]}")
    return json.loads(text[a : b + 1])


async def ask_json(prompt: str, settings: Settings) -> dict:
    if settings.llm_backend == "cli":
        # dev only: subscription terms don't allow serving customers this way
        proc = await asyncio.create_subprocess_exec(
            "claude", "-p", "--output-format", "json", "--model", settings.llm_model_cli,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            cwd=settings.data_dir,  # keep it away from this repo's CLAUDE.md
        )
        out, err = await asyncio.wait_for(proc.communicate(prompt.encode()), timeout=600)
        if proc.returncode != 0:
            raise LLMError(f"claude cli failed: {err.decode()[-300:]}")
        return extract_json(json.loads(out)["result"])
    if settings.llm_backend == "api":
        import anthropic

        client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key or None)
        msg = await client.messages.create(
            model=settings.llm_model, max_tokens=16000, messages=[{"role": "user", "content": prompt}]
        )
        return extract_json(next(b.text for b in msg.content if b.type == "text"))
    raise LLMError("LLM_BACKEND not set")
