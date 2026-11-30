import itertools
import json
import math
import os
import re
import time
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pandas as pd
import plotly.graph_objects as go
import requests
import streamlit as st
from dotenv import load_dotenv

load_dotenv(".env")
load_dotenv(".env.local", override=True)

st.set_page_config(
    page_title="DrawMetrics — Mega Millions & Powerball Historical Analytics",
    page_icon="🎯",
    layout="wide",
    initial_sidebar_state="collapsed",
)

# ---------------------------------------------------------------------------
# Constants & Configuration
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "data" / "lottery-db.json"

OFFICIAL_ENDPOINTS = {
    "megamillions_draws": "https://data.ny.gov/resource/5xaw-6ayf.json?$limit=1500&$order=draw_date%20DESC",
    "powerball_draws": "https://data.ny.gov/resource/d6yy-54nr.json?$limit=1500&$order=draw_date%20DESC",
    "megamillions_jackpot": "https://www.megamillions.com/cmspages/utilservice.asmx/GetLatestDrawData",
    "powerball_site": "https://www.powerball.com/",
}

GAME_CONFIGS: dict[str, dict[str, Any]] = {
    "megamillions": {
        "id": "megamillions",
        "name": "Mega Millions",
        "bonusName": "Mega Ball",
        "whiteBallMax": 70,
        "bonusBallMax": 24,
        "whiteBallCount": 5,
        "drawDays": "Tuesday & Friday · 11:00 PM ET",
        "jackpotOdds": "1 in 290,472,336",
        "overallOdds": "1 in 23",
        "accent": "#EAB308",
        "ballClass": "mega",
        "weekdays": {1, 4},  # Python weekday(): Tue=1, Fri=4
    },
    "powerball": {
        "id": "powerball",
        "name": "Powerball",
        "bonusName": "Powerball",
        "whiteBallMax": 69,
        "bonusBallMax": 26,
        "whiteBallCount": 5,
        "drawDays": "Monday, Wednesday & Saturday · 10:59 PM ET",
        "jackpotOdds": "1 in 292,201,338",
        "overallOdds": "1 in 24.9",
        "accent": "#E11D48",
        "ballClass": "power",
        "weekdays": {0, 2, 5},  # Mon=0, Wed=2, Sat=5
    },
}

PERIOD_LABELS = {
    "all": "All Historical Draws",
    "200": "Last 200 Draws",
    "50": "Last 50 Draws",
}

GEMINI_FALLBACK_MODELS = [
    "gemini-3.8-flash",
    "gemini-3.8-pro",
    "gemini-3.5-flash",
    "gemini-3-flash",
    "gemini-4-hydrogen",
    "gemini-2.5-flash",
]

OPENAI_FALLBACK_MODELS = [
    "gpt-4.1-mini",
    "gpt-4o-mini",
    "gpt-5-mini",
    "gpt-4.1",
    "gpt-4o",
    "gpt-5",
]

# ---------------------------------------------------------------------------
# Styling
# ---------------------------------------------------------------------------
st.markdown(
    """
<style>
  .stApp {
    background-color: #0B0F17;
    color: #F1F5F9;
  }
  .dm-card {
    background: #111827;
    border: 1px solid rgba(51, 65, 85, 0.7);
    border-radius: 12px;
    padding: 16px 18px;
    height: 100%;
  }
  .dm-label {
    font-size: 12px;
    color: #94A3B8;
    font-weight: 500;
    margin-bottom: 6px;
  }
  .dm-value {
    font-size: 20px;
    font-weight: 700;
    color: #F8FAFC;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    line-height: 1.25;
  }
  .dm-sub {
    font-size: 12px;
    color: #94A3B8;
    margin-top: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .dm-ball-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
  }
  .dm-ball {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 9999px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 700;
    user-select: none;
  }
  .dm-ball.sm { width: 30px; height: 30px; font-size: 12px; }
  .dm-ball.md { width: 38px; height: 38px; font-size: 14px; }
  .dm-ball.lg { width: 48px; height: 48px; font-size: 17px; }
  .dm-ball.white {
    color: #0F172A;
    background: radial-gradient(circle at 32% 28%, #ffffff 0%, #f1f5f9 55%, #cbd5e1 100%);
    box-shadow: inset -2px -3px 6px rgba(15, 23, 42, 0.28), 0 4px 10px -2px rgba(0,0,0,0.5);
  }
  .dm-ball.mega {
    color: #0F172A;
    background: radial-gradient(circle at 32% 28%, #fef08a 0%, #eab308 55%, #a16207 100%);
    box-shadow: inset -2px -3px 6px rgba(113, 63, 18, 0.45), 0 4px 12px -2px rgba(234,179,8,0.45);
  }
  .dm-ball.power {
    color: #FFFFFF;
    background: radial-gradient(circle at 32% 28%, #fda4af 0%, #e11d48 52%, #881337 100%);
    box-shadow: inset -2px -3px 6px rgba(76, 5, 25, 0.5), 0 4px 12px -2px rgba(225,29,72,0.45);
  }
  .dm-plus {
    color: #64748B;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 700;
    padding: 0 2px;
  }
</style>
""",
    unsafe_allow_html=True,
)


def render_balls_html(white_balls: list[int], bonus_ball: int, bonus_class: str, size: str = "sm") -> str:
    white_html = "".join(
        f'<span class="dm-ball {size} white">{n:02d}</span>' for n in white_balls
    )
    bonus_html = f'<span class="dm-ball {size} {bonus_class}">{bonus_ball:02d}</span>'
    return f'<div class="dm-ball-row">{white_html}<span class="dm-plus">+</span>{bonus_html}</div>'


# ---------------------------------------------------------------------------
# Secrets & Dynamic AI Model Resolution (Gemini -> OpenAI Failover)
# ---------------------------------------------------------------------------
def get_secret(key: str) -> str | None:
    try:
        if key in st.secrets:
            val = str(st.secrets[key]).strip()
            if val and not val.startswith("MY_") and not val.startswith("YOUR_"):
                return val
    except Exception:
        pass
    val = os.getenv(key, "").strip()
    if val and not val.startswith("MY_") and not val.startswith("YOUR_"):
        return val
    return None


