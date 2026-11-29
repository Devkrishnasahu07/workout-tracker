"""
app.py — FitAI Local Flask application
Handles auth, CV workout analysis, and dashboard analytics.
100% offline — no external APIs or CDNs.
"""

import os
import uuid
from typing import Any, Dict

from flask import Flask, request, jsonify, send_from_directory, session
from werkzeug.utils import secure_filename

import database
import cv_engine

# ---------------------------------------------------------------------------
# App setup
# ---------------------------------------------------------------------------

app = Flask(__name__, static_folder=".", static_url_path="")
app.secret_key = "fitai-local-secret-key-2026"  # local only — no external exposure

UPLOAD_FOLDER = "uploads"
os.makedirs(UPLOAD_FOLDER, exist_ok=True)
database.init_db()

# Maps file_id -> saved file path (in-memory, session-local)
UPLOADED_FILES: Dict[str, str] = {}


# ---------------------------------------------------------------------------
# Helper: current user_id from session
# ---------------------------------------------------------------------------

def _get_uid() -> int:
    return int(session.get("user_id", 1))


def _require_auth():
    """Return 401 JSON if not logged in, else None."""
    if "user_id" not in session:
        return jsonify({"error": "Not authenticated"}), 401
    return None


# ---------------------------------------------------------------------------
# Static / index
# ---------------------------------------------------------------------------

@app.route("/")
def serve_index():
    return send_from_directory(".", "index.html")


@app.route("/static/<path:filename>")
def serve_static(filename: str):
    return send_from_directory(".", filename)


# ---------------------------------------------------------------------------
# Auth routes & BMI
# ---------------------------------------------------------------------------

def calculate_bmi_info(weight_kg: float, height_cm: float) -> Dict[str, Any]:
    """Calculate BMI and category.
    Underweight < 18.5, Normal 18.5–24.9, Overweight 25–29.9, Obese >= 30.
    """
    if height_cm <= 0 or weight_kg <= 0:
        return {"bmi": None, "bmi_category": "—"}
    height_m = height_cm / 100.0
    bmi = round(weight_kg / (height_m ** 2), 1)
    if bmi < 18.5:
        category = "Underweight"
    elif bmi < 25.0:
        category = "Normal"
    elif bmi < 30.0:
        category = "Overweight"
    else:
        category = "Obese"
    return {"bmi": bmi, "bmi_category": category}


def _safe_user(user: Dict[str, Any]) -> Dict[str, Any]:
    """Strip password_hash and compute bmi and bmi_category before sending to client."""
    safe: Dict[str, Any] = {k: v for k, v in user.items() if k != "password_hash"}
    try:
        weight_kg = float(safe.get("weight_kg", 65.0) or 65.0)
    except (ValueError, TypeError):
        weight_kg = 65.0
    try:
        height_cm = float(safe.get("height_cm", 175.0) or 175.0)
    except (ValueError, TypeError):
        height_cm = 175.0

    bmi_info = calculate_bmi_info(weight_kg, height_cm)
    safe["weight_kg"] = weight_kg
    safe["height_cm"] = height_cm
    safe["bmi"] = bmi_info["bmi"]
    safe["bmi_category"] = bmi_info["bmi_category"]
    return safe


