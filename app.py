import os
import uuid
from flask import Flask, request, jsonify, send_from_directory
from werkzeug.utils import secure_filename
import database
import cv_engine

# Serves index.html, style.css, and app.js directly from your project folder
app = Flask(__name__, static_folder=".", static_url_path="")

UPLOAD_FOLDER = "uploads"
os.makedirs(UPLOAD_FOLDER, exist_ok=True)
database.init_db()

# Maps file_id -> saved file path
UPLOADED_FILES = {}


@app.route("/")
def serve_index():
    return send_from_directory(".", "index.html")


@app.route("/upload", methods=["POST"])
def upload_video():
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
    data = request.get_json(silent=True) or {}
    file_id = data.get("file_id")
    exercise = data.get("exercise", "squat")

    if file_id:
        # Uploaded video analysis
        filepath = UPLOADED_FILES.get(file_id)
        if not filepath or not os.path.exists(filepath):
            return jsonify({"error": "Uploaded file not found"}), 404

        result = cv_engine.analyze_video(filepath, exercise)

        issues = result.get("issues")
        notes = "; ".join(str(i) for i in issues) if isinstance(issues, list) and issues else "Good form"
        database.save_session(exercise, result["rep_count"], result["accuracy"], notes)
        return jsonify(result), 200

    else:
        # Live camera frame analysis
        frame_base64 = data.get("frame")
        if frame_base64:
            result = cv_engine.live_analyzer.analyze_frame(frame_base64, exercise)
        else:
            result = {
                "rep_count": int(cv_engine.live_analyzer.rep_count),
                "stage": str(cv_engine.live_analyzer.stage),
                "accuracy": int(cv_engine.live_analyzer.get_accuracy()),
                "issues": cv_engine.live_analyzer.get_issues(),
                "landmarks": [],
            }
        return jsonify(result), 200


@app.route("/reset", methods=["POST"])
def reset_live():
    # If a live workout was active with reps > 0, log it to the database
    if cv_engine.live_analyzer.rep_count > 0:
        exercise = cv_engine.live_analyzer.current_exercise or "squat"
        issues = cv_engine.live_analyzer.get_issues()
        notes = "; ".join(str(i) for i in issues) if issues else "Good form"
        database.save_session(
            exercise,
            cv_engine.live_analyzer.rep_count,
            cv_engine.live_analyzer.get_accuracy(),
            notes,
        )
    cv_engine.live_analyzer.reset()
    return jsonify({
        "status": "reset",
        "rep_count": 0,
        "stage": "up",
        "accuracy": 100,
        "issues": [],
        "landmarks": [],
    }), 200


@app.route("/history", methods=["GET"])
def get_history():
    sessions = database.get_all_sessions()
    return jsonify(sessions), 200


if __name__ == "__main__":
    app.run(debug=True, host="127.0.0.1", port=5000)