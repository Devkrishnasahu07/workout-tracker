"""
cv_engine.py - Computer Vision Engine for AI Workout Form & Rep Tracker
100% local processing using OpenCV, MediaPipe, and NumPy (no external APIs).
"""

import os
import base64
import cv2
import numpy as np
import mediapipe as mp

# MediaPipe Tasks imports
try:
    from mediapipe.tasks.python.vision import PoseLandmarker, PoseLandmarkerOptions
    from mediapipe.tasks.python.core.base_options import BaseOptions
    HAS_TASKS = True
except ImportError:
    HAS_TASKS = False

# Landmark indices for MediaPipe Pose (standard 33 landmarks)
NOSE = 0
LEFT_SHOULDER = 11
RIGHT_SHOULDER = 12
LEFT_ELBOW = 13
RIGHT_ELBOW = 14
LEFT_WRIST = 15
RIGHT_WRIST = 16
LEFT_HIP = 23
RIGHT_HIP = 24
LEFT_KNEE = 25
RIGHT_KNEE = 26
LEFT_ANKLE = 27
RIGHT_ANKLE = 28

MODEL_FILENAME = "pose_landmarker_lite.task"
VISIBILITY_THRESHOLD = 0.6


def get_model_path():
    """Locate the pose landmarker model file."""
    base_dir = os.path.dirname(os.path.abspath(__file__))
    path = os.path.join(base_dir, MODEL_FILENAME)
    if os.path.exists(path):
        return path
    cwd_path = os.path.join(os.getcwd(), MODEL_FILENAME)
    if os.path.exists(cwd_path):
        return cwd_path
    return path


def calculate_angle(a, b, c):
    """
    Calculates the 2D joint angle at vertex b formed by points a, b, c
    using NumPy trigonometry (arctan2).
    
    a, b, c: [x, y] coordinates (array-like)
    Returns: angle in degrees in the range [0.0, 180.0]
    """
    a = np.array(a, dtype=np.float64)
    b = np.array(b, dtype=np.float64)
    c = np.array(c, dtype=np.float64)

    radians = np.arctan2(c[1] - b[1], c[0] - b[0]) - np.arctan2(a[1] - b[1], a[0] - b[0])
    angle = np.abs(np.degrees(radians))
    if angle > 180.0:
        angle = 360.0 - angle
    return float(angle)


def _get_landmark_coords(landmark):
    """Extract [x, y] from a MediaPipe landmark."""
    return np.array([landmark.x, landmark.y], dtype=np.float64)


def _get_landmark_visibility(landmark):
    """Safely extract visibility or presence confidence."""
    if hasattr(landmark, "visibility") and landmark.visibility is not None:
        return float(landmark.visibility)
    if hasattr(landmark, "presence") and landmark.presence is not None:
        return float(landmark.presence)
    return 1.0


def _init_detector():
    """
    Initializes the MediaPipe pose landmarker with higher confidence
    (min_pose_detection_confidence=0.65, min_tracking_confidence=0.65).
    """
    model_path = get_model_path()
    if HAS_TASKS and os.path.exists(model_path):
        options = PoseLandmarkerOptions(
            base_options=BaseOptions(model_asset_path=model_path),
            num_poses=1,
            min_pose_detection_confidence=0.65,
            min_tracking_confidence=0.65,
        )
        detector = PoseLandmarker.create_from_options(options)
        return detector, "tasks"
    elif hasattr(mp, "solutions") and hasattr(mp.solutions, "pose"):
        detector = mp.solutions.pose.Pose(
            static_image_mode=False,
            model_complexity=1,
            min_detection_confidence=0.65,
            min_tracking_confidence=0.65,
        )
        return detector, "solutions"
    else:
        raise RuntimeError(
            f"MediaPipe Pose detector could not be initialized. Missing model at: {model_path}"
        )


