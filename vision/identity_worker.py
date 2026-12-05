"""Local presence and portrait matching. Only events cross the process boundary."""

import argparse
import base64
import ctypes
from ctypes import wintypes
import json
import math
import os
from pathlib import Path
import re
import sys
import time

import cv2 as cv
import numpy as np

LOGIN = re.compile(r"[a-z0-9][a-z0-9._-]{2,31}")
FRAME_INTERVAL = 0.35
STABLE_FRAMES = 3


class Blob(ctypes.Structure):
    _fields_ = [("length", wintypes.DWORD), ("data", ctypes.c_void_p)]


def dpapi(data, decrypt=False):
    if os.name != "nt":
        raise RuntimeError("Windows DPAPI is required to store face templates")
    backing = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.cast(backing, ctypes.c_void_p))
    result = Blob()
    library = ctypes.WinDLL("crypt32", use_last_error=True)
    call = library.CryptUnprotectData if decrypt else library.CryptProtectData
    call.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p,
                     ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    call.restype = wintypes.BOOL
    if not call(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(result.data, result.length)
    finally:
        free = ctypes.WinDLL("kernel32").LocalFree
        free.argtypes = [ctypes.c_void_p]
        free.restype = ctypes.c_void_p
        free(result.data)


class Templates:
    def __init__(self, directory):
        self.path = directory / "templates.bin"

    def read(self):
        return json.loads(dpapi(self.path.read_bytes(), decrypt=True)) if self.path.is_file() else {}

    def write(self, templates):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_name(f"templates.{os.getpid()}.tmp")
        try:
            temporary.write_bytes(dpapi(json.dumps(templates).encode("utf-8")))
            temporary.replace(self.path)
        finally:
            temporary.unlink(missing_ok=True)


class PersonDetector:
    size = 416

    def __init__(self, models):
        weights = (models / "yolox_nano.onnx").read_bytes()
        if os.environ.get("WORKSTATION_VISION_ENGINE") == "opencv":
            cv.setNumThreads(2)
            self.network = cv.dnn.readNetFromONNX(np.frombuffer(weights, dtype=np.uint8))
            self.session = None
        else:
            import onnxruntime as ort

            options = ort.SessionOptions()
            options.intra_op_num_threads = 2
            self.session = ort.InferenceSession(weights, options, providers=["CPUExecutionProvider"])
            self.input = self.session.get_inputs()[0].name
        grids, strides = [], []
        for stride in (8, 16, 32):
            extent = np.arange(self.size // stride, dtype=np.float32)
            grid = np.stack(np.meshgrid(extent, extent), axis=-1).reshape(-1, 2)
            grids.append(grid)
            strides.append(np.full((len(grid), 1), stride, dtype=np.float32))
        self.grid = np.concatenate(grids)
        self.strides = np.concatenate(strides)

    def people(self, frame):
        height, width = frame.shape[:2]
        scale = min(self.size / width, self.size / height)
        resized = cv.resize(frame, (max(1, int(width * scale)), max(1, int(height * scale))))
        padded = np.full((self.size, self.size, 3), 114, dtype=np.uint8)
        padded[:resized.shape[0], :resized.shape[1]] = resized
        tensor = np.ascontiguousarray(padded.transpose(2, 0, 1)[None], dtype=np.float32)
        if self.session is None:
            self.network.setInput(tensor)
            prediction = self.network.forward()[0]
        else:
            prediction = self.session.run(None, {self.input: tensor})[0][0]
        # Published YOLOX-Nano ONNX exports raw centers and log sizes.
        centers = (prediction[:, :2] + self.grid) * self.strides / scale
        sizes = np.exp(np.clip(prediction[:, 2:4], -15, 15)) * self.strides / scale
        scores = prediction[:, 4] * prediction[:, 5]  # COCO person class
        indices = np.flatnonzero(scores >= 0.35)
        positions = np.concatenate((centers[indices] - sizes[indices] / 2, sizes[indices]), axis=1)
        boxes = positions.tolist()
        kept = cv.dnn.NMSBoxes(boxes, scores[indices].tolist(), 0.35, 0.45)
        return [boxes[int(index)] for index in np.asarray(kept).reshape(-1)]


class LegacySFace:
    # The 112px SFace input landmarks used by OpenCV's FaceRecognizerSF.
    landmarks = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366],
                          [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float32)

    def __init__(self, weights):
        self.network = cv.dnn.readNetFromONNX(weights)

    def alignCrop(self, frame, face):
        points = face[4:14].reshape(5, 2)
        x, y = points.T
        ones, zeros = np.ones_like(x), np.zeros_like(x)
        matrix = np.stack([np.stack([x, -y, ones, zeros], axis=1),
                           np.stack([y, x, zeros, ones], axis=1)], axis=1).reshape(10, 4)
        scale_cos, scale_sin, tx, ty = np.linalg.lstsq(matrix, self.landmarks.ravel(), rcond=None)[0]
        transform = np.array([[scale_cos, -scale_sin, tx], [scale_sin, scale_cos, ty]])
        return cv.warpAffine(frame, transform, (112, 112), flags=cv.INTER_LINEAR)

    def feature(self, face):
        self.network.setInput(cv.dnn.blobFromImage(face, 1.0, (112, 112), swapRB=True))
        return self.network.forward()


class FaceMatcher:
    def __init__(self, models):
        # OpenCV's filename reader can fail when a Windows folder name has non-ASCII characters.
        empty = np.empty(0, dtype=np.uint8)
        detector = np.fromfile(models / "face_detection_yunet_2023mar.onnx", dtype=np.uint8)
        recognizer = np.fromfile(models / "face_recognition_sface_2021dec.onnx", dtype=np.uint8)
        self.detector = cv.FaceDetectorYN.create("onnx", detector, empty, (320, 320), 0.85)
        try:
            self.recognizer = cv.FaceRecognizerSF.create("onnx", recognizer, empty)
        except TypeError:
            self.recognizer = LegacySFace(recognizer)

    def aligned_face(self, frame):
        height, width = frame.shape[:2]
        if min(width, height) < 64:
            return None
        downscale = min(1.0, 640 / max(width, height))
        if downscale < 1:
            frame = cv.resize(frame, (int(width * downscale), int(height * downscale)), interpolation=cv.INTER_AREA)
        self.detector.setInputSize((frame.shape[1], frame.shape[0]))
        _, faces = self.detector.detect(frame)
        if faces is None or len(faces) != 1 or min(faces[0, 2:4]) < 38:
            return None
        return self.recognizer.alignCrop(frame, faces[0])

    def feature(self, aligned):
        if aligned is None:
            return None
        feature = self.recognizer.feature(aligned).flatten()
        norm = np.linalg.norm(feature)
        return feature / norm if np.isfinite(norm) and norm > 0 else None

    def embedding(self, frame):
        return self.feature(self.aligned_face(frame))

    def identify(self, vector, templates):
        if vector is None:
            return None
        scores = sorted(((max(float(vector @ np.asarray(sample, dtype=np.float32)) for sample in samples), login)
                         for login, samples in templates.items() if samples), reverse=True)
        if not scores or not math.isfinite(scores[0][0]) or scores[0][0] < 0.48:
            return None
        if len(scores) > 1 and scores[0][0] - scores[1][0] < 0.08:
            return None
        return scores[0][1]


class IdentityPipeline:
    def __init__(self, models, templates):
        self.detector = PersonDetector(models)
        self.matcher = FaceMatcher(models)
        self.templates = templates

    def inspect(self, frame, zone=(0, 0, 1, 1)):
        height, width = frame.shape[:2]
        left, top, right, bottom = zone
        people = [box for box in self.detector.people(frame)
                  if left <= (box[0] + box[2] / 2) / width <= right
                  and top <= (box[1] + box[3] / 2) / height <= bottom]
        matches = set()
        if self.templates:
            for x, y, w, h in people:
                crop = frame[max(0, int(y - h * .12)):min(height, int(y + h)),
                             max(0, int(x - w * .12)):min(width, int(x + w * 1.12))]
                login = self.matcher.identify(self.matcher.embedding(crop), self.templates)
                if login:
                    matches.add(login)
        return tuple(sorted(matches)), len(people)


def portrait_thumbnail(frame):
    height, width = frame.shape[:2]
    size = min(height, width)
    y, x = (height - size) // 2, (width - size) // 2
    square = cv.resize(frame[y:y + size, x:x + size], (128, 128), interpolation=cv.INTER_AREA)
    ok, data = cv.imencode(".jpg", square, [cv.IMWRITE_JPEG_QUALITY, 82])
    if not ok:
        raise ValueError("Cannot encode portrait thumbnail")
    return base64.b64encode(data).decode("ascii")


def read_image(path):
    frame = cv.imdecode(np.fromfile(path, dtype=np.uint8), cv.IMREAD_COLOR)
    if frame is None:
        raise ValueError("Cannot read photo")
    return frame


def emit(state, **detail):
    print(json.dumps({"state": state, **detail}), flush=True)


class StableIdentity:
    def __init__(self):
        self.previous = None
        self.consecutive = 0

    def inspect(self, pipeline, frame, zone=(0, 0, 1, 1)):
        candidates, count = pipeline.inspect(frame, zone)
        observation = (candidates, count)
        self.consecutive = self.consecutive + 1 if observation == self.previous else 1
        self.previous = observation
        stable = self.consecutive >= STABLE_FRAMES
        if count > 1:
            return {"state": "multiple", "people": count, "logins": candidates if stable else []}
        if candidates and stable:
            return {"state": "matched", "login": candidates[0]}
        return {"state": "unknown", "people": count}


def demo_frame(scenes, selection):
    if len(selection) == 1:
        return scenes[selection[0]]
    # Compose the selected camera tiles before detection, so every match still comes from pixels.
    tiles = []
    for name in selection:
        scene = scenes[name]
        center = int(scene.shape[1] * (0.64 if name in ("newcomer", "experienced") else 0.65))
        half = int(scene.shape[1] * (0.22 if name in ("newcomer", "experienced") else 0.28))
        tiles.append(cv.resize(scene[:, center - half:center + half], (260, 325)))
    return np.hstack(tiles)


def run_demo(models, images, selection):
    data = json.load(sys.stdin)
    scenes = {}
    for file, keys, rows in (
            ("demo-scenes.png", ("empty", "newcomer", "experienced"), 2),
            ("demo-members.png", ("owner", "astronomy", "trainee", "review"), 2),
            ("demo-visitors.png", ("visitor-one", "visitor-two"), 1)):
        atlas = read_image(images / file)
        h, w = atlas.shape[:2]
        for index, key in enumerate(keys):
            y, x = divmod(index, 2)
            scenes[key] = atlas[y * h // rows:(y + 1) * h // rows, x * w // 2:(x + 1) * w // 2].copy()
    pipeline = IdentityPipeline(models, {})
    for name, member in data.items():
        portrait = member["avatar"]
        if portrait:
            image = cv.imdecode(np.frombuffer(base64.b64decode(portrait, validate=True), dtype=np.uint8), cv.IMREAD_COLOR)
            if image is None:
                continue
            scale = 470 / max(image.shape[:2])
            frame = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_CUBIC)
            vector = pipeline.matcher.embedding(frame)
            if name in selection and name not in scenes:
                scenes[name] = frame
        else:
            face = pipeline.matcher.aligned_face(scenes[name])
            if face is None:
                continue
            square = portrait_thumbnail(face)
            aligned = cv.imdecode(np.frombuffer(base64.b64decode(square), dtype=np.uint8), cv.IMREAD_COLOR)
            vector = pipeline.matcher.feature(cv.resize(aligned, (112, 112), interpolation=cv.INTER_AREA))
        if vector is not None and member["active"]:
            pipeline.templates[name] = [vector]
    frame = demo_frame(scenes, selection)
    stable = StableIdentity()
    for index in range(STABLE_FRAMES):
        result = stable.inspect(pipeline, frame)
        if index + 1 < STABLE_FRAMES:
            time.sleep(FRAME_INTERVAL)
    emit(**result)


def run(directory, models, camera, zone):
    templates = Templates(directory)
    pipeline = IdentityPipeline(models, templates.read())
    last_change = templates.path.stat().st_mtime_ns if templates.path.is_file() else None
    capture = cv.VideoCapture(camera, cv.CAP_DSHOW)
    if not capture.isOpened():
        capture.release()
        capture = cv.VideoCapture(camera)
    if not capture.isOpened():
        emit("unavailable", reason="camera_unavailable")
        return
    capture.set(cv.CAP_PROP_FRAME_WIDTH, 640)
    capture.set(cv.CAP_PROP_FRAME_HEIGHT, 480)
    stable = StableIdentity()
    try:
        while True:
            ok, frame = capture.read()
            if not ok:
                emit("unavailable", reason="frame_unavailable")
                return
            try:
                changed_at = templates.path.stat().st_mtime_ns
            except FileNotFoundError:
                changed_at = None
            if last_change != changed_at:
                pipeline.templates = templates.read()
                last_change = changed_at
                stable = StableIdentity()
            emit(**stable.inspect(pipeline, frame, zone))
            time.sleep(FRAME_INTERVAL)
    finally:
        capture.release()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--models", type=Path)
    commands = parser.add_subparsers(dest="action", required=True)
    watch = commands.add_parser("run")
    watch.add_argument("--camera", type=int, default=0)
    watch.add_argument("--zone", nargs=4, type=float, default=(0, 0, 1, 1))
    enroll = commands.add_parser("enroll")
    enroll.add_argument("login")
    enroll.add_argument("photos", nargs="+", type=Path)
    remove = commands.add_parser("remove")
    remove.add_argument("login")
    probe = commands.add_parser("probe")
    probe.add_argument("image", type=Path)
    demo = commands.add_parser("demo")
    demo.add_argument("images", type=Path)
    demo.add_argument("selection", nargs="+")
    args = parser.parse_args()
    templates = Templates(args.data)
    models = args.models or args.data / "models"
    if args.action == "run":
        left, top, right, bottom = args.zone
        if not (0 <= left < right <= 1 and 0 <= top < bottom <= 1):
            raise ValueError("Invalid operating zone")
        run(args.data, models, args.camera, args.zone)
    elif args.action == "probe":
        matches, people = IdentityPipeline(models, templates.read()).inspect(read_image(args.image))
        emit("matched" if people == 1 and matches else "multiple" if people > 1 else "unknown", people=people)
    elif args.action == "demo":
        run_demo(models, args.images, args.selection)
    else:
        if not LOGIN.fullmatch(args.login):
            raise ValueError("Use a registered Lab Manager login")
        items = templates.read()
        if args.action == "remove":
            items.pop(args.login, None)
        else:
            if len(args.photos) > 5:
                raise ValueError("Enroll at most five photos")
            matcher = FaceMatcher(models)
            first = matcher.aligned_face(read_image(args.photos[0]))
            vectors = [matcher.feature(first)]
            vectors.extend(matcher.embedding(read_image(path)) for path in args.photos[1:])
            if any(vector is None for vector in vectors):
                raise ValueError("Each photo must contain one clearly visible face")
            items[args.login] = [vector.tolist() for vector in vectors]
            avatar = portrait_thumbnail(first)
            templates.write(items)
            emit("saved", avatar=avatar)
            return
        templates.write(items)
        emit("saved")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, cv.error) as error:
        emit("unavailable", reason=type(error).__name__)
        sys.exit(1)