def _get_ai_state() -> dict[str, Any]:
    if "ai_resolver_state" not in st.session_state:
        st.session_state["ai_resolver_state"] = {
            "catalogs": {},
            "cooldowns": {},
            "last_working": {},
        }
    return st.session_state["ai_resolver_state"]


def _is_on_cooldown(provider: str, model: str) -> bool:
    state = _get_ai_state()
    key = f"{provider}:{model}"
    until = state["cooldowns"].get(key)
    if not until:
        return False
    if time.time() >= until:
        state["cooldowns"].pop(key, None)
        return False
    return True


def _mark_cooldown(provider: str, model: str, seconds: int) -> None:
    state = _get_ai_state()
    state["cooldowns"][f"{provider}:{model}"] = time.time() + seconds
    if state["last_working"].get(provider) == model:
        state["last_working"].pop(provider, None)


def _score_gemini_model(model_id: str) -> int:
    lower = model_id.lower()
    score = 0
    m = re.match(r"^gemini-(\d+)(?:\.(\d+))?", lower)
    if m:
        score += int(m.group(1)) * 100 + int(m.group(2) or 0) * 10
    if "flash" in lower and "lite" not in lower:
        score += 40
    elif "pro" in lower:
        score += 28
    elif "lite" in lower:
        score += 20
    else:
        score += 15
    if "-exp" in lower or "experimental" in lower:
        score -= 18
    if "-preview" in lower:
        score -= 8
    if re.search(r"\d{2}-\d{4}|\d{4}-\d{2}-\d{2}", lower):
        score -= 5
    return score


def _discover_gemini_models(api_key: str) -> list[str]:
    state = _get_ai_state()
    cached = state["catalogs"].get("gemini")
    if cached and (time.time() - cached["ts"] < 1800) and cached["models"]:
        return cached["models"]

    discovered: list[str] = []
    try:
        resp = requests.get(
            f"https://generativelanguage.googleapis.com/v1beta/models?key={api_key}&pageSize=100",
            timeout=8,
        )
        if resp.ok:
            for item in resp.json().get("models", []):
                name = str(item.get("name", "")).replace("models/", "").strip()
                methods = item.get("supportedGenerationMethods", [])
                lower = name.lower()
                if not lower.startswith("gemini-"):
                    continue
                if re.search(
                    r"embedding|imagen|veo|tts|audio|live|native-audio|robotics|computer-use|image-generation|image-preview|aqa|bisection|deep-research",
                    lower,
                ):
                    continue
                if methods and "generateContent" not in methods:
                    continue
                discovered.append(name)
    except Exception:
        pass

    ranked = sorted(set(discovered), key=_score_gemini_model, reverse=True)
    if ranked:
        state["catalogs"]["gemini"] = {"models": ranked, "ts": time.time()}
    return ranked


def _score_openai_model(model_id: str) -> int:
    lower = model_id.lower()
    table = {
        "gpt-4.1-mini": 500,
        "gpt-4o-mini": 480,
        "gpt-5-mini": 470,
        "gpt-4.1": 450,
        "gpt-4o": 430,
        "gpt-5": 420,
    }
    score = table.get(lower, 350 if lower.startswith(("gpt-5", "gpt-4.1", "gpt-4o")) else 250)
    if "mini" in lower:
        score += 15
    if re.search(r"\d{4}-\d{2}-\d{2}", lower):
        score -= 25
    if "preview" in lower:
        score -= 20
    return score


def _discover_openai_models(api_key: str) -> list[str]:
    state = _get_ai_state()
    cached = state["catalogs"].get("openai")
    if cached and (time.time() - cached["ts"] < 1800) and cached["models"]:
        return cached["models"]

    discovered: list[str] = []
    try:
        resp = requests.get(
            "https://api.openai.com/v1/models",
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=8,
        )
        if resp.ok:
            for item in resp.json().get("data", []):
                mid = str(item.get("id", "")).strip()
                lower = mid.lower()
                if not lower.startswith(("gpt-5", "gpt-4.1", "gpt-4o", "o4-mini", "o3-mini")):
                    continue
                if re.search(
                    r"realtime|audio|transcribe|tts|search|image|instruct|codex|embedding|moderation|whisper|dall-e|sora|pro",
                    lower,
                ):
                    continue
                discovered.append(mid)
    except Exception:
        pass

    ranked = sorted(set(discovered), key=_score_openai_model, reverse=True)
    if ranked:
        state["catalogs"]["openai"] = {"models": ranked, "ts": time.time()}
    return ranked


def _build_candidates(provider: str, override: str | None, discovered: list[str], fallbacks: list[str]) -> list[str]:
    state = _get_ai_state()
    ordered: list[str] = []
    for item in [override, state["last_working"].get(provider), *discovered, *fallbacks]:
        if item and item.strip() and item.strip() not in ordered:
            ordered.append(item.strip())
    available = [m for m in ordered if not _is_on_cooldown(provider, m)]
    return (available or ordered[:3])[:5]


