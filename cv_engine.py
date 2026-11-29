"""
cv_engine.py - Computer Vision Engine for AI Home Calisthenics & Form Coach
100% local processing using OpenCV, MediaPipe, and NumPy (no external APIs).
Exclusively supports 6 bodyweight movements:
  1. Squat (Hip–Knee–Ankle)
  2. Push-up (Shoulder–Elbow–Wrist + Torso alignment)
  3. Pull-up (Shoulder–Elbow–Wrist + Overhead hanging verification)
  4. Lunge (Front Hip–Knee–Ankle)
  5. Plank (Shoulder–Hip–Ankle isometric hold timer)
  6. Jumping Jacks (Hip–Shoulder–Wrist)
"""

import os
import time
import base64
from typing import Any, Dict, List, Optional, Tuple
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


def get_model_path() -> str:
    """Locate the pose landmarker model file."""
    base_dir = os.path.dirname(os.path.abspath(__file__))
    path = os.path.join(base_dir, MODEL_FILENAME)
    if os.path.exists(path):
        return path
    cwd_path = os.path.join(os.getcwd(), MODEL_FILENAME)
    if os.path.exists(cwd_path):
        return cwd_path
    return path


def calculate_angle(a: Any, b: Any, c: Any) -> float:
    """
    Calculates the 2D joint angle at vertex b formed by points a, b, c
    using NumPy trigonometry (arctan2).
    
    a, b, c: [x, y] coordinates (array-like)
    Returns: angle in degrees in the range [0.0, 180.0]
    """
    a_arr = np.array(a, dtype=np.float64)
    b_arr = np.array(b, dtype=np.float64)
    c_arr = np.array(c, dtype=np.float64)

    radians = np.arctan2(c_arr[1] - b_arr[1], c_arr[0] - b_arr[0]) - np.arctan2(a_arr[1] - b_arr[1], a_arr[0] - b_arr[0])
    angle = np.abs(np.degrees(radians))
    if angle > 180.0:
        angle = 360.0 - angle
    return float(angle)


def _get_landmark_coords(landmark: Any) -> np.ndarray:
    """Extract [x, y] from a MediaPipe landmark."""
    return np.array([landmark.x, landmark.y], dtype=np.float64)


def _get_landmark_visibility(landmark: Any) -> float:
    """Safely extract visibility or presence confidence."""
    if hasattr(landmark, "visibility") and landmark.visibility is not None:
        return float(landmark.visibility)
    if hasattr(landmark, "presence") and landmark.presence is not None:
        return float(landmark.presence)
    return 1.0


def _init_detector() -> Tuple[Any, str]:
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


