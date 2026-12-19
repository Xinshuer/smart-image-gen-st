// 匿名论坛"去码"：眼睛上打了黑条的照片，换成没打黑条的同一张（每个像素都一样，只是眼睛露出来）。
//
// 黑条是出图以后 SigEyeBar 节点（comfyui/sig_cleanup/eyebar.py）画上去的，画之前那张图本来就有：
//   · 新画的图：工作流里多接一个存图节点（CLEAN_NODE），接在黑条节点前面。一次出两份文件，
//     带黑条的照旧是这张图的地址；没黑条的地址交给手机插件记着（window.smartPhone.noteCleanCopy），去码就是换地址。
//     两份在同一个文件夹里（名字多一个 _clean），"一键清图"（/sig/cleanup）按文件夹删，两份一起删。
//   · 以前画的图（只有带黑条那份）：ComfyUI 存图时把整份工作流（提示词、种子、模型文件名、LoRA）写在 PNG 里。
//     读出来，拿掉黑条节点，原样交回 ComfyUI 画一遍。同样的工作流、同样的种子，画出来跟原图逐个像素一样（12-18 实测）。
//     用的是当初那个模型的文件，手机里现在选的哪个模型都不影响；电脑上那个模型的文件删了，这张就去不了。
//     图文件删了，带黑条那份也没了，没什么可去的（手机上那张图会变成"点这里重新画"）。

export const CLEAN_NODE = '70';
export const CLEAN_SUFFIX = '_clean';

/**
 * 新画的图：黑条节点前面那一份也存下来。wf 里要已经接好 SigEyeBar（barId）→ SaveImage（saveId）。
 * @returns {boolean} 接上了
 */
export function addCleanSave(wf, barId = '60', saveId = '12') {
    const bar = wf?.[barId];
    const save = wf?.[saveId];
    if (!bar || bar.class_type !== 'SigEyeBar' || !save?.inputs) return false;
    wf[CLEAN_NODE] = {
        inputs: { images: bar.inputs.images, filename_prefix: `${String(save.inputs.filename_prefix || 'output').replace(/_clean$/, '')}${CLEAN_SUFFIX}` },
        class_type: 'SaveImage',
    };
    return true;
}

/** 工作流里有没有黑条节点。 */
export function hasEyeBar(wf) {
    return !!wf && Object.values(wf).some(n => n?.class_type === 'SigEyeBar');
}

/**
 * 老图重画用：拿掉黑条节点，存图节点改接黑条节点前面那张图，文件名后面加 _clean。
 * 别的（提示词、种子、模型、尺寸、LoRA）一样都不动。
 * @returns {object|null} 新的工作流；里面没有黑条节点返回 null
 */
export function stripEyeBar(wf0) {
    if (!hasEyeBar(wf0)) return null;
    const wf = JSON.parse(JSON.stringify(wf0));
    const isBar = (ref) => Array.isArray(ref) && wf[ref[0]]?.class_type === 'SigEyeBar';
    const source = (ref) => { let r = ref, n = 0; while (isBar(r) && n++ < 8) r = wf[r[0]].inputs.images; return r; };
    const saves = Object.keys(wf).filter(id => wf[id]?.class_type === 'SaveImage');
    // 存带黑条那份的节点（一般是 12）；新画法多出来的那个 _clean 存图节点（70）不要，免得一次又存两份
    const main = saves.find(id => isBar(wf[id].inputs?.images)) || saves.find(id => id !== CLEAN_NODE) || saves[0];
    if (!main) return null;
    const src = source(wf[main].inputs.images);
    for (const id of saves) if (id !== main) delete wf[id];
    for (const id of Object.keys(wf)) if (wf[id]?.class_type === 'SigEyeBar') delete wf[id];
    wf[main].inputs.images = src;
    wf[main].inputs.filename_prefix = `${String(wf[main].inputs.filename_prefix || 'output').replace(/_clean$/, '')}${CLEAN_SUFFIX}`;
    return wf;
}

