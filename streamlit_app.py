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
        "drawsPerWeek": 2,
        "drawDays": "Tuesday & Friday · 11:00 PM ET (2 draws/wk)",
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
        "drawsPerWeek": 3,
        "drawDays": "Monday, Wednesday & Saturday · 10:59 PM ET (3 draws/wk)",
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

    # Do NOT auto-lock the next draw on sync so the Generate button resets cleanly for each new draw.
    save_db_best_effort(db)
    return added_mm, added_pb


# ---------------------------------------------------------------------------
# Analytics Engine
# ---------------------------------------------------------------------------
def compute_next_draw_date(
    game_id: str, last_draw_date: str | None, anchor_to_today: bool = True
) -> str | None:
    weekdays = GAME_CONFIGS[game_id]["weekdays"]
    today_date = date.today()
    start_date: date | None = None

    if last_draw_date:
        try:
            next_after_last = date.fromisoformat(last_draw_date) + timedelta(days=1)
            start_date = max(next_after_last, today_date) if anchor_to_today else next_after_last
        except ValueError:
            start_date = today_date if anchor_to_today else None
    elif anchor_to_today:
        start_date = today_date

    if start_date is None:
        return None
    cursor = start_date
    for _ in range(7):
        if cursor.weekday() in weekdays:
            return cursor.isoformat()
        cursor += timedelta(days=1)
    return None


def find_locked_pick_for_draw(entry: dict[str, Any], target_draw_key: str) -> dict[str, Any] | None:
    picks = entry.get("lockedPeriodPicks", {})
    if target_draw_key in picks:
        return picks[target_draw_key]
    for pk in picks.values():
        if pk.get("nextDrawDate") == target_draw_key:
            return pk
    return None


def evaluate_draw_accuracy(
    game_id: str, predicted_white: list[int], predicted_bonus: int, actual_draw: dict[str, Any]
) -> dict[str, Any]:
    cfg = GAME_CONFIGS[game_id]
    actual_set = set(actual_draw["whiteBalls"])
    matched_whites = sorted(n for n in predicted_white if n in actual_set)
    matched_white_count = len(matched_whites)
    matched_bonus = predicted_bonus == actual_draw["bonusBall"]
    near_miss = sum(
        1 for b in predicted_white if b not in actual_set and ((b - 1) in actual_set or (b + 1) in actual_set)
    )
    pred_sum = sum(predicted_white)
    act_sum = sum(actual_draw["whiteBalls"])
    pred_odd = sum(1 for n in predicted_white if n % 2 == 1)
    act_odd = sum(1 for n in actual_draw["whiteBalls"] if n % 2 == 1)
    low_mid = cfg["whiteBallMax"] // 2
    high_low_match = sum(1 for n in predicted_white if n <= low_mid) == sum(
        1 for n in actual_draw["whiteBalls"] if n <= low_mid
    )
    ball_acc_pct = round(((matched_white_count + (1 if matched_bonus else 0)) / 6.0) * 100.0, 1)
    return {
        "matchedWhiteBalls": matched_whites,
        "matchedWhiteCount": matched_white_count,
        "matchedBonus": matched_bonus,
        "nearMissWhiteCount": near_miss,
        "sumError": abs(pred_sum - act_sum),
        "parityMatch": pred_odd == act_odd,
        "highLowMatch": high_low_match,
        "ballAccuracyPct": ball_acc_pct,
    }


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
        "periodKey": next_draw or (last_draw["drawDate"] if last_draw else "initial"),
    }


def _minmax_norm(vals: list[float]) -> list[float]:
    if not vals:
        return []
    lo, hi = min(vals), max(vals)
    if hi - lo <= 1e-9:
        return [0.5] * len(vals)
    return [(v - lo) / (hi - lo) for v in vals]