def call_ai_structured_json(
    system_instruction: str,
    user_prompt: str,
    json_schema: dict[str, Any],
) -> tuple[str, dict[str, Any]]:
    gemini_key = get_secret("GEMINI_API_KEY")
    openai_key = get_secret("OPENAI_API_KEY")
    if not gemini_key and not openai_key:
        raise RuntimeError(
            "No AI API key configured. Add GEMINI_API_KEY and/or OPENAI_API_KEY in Streamlit Secrets or .env.local."
        )

    errors: list[str] = []
    state = _get_ai_state()

    # 1. Try Gemini dynamically
    if gemini_key:
        discovered = _discover_gemini_models(gemini_key)
        candidates = _build_candidates("gemini", get_secret("GEMINI_MODEL"), discovered, GEMINI_FALLBACK_MODELS)
        for model in candidates:
            try:
                resp = requests.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={gemini_key}",
                    json={
                        "systemInstruction": {"parts": [{"text": system_instruction}]},
                        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                        "generationConfig": {
                            "responseMimeType": "application/json",
                            "responseSchema": json_schema,
                        },
                    },
                    timeout=30,
                )
                if not resp.ok:
                    body = resp.text[:220]
                    errors.append(f"gemini/{model}: HTTP {resp.status_code} {body}")
                    if resp.status_code in (401, 403):
                        break
                    if resp.status_code == 404 or "no longer available" in body.lower():
                        _mark_cooldown("gemini", model, 6 * 3600)
                    else:
                        _mark_cooldown("gemini", model, 600)
                    continue

                data = resp.json()
                text = (
                    data.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                    .strip()
                )
                if not text:
                    errors.append(f"gemini/{model}: empty response")
                    continue
                parsed = json.loads(text)
                state["last_working"]["gemini"] = model
                return f"gemini:{model}", parsed
            except Exception as exc:
                errors.append(f"gemini/{model}: {str(exc)[:160]}")
                _mark_cooldown("gemini", model, 600)

    # 2. Automatic OpenAI Fallback
    if openai_key:
        discovered = _discover_openai_models(openai_key)
        candidates = _build_candidates("openai", get_secret("OPENAI_MODEL"), discovered, OPENAI_FALLBACK_MODELS)
        openai_schema = json.loads(json.dumps(json_schema))
        openai_schema["additionalProperties"] = False
        if "whiteBallNotes" in openai_schema.get("properties", {}):
            openai_schema["properties"]["whiteBallNotes"]["items"]["additionalProperties"] = False

        for model in candidates:
            try:
                resp = requests.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {openai_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model,
                        "messages": [
                            {"role": "system", "content": system_instruction},
                            {"role": "user", "content": user_prompt},
                        ],
                        "response_format": {
                            "type": "json_schema",
                            "json_schema": {
                                "name": "lottery_period_synthesis",
                                "strict": True,
                                "schema": openai_schema,
                            },
                        },
                    },
                    timeout=30,
                )
                if not resp.ok:
                    body = resp.text[:220]
                    errors.append(f"openai/{model}: HTTP {resp.status_code} {body}")
                    if resp.status_code in (401, 403) or "insufficient_quota" in body.lower():
                        break
                    if resp.status_code == 404 or "model_not_found" in body.lower():
                        _mark_cooldown("openai", model, 6 * 3600)
                    else:
                        _mark_cooldown("openai", model, 600)
                    continue

                text = (
                    resp.json()
                    .get("choices", [{}])[0]
                    .get("message", {})
                    .get("content", "")
                    .strip()
                )
                if not text:
                    errors.append(f"openai/{model}: empty response")
                    continue
                parsed = json.loads(text)
                state["last_working"]["openai"] = model
                return f"openai:{model}", parsed
            except Exception as exc:
                errors.append(f"openai/{model}: {str(exc)[:160]}")
                _mark_cooldown("openai", model, 600)

    raise RuntimeError("All available AI models failed. " + " | ".join(errors[-3:]))


# ---------------------------------------------------------------------------
# Database Loading & Official Feed Sync
# ---------------------------------------------------------------------------
def load_db() -> dict[str, Any]:
    if "lottery_db" in st.session_state:
        return st.session_state["lottery_db"]
    if DB_PATH.exists():
        with DB_PATH.open("r", encoding="utf-8") as f:
            db = json.load(f)
    else:
        now = datetime.now(timezone.utc).isoformat()
        db = {
            "version": 1,
            "lastWeeklyCronRun": None,
            "cronSchedule": "0 8 * * 0",
            "games": {
                "megamillions": {"draws": [], "jackpot": {"estimatedJackpot": "Unavailable", "cashValue": None, "nextDrawingDate": None, "updatedAt": now, "source": "megamillions.com"}, "lastSyncedAt": "", "totalFetched": 0, "lockedPeriodPicks": {}, "aiPeriodPicks": {}},
                "powerball": {"draws": [], "jackpot": {"estimatedJackpot": "Unavailable", "cashValue": None, "nextDrawingDate": None, "updatedAt": now, "source": "powerball.com"}, "lastSyncedAt": "", "totalFetched": 0, "lockedPeriodPicks": {}, "aiPeriodPicks": {}},
            },
        }
    st.session_state["lottery_db"] = db
    return db


def save_db_best_effort(db: dict[str, Any]) -> None:
    st.session_state["lottery_db"] = db
    try:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = DB_PATH.with_suffix(".tmp.json")
        with tmp.open("w", encoding="utf-8") as f:
            json.dump(db, f, indent=2)
        tmp.replace(DB_PATH)
    except Exception:
        # Read-only filesystem fallback (session state still persists)
        pass