/** 这份工作流是哪个模型（按载入的模型文件名对模板）。对不上返回 ''。 */
export function modelOfWorkflow(wf, templates) {
    const fileOf = (n) => n?.inputs?.ckpt_name || n?.inputs?.unet_name || '';
    const loaders = Object.values(wf || {}).filter(n => /^(CheckpointLoaderSimple|UNETLoader)$/.test(n?.class_type || ''));
    for (const [id, tpl] of Object.entries(templates || {})) {
        const want = fileOf(tpl?.['1']);
        if (want && loaders.some(n => fileOf(n) === want)) return id;
    }
    return '';
}

// ── PNG 里的文字块 ──
const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

/**
 * 读 PNG 里的文字块（tEXt、没压缩的 iTXt），读到图像数据（IDAT）就停。
 * @param {Uint8Array} bytes 文件开头的一段（够长就行，不用整个文件）
 * @returns {{texts: Record<string,string>, done: boolean}|null} done = 已经读到图像数据了；不是 PNG 返回 null
 */
export function pngTexts(bytes) {
    if (!bytes || bytes.length < 8 || PNG_SIG.some((b, i) => bytes[i] !== b)) return null;
    const texts = {};
    const latin1 = (a) => { let s = ''; for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192)); return s; };
    let i = 8;
    while (i + 8 <= bytes.length) {
        const len = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
        const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
        if (type === 'IDAT' || type === 'IEND') return { texts, done: true };
        if (i + 12 + len > bytes.length) return { texts, done: false };
        const body = bytes.subarray(i + 8, i + 8 + len);
        if (type === 'tEXt') {
            const z = body.indexOf(0);
            if (z > 0) texts[latin1(body.subarray(0, z))] = latin1(body.subarray(z + 1));
        } else if (type === 'iTXt') {
            const z = body.indexOf(0);
            if (z > 0 && body[z + 1] === 0) {          // 没压缩的才读（ComfyUI 存的都是没压缩的）
                let p = z + 3;
                p = body.indexOf(0, p) + 1;             // 语言
                p = body.indexOf(0, p) + 1;             // 翻译过的关键字
                if (p > 0) texts[latin1(body.subarray(0, z))] = new TextDecoder().decode(body.subarray(p));
            }
        }
        i += 12 + len;
    }
    return { texts, done: false };
}

/**
 * 从 ComfyUI 的图片地址读出当初的工作流（PNG 里的 prompt 那一块）。只读文件开头，读到图像数据就停。
 * @returns {Promise<{wf?:object, gone?:boolean, offline?:boolean, fail?:string}>}
 */
export async function readWorkflowFromImage(url, { fetchImpl = fetch, maxBytes = 1 << 20 } = {}) {
    let resp;
    try { resp = await fetchImpl(url, { cache: 'no-store' }); } catch { return { offline: true }; }
    if (resp.status === 404) return { gone: true };
    if (!resp.ok) return { offline: true };
    let buf = new Uint8Array(0);
    const reader = resp.body?.getReader?.();
    try {
        if (!reader) buf = new Uint8Array(await resp.arrayBuffer());
        else {
            for (;;) {
                const { value, done } = await reader.read();
                if (value) { const n = new Uint8Array(buf.length + value.length); n.set(buf); n.set(value, buf.length); buf = n; }
                const r = pngTexts(buf);
                if (done || !r || r.done || buf.length > maxBytes) break;
            }
        }
    } catch { return { offline: true }; } finally { try { reader?.cancel(); } catch { /* 不要紧 */ } }
    const r = pngTexts(buf);
    if (!r) return { fail: '这张图不是电脑上画图服务存的 PNG' };
    let wf = null;
    try { wf = JSON.parse(r.texts.prompt || 'null'); } catch { wf = null; }
    if (!wf || typeof wf !== 'object') return { fail: '这张图里没记着当初是怎么画的' };
    return { wf };
}

/** 换成现在连得上的 ComfyUI 地址（手机走热点时电脑的内网地址会变）。 */
function onBase(url, base) {
    try {
        const u = new URL(url);
        const b = new URL(base);
        if (u.origin === b.origin) return url;
        return `${b.origin}${b.pathname.replace(/\/+$/, '')}${u.pathname}${u.search}`;
    } catch { return url; }
}

