# -*- coding: utf-8 -*-
"""smart-image-gen 的清图接口（装在电脑的 ComfyUI 上）。

装法：把 sig_cleanup 这个文件夹整个放进 ComfyUI 的 custom_nodes 目录，重启 ComfyUI。

插件出的图都存在 output/<世界书>/<人物>/<类别>/ 下面。这里只删聊天和帖子里用过就不用留的那几类，
人设图（类别 ref）和 output 里别的东西（别的项目、手动出的图）一概不碰。

  GET  /sig/cleanup   只统计：每一类有几张、占多少
  POST /sig/cleanup   删掉，回删了几张、腾出多少
       两个都可以带 ?refs=1：人设图也算进去（"全部清掉"用的）。回的结果里 refs=true 表示这一版认这个参数。
  POST /sig/cleanup/ref   {subfolder, filename} 删一张人设图（"换一张"以后被顶掉的那张）
"""
import os

# ── 黑图的根子（12-18 查清）──
# 现象：RTX 50 系显卡上，画过带 FaceDetailer 的动漫图、或者画过带黑条的图以后，MOSS 真人模型的图有时整张是黑的，
# 之后画什么都黑，清缓存时好时坏，重开 ComfyUI 才稳。坏的是文字编码器（qwen3.5）在显存里的权重。
# 原因：ultralytics 每建一个 YOLO 模型，都会把这个进程的环境变量 CUBLAS_WORKSPACE_CONFIG 改成 ":4096:8"。
# 这时显卡的矩阵运算库已经按默认大小分好了工作区，变量一改它按新大小去写，写出了界，冲坏了显存里旁边的权重
#（ComfyUI issue #15110 里有人拿内存检查工具抓到的；本机对照：不设这个变量，整套流程出 8 次黑图，设了以后 0 次）。
# 解法：在矩阵运算库分工作区之前就把变量定成这个值，后面 ultralytics 再设一遍也是同一个值，不会再越界。
# 这里在 ComfyUI 装节点的时候设（那时还没开始算任何东西）；启动ComfyUI.bat、启动画图.bat 里也设了，两处有一处生效就行。
os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")

import folder_paths
from aiohttp import web
from server import PromptServer

# 聊天、短信、群聊、朋友圈、论坛、小红书、合影、楼层画图、直接画人物
DISPOSABLE = {"inline", "sms", "group", "moments", "forum", "xhs", "misc", "group_photo", "scene", "outfit"}
KEEP = {"ref"}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp"}


def _scan(include_refs=False):
    """列出 output/<世界书>/<人物>/<类别>/<图> 里类别属于可删那几类的图。只认正好这一层，不往更深处找。
    include_refs：人设图（类别 ref）也列进去。"""
    root = os.path.realpath(folder_paths.get_output_directory())
    found = []
    kept = 0
    for world in os.scandir(root):
        if not world.is_dir(follow_symlinks=False):
            continue
        for char in os.scandir(world.path):
            if not char.is_dir(follow_symlinks=False):
                continue
            for cat in os.scandir(char.path):
                if not cat.is_dir(follow_symlinks=False):
                    continue
                if cat.name in KEEP and not include_refs:
                    kept += sum(1 for f in os.scandir(cat.path) if f.is_file() and os.path.splitext(f.name)[1].lower() in IMAGE_EXT)
                    continue
                if cat.name not in DISPOSABLE and cat.name not in KEEP:
                    continue
                for f in os.scandir(cat.path):
                    if not f.is_file(follow_symlinks=False):
                        continue
                    if os.path.splitext(f.name)[1].lower() not in IMAGE_EXT:
                        continue
                    real = os.path.realpath(f.path)
                    if os.path.commonpath([root, real]) != root:
                        continue
                    found.append((cat.name, real, f.stat().st_size))
    return root, found, kept


def _want_refs(request):
    return str(request.query.get("refs", "")).lower() in ("1", "true", "yes")


