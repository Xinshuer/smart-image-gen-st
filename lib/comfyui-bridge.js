// Direct ComfyUI POST bridge. Loads a workflow JSON file, replaces
// %prompt%/%negative_prompt%/%width%/%height%/%steps%/%denoise%, randomizes
// seed (or uses provided), POSTs to /prompt, polls /history, returns image URL.
//
// Workflows are file-system files referenced by smart-phone settings.
// We fetch them via fetch('file://...') is blocked in browser, so instead
// we expect ST to have them addressable via HTTP path (we'll let user paste
// the workflow JSON inline in settings as fallback).
//
// Better approach: use ST's `/api/files` if available; otherwise read raw text
// from a path the user pastes. For now expose three paths to settings and let
// fetch try via plain fetch (works if ST's static server includes them).
//
// NOTE: We CANNOT fetch arbitrary g:/ paths from a browser-bound extension.
// So we mirror the workflow JSONs into the extension dir at install time, OR
// we let the user paste workflow content directly.
//
// Strategy adopted: bundle the 3 workflow templates inside the extension as
// JS modules (workflows.js) so we don't need any file fetching. Users can
// override paths in settings if they want different workflows.

import { workflowTemplates } from './workflows.js';

// v0.11.8 所有 6 个 workflow 节点 ID 完全一致（1=ckpt / 7=pos / 8=neg / 9=latent / 10=KSampler），
// 简化为统一常量，避免 NODE_IDS 表条目和 workflowTemplates 不一致漏修。
const STD_NODE_IDS = { positive: '7', negative: '8', latent: '9', sampler: '10' };
const NODE_IDS = {
    asian_realism:      STD_NODE_IDS,
    wai_anihentai:      STD_NODE_IDS,
    unholy_desire:      STD_NODE_IDS,
    nova_asian_il:      STD_NODE_IDS,
    nova_orange_xl:     STD_NODE_IDS, // v0.11.20
    lustify_v8:         STD_NODE_IDS,
};

// 每个 ComfyUI 地址上一回用的是哪个模型（这个页面里记的；别的设备也在用同一台 ComfyUI 时靠黑图重画兜底）
const lastModelByUrl = new Map();
const MOSS_MODELS = new Set(['jade_moss', 'gonzalomo_moss', 'moody_moss', 'paxsinica_moss', 'realblend_moss', 'clmd_anime_moss']);

