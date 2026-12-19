# -*- coding: utf-8 -*-
"""黑条遮眼：在出好的图上找脸，在眼睛上画一条实心黑条（匿名论坛那种照片）。

节点 SigEyeBar，接在存图节点前面：
  mode = bar      这张图就是要用黑条挡脸：认得出眼睛的画一条跟着脸的朝向走的黑条；只认出脸、认不出眼睛朝向的，盖住眼睛那一带。
  mode = safety   这张图本来是靠构图挡脸的（脸埋着、背对镜头、头在画面外）：万一画出了脸，补一条黑条；没画出脸就不动。
  mode = leak     这张图是用手、小臂、鸡巴挡眼睛的：挡住了就不动；两只眼睛清清楚楚露出来了（认脸的分数很高）才补一条。

找脸用 OpenCV 自带的 YuNet（一张脸给出两只眼睛、鼻尖、两个嘴角）。躺着、倒着、侧着的脸它正着认不出来，
所以把图转八个方向各认一遍，再把结果转回来合并。模型文件放在 ComfyUI 的 models/face_detection/ 下面；
ComfyUI 的路径里有中文，OpenCV 按路径读不了，所以读成字节再交给它。
"""
import math
import os

import cv2
import numpy as np

_MODEL_NAME = "face_detection_yunet_2023mar.onnx"
LEAK_SCORE = 0.88   # leak 模式下，认脸分数到这个数才算"眼睛露出来了"
SAFETY_SCORE = 0.88  # safety 模式下，认脸分数到这个数、或者认脸框到 SAFETY_BOX，才算"画出了脸"
SAFETY_BOX = 0.80
_yunet = None
_yolo = None
_yolo_failed = False


def _model_dirs():
    here = os.path.dirname(os.path.abspath(__file__))
    dirs = [here]
    try:
        import folder_paths  # ComfyUI 里才有
        dirs.insert(0, os.path.join(folder_paths.models_dir, "face_detection"))
    except Exception:
        dirs.insert(0, os.path.abspath(os.path.join(here, "..", "..", "models", "face_detection")))
    return dirs


def _load_yunet():
    global _yunet
    if _yunet is not None:
        return _yunet
    for d in _model_dirs():
        p = os.path.join(d, _MODEL_NAME)
        if os.path.isfile(p):
            with open(p, "rb") as f:
                data = np.frombuffer(f.read(), dtype=np.uint8)
            _yunet = cv2.FaceDetectorYN.create("onnx", data, np.array([], dtype=np.uint8), (320, 320), 0.5, 0.3, 200)
            return _yunet
    raise FileNotFoundError(f"找不到 {_MODEL_NAME}（放到 ComfyUI/models/face_detection/ 下面）")


def _load_yolo():
    """Impact Pack 带的认脸模型（只给框，不给眼睛）。没有就不用。"""
    global _yolo, _yolo_failed
    if _yolo is not None or _yolo_failed:
        return _yolo
    try:
        from ultralytics import YOLO
        for d in _model_dirs():
            p = os.path.abspath(os.path.join(d, "..", "ultralytics", "bbox", "face_yolov8m.pt"))
            if os.path.isfile(p):
                # ultralytics 每建一个 YOLO 模型，都会把这个进程的 CUBLAS_WORKSPACE_CONFIG 改成 ":4096:8"
                #（ultralytics/engine/model.py）。显卡的矩阵运算库这时已经按原来的大小分好了工作区，变量一改它就按新大小去写，
                # 写出了界，把显存里旁边的东西冲坏——MOSS 的文字编码器权重被冲坏以后，后面的图全是黑的（12-18 查清，
                # 见 __init__.py 开头）。所以建完把变量恢复成原来的样子。
                before = os.environ.get("CUBLAS_WORKSPACE_CONFIG")
                try:
                    _yolo = YOLO(p)
                finally:
                    if before is None:
                        os.environ.pop("CUBLAS_WORKSPACE_CONFIG", None)
                    else:
                        os.environ["CUBLAS_WORKSPACE_CONFIG"] = before
                return _yolo
    except Exception as e:  # noqa: BLE001
        print(f"[sig_eyebar] 认脸框的模型用不了：{e}")
    _yolo_failed = True
    return None


