"""ElevenLabs Scribe speech-to-text. Returns words with timestamps (fillers kept) and audio events."""
from pathlib import Path

import httpx

URL = "https://api.elevenlabs.io/v1/speech-to-text"


async def transcribe(audio: Path, api_key: str, model: str) -> dict:
    async with httpx.AsyncClient(timeout=httpx.Timeout(900, connect=30)) as client:
        with audio.open("rb") as f:
            r = await client.post(
                URL,
                headers={"xi-api-key": api_key},
                data={"model_id": model, "timestamps_granularity": "word", "tag_audio_events": "true"},
                files={"file": (audio.name, f, "audio/wav")},
            )
    r.raise_for_status()
    return parse(r.json())


def parse(body: dict) -> dict:
    items = body.get("words", [])
    words = [{"w": w["text"], "start": w["start"], "end": w["end"]} for w in items if w.get("type", "word") == "word"]
    # (cough), (laughter)...: kept apart so captions and Claude only see real words
    events = [{"w": w["text"], "start": w["start"], "end": w["end"]} for w in items if w.get("type") == "audio_event"]
    return {"language": body.get("language_code"), "text": body.get("text", ""), "words": words, "events": events}
