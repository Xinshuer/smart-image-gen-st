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
import { addCleanSave, CLEAN_NODE } from './unmask.js';
import * as Submitted from './submitted.js';
import { useMossEnc } from './enc-pick.js';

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
    lox_realism_xl:     STD_NODE_IDS,
};

// 每个 ComfyUI 地址上一回用的是哪个模型（这个页面里记的；别的设备也在用同一台 ComfyUI 时靠黑图重画兜底）
const lastModelByUrl = new Map();
// gonzalomo_moss 已经从可选模型里拿掉、文件也删了；留在这儿只为了老图里记着这个名字时，换模型前照样先卸显存
const MOSS_MODELS = new Set(['asianjugg_moss', 'jade_moss', 'gonzalomo_moss', 'retina_moss', 'dirty_moss', 'yogi_moss', 'moody_moss', 'paxsinica_moss', 'realblend_moss', 'clmd_anime_moss']);

// ── 先编后画（12-19）──
// MOSS 这一路的文字编码器（7 GB）和画图模型轮流进显存，每张图有将近一半的时间花在搬模型上。
// 一帖十二张的时候：先交一个只编提示词的任务（warm），后面每张图取现成的结果（SigCondGet），
// 文字编码器不用再载。5080 上实测每张 Jade 13.5 → 8.5 秒、GonzaLomo 13.5 → 8.5、MOSS 动漫 11.5 → 6.5–7，
// 两种办法同一个种子画出来逐个像素一样（st-test/v24_condbatch.py）。节点在 comfyui/sig_cleanup/condcache.py。
const condNodesByUrl = new Map();   // ComfyUI 地址 → { ok, at }
const warmedByUrl = new Map();      // ComfyUI 地址 → 已经编过的（编码器 + 提示词）
/** 这份工作流的提示词是不是由单独的文字编码器（CLIPLoader）编的：是就返回认它的那串字，不是返回 ''。 */
function encKeyOf(wf, ids) {
    const pos = wf?.[ids.positive], neg = wf?.[ids.negative];
    if (pos?.class_type !== 'CLIPTextEncode' || neg?.class_type !== 'CLIPTextEncode') return '';
    const link = pos.inputs?.clip;
    const loader = Array.isArray(link) ? wf[link[0]] : null;
    if (loader?.class_type !== 'CLIPLoader' || neg.inputs?.clip?.[0] !== link[0]) return '';
    return `${loader.inputs.clip_name}|${loader.inputs.type}`;
}
/** 改回现编（黑图重画时：留着的结果可能是坏的）。 */
function revertCond(wf, ids) {
    for (const id of [ids.positive, ids.negative]) {
        if (wf[id]?.class_type === 'SigCondGet') wf[id] = { inputs: { text: wf[id].inputs.text, clip: wf[id].inputs.clip }, class_type: 'CLIPTextEncode' };
    }
}
/** 这个模型值不值得先编提示词：工作流里的文字编码器单独一个文件（CLIPLoader）、电脑上装了节点（12-20，手机插件暗格一批帖子等着一起编用）。 */
export async function warmableModel(baseUrl, model) {
    const tpl = workflowTemplates[model];
    if (!tpl || !encKeyOf(tpl, NODE_IDS[model] || STD_NODE_IDS)) return false;
    return ComfyUIBridge.prototype.hasCondNodes.call({ baseUrl: String(baseUrl || '').replace(/\/$/, '') });
}
function planOnlyError() { const e = new Error('只试拼提示词，不画'); e.planOnly = true; return e; }
/** 是不是"试拼"时抛出来的（lib/cond-warm.js 接住它）。 */
export function isPlanOnly(err) { return !!err?.planOnly; }