def evaluate_frame_pose(
    landmarks: Any, exercise: str = "squat"
) -> Tuple[bool, Optional[float], Optional[Dict[str, List[float]]], List[str]]:
    """
    Evaluates joint angles, active tracked joints, and form issues for a single set of landmarks.
    Enforces that required joints have visibility >= 0.6.

    Returns:
        (is_visible, primary_angle, active_joint_dict, frame_issues)
        where active_joint_dict is {"a": [x, y], "b": [x, y], "c": [x, y]} with b being vertex.
    """
    exercise = (exercise or "squat").lower().replace("-", "_").replace(" ", "_").strip()
    frame_issues: List[str] = []

    if exercise in ("pushup", "push_up"):
        # Push-up: Shoulder (a), Elbow (b), Wrist (c)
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
            return False, None, None, ["Position full body in camera frame"]

        left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
        left_elbow = _get_landmark_coords(landmarks[LEFT_ELBOW])
        left_wrist = _get_landmark_coords(landmarks[LEFT_WRIST])
        left_angle: Optional[float] = calculate_angle(left_shoulder, left_elbow, left_wrist) if left_valid else None

        right_shoulder = _get_landmark_coords(landmarks[RIGHT_SHOULDER])
        right_elbow = _get_landmark_coords(landmarks[RIGHT_ELBOW])
        right_wrist = _get_landmark_coords(landmarks[RIGHT_WRIST])
        right_angle: Optional[float] = calculate_angle(right_shoulder, right_elbow, right_wrist) if right_valid else None

        if left_angle is not None and right_angle is not None:
            avg_vis_l = (vis_l_s + vis_l_e + vis_l_w) / 3.0
            avg_vis_r = (vis_r_s + vis_r_e + vis_r_w) / 3.0
            if avg_vis_l > avg_vis_r + 0.15:
                primary_angle = left_angle
                active_pts = (left_shoulder, left_elbow, left_wrist)
            elif avg_vis_r > avg_vis_l + 0.15:
                primary_angle = right_angle
                active_pts = (right_shoulder, right_elbow, right_wrist)
            else:
                if left_angle <= right_angle:
                    primary_angle = left_angle
                    active_pts = (left_shoulder, left_elbow, left_wrist)
                else:
                    primary_angle = right_angle
                    active_pts = (right_shoulder, right_elbow, right_wrist)
        elif left_angle is not None:
            primary_angle = left_angle
            active_pts = (left_shoulder, left_elbow, left_wrist)
        elif right_angle is not None:
            primary_angle = right_angle
            active_pts = (right_shoulder, right_elbow, right_wrist)
        else:
            return False, None, None, ["Position full body in camera frame"]

        # Torso alignment check: Shoulder-Hip-Ankle (> 145° straight body line)
        vis_l_hip = _get_landmark_visibility(landmarks[LEFT_HIP])
        vis_l_ankle = _get_landmark_visibility(landmarks[LEFT_ANKLE])
        if (
            vis_l_s >= VISIBILITY_THRESHOLD
            and vis_l_hip >= VISIBILITY_THRESHOLD
            and vis_l_ankle >= VISIBILITY_THRESHOLD
        ):
            left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
            left_ankle = _get_landmark_coords(landmarks[LEFT_ANKLE])
            body_angle = calculate_angle(left_shoulder, left_hip, left_ankle)
            if body_angle < 145.0:
                frame_issues.append("Keep back straight: avoid sagging or piking hips")

    elif exercise in ("pullup", "pull_up"):
        # Pull-up: Shoulder (a), Elbow (b), Wrist (c)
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
            return False, None, None, ["Position full body in camera frame"]

        left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
        left_elbow = _get_landmark_coords(landmarks[LEFT_ELBOW])
        left_wrist = _get_landmark_coords(landmarks[LEFT_WRIST])
        left_angle = calculate_angle(left_shoulder, left_elbow, left_wrist) if left_valid else None

        right_shoulder = _get_landmark_coords(landmarks[RIGHT_SHOULDER])
        right_elbow = _get_landmark_coords(landmarks[RIGHT_ELBOW])
        right_wrist = _get_landmark_coords(landmarks[RIGHT_WRIST])
        right_angle = calculate_angle(right_shoulder, right_elbow, right_wrist) if right_valid else None

        if left_angle is not None and right_angle is not None:
            if left_angle <= right_angle:
                primary_angle = left_angle
                active_pts = (left_shoulder, left_elbow, left_wrist)
            else:
                primary_angle = right_angle
                active_pts = (right_shoulder, right_elbow, right_wrist)
        elif left_angle is not None:
            primary_angle = left_angle
            active_pts = (left_shoulder, left_elbow, left_wrist)
        elif right_angle is not None:
            primary_angle = right_angle
            active_pts = (right_shoulder, right_elbow, right_wrist)
        else:
            return False, None, None, ["Position full body in camera frame"]

        # Hanging posture check: wrist Y must be above shoulder Y in 2D image (wrist_y < shoulder_y)
        shoulder_pt, _, wrist_pt = active_pts
        if wrist_pt[1] >= shoulder_pt[1]:
            frame_issues.append("Hands must be overhead: wrists above shoulders for pull-up")

    elif exercise in ("plank", "plank_hold"):
        # Plank: Shoulder (a), Hip (b), Ankle (c) — Vertex is Hip
        vis_l_s = _get_landmark_visibility(landmarks[LEFT_SHOULDER])
        vis_l_h = _get_landmark_visibility(landmarks[LEFT_HIP])
        vis_l_a = _get_landmark_visibility(landmarks[LEFT_ANKLE])
        left_valid = (
            vis_l_s >= VISIBILITY_THRESHOLD
            and vis_l_h >= VISIBILITY_THRESHOLD
            and vis_l_a >= VISIBILITY_THRESHOLD
        )

        vis_r_s = _get_landmark_visibility(landmarks[RIGHT_SHOULDER])
        vis_r_h = _get_landmark_visibility(landmarks[RIGHT_HIP])
        vis_r_a = _get_landmark_visibility(landmarks[RIGHT_ANKLE])
        right_valid = (
            vis_r_s >= VISIBILITY_THRESHOLD
            and vis_r_h >= VISIBILITY_THRESHOLD
            and vis_r_a >= VISIBILITY_THRESHOLD
        )

        if not left_valid and not right_valid:
            return False, None, None, ["Position full body in camera frame"]

        left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
        left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
        left_ankle = _get_landmark_coords(landmarks[LEFT_ANKLE])
        left_angle = calculate_angle(left_shoulder, left_hip, left_ankle) if left_valid else None

        right_shoulder = _get_landmark_coords(landmarks[RIGHT_SHOULDER])
        right_hip = _get_landmark_coords(landmarks[RIGHT_HIP])
        right_ankle = _get_landmark_coords(landmarks[RIGHT_ANKLE])
        right_angle = calculate_angle(right_shoulder, right_hip, right_ankle) if right_valid else None

        if left_angle is not None and right_angle is not None:
            avg_vis_l = (vis_l_s + vis_l_h + vis_l_a) / 3.0
            avg_vis_r = (vis_r_s + vis_r_h + vis_r_a) / 3.0
            if avg_vis_l >= avg_vis_r:
                primary_angle = left_angle
                active_pts = (left_shoulder, left_hip, left_ankle)
            else:
                primary_angle = right_angle
                active_pts = (right_shoulder, right_hip, right_ankle)
        elif left_angle is not None:
            primary_angle = left_angle
            active_pts = (left_shoulder, left_hip, left_ankle)
        elif right_angle is not None:
            primary_angle = right_angle
            active_pts = (right_shoulder, right_hip, right_ankle)
        else:
            return False, None, None, ["Position full body in camera frame"]

        # Straight body line check: 165°–180° ideal; flag if angle < 160°
        if primary_angle < 160.0:
            frame_issues.append("Keep back straight / don't sag hips")

    elif exercise in ("jumping_jacks", "jumping_jack", "jacks"):
        # Jumping Jacks: Hip (a), Shoulder (b), Wrist (c) — Vertex is Shoulder
        vis_l_h = _get_landmark_visibility(landmarks[LEFT_HIP])
        vis_l_s = _get_landmark_visibility(landmarks[LEFT_SHOULDER])
        vis_l_w = _get_landmark_visibility(landmarks[LEFT_WRIST])
        left_valid = (
            vis_l_h >= VISIBILITY_THRESHOLD
            and vis_l_s >= VISIBILITY_THRESHOLD
            and vis_l_w >= VISIBILITY_THRESHOLD
        )

        vis_r_h = _get_landmark_visibility(landmarks[RIGHT_HIP])
        vis_r_s = _get_landmark_visibility(landmarks[RIGHT_SHOULDER])
        vis_r_w = _get_landmark_visibility(landmarks[RIGHT_WRIST])
        right_valid = (
            vis_r_h >= VISIBILITY_THRESHOLD
            and vis_r_s >= VISIBILITY_THRESHOLD
            and vis_r_w >= VISIBILITY_THRESHOLD
        )

        if not left_valid and not right_valid:
            return False, None, None, ["Position full body in camera frame"]

        left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
        left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
        left_wrist = _get_landmark_coords(landmarks[LEFT_WRIST])
        left_angle = calculate_angle(left_hip, left_shoulder, left_wrist) if left_valid else None

        right_hip = _get_landmark_coords(landmarks[RIGHT_HIP])
        right_shoulder = _get_landmark_coords(landmarks[RIGHT_SHOULDER])
        right_wrist = _get_landmark_coords(landmarks[RIGHT_WRIST])
        right_angle = calculate_angle(right_hip, right_shoulder, right_wrist) if right_valid else None

        if left_angle is not None and right_angle is not None:
            # Average or use larger extension
            if left_angle >= right_angle:
                primary_angle = left_angle
                active_pts = (left_hip, left_shoulder, left_wrist)
            else:
                primary_angle = right_angle
                active_pts = (right_hip, right_shoulder, right_wrist)
        elif left_angle is not None:
            primary_angle = left_angle
            active_pts = (left_hip, left_shoulder, left_wrist)
        elif right_angle is not None:
            primary_angle = right_angle
            active_pts = (right_hip, right_shoulder, right_wrist)
        else:
            return False, None, None, ["Position full body in camera frame"]

    elif exercise == "lunge":
        # Front Hip (a), Knee (b), Ankle (c) — Vertex is Knee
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
            return False, None, None, ["Position full body in camera frame"]

        left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
        left_knee = _get_landmark_coords(landmarks[LEFT_KNEE])
        left_ankle = _get_landmark_coords(landmarks[LEFT_ANKLE])
        left_angle = calculate_angle(left_hip, left_knee, left_ankle) if left_valid else None

        right_hip = _get_landmark_coords(landmarks[RIGHT_HIP])
        right_knee = _get_landmark_coords(landmarks[RIGHT_KNEE])
        right_ankle = _get_landmark_coords(landmarks[RIGHT_ANKLE])
        right_angle = calculate_angle(right_hip, right_knee, right_ankle) if right_valid else None

        if left_angle is not None and right_angle is not None:
            if left_angle <= right_angle:
                primary_angle = left_angle
                active_pts = (left_hip, left_knee, left_ankle)
            else:
                primary_angle = right_angle
                active_pts = (right_hip, right_knee, right_ankle)
        elif left_angle is not None:
            primary_angle = left_angle
            active_pts = (left_hip, left_knee, left_ankle)
        elif right_angle is not None:
            primary_angle = right_angle
            active_pts = (right_hip, right_knee, right_ankle)
        else:
            return False, None, None, ["Position full body in camera frame"]

    else:
        # Squat: Hip (a), Knee (b), Ankle (c) — Vertex is Knee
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
            return False, None, None, ["Position full body in camera frame"]

        left_hip = _get_landmark_coords(landmarks[LEFT_HIP])
        left_knee = _get_landmark_coords(landmarks[LEFT_KNEE])
        left_ankle = _get_landmark_coords(landmarks[LEFT_ANKLE])
        left_angle = calculate_angle(left_hip, left_knee, left_ankle) if left_valid else None

        right_hip = _get_landmark_coords(landmarks[RIGHT_HIP])
        right_knee = _get_landmark_coords(landmarks[RIGHT_KNEE])
        right_ankle = _get_landmark_coords(landmarks[RIGHT_ANKLE])
        right_angle = calculate_angle(right_hip, right_knee, right_ankle) if right_valid else None

        if left_angle is not None and right_angle is not None:
            avg_vis_l = (vis_l_h + vis_l_k + vis_l_a) / 3.0
            avg_vis_r = (vis_r_h + vis_r_k + vis_r_a) / 3.0
            if avg_vis_l > avg_vis_r + 0.15:
                primary_angle = left_angle
                active_pts = (left_hip, left_knee, left_ankle)
            elif avg_vis_r > avg_vis_l + 0.15:
                primary_angle = right_angle
                active_pts = (right_hip, right_knee, right_ankle)
            else:
                if left_angle <= right_angle:
                    primary_angle = left_angle
                    active_pts = (left_hip, left_knee, left_ankle)
                else:
                    primary_angle = right_angle
                    active_pts = (right_hip, right_knee, right_ankle)
        elif left_angle is not None:
            primary_angle = left_angle
            active_pts = (left_hip, left_knee, left_ankle)
        elif right_angle is not None:
            primary_angle = right_angle
            active_pts = (right_hip, right_knee, right_ankle)
        else:
            return False, None, None, ["Position full body in camera frame"]

        # Form check: torso excessive forward lean if shoulder also visible
        vis_l_s = _get_landmark_visibility(landmarks[LEFT_SHOULDER])
        if vis_l_s >= VISIBILITY_THRESHOLD and vis_l_h >= VISIBILITY_THRESHOLD:
            left_shoulder = _get_landmark_coords(landmarks[LEFT_SHOULDER])
            vertical_ref = np.array([left_hip[0], left_hip[1] - 0.5])
            torso_lean = calculate_angle(left_shoulder, left_hip, vertical_ref)
            if torso_lean > 50.0 and primary_angle is not None and primary_angle < 120.0:
                frame_issues.append("Excessive forward lean: keep chest upright")

    active_joint: Dict[str, List[float]] = {
        "a": [round(float(active_pts[0][0]), 4), round(float(active_pts[0][1]), 4)],
        "b": [round(float(active_pts[1][0]), 4), round(float(active_pts[1][1]), 4)],
        "c": [round(float(active_pts[2][0]), 4), round(float(active_pts[2][1]), 4)],
    }

    return True, primary_angle, active_joint, frame_issues


