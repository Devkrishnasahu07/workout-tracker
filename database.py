import sqlite3
from datetime import datetime

DB_NAME = "workouts.db"

def init_db():
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            exercise TEXT NOT NULL,
            reps INTEGER NOT NULL,
            accuracy REAL NOT NULL,
            notes TEXT
        )
    """)
    conn.commit()
    conn.close()

def save_session(exercise, reps, accuracy, notes=""):
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    date_str = datetime.now().strftime("%Y-%m-%d %H:%M")
    cursor.execute("""
        INSERT INTO sessions (date, exercise, reps, accuracy, notes)
        VALUES (?, ?, ?, ?, ?)
    """, (date_str, exercise, reps, accuracy, notes))
    conn.commit()
    conn.close()

def get_all_sessions():
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    cursor.execute("SELECT date, exercise, reps, accuracy, notes FROM sessions ORDER BY id DESC")
    rows = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return rows