export class ComfyUIBridge {
    constructor({ baseUrl = 'http://127.0.0.1:8188' } = {}) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.clientId = `smart-imgen-${Math.random().toString(36).slice(2, 10)}`;
        this.promptId = '';       // 正在画的那一张在 ComfyUI 里的编号
        this.cancelled = false;   // cancel() 以后：不再交新的，等结果的地方直接抛错
        // 一键停止（stopAllComfy）：在那以前建的连接都算停了；记下这个页面交过任务的 client_id，停的时候只删自己的
        this.born = stopSerial;
        this._stopped = false;
        noteOurs(this);
    }

    // cancelled = 自己被 cancel() 了，或者点过"停止所有画图"（在那以前建的连接）
    get cancelled() { return !!this._cancelled || this._stopped || this.born !== stopSerial; }
    set cancelled(v) { this._cancelled = !!v; }

    /** 点了"停止所有画图"的这一张标上停（一键停止以后才建的连接、但属于停掉的那一张时用）。 */
    markStopped() { this._stopped = true; }

    /** 停下来时抛的错：一键停止的带 err.stopped = true（界面回到"还没画"），换模型的照旧。 */
    stopError() {
        if (this._stopped || this.born !== stopSerial) return stoppedError();
        return new Error('这张图停下了（换了画图模型）');
    }

    /**
     * 让这一张停下（换了画图模型）：正在画就打断，还排着就从 ComfyUI 的队列里拿掉。
     * 只动自己交的这一张，别的图（聊天楼层上画的）不碰。
     * @returns {Promise<boolean>} 真的停掉了一张
     */
    async cancel() {
        this.cancelled = true;
        const id = this.promptId;
        if (!id) return false;
        try {
            const q = await (await fetch(`${this.baseUrl}/queue`)).json();
            const isRunning = (q.queue_running || []).some(item => item?.[1] === id);
            const isPending = (q.queue_pending || []).some(item => item?.[1] === id);
            if (isRunning) {
                await fetch(`${this.baseUrl}/interrupt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: id }) });
                return true;
            }
            if (isPending) {
                await fetch(`${this.baseUrl}/queue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delete: [id] }) });
                return true;
            }
        } catch { /* 连不上：等结果的地方会自己抛错 */ }
        return false;
    }

    async generate({ model = 'pony', positive, negative, width, height, steps = 30, cfg, sampler, scheduler, seed = null, denoise = 1.0, pathContext = null, lorasApplied = [], poseControl = null, eyeBar = '' }) {
        const tpl = workflowTemplates[model];
        if (!tpl) throw new Error(`Unknown model: ${model}`);
        // 试拼（lib/cond-warm.js）：只把这张图的提示词记下来，不画
        if (this.planOnly) { this.planOnly.push({ model, positive, negative }); throw planOnlyError(); }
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
        // 姿势骨架是 SDXL 的 ControlNet，只挂在 SDXL 底模的工作流上（节点 1 是 checkpoint，VAE 在它的第 3 个输出）。
        // Anima、MOSS 这些用 UNETLoader 的工作流挂上去，ComfyUI 直接回 400（tuple index out of range），
        // 没有画图条目的人（聊天里新认识的人）在 Anima 模型下、他的话里带"跪趴""后入"这类词时整张图出不来（v28-U5，12-21）。
        // Absolute Realism（lox_realism_xl，LCM 8 步 CFG 1.6）挂上它也不行：骨架的线直接画进照片里、姿势也不照，同一天实测两张都是这样
        if (poseControl && poseControl.image && wf['1']?.class_type === 'CheckpointLoaderSimple' && model !== 'lox_realism_xl') {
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

        // 黑条遮眼：存图前过一遍 SigEyeBar（电脑 ComfyUI 的 custom_nodes/sig_cleanup 里），认脸、在眼睛上画黑条。
        //   'bar' = 这张图就用黑条挡脸；'safety' = 本来靠构图挡脸，万一画出了脸补一条
        if (eyeBar && wf['12']?.inputs?.images) {
            wf['60'] = { inputs: { images: wf['12'].inputs.images, mode: ['safety', 'leak'].includes(eyeBar) ? eyeBar : 'bar' }, class_type: 'SigEyeBar' };
            wf['12'].inputs.images = ['60', 0];
            // 匿名论坛"去码"用：黑条节点前面那一份也存下来（节点 70，文件名多一个 _clean，跟带黑条的在同一个文件夹）
            addCleanSave(wf, '60', '12');
        }

        // 换模型、而且新旧里有 MOSS 架构的（Jade Moss、GonzaLomo）：先让 ComfyUI 把显存里的模型卸干净再加载。
        // 不卸的话它只"部分卸载"，切过去头一张常常是黑图（12-17 实测，开不开动态显存都一样）。
        // 12-18 晚补测：只卸模型不清缓存，切回 MOSS 必黑；连缓存一起清（free_memory）才行，所以 freeModels 两样都做。
        const prev = lastModelByUrl.get(this.baseUrl);
        if (prev && prev !== model && (MOSS_MODELS.has(prev) || MOSS_MODELS.has(model))) await this.freeModels();
        lastModelByUrl.set(this.baseUrl, model);

        // MOSS 的文字编码器用大的还是小的（lib/enc-pick.js）。要在 useWarmCond 之前换：编好的结果按换过的文件名取
        await useMossEnc(wf, this.baseUrl);

        // 先编后画：文字编码器单独一个文件的模型（MOSS、Klein），提示词改成"取现成的，没有再现编"（节点 SigCondGet）。
        // 一批图的提示词事先一次编好了的（warm），这里连文字编码器都不用载，画图模型一直留在显存里。
        const condSwapped = await this.useWarmCond(wf, ids);

        if (this.cancelled) throw this.stopError();
        const promptId = await this.queue(wf);
        const result = await this.waitFor(promptId);
        let out = pickOutputImage(result, '12');
        // 没打黑条的那一份（去码用）：跟带黑条的出自同一回，重画黑图时一起换
        let clean = wf[CLEAN_NODE] ? pickOutputImage(result, CLEAN_NODE, true) : null;
        if (!out) throw new Error('ComfyUI returned no image');

        // 黑图。12-18 查清了根子（ComfyUI issue #15110 是同一件事）：
        //   RTX 50 系显卡上，ultralytics 每建一个 YOLO 模型（动漫图的 FaceDetailer、黑条遮眼都会建），都把 ComfyUI 进程的环境变量
        //   CUBLAS_WORKSPACE_CONFIG 改成 ":4096:8"。显卡的矩阵运算库这时已经按默认大小分好了工作区，变量一改它按新大小去写，
        //   写出了界，冲坏显存里旁边的东西。MOSS 的文字编码器（qwen3.5）的权重被冲坏以后，编出来全是无效值，整张图就是黑的，
        //   之后画什么都黑；清缓存会把权重从硬盘重读一遍，有时就好了，过一会儿又被冲坏。提示词长的容易中，短的没事。
        //   扩散模型和 VAE 是好的（出黑图时把文字编码结果清零，图就正常）。
        // 根治：矩阵运算库分工作区之前就把变量定成 ":4096:8"。三处都做了，有一处生效就行——
        //   comfyui/sig_cleanup/__init__.py（装节点时设）、启动ComfyUI.bat、启动画图.bat。
        //   本机对照：不设，手机这套流程出 8 次黑图、直接来回切模型 8 趟黑 1 回；设了，0 次、18 趟 0 回。
        // 走过的弯路：以为是文字编码器按 fp16 算溢出（加 --bf16-text-enc）、以为是别的程序占着显卡、以为是打断正在画的图，都不是。
        // 下面的重画留着兜底（给没装 sig_cleanup、也没用那两个启动脚本的 ComfyUI）：清缓存、等够三秒再画，最多三次。
        for (let attempt = 1; attempt <= 3 && await this.looksBlank(out); attempt++) {
            if (this.cancelled) throw this.stopError();
            console.warn(`[smart-image-gen] ${model} 出了一张黑图，让 ComfyUI 清掉缓存后重画（第 ${attempt} 次）`);
            await this.freeModels(3500);
            // 事先编好留着的提示词可能就是坏的那一批：全扔掉，这张改回现编
            if (condSwapped) { await this.clearWarmCond(); revertCond(wf, ids); }
            // 提示词和种子都没变，ComfyUI 会直接拿缓存的结果，所以种子挪一位
            wf[ids.sampler].inputs.seed = Number(wf[ids.sampler].inputs.seed) + 1;
            const res2 = await this.waitFor(await this.queue(wf));
            const again = pickOutputImage(res2, '12');
            if (again) { out = again; clean = wf[CLEAN_NODE] ? pickOutputImage(res2, CLEAN_NODE, true) : null; }
        }
        if (await this.looksBlank(out)) {
            // 黑图别留在缓存里把后面的图带坏
            await this.freeModels(3500);
            throw new Error('出来的是黑图，清缓存重画三次还是黑的。把电脑上的 ComfyUI 关掉，用"启动画图.bat"（或者 ComfyUI 文件夹里的"启动ComfyUI.bat"）重开；插件里的 comfyui/sig_cleanup 文件夹要是最新的。');
        }

        return {
            imageUrl: this.viewUrl(out),
            seed: wf[ids.sampler].inputs.seed,
            // 打了黑条的图：没打黑条的那一份的地址（去码用，lib/unmask.js）；没有黑条是 ''
            cleanUrl: clean ? this.viewUrl(clean) : '',
        };
    }

    /** 电脑上的 ComfyUI 装没装"先编后画"的两个节点（sig_cleanup/condcache.py）。问过的记十分钟。 */
    async hasCondNodes() {
        const hit = condNodesByUrl.get(this.baseUrl);
        if (hit && Date.now() - hit.at < 600000) return hit.ok;
        let ok = false;
        try {
            const r = await fetch(`${this.baseUrl}/object_info/SigCondGet`);
            ok = r.ok && !!(await r.json())?.SigCondGet;
        } catch { /* 连不上：当没装 */ }
        condNodesByUrl.set(this.baseUrl, { ok, at: Date.now() });
        return ok;
    }

    /** 这份工作流的正、反提示词改成"取现成的"（SigCondGet）。改了返回 true；不是这类模型、节点没装返回 false。 */
    async useWarmCond(wf, ids) {
        const enc = encKeyOf(wf, ids);
        if (!enc || !(await this.hasCondNodes())) return false;
        for (const id of [ids.positive, ids.negative]) {
            wf[id] = { inputs: { text: wf[id].inputs.text, enc, clip: wf[id].inputs.clip }, class_type: 'SigCondGet' };
        }
        return true;
    }

    /**
     * 一批提示词先一次编完留在电脑内存里（节点 SigCondWarm）。只载文字编码器，不载画图模型。
     * @param {string} model 用它的工作流里的文字编码器
     * @param {string[]} texts 这一批的提示词（正的、反的都放进来）
     * @returns {Promise<boolean>} 编了返回 true；这个模型不用、节点没装、都编过了返回 false
     */
    async warm(model, texts) {
        const tpl = workflowTemplates[model] ? JSON.parse(JSON.stringify(workflowTemplates[model])) : null;
        const ids = NODE_IDS[model] || STD_NODE_IDS;
        if (!tpl || !encKeyOf(tpl, ids) || !(await this.hasCondNodes())) return false;
        // 跟真画（generate）换成同一份文字编码器，编好的结果才取得到
        await useMossEnc(tpl, this.baseUrl);
        const enc = encKeyOf(tpl, ids);
        const done = warmedByUrl.get(this.baseUrl) || new Set();
        warmedByUrl.set(this.baseUrl, done);
        const todo = [...new Set(texts.map(t => String(t ?? '')))].filter(t => !done.has(`${enc}\n${t}`));
        if (todo.length < 2) return false;
        const loaderId = tpl[ids.positive].inputs.clip[0];
        const wf = {
            [loaderId]: JSON.parse(JSON.stringify(tpl[loaderId])),
            '20': { inputs: { clip: [loaderId, 0], texts: JSON.stringify(todo), enc }, class_type: 'SigCondWarm' },
        };
        if (this.cancelled) throw this.stopError();
        await this.waitFor(await this.queue(wf));
        for (const t of todo) done.add(`${enc}\n${t}`);
        if (done.size > 2000) warmedByUrl.set(this.baseUrl, new Set([...done].slice(-1000)));
        return true;
    }

    /** 电脑上留着的编好的提示词全扔掉（出了黑图：那一批可能是坏的）。 */
    async clearWarmCond() {
        warmedByUrl.delete(this.baseUrl);
        try { await fetch(`${this.baseUrl}/sig/cond/clear`, { method: 'POST' }); } catch { /* 连不上就算了，下一张自己现编 */ }
    }

    /**
     * 原样交一份现成的工作流（去码时照老图 PNG 里记着的工作流重画，lib/unmask.js）。
     * 不改种子、不改提示词：画出来要跟原图逐个像素一样。出了黑图就清缓存原样再交一回，还黑就报错（不挪种子，挪了就不是原来那张了）。
     * @param {object} wf ComfyUI 的 API 格式工作流
     * @param {{model?:string, saveId?:string}} [opt] model = 这份工作流是哪个模型（换 MOSS 模型前要先卸显存）
     * @returns {Promise<string>} 图的地址
     */
    async runWorkflow(wf, { model = '', saveId = '12' } = {}) {
        const prev = lastModelByUrl.get(this.baseUrl);
        if (model && prev && prev !== model && (MOSS_MODELS.has(prev) || MOSS_MODELS.has(model))) await this.freeModels();
        if (model) lastModelByUrl.set(this.baseUrl, model);
        if (this.cancelled) throw this.stopError();
        let out = pickOutputImage(await this.waitFor(await this.queue(wf)), saveId);
        if (!out) throw new Error('ComfyUI returned no image');
        if (await this.looksBlank(out)) {
            if (this.cancelled) throw this.stopError();
            await this.freeModels(3500);
            out = pickOutputImage(await this.waitFor(await this.queue(wf)), saveId) || out;
            if (await this.looksBlank(out)) throw new Error('重画出来是黑图');
        }
        return this.viewUrl(out);
    }

    /** 让 ComfyUI 把显存里的模型都卸掉（下一张会重新加载）。 */
    async freeModels(waitMs = 3000) {
        try {
            await fetch(`${this.baseUrl}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) });
            await sleep(waitMs);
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
        // 停了就不再交（黑图兜底重画、换模型重画都走这里）
        if (this.cancelled) throw this.stopError();
        const resp = await fetch(`${this.baseUrl}/prompt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: wf, client_id: this.clientId }),
        });
        if (!resp.ok) {
            const text = await resp.text();
            // 不能退回去画一张不带黑条的：那样脸就露出去了
            if (/SigEyeBar/.test(text)) throw new Error('电脑上的 ComfyUI 还没装"黑条遮眼"的节点：把插件里的 comfyui/sig_cleanup 文件夹拷到 ComfyUI/custom_nodes 下面，重开 ComfyUI');
            throw new Error(`ComfyUI /prompt ${resp.status}: ${text}`);
        }
        const data = await resp.json();
        if (!data.prompt_id) throw new Error('ComfyUI did not return prompt_id');
        this.promptId = data.prompt_id;
        ourPrompts.add(data.prompt_id);
        // 交的时候正好点了停：这一张刚进 ComfyUI 的队，马上拿掉
        if (this.cancelled) { const err = this.stopError(); await this.cancel(); throw err; }
        // 手机配图：记下任务号（画到一半刷新了页面，重开以后按它去取画好的那张，lib/submitted.js）
        if (this.jobKey) Submitted.note(this.jobKey, this.baseUrl, data.prompt_id);
        return data.prompt_id;
    }

    // 每半秒问一次（原来 1.5 秒：图画好以后平均白等 0.75 秒，先编后画以后一张只有六七秒，这点也省下来）
    async waitFor(promptId, { intervalMs = 500, timeoutMs = 180_000 } = {}) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (this.cancelled) throw this.stopError();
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
            if (this.cancelled) throw this.stopError();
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