// 这一页里新画出来的：带黑条的地址 → { clean, same }（手机插件那边也记一份到聊天状态里，刷新页面以后靠它）
const recent = new Map();

/**
 * 新画的图出来以后：两份大小一样（safety / leak 模式没认出脸、一条黑条也没画）就记 same。
 * 告诉手机插件这一对地址。
 */
export async function noteCleanCopy(barUrl, cleanUrl, { fetchImpl = fetch } = {}) {
    if (!barUrl || !cleanUrl) return;
    let same = false;
    try {
        const size = async (u) => Number((await fetchImpl(u, { method: 'HEAD' })).headers.get('content-length')) || 0;
        const [a, b] = await Promise.all([size(barUrl), size(cleanUrl)]);
        same = a > 0 && a === b;
    } catch { /* 查不了就当画了黑条 */ }
    recent.set(barUrl, { clean: cleanUrl, same });
    try { window.smartPhone?.noteCleanCopy?.(barUrl, cleanUrl, { same }); } catch { /* smart-phone 没装或是老版本 */ }
}

/** 这一页里记着的那一对；没黑条那份的文件已经没了（404）就忘掉。 */
async function knownPair(url) {
    const known = recent.get(url);
    if (!known) return null;
    try {
        if ((await fetch(known.clean, { method: 'HEAD', cache: 'no-store' })).status === 404) { recent.delete(url); return null; }
    } catch { /* 连不上：照旧用 */ }
    return known;
}

/**
 * 手机插件问：这张图有没有黑条（读 PNG 里的工作流，不画图）。
 * @returns {Promise<{bar:boolean, clean?:string, same?:boolean, gone?:boolean, offline?:boolean, fail?:string}>}
 */
export async function unmaskCheck(url, { ensureComfy }) {
    const known = await knownPair(url);
    if (known) return { bar: !known.same, clean: known.clean, same: known.same };
    let r = await readWorkflowFromImage(url);
    if (r.offline && ensureComfy) {
        const base = await ensureComfy();
        const alt = base ? onBase(url, base) : url;
        if (alt !== url) r = await readWorkflowFromImage(alt);
    }
    if (!r.wf) return { bar: false, ...r };
    return { bar: hasEyeBar(r.wf) };
}

/**
 * 老图去码：照 PNG 里记着的工作流、拿掉黑条节点重画一张。走手机配图那条队（gen-queue 的 enqueue），
 * 排在别的图后面一张一张画，"停止画图"也停得了它。
 * @returns {Promise<{clean?:string, bar?:boolean, gone?:boolean, offline?:boolean, fail?:string, error?:string}>}
 *   fail = 去不了（以后也去不了，手机上标明要重新画一张）；error / offline = 这回没成，下回再试
 */
export async function unmaskRedraw(url, { enqueue, trackBridge, ensureComfy, ComfyUIBridge, templates }) {
    const known = await knownPair(url);
    if (known) return { clean: known.clean, same: known.same };
    let r = await readWorkflowFromImage(url);
    if (r.offline && ensureComfy) {
        const base = await ensureComfy();
        const alt = base ? onBase(url, base) : url;
        if (alt !== url) r = await readWorkflowFromImage(alt);
    }
    if (!r.wf) return r;
    const wf = stripEyeBar(r.wf);
    if (!wf) return { bar: false };
    const model = modelOfWorkflow(wf, templates);
    try {
        const clean = await enqueue(async () => {
            const bridge = trackBridge(new ComfyUIBridge({ baseUrl: await ensureComfy() }));
            return bridge.runWorkflow(wf, { model });
        }, { restart: true, label: '去码（照原样重画）' });
        recent.set(url, { clean, same: false });
        return { clean };
    } catch (err) {
        const msg = String(err?.message || err || '');
        // 交上去 ComfyUI 就不收：模型文件、LoRA、节点在电脑上已经没有了
        if (/\/prompt 400|value_not_in_list|not in list|does not exist|missing_node_type/i.test(msg)) {
            return { fail: '当初画这张用的模型或者节点，电脑上已经没有了' };
        }
        return { error: msg.slice(0, 200) || '没画成' };
    }
}