def _dedup_sort(draws: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_date = {d["drawDate"]: d for d in draws}
    return sorted(by_date.values(), key=lambda x: x["drawDate"], reverse=True)


def sync_official_feeds(db: dict[str, Any]) -> tuple[int, int]:
    now_iso = datetime.now(timezone.utc).isoformat()
    added_mm = 0
    added_pb = 0

    try:
        r_mm = requests.get(OFFICIAL_ENDPOINTS["megamillions_draws"], timeout=10)
        if r_mm.ok:
            parsed = []
            for row in r_mm.json():
                d_str = str(row.get("draw_date", ""))[:10]
                if not re.match(r"^\d{4}-\d{2}-\d{2}$", d_str):
                    continue
                whites = [int(x) for x in str(row.get("winning_numbers", "")).split() if x.isdigit()]
                bonus_raw = str(row.get("mega_ball", ""))
                if len(whites) == 5 and bonus_raw.isdigit():
                    mult_raw = str(row.get("multiplier", ""))
                    parsed.append(
                        {
                            "drawDate": d_str,
                            "whiteBalls": sorted(whites),
                            "bonusBall": int(bonus_raw),
                            "multiplier": int(mult_raw) if mult_raw.isdigit() else None,
                        }
                    )
            existing = {d["drawDate"] for d in db["games"]["megamillions"]["draws"]}
            added_mm = sum(1 for d in parsed if d["drawDate"] not in existing)
            db["games"]["megamillions"]["draws"] = _dedup_sort(db["games"]["megamillions"]["draws"] + parsed)
            db["games"]["megamillions"]["lastSyncedAt"] = now_iso
            db["games"]["megamillions"]["totalFetched"] = len(db["games"]["megamillions"]["draws"])
    except Exception:
        pass

    try:
        r_pb = requests.get(OFFICIAL_ENDPOINTS["powerball_draws"], timeout=10)
        if r_pb.ok:
            parsed = []
            for row in r_pb.json():
                d_str = str(row.get("draw_date", ""))[:10]
                if not re.match(r"^\d{4}-\d{2}-\d{2}$", d_str):
                    continue
                nums = [int(x) for x in str(row.get("winning_numbers", "")).split() if x.isdigit()]
                if len(nums) >= 6:
                    mult_raw = str(row.get("multiplier", ""))
                    parsed.append(
                        {
                            "drawDate": d_str,
                            "whiteBalls": sorted(nums[:5]),
                            "bonusBall": nums[5],
                            "multiplier": int(mult_raw) if mult_raw.isdigit() else None,
                        }
                    )
            existing = {d["drawDate"] for d in db["games"]["powerball"]["draws"]}
            added_pb = sum(1 for d in parsed if d["drawDate"] not in existing)
            db["games"]["powerball"]["draws"] = _dedup_sort(db["games"]["powerball"]["draws"] + parsed)
            db["games"]["powerball"]["lastSyncedAt"] = now_iso
            db["games"]["powerball"]["totalFetched"] = len(db["games"]["powerball"]["draws"])
    except Exception:
        pass

    save_db_best_effort(db)
    return added_mm, added_pb


# ---------------------------------------------------------------------------
# Analytics Engine
# ---------------------------------------------------------------------------
def compute_next_draw_date(game_id: str, last_draw_date: str | None) -> str | None:
    if not last_draw_date:
        return None
    try:
        cursor = date.fromisoformat(last_draw_date)
    except ValueError:
        return None
    weekdays = GAME_CONFIGS[game_id]["weekdays"]
    for _ in range(7):
        cursor += timedelta(days=1)
        if cursor.weekday() in weekdays:
            return cursor.isoformat()
    return None


def compute_ball_stats(draws: list[dict[str, Any]], max_ball: int, balls_per_draw: int, is_bonus: bool) -> list[dict[str, Any]]:
    total = len(draws)
    counts = Counter()
    first_seen: dict[int, int] = {}
    last_date: dict[int, str | None] = {}
    indices: dict[int, list[int]] = defaultdict(list)

    for idx, draw in enumerate(draws):
        nums = [draw["bonusBall"]] if is_bonus else draw["whiteBalls"]
        for num in nums:
            if 1 <= num <= max_ball:
                counts[num] += 1
                indices[num].append(idx)
                if num not in first_seen:
                    first_seen[num] = idx
                    last_date[num] = draw["drawDate"]

    expected = (total * balls_per_draw) / max_ball if total > 0 else 0.0
    std_dev = math.sqrt(total * (balls_per_draw / max_ball) * (1 - balls_per_draw / max_ball)) if total > 0 else 1.0

    stats = []
    for num in range(1, max_ball + 1):
        c = counts[num]
        gap = first_seen.get(num, total)
        occ = indices[num]
        avg_gap = max_ball / balls_per_draw
        if len(occ) >= 2:
            avg_gap = sum(occ[i] - occ[i - 1] for i in range(1, len(occ))) / (len(occ) - 1)
        dev = c - expected
        z = dev / std_dev if std_dev > 0 else 0.0
        cls = "hot" if z >= 0.75 else ("cold" if z <= -0.75 else "neutral")
        stats.append(
            {
                "number": num,
                "count": c,
                "percentage": round((c / total) * 100, 2) if total > 0 else 0.0,
                "expectedCount": round(expected, 1),
                "deviation": round(dev, 1),
                "overdueGap": gap,
                "averageGap": round(avg_gap, 1),
                "overdueRatio": round(gap / avg_gap, 2) if avg_gap > 0 else 0.0,
                "lastSeenDate": last_date.get(num),
                "classification": cls,
            }
        )
    return stats


def compute_analytics(db: dict[str, Any], game_id: str, window: str) -> dict[str, Any]:
    cfg = GAME_CONFIGS[game_id]
    entry = db["games"][game_id]
    all_draws = entry["draws"]
    draws = all_draws[:50] if window == "50" else (all_draws[:200] if window == "200" else all_draws)
    total = len(draws)

    white_stats = compute_ball_stats(draws, cfg["whiteBallMax"], 5, is_bonus=False)
    bonus_stats = compute_ball_stats(draws, cfg["bonusBallMax"], 1, is_bonus=True)

    hot_white = sorted(white_stats, key=lambda x: (-x["count"], x["number"]))
    cold_white = sorted(white_stats, key=lambda x: (x["count"], x["number"]))
    overdue_white = sorted(white_stats, key=lambda x: (-x["overdueGap"], -x["overdueRatio"], x["number"]))
    hot_bonus = sorted(bonus_stats, key=lambda x: (-x["count"], x["number"]))
    overdue_bonus = sorted(bonus_stats, key=lambda x: (-x["overdueGap"], -x["overdueRatio"], x["number"]))

    # Co-occurrences
    pair_counts: Counter[tuple[int, int]] = Counter()
    triplet_counts: Counter[tuple[int, int, int]] = Counter()
    for d in draws:
        wb = sorted(d["whiteBalls"])
        for p in itertools.combinations(wb, 2):
            pair_counts[p] += 1
        for t in itertools.combinations(wb, 3):
            triplet_counts[t] += 1

    top_pairs = [
        {"Pair": f"{a:02d} – {b:02d}", "Count": cnt, "Rate %": round((cnt / total) * 100, 2) if total else 0.0, "nums": [a, b]}
        for (a, b), cnt in pair_counts.most_common(12)
    ]
    top_triplets = [
        {"Triplet": f"{a:02d} – {b:02d} – {c:02d}", "Count": cnt, "Rate %": round((cnt / total) * 100, 2) if total else 0.0, "nums": [a, b, c]}
        for (a, b, c), cnt in triplet_counts.most_common(8)
    ]

    # Positional stats
    pos_stats = []
    for pos in range(5):
        vals = sorted(d["whiteBalls"][pos] for d in draws if len(d["whiteBalls"]) == 5)
        if vals:
            median = vals[len(vals) // 2]
            mean = round(sum(vals) / len(vals), 1)
            top3 = [n for n, _ in Counter(vals).most_common(3)]
            pos_stats.append({"Position": f"Slot {pos + 1}", "Min": vals[0], "Median": median, "Mean": mean, "Max": vals[-1], "Top Numbers": ", ".join(f"{x:02d}" for x in top3), "median_val": median})

    # Markov transitions conditioned on latest draw
    markov_scores: Counter[int] = Counter()
    if len(draws) >= 2:
        latest_set = set(draws[0]["whiteBalls"])
        for i in range(1, len(draws)):
            prev_balls = set(draws[i]["whiteBalls"])
            next_balls = draws[i - 1]["whiteBalls"]
            overlap = latest_set.intersection(prev_balls)
            if overlap:
                weight = len(overlap)
                for nb in next_balls:
                    markov_scores[nb] += weight
    top_markov = [
        {"Ball": f"{n:02d}", "number": n, "Transition Score": sc}
        for n, sc in markov_scores.most_common(10)
    ]

    # Sum & Odd/Even
    sums = [sum(d["whiteBalls"]) for d in draws]
    parity_counts = Counter(f"{sum(1 for x in d['whiteBalls'] if x % 2 == 1)} Odd / {sum(1 for x in d['whiteBalls'] if x % 2 == 0)} Even" for d in draws)

    last_draw = all_draws[0] if all_draws else None
    next_draw = compute_next_draw_date(game_id, last_draw["drawDate"] if last_draw else None)

    return {
        "draws": draws,
        "totalStored": len(all_draws),
        "totalAnalyzed": total,
        "lastDraw": last_draw,
        "nextDraw": next_draw,
        "jackpot": entry.get("jackpot", {}),
        "lastSyncedAt": entry.get("lastSyncedAt", ""),
        "whiteStats": white_stats,
        "bonusStats": bonus_stats,
        "hotWhite": hot_white,
        "coldWhite": cold_white,
        "overdueWhite": overdue_white,
        "hotBonus": hot_bonus,
        "overdueBonus": overdue_bonus,
        "topPairs": top_pairs,
        "topTriplets": top_triplets,
        "posStats": pos_stats,
        "topMarkov": top_markov,
        "sums": sums,
        "parityCounts": parity_counts,
        "periodKey": last_draw["drawDate"] if last_draw else "initial",
    }


def get_or_create_deterministic_pick(db: dict[str, Any], game_id: str, analytics: dict[str, Any]) -> dict[str, Any]:
    entry = db["games"][game_id]
    picks = entry.setdefault("lockedPeriodPicks", {})
    period_key = analytics["periodKey"]
    if period_key in picks:
        return picks[period_key]

    markov_map = {m["number"]: m["Transition Score"] for m in analytics["topMarkov"]}
    max_count = max((s["count"] for s in analytics["whiteStats"]), default=1) or 1
    max_ratio = max((s["overdueRatio"] for s in analytics["whiteStats"]), default=1.0) or 1.0
    max_markov = max(markov_map.values(), default=1) or 1

    scored = []
    for s in analytics["whiteStats"]:
        freq_norm = s["count"] / max_count
        overdue_norm = min(1.5, s["overdueRatio"]) / max(1.0, max_ratio)
        markov_norm = markov_map.get(s["number"], 0) / max_markov
        composite = round((0.42 * freq_norm + 0.35 * overdue_norm + 0.23 * markov_norm) * 100, 1)
        scored.append((composite, s))
    scored.sort(key=lambda x: (-x[0], x[1]["number"]))
    chosen_white = sorted(s["number"] for _, s in scored[:5])

    max_b_count = max((s["count"] for s in analytics["bonusStats"]), default=1) or 1
    b_scored = [
        (round((0.5 * (s["count"] / max_b_count) + 0.5 * min(1.5, s["overdueRatio"]) / 1.5) * 100, 1), s)
        for s in analytics["bonusStats"]
    ]
    b_scored.sort(key=lambda x: (-x[0], x[1]["number"]))
    chosen_bonus = b_scored[0][1]["number"]

    odd_c = sum(1 for n in chosen_white if n % 2 == 1)
    pick = {
        "periodKey": period_key,
        "whiteBalls": chosen_white,
        "bonusBall": chosen_bonus,
        "sum": sum(chosen_white),
        "oddCount": odd_c,
        "evenCount": 5 - odd_c,
        "drawsAnalyzed": analytics["totalAnalyzed"],
        "empiricalAlignmentScore": round(sum(c for c, _ in scored[:5]) / 5, 1),
        "generatedAt": datetime.now(timezone.utc).isoformat(),
    }
    picks[period_key] = pick
    save_db_best_effort(db)
    return pick


def run_ai_period_synthesis(db: dict[str, Any], game_id: str, window: str, analytics: dict[str, Any]) -> dict[str, Any]:
    cfg = GAME_CONFIGS[game_id]
    entry = db["games"][game_id]
    ai_picks = entry.setdefault("aiPeriodPicks", {})
    storage_key = f"{analytics['periodKey']}:{window}"
    if storage_key in ai_picks:
        return ai_picks[storage_key]

    dossier = {
        "game": cfg["name"],
        "period": PERIOD_LABELS[window],
        "drawsAnalyzed": analytics["totalAnalyzed"],
        "validRanges": {
            "whiteBalls": f"5 unique ascending integers 1..{cfg['whiteBallMax']}",
            "bonusBall": f"1 integer 1..{cfg['bonusBallMax']}",
        },
        "topHotWhite": [{"n": s["number"], "count": s["count"], "gap": s["overdueGap"]} for s in analytics["hotWhite"][:10]],
        "topOverdueWhite": [{"n": s["number"], "gap": s["overdueGap"], "ratio": s["overdueRatio"]} for s in analytics["overdueWhite"][:10]],
        "topHotBonus": [{"n": s["number"], "count": s["count"], "gap": s["overdueGap"]} for s in analytics["hotBonus"][:6]],
        "topOverdueBonus": [{"n": s["number"], "gap": s["overdueGap"], "ratio": s["overdueRatio"]} for s in analytics["overdueBonus"][:6]],
        "topPairs": [p["nums"] for p in analytics["topPairs"][:6]],
        "positionalMedians": [p["median_val"] for p in analytics["posStats"]],
        "markovTop": [m["number"] for m in analytics["topMarkov"][:8]],
    }

    system_instruction = (
        "You are a quantitative statistician analyzing historical US lottery draws for educational exploration. "
        "Synthesize EXACTLY ONE combination of 5 unique sorted white balls and 1 bonus ball representing the empirical "
        "convergence of the provided period dossier. Never claim this improves real winning odds. Keep headline < 12 words, "
        "methodologySummary to 2 concise sentences, and each ball rationale < 14 words."
    )
    user_prompt = f"Analyze this {cfg['name']} statistical dossier for {PERIOD_LABELS[window]} and return one 5+1 set:\n{json.dumps(dossier)}"

    schema = {
        "type": "object",
        "properties": {
            "whiteBalls": {"type": "array", "items": {"type": "integer"}},
            "bonusBall": {"type": "integer"},
            "headline": {"type": "string"},
            "methodologySummary": {"type": "string"},
            "whiteBallNotes": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"number": {"type": "integer"}, "rationale": {"type": "string"}},
                    "required": ["number", "rationale"],
                },
            },
            "bonusBallRationale": {"type": "string"},
        },
        "required": ["whiteBalls", "bonusBall", "headline", "methodologySummary", "whiteBallNotes", "bonusBallRationale"],
    }

    resolved_model, parsed = call_ai_structured_json(system_instruction, user_prompt, schema)

    whites = sorted({int(round(n)) for n in parsed.get("whiteBalls", []) if 1 <= int(round(n)) <= cfg["whiteBallMax"]})
    bonus = int(round(parsed.get("bonusBall", 0)))
    if len(whites) != 5 or not (1 <= bonus <= cfg["bonusBallMax"]):
        raise RuntimeError(f"AI returned invalid ball range for {cfg['name']}. Please try again.")

    white_map = {s["number"]: s for s in analytics["whiteStats"]}
    bonus_map = {s["number"]: s for s in analytics["bonusStats"]}
    note_map = {int(item["number"]): str(item["rationale"]).strip() for item in parsed.get("whiteBallNotes", []) if "number" in item}

    per_ball = [
        {
            "Ball": f"{n:02d}",
            "Type": "White",
            "Appearances": white_map.get(n, {}).get("count", 0),
            "Current Gap": f"{white_map.get(n, {}).get('overdueGap', 0)} draws",
            "Period Statistical Basis": note_map.get(n, "Empirical frequency & gap alignment"),
        }
        for n in whites
    ]
    per_ball.append(
        {
            "Ball": f"{bonus:02d}",
            "Type": cfg["bonusName"],
            "Appearances": bonus_map.get(bonus, {}).get("count", 0),
            "Current Gap": f"{bonus_map.get(bonus, {}).get('overdueGap', 0)} draws",
            "Period Statistical Basis": str(parsed.get("bonusBallRationale", "")).strip() or "Bonus frequency & gap alignment",
        }
    )

    odd_c = sum(1 for n in whites if n % 2 == 1)
    result = {
        "gameId": game_id,
        "window": window,
        "periodLabel": PERIOD_LABELS[window],
        "drawsAnalyzed": analytics["totalAnalyzed"],
        "whiteBalls": whites,
        "bonusBall": bonus,
        "sum": sum(whites),
        "oddCount": odd_c,
        "evenCount": 5 - odd_c,
        "headline": str(parsed.get("headline", "Empirical Period Synthesis")).strip(),
        "methodologySummary": str(parsed.get("methodologySummary", "")).strip(),
        "perBallNotes": per_ball,
        "model": resolved_model,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
    }
    ai_picks[storage_key] = result
    save_db_best_effort(db)
    return result


