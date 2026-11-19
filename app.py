import os
import uuid
from flask import Flask, request, jsonify, send_from_directory
from werkzeug.utils import secure_filename
import database
# import cv_engine  # Uncomment when your CV logic is ready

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

        # --- REPLACE WITH CV ENGINE CALL ---
        # result = cv_engine.analyze_video(filepath, exercise)
        result = {
            "rep_count": 10,
            "stage": "up",
            "accuracy": 86,
            "issues": ["Slight forward lean on rep 4", "Go deeper on squat"]
        }
        # -----------------------------------

        notes = "; ".join(result["issues"]) if result["issues"] else "Good form"
        database.save_session(exercise, result["rep_count"], result["accuracy"], notes)
        return jsonify(result), 200

    else:
        # Live camera poll (file_id is null while Start Camera is active)
        # --- REPLACE WITH LIVE CV STATE ---
        result = {
            "rep_count": 0,
            "stage": "up",
            "accuracy": 92,
            "issues": []
        }
        # ----------------------------------
        return jsonify(result), 200


@app.route("/history", methods=["GET"])
def get_history():
    sessions = database.get_all_sessions()
    return jsonify(sessions), 200


if __name__ == "__main__":
    app.run(debug=True, host="127.0.0.1", port=5000)