def _summary(found, kept, include_refs=False):
    by = {}
    for cat, _path, size in found:
        c = by.setdefault(cat, {"files": 0, "bytes": 0})
        c["files"] += 1
        c["bytes"] += size
    return {"files": len(found), "bytes": sum(x[2] for x in found), "byCategory": by, "keptRef": kept, "refs": bool(include_refs)}


@PromptServer.instance.routes.get("/sig/cleanup")
async def sig_cleanup_stat(request):
    refs = _want_refs(request)
    _root, found, kept = _scan(refs)
    return web.json_response(_summary(found, kept, refs))


@PromptServer.instance.routes.post("/sig/cleanup")
async def sig_cleanup_run(request):
    refs = _want_refs(request)
    root, found, kept = _scan(refs)
    deleted, freed, failed = 0, 0, 0
    dirs = set()
    for _cat, path, size in found:
        try:
            os.remove(path)
            deleted += 1
            freed += size
            dirs.add(os.path.dirname(path))
        except OSError:
            failed += 1
    # 删空了的类别目录、人物目录、世界书目录顺手收掉（里面还有东西的 rmdir 会失败，留着）
    for d in sorted(dirs, key=len, reverse=True):
        cur = d
        while cur != root and os.path.commonpath([root, cur]) == root:
            try:
                os.rmdir(cur)
            except OSError:
                break
            cur = os.path.dirname(cur)
    out = _summary(found, kept, refs)
    out.update({"deleted": deleted, "freed": freed, "failed": failed})
    return web.json_response(out)


@PromptServer.instance.routes.post("/sig/cleanup/ref")
async def sig_cleanup_one_ref(request):
    """删一张人设图：用户点"换一张"以后被顶掉的那张。只删 output/<世界书>/<人物>/ref/<图> 这一层的图片文件。"""
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"deleted": False, "error": "bad json"}, status=400)
    sub = str(body.get("subfolder") or "").replace("\\", "/").strip("/")
    name = str(body.get("filename") or "")
    parts = sub.split("/")
    if len(parts) != 3 or parts[2] != "ref" or any(p in ("", ".", "..") for p in parts):
        return web.json_response({"deleted": False, "error": "not a ref image"}, status=400)
    if not name or os.path.basename(name) != name or os.path.splitext(name)[1].lower() not in IMAGE_EXT:
        return web.json_response({"deleted": False, "error": "bad filename"}, status=400)
    root = os.path.realpath(folder_paths.get_output_directory())
    real = os.path.realpath(os.path.join(root, *parts, name))
    if os.path.commonpath([root, real]) != root or os.path.dirname(real) != os.path.realpath(os.path.join(root, *parts)):
        return web.json_response({"deleted": False, "error": "outside output"}, status=400)
    if not os.path.isfile(real):
        return web.json_response({"deleted": False, "error": "not found"})
    try:
        size = os.path.getsize(real)
        os.remove(real)
    except OSError as e:
        return web.json_response({"deleted": False, "error": str(e)})
    return web.json_response({"deleted": True, "freed": size})


# 黑条遮眼的节点（eyebar.py）。它要 OpenCV；装不上也不影响上面的清图接口
try:
    from .eyebar import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS
except Exception as e:  # noqa: BLE001
    print(f"[sig_cleanup] 黑条遮眼的节点没装上：{e}")
    NODE_CLASS_MAPPINGS = {}
    NODE_DISPLAY_NAME_MAPPINGS = {}

# 一批图的提示词先一次编完再连着画（condcache.py）
try:
    from . import condcache as _condcache
    NODE_CLASS_MAPPINGS = {**NODE_CLASS_MAPPINGS, **_condcache.NODE_CLASS_MAPPINGS}
    NODE_DISPLAY_NAME_MAPPINGS = {**NODE_DISPLAY_NAME_MAPPINGS, **_condcache.NODE_DISPLAY_NAME_MAPPINGS}
except Exception as e:  # noqa: BLE001
    print(f"[sig_cleanup] 提示词先编的节点没装上：{e}")
