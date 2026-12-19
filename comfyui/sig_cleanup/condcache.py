# -*- coding: utf-8 -*-
"""一批图的提示词先一次编完，再连着画（12-19）。

为什么：MOSS 这一路的文字编码器（qwen3.5，7 GB）和画图模型轮流进显存，每画一张都要搬一趟，
一张图里将近一半的时间花在搬模型上。一帖十二张的时候，提示词其实早就定了：
先交一个只编提示词的任务（SigCondWarm），把这一批的提示词一口气编完，结果留在内存里；
后面每张图的任务用 SigCondGet 按文字取现成的结果，文字编码器连载都不用载，画图模型就一直留在显存里连着画。

SigCondGet 的 clip 是"用到才算"的输入：取得到现成结果时，上游的 CLIPLoader 根本不执行；
取不到（ComfyUI 重启过、没预先编、被挤出去了）就照老办法现编一次并记下，所以什么时候用它都不会画错。
编出来的东西跟自带的 CLIPTextEncode 是同一个调用，同一条提示词同一个种子画出来逐个像素一样。
"""
import hashlib
import json
import threading
from collections import OrderedDict

import torch

MAX_ENTRIES = 600
MAX_BYTES = 3 * 1024 ** 3

_lock = threading.Lock()
_cache = OrderedDict()  # key -> (conditioning, bytes)
_bytes = 0


def _key(enc, text):
    return hashlib.sha1((str(enc) + "\n" + str(text)).encode("utf-8")).hexdigest()


def _to_cpu(x):
    if isinstance(x, torch.Tensor):
        return x.detach().to("cpu")
    if isinstance(x, dict):
        return {k: _to_cpu(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return type(x)(_to_cpu(v) for v in x)
    return x


def _size(x):
    if isinstance(x, torch.Tensor):
        return x.numel() * x.element_size()
    if isinstance(x, dict):
        return sum(_size(v) for v in x.values())
    if isinstance(x, (list, tuple)):
        return sum(_size(v) for v in x)
    return 0


def _put(key, cond):
    global _bytes
    cond = _to_cpu(cond)
    n = _size(cond)
    with _lock:
        if key in _cache:
            _bytes -= _cache.pop(key)[1]
        _cache[key] = (cond, n)
        _bytes += n
        while _cache and (len(_cache) > MAX_ENTRIES or _bytes > MAX_BYTES):
            _, (_, m) = _cache.popitem(last=False)
            _bytes -= m
    return cond


def _get(key):
    with _lock:
        hit = _cache.get(key)
        if hit is None:
            return None
        _cache.move_to_end(key)
        return hit[0]


def _encode(clip, text):
    if clip is None:
        raise RuntimeError("SigCond：没有接上文字编码器（clip）")
    return clip.encode_from_tokens_scheduled(clip.tokenize(text))


def _unload(clip):
    """编完就把文字编码器从显存里卸掉。
    不卸的话（ComfyUI 不带 --disable-smart-memory 时）它有五六个 GB 赖在显存里，画图模型只剩一 GB 多的余量，
    采样从每步 0.9 秒掉到 1.35 秒（12-19 实测）。卸掉以后画图模型整个留在显存里连着画。"""
    try:
        import comfy.model_management as mm
        mm.unload_model_and_clones(clip.patcher)
        mm.soft_empty_cache()
    except Exception as e:  # noqa: BLE001
        print(f"[sig_cleanup] 文字编码器没卸掉（不要紧，只是慢一点）：{e}")


def stats():
    with _lock:
        return {"entries": len(_cache), "bytes": _bytes}


class SigCondWarm:
    """把一批提示词一次编完留着。texts 是 JSON 数组（字符串）。enc 写文字编码器的文件名加类型，换了编码器就不会取错。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "clip": ("CLIP",),
            "texts": ("STRING", {"multiline": True, "default": "[]"}),
            "enc": ("STRING", {"default": ""}),
        }}

    RETURN_TYPES = ()
    FUNCTION = "warm"
    OUTPUT_NODE = True
    CATEGORY = "smart-image-gen"

    def warm(self, clip, texts, enc):
        try:
            items = json.loads(texts)
        except Exception:  # noqa: BLE001
            items = [texts]
        if not isinstance(items, list):
            items = [items]
        done = 0
        had = 0
        for t in items:
            t = str(t)
            k = _key(enc, t)
            if _get(k) is not None:
                had += 1
                continue
            _put(k, _encode(clip, t))
            done += 1
        if done:
            _unload(clip)
        s = stats()
        print(f"[sig_cleanup] 提示词先编：新编 {done} 条，已有 {had} 条；内存里共 {s['entries']} 条 {s['bytes'] / 1048576:.0f} MB")
        return {"ui": {"text": [json.dumps({"encoded": done, "had": had, **s})]}}


class SigCondGet:
    """按文字取编好的提示词；没有就现编一次。接在采样节点的 positive / negative 上，代替 CLIPTextEncode。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"multiline": True, "default": ""}),
                "enc": ("STRING", {"default": ""}),
            },
            "optional": {"clip": ("CLIP", {"lazy": True})},
        }

    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "get"
    CATEGORY = "smart-image-gen"

    def check_lazy_status(self, text, enc, clip=None):
        if clip is None and _get(_key(enc, text)) is None:
            return ["clip"]
        return []

    def get(self, text, enc, clip=None):
        k = _key(enc, text)
        hit = _get(k)
        if hit is not None:
            return (hit,)
        cond = _put(k, _encode(clip, text))
        _unload(clip)
        return (cond,)


def clear():
    """留着的结果全扔掉（出了黑图时用：文字编码器的权重要是坏过，那一批编出来的都不能要）。"""
    global _bytes
    with _lock:
        n = len(_cache)
        _cache.clear()
        _bytes = 0
    return n


# GET /sig/cond 看留着几条；POST /sig/cond/clear 全扔掉
try:
    from aiohttp import web
    from server import PromptServer

    @PromptServer.instance.routes.get("/sig/cond")
    async def _cond_stats(request):
        return web.json_response(stats())

    @PromptServer.instance.routes.post("/sig/cond/clear")
    async def _cond_clear(request):
        return web.json_response({"cleared": clear()})
except Exception as e:  # noqa: BLE001
    print(f"[sig_cleanup] 提示词先编的接口没挂上：{e}")


NODE_CLASS_MAPPINGS = {"SigCondWarm": SigCondWarm, "SigCondGet": SigCondGet}
NODE_DISPLAY_NAME_MAPPINGS = {"SigCondWarm": "提示词先编（smart-image-gen）", "SigCondGet": "取编好的提示词（smart-image-gen）"}