class LiveAnalyzer:
    """
    Stateful real-time live webcam pose analyzer for calisthenics exercises.
    Tracks repetitions, isometric hold times (Plank), stages, accuracy, and form issues across frames.
    Includes landmark visibility verification, telemetry tracking, and 3-frame moving average smoothing.
    """
    detector: Any
    detector_type: str
    rep_count: int
    clean_reps: int
    flagged_reps: int
    stage: str
    min_angle_in_cycle: float
    max_angle_in_cycle: float
    rep_issues: List[str]
    all_issues: List[str]
    angle_history: List[float]
    current_exercise: Optional[str]
    hold_seconds: float
    last_hold_time: Optional[float]

    def __init__(self) -> None:
        self.detector, self.detector_type = _init_detector()
        self.current_exercise = None
        self.reset()

    def reset(self) -> None:
        """Resets all live tracking states, rep counts, and angle history."""
        self.rep_count = 0
        self.clean_reps = 0
        self.flagged_reps = 0
        self.stage = "down" if self.current_exercise in ("pullup", "pull_up", "jumping_jacks", "jumping_jack", "jacks") else "up"
        if self.current_exercise in ("plank", "plank_hold"):
            self.stage = "holding"
        self.min_angle_in_cycle = float("inf")
        self.max_angle_in_cycle = 0.0
        self.rep_issues = []
        self.all_issues = []
        self.angle_history = []
        self.hold_seconds = 0.0
        self.last_hold_time = None

    def get_accuracy(self) -> int:
        """Computes current session integer accuracy (0-100)."""
        total = self.clean_reps + self.flagged_reps
        if total > 0:
            acc = round((self.clean_reps / total) * 100)
            return max(0, min(100, acc))
        return 100 if not self.all_issues else 75

    def get_issues(self) -> List[str]:
        """Returns unique issues collected so far."""
        return list(dict.fromkeys(self.all_issues))

    def analyze_frame(self, base64_image: str, exercise: str = "squat") -> Dict[str, Any]:
        """
        Decodes a base64 JPEG frame, detects pose landmarks, updates exercise tracking,
        and returns live stats with [x, y, visibility] coordinates, angle, and active_joint.
        """
        exercise = (exercise or "squat").lower().replace("-", "_").replace(" ", "_").strip()
        if self.current_exercise != exercise:
            self.current_exercise = exercise
            self.reset()

        # Exercise thresholds:
        # squat: hip-knee-ankle (< 95 down, > 160 up)
        # pushup: shoulder-elbow-wrist (< 90 down, > 155 up)
        # pullup: shoulder-elbow-wrist (> 155 dead-hang, < 70 top pull)
        # lunge: front hip-knee-ankle (< 95 down, > 160 up)
        # plank: shoulder-hip-ankle (165-180 straight, < 160 sag)
        # jumping_jacks: hip-shoulder-wrist (< 40 arms down, > 145 arms overhead)
        if exercise in ("pushup", "push_up"):
            down_thresh = 90.0
            up_thresh = 155.0
        elif exercise in ("pullup", "pull_up"):
            down_thresh = 155.0
            up_thresh = 70.0
        elif exercise == "lunge":
            down_thresh = 95.0
            up_thresh = 160.0
        elif exercise in ("jumping_jacks", "jumping_jack", "jacks"):
            down_thresh = 40.0
            up_thresh = 145.0
        elif exercise in ("plank", "plank_hold"):
            down_thresh = 160.0
            up_thresh = 180.0
        else:  # squat
            down_thresh = 95.0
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
                "rep_count": self.rep_count,
                "stage": self.stage,
                "accuracy": self.get_accuracy(),
                "issues": self.get_issues(),
                "landmarks": [],
                "angle": None,
                "active_joint": None,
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
            return {
                "rep_count": self.rep_count,
                "stage": self.stage,
                "accuracy": self.get_accuracy(),
                "issues": self.get_issues(),
                "landmarks": [],
                "angle": None,
                "active_joint": None,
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
        is_visible, raw_angle, active_joint, frame_issues = evaluate_frame_pose(landmarks, exercise)

        if not is_visible or raw_angle is None or active_joint is None:
            current_issues = list(dict.fromkeys(self.all_issues + frame_issues))
            return {
                "rep_count": self.rep_count,
                "stage": self.stage,
                "accuracy": self.get_accuracy(),
                "issues": current_issues,
                "landmarks": landmarks_list,
                "angle": None,
                "active_joint": None,
            }

        if frame_issues:
            self.rep_issues.extend(frame_issues)

        # Apply 3-frame moving average to smooth joint angle and eliminate jitter
        self.angle_history.append(raw_angle)
        if len(self.angle_history) > 3:
            self.angle_history.pop(0)
        smoothed_angle = float(np.mean(self.angle_history))

        # -------------------------------------------------------------------
        # Exercise State Transitions & Tracking
        # -------------------------------------------------------------------

        if exercise in ("plank", "plank_hold"):
            # Isometric hold timer (reps = whole seconds held)
            now = time.time()
            if smoothed_angle >= 160.0:
                self.stage = "holding"
                if self.last_hold_time is not None:
                    dt = now - self.last_hold_time
                    if 0.0 < dt <= 0.8:
                        self.hold_seconds += dt
                        self.rep_count = int(self.hold_seconds)
                        self.clean_reps = self.rep_count
                self.last_hold_time = now
            else:
                self.stage = "paused"
                self.last_hold_time = None
                self.all_issues.append("Keep back straight / don't sag hips")
                self.flagged_reps += 1

        elif exercise in ("pullup", "pull_up"):
            # Pull-up: hang start (> 155°) to top pull (< 70°) and back down (> 155°)
            if self.stage == "down":
                if smoothed_angle < up_thresh:
                    self.stage = "up"
                    self.min_angle_in_cycle = float("inf")
                else:
                    self.min_angle_in_cycle = min(self.min_angle_in_cycle, smoothed_angle)
                    # Shallow reversal check
                    if 75.0 <= self.min_angle_in_cycle <= 120.0 and smoothed_angle > 150.0:
                        self.rep_count += 1
                        self.flagged_reps += 1
                        self.all_issues.append("Incomplete pull-up: pull chin higher over bar (below 70°)")
                        if self.rep_issues:
                            self.all_issues.extend(self.rep_issues)
                        self.min_angle_in_cycle = float("inf")
                        self.rep_issues = []
            elif self.stage == "up":
                if smoothed_angle > down_thresh:
                    self.stage = "down"
                    self.rep_count += 1
                    if self.rep_issues:
                        self.flagged_reps += 1
                        self.all_issues.extend(self.rep_issues)
                    else:
                        self.clean_reps += 1
                    self.min_angle_in_cycle = float("inf")
                    self.rep_issues = []

        elif exercise in ("jumping_jacks", "jumping_jack", "jacks"):
            # Jumping Jacks: arms down (< 40°) to arms overhead (> 145°) and back down
            if self.stage == "down":
                if smoothed_angle > up_thresh:
                    self.stage = "up"
                    self.max_angle_in_cycle = 0.0
                else:
                    self.max_angle_in_cycle = max(self.max_angle_in_cycle, smoothed_angle)
                    if 60.0 <= self.max_angle_in_cycle <= 125.0 and smoothed_angle < 45.0:
                        self.rep_count += 1
                        self.flagged_reps += 1
                        self.all_issues.append("Incomplete jumping jack: raise arms fully overhead (> 145°)")
                        if self.rep_issues:
                            self.all_issues.extend(self.rep_issues)
                        self.max_angle_in_cycle = 0.0
                        self.rep_issues = []
            elif self.stage == "up":
                if smoothed_angle < down_thresh:
                    self.stage = "down"
                    self.rep_count += 1
                    if self.rep_issues:
                        self.flagged_reps += 1
                        self.all_issues.extend(self.rep_issues)
                    else:
                        self.clean_reps += 1
                    self.max_angle_in_cycle = 0.0
                    self.rep_issues = []

        else:
            # Squat, Push-up, Lunge: standard up -> down -> up cycles
            self.min_angle_in_cycle = min(self.min_angle_in_cycle, smoothed_angle)

            if self.stage == "up":
                if smoothed_angle < down_thresh:
                    self.stage = "down"
                elif smoothed_angle > up_thresh:
                    # Check for shallow reversal before reaching full depth
                    if exercise == "squat" and 100.0 <= self.min_angle_in_cycle <= 130.0:
                        self.rep_count += 1
                        self.flagged_reps += 1
                        self.all_issues.append("Shallow depth: squat deeper below 95°")
                        if self.rep_issues:
                            self.all_issues.extend(self.rep_issues)
                        self.min_angle_in_cycle = float("inf")
                        self.rep_issues = []
                    elif exercise in ("pushup", "push_up") and 95.0 <= self.min_angle_in_cycle <= 130.0:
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
            "rep_count": self.rep_count,
            "stage": self.stage,
            "accuracy": self.get_accuracy(),
            "issues": self.get_issues(),
            "landmarks": landmarks_list,
            "angle": round(smoothed_angle),
            "active_joint": active_joint,
        }