export class ComfyUIBridge {
    constructor({ baseUrl = 'http://127.0.0.1:8188' } = {}) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.clientId = `smart-imgen-${Math.random().toString(36).slice(2, 10)}`;
    }

    async generate({ model = 'pony', positive, negative, width, height, steps = 30, cfg, sampler, scheduler, seed = null, denoise = 1.0, pathContext = null, lorasApplied = [], poseControl = null }) {
        const tpl = workflowTemplates[model];
        if (!tpl) throw new Error(`Unknown model: ${model}`);
        const wf = JSON.parse(JSON.stringify(tpl));

        const ids = NODE_IDS[model] || STD_NODE_IDS;
        wf[ids.positive].inputs.text = positive;
        wf[ids.negative].inputs.text = negative;
        wf[ids.latent].inputs.width = width;
        wf[ids.latent].inputs.height = height;
        wf[ids.sampler].inputs.steps = steps;
        wf[ids.sampler].inputs.denoise = denoise;
        if (cfg !== undefined) wf[ids.sampler].inputs.cfg = cfg;
        if (sampler) wf[ids.sampler].inputs.sampler_name = sampler;
        if (scheduler) wf[ids.sampler].inputs.scheduler = scheduler;
        wf[ids.sampler].inputs.seed = seed ?? randomSeed();

        // v0.11.19 触发式 LoRA 注入 — 在 deep-cloned wf 上插 LoraLoader 节点链 + 重连 downstream
        if (Array.isArray(lorasApplied) && lorasApplied.length > 0) {
            injectLoraChain(wf, lorasApplied);
        }

        // v0.12.0 姿势 ControlNet 注入 — 聊天检测到姿势预设时，用 OpenPose 骨架锁定体位。
        // 必须在 LoRA 注入之后（LoRA rewire KSampler.model；这里 rewire KSampler.positive/negative，互不冲突）。
        if (poseControl && poseControl.image) {
            injectControlNetPose(wf, poseControl, ids);
        }

        // v0.11.13 FaceDetailer (node 31) 必须独立随机种子。
        // workflowTemplates 里写死 seed=12345 → 每次都用同一噪声重绘脸 →
        // 实测 illustAsianCoser/lustify 写实模型脸全部收敛同一张。
        // 用主 seed 派生（异或偏移），保持单次出图的 face/body 关联但跨次随机。
        if (wf['31'] && wf['31'].inputs) {
            wf['31'].inputs.seed = (wf[ids.sampler].inputs.seed ^ 0x5a5a5a5a) >>> 0;
        }

        // v0.11.16 本地存储组织 — patch SaveImage 节点 (id=12) 的 filename_prefix，
        // 让 ComfyUI 把图保存到 `worldbookName/characterName/category/原前缀` 子目录，
        // 而不是平铺到 ComfyUI/output 根下。ComfyUI SaveImage 支持 / 自动建子目录。
        // pathContext 形如 { worldbookName, characterName, category }，任一可缺省（缺时回退 _misc）。
        if (pathContext && wf['12'] && wf['12'].inputs) {
            const world = sanitizeFsName(pathContext.worldbookName) || '_misc';
            const char = sanitizeFsName(pathContext.characterName) || '_unknown';
            const category = sanitizeFsName(pathContext.category) || 'misc';
            const oldPrefix = wf['12'].inputs.filename_prefix || 'output';
            // 结构：worldbook/character/category/oldPrefix（ComfyUI 会自动 _NNNNN_ 自增编号）
            wf['12'].inputs.filename_prefix = `${world}/${char}/${category}/${oldPrefix}`;
        }

        // 换模型、而且新旧里有 MOSS 架构的（Jade Moss、GonzaLomo）：先让 ComfyUI 把显存里的模型卸干净再加载。
        // 不卸的话它只"部分卸载"，切过去头一张常常是黑图（12-17 实测，开不开动态显存都一样）。
        const prev = lastModelByUrl.get(this.baseUrl);
        if (prev && prev !== model && (MOSS_MODELS.has(prev) || MOSS_MODELS.has(model))) await this.freeModels();
        lastModelByUrl.set(this.baseUrl, model);

        const promptId = await this.queue(wf);
        const result = await this.waitFor(promptId);
        let out = pickOutputImage(result);
        if (!out) throw new Error('ComfyUI returned no image');

        // 黑图：ComfyUI 在几个大模型之间切换以后，出的图有时整张是黑的，换种子、换提示词都没用，
        // 得让它把模型卸掉重新加载（12-17 实测）。黑图的 PNG 只有几 KB，看文件大小就认得出来。
        // 根子在读句子的模型用的文字编码器（qwen3.5 量化版）：它在显存里被挪动以后，输出有时全是无效值。
        // 启动 ComfyUI 时带 --disable-comfy-compiler 能去掉大部分（启动ComfyUI.bat 已带），剩下偶发的靠这里兜。
        for (let attempt = 1; attempt <= 2 && await this.looksBlank(out); attempt++) {
            console.warn(`[smart-image-gen] ${model} 出了一张黑图，让 ComfyUI 卸载模型后重画（第 ${attempt} 次）`);
            await this.freeModels();
            // 提示词和种子都没变，ComfyUI 会直接拿缓存的结果，所以种子挪一位
            wf[ids.sampler].inputs.seed = Number(wf[ids.sampler].inputs.seed) + 1;
            const again = pickOutputImage(await this.waitFor(await this.queue(wf)));
            if (again) out = again;
        }
        if (MOSS_MODELS.has(model) && await this.looksBlank(out)) {
            throw new Error('出来的是黑图，重画两次还是黑的。把电脑上的 ComfyUI 关掉重开一次。');
        }

        return {
            imageUrl: this.viewUrl(out),
            seed: wf[ids.sampler].inputs.seed,
        };
    }

    /** 让 ComfyUI 把显存里的模型都卸掉（下一张会重新加载）。 */
    async freeModels() {
        try {
            await fetch(`${this.baseUrl}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) });
            await sleep(1500);
        } catch { /* 卸不了就照常画 */ }
    }

    /** 这张图是不是整张一个颜色（黑图）：正常的图一两兆以上，纯色的 PNG 只有几 KB。查不了就当不是。 */
    async looksBlank(out) {
        try {
            const url = this.viewUrl(out);
            let size = NaN;
            const head = await fetch(url, { method: 'HEAD' });
            if (head.ok) size = Number(head.headers.get('content-length'));
            if (!Number.isFinite(size) || size <= 0) size = (await (await fetch(url)).blob()).size;
            return size > 0 && size < 40000;
        } catch {
            return false;
        }
    }

    async queue(wf) {
        const resp = await fetch(`${this.baseUrl}/prompt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: wf, client_id: this.clientId }),
        });
        if (!resp.ok) throw new Error(`ComfyUI /prompt ${resp.status}: ${await resp.text()}`);
        const data = await resp.json();
        if (!data.prompt_id) throw new Error('ComfyUI did not return prompt_id');
        return data.prompt_id;
    }

    async waitFor(promptId, { intervalMs = 1500, timeoutMs = 180_000 } = {}) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const resp = await fetch(`${this.baseUrl}/history/${promptId}`);
            if (resp.ok) {
                const data = await resp.json();
                const entry = data[promptId];
                if (entry?.status?.completed) return entry;
                if (entry?.status?.status_str === 'error') {
                    throw new Error('ComfyUI generation error: ' + JSON.stringify(entry.status));
                }
            }
            await sleep(intervalMs);
        }
        // 到时间了还没出图：先看它是不是还在 ComfyUI 的队列里排着。前面排着别的图时（一次刷出十来条带图的动态），
        // 排队就能排过三分钟；这时候当成失败的话，界面一重画又会把同一张图再提交一遍，越排越长（12-17 实测，同一张图画了两遍）。
        // 还在队里就接着等，最多等到十五分钟。
        const hardStop = Date.now() + 12 * 60_000;
        while (Date.now() < hardStop && await this.inQueue(promptId)) {
            await sleep(3000);
            const resp = await fetch(`${this.baseUrl}/history/${promptId}`).catch(() => null);
            if (resp?.ok) {
                const entry = (await resp.json())[promptId];
                if (entry?.status?.completed) return entry;
                if (entry?.status?.status_str === 'error') throw new Error('ComfyUI generation error: ' + JSON.stringify(entry.status));
            }
        }
        const last = await fetch(`${this.baseUrl}/history/${promptId}`).then(r => r.json()).catch(() => ({}));
        if (last[promptId]?.status?.completed) return last[promptId];
        throw new Error('ComfyUI generation timed out');
    }

    /** 这张图是不是还在 ComfyUI 的队列里（正在画或者排着）。查不了就当不在。 */
    async inQueue(promptId) {
        try {
            const q = await (await fetch(`${this.baseUrl}/queue`)).json();
            return [...(q.queue_running || []), ...(q.queue_pending || [])].some(item => item?.[1] === promptId);
        } catch { return false; }
    }

    viewUrl({ filename, subfolder = '', type = 'output' }) {
        const params = new URLSearchParams({ filename, subfolder, type });
        return `${this.baseUrl}/view?${params.toString()}`;
    }
}