/**
 * 上回交出去、页面没等到结果就没了的那张（lib/submitted.js 记着任务号）：去 ComfyUI 取。
 * 画完了的直接拿；还在 ComfyUI 里排着、正在画的等它画完；画失败了、被打断了、取不到、是黑图的返回 null（调用的人照常重画）。
 * bridge 要是排队里建的（trackBridge 过）：点停止时等结果的地方照样停。
 * @param {ComfyUIBridge} bridge
 * @param {string} key picKey
 * @returns {Promise<{imageUrl:string, cleanUrl:string, promptId:string}|null>}
 */
export async function recoverSubmitted(bridge, key) {
    const rec = Submitted.get(key);
    if (!rec || !rec.id || (rec.base && rec.base !== bridge.baseUrl)) return null;
    const id = rec.id;
    bridge.promptId = id;
    ourPrompts.add(id);      // 一键停止时认得它是这个页面的
    let entry = null;
    try {
        const r = await fetch(`${bridge.baseUrl}/history/${id}`);
        if (r.ok) entry = (await r.json())?.[id] || null;
    } catch { return null; }
    if (!entry?.status?.completed) {
        if (entry?.status?.status_str === 'error') return null;
        if (!(await bridge.inQueue(id))) return null;
        try { entry = await bridge.waitFor(id); } catch (e) { if (e?.stopped) throw e; return null; }
    }
    const out = pickOutputImage(entry, '12');
    if (!out || await bridge.looksBlank(out)) return null;
    const clean = pickOutputImage(entry, CLEAN_NODE, true);
    return { imageUrl: bridge.viewUrl(out), cleanUrl: clean ? bridge.viewUrl(clean) : '', promptId: id };
}

