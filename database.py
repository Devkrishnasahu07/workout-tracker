"""
database.py — SQLite persistence layer for FitAI Local
Handles users, per-user workout sessions, and dashboard analytics.
"""

import sqlite3
from datetime import datetime, date, timedelta
from typing import Any, Dict, List, Optional
from werkzeug.security import generate_password_hash, check_password_hash

DB_NAME = "workouts.db"


# ---------------------------------------------------------------------------
# Schema init & migration
# ---------------------------------------------------------------------------

def init_db() -> None:
    conn = sqlite3.connect(DB_NAME)
    c = conn.cursor()

    # Users table
    c.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            name            TEXT    NOT NULL,
            email           TEXT    NOT NULL UNIQUE,
            password_hash   TEXT    NOT NULL,
            fitness_goal    TEXT    NOT NULL DEFAULT 'General Fitness',
            daily_rep_target INTEGER NOT NULL DEFAULT 50,
            weight_kg       REAL    NOT NULL DEFAULT 65.0,
            height_cm       REAL    NOT NULL DEFAULT 175.0,
            created_at      TEXT    NOT NULL
        )
    """)

    # Sessions / workouts table
    c.execute("""
        CREATE TABLE IF NOT EXISTS sessions (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id     INTEGER NOT NULL DEFAULT 1,
            date        TEXT    NOT NULL,
            exercise    TEXT    NOT NULL,
            reps        INTEGER NOT NULL,
            accuracy    REAL    NOT NULL,
            notes       TEXT,
            FOREIGN KEY (user_id) REFERENCES users(id)
        )
    """)

    # Safe migration: add user_id to old sessions tables that don't have it
    existing_cols = [row[1] for row in c.execute("PRAGMA table_info(sessions)")]
    if "user_id" not in existing_cols:
        c.execute("ALTER TABLE sessions ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1")

    # Safe migration: add height_cm to old users tables that don't have it
    existing_user_cols = [row[1] for row in c.execute("PRAGMA table_info(users)")]
    if "height_cm" not in existing_user_cols:
        c.execute("ALTER TABLE users ADD COLUMN height_cm REAL NOT NULL DEFAULT 175.0")

    conn.commit()

    # Seed default demo user if absent
    existing = c.execute("SELECT id FROM users WHERE email = ?", ("demo@fitai.local",)).fetchone()
    if not existing:
        c.execute(
            """INSERT INTO users (name, email, password_hash, fitness_goal, daily_rep_target, weight_kg, height_cm, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                "Devkrishna Sahu",
                "demo@fitai.local",
                generate_password_hash("demo123"),
                "Build Muscle",
                50,
                65.0,
                175.0,
                datetime.now().strftime("%Y-%m-%d %H:%M"),
            ),
        )
        conn.commit()

    conn.close()


# ---------------------------------------------------------------------------
# Auth helpers
# ---------------------------------------------------------------------------

def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    conn.close()
    return dict(row) if row else None


def get_user_by_id(user_id: int) -> Optional[Dict[str, Any]]:
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    conn.close()
    return dict(row) if row else None


def create_user(
    name: str,
    email: str,
    password: str,
    fitness_goal: str = "General Fitness",
    daily_rep_target: int = 50,
    weight_kg: float = 65.0,
    height_cm: float = 175.0,
) -> Optional[int]:
    """Create a new user. Returns new user id or None on duplicate email."""
    try:
        conn = sqlite3.connect(DB_NAME)
        cur = conn.execute(
            """INSERT INTO users (name, email, password_hash, fitness_goal, daily_rep_target, weight_kg, height_cm, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                name,
                email,
                generate_password_hash(password),
                fitness_goal,
                daily_rep_target,
                weight_kg,
                height_cm,
                datetime.now().strftime("%Y-%m-%d %H:%M"),
            ),
        )
        conn.commit()
        new_id = cur.lastrowid
        conn.close()
        return new_id
    except sqlite3.IntegrityError:
        return None


def verify_password(user: Dict[str, Any], password: str) -> bool:
    return check_password_hash(user["password_hash"], password)


def update_profile(
    user_id: int,
    name: str,
    fitness_goal: str,
    daily_rep_target: int,
    weight_kg: float,
    height_cm: float = 175.0,
) -> None:
    conn = sqlite3.connect(DB_NAME)
    conn.execute(
        """UPDATE users SET name=?, fitness_goal=?, daily_rep_target=?, weight_kg=?, height_cm=? WHERE id=?""",
        (name, fitness_goal, daily_rep_target, weight_kg, height_cm, user_id),
    )
    conn.commit()
    conn.close()


# ---------------------------------------------------------------------------
# Workout session helpers (all scoped to user_id)
# ---------------------------------------------------------------------------

def save_session(exercise: str, reps: int, accuracy: float, notes: str = "", user_id: int = 1) -> None:
    conn = sqlite3.connect(DB_NAME)
    conn.execute(
        """INSERT INTO sessions (user_id, date, exercise, reps, accuracy, notes)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (user_id, datetime.now().strftime("%Y-%m-%d %H:%M"), exercise, reps, accuracy, notes),
    )
    conn.commit()
    conn.close()