# ---------------------------------------------------------------------------
# UI Rendering
# ---------------------------------------------------------------------------
def render_game_section(db: dict[str, Any], game_id: str) -> None:
    cfg = GAME_CONFIGS[game_id]
    accent = cfg["accent"]
    ball_cls = cfg["ballClass"]

    header_col, win_col = st.columns([3, 1.3])
    with header_col:
        st.subheader(cfg["name"])
        st.caption(f"{cfg['drawDays']}  ·  Jackpot odds {cfg['jackpotOdds']}")
    with win_col:
        window = st.segmented_control(
            "Lookback Window",
            options=["all", "200", "50"],
            format_func=lambda w: {"all": "All Draws", "200": "Last 200", "50": "Last 50"}[w],
            default="all",
            key=f"win_{game_id}",
            label_visibility="collapsed",
        ) or "all"

    analytics = compute_analytics(db, game_id, window)

    # 5 Summary Cards
    c1, c2, c3, c4, c5 = st.columns(5)
    last = analytics["lastDraw"]
    with c1:
        balls_html = render_balls_html(last["whiteBalls"], last["bonusBall"], ball_cls, "sm") if last else "<div class='dm-sub'>No draws</div>"
        st.markdown(
            f"<div class='dm-card'><div class='dm-label'>Last Drawing Date</div>"
            f"<div class='dm-value'>{last['drawDate'] if last else '—'}</div>{balls_html}</div>",
            unsafe_allow_html=True,
        )
    with c2:
        st.markdown(
            f"<div class='dm-card'><div class='dm-label'>Next Drawing Date</div>"
            f"<div class='dm-value'>{analytics['nextDraw'] or '—'}</div>"
            f"<div class='dm-sub'>{cfg['drawDays'].split('·')[-1].strip()}</div></div>",
            unsafe_allow_html=True,
        )
    with c3:
        jp = analytics["jackpot"]
        cash = f"Cash option {jp['cashValue']}" if jp.get("cashValue") else f"Source: {jp.get('source', 'official')}"
        st.markdown(
            f"<div class='dm-card'><div class='dm-label'>Current Estimated Jackpot</div>"
            f"<div class='dm-value' style='color:{accent}'>{jp.get('estimatedJackpot', 'Unavailable')}</div>"
            f"<div class='dm-sub'>{cash}</div></div>",
            unsafe_allow_html=True,
        )
    with c4:
        ow = analytics["overdueWhite"][0] if analytics["overdueWhite"] else None
        ob = analytics["overdueBonus"][0] if analytics["overdueBonus"] else None
        st.markdown(
            f"<div class='dm-card'><div class='dm-label'>Most Overdue Number</div>"
            f"<div class='dm-value'>#{ow['number']:02d} ({ow['overdueGap']} draws)</div>"
            f"<div class='dm-sub'>{cfg['bonusName']}: #{ob['number']:02d} ({ob['overdueGap']} draws)</div></div>"
            if ow and ob else "<div class='dm-card'>—</div>",
            unsafe_allow_html=True,
        )
    with c5:
        hw = analytics["hotWhite"][0] if analytics["hotWhite"] else None
        hb = analytics["hotBonus"][0] if analytics["hotBonus"] else None
        st.markdown(
            f"<div class='dm-card'><div class='dm-label'>Most Frequent Number</div>"
            f"<div class='dm-value'>#{hw['number']:02d} ({hw['count']}x · {hw['percentage']:.1f}%)</div>"
            f"<div class='dm-sub'>{cfg['bonusName']}: #{hb['number']:02d} ({hb['count']}x)</div></div>"
            if hw and hb else "<div class='dm-card'>—</div>",
            unsafe_allow_html=True,
        )

    st.markdown("<div style='height:14px'></div>", unsafe_allow_html=True)

    # Generators Row: Deterministic Period Lock + AI Period Synthesis
    gen_col, ai_col = st.columns(2)
    with gen_col:
        with st.container(border=True):
            st.markdown("#### Current Draw Period Selection")
            st.caption("Deterministic single combination locked for the current draw period across frequency, gap ratio, and Markov signals.")
            existing_pick = db["games"][game_id].get("lockedPeriodPicks", {}).get(analytics["periodKey"])
            if st.button(
                f"Generate {cfg['name']}" if not existing_pick else f"{cfg['name']} Locked for Period",
                key=f"gen_{game_id}",
                disabled=bool(existing_pick),
                type="primary",
            ):
                existing_pick = get_or_create_deterministic_pick(db, game_id, analytics)
                st.rerun()
            if existing_pick:
                st.markdown(
                    render_balls_html(existing_pick["whiteBalls"], existing_pick["bonusBall"], ball_cls, "lg"),
                    unsafe_allow_html=True,
                )
                st.caption(
                    f"Sum {existing_pick['sum']} · {existing_pick['oddCount']}O / {existing_pick['evenCount']}E · "
                    f"Alignment {existing_pick.get('empiricalAlignmentScore', '—')}/100 · Target draw {analytics['nextDraw'] or 'next'}"
                )

    with ai_col:
        with st.container(border=True):
            st.markdown("#### AI Period Statistical Synthesis")
            st.caption(
                f"Dynamically selects the best available Gemini model (with automatic OpenAI failover) to lock one {PERIOD_LABELS[window]} set."
            )
            storage_key = f"{analytics['periodKey']}:{window}"
            existing_ai = db["games"][game_id].get("aiPeriodPicks", {}).get(storage_key)
            if st.button(
                f"Synthesize {PERIOD_LABELS[window]} with AI" if not existing_ai else f"{PERIOD_LABELS[window]} AI Locked",
                key=f"ai_{game_id}_{window}",
                disabled=bool(existing_ai),
            ):
                with st.spinner("Discovering optimal AI model & synthesizing period dossier..."):
                    try:
                        existing_ai = run_ai_period_synthesis(db, game_id, window, analytics)
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))

            if existing_ai:
                st.markdown(
                    f"**{existing_ai['headline']}**  `{existing_ai.get('model', 'ai')}`"
                )
                st.markdown(
                    render_balls_html(existing_ai["whiteBalls"], existing_ai["bonusBall"], ball_cls, "lg"),
                    unsafe_allow_html=True,
                )
                st.write(existing_ai["methodologySummary"])
                if existing_ai.get("perBallNotes"):
                    st.dataframe(pd.DataFrame(existing_ai["perBallNotes"]), hide_index=True, use_container_width=True)

    # Deep Analytics Tabs
    t_freq, t_over, t_co, t_pat = st.tabs(["Frequency Chart", "Overdue Gaps", "Pairs & Triplets", "Positional & Markov"])

    with t_freq:
        pool = st.radio(
            "Ball Pool",
            ["white", "bonus"],
            format_func=lambda p: f"White Balls (1–{cfg['whiteBallMax']})" if p == "white" else f"{cfg['bonusName']} (1–{cfg['bonusBallMax']})",
            horizontal=True,
            key=f"pool_freq_{game_id}",
            label_visibility="collapsed",
        )
        stats_df = pd.DataFrame(analytics["whiteStats"] if pool == "white" else analytics["bonusStats"])
        expected = stats_df["expectedCount"].iloc[0] if not stats_df.empty else 0
        colors = [accent if c == "hot" else ("#334155" if c == "cold" else "#475569") for c in stats_df["classification"]]
        fig = go.Figure(
            data=[
                go.Bar(
                    x=stats_df["number"],
                    y=stats_df["count"],
                    marker_color=colors,
                    hovertemplate="Ball #%{x}<br>Appearances: %{y}<extra></extra>",
                )
            ]
        )
        fig.add_hline(y=expected, line_dash="dash", line_color="#94A3B8", annotation_text=f"Expected Mean ({expected})")
        fig.update_layout(
            template="plotly_dark",
            paper_bgcolor="#0D131F",
            plot_bgcolor="#0D131F",
            height=300,
            margin=dict(l=20, r=20, t=20, b=30),
            xaxis_title="Ball Number",
            yaxis_title="Appearances",
        )
        st.plotly_chart(fig, use_container_width=True)

    with t_over:
        over_df = pd.DataFrame(analytics["overdueWhite"][:15])
        fig_o = go.Figure(
            data=[
                go.Bar(
                    x=[f"#{n:02d}" for n in over_df["number"]],
                    y=over_df["overdueGap"],
                    marker_color=accent,
                    text=over_df["overdueGap"],
                    textposition="outside",
                )
            ]
        )
        fig_o.update_layout(
            template="plotly_dark",
            paper_bgcolor="#0D131F",
            plot_bgcolor="#0D131F",
            height=300,
            margin=dict(l=20, r=20, t=25, b=30),
            xaxis_title="White Ball",
            yaxis_title="Draws Since Last Seen",
        )
        st.plotly_chart(fig_o, use_container_width=True)

    with t_co:
        p_col, tr_col = st.columns(2)
        with p_col:
            st.markdown("**Top Co-Occurring Pairs**")
            st.dataframe(
                pd.DataFrame([{k: v for k, v in r.items() if k != "nums"} for r in analytics["topPairs"]]),
                hide_index=True,
                use_container_width=True,
            )
        with tr_col:
            st.markdown("**Top Co-Occurring Triplets**")
            st.dataframe(
                pd.DataFrame([{k: v for k, v in r.items() if k != "nums"} for r in analytics["topTriplets"]]),
                hide_index=True,
                use_container_width=True,
            )

    with t_pat:
        pos_col, mk_col = st.columns(2)
        with pos_col:
            st.markdown("**Sorted Positional Distribution**")
            st.dataframe(
                pd.DataFrame([{k: v for k, v in r.items() if k != "median_val"} for r in analytics["posStats"]]),
                hide_index=True,
                use_container_width=True,
            )
        with mk_col:
            st.markdown("**Markov Transition Candidates (Conditioned on Latest Draw)**")
            st.dataframe(
                pd.DataFrame([{"Ball": r["Ball"], "Transition Score": r["Transition Score"]} for r in analytics["topMarkov"]]),
                hide_index=True,
                use_container_width=True,
            )