def evaluate_frame_pose(landmarks, exercise="squat"):
    """
    Evaluates joint angles and form issues for a single set of landmarks.
    Enforces that required joints have visibility >= 0.6.

    Returns:
        (is_visible, primary_angle, frame_issues)
    """
    exercise = (exercise or "squat").lower().strip()
    frame_issues = []

    if exercise == "pushup":
        # Required joints: shoulder, elbow, wrist
        vis_l_s = _get_landmark_visibility(landmarks[LEFT_SHOULDER])
        vis_l_e = _get_landmark_visibility(landmarks[LEFT_ELBOW])
        vis_l_w = _get_landmark_visibility(landmarks[LEFT_WRIST])
        left_valid = (
            vis_l_s >= VISIBILITY_THRESHOLD
            and vis_l_e >= VISIBILITY_THRESHOLD
            and vis_l_w >= VISIBILITY_THRESHOLD
        )

        vis_r_s = _get_landmark_visibility(landmarks[RIGHT_SHOULDER])
        vis_r_e = _get_landmark_visibility(landmarks[RIGHT_ELBOW])
        vis_r_w = _get_landmark_visibility(landmarks[RIGHT_WRIST])
        right_valid = (
            vis_r_s >= VISIBILITY_THRESHOLD
            and vis_r_e >= VISIBILITY_THRESHOLD
            and vis_r_w >= VISIBILITY_THRESHOLD
        )

        if not left_valid and not right_valid:
            return False, None, ["Position full body in camera frame"]

        left_angle = None
        if left_valid:
            left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
            left_elbow = _get_landmark_coords(landmarks[LEFT_ELBOW])
            left_wrist = _get_landmark_coords(landmarks[LEFT_WRIST])
            left_angle = calculate_angle(left_shoulder, left_elbow, left_wrist)

        right_angle = None
        if right_valid:
            right_shoulder = _get_landmark_coords(landmarks[RIGHT_SHOULDER])
            right_elbow = _get_landmark_coords(landmarks[RIGHT_ELBOW])
            right_wrist = _get_landmark_coords(landmarks[RIGHT_WRIST])
            right_angle = calculate_angle(right_shoulder, right_elbow, right_wrist)

        if left_valid and right_valid:
            avg_vis_l = (vis_l_s + vis_l_e + vis_l_w) / 3.0
            avg_vis_r = (vis_r_s + vis_r_e + vis_r_w) / 3.0
            if avg_vis_l > avg_vis_r + 0.15:
                primary_angle = left_angle
            elif avg_vis_r > avg_vis_l + 0.15:
                primary_angle = right_angle
            else:
                primary_angle = min(left_angle, right_angle)
        elif left_valid:
            primary_angle = left_angle
        else:
            primary_angle = right_angle

        # Posture check: straight body line (shoulder-hip-ankle)
        vis_l_hip = _get_landmark_visibility(landmarks[LEFT_HIP])
        vis_l_ankle = _get_landmark_visibility(landmarks[LEFT_ANKLE])
        if (
            vis_l_s >= VISIBILITY_THRESHOLD
            and vis_l_hip >= VISIBILITY_THRESHOLD
            and vis_l_ankle >= VISIBILITY_THRESHOLD
        ):
            left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
            left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
            left_ankle = _get_landmark_coords(landmarks[LEFT_ANKLE])
            body_angle = calculate_angle(left_shoulder, left_hip, left_ankle)
            if body_angle < 145.0:
                frame_issues.append("Keep back straight: avoid sagging or piking hips")

    elif exercise == "lunge":
        # Required joints: front hip, knee, ankle
        vis_l_h = _get_landmark_visibility(landmarks[LEFT_HIP])
        vis_l_k = _get_landmark_visibility(landmarks[LEFT_KNEE])
        vis_l_a = _get_landmark_visibility(landmarks[LEFT_ANKLE])
        left_valid = (
            vis_l_h >= VISIBILITY_THRESHOLD
            and vis_l_k >= VISIBILITY_THRESHOLD
            and vis_l_a >= VISIBILITY_THRESHOLD
        )

        vis_r_h = _get_landmark_visibility(landmarks[RIGHT_HIP])
        vis_r_k = _get_landmark_visibility(landmarks[RIGHT_KNEE])
        vis_r_a = _get_landmark_visibility(landmarks[RIGHT_ANKLE])
        right_valid = (
            vis_r_h >= VISIBILITY_THRESHOLD
            and vis_r_k >= VISIBILITY_THRESHOLD
            and vis_r_a >= VISIBILITY_THRESHOLD
        )

        if not left_valid and not right_valid:
            return False, None, ["Position full body in camera frame"]

        left_angle = None
        if left_valid:
            left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
            left_knee = _get_landmark_coords(landmarks[LEFT_KNEE])
            left_ankle = _get_landmark_coords(landmarks[LEFT_ANKLE])
            left_angle = calculate_angle(left_hip, left_knee, left_ankle)

        right_angle = None
        if right_valid:
            right_hip = _get_landmark_coords(landmarks[RIGHT_HIP])
            right_knee = _get_landmark_coords(landmarks[RIGHT_KNEE])
            right_ankle = _get_landmark_coords(landmarks[RIGHT_ANKLE])
            right_angle = calculate_angle(right_hip, right_knee, right_ankle)

        if left_valid and right_valid:
            primary_angle = min(left_angle, right_angle)
        elif left_valid:
            primary_angle = left_angle
        else:
            primary_angle = right_angle

    else:
        # Squat: Hip, Knee, Ankle
        vis_l_h = _get_landmark_visibility(landmarks[LEFT_HIP])
        vis_l_k = _get_landmark_visibility(landmarks[LEFT_KNEE])
        vis_l_a = _get_landmark_visibility(landmarks[LEFT_ANKLE])
        left_valid = (
            vis_l_h >= VISIBILITY_THRESHOLD
            and vis_l_k >= VISIBILITY_THRESHOLD
            and vis_l_a >= VISIBILITY_THRESHOLD
        )

        vis_r_h = _get_landmark_visibility(landmarks[RIGHT_HIP])
        vis_r_k = _get_landmark_visibility(landmarks[RIGHT_KNEE])
        vis_r_a = _get_landmark_visibility(landmarks[RIGHT_ANKLE])
        right_valid = (
            vis_r_h >= VISIBILITY_THRESHOLD
            and vis_r_k >= VISIBILITY_THRESHOLD
            and vis_r_a >= VISIBILITY_THRESHOLD
        )

        if not left_valid and not right_valid:
            return False, None, ["Position full body in camera frame"]

        left_angle = None
        if left_valid:
            left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
            left_knee = _get_landmark_coords(landmarks[LEFT_KNEE])
            left_ankle = _get_landmark_coords(landmarks[LEFT_ANKLE])
            left_angle = calculate_angle(left_hip, left_knee, left_ankle)

        right_angle = None
        if right_valid:
            right_hip = _get_landmark_coords(landmarks[RIGHT_HIP])
            right_knee = _get_landmark_coords(landmarks[RIGHT_KNEE])
            right_ankle = _get_landmark_coords(landmarks[RIGHT_ANKLE])
            right_angle = calculate_angle(right_hip, right_knee, right_ankle)

        if left_valid and right_valid:
            avg_vis_l = (vis_l_h + vis_l_k + vis_l_a) / 3.0
            avg_vis_r = (vis_r_h + vis_r_k + vis_r_a) / 3.0
            if avg_vis_l > avg_vis_r + 0.15:
                primary_angle = left_angle
            elif avg_vis_r > avg_vis_l + 0.15:
                primary_angle = right_angle
            else:
                primary_angle = min(left_angle, right_angle)
        elif left_valid:
            primary_angle = left_angle
        else:
            primary_angle = right_angle

        # Form check: torso excessive forward lean if shoulder also visible
        vis_l_s = _get_landmark_visibility(landmarks[LEFT_SHOULDER])
        if vis_l_s >= VISIBILITY_THRESHOLD and vis_l_h >= VISIBILITY_THRESHOLD:
            left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
            left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
            vertical_ref = np.array([left_hip[0], left_hip[1] - 0.5])
            torso_lean = calculate_angle(left_shoulder, left_hip, vertical_ref)
            if torso_lean > 50.0 and primary_angle < 120.0:
                frame_issues.append("Excessive forward lean: keep chest upright")

    return True, primary_angle, frame_issues


