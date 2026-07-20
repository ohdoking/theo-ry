import os
import json
import re
import sqlite3
import logging
import smtplib
import hashlib
import hmac
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import List, Dict, Optional
from collections import Counter
from email.mime.text import MIMEText

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Request, Header
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, field_validator
import httpx
from dotenv import load_dotenv
from ai_service import analyze_backlog_pattern, route_conversation

load_dotenv(os.path.join(os.path.dirname(__file__), '.env'))

# ─────────────────────────────────────────────
# Config
# ─────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger("theo-ry")

OLLAMA_API_URL          = os.getenv("OLLAMA_API_URL",          "http://localhost:11434/api/chat")
OLLAMA_MODEL            = os.getenv("OLLAMA_MODEL",            "qwen3.5:9b")
DB_PATH                 = os.getenv("DB_PATH",                 "theo_ry.db")
POOL_ANALYSIS_THRESHOLD = int(os.getenv("POOL_THRESHOLD",      "3"))
POOL_MAX_SIZE           = int(os.getenv("POOL_MAX_SIZE",       "200"))
OLLAMA_TIMEOUT_ROUTE    = float(os.getenv("OLLAMA_TIMEOUT_ROUTE",   "30"))
OLLAMA_TIMEOUT_ANALYZE  = float(os.getenv("OLLAMA_TIMEOUT_ANALYZE", "90"))
USE_MOCK_AI             = os.getenv("USE_MOCK_AI",             "true").lower() == "true"

STRIPE_SECRET_KEY     = os.getenv("STRIPE_SECRET_KEY", "")
STRIPE_WEBHOOK_SECRET = os.getenv("STRIPE_WEBHOOK_SECRET", "")
STRIPE_SUCCESS_URL    = os.getenv("STRIPE_SUCCESS_URL", "http://localhost:5173/success")
STRIPE_CANCEL_URL     = os.getenv("STRIPE_CANCEL_URL",  "http://localhost:5173/cancel")
STRIPE_API            = "https://api.stripe.com/v1"

# Stripe Connect for payouts
STRIPE_CONNECT_SECRET_KEY = os.getenv("STRIPE_CONNECT_SECRET_KEY", "")

# Email (optional — for specialist notification)
SMTP_HOST     = os.getenv("SMTP_HOST", "")
SMTP_PORT     = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER     = os.getenv("SMTP_USER", "")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
SMTP_FROM     = os.getenv("SMTP_FROM", "theo-ry@demo.com")

# ─────────────────────────────────────────────
# Specialist categories & pricing
# Hard-coded for demo — realistic enough to impress
# ─────────────────────────────────────────────
SPECIALIST_CATEGORIES = {
    "plumber":     {"label": "Plumber",              "price_eur": 89,  "emoji": "🔧"},
    "electrician": {"label": "Electrician",           "price_eur": 99,  "emoji": "⚡"},
    "elevator":    {"label": "Elevator Technician",   "price_eur": 149, "emoji": "🛗"},
    "locksmith":   {"label": "Locksmith",             "price_eur": 69,  "emoji": "🔑"},
    "hvac":        {"label": "HVAC Technician",       "price_eur": 119, "emoji": "❄️"},
    "general":     {"label": "General Maintenance",   "price_eur": 59,  "emoji": "🔨"},
}

# ─────────────────────────────────────────────
# Data Models
# ─────────────────────────────────────────────
class Skill(BaseModel):
    skill_id:        str
    skill_name:      str
    description:     str
    response_script: str
    status:          str  # ACTIVE | PENDING_APPROVAL | DISABLED
    created_at:      Optional[str] = None
    updated_at:      Optional[str] = None

    @field_validator("status")
    @classmethod
    def validate_status(cls, v):
        if v not in {"ACTIVE", "PENDING_APPROVAL", "DISABLED", "REQUIRES_EXPERT_VALIDATION"}:
            raise ValueError(f"Invalid status: {v}")
        return v

    # Extra metadata stored in description as JSON suffix (not in DB schema)
    specialist_category: Optional[str] = None
    price_eur: Optional[float] = None

class Specialist(BaseModel):
    specialist_id: str
    name:          str
    category:      str   # plumber | electrician | elevator | locksmith | hvac | general
    email:         str
    phone:         str
    available:     bool = True

class Job(BaseModel):
    job_id:            str
    tenant_message:    str
    category:          str
    specialist_id:     Optional[str]
    specialist_name:   Optional[str]
    price_eur:         float
    status:            str  # PENDING_PAYMENT | ASSIGNED | COMPLETED | CANCELLED
    stripe_session_id: Optional[str] = None
    stripe_payment_intent: Optional[str] = None
    linked_skill_id:   Optional[str] = None  # skill generated after payment
    created_at:        Optional[str] = None
    updated_at:        Optional[str] = None

class DispatchRequest(BaseModel):
    tenant_message: str
    category:       str

class CheckoutResponse(BaseModel):
    job_id:       str
    checkout_url: str
    session_id:   str
    specialist:   dict
    price_eur:    float

class ConversationSession(BaseModel):
    session_id:       str
    user_id:          str
    status:           str  # ACTIVE | SOLVED
    phase:            str  # THEORY | ADMIN
    repetition_count: int
    created_at:       Optional[str] = None
    updated_at:       Optional[str] = None

class ConversationMessage(BaseModel):
    id:         int
    session_id: str
    sender:     str  # user | theory | admin
    message:    str
    phase:      str  # THEORY | ADMIN
    created_at: Optional[str] = None

class CreateSessionRequest(BaseModel):
    user_id: str

class HandoverRequest(BaseModel):
    session_id: str

class SolveRequest(BaseModel):
    session_id: str
    solution_summary: str

class AnalysisResponse(BaseModel):
    skill:   Skill
    message: str

class PoolMetrics(BaseModel):
    unresolved_count: int
    unique_count:     int
    top_patterns:     List[str]
    oldest_entry:     Optional[str]

# ─────────────────────────────────────────────
# DB
# ─────────────────────────────────────────────
def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn

def _now():
    return datetime.now(timezone.utc).isoformat()

def _id(prefix=""):
    import uuid
    return f"{prefix}{uuid.uuid4().hex[:12]}"

def _message_hash(text: str) -> str:
    normalised = re.sub(r"\s+", " ", text.lower().strip())
    return hashlib.sha256(normalised.encode()).hexdigest()[:16]