def render_archive(db: dict[str, Any]) -> None:
    st.subheader("Historical Draw Archive")
    f1, f2, f3 = st.columns([1.2, 2, 1])
    with f1:
        game_id = st.segmented_control(
            "Game",
            options=["megamillions", "powerball"],
            format_func=lambda g: GAME_CONFIGS[g]["name"],
            default="megamillions",
            key="archive_game",
            label_visibility="collapsed",
        ) or "megamillions"
    with f2:
        query = st.text_input("Filter by date (YYYY-MM) or ball number (e.g. 19)", label_visibility="collapsed", placeholder="Filter by date (2026-11) or ball number (19)").strip()

    draws = db["games"][game_id]["draws"]
    if query:
        if query.isdigit() and len(query) <= 2:
            q_num = int(query)
            draws = [d for d in draws if q_num in d["whiteBalls"] or d["bonusBall"] == q_num]
        else:
            draws = [d for d in draws if query in d["drawDate"]]

    rows = [
        {
            "Draw Date": d["drawDate"],
            "White Balls": " ".join(f"{n:02d}" for n in d["whiteBalls"]),
            GAME_CONFIGS[game_id]["bonusName"]: f"{d['bonusBall']:02d}",
            "Sum": sum(d["whiteBalls"]),
            "Odd / Even": f"{sum(1 for n in d['whiteBalls'] if n % 2 == 1)}O / {sum(1 for n in d['whiteBalls'] if n % 2 == 0)}E",
            "Multiplier": f"{d['multiplier']}x" if d.get("multiplier") else "—",
        }
        for d in draws[:200]
    ]
    df = pd.DataFrame(rows)
    with f3:
        st.download_button(
            "Download CSV",
            data=df.to_csv(index=False),
            file_name=f"{game_id}-draws.csv",
            mime="text/csv",
            use_container_width=True,
        )
    st.caption(f"Showing {len(rows):,} of {len(draws):,} matching official records")
    st.dataframe(df, hide_index=True, use_container_width=True, height=380)