class LiveAnalyzer:
    """
    Stateful real-time live webcam pose analyzer.
    Tracks repetitions, stages, accuracy, and form issues across frames.
    Includes landmark visibility verification and 3-frame moving average smoothing.
    """

    def __init__(self):
        self.detector, self.detector_type = _init_detector()
        self.reset()

    def reset(self):
        """Resets all live tracking states, rep counts, and angle history."""
        self.rep_count = 0
        self.clean_reps = 0
        self.flagged_reps = 0
        self.stage = "up"
        self.min_angle_in_cycle = float("inf")
        self.rep_issues = []
        self.all_issues = []
        self.angle_history = []
        self.current_exercise = None

    def get_accuracy(self):
        """Computes current session integer accuracy (0-100)."""
        total_reps = self.clean_reps + self.flagged_reps
        if total_reps > 0:
            acc = int(round((self.clean_reps / total_reps) * 100))
            return max(0, min(100, acc))
        return 100 if not self.all_issues else 75

    def get_issues(self):
        """Returns unique issues collected so far."""
        return list(dict.fromkeys(self.all_issues))

    def analyze_frame(self, base64_image, exercise="squat"):
        """
        Decodes a base64 JPEG frame, detects pose landmarks, updates exercise tracking,
        and returns live stats with [x, y, visibility] coordinates.

        Parameters:
            base64_image (str): Base64 encoded JPEG or data URL.
            exercise (str): 'squat', 'pushup', or 'lunge'.

        Returns:
            dict: {
                "rep_count": int,
                "stage": str ("up" or "down"),
                "accuracy": int (0 - 100),
                "issues": list[str],
                "landmarks": list[[x, y, visibility], ...]
            }
        """
        exercise = (exercise or "squat").lower().strip()
        if self.current_exercise != exercise:
            self.reset()
            self.current_exercise = exercise

        # Thresholds
        if exercise == "pushup":
            down_thresh = 90.0
            up_thresh = 160.0
        elif exercise == "lunge":
            down_thresh = 95.0
            up_thresh = 160.0
        else:  # squat
            down_thresh = 90.0
            up_thresh = 160.0

        # Decode base64 image
        try:
            if not base64_image:
                raise ValueError("Empty frame")
            if "," in base64_image:
                base64_data = base64_image.split(",", 1)[1]
            else:
                base64_data = base64_image
            image_bytes = base64.b64decode(base64_data)
            np_arr = np.frombuffer(image_bytes, dtype=np.uint8)
            frame = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
            if frame is None:
                raise ValueError("Could not decode image")
        except Exception:
            return {
                "rep_count": int(self.rep_count),
                "stage": str(self.stage),
                "accuracy": int(self.get_accuracy()),
                "issues": self.get_issues(),
                "landmarks": [],
            }

        # Convert to RGB
        rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

        landmarks = None
        if self.detector_type == "tasks":
            mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb_frame)
            result = self.detector.detect(mp_image)
            if result.pose_landmarks and len(result.pose_landmarks) > 0:
                landmarks = result.pose_landmarks[0]
        else:
            result = self.detector.process(rgb_frame)
            if result.pose_landmarks and result.pose_landmarks.landmark:
                landmarks = result.pose_landmarks.landmark

        if not landmarks:
            # Person momentarily out of frame or occluded; maintain current stats
            return {
                "rep_count": int(self.rep_count),
                "stage": str(self.stage),
                "accuracy": int(self.get_accuracy()),
                "issues": self.get_issues(),
                "landmarks": [],
            }

        # Return [x, y, visibility] for each landmark
        landmarks_list = [
            [
                float(lm.x),
                float(lm.y),
                float(_get_landmark_visibility(lm)),
            ]
            for lm in landmarks
        ]

        # Check required joint visibility threshold (>= 0.6)
        is_visible, raw_angle, frame_issues = evaluate_frame_pose(landmarks, exercise)

        if not is_visible:
            # Required joints have visibility < 0.6:
            # Do NOT update rep count or stage, and include "Position full body in camera frame" in issues.
            current_issues = list(dict.fromkeys(self.all_issues + frame_issues))
            return {
                "rep_count": int(self.rep_count),
                "stage": str(self.stage),
                "accuracy": int(self.get_accuracy()),
                "issues": current_issues,
                "landmarks": landmarks_list,
            }

        if frame_issues:
            self.rep_issues.extend(frame_issues)

        # Apply 3-frame moving average to smooth joint angle and eliminate jitter
        self.angle_history.append(raw_angle)
        if len(self.angle_history) > 3:
            self.angle_history.pop(0)
        smoothed_angle = float(np.mean(self.angle_history))

        # Track min angle in cycle using smoothed angle
        self.min_angle_in_cycle = min(self.min_angle_in_cycle, smoothed_angle)

        # State transitions & Rep counting
        if self.stage == "up":
            if smoothed_angle < down_thresh:
                self.stage = "down"
            elif smoothed_angle > up_thresh:
                # Check for shallow reversal before reaching full depth
                if exercise == "squat" and 100.0 <= self.min_angle_in_cycle <= 130.0:
                    self.rep_count += 1
                    self.flagged_reps += 1
                    self.all_issues.append("Shallow depth: squat deeper below 90°")
                    if self.rep_issues:
                        self.all_issues.extend(self.rep_issues)
                    self.min_angle_in_cycle = float("inf")
                    self.rep_issues = []
                elif exercise == "pushup" and 95.0 <= self.min_angle_in_cycle <= 130.0:
                    self.rep_count += 1
                    self.flagged_reps += 1
                    self.all_issues.append("Incomplete pushup depth: lower chest further below 90°")
                    if self.rep_issues:
                        self.all_issues.extend(self.rep_issues)
                    self.min_angle_in_cycle = float("inf")
                    self.rep_issues = []
                elif exercise == "lunge" and 100.0 <= self.min_angle_in_cycle <= 135.0:
                    self.rep_count += 1
                    self.flagged_reps += 1
                    self.all_issues.append("Shallow lunge: bend front knee below 95°")
                    if self.rep_issues:
                        self.all_issues.extend(self.rep_issues)
                    self.min_angle_in_cycle = float("inf")
                    self.rep_issues = []
                else:
                    self.min_angle_in_cycle = float("inf")
                    self.rep_issues = []

        elif self.stage == "down":
            if smoothed_angle > up_thresh:
                self.stage = "up"
                self.rep_count += 1
                if self.rep_issues:
                    self.flagged_reps += 1
                    self.all_issues.extend(self.rep_issues)
                else:
                    self.clean_reps += 1
                self.min_angle_in_cycle = float("inf")
                self.rep_issues = []

        return {
            "rep_count": int(self.rep_count),
            "stage": str(self.stage),
            "accuracy": int(self.get_accuracy()),
            "issues": self.get_issues(),
            "landmarks": landmarks_list,
        }