/**
 * 结果里的图。nodeId = 先拿这个存图节点的；only = 只要这个节点的（没有就 null）。
 * 别的节点里挑时跳过去码用的那一份（节点 70），免得把没打黑条的当成这张图。
 */
function pickOutputImage(historyEntry, nodeId = '', only = false) {
    const outputs = historyEntry.outputs || {};
    const own = nodeId ? outputs[nodeId]?.images : null;
    if (Array.isArray(own) && own.length) return own[own.length - 1];
    if (only) return null;
    for (const [id, nodeOut] of Object.entries(outputs)) {
        if (id === CLEAN_NODE) continue;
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

// ─────────────────────────────────────────────────────────────────────────
// 一键停止所有画图（12-19 用户："给所有生图都做一个停止按钮，一键停止所有生图队列"）
//
// 这个页面建的每个连接都记下 client_id 和交过的 prompt_id。点停的时候：
//   · stopSerial 加一：在那以前建的连接全算停了（cancelled 变真），等结果的地方一秒多以内抛 err.stopped，
//     黑图兜底重画、换模型重画也不会再交（queue() 开头先看停没停）；之后新建的连接不受影响，停的标记不会卡住后面的图；
//   · 问一次 ComfyUI 的 /queue：正在画的是我们的就 /interrupt（带 prompt_id，只停这一张），
//     排着的里面是我们的就从队列里删掉。别的程序、别的设备交的（client_id 不是这个页面的）不碰。
// ─────────────────────────────────────────────────────────────────────────
let stopSerial = 0;
const ourClients = new Set();     // 这个页面建过的连接的 client_id
const ourPrompts = new Set();     // 这个页面交过的 prompt_id
const ourBases = new Set();       // 用过的 ComfyUI 地址
const active = new Set();         // 正在 generate() 里的连接
const changeFns = new Set();

function noteOurs(bridge) {
    ourClients.add(bridge.clientId);
    ourBases.add(bridge.baseUrl);
    // 只留最近的一些，免得一直长
    if (ourClients.size > 400) ourClients.delete(ourClients.values().next().value);
    if (ourPrompts.size > 400) ourPrompts.delete(ourPrompts.values().next().value);
}

/** 一键停止时抛的错：err.stopped = true。 */
export function stoppedError() {
    const err = new Error('停了，没画');
    err.stopped = true;
    return err;
}

/** 有连接开始画、画完（成功失败都算）时通知。返回取消订阅的函数。 */
export function onBridgeChange(fn) {
    changeFns.add(fn);
    return () => changeFns.delete(fn);
}
function bridgeChanged() {
    for (const fn of changeFns) { try { fn(); } catch { /* 不要紧 */ } }
}

/** 正在画的连接：{ total, untracked }（untracked = 不在手机排队里的，聊天楼层上画的那种）。 */
export function activeBridges() {
    let untracked = 0;
    for (const b of active) if (!b._queued) untracked++;
    return { total: active.size, untracked };
}

const _generate = ComfyUIBridge.prototype.generate;
ComfyUIBridge.prototype.generate = async function (...args) {
    active.add(this);
    bridgeChanged();
    try {
        return await _generate.apply(this, args);
    } finally {
        active.delete(this);
        bridgeChanged();
    }
};

/** queue 里的一项是不是这个页面交的。ComfyUI 的格式：[序号, prompt_id, prompt, extra_data{client_id}, …] */
function isOurs(item) {
    if (!Array.isArray(item)) return false;
    return ourPrompts.has(item[1]) || ourClients.has(item?.[3]?.client_id);
}

/**
 * 停下这个页面交给 ComfyUI 的所有图。
 * @returns {Promise<{interrupted:number, deleted:number, bridges:number, errors:string[]}>}
 *   interrupted 打断了几张正在画的，deleted 从 ComfyUI 队列里删了几张，bridges 停了几个正在画的连接
 */
export async function stopAllComfy() {
    stopSerial++;
    const bridges = active.size;
    const bases = new Set([...ourBases, ...[...active].map(b => b.baseUrl)]);
    let interrupted = 0, deleted = 0;
    const errors = [];
    for (const base of bases) {
        try {
            const q = await (await fetch(`${base}/queue`)).json();
            const mineRunning = (q.queue_running || []).filter(isOurs).map(it => it[1]);
            const minePending = (q.queue_pending || []).filter(isOurs).map(it => it[1]);
            // 先删排着的，再停正在画的：不然停了这一张，ComfyUI 马上接着画下一张我们的
            if (minePending.length) {
                await fetch(`${base}/queue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delete: minePending }) });
                deleted += minePending.length;
            }
            for (const id of mineRunning) {
                await fetch(`${base}/interrupt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: id }) });
                interrupted++;
            }
        } catch (e) {
            errors.push(`${base}：${e?.message || e}`);
        }
    }
    bridgeChanged();
    return { interrupted, deleted, bridges, errors };
}