# Module-level LiveAnalyzer singleton
live_analyzer = LiveAnalyzer()


def analyze_frame(base64_image: str, exercise: str = "squat") -> Dict[str, Any]:
    """Module-level shortcut to analyze a live frame."""
    return live_analyzer.analyze_frame(base64_image, exercise)


def reset_live() -> None:
    """Module-level shortcut to reset the live analyzer."""
    live_analyzer.reset()


def analyze_video(filepath: str, exercise: str = "squat") -> Dict[str, Any]:
    """
    Analyzes an exercise video file, counts repetitions / hold seconds, monitors joint angles,
    evaluates form quality, and computes an accuracy score.
    Returns rep_count, stage, accuracy, issues, angle, and active_joint.
    """
    exercise = (exercise or "squat").lower().replace("-", "_").replace(" ", "_").strip()
    norm_path = os.path.normpath(filepath)

    if not os.path.exists(norm_path):
        return {
            "rep_count": 0,
            "stage": "up",
            "accuracy": 100,
            "issues": ["Uploaded video file not found on disk."],
            "angle": None,
            "active_joint": None,
        }

    cap = cv2.VideoCapture(norm_path)
    if not cap.isOpened():
        return {
            "rep_count": 0,
            "stage": "up",
            "accuracy": 100,
            "issues": ["Unable to open video file."],
            "angle": None,
            "active_joint": None,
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
            "angle": None,
            "active_joint": None,
        }

    fps_val = cap.get(cv2.CAP_PROP_FPS)
    fps = float(fps_val) if fps_val and fps_val > 5.0 else 30.0
    dt_frame = 1.0 / fps

    if exercise in ("pushup", "push_up"):
        down_thresh = 90.0
        up_thresh = 155.0
        initial_stage = "up"
    elif exercise in ("pullup", "pull_up"):
        down_thresh = 155.0
        up_thresh = 70.0
        initial_stage = "down"
    elif exercise == "lunge":
        down_thresh = 95.0
        up_thresh = 160.0
        initial_stage = "up"
    elif exercise in ("jumping_jacks", "jumping_jack", "jacks"):
        down_thresh = 40.0
        up_thresh = 145.0
        initial_stage = "down"
    elif exercise in ("plank", "plank_hold"):
        down_thresh = 160.0
        up_thresh = 180.0
        initial_stage = "holding"
    else:
        down_thresh = 95.0
        up_thresh = 160.0
        initial_stage = "up"

    rep_count = 0
    clean_reps = 0
    flagged_reps = 0
    stage = initial_stage
    hold_seconds = 0.0
    min_angle_in_cycle = float("inf")
    max_angle_in_cycle = 0.0
    rep_issues: List[str] = []
    all_issues: List[str] = []
    pose_detected_frames = 0
    angle_history: List[float] = []
    last_smoothed_angle: Optional[float] = None
    last_active_joint: Optional[Dict[str, List[float]]] = None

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

            is_visible, raw_angle, active_joint, frame_issues = evaluate_frame_pose(landmarks, exercise)
            if not is_visible or raw_angle is None or active_joint is None:
                all_issues.append("Position full body in camera frame")
                continue

            if frame_issues:
                rep_issues.extend(frame_issues)

            angle_history.append(raw_angle)
            if len(angle_history) > 3:
                angle_history.pop(0)
            smoothed_angle = float(np.mean(angle_history))
            last_smoothed_angle = smoothed_angle
            last_active_joint = active_joint

            if exercise in ("plank", "plank_hold"):
                if smoothed_angle >= 160.0:
                    stage = "holding"
                    hold_seconds += dt_frame
                    rep_count = int(hold_seconds)
                    clean_reps = rep_count
                else:
                    stage = "paused"
                    all_issues.append("Keep back straight / don't sag hips")
                    flagged_reps += 1

            elif exercise in ("pullup", "pull_up"):
                if stage == "down":
                    if smoothed_angle < up_thresh:
                        stage = "up"
                        min_angle_in_cycle = float("inf")
                    else:
                        min_angle_in_cycle = min(min_angle_in_cycle, smoothed_angle)
                        if 75.0 <= min_angle_in_cycle <= 120.0 and smoothed_angle > 150.0:
                            rep_count += 1
                            flagged_reps += 1
                            all_issues.append("Incomplete pull-up: pull chin higher over bar (below 70°)")
                            if rep_issues:
                                all_issues.extend(rep_issues)
                            min_angle_in_cycle = float("inf")
                            rep_issues = []
                elif stage == "up":
                    if smoothed_angle > down_thresh:
                        stage = "down"
                        rep_count += 1
                        if rep_issues:
                            flagged_reps += 1
                            all_issues.extend(rep_issues)
                        else:
                            clean_reps += 1
                        min_angle_in_cycle = float("inf")
                        rep_issues = []

            elif exercise in ("jumping_jacks", "jumping_jack", "jacks"):
                if stage == "down":
                    if smoothed_angle > up_thresh:
                        stage = "up"
                        max_angle_in_cycle = 0.0
                    else:
                        max_angle_in_cycle = max(max_angle_in_cycle, smoothed_angle)
                        if 60.0 <= max_angle_in_cycle <= 125.0 and smoothed_angle < 45.0:
                            rep_count += 1
                            flagged_reps += 1
                            all_issues.append("Incomplete jumping jack: raise arms fully overhead (> 145°)")
                            if rep_issues:
                                all_issues.extend(rep_issues)
                            max_angle_in_cycle = 0.0
                            rep_issues = []
                elif stage == "up":
                    if smoothed_angle < down_thresh:
                        stage = "down"
                        rep_count += 1
                        if rep_issues:
                            flagged_reps += 1
                            all_issues.extend(rep_issues)
                        else:
                            clean_reps += 1
                        max_angle_in_cycle = 0.0
                        rep_issues = []

            else:
                min_angle_in_cycle = min(min_angle_in_cycle, smoothed_angle)

                if stage == "up":
                    if smoothed_angle < down_thresh:
                        stage = "down"
                    elif smoothed_angle > up_thresh:
                        if exercise == "squat" and 100.0 <= min_angle_in_cycle <= 130.0:
                            rep_count += 1
                            flagged_reps += 1
                            all_issues.append("Shallow depth: squat deeper below 95°")
                            if rep_issues:
                                all_issues.extend(rep_issues)
                            min_angle_in_cycle = float("inf")
                            rep_issues = []
                        elif exercise in ("pushup", "push_up") and 95.0 <= min_angle_in_cycle <= 130.0:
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
            "stage": stage,
            "accuracy": 0,
            "issues": ["No person or pose landmarks detected in video."],
            "angle": None,
            "active_joint": None,
        }

    total = clean_reps + flagged_reps
    if total > 0:
        accuracy = round((clean_reps / total) * 100)
        accuracy = max(0, min(100, accuracy))
    else:
        accuracy = 100 if not all_issues else 75

    unique_issues = list(dict.fromkeys(all_issues))

    return {
        "rep_count": rep_count,
        "stage": stage,
        "accuracy": accuracy,
        "issues": unique_issues,
        "angle": round(last_smoothed_angle) if last_smoothed_angle is not None else None,
        "active_joint": last_active_joint,
    }