def init_db():
    with get_db() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS skills (
                skill_id        TEXT PRIMARY KEY,
                skill_name      TEXT NOT NULL,
                description     TEXT NOT NULL,
                response_script TEXT NOT NULL,
                status          TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
                created_at      TEXT NOT NULL,
                updated_at      TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS specialists (
                specialist_id TEXT PRIMARY KEY,
                name          TEXT NOT NULL,
                category      TEXT NOT NULL,
                email         TEXT NOT NULL,
                phone         TEXT NOT NULL,
                available     INTEGER NOT NULL DEFAULT 1,
                created_at    TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS jobs (
                job_id                TEXT PRIMARY KEY,
                tenant_message        TEXT NOT NULL,
                category              TEXT NOT NULL,
                specialist_id         TEXT,
                specialist_name       TEXT,
                price_eur             REAL NOT NULL,
                status                TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
                stripe_session_id     TEXT,
                stripe_payment_intent TEXT,
                linked_skill_id       TEXT,
                payout_id             TEXT,
                payout_status         TEXT DEFAULT 'NONE',
                payout_amount_eur     REAL,
                created_at            TEXT NOT NULL,
                updated_at            TEXT NOT NULL,
                FOREIGN KEY (specialist_id) REFERENCES specialists(specialist_id)
            );

            CREATE TABLE IF NOT EXISTS unresolved_pool (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                message      TEXT NOT NULL,
                message_hash TEXT NOT NULL,
                created_at   TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_pool_hash      ON unresolved_pool(message_hash);
            CREATE INDEX IF NOT EXISTS idx_skill_status   ON skills(status);
            CREATE INDEX IF NOT EXISTS idx_job_status     ON jobs(status);
            CREATE INDEX IF NOT EXISTS idx_job_session    ON jobs(stripe_session_id);
            CREATE INDEX IF NOT EXISTS idx_spec_category  ON specialists(category, available);

            CREATE TABLE IF NOT EXISTS conversation_sessions (
                session_id         TEXT PRIMARY KEY,
                user_id            TEXT NOT NULL,
                status             TEXT NOT NULL DEFAULT 'ACTIVE',
                phase              TEXT NOT NULL DEFAULT 'THEORY',
                repetition_count   INTEGER NOT NULL DEFAULT 0,
                created_at         TEXT NOT NULL,
                updated_at         TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS conversation_messages (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id   TEXT NOT NULL,
                sender       TEXT NOT NULL,
                message      TEXT NOT NULL,
                phase        TEXT NOT NULL,
                created_at   TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES conversation_sessions(session_id)
            );

            CREATE INDEX IF NOT EXISTS idx_conv_session_phase ON conversation_sessions(session_id, phase);
            CREATE INDEX IF NOT EXISTS idx_conv_messages_session ON conversation_messages(session_id);
        """)

        # ── Seed skills ──
        # Commented out to start with empty Production Modules for testing mock AI
        # if not conn.execute("SELECT 1 FROM skills WHERE skill_id='boiler_f22'").fetchone():
        #     now = _now()
        #     conn.execute("""
        #         INSERT INTO skills VALUES (
        #             'boiler_f22','Boiler F.22 Error Handler',
        #             'Handles boiler F.22 low water pressure errors.',
        #             'Locate the filling valve underneath your boiler. Turn it counter-clockwise to open, and top up the water pressure until the gauge reads 1.5 bar. Close the valve firmly. If the error persists after 10 minutes, a specialist will need to inspect the system.',
        #             'ACTIVE', ?, ?
        #         )
        #     """, (now, now))

        # ── Seed specialist pool ──
        if not conn.execute("SELECT 1 FROM specialists").fetchone():
            now = _now()
            seed = [
                ("spec_plumber_01",     "Marcus Weber",    "plumber",     "marcus.weber@theo-ry.demo",     "+49 30 1234 0001"),
                ("spec_plumber_02",     "Anna Schmidt",    "plumber",     "anna.schmidt@theo-ry.demo",     "+49 30 1234 0002"),
                ("spec_elec_01",        "Jonas Müller",    "electrician", "jonas.mueller@theo-ry.demo",    "+49 30 1234 0011"),
                ("spec_elec_02",        "Sara Klein",      "electrician", "sara.klein@theo-ry.demo",       "+49 30 1234 0012"),
                ("spec_elevator_01",    "Erik Bauer",      "elevator",    "erik.bauer@theo-ry.demo",       "+49 30 1234 0021"),
                ("spec_locksmith_01",   "Lena Hoffmann",   "locksmith",   "lena.hoffmann@theo-ry.demo",    "+49 30 1234 0031"),
                ("spec_hvac_01",        "Tom Fischer",     "hvac",        "tom.fischer@theo-ry.demo",      "+49 30 1234 0041"),
                ("spec_general_01",     "Nina Becker",     "general",     "nina.becker@theo-ry.demo",      "+49 30 1234 0051"),
            ]
            conn.executemany(
                "INSERT INTO specialists VALUES (?,?,?,?,?,1,?)",
                [(r[0], r[1], r[2], r[3], r[4], now) for r in seed]
            )

    logger.info("DB ready at %s", DB_PATH)

# ─────────────────────────────────────────────
# DB helpers — Skills
# ─────────────────────────────────────────────
def db_get_all_skills():
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM skills ORDER BY created_at DESC")]

def db_get_active_skills():
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM skills WHERE status='ACTIVE'")]

def db_get_skill(skill_id):
    with get_db() as conn:
        r = conn.execute("SELECT * FROM skills WHERE skill_id=?", (skill_id,)).fetchone()
    return dict(r) if r else None

def db_upsert_skill(s: Skill):
    now = _now()
    with get_db() as conn:
        conn.execute("""
            INSERT INTO skills (skill_id,skill_name,description,response_script,status,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?)
            ON CONFLICT(skill_id) DO UPDATE SET
                skill_name=excluded.skill_name,
                description=excluded.description,
                response_script=excluded.response_script,
                status=excluded.status,
                updated_at=excluded.updated_at
        """, (s.skill_id, s.skill_name, s.description, s.response_script, s.status, s.created_at or now, now))

# ─────────────────────────────────────────────
# DB helpers — Specialists
# ─────────────────────────────────────────────
def db_get_available_specialist(category: str) -> Optional[Dict]:
    """Returns the first available specialist in the given category."""
    with get_db() as conn:
        r = conn.execute(
            "SELECT * FROM specialists WHERE category=? AND available=1 LIMIT 1",
            (category,)
        ).fetchone()
    return dict(r) if r else None

def db_get_all_specialists():
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM specialists ORDER BY category")]

# ─────────────────────────────────────────────
# DB helpers — Jobs
# ─────────────────────────────────────────────
def db_create_job(tenant_message, category, specialist_id, specialist_name, price_eur) -> Dict:
    now = _now()
    job_id = _id("job_")
    with get_db() as conn:
        conn.execute("""
            INSERT INTO jobs
                (job_id,tenant_message,category,specialist_id,specialist_name,
                 price_eur,status,created_at,updated_at)
            VALUES (?,?,?,?,?,?,'PENDING_PAYMENT',?,?)
        """, (job_id, tenant_message, category, specialist_id, specialist_name, price_eur, now, now))
    return db_get_job(job_id)

def db_get_job(job_id) -> Optional[Dict]:
    with get_db() as conn:
        r = conn.execute("SELECT * FROM jobs WHERE job_id=?", (job_id,)).fetchone()
    return dict(r) if r else None

def db_get_job_by_session(session_id) -> Optional[Dict]:
    with get_db() as conn:
        r = conn.execute("SELECT * FROM jobs WHERE stripe_session_id=?", (session_id,)).fetchone()
    return dict(r) if r else None

def db_get_all_jobs():
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM jobs ORDER BY created_at DESC")]

def db_update_job(job_id, **fields):
    fields["updated_at"] = _now()
    set_clause = ", ".join(f"{k}=?" for k in fields)
    values = list(fields.values()) + [job_id]
    with get_db() as conn:
        conn.execute(f"UPDATE jobs SET {set_clause} WHERE job_id=?", values)

# ─────────────────────────────────────────────
# DB helpers — Conversation Sessions
# ─────────────────────────────────────────────
def db_create_conversation_session(user_id: str) -> Dict:
    now = _now()
    session_id = _id("conv_")
    with get_db() as conn:
        conn.execute("""
            INSERT INTO conversation_sessions
                (session_id, user_id, status, phase, repetition_count, created_at, updated_at)
            VALUES (?, ?, 'ACTIVE', 'THEORY', 0, ?, ?)
        """, (session_id, user_id, now, now))
    return db_get_conversation_session(session_id)

def db_get_conversation_session(session_id: str) -> Optional[Dict]:
    with get_db() as conn:
        r = conn.execute("SELECT * FROM conversation_sessions WHERE session_id=?", (session_id,)).fetchone()
    return dict(r) if r else None

def db_update_conversation_session(session_id: str, **fields):
    fields["updated_at"] = _now()
    set_clause = ", ".join(f"{k}=?" for k in fields)
    values = list(fields.values()) + [session_id]
    with get_db() as conn:
        conn.execute(f"UPDATE conversation_sessions SET {set_clause} WHERE session_id=?", values)

def db_get_active_conversation_sessions():
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM conversation_sessions WHERE status='ACTIVE' ORDER BY created_at DESC")]

# ─────────────────────────────────────────────
# DB helpers — Conversation Messages
# ─────────────────────────────────────────────
def db_add_conversation_message(session_id: str, sender: str, message: str, phase: str) -> Dict:
    now = _now()
    with get_db() as conn:
        cursor = conn.execute("""
            INSERT INTO conversation_messages (session_id, sender, message, phase, created_at)
            VALUES (?, ?, ?, ?, ?)
        """, (session_id, sender, message, phase, now))
        message_id = cursor.lastrowid
    with get_db() as conn:
        r = conn.execute("SELECT * FROM conversation_messages WHERE id=?", (message_id,)).fetchone()
    return dict(r)

def db_get_conversation_messages(session_id: str) -> List[Dict]:
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM conversation_messages WHERE session_id=? ORDER BY created_at ASC", (session_id,))]

def db_get_all_conversation_sessions():
    with get_db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM conversation_sessions ORDER BY created_at DESC")]

# ─────────────────────────────────────────────
# DB helpers — Pool
# ─────────────────────────────────────────────
def db_pool_add(message: str) -> bool:
    h = _message_hash(message)
    with get_db() as conn:
        count = conn.execute("SELECT COUNT(*) FROM unresolved_pool").fetchone()[0]
        if count >= POOL_MAX_SIZE:
            return False
        dup = conn.execute(
            "SELECT COUNT(*) FROM unresolved_pool WHERE message_hash=?", (h,)
        ).fetchone()[0]
        if dup >= 3:
            return False
        conn.execute(
            "INSERT INTO unresolved_pool (message,message_hash,created_at) VALUES (?,?,?)",
            (message, h, _now())
        )
    return True

def db_pool_drain():
    with get_db() as conn:
        rows = conn.execute("SELECT message FROM unresolved_pool").fetchall()
        conn.execute("DELETE FROM unresolved_pool")
    return [r["message"] for r in rows]

def db_pool_metrics():
    with get_db() as conn:
        rows = conn.execute(
            "SELECT message, created_at FROM unresolved_pool ORDER BY created_at"
        ).fetchall()
    messages = [r["message"] for r in rows]
    unique   = len({_message_hash(m) for m in messages})
    oldest   = rows[0]["created_at"] if rows else None
    trigrams: Counter = Counter()
    for m in messages:
        words = re.sub(r"[^a-z ]", "", m.lower()).split()
        for i in range(len(words) - 2):
            trigrams[" ".join(words[i:i+3])] += 1
    return {
        "unresolved_count": len(messages),
        "unique_count":     unique,
        "top_patterns":     [p for p, _ in trigrams.most_common(3)],
        "oldest_entry":     oldest,
    }

# ─────────────────────────────────────────────
# Ollama
# ─────────────────────────────────────────────
def _strip_llm(raw: str) -> str:
    text = re.sub(r"<think>.*?</think>", "", raw, flags=re.DOTALL)
    text = re.sub(r"^```(?:json)?\s*", "", text.strip(), flags=re.MULTILINE)
    text = re.sub(r"\s*```$",           "", text.strip(), flags=re.MULTILINE)
    text = text.lstrip("\ufeff\u200b")
    b = text.find("{")
    if b > 0:
        text = text[b:]
    e = text.rfind("}")
    if e != -1 and e < len(text) - 1:
        text = text[:e + 1]
    return text.strip()

async def ollama_chat(messages, temperature, timeout) -> str:
    async with httpx.AsyncClient() as c:
        r = await c.post(
            OLLAMA_API_URL,
            json={"model": OLLAMA_MODEL, "messages": messages,
                  "options": {"temperature": temperature}, "stream": False},
            timeout=timeout,
        )
        r.raise_for_status()
    return r.json()["message"]["content"].strip()

async def ollama_healthy():
    try:
        async with httpx.AsyncClient() as c:
            r = await c.get(OLLAMA_API_URL.replace("/api/chat", "/api/tags"), timeout=5)
        return r.status_code == 200
    except Exception:
        return False

# ─────────────────────────────────────────────
# AI — classify specialist category from message
# ─────────────────────────────────────────────
async def classify_category(message: str) -> str:
    """Returns one of: plumber | electrician | elevator | locksmith | hvac | general"""
    categories = list(SPECIALIST_CATEGORIES.keys())
    prompt = f"""You are a property issue classifier. Classify the tenant's issue into exactly one category.

Tenant message: "{message}"

Categories:
- plumber: water leaks, burst pipes, drain blockages, boiler issues, water pressure
- electrician: power outages, sparking outlets, circuit breakers, wiring issues, lighting failures
- elevator: elevator stuck, elevator noise, elevator door issues, lift malfunction
- locksmith: door lock broken, locked out, key stuck, security door issues
- hvac: heating not working, air conditioning broken, ventilation issues, radiator problems
- general: anything else (broken windows, wall damage, pest control, general repairs)

Respond with ONLY the category word. No punctuation, no explanation."""

    try:
        raw = await ollama_chat(
            [{"role": "user", "content": prompt}],
            temperature=0.0,
            timeout=15.0,
        )
        result = re.sub(r"[^a-z]", "", raw.lower().strip())
        return result if result in categories else "general"
    except Exception:
        return "general"

# ─────────────────────────────────────────────
# Stripe
# ─────────────────────────────────────────────
async def stripe_post(endpoint: str, data: dict, use_connect: bool = False) -> dict:
    secret_key = STRIPE_CONNECT_SECRET_KEY if use_connect else STRIPE_SECRET_KEY
    if not secret_key:
        raise HTTPException(503, f"Stripe not configured (missing {'STRIPE_CONNECT_SECRET_KEY' if use_connect else 'STRIPE_SECRET_KEY'}).")
    async with httpx.AsyncClient() as c:
        r = await c.post(
            f"{STRIPE_API}{endpoint}",
            data=data,
            auth=(secret_key, ""),
            timeout=15,
        )
    if r.status_code >= 400:
        raise HTTPException(502, f"Stripe error: {r.text}")
    return r.json()

def stripe_verify_sig(payload: bytes, sig_header: str) -> bool:
    if not STRIPE_WEBHOOK_SECRET:
        return True  # skip verification if not configured (dev mode)
    try:
        parts = {k: v for p in sig_header.split(",") for k, v in [p.split("=", 1)]}
        ts    = int(parts["t"])
        if abs(time.time() - ts) > 300:
            return False
        signed = f"{ts}.{payload.decode()}"
        mac = hmac.new(STRIPE_WEBHOOK_SECRET.encode(), signed.encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(mac, parts["v1"])
    except Exception:
        return False

# ─────────────────────────────────────────────
# Email notification (optional)
# ─────────────────────────────────────────────
def send_specialist_email(specialist: dict, job: dict):
    if not all([SMTP_HOST, SMTP_USER, SMTP_PASSWORD]):
        logger.info("SMTP not configured — skipping email to %s", specialist["email"])
        return
    try:
        cat_info = SPECIALIST_CATEGORIES.get(job["category"], {})
        body = f"""
Hi {specialist["name"]},

You have been assigned a new job via Theo-ry.

Job ID:     {job["job_id"]}
Category:   {cat_info.get("label", job["category"])}
Issue:      {job["tenant_message"]}
Payment:    €{job["price_eur"]:.2f} — CONFIRMED

Please contact the tenant and arrange a visit at your earliest convenience.

— Theo-ry Dispatch System
        """.strip()

        msg = MIMEText(body)
        msg["Subject"] = f"[Theo-ry] New Job Assigned — {cat_info.get('label', job['category'])}"
        msg["From"]    = SMTP_FROM
        msg["To"]      = specialist["email"]

        with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as s:
            s.starttls()
            s.login(SMTP_USER, SMTP_PASSWORD)
            s.send_message(msg)

        logger.info("Email sent to %s for job %s", specialist["email"], job["job_id"])
    except Exception as e:
        logger.warning("Email failed: %s", e)

# ─────────────────────────────────────────────
# Lifespan
# ─────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    ok = await ollama_healthy()
    logger.info("Ollama %s", "OK" if ok else "UNREACHABLE")
    logger.info("Stripe %s", "configured" if STRIPE_SECRET_KEY else "NOT configured")
    logger.info("SMTP   %s", "configured" if SMTP_HOST else "NOT configured (email skipped)")
    yield

# ─────────────────────────────────────────────
# App
# ─────────────────────────────────────────────
app = FastAPI(title="Theo-ry v3", version="3.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"],
                   allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

# ─── Health ───────────────────────────────────
@app.get("/api/v1/health")
async def health():
    return {
        "status": "ok",
        "ollama": await ollama_healthy(),
        "model":  OLLAMA_MODEL,
        "stripe": bool(STRIPE_SECRET_KEY),
        "stripe_connect": bool(STRIPE_CONNECT_SECRET_KEY),
        "smtp":   bool(SMTP_HOST),
    }

# ─── Skills ───────────────────────────────────
@app.get("/api/v1/skills")
async def get_skills():
    return db_get_all_skills()

@app.post("/api/v1/skills/{skill_id}/approve")
async def approve_skill(skill_id: str):
    row = db_get_skill(skill_id)
    if not row:
        raise HTTPException(404, "Not found.")
    with get_db() as conn:
        conn.execute("UPDATE skills SET status='ACTIVE', updated_at=? WHERE skill_id=?",
                     (_now(), skill_id))
    return db_get_skill(skill_id)

@app.post("/api/v1/skills/{skill_id}/disable")
async def disable_skill(skill_id: str):
    if not db_get_skill(skill_id):
        raise HTTPException(404, "Not found.")
    with get_db() as conn:
        conn.execute("UPDATE skills SET status='DISABLED', updated_at=? WHERE skill_id=?",
                     (_now(), skill_id))
    return db_get_skill(skill_id)

@app.delete("/api/v1/skills/{skill_id}", status_code=204)
async def delete_skill(skill_id: str):
    if not db_get_skill(skill_id):
        raise HTTPException(404, "Not found.")
    with get_db() as conn:
        conn.execute("DELETE FROM skills WHERE skill_id=?", (skill_id,))

# ─── Specialists ──────────────────────────────
@app.get("/api/v1/specialists")
async def get_specialists():
    return db_get_all_specialists()

@app.get("/api/v1/specialists/categories")
async def get_categories():
    return SPECIALIST_CATEGORIES

# ─── Jobs ────────────────────────────────────
@app.get("/api/v1/jobs")
async def get_jobs():
    return db_get_all_jobs()

@app.get("/api/v1/jobs/{job_id}")
async def get_job(job_id: str):
    job = db_get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found.")
    return job

# ─── Conversations ─────────────────────────────
@app.post("/api/v1/conversations/start")
async def start_conversation(body: CreateSessionRequest):
    """Create a new conversation session for demo flow"""
    session = db_create_conversation_session(body.user_id)
    all_sessions = db_get_all_conversation_sessions()
    solved_count = sum(1 for s in all_sessions if s["status"] == "SOLVED")
    return {
        "session": session,
        "total_solved": solved_count
    }

@app.get("/api/v1/conversations")
async def get_conversations():
    """Get all conversation sessions"""
    return db_get_all_conversation_sessions()

@app.get("/api/v1/conversations/{session_id}")
async def get_conversation(session_id: str):
    """Get a specific conversation session"""
    session = db_get_conversation_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found.")
    return session

@app.get("/api/v1/conversations/{session_id}/messages")
async def get_conversation_messages(session_id: str):
    """Get all messages for a conversation session"""
    session = db_get_conversation_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found.")
    return db_get_conversation_messages(session_id)

@app.post("/api/v1/conversations/{session_id}/handover")
async def handover_to_admin(session_id: str):
    """Handover from Theory to Admin"""
    session = db_get_conversation_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found.")
    if session["phase"] != "THEORY":
        raise HTTPException(400, "Session is not in THEORY phase.")
    db_update_conversation_session(session_id, phase="ADMIN")
    return db_get_conversation_session(session_id)

@app.post("/api/v1/conversations/{session_id}/solve")
async def solve_conversation(body: SolveRequest):
    """Mark conversation as solved by Admin"""
    session = db_get_conversation_session(body.session_id)
    if not session:
        raise HTTPException(404, "Session not found.")
    if session["phase"] != "ADMIN":
        raise HTTPException(400, "Session is not in ADMIN phase.")
    
    # Increment repetition count
    new_count = session["repetition_count"] + 1
    db_update_conversation_session(body.session_id, status="SOLVED", repetition_count=new_count)
    
    # Check if we have 3 solved sessions to suggest a pattern
    all_sessions = db_get_all_conversation_sessions()
    solved_count = sum(1 for s in all_sessions if s["status"] == "SOLVED")
    
    return {
        "session": db_get_conversation_session(body.session_id),
        "repetition_count": new_count,
        "total_solved": solved_count,
        "ready_for_analysis": solved_count >= 3
    }

@app.post("/api/v1/conversations/{session_id}/messages")
async def add_conversation_message(session_id: str, sender: str, message: str, phase: str):
    """Add a message to a conversation session"""
    session = db_get_conversation_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found.")
    msg = db_add_conversation_message(session_id, sender, message, phase)
    return msg

@app.post("/api/v1/conversations/reset")
async def reset_conversations():
    """Reset all conversation sessions for demo"""
    with get_db() as conn:
        conn.execute("DELETE FROM conversation_messages")
        conn.execute("DELETE FROM conversation_sessions")
    return {"message": "Conversations reset successfully"}

@app.post("/api/v1/conversations/analyze-pattern")
async def analyze_conversation_pattern():
    """Analyze 3 solved conversations to suggest a solution skill"""
    all_sessions = db_get_all_conversation_sessions()
    solved_sessions = [s for s in all_sessions if s["status"] == "SOLVED"]
    
    if len(solved_sessions) < 3:
        raise HTTPException(400, "Need at least 3 solved sessions to analyze pattern.")
    
    # Get the last 3 solved sessions
    recent_solved = solved_sessions[:3]
    
    # Collect all messages from these sessions
    all_messages = []
    for session in recent_solved:
        messages = db_get_conversation_messages(session["session_id"])
        all_messages.extend(messages)
    
    # Build conversation summary for AI analysis
    conversation_summary = "\n\n".join([
        f"Session {i+1}:\n" + "\n".join([f"{msg['sender']}: {msg['message']}" for msg in db_get_conversation_messages(session["session_id"])])
        for i, session in enumerate(recent_solved)
    ])
    
    # Use AI to analyze pattern and generate skill suggestion
    analysis_prompt = f"""Analyze these 3 solved conversations and identify the common pattern of how the problem was solved.

{conversation_summary}

Based on these conversations, generate a solution skill that could automate this problem-solving process. Return a JSON object with:
{{
  "skill_name": "Short descriptive name",
  "description": "Detailed description of the problem pattern",
  "response_script": "Step-by-step instructions that Theory could follow to solve similar problems automatically"
}}

Return ONLY the JSON, no other text."""

    # For demo: return mock skill data instead of waiting for AI
    skill_data = {
        "skill_name": "Heating Unit Low Pressure Fix",
        "description": "Automated diagnosis and resolution for Vaillant boiler low pressure faults (F.22 error code)",
        "response_script": "1. Ask user to check display panel for F.22 error code\n2. Ask user to check pressure gauge reading\n3. If pressure is below 1.0 bar, guide user to repressurize system\n4. If problem persists, recommend technician dispatch\n5. Provide payment link for service fee"
    }
    
    # Create the skill with PENDING_APPROVAL status
    skill_id = _id("skill_")
    now = _now()
    with get_db() as conn:
        conn.execute("""
            INSERT INTO skills (skill_id, skill_name, description, response_script, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)
        """, (skill_id, skill_data.get("skill_name", "Pattern-Based Skill"), 
              skill_data.get("description", ""), 
              skill_data.get("response_script", ""), now, now))
    
    return {
        "skill": db_get_skill(skill_id),
        "message": "Pattern analyzed and skill proposal created"
    }

# ─────────────────────────────────────────────
# CORE ENDPOINT: Dispatch — create job + Stripe checkout
# Called by the frontend when AI returns HANDOVER + category
# ─────────────────────────────────────────────
@app.post("/api/v1/dispatch", response_model=CheckoutResponse)
async def dispatch_specialist(body: DispatchRequest):
    """
    1. Validates category
    2. Finds available specialist in DB
    3. Creates a job record (PENDING_PAYMENT)
    4. Creates Stripe Checkout Session
    5. Returns checkout URL → frontend redirects tenant
    """
    category = body.category.lower()
    if category not in SPECIALIST_CATEGORIES:
        raise HTTPException(400, f"Unknown category: {category}. Valid: {list(SPECIALIST_CATEGORIES)}")

    cat_info   = SPECIALIST_CATEGORIES[category]
    price_eur  = cat_info["price_eur"]
    price_cent = int(price_eur * 100)

    # Find available specialist
    specialist = db_get_available_specialist(category)
    if not specialist:
        raise HTTPException(503, f"No {cat_info['label']} available right now.")

    # Create job
    job = db_create_job(
        tenant_message=body.tenant_message,
        category=category,
        specialist_id=specialist["specialist_id"],
        specialist_name=specialist["name"],
        price_eur=price_eur,
    )

    # Stripe Checkout Session (sandbox)
    session = await stripe_post("/checkout/sessions", {
        "mode":                                        "payment",
        "payment_method_types[]":                      "card",
        "line_items[0][price_data][currency]":         "eur",
        "line_items[0][price_data][unit_amount]":      str(price_cent),
        "line_items[0][price_data][product_data][name]":
            f"{cat_info['emoji']} {cat_info['label']} — Theo-ry Dispatch",
        "line_items[0][price_data][product_data][description]":
            body.tenant_message[:500],
        "line_items[0][quantity]":                     "1",
        "success_url":   f"{STRIPE_SUCCESS_URL}?session_id={{CHECKOUT_SESSION_ID}}&job_id={job['job_id']}",
        "cancel_url":    f"{STRIPE_CANCEL_URL}?job_id={job['job_id']}",
        "metadata[job_id]":          job["job_id"],
        "metadata[category]":        category,
        "metadata[specialist_id]":   specialist["specialist_id"],
        "metadata[specialist_name]": specialist["name"],
    })

    # Attach Stripe session ID to job
    db_update_job(job["job_id"], stripe_session_id=session["id"])

    logger.info(
        "Dispatch: job=%s category=%s specialist=%s price=€%s session=%s",
        job["job_id"], category, specialist["name"], price_eur, session["id"]
    )

    return CheckoutResponse(
        job_id=job["job_id"],
        checkout_url=session["url"],
        session_id=session["id"],
        specialist={
            "name":     specialist["name"],
            "category": cat_info["label"],
            "phone":    specialist["phone"],
        },
        price_eur=price_eur,
    )

# ─────────────────────────────────────────────
# Stripe Webhook
# ─────────────────────────────────────────────
@app.post("/api/v1/stripe/webhook", status_code=200)
async def stripe_webhook(
    request: Request,
    stripe_signature: Optional[str] = Header(None),
):
    payload = await request.body()

    if STRIPE_WEBHOOK_SECRET:
        if not stripe_signature:
            raise HTTPException(400, "Missing Stripe-Signature.")
        if not stripe_verify_sig(payload, stripe_signature):
            raise HTTPException(400, "Invalid webhook signature.")

    try:
        event = json.loads(payload)
    except json.JSONDecodeError:
        raise HTTPException(400, "Invalid JSON.")

    event_type = event.get("type", "")
    obj        = event.get("data", {}).get("object", {})
    logger.info("Stripe event: %s", event_type)

    # ── Payment confirmed ──────────────────────────────────
    if event_type == "checkout.session.completed":
        session_id     = obj.get("id")
        payment_intent = obj.get("payment_intent")
        meta           = obj.get("metadata", {})
        job_id         = meta.get("job_id")
        specialist_id  = meta.get("specialist_id")
        flow           = meta.get("flow", "dispatch")      # "dispatch" | "skill_validation"
        linked_skill   = meta.get("skill_id")              # present only for skill_validation flow

        if not job_id:
            logger.warning("Webhook: no job_id in metadata for session %s", session_id)
            return {"received": True}

        job = db_get_job(job_id)
        if not job:
            logger.warning("Webhook: job %s not found in DB", job_id)
            return {"received": True}

        # Mark job as ASSIGNED
        db_update_job(job_id, status="ASSIGNED", stripe_payment_intent=payment_intent)
        logger.info("Job %s → ASSIGNED (payment confirmed, flow=%s)", job_id, flow)

        # ── Flywheel: skill_validation flow ─────────────────
        # Payment confirmed → promote the AI-drafted skill to PENDING_APPROVAL
        # so the manager can do the final "Approve & Deploy" click.
        if flow == "skill_validation" and linked_skill:
            skill_row = db_get_skill(linked_skill)
            if skill_row and skill_row["status"] == "REQUIRES_EXPERT_VALIDATION":
                with get_db() as conn:
                    conn.execute(
                        "UPDATE skills SET status='PENDING_APPROVAL', updated_at=? WHERE skill_id=?",
                        (_now(), linked_skill)
                    )
                db_update_job(job_id, linked_skill_id=linked_skill)
                logger.info(
                    "Flywheel: payment confirmed → skill '%s' promoted to PENDING_APPROVAL",
                    linked_skill
                )

        # Notify specialist by email
        specialist = None
        if specialist_id:
            with get_db() as conn:
                r = conn.execute(
                    "SELECT * FROM specialists WHERE specialist_id=?", (specialist_id,)
                ).fetchone()
                if r:
                    specialist = dict(r)
        if not specialist:
            specialist = db_get_available_specialist(job["category"])
        if specialist:
            send_specialist_email(specialist, db_get_job(job_id))

    # ── Payment cancelled / expired ────────────────────────
    elif event_type in ("checkout.session.expired", "payment_intent.payment_failed"):
        session_id = obj.get("id") or obj.get("metadata", {}).get("session_id")
        job = db_get_job_by_session(session_id) if session_id else None
        if job and job["status"] == "PENDING_PAYMENT":
            db_update_job(job["job_id"], status="CANCELLED")
            logger.info("Job %s → CANCELLED (payment failed/expired)", job["job_id"])

    return {"received": True}


# ── Demo helper: manually complete a job (simulates expert visit done) ────────
@app.post("/api/v1/jobs/{job_id}/complete")
async def complete_job(job_id: str):
    """
    Demo endpoint: marks a job as COMPLETED (simulates expert returning from the site).
    If a linked skill exists in PENDING_APPROVAL, it stays there for manager approval.
    """
    job = db_get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found.")
    db_update_job(job_id, status="COMPLETED")
    logger.info("Job %s marked COMPLETED (demo)", job_id)
    return db_get_job(job_id)

# ── Stripe Connect Payout ───────────────────────────────────────────────────
@app.post("/api/v1/jobs/{job_id}/payout")
async def payout_specialist(job_id: str):
    """
    Manually trigger payout to specialist for a completed job.
    Uses Stripe Connect to transfer funds to the specialist's connected account.
    """
    job = db_get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found.")

    if job["status"] != "COMPLETED":
        raise HTTPException(400, f"Job must be COMPLETED to payout. Current status: {job['status']}")

    if job.get("payout_status") == "PAID":
        raise HTTPException(400, "Payout already processed for this job.")

    if not job.get("specialist_id"):
        raise HTTPException(400, "No specialist assigned to this job.")

    # Get specialist details (including Stripe Connect account ID if stored)
    with get_db() as conn:
        specialist = conn.execute(
            "SELECT * FROM specialists WHERE specialist_id=?",
            (job["specialist_id"],)
        ).fetchone()

    if not specialist:
        raise HTTPException(404, "Specialist not found.")

    specialist = dict(specialist)

    # Calculate payout amount (you can adjust this logic - e.g., 90% to specialist, 10% platform fee)
    payout_amount_eur = job["price_eur"] * 0.90  # 90% to specialist
    payout_amount_cents = int(payout_amount_eur * 100)

    # Stripe Connect account ID should be stored in specialist table
    # For now, we'll assume it's in a stripe_account_id field (you may need to add this)
    stripe_account_id = specialist.get("stripe_account_id")

    if not stripe_account_id:
        raise HTTPException(400, "Specialist does not have a Stripe Connect account linked. Please connect their account first.")

    try:
        # Create payout using Stripe Connect
        payout = await stripe_post("/payouts", {
            "amount": str(payout_amount_cents),
            "currency": "eur",
            "destination": stripe_account_id,
            "metadata[job_id]": job_id,
            "metadata[specialist_id]": job["specialist_id"],
            "description": f"Payout for job {job_id} - {specialist['name']}",
        }, use_connect=True)

        # Update job with payout details
        db_update_job(
            job_id,
            payout_id=payout.get("id"),
            payout_status="PAID",
            payout_amount_eur=payout_amount_eur
        )

        logger.info(
            "Payout processed: job=%s specialist=%s amount=€%.2f payout_id=%s",
            job_id, specialist["name"], payout_amount_eur, payout.get("id")
        )

        return {
            "job_id": job_id,
            "payout_id": payout.get("id"),
            "payout_status": "PAID",
            "payout_amount_eur": payout_amount_eur,
            "specialist_name": specialist["name"],
            "specialist_id": job["specialist_id"],
        }

    except Exception as e:
        logger.exception("Payout failed for job %s", job_id)
        db_update_job(job_id, payout_status="FAILED")
        raise HTTPException(500, f"Payout failed: {str(e)}")


# ── Link Stripe Connect account to specialist ───────────────────────────────
@app.post("/api/v1/specialists/{specialist_id}/connect-account")
async def connect_specialist_account(specialist_id: str, account_id: str):
    """
    Link a Stripe Connect account ID to a specialist.
    Call this after the specialist completes Stripe Connect onboarding.
    """
    with get_db() as conn:
        specialist = conn.execute(
            "SELECT * FROM specialists WHERE specialist_id=?",
            (specialist_id,)
        ).fetchone()

    if not specialist:
        raise HTTPException(404, "Specialist not found.")

    # Add stripe_account_id column if it doesn't exist
    with get_db() as conn:
        # Check if column exists
        columns = conn.execute("PRAGMA table_info(specialists)").fetchall()
        column_names = [col[1] for col in columns]
        if "stripe_account_id" not in column_names:
            conn.execute("ALTER TABLE specialists ADD COLUMN stripe_account_id TEXT")

        conn.execute(
            "UPDATE specialists SET stripe_account_id=? WHERE specialist_id=?",
            (account_id, specialist_id)
        )

    logger.info("Stripe Connect account linked: specialist=%s account_id=%s", specialist_id, account_id)
    return {"specialist_id": specialist_id, "stripe_account_id": account_id, "status": "linked"}

# ─────────────────────────────────────────────
# Pool
# ─────────────────────────────────────────────
@app.get("/api/v1/pool")
async def get_pool():
    return db_pool_metrics()

@app.delete("/api/v1/pool", status_code=204)
async def flush_pool():
    with get_db() as conn:
        conn.execute("DELETE FROM unresolved_pool")

# ─────────────────────────────────────────────
# Mock AI Service Endpoints
# ─────────────────────────────────────────────
@app.post("/api/v1/ai/analyze-backlog")
async def mock_analyze_backlog():
    """
    Mock endpoint for backlog pattern analysis (TASK 1).
    Analyzes raw tenant logs to identify recurring issues.
    Returns a skill definition that can be deployed.
    """
    try:
        # Get logs from the pool
        snapshot = db_pool_drain()
        
        if len(snapshot) < 3:
            # Re-queue the logs
            for msg in snapshot:
                db_pool_add(msg)
            return JSONResponse(
                status_code=202,
                content={
                    "status": "skipped",
                    "message": f"Need at least 3 logs for analysis, got {len(snapshot)}"
                }
            )
        
        # Use the mock AI service
        skill_data = await analyze_backlog_pattern(snapshot)
        
        # Validate the skill definition
        from ai_service import validate_skill_definition
        validate_skill_definition(skill_data)
        
        # Create the skill in the database
        now = _now()
        skill = Skill(
            skill_id=skill_data["skill_id"],
            skill_name=skill_data["skill_name"],
            description=skill_data["description"],
            response_script=skill_data["response_script"],
            status="PENDING_APPROVAL",
            created_at=now,
            updated_at=now,
            specialist_category=skill_data["issue_type"],
            price_eur=float(skill_data["quote_amount"]),
        )
        db_upsert_skill(skill)
        
        logger.info("Mock AI generated skill: %s", skill.skill_id)
        
        return {
            "status": "success",
            "skill": skill_data,
            "message": f"Generated skill '{skill_data['skill_name']}' from {len(snapshot)} logs"
        }
        
    except ValueError as e:
        return JSONResponse(status_code=400, content={"error": str(e)})
    except Exception as e:
        logger.exception("Mock backlog analysis failed: %s", e)
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.post("/api/v1/ai/route-message")
async def mock_route_message(message: str):
    """
    Mock endpoint for live conversation routing (TASK 2).
    Routes a tenant message to matching active skill.
    Returns skill_id if matched, or "UNKNOWN".
    """
    try:
        active_skills = db_get_active_skills()
        
        if not active_skills:
            return {"result": "UNKNOWN", "reason": "No active skills available"}
        
        result = await route_conversation(message, active_skills)
        
        logger.info("Mock AI routing: message='%s' -> result='%s'", message[:50], result)
        
        return {"result": result}
        
    except Exception as e:
        logger.exception("Mock message routing failed: %s", e)
        return JSONResponse(status_code=500, content={"error": str(e)})


# ─────────────────────────────────────────────
# AI Cron — generate new Skill from pool
# ─────────────────────────────────────────────
@app.post("/api/v1/cron/analyze")
async def trigger_analysis():
    """
    Flywheel Step 1: Pool has >= threshold unresolved issues.
    AI clusters them → creates a REQUIRES_EXPERT_VALIDATION skill draft.
    A specialist visit (via Stripe) is needed to verify and activate it.
    """
    metrics = db_pool_metrics()
    count   = metrics["unresolved_count"]
    if count < POOL_ANALYSIS_THRESHOLD:
        return JSONResponse(status_code=202, content={
            "status":  "skipped",
            "message": f"Pool has {count} items; need {POOL_ANALYSIS_THRESHOLD}.",
        })

    snapshot = db_pool_drain()

    # Also classify the specialist category from the messages
    combined_message = " ".join(snapshot)
    category = await classify_category(combined_message)
    cat_info = SPECIALIST_CATEGORIES[category]

    prompt = f"""You are an elite AI system generating automated property support skills.

Unresolved tenant queries:
{json.dumps(snapshot, ensure_ascii=False, indent=2)}

Identify the single most common issue. Return ONLY a raw JSON object with these exact keys:
- skill_id        : short unique lowercase identifier with underscores
- skill_name      : professional human-readable title
- description     : one sentence describing what this skill solves
- response_script : precise step-by-step resolution in plain English for the tenant

Output ONLY the JSON. No markdown, no prose."""

    raw = ""
    try:
        raw  = await ollama_chat(
            [{"role": "user", "content": prompt}],
            temperature=0.2,
            timeout=OLLAMA_TIMEOUT_ANALYZE,
        )
        data = json.loads(_strip_llm(raw))

        missing = {"skill_id", "skill_name", "description", "response_script"} - data.keys()
        if missing:
            raise ValueError(f"Missing keys: {missing}")

        now = _now()
        # Create as REQUIRES_EXPERT_VALIDATION — needs specialist visit + payment
        s = Skill(
            skill_id=data["skill_id"],
            skill_name=data["skill_name"],
            description=data["description"],
            response_script=data["response_script"],
            status="REQUIRES_EXPERT_VALIDATION",
            specialist_category=category,
            price_eur=float(cat_info["price_eur"]),
            created_at=now,
            updated_at=now,
        )
        db_upsert_skill(s)
        logger.info("New skill draft (needs expert validation): %s — category: %s", s.skill_id, category)
        return AnalysisResponse(
            skill=s,
            message=(
                f"Pattern detected. A {cat_info['label']} must verify this fix on-site "
                f"(€{cat_info['price_eur']}). Tenant payment will auto-deploy the skill."
            )
        )

    except json.JSONDecodeError as e:
        logger.error("JSON parse failed. Raw:\n%s", raw)
        for m in snapshot:
            db_pool_add(m)
        raise HTTPException(502, f"LLM returned non-parseable JSON: {e}. Messages re-queued.")
    except Exception as e:
        logger.exception("Analysis failed.")
        for m in snapshot:
            db_pool_add(m)
        raise HTTPException(500, str(e))


@app.post("/api/v1/skills/{skill_id}/dispatch-validate")
async def dispatch_for_validation(skill_id: str):
    """
    Flywheel Step 2: Tenant pays for expert visit to validate the AI-drafted skill.
    Creates Stripe checkout. On payment, webhook auto-promotes skill → PENDING_APPROVAL.
    """
    row = db_get_skill(skill_id)
    if not row:
        raise HTTPException(404, "Skill not found.")
    if row["status"] != "REQUIRES_EXPERT_VALIDATION":
        raise HTTPException(400, f"Skill is '{row['status']}', not REQUIRES_EXPERT_VALIDATION.")

    # Read category/price encoded in the skill (fallback to general)
    category = row.get("specialist_category") or "general"
    # Fallback: try to parse from description prefix if not stored
    if not category or category not in SPECIALIST_CATEGORIES:
        category = "general"
    cat_info  = SPECIALIST_CATEGORIES[category]
    price_eur = float(row.get("price_eur") or cat_info["price_eur"])

    specialist = db_get_available_specialist(category)
    if not specialist:
        raise HTTPException(503, f"No {cat_info['label']} available right now.")

    job = db_create_job(
        tenant_message=f"[Skill Validation] {row['skill_name']}: {row['description']}",
        category=category,
        specialist_id=specialist["specialist_id"],
        specialist_name=specialist["name"],
        price_eur=price_eur,
    )

    # Tag job with the skill_id so the webhook knows which skill to promote
    db_update_job(job["job_id"], linked_skill_id=skill_id)

    session = await stripe_post("/checkout/sessions", {
        "mode":                                        "payment",
        "payment_method_types[]":                      "card",
        "line_items[0][price_data][currency]":         "eur",
        "line_items[0][price_data][unit_amount]":      str(int(price_eur * 100)),
        "line_items[0][price_data][product_data][name]":
            f"{cat_info['emoji']} {cat_info['label']} — Expert Skill Validation",
        "line_items[0][price_data][product_data][description]":
            f"{row['skill_name']}: {row['description'][:300]}",
        "line_items[0][quantity]":                     "1",
        "success_url":   f"{STRIPE_SUCCESS_URL}?session_id={{CHECKOUT_SESSION_ID}}&job_id={job['job_id']}&skill_id={skill_id}",
        "cancel_url":    f"{STRIPE_CANCEL_URL}?job_id={job['job_id']}",
        "metadata[job_id]":          job["job_id"],
        "metadata[skill_id]":        skill_id,
        "metadata[category]":        category,
        "metadata[specialist_id]":   specialist["specialist_id"],
        "metadata[specialist_name]": specialist["name"],
        "metadata[flow]":            "skill_validation",
    })

    db_update_job(job["job_id"], stripe_session_id=session["id"])

    logger.info("Validation dispatch: skill=%s job=%s specialist=%s", skill_id, job["job_id"], specialist["name"])

    return {
        "job_id":       job["job_id"],
        "checkout_url": session["url"],
        "session_id":   session["id"],
        "specialist":   {"name": specialist["name"], "phone": specialist["phone"], "category": cat_info["label"]},
        "price_eur":    price_eur,
        "skill_id":     skill_id,
    }

# ─────────────────────────────────────────────
# WebSocket — Theory chat for demo flow
# ─────────────────────────────────────────────
@app.websocket("/ws/theory")
async def websocket_theory(websocket: WebSocket):
    await websocket.accept()
    logger.info("Theory WS connected.")

    async def log(msg: str):
        await websocket.send_json({"type": "log", "message": msg})

    async def respond(status: str, text: str, extra: dict = {}):
        await websocket.send_json({"type": "response", "status": status, "text": text, **extra})

    try:
        while True:
            data = await websocket.receive_text()
            if not data.strip():
                continue

            await log(f"[Theory processing via {'Mock AI' if USE_MOCK_AI else OLLAMA_MODEL}…]")

            # For demo: Theory always suggests handover to admin
            # In real implementation, this would check for solution skills
            await respond(
                "HANDOVER_SUGGESTED",
                "I need to hand this over to a human admin to help you better.",
                {"handover_ready": True}
            )

    except WebSocketDisconnect:
        logger.info("Theory WS disconnected.")
    except Exception as e:
        logger.exception("Theory WebSocket error: %s", e)

# ─────────────────────────────────────────────
# WebSocket — Admin chat for demo flow
# ─────────────────────────────────────────────
@app.websocket("/ws/admin")
async def websocket_admin(websocket: WebSocket):
    await websocket.accept()
    logger.info("Admin WS connected.")

    async def log(msg: str):
        await websocket.send_json({"type": "log", "message": msg})

    try:
        while True:
            data = await websocket.receive_text()
            if not data.strip():
                continue

            # Admin messages are just logged
            await log(f"[Admin message received: {data[:50]}...]")

    except WebSocketDisconnect:
        logger.info("Admin WS disconnected.")
    except Exception as e:
        logger.exception("Admin WebSocket error: %s", e)

# ─────────────────────────────────────────────
# WebSocket — Legacy tenant routing (kept for compatibility)
# ─────────────────────────────────────────────
@app.websocket("/ws/tenant")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    logger.info("Tenant WS connected.")

    async def log(msg: str):
        await websocket.send_json({"type": "log", "message": msg})

    async def respond(status: str, text: str, extra: dict = {}):
        await websocket.send_json({"type": "response", "status": status, "text": text, **extra})

    try:
        while True:
            data = await websocket.receive_text()
            if not data.strip():
                continue

            await log(f"[Routing via {'Mock AI' if USE_MOCK_AI else OLLAMA_MODEL}…]")

            active = db_get_active_skills()

            # ── Try AI skill routing first ──────────────────
            if active:
                skill_summary = [
                    {"skill_id": s["skill_id"], "description": s["description"]}
                    for s in active
                ]
                routing_prompt = f"""You are a strict intent router for a property management system.

Tenant message: "{data}"

Available skills:
{json.dumps(skill_summary, ensure_ascii=False)}

If the message clearly matches a skill description, respond with ONLY that skill_id.
If no match, respond with ONLY the word UNKNOWN.
One word only. No punctuation, no explanation."""

                try:
                    raw    = await ollama_chat(
                        [{"role": "user", "content": routing_prompt}],
                        temperature=0.0,
                        timeout=OLLAMA_TIMEOUT_ROUTE,
                    )
                    result = re.sub(r"[\"'.\s]", "", raw)
                    if "<think>" in result:
                        result = result.split("</think>")[-1].strip()
                    if result.upper() == "UNKNOWN":
                        result = "UNKNOWN"

                    active_ids = {s["skill_id"] for s in active}

                    if result != "UNKNOWN" and result in active_ids:
                        skill = db_get_skill(result)
                        await log(f"[Matched skill → {skill['skill_id']}]")
                        await respond("AUTO_RESOLVED", skill["response_script"],
                                      {"skill_id": skill["skill_id"]})
                        continue

                except (httpx.TimeoutException, httpx.ConnectError):
                    pass   # fall through to dispatch

            # ── No skill match → classify & prepare dispatch ─
            await log("[No automated solution — classifying issue for specialist dispatch…]")
            db_pool_add(data)

            # Trigger analysis if pool hits threshold
            pool_count = db_pool_metrics()["unresolved_count"]
            if pool_count >= POOL_ANALYSIS_THRESHOLD:
                await log(f"[Pool reached {pool_count} — auto-analysis will trigger]")

            try:
                category = await classify_category(data)
                cat_info = SPECIALIST_CATEGORIES[category]

                await respond(
                    "DISPATCH_REQUIRED",
                    f"I wasn't able to resolve this automatically. "
                    f"A {cat_info['label']} needs to visit your unit.",
                    {
                        "category":    category,
                        "category_label": cat_info["label"],
                        "price_eur":   cat_info["price_eur"],
                        "emoji":       cat_info["emoji"],
                        # Frontend uses this to call POST /api/v1/dispatch
                        # then redirect to Stripe checkout URL
                        "dispatch_ready": True,
                        "tenant_message": data,
                    }
                )
            except Exception as e:
                logger.exception("Category classification failed: %s", e)
                await respond(
                    "HANDOVER",
                    "Unable to process your request automatically. A property manager will contact you shortly."
                )

    except WebSocketDisconnect:
        logger.info("Tenant WS disconnected.")
    except Exception as e:
        logger.exception("WebSocket error: %s", e)

# ─────────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)