def compute_pattern_recognition(draws: list[dict[str, Any]], max_white: int, max_bonus: int) -> dict[str, Any]:
    total = max(len(draws), 1)
    half_life = 18
    decay = 0.5 ** (1.0 / half_life)
    low_mid = max_white // 2

    white_ewma = [0.0] * (max_white + 1)
    bonus_ewma = [0.0] * (max_bonus + 1)
    delta_counts: Counter[int] = Counter()
    high_low_counts: Counter[int] = Counter()
    decade_counts: Counter[int] = Counter()
    bonus_trans: dict[int, Counter[int]] = defaultdict(Counter)
    bonus_src_totals: Counter[int] = Counter()

    consec_draws = 0
    repeat_draws = 0
    last_digit_sum = 0
    total_deltas = 0

    for i, d in enumerate(draws):
        w = decay ** i
        wb = sorted(n for n in d["whiteBalls"] if 1 <= n <= max_white)
        bb = d["bonusBall"]
        for n in wb:
            white_ewma[n] += w
        if 1 <= bb <= max_bonus:
            bonus_ewma[bb] += w

        if len(wb) == 5:
            has_consec = False
            for j in range(4):
                delta = wb[j + 1] - wb[j]
                delta_counts[delta] += 1
                total_deltas += 1
                if delta == 1:
                    has_consec = True
            if has_consec:
                consec_draws += 1
            high_low_counts[sum(1 for n in wb if n <= low_mid)] += 1
            decade_counts[len({(n - 1) // 10 for n in wb})] += 1
            last_digit_sum += len({n % 10 for n in wb})

        if i < len(draws) - 1:
            prev_d = draws[i + 1]
            if set(wb).intersection(prev_d["whiteBalls"]):
                repeat_draws += 1
            pb = prev_d["bonusBall"]
            if 1 <= pb <= max_bonus and 1 <= bb <= max_bonus:
                bonus_src_totals[pb] += 1
                bonus_trans[pb][bb] += 1

    bonus_markov_raw = [0.0] * (max_bonus + 1)
    if len(draws) >= 2:
        latest_b = draws[0]["bonusBall"]
        tot_b = bonus_src_totals.get(latest_b, 0)
        if tot_b > 0:
            for cand, cnt in bonus_trans[latest_b].items():
                bonus_markov_raw[cand] = cnt / tot_b
    bm_sum = sum(bonus_markov_raw)
    bonus_markov = [(v / bm_sum) * max_bonus if bm_sum > 0 else 1.0 for v in bonus_markov_raw]

    delta_denom = max(total_deltas, 1)
    delta_density = {k: v / delta_denom for k, v in delta_counts.items()}
    max_delta_density = max(delta_density.values(), default=0.001)
    high_low_prob = {low: high_low_counts.get(low, 0) / total for low in range(6)}
    decade_prob = {dec: decade_counts.get(dec, 0) / total for dec in range(1, 6)}

    modal_low = max(range(6), key=lambda k: high_low_counts.get(k, 0))
    modal_dec = max(range(1, 6), key=lambda k: decade_counts.get(k, 0))
    top_deltas = [{"delta": d, "count": c, "pct": round((c / delta_denom) * 100, 1)} for d, c in delta_counts.most_common(6)]

    return {
        "whiteEwma": white_ewma,
        "bonusEwma": bonus_ewma,
        "bonusMarkov": bonus_markov,
        "deltaDensity": delta_density,
        "maxDeltaDensity": max_delta_density,
        "highLowProb": high_low_prob,
        "decadeProb": decade_prob,
        "topDeltas": top_deltas,
        "modalHighLow": f"{modal_low} Low / {5 - modal_low} High",
        "modalDecades": modal_dec,
        "consecutiveRate": round((consec_draws / total) * 100, 1),
        "repeatRate": round((repeat_draws / max(len(draws) - 1, 1)) * 100, 1),
        "avgLastDigits": round(last_digit_sum / total, 2),
    }


def compute_deterministic_pick_from_draws(
    game_id: str, all_draws: list[dict[str, Any]], target_draw_date: str | None
) -> dict[str, Any]:
    """Computes ONE deterministic optimal set from strictly the provided prior draws."""
    cfg = GAME_CONFIGS[game_id]
    w_all = compute_ball_stats(all_draws, cfg["whiteBallMax"], 5, is_bonus=False)
    b_all = compute_ball_stats(all_draws, cfg["bonusBallMax"], 1, is_bonus=True)
    recent_stats = compute_ball_stats(all_draws[:200], cfg["whiteBallMax"], 5, is_bonus=False)
    recent_bonus = compute_ball_stats(all_draws[:200], cfg["bonusBallMax"], 1, is_bonus=True)
    pattern = compute_pattern_recognition(all_draws, cfg["whiteBallMax"], cfg["bonusBallMax"])

    # Positional medians & Markov transitions from strictly all_draws
    pos_buckets: list[list[int]] = [[] for _ in range(5)]
    markov_trans: dict[int, Counter[int]] = defaultdict(Counter)
    markov_src: Counter[int] = Counter()
    for idx, d in enumerate(all_draws):
        wb = sorted(n for n in d["whiteBalls"] if 1 <= n <= cfg["whiteBallMax"])
        if len(wb) == 5:
            for p in range(5):
                pos_buckets[p].append(wb[p])
        if idx < len(all_draws) - 1:
            prev_wb = [n for n in all_draws[idx + 1]["whiteBalls"] if 1 <= n <= cfg["whiteBallMax"]]
            for prev_n in prev_wb:
                markov_src[prev_n] += 1
                for nxt_n in wb:
                    markov_trans[prev_n][nxt_n] += 1

    pos_medians = [
        float(pd.Series(b).median()) if b else float((p + 1) * cfg["whiteBallMax"] / 6)
        for p, b in enumerate(pos_buckets)
    ]
    mk_raw = [0.0] * (cfg["whiteBallMax"] + 1)
    if len(all_draws) >= 2:
        for prev_n in all_draws[0]["whiteBalls"]:
            tot = markov_src.get(prev_n, 0)
            if tot > 0:
                for cand, cnt in markov_trans[prev_n].items():
                    mk_raw[cand] += cnt / tot
    mk_sum = sum(mk_raw)
    mk_map = {
        n: (mk_raw[n] / mk_sum) * cfg["whiteBallMax"] if mk_sum > 0 else 1.0
        for n in range(1, cfg["whiteBallMax"] + 1)
    }

    # Co-occurrence maps across all previous draws
    pair_counts: Counter[tuple[int, int]] = Counter()
    triplet_counts: Counter[tuple[int, int, int]] = Counter()
    pair_degree: Counter[int] = Counter()
    for d in all_draws:
        wb = sorted(n for n in d["whiteBalls"] if 1 <= n <= cfg["whiteBallMax"])
        for a, b in itertools.combinations(wb, 2):
            pair_counts[(a, b)] += 1
            pair_degree[a] += 1
            pair_degree[b] += 1
        for t in itertools.combinations(wb, 3):
            triplet_counts[t] += 1

    markov_map = mk_map
    white_all = w_all
    all_freq_n = _minmax_norm([float(s["count"]) for s in white_all])
    rec_freq_n = _minmax_norm([float(s["count"]) for s in recent_stats])
    ewma_n = _minmax_norm([pattern["whiteEwma"][s["number"]] for s in white_all])
    overdue_n = _minmax_norm([min(float(s["overdueRatio"]), 3.0) for s in white_all])
    markov_n = _minmax_norm([float(markov_map.get(s["number"], 0)) for s in white_all])
    central_n = _minmax_norm([float(pair_degree.get(s["number"], 0)) for s in white_all])

    white_comp: dict[int, float] = {}
    scored_white = []
    for idx, s in enumerate(white_all):
        sc = (
            0.22 * all_freq_n[idx]
            + 0.16 * rec_freq_n[idx]
            + 0.16 * ewma_n[idx]
            + 0.18 * overdue_n[idx]
            + 0.17 * markov_n[idx]
            + 0.11 * central_n[idx]
        )
        white_comp[s["number"]] = sc
        scored_white.append((sc, s["number"]))
    scored_white.sort(key=lambda x: (-x[0], x[1]))

    # Zone-balanced top-18 candidate pool -> exhaustive C(18, 5) = 8,568 evaluation
    zone_size = math.ceil(cfg["whiteBallMax"] / 5)
    cand_set: set[int] = set()
    for z in range(5):
        z_min, z_max = z * zone_size + 1, min(cfg["whiteBallMax"], (z + 1) * zone_size)
        for _, num in [x for x in scored_white if z_min <= x[1] <= z_max][:3]:
            cand_set.add(num)
    for _, num in scored_white:
        if len(cand_set) >= 18:
            break
        cand_set.add(num)
    candidates = sorted(cand_set)

    exp_sum = (cfg["whiteBallMax"] + 1) * 2.5
    low_mid = cfg["whiteBallMax"] // 2
    max_pair = max(pair_counts.values(), default=1) or 1
    max_trip = max(triplet_counts.values(), default=1) or 1
    max_hl = max(pattern["highLowProb"].values(), default=0.01) or 0.01
    max_dec = max(pattern["decadeProb"].values(), default=0.01) or 0.01
    latest_set = set(all_draws[0]["whiteBalls"]) if all_draws else set()

    best_combo = candidates[:5]
    best_score = -1e9
    for combo in itertools.combinations(candidates, 5):
        ind_mean = sum(white_comp[n] for n in combo) / 5.0
        p_sum = sum(pair_counts.get(p, 0) for p in itertools.combinations(combo, 2))
        t_sum = sum(triplet_counts.get(t, 0) for t in itertools.combinations(combo, 3))
        co_score = 0.7 * (p_sum / (10 * max_pair)) + 0.3 * (t_sum / (10 * max_trip))

        consec_c = 0
        d_sum = 0.0
        for j in range(4):
            delta = combo[j + 1] - combo[j]
            if delta == 1:
                consec_c += 1
            d_sum += pattern["deltaDensity"].get(delta, 0.0) / pattern["maxDeltaDensity"]
        delta_score = d_sum / 4.0

        pos_err = sum(abs(combo[j] - pos_medians[j]) / cfg["whiteBallMax"] for j in range(5))
        pos_score = max(0.0, 1.0 - pos_err / 1.5)
        sum_score = max(0.0, 1.0 - abs(sum(combo) - exp_sum) / 85.0)
        odd_c = sum(1 for n in combo if n % 2 == 1)
        parity_score = 1.0 if odd_c in (2, 3) else (0.55 if odd_c in (1, 4) else 0.15)
        low_c = sum(1 for n in combo if n <= low_mid)
        hl_score = pattern["highLowProb"].get(low_c, 0.0) / max_hl
        dec_score = pattern["decadeProb"].get(len({(n - 1) // 10 for n in combo}), 0.0) / max_dec
        uniq_ld = len({n % 10 for n in combo})
        ld_score = 1.0 if uniq_ld >= 4 else (0.6 if uniq_ld == 3 else 0.2)
        rep_c = sum(1 for n in combo if n in latest_set)
        penalty = (0.12 if consec_c >= 2 else 0.0) + (0.10 if rep_c >= 3 else 0.0)

        tot = (
            0.34 * ind_mean
            + 0.12 * co_score
            + 0.12 * delta_score
            + 0.11 * pos_score
            + 0.09 * sum_score
            + 0.07 * parity_score
            + 0.06 * hl_score
            + 0.05 * dec_score
            + 0.04 * ld_score
            - penalty
        )
        if tot > best_score:
            best_score = tot
            best_combo = list(combo)

    # Bonus ball optimization (frequency + recent + EWMA + overdue + bonus Markov)
    b_all_n = _minmax_norm([float(s["count"]) for s in b_all])
    b_rec_n = _minmax_norm([float(s["count"]) for s in recent_bonus])
    b_ewma_n = _minmax_norm([pattern["bonusEwma"][s["number"]] for s in b_all])
    b_over_n = _minmax_norm([min(float(s["overdueRatio"]), 3.0) for s in b_all])
    b_mk_n = _minmax_norm([pattern["bonusMarkov"][s["number"]] for s in b_all])

    best_bonus = 1
    best_b_score = -1e9
    for idx, s in enumerate(b_all):
        bsc = 0.26 * b_all_n[idx] + 0.18 * b_rec_n[idx] + 0.18 * b_ewma_n[idx] + 0.20 * b_over_n[idx] + 0.18 * b_mk_n[idx]
        if bsc > best_b_score:
            best_b_score = bsc
            best_bonus = s["number"]

    odd_c = sum(1 for n in best_combo if n % 2 == 1)
    align_score = round(min(99.9, max(50.0, (0.75 * best_score + 0.25 * best_b_score) * 100.0)), 1)
    based_on = all_draws[0]["drawDate"] if all_draws else None
    key_val = target_draw_date or based_on or "initial"
    return {
        "periodKey": key_val,
        "basedOnDrawDate": based_on,
        "nextDrawDate": target_draw_date,
        "whiteBalls": best_combo,
        "bonusBall": best_bonus,
        "sum": sum(best_combo),
        "oddCount": odd_c,
        "evenCount": 5 - odd_c,
        "drawsAnalyzed": len(all_draws),
        "empiricalAlignmentScore": align_score,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
    }


def get_or_create_deterministic_pick(db: dict[str, Any], game_id: str, _analytics: dict[str, Any]) -> dict[str, Any]:
    """Computes ONE locked optimal set specifically for the upcoming draw (resets for the next draw)."""
    entry = db["games"][game_id]
    picks = entry.setdefault("lockedPeriodPicks", {})
    all_draws = entry["draws"]
    last_date = all_draws[0]["drawDate"] if all_draws else None
    target_draw = compute_next_draw_date(game_id, last_date)
    target_key = target_draw or last_date or "initial"

    existing = find_locked_pick_for_draw(entry, target_key)
    if existing:
        return existing

    pick = compute_deterministic_pick_from_draws(game_id, all_draws, target_draw)
    picks[target_key] = pick
    save_db_best_effort(db)
    return pick


def compute_next_draw_accuracy_for_draw(db: dict[str, Any], game_id: str, as_of_draw_date: str) -> dict[str, Any] | None:
    """Given any recorded draw date, generates the next draw using strictly prior draws and scores its accuracy."""
    entry = db["games"][game_id]
    draws = entry["draws"]
    idx = next((i for i, d in enumerate(draws) if d["drawDate"] == as_of_draw_date), -1)
    if idx == -1:
        return None
    prior_draws = draws[idx:]
    actual_next = draws[idx - 1] if idx > 0 else None
    target_date = actual_next["drawDate"] if actual_next else compute_next_draw_date(game_id, as_of_draw_date)
    locked = find_locked_pick_for_draw(entry, target_date) if target_date else None
    gen = locked if locked else compute_deterministic_pick_from_draws(game_id, prior_draws, target_date)
    acc = evaluate_draw_accuracy(game_id, gen["whiteBalls"], gen["bonusBall"], actual_next) if actual_next else None
    return {
        "asOfDrawDate": as_of_draw_date,
        "targetDrawDate": target_date,
        "drawsUsed": len(prior_draws),
        "generated": gen,
        "actualNext": actual_next,
        "accuracy": acc,
    }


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

    # Generators Row: Per-Draw Selection + AI Next-Draw Synthesis
    pattern_profile = compute_pattern_recognition(analytics["draws"], cfg["whiteBallMax"], cfg["bonusBallMax"])
    gen_col, ai_col = st.columns(2)
    with gen_col:
        with st.container(border=True):
            target_label = analytics["nextDraw"] or "Upcoming Draw"
            st.markdown(f"#### Next Draw Selection — {target_label}")
            st.caption(
                f"Pattern-recognition optimizer across all {analytics['totalStored']:,} prior draws "
                f"(EWMA recency, delta spacing, decade spread, high/low, Markov & pair/triplet synergy). "
                f"Generates 1 dedicated set per individual draw ({cfg['drawsPerWeek']} draws/wk) and resets automatically for the next draw."
            )
            existing_pick = find_locked_pick_for_draw(db["games"][game_id], analytics["periodKey"])
            if st.button(
                f"Generate {cfg['name']}" if not existing_pick else f"Generated for {target_label}",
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
                    f"Alignment {existing_pick.get('empiricalAlignmentScore', '—')}/100 · "
                    f"Locked for {existing_pick.get('nextDrawDate') or target_label} draw · resets automatically for the next draw"
                )

                with st.expander("Assess Accuracy vs Actual Numbers"):
                    c_w, c_b = st.columns([3, 1])
                    raw_w = c_w.text_input("5 Actual White Balls", key=f"chk_w_{game_id}", placeholder="e.g. 04 19 28 45 62")
                    raw_b = c_b.text_input(cfg["bonusName"], key=f"chk_b_{game_id}", placeholder="e.g. 12")
                    if st.button("Evaluate Accuracy", key=f"eval_{game_id}"):
                        try:
                            w_nums = sorted({int(x) for x in re.split(r"[\s,]+", raw_w.strip()) if x})
                            b_num = int(raw_b.strip())
                            if len(w_nums) != 5 or not (1 <= b_num <= cfg["bonusBallMax"]):
                                st.warning(f"Enter 5 unique white balls (1–{cfg['whiteBallMax']}) and 1 {cfg['bonusName']} (1–{cfg['bonusBallMax']}).")
                            else:
                                ev_res = evaluate_draw_accuracy(
                                    game_id,
                                    existing_pick["whiteBalls"],
                                    existing_pick["bonusBall"],
                                    {"drawDate": target_label, "whiteBalls": w_nums, "bonusBall": b_num},
                                )
                                st.success(
                                    f"Matches: {ev_res['matchedWhiteCount']}/5"
                                    + (" + Bonus" if ev_res["matchedBonus"] else "")
                                    + f" ({ev_res['ballAccuracyPct']}%) · Near-Miss (±1): {ev_res['nearMissWhiteCount']} · "
                                    + f"Sum Δ: ±{ev_res['sumError']} · Parity: {'Match' if ev_res['parityMatch'] else 'Off'}"
                                )
                        except ValueError:
                            st.warning("Please enter valid integers.")

            p1, p2, p3 = st.columns(3)
            p1.metric("Top Delta Gaps", ", ".join(f"+{d['delta']}" for d in pattern_profile["topDeltas"][:3]))
            p2.metric("Modal High/Low", pattern_profile["modalHighLow"])
            p3.metric("Decade Spread", f"{pattern_profile['modalDecades']} decades")

            # Per-draw accuracy history table (walk-forward last 5 draws + saved draws)
            all_picks = sorted(
                db["games"][game_id].get("lockedPeriodPicks", {}).values(),
                key=lambda x: x.get("nextDrawDate") or x.get("periodKey", ""),
                reverse=True,
            )
            if all_picks:
                draws_by_date = {d["drawDate"]: d for d in db["games"][game_id]["draws"]}
                hist_rows = []
                for pk in all_picks[:6]:
                    tgt = pk.get("nextDrawDate") or compute_next_draw_date(
                        game_id, pk.get("basedOnDrawDate") or pk.get("periodKey"), anchor_to_today=False
                    )
                    act = draws_by_date.get(tgt) if tgt else None
                    if act:
                        acc = evaluate_draw_accuracy(game_id, pk["whiteBalls"], pk["bonusBall"], act)
                        outcome = (
                            f"{acc['matchedWhiteCount']}/5"
                            + (" + Bonus" if acc["matchedBonus"] else "")
                            + f" ({acc['ballAccuracyPct']}%)"
                        )
                    else:
                        outcome = "Pending draw"
                    hist_rows.append(
                        {
                            "Target Draw": tgt or "—",
                            "Generated Set": " ".join(f"{n:02d}" for n in pk["whiteBalls"]) + f" + {pk['bonusBall']:02d}",
                            "Prior Draws": pk.get("drawsAnalyzed", 0),
                            "Accuracy": outcome,
                        }
                    )
                st.caption(f"Per-Draw Generated Outcomes ({cfg['drawsPerWeek']} draws/week)")
                st.dataframe(pd.DataFrame(hist_rows), hide_index=True, use_container_width=True)

    with ai_col:
        with st.container(border=True):
            st.markdown("#### AI Next-Draw Statistical Synthesis")
            st.caption(
                f"Dynamically selects the best available Gemini model (with automatic OpenAI failover) to synthesize one {PERIOD_LABELS[window]} set for the {analytics['nextDraw'] or 'upcoming'} draw. Resets automatically for the next draw."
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

    # Per-draw Next-Generated-Draw Accuracy Inspector
    if draws:
        with st.container(border=True):
            st.markdown("#### Inspect Next-Generated-Draw Accuracy for Any Draw")
            st.caption(
                "Select any recorded draw to see what the engine generated for the immediately following draw (using only draws up to that date) and compare its accuracy against the actual next draw."
            )
            selected_date = st.selectbox(
                "Select Draw Date",
                options=[d["drawDate"] for d in draws[:100]],
                key=f"archive_acc_date_{game_id}",
            )
            if selected_date:
                rep = compute_next_draw_accuracy_for_draw(db, game_id, selected_date)
                if rep:
                    ball_cls = GAME_CONFIGS[game_id]["ballClass"]
                    ac1, ac2 = st.columns(2)
                    with ac1:
                        st.caption(
                            f"Next Generated Draw for {rep['targetDrawDate'] or 'next'} (from {rep['drawsUsed']:,} draws through {rep['asOfDrawDate']})"
                        )
                        st.markdown(
                            render_balls_html(rep["generated"]["whiteBalls"], rep["generated"]["bonusBall"], ball_cls, "md"),
                            unsafe_allow_html=True,
                        )
                    with ac2:
                        if rep["actualNext"]:
                            st.caption(f"Actual Official Next Draw ({rep['actualNext']['drawDate']})")
                            st.markdown(
                                render_balls_html(rep["actualNext"]["whiteBalls"], rep["actualNext"]["bonusBall"], ball_cls, "md"),
                                unsafe_allow_html=True,
                            )
                        else:
                            st.caption(f"Actual Official Next Draw ({rep['targetDrawDate'] or 'Upcoming'})")
                            st.info("Pending official draw result.")
                    if rep["accuracy"]:
                        acc = rep["accuracy"]
                        m1, m2, m3, m4 = st.columns(4)
                        m1.metric("White Matches", f"{acc['matchedWhiteCount']} / 5")
                        m2.metric(GAME_CONFIGS[game_id]["bonusName"], "Hit" if acc["matchedBonus"] else "Miss")
                        m3.metric("Ball Accuracy", f"{acc['ballAccuracyPct']}%")
                        m4.metric("Near-Miss (±1) / Sum Δ", f"{acc['nearMissWhiteCount']} · ±{acc['sumError']}")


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