def _rotate(img, angle):
    """把图逆时针转 angle 度（画布放大到装得下），返回转好的图和"转好的图上的点 → 原图上的点"的矩阵。"""
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    cos, sin = abs(m[0, 0]), abs(m[0, 1])
    nw, nh = int(h * sin + w * cos), int(h * cos + w * sin)
    m[0, 2] += nw / 2 - w / 2
    m[1, 2] += nh / 2 - h / 2
    out = cv2.warpAffine(img, m, (nw, nh), borderValue=(127, 127, 127))
    return out, cv2.invertAffineTransform(m)


def _detect_once(det, img, long_side):
    h, w = img.shape[:2]
    s = long_side / max(h, w)
    small = cv2.resize(img, (max(32, int(w * s)), max(32, int(h * s)))) if s < 1 else img
    if s >= 1:
        s = 1.0
    det.setInputSize((small.shape[1], small.shape[0]))
    _, faces = det.detect(small)
    out = []
    if faces is None:
        return out
    for f in faces:
        x, y, bw, bh = f[0:4] / s
        pts = (f[4:14] / s).reshape(5, 2)   # 右眼、左眼、鼻尖、右嘴角、左嘴角
        out.append({"box": (x, y, bw, bh), "pts": pts, "score": float(f[14])})
    return out


def find_faces(bgr, min_score=0.6):
    """图上的脸。每张：eye（两只眼睛的中点）、up（从嘴到眼的方向，单位向量）、size（脸有多大）、score。"""
    det = _load_yunet()
    found = []
    for angle in (0, 90, 180, 270, 45, 135, 225, 315):
        img, inv = (bgr, None) if angle == 0 else _rotate(bgr, angle)
        for long_side in (640, 1152):
            for f in _detect_once(det, img, long_side):
                need = min_score if angle == 0 else max(min_score, 0.7)
                if f["score"] < need:
                    continue
                pts = f["pts"]
                x, y, bw, bh = f["box"]
                corners = np.array([[x, y], [x + bw, y], [x + bw, y + bh], [x, y + bh]], dtype=np.float64)
                if inv is not None:
                    pts = (inv[:, :2] @ pts.T).T + inv[:, 2]
                    corners = (inv[:, :2] @ corners.T).T + inv[:, 2]
                eye = (pts[0] + pts[1]) / 2
                mouth = (pts[3] + pts[4]) / 2
                v = eye - mouth
                n = float(np.linalg.norm(v))
                size = float(math.sqrt(max(bw * bh, 1.0)))
                if n < size * 0.12:      # 眼睛和嘴挤在一起：不是一张像样的脸
                    continue
                found.append({"eye": eye, "up": v / n, "size": size, "score": f["score"],
                              "center": corners.mean(axis=0), "eye_gap": float(np.linalg.norm(pts[0] - pts[1]))})
    # 同一张脸在几个方向、两种大小上都认出来：留分数最高的
    found.sort(key=lambda f: -f["score"])
    kept = []
    for f in found:
        if all(np.linalg.norm(f["center"] - k["center"]) > 0.6 * max(f["size"], k["size"]) for k in kept):
            kept.append(f)
    return kept


def _yolo_boxes(bgr, conf=0.25):
    """认脸框（正着、倒着各认一遍）。返回 [(x1, y1, x2, y2, 分数)]；模型用不了返回 None。"""
    model = _load_yolo()
    if model is None:
        return None
    h, w = bgr.shape[:2]
    out = []
    try:
        for flip in (False, True):
            img = cv2.rotate(bgr, cv2.ROTATE_180) if flip else bgr
            res = model.predict(img, conf=conf, verbose=False)
            for box, sc in zip(res[0].boxes.xyxy.cpu().numpy(), res[0].boxes.conf.cpu().numpy()):
                x1, y1, x2, y2 = map(float, box)
                if flip:
                    x1, y1, x2, y2 = w - x2, h - y2, w - x1, h - y1
                if all(abs((x1 + x2) / 2 - (o[0] + o[2]) / 2) > 0.5 * (x2 - x1) or abs((y1 + y2) / 2 - (o[1] + o[3]) / 2) > 0.5 * (y2 - y1) for o in out):
                    out.append((x1, y1, x2, y2, float(sc)))
    except Exception as e:  # noqa: BLE001
        print(f"[sig_eyebar] 认脸框出错：{e}")
        return None
    return out


def _inside(pt, box, grow=0.15):
    x1, y1, x2, y2 = box[:4]
    gx, gy = (x2 - x1) * grow, (y2 - y1) * grow
    return x1 - gx <= pt[0] <= x2 + gx and y1 - gy <= pt[1] <= y2 + gy