@app.route("/api/register", methods=["POST"])
def api_register():
    data = request.get_json(silent=True) or {}
    name: str = str(data.get("name", "")).strip()
    email: str = str(data.get("email", "")).strip().lower()
    password: str = str(data.get("password", ""))
    fitness_goal: str = str(data.get("fitness_goal", "General Fitness")).strip()
    try:
        daily_rep_target: int = int(data.get("daily_rep_target", 50))
    except (ValueError, TypeError):
        daily_rep_target = 50
    try:
        weight_kg: float = float(data.get("weight_kg", 65.0))
    except (ValueError, TypeError):
        weight_kg = 65.0
    try:
        height_cm: float = float(data.get("height_cm", 175.0))
    except (ValueError, TypeError):
        height_cm = 175.0

    if not name or not email or not password:
        return jsonify({"error": "Name, email and password are required"}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters"}), 400

    new_id = database.create_user(
        name=name,
        email=email,
        password=password,
        fitness_goal=fitness_goal,
        daily_rep_target=daily_rep_target,
        weight_kg=weight_kg,
        height_cm=height_cm,
    )
    if new_id is None:
        return jsonify({"error": "Email already registered"}), 409

    session["user_id"] = new_id
    session.permanent = True
    user = database.get_user_by_id(new_id)
    if user is None:
        return jsonify({"error": "User not found after creation"}), 500
    return jsonify(_safe_user(user)), 201


@app.route("/api/login", methods=["POST"])
def api_login():
    data = request.get_json(silent=True) or {}
    email: str = str(data.get("email", "")).strip().lower()
    password: str = str(data.get("password", ""))

    user = database.get_user_by_email(email)
    if not user or not database.verify_password(user, password):
        return jsonify({"error": "Invalid email or password"}), 401

    session["user_id"] = user["id"]
    session.permanent = True
    return jsonify(_safe_user(user)), 200


@app.route("/api/logout", methods=["POST"])
def api_logout():
    session.clear()
    return jsonify({"status": "logged out"}), 200


@app.route("/api/me", methods=["GET"])
def api_me():
    guard = _require_auth()
    if guard:
        return guard
    uid = _get_uid()
    user = database.get_user_by_id(uid)
    if not user:
        session.clear()
        return jsonify({"error": "User not found"}), 404
    stats = database.get_dashboard_stats(uid)
    result: Dict[str, Any] = {**_safe_user(user), "stats": stats}
    return jsonify(result), 200


@app.route("/api/profile", methods=["POST"])
def api_profile():
    guard = _require_auth()
    if guard:
        return guard
    uid = _get_uid()
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    fitness_goal = str(data.get("fitness_goal", "General Fitness")).strip()
    try:
        daily_rep_target = int(data.get("daily_rep_target", 50))
    except (ValueError, TypeError):
        daily_rep_target = 50
    try:
        weight_kg = float(data.get("weight_kg", 65.0))
    except (ValueError, TypeError):
        weight_kg = 65.0
    try:
        height_cm = float(data.get("height_cm", 175.0))
    except (ValueError, TypeError):
        height_cm = 175.0

    if not name:
        return jsonify({"error": "Name cannot be empty"}), 400

    database.update_profile(uid, name, fitness_goal, daily_rep_target, weight_kg, height_cm)
    user = database.get_user_by_id(uid)
    if user is None:
        return jsonify({"error": "User not found"}), 404
    return jsonify(_safe_user(user)), 200


# ---------------------------------------------------------------------------
# Workout upload & analysis (auth-scoped)
# ---------------------------------------------------------------------------

@app.route("/upload", methods=["POST"])
def upload_video():
    guard = _require_auth()
    if guard:
        return guard

    if "video" not in request.files:
        return jsonify({"error": "No video file provided"}), 400

    file = request.files["video"]
    if not file.filename:
        return jsonify({"error": "Empty filename"}), 400

    file_id = str(uuid.uuid4())
    safe_name = f"{file_id}_{secure_filename(file.filename)}"
    filepath = os.path.join(UPLOAD_FOLDER, safe_name)
    file.save(filepath)

    UPLOADED_FILES[file_id] = filepath
    return jsonify({"file_id": file_id}), 200


@app.route("/analyze", methods=["POST"])
def analyze_workout():
    guard = _require_auth()
    if guard:
        return guard

    uid = _get_uid()
    data = request.get_json(silent=True) or {}
    file_id = data.get("file_id")
    exercise: str = str(data.get("exercise", "squat"))

    if file_id:
        # Uploaded video analysis
        filepath = UPLOADED_FILES.get(str(file_id))
        if not filepath or not os.path.exists(filepath):
            return jsonify({"error": "Uploaded file not found"}), 404

        result = cv_engine.analyze_video(filepath, exercise)

        issues = result.get("issues")
        notes = "; ".join(issues) if isinstance(issues, list) and issues else "Good form"
        database.save_session(exercise, result["rep_count"], result["accuracy"], notes, uid)
        return jsonify(result), 200

    else:
        # Live camera frame analysis
        frame_base64 = data.get("frame")
        if frame_base64:
            result = cv_engine.live_analyzer.analyze_frame(str(frame_base64), exercise)
        else:
            result = {
                "rep_count": cv_engine.live_analyzer.rep_count,
                "stage": cv_engine.live_analyzer.stage,
                "accuracy": cv_engine.live_analyzer.get_accuracy(),
                "issues": cv_engine.live_analyzer.get_issues(),
                "landmarks": [],
                "angle": None,
                "active_joint": None,
            }
        return jsonify(result), 200


@app.route("/reset", methods=["POST"])
def reset_live():
    guard = _require_auth()
    if guard:
        return guard

    uid = _get_uid()
    if cv_engine.live_analyzer.rep_count > 0:
        exercise = cv_engine.live_analyzer.current_exercise or "squat"
        issues = cv_engine.live_analyzer.get_issues()
        notes = "; ".join(issues) if issues else "Good form"
        database.save_session(
            exercise,
            cv_engine.live_analyzer.rep_count,
            cv_engine.live_analyzer.get_accuracy(),
            notes,
            uid,
        )
    cv_engine.live_analyzer.reset()
    return jsonify({
        "status": "reset",
        "rep_count": 0,
        "stage": "up",
        "accuracy": 100,
        "issues": [],
        "landmarks": [],
        "angle": None,
        "active_joint": None,
    }), 200


# ---------------------------------------------------------------------------
# History & Sample Data (auth-scoped)
# ---------------------------------------------------------------------------

@app.route("/history", methods=["GET"])
def get_history():
    guard = _require_auth()
    if guard:
        return guard
    uid = _get_uid()
    sessions = database.get_all_sessions(uid)
    return jsonify(sessions), 200


@app.route("/api/history/<int:workout_id>", methods=["DELETE"])
def api_delete_history(workout_id: int):
    guard = _require_auth()
    if guard:
        return guard
    uid = _get_uid()
    success = database.delete_session(workout_id, uid)
    if not success:
        return jsonify({"error": "Workout session not found"}), 404
    return jsonify({"status": "deleted", "id": workout_id}), 200


@app.route("/api/history/clear", methods=["POST", "DELETE"])
def api_clear_history():
    guard = _require_auth()
    if guard:
        return guard
    uid = _get_uid()
    count = database.clear_all_sessions(uid)
    return jsonify({"status": "cleared", "count": count}), 200


@app.route("/api/seed-demo", methods=["POST"])
def api_seed_demo():
    guard = _require_auth()
    if guard:
        return guard
    uid = _get_uid()
    count = database.seed_demo_sessions(uid)
    return jsonify({"status": "seeded", "count": count}), 200


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    app.run(debug=True, host="127.0.0.1", port=5000)