# Module-level LiveAnalyzer singleton
live_analyzer = LiveAnalyzer()


def analyze_frame(base64_image, exercise="squat"):
    """Module-level shortcut to analyze a live frame."""
    return live_analyzer.analyze_frame(base64_image, exercise)


def reset_live():
    """Module-level shortcut to reset the live analyzer."""
    live_analyzer.reset()


def analyze_video(filepath, exercise="squat"):
    """
    Analyzes an exercise video file, counts repetitions, monitors joint angles,
    evaluates form quality, and computes an accuracy score.
    """
    exercise = (exercise or "squat").lower().strip()
    norm_path = os.path.normpath(filepath)

    if not os.path.exists(norm_path):
        return {
            "rep_count": 0,
            "stage": "up",
            "accuracy": 100,
            "issues": ["Uploaded video file not found on disk."],
        }

    cap = cv2.VideoCapture(norm_path)
    if not cap.isOpened():
        return {
            "rep_count": 0,
            "stage": "up",
            "accuracy": 100,
            "issues": ["Unable to open video file."],
        }

    try:
        detector, detector_type = _init_detector()
    except Exception as e:
        cap.release()
        return {
            "rep_count": 0,
            "stage": "up",
            "accuracy": 100,
            "issues": [f"Pose initialization error: {str(e)}"],
        }

    if exercise == "pushup":
        down_thresh = 90.0
        up_thresh = 160.0
    elif exercise == "lunge":
        down_thresh = 95.0
        up_thresh = 160.0
    else:
        down_thresh = 90.0
        up_thresh = 160.0

    rep_count = 0
    clean_reps = 0
    flagged_reps = 0
    stage = "up"
    min_angle_in_cycle = float("inf")
    rep_issues = []
    all_issues = []
    pose_detected_frames = 0
    angle_history = []

    try:
        while cap.isOpened():
            ret, frame = cap.read()
            if not ret or frame is None:
                break

            rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

            landmarks = None
            if detector_type == "tasks":
                mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb_frame)
                result = detector.detect(mp_image)
                if result.pose_landmarks and len(result.pose_landmarks) > 0:
                    landmarks = result.pose_landmarks[0]
            else:
                result = detector.process(rgb_frame)
                if result.pose_landmarks and result.pose_landmarks.landmark:
                    landmarks = result.pose_landmarks.landmark

            if not landmarks:
                continue

            pose_detected_frames += 1

            is_visible, raw_angle, frame_issues = evaluate_frame_pose(landmarks, exercise)
            if not is_visible:
                all_issues.append("Position full body in camera frame")
                continue

            if frame_issues:
                rep_issues.extend(frame_issues)

            angle_history.append(raw_angle)
            if len(angle_history) > 3:
                angle_history.pop(0)
            smoothed_angle = float(np.mean(angle_history))

            min_angle_in_cycle = min(min_angle_in_cycle, smoothed_angle)

            if stage == "up":
                if smoothed_angle < down_thresh:
                    stage = "down"
                elif smoothed_angle > up_thresh:
                    if exercise == "squat" and 100.0 <= min_angle_in_cycle <= 130.0:
                        rep_count += 1
                        flagged_reps += 1
                        all_issues.append("Shallow depth: squat deeper below 90°")
                        if rep_issues:
                            all_issues.extend(rep_issues)
                        min_angle_in_cycle = float("inf")
                        rep_issues = []
                    elif exercise == "pushup" and 95.0 <= min_angle_in_cycle <= 130.0:
                        rep_count += 1
                        flagged_reps += 1
                        all_issues.append("Incomplete pushup depth: lower chest further below 90°")
                        if rep_issues:
                            all_issues.extend(rep_issues)
                        min_angle_in_cycle = float("inf")
                        rep_issues = []
                    elif exercise == "lunge" and 100.0 <= min_angle_in_cycle <= 135.0:
                        rep_count += 1
                        flagged_reps += 1
                        all_issues.append("Shallow lunge: bend front knee below 95°")
                        if rep_issues:
                            all_issues.extend(rep_issues)
                        min_angle_in_cycle = float("inf")
                        rep_issues = []
                    else:
                        min_angle_in_cycle = float("inf")
                        rep_issues = []

            elif stage == "down":
                if smoothed_angle > up_thresh:
                    stage = "up"
                    rep_count += 1
                    if rep_issues:
                        flagged_reps += 1
                        all_issues.extend(rep_issues)
                    else:
                        clean_reps += 1
                    min_angle_in_cycle = float("inf")
                    rep_issues = []

    finally:
        cap.release()
        if hasattr(detector, "close"):
            try:
                detector.close()
            except Exception:
                pass

    if pose_detected_frames == 0:
        return {
            "rep_count": 0,
            "stage": "up",
            "accuracy": 0,
            "issues": ["No person or pose landmarks detected in video."],
        }

    total_reps = clean_reps + flagged_reps
    if total_reps > 0:
        accuracy = int(round((clean_reps / total_reps) * 100))
        accuracy = max(0, min(100, accuracy))
    else:
        accuracy = 100 if not all_issues else 75

    unique_issues = list(dict.fromkeys(all_issues))

    return {
        "rep_count": int(rep_count),
        "stage": str(stage),
        "accuracy": int(accuracy),
        "issues": unique_issues,
    }