# ---------------------------------------------------------------------------
# Main App Layout
# ---------------------------------------------------------------------------
db = load_db()
total_draws = len(db["games"]["megamillions"]["draws"]) + len(db["games"]["powerball"]["draws"])

top_l, top_r = st.columns([4, 1.2])
with top_l:
    st.title("DrawMetrics")
    st.caption(
        f"Historical Lottery Analytics & Weighted Generator · {total_draws:,} official Mega Millions & Powerball draws indexed"
    )
with top_r:
    if st.button("🔄 Sync Latest Draws", use_container_width=True):
        with st.spinner("Syncing official NY Open Data feeds..."):
            add_mm, add_pb = sync_official_feeds(db)
            total_add = add_mm + add_pb
            if total_add > 0:
                st.success(f"Added {total_add} new draw(s)!")
            else:
                st.info("Database is up to date.")

main_tabs = st.tabs(["Mega Millions", "Powerball", "Draw Archive"])
with main_tabs[0]:
    render_game_section(db, "megamillions")
with main_tabs[1]:
    render_game_section(db, "powerball")
with main_tabs[2]:
    render_archive(db)

st.divider()
st.caption(
    "For educational and entertainment purposes only. Lottery drawings are independent random events with uniform mathematical odds. Data: NY State Open Data (SODA API)."
)