function pickOutputImage(historyEntry) {
    const outputs = historyEntry.outputs || {};
    for (const nodeOut of Object.values(outputs)) {
        if (Array.isArray(nodeOut.images) && nodeOut.images.length) {
            return nodeOut.images[nodeOut.images.length - 1];
        }
    }
    return null;
}

function randomSeed() {
    // ComfyUI seed is uint64; JS safely handles up to 2^53
    return Math.floor(Math.random() * 0xfffffffff);
}

function sleep(ms) {
    return new Promise((res) => setTimeout(res, ms));
}

// v0.11.16 文件系统安全的目录/文件名清洗
// - 删除 Windows / Linux / Termux 都禁止的字符
// - trim 空格，避免末尾 . 或空格（Windows 拒）
// - 中文/日文/韩文等 Unicode 保留
// - 长度 cap 80（避免某些 FS 单段长度上限 255 但留余地给 prefix）
function sanitizeFsName(s) {
    if (!s) return '';
    let out = String(s)
        // Windows / Linux 通用禁字符 + 控制字符
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
        // 中文 "/" 和制表符
        .replace(/[／｜＼？＊：＜＞"]/g, '')
        // 折叠多空格 + trim
        .replace(/\s+/g, ' ')
        .trim()
        // Windows 禁末尾 . 或空格
        .replace(/[. ]+$/, '');
    if (out.length > 80) out = out.slice(0, 80);
    // 全空 / 保留名兜底
    const RESERVED = new Set(['CON','PRN','AUX','NUL','COM1','COM2','LPT1','LPT2','.','..']);
    if (!out || RESERVED.has(out.toUpperCase())) return '';
    return out;
}

// ─────────────────────────────────────────────────────────────────────────
// v0.11.19 LoRA 注入器 — 把 N (1-3) 个 LoraLoader 节点串联插到工作流里
//
// 两种插入模式：
//   ① 节点 5 存在且是 LoraLoader（5 个 DMD2 工作流：wai/asian_realism/diving/nova/lustify）
//      → 链在节点 5 之后；rewire 7.clip / 8.clip / 10.model / 31.model / 31.clip
//   ② 无节点 5（unholy_desire — 无 DMD2 LoRA，有节点 6 ApplyFBCacheOnModel）
//      → 链在节点 1 之后；rewire 6.model / 7.clip / 8.clip / 31.clip
//      （31.model 保持 [6,0]：FBCache 包装的是新 LoRA 链尾的输出）
//
// 节点 ID 51 / 52 / 53（最大 3 个）；原 workflow 最大 ID 31，不冲突。
// ─────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────
// v0.12.0 姿势 ControlNet 注入器 — 插 LoadImage(骨架) → ControlNetLoader(union promax)
//   → SetUnionControlNetType(openpose) → ControlNetApplyAdvanced，再把 KSampler 的
//   positive/negative 改接到 ApplyAdvanced 的输出。节点 ID 60-63（不与 LoRA 51-53 / 原图 ≤31 冲突）。
//
// pose = { image:'skel_xxx.png', strength?:0.85, endPercent?:0.9 }
//   - image 必须已存在于目标 ComfyUI 的 input/ 目录（骨架库由 tools/poselib.py 预生成）。
//   - ApplyAdvanced 的 positive/negative 取 CLIPTextEncode 原始输出（[7,0]/[8,0]），
//     不受 LoRA 对 CLIP 输入端 rewire 的影响。vae 取 checkpoint（[1,2]）。
// ─────────────────────────────────────────────────────────────────────────
function injectControlNetPose(wf, pose, ids) {
    if (!wf[ids.sampler]) return;
    wf['60'] = { inputs: { image: pose.image }, class_type: 'LoadImage' };
    wf['61'] = { inputs: { control_net_name: 'controlnet-union-sdxl-promax.safetensors' }, class_type: 'ControlNetLoader' };
    wf['62'] = { inputs: { control_net: ['61', 0], type: 'openpose' }, class_type: 'SetUnionControlNetType' };
    wf['63'] = {
        inputs: {
            positive: [ids.positive, 0],
            negative: [ids.negative, 0],
            control_net: ['62', 0],
            image: ['60', 0],
            strength: (typeof pose.strength === 'number') ? pose.strength : 0.85,
            start_percent: 0.0,
            end_percent: (typeof pose.endPercent === 'number') ? pose.endPercent : 0.9,
            vae: ['1', 2],
        },
        class_type: 'ControlNetApplyAdvanced',
    };
    wf[ids.sampler].inputs.positive = ['63', 0];
    wf[ids.sampler].inputs.negative = ['63', 1];
}

function injectLoraChain(wf, loras) {
    const hasNode5LoRA = wf['5'] && wf['5'].class_type === 'LoraLoader';
    let modelRef = hasNode5LoRA ? ['5', 0] : ['1', 0];
    let clipRef = hasNode5LoRA ? ['5', 1] : ['1', 1];

    let lastNodeId = null;
    for (let i = 0; i < loras.length; i++) {
        const lora = loras[i];
        const nodeId = String(51 + i); // 51 / 52 / 53
        wf[nodeId] = {
            inputs: {
                model: modelRef,
                clip: clipRef,
                lora_name: lora.file,
                strength_model: lora.weight.model,
                strength_clip: lora.weight.clip,
            },
            class_type: 'LoraLoader',
        };
        modelRef = [nodeId, 0];
        clipRef = [nodeId, 1];
        lastNodeId = nodeId;
    }

    // 重连 downstream
    // 通用 DMD2 recipe（5 个工作流共用）：7/8 clip、10 model、31 model+clip 全 rewire
    // unholy_desire recipe：6.model（FBCache 输入）、7/8 clip、31 clip rewire；31.model 不动
    const recipe = hasNode5LoRA
        ? [
            ['7', 'clip'],
            ['8', 'clip'],
            ['10', 'model'],
            ['31', 'model'],
            ['31', 'clip'],
        ]
        : [
            ['6', 'model'],
            ['7', 'clip'],
            ['8', 'clip'],
            ['31', 'clip'],
        ];

    for (const [nodeId, field] of recipe) {
        if (!wf[nodeId] || !wf[nodeId].inputs) continue;
        wf[nodeId].inputs[field] = (field === 'model') ? [lastNodeId, 0] : [lastNodeId, 1];
    }
}