def _draw_bar(img, f):
    """跟着脸的朝向，在眼睛上画一条实心黑条：长度比脸宽一点，厚度盖住眉毛到眼袋。"""
    up = f["up"]
    along = np.array([-up[1], up[0]])
    size = f["size"]
    half_len = 0.62 * size
    half_th = 0.135 * size
    c = f["eye"] + up * (0.01 * size)
    quad = np.array([c - along * half_len - up * half_th, c + along * half_len - up * half_th,
                     c + along * half_len + up * half_th, c - along * half_len + up * half_th])
    cv2.fillPoly(img, [np.round(quad).astype(np.int32)], (0, 0, 0), lineType=cv2.LINE_AA)


def apply_eye_bar(bgr, mode="bar"):
    """返回 (画好的图, 画了几处)。

    YuNet 转着方向认，会把肚子、屁股、膝盖认成一张大脸（实测九张图里六张有）；认脸框的模型不会。
    所以 YuNet 认出的脸要落在认脸框里才算。认脸框的模型用不了时，退回按大小筛（比画面短边的 45% 还大的不要）。
    """
    out = bgr.copy()
    h, w = bgr.shape[:2]
    # leak：眼睛被手挡着的脸，YuNet 要么认不出、要么分数低；分数高的才是眼睛露出来了
    faces = find_faces(bgr, min_score=0.6)
    boxes = _yolo_boxes(bgr)
    if boxes is None:
        faces = [f for f in faces if f["size"] < 0.45 * min(h, w)]
    else:
        faces = [f for f in faces if any(_inside(f["center"], b) for b in boxes)]
    seen = [round(f["score"], 2) for f in faces]
    if mode == "leak":
        faces = [f for f in faces if f["score"] >= LEAK_SCORE]
    if mode == "safety" and boxes is not None:
        # 背对镜头的照片，后脑勺的头发会被两个模型都当成一张分数不高的脸（12-19 实测两张：0.84 / 0.72、0.85 / 0.74），
        # 结果后脑勺上横一条黑条。真画出来的脸两个分数都高（0.9 以上 / 0.85 以上）。两个里有一个够高才补。
        def _box_conf(f):
            return max((b[4] for b in boxes if _inside(f["center"], b)), default=0.0)
        faces = [f for f in faces if f["score"] >= SAFETY_SCORE or _box_conf(f) >= SAFETY_BOX]
    n = 0
    for f in faces:
        _draw_bar(out, f)
        n += 1
    print(f"[sig_eyebar] {mode}：认出的脸分数 {seen}，认脸框 {[round(b[4], 2) for b in (boxes or [])]}")
    if mode == "bar" and boxes and not faces:
        # YuNet 一张脸都没给出眼睛、认脸框却认出了脸（多半是角度太偏）：盖住最像脸的那一个框里眼睛那一带。
        # 只在 YuNet 一无所获时用：它已经找到脸的图里，认脸框多出来的那个框实测是误认（把下身认成脸，盖了一块黑）。
        box = max(boxes, key=lambda b: b[4])
        if box[4] >= 0.6:
            x1, y1, x2, y2 = box[:4]
            cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
            bw, bh = (x2 - x1) * 0.96, (y2 - y1) * 0.5
            cv2.rectangle(out, (int(cx - bw / 2), int(cy - bh * 0.62)), (int(cx + bw / 2), int(cy + bh * 0.38)), (0, 0, 0), -1)
            n += 1
    return out, n


class SigEyeBar:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "mode": (["bar", "safety", "leak"],)}}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "smart-image-gen"

    def run(self, images, mode="bar"):
        import torch
        outs = []
        for img in images:
            rgb = (img.cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
            try:
                bgr, n = apply_eye_bar(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), mode)
                print(f"[sig_eyebar] {mode}：画了 {n} 处")
                rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            except Exception as e:  # noqa: BLE001
                # 画不了黑条不能把没挡脸的图放出去：整张图存不下来，插件那边会报错让用户重画
                raise RuntimeError(f"黑条遮眼没画成：{e}") from e
            outs.append(torch.from_numpy(rgb.astype(np.float32) / 255.0))
        return (torch.stack(outs).to(images.device),)


NODE_CLASS_MAPPINGS = {"SigEyeBar": SigEyeBar}
NODE_DISPLAY_NAME_MAPPINGS = {"SigEyeBar": "黑条遮眼（smart-image-gen）"}
