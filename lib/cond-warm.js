// 先编后画：手机里排着的几张图，提示词先一次编完，再一张一张连着画（12-19）。
//
// 为什么：MOSS 这一路的文字编码器（7 GB）和画图模型轮流进显存，每张图有将近一半的时间花在搬模型上。
// 一帖十二张是一口气排上来的，轮到头一张的时候后面十一张要画什么其实都定了：
//   1. 把排着的每一张各自"试拼"一遍——照平常的路走到交给 ComfyUI 的那一步，只把提示词记下来，不画
//     （gen-queue 的 planMode + bridge.planOnly）；
//   2. 交一个只编提示词的任务（bridge.warm → 节点 SigCondWarm），这一批的提示词一口气编完，留在电脑内存里；
//   3. 再照平常一张一张画。每张图的工作流里提示词那两个节点是"取现成的，没有再现编"（SigCondGet），
//      取得到就不用载文字编码器，画图模型一直留在显存里。
// 试拼和真画拼出来的字要一模一样才取得到；万一不一样（中途换了模型、换了衣服），那一张自己现编，只是慢回原来的速度，不会画错。
// 只排了一张的时候不先编（先编一趟再画，跟原来一样慢，白多一步）。
//
// 实测（5080，每个模型 6 张，st-test/v24_condbatch.py）：Jade 每张 13.5 → 8.5 秒，GonzaLomo 13.5 → 8.5，MOSS 动漫 11.5 → 6.5–7；
// 先编 6 条提示词一次 15–20 秒；两种办法同一个种子画出来逐个像素一样。
import { planMode, trackBridge } from './gen-queue.js';
import { ComfyUIBridge, isPlanOnly } from './comfyui-bridge.js';

const waiting = new Set();   // 排着队、还没画的手机配图：{ raw, tag, opt, planned }
const GATHER_MS = 80;        // 一帖的图是同一刻排上来的，头一张轮到时等这么一下，让后面的都登记上

/** 排队之前登记一张图。raw(tag, opt) 是真正去画的那个函数。 */
export function notePic(raw, tag, opt) {
    const it = { raw, tag, opt, planned: false };
    waiting.add(it);
    return it;
}
/** 这张图画完了、停了、报错了：从登记里拿掉。 */
export function dropPic(it) { waiting.delete(it); }

/**
 * 轮到这张图了：排着的先一起编提示词，然后画它。
 * @param {object} it notePic 返回的那一项
 * @param {object} deps { ensureComfy, snapshot?, restore? }
 *   snapshot / restore：试拼会改"她现在穿哪一身衣服"的记录，试拼前存一份、试拼完放回去，真画的时候才跟试拼时走的是同一条路
 */
export async function drawWarm(it, deps) {
    try {
        await warmWaiting(it, deps);
    } catch (e) {
        if (e?.stopped || e?.modelSwitched) throw e;
        console.warn('[smart-image-gen] 提示词没能先编，照老办法每张现编：', e?.message || e);
    }
    waiting.delete(it);
    return it.raw(it.tag, it.opt);
}

async function warmWaiting(it, deps) {
    if (it.planned) return;
    await new Promise(r => setTimeout(r, GATHER_MS));
    const todo = [...waiting].filter(x => !x.planned);
    for (const x of todo) x.planned = true;
    if (todo.length < 2) return;
    await planAndWarm(todo, deps);
}

/**
 * 一批图（暗格一帖的 12 张）先试拼、一次编完留着，不画（12-20，手机插件 lib/dark-draw.js：帖子写好就排队画，
 * 一次只交一张，轮到每张时排着的只有它自己，上面那条"轮到头一张时一起编"用不上）。
 * 只能在排队里调（index.js 的 warmPicTags 排一个"先编提示词"的任务）：试拼期间不能有别的图在拼。
 * @param {{raw:Function, tag:string, opt:object}[]} list
 * @returns {Promise<{planned:number, texts:number, warmed:boolean}>}
 */
export async function warmList(list, deps) {
    return planAndWarm((list || []).map(x => ({ ...x, planned: true })), deps);
}

async function planAndWarm(todo, deps) {
    const got = [];
    const snap = deps.snapshot?.();
    planMode(got);
    try {
        for (const x of todo) {
            try {
                await x.raw(x.tag, x.opt);
            } catch (e) {
                if (!isPlanOnly(e)) console.debug('[smart-image-gen] 这张试拼不出来，轮到它时现编：', e?.message || e);
            }
        }
    } finally {
        planMode(null);
        deps.restore?.(snap);
    }

    // 按模型分（同一个文字编码器的会在 bridge.warm 里并掉已经编过的）
    const byModel = new Map();
    for (const g of got) {
        if (!byModel.has(g.model)) byModel.set(g.model, []);
        byModel.get(g.model).push(g.positive, g.negative);
    }
    let warmed = false, n = 0;
    for (const [model, texts] of byModel) {
        const bridge = trackBridge(new ComfyUIBridge({ baseUrl: await deps.ensureComfy() }));
        const t0 = Date.now();
        n += new Set(texts).size;
        if (await bridge.warm(model, texts)) {
            warmed = true;
            console.log(`[smart-image-gen] 先编了 ${new Set(texts).size} 条提示词（${model}，排着 ${todo.length} 张），${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
        }
    }
    return { planned: got.length, texts: n, warmed };
}

/** 还登记着几张（测试用）。 */
export function waitingCount() { return waiting.size; }