def get_all_sessions(user_id: int = 1) -> List[Dict[str, Any]]:
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT id, date, exercise, reps, accuracy, notes FROM sessions WHERE user_id=? ORDER BY id DESC",
        (user_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def delete_session(session_id: int, user_id: int) -> bool:
    """Delete a specific session belonging to user_id. Returns True if deleted."""
    conn = sqlite3.connect(DB_NAME)
    cur = conn.execute("DELETE FROM sessions WHERE id=? AND user_id=?", (session_id, user_id))
    conn.commit()
    deleted = cur.rowcount > 0
    conn.close()
    return deleted


def clear_all_sessions(user_id: int) -> int:
    """Clear all workout sessions for user_id. Returns count of deleted rows."""
    conn = sqlite3.connect(DB_NAME)
    cur = conn.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
    conn.commit()
    count = cur.rowcount
    conn.close()
    return count


def seed_demo_sessions(user_id: int) -> int:
    """
    Inserts 6 realistic sample calisthenics sessions (Squat, Push-up, Pull-up,
    Lunge, Plank, Jumping Jacks) spread across the last 5 days for user_id.
    """
    now = datetime.now()
    samples = [
        # (days_ago, hours_ago, exercise, reps, accuracy, notes)
        (4, 4, "squat", 25, 92.0, "Great depth on all reps; clean tempo"),
        (3, 3, "pushup", 20, 88.0, "Slight elbow flare on final 3 reps"),
        (2, 5, "pullup", 8, 95.0, "Full dead hang to chin above bar"),
        (2, 2, "lunge", 18, 90.0, "Good balance and vertical torso"),
        (1, 3, "plank", 60, 96.0, "Solid 60-second isometric hold, back straight"),
        (0, 1, "jumping_jacks", 45, 94.0, "Full arm extension overhead; high cadence"),
    ]
    conn = sqlite3.connect(DB_NAME)
    for days_ago, hours_ago, ex, reps, acc, notes in samples:
        sess_dt = (now - timedelta(days=days_ago, hours=hours_ago)).strftime("%Y-%m-%d %H:%M")
        conn.execute(
            """INSERT INTO sessions (user_id, date, exercise, reps, accuracy, notes)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (user_id, sess_dt, ex, reps, acc, notes),
        )
    conn.commit()
    conn.close()
    return len(samples)


# ---------------------------------------------------------------------------
# Dashboard analytics (all scoped to user_id)
# ---------------------------------------------------------------------------

def get_dashboard_stats(user_id: int) -> Dict[str, Any]:
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row

    # Total sessions & reps
    row = conn.execute(
        "SELECT COUNT(*) AS total_sessions, COALESCE(SUM(reps), 0) AS total_reps FROM sessions WHERE user_id=?",
        (user_id,),
    ).fetchone()
    total_sessions = row["total_sessions"]
    total_reps = row["total_reps"]

    # Average accuracy (sessions with reps > 0)
    acc_row = conn.execute(
        "SELECT AVG(accuracy) AS avg_acc FROM sessions WHERE user_id=? AND reps > 0",
        (user_id,),
    ).fetchone()
    avg_accuracy = round(acc_row["avg_acc"] or 0.0, 1)

    # Today's reps
    today_str = date.today().strftime("%Y-%m-%d")
    today_row = conn.execute(
        "SELECT COALESCE(SUM(reps), 0) AS today_reps FROM sessions WHERE user_id=? AND date LIKE ?",
        (user_id, f"{today_str}%"),
    ).fetchone()
    today_reps = today_row["today_reps"]

    # Streak calculation — count consecutive calendar days with at least one session
    dates_rows = conn.execute(
        "SELECT DISTINCT substr(date, 1, 10) AS d FROM sessions WHERE user_id=? ORDER BY d DESC",
        (user_id,),
    ).fetchall()
    streak = 0
    if dates_rows:
        check = date.today()
        for r in dates_rows:
            d = date.fromisoformat(r["d"])
            if d == check or d == check - timedelta(days=1) and streak == 0:
                # allow today or yesterday as streak start
                if d >= check - timedelta(days=1):
                    streak += 1
                    check = d - timedelta(days=1)
                else:
                    break
            elif d == check:
                streak += 1
                check = d - timedelta(days=1)
            else:
                break

    # Estimated calories: ~0.5 kcal per rep (rough, universal estimate)
    est_calories = round(total_reps * 0.5)

    # Personal best reps per exercise
    pb_rows = conn.execute(
        """SELECT exercise, MAX(reps) AS best_reps
           FROM sessions WHERE user_id=?
           GROUP BY exercise""",
        (user_id,),
    ).fetchall()
    personal_bests: Dict[str, int] = {r["exercise"]: r["best_reps"] for r in pb_rows}

    # 7-day chart data: reps and avg accuracy per day
    seven_days: List[Dict[str, Any]] = []
    for i in range(6, -1, -1):
        day = date.today() - timedelta(days=i)
        day_str = day.strftime("%Y-%m-%d")
        dr = conn.execute(
            "SELECT COALESCE(SUM(reps),0) AS reps, AVG(accuracy) AS acc FROM sessions WHERE user_id=? AND date LIKE ?",
            (user_id, f"{day_str}%"),
        ).fetchone()
        seven_days.append({
            "label": day.strftime("%a"),
            "reps": dr["reps"],
            "accuracy": round(dr["acc"] or 0.0, 1),
        })

    conn.close()

    return {
        "total_sessions": total_sessions,
        "total_reps": total_reps,
        "avg_accuracy": avg_accuracy,
        "today_reps": today_reps,
        "streak": streak,
        "est_calories": est_calories,
        "personal_bests": personal_bests,
        "seven_days": seven_days,
    }
