// MOSS 这一类模型用哪一份文字编码器（12-20）。
//
// 两份都是 Qwen3.5-9B，放在 ComfyUI 的 models/text_encoders 里，都用 CLIPLoader、type moss_image：
//   · 大的：qwen3.5_9b_ultra_heretic_int8_gptq（8 位 NSFW 版，载入 11.4 GB）——默认用它（用户看了对比图定的）；
//   · 小的：qwen3.5_9b_w4a8_gptq（4 位官方版，载入 7 GB）——原来一直用的。
// 工作流模板里写的是大的（lib/workflows.js 的 MOSS_ENC_BIG），交给 ComfyUI 之前在这里换：
//   · 设置里选了"只用小的"：换成小的（就是原来的行为）；
//   · 电脑上没有大的那份（这个插件是公开的，别人的电脑、重装以后都可能没有）：悄悄换成小的，不报错、不提示。
//     有哪些文件问 ComfyUI 的 /object_info/CLIPLoader（clip_name 的可选项），问到的记十分钟；问不到就当没有大的，半分钟后再问；
//   · 小的也没有、只有大的：用大的；两份都没有：原样交（ComfyUI 该报什么报什么）。
// 先编提示词（bridge.warm）和真画（bridge.generate）都走 useMossEnc，用的是同一份；编好的结果按"文件名|类型"记，两份互不相通。
import { MOSS_ENC_BIG, MOSS_ENC_SMALL } from './workflows.js';

const EXT = 'smart-image-gen';
const FILES_TTL_MS = 600000;   // 问到了记十分钟
const MISS_TTL_MS = 30000;     // 问不到记半分钟（连不上时别每张图都多问一趟）
const filesByUrl = new Map();   // ComfyUI 地址 → { files: Set<string>, at }

function settings() {
    try { return globalThis.SillyTavern?.getContext?.()?.extensionSettings?.[EXT] || null; } catch { return null; }
}

/** 设置里的"文字编码器"：'auto' = 优先大的，'small' = 只用小的。 */
export function encMode() {
    return settings()?.mossEnc === 'small' ? 'small' : 'auto';
}

/** ComfyUI 那台电脑上有哪些文字编码器文件。问不到返回 null。 */
export async function encFiles(baseUrl) {
    const base = String(baseUrl || '').replace(/\/$/, '');
    const hit = filesByUrl.get(base);
    if (hit?.files && Date.now() - hit.at < FILES_TTL_MS) return hit.files;
    if (hit && !hit.files && Date.now() - hit.at < MISS_TTL_MS) return null;
    let files = null;
    try {
        const r = await fetch(`${base}/object_info/CLIPLoader`);
        const list = r.ok ? (await r.json())?.CLIPLoader?.input?.required?.clip_name?.[0] : null;
        if (Array.isArray(list)) files = new Set(list.map(String));
    } catch { /* 连不上：当不知道 */ }
    filesByUrl.set(base, { files, at: Date.now() });
    return files;
}

/**
 * 纯函数：该用哪一份。
 * @param {'auto'|'small'} mode
 * @param {Set<string>|null} files 电脑上有的文件；null = 不知道
 */
export function chooseEnc(mode, files) {
    if (mode === 'small') return MOSS_ENC_SMALL;
    if (!files) return MOSS_ENC_SMALL;
    if (files.has(MOSS_ENC_BIG)) return MOSS_ENC_BIG;
    if (files.has(MOSS_ENC_SMALL)) return MOSS_ENC_SMALL;
    return MOSS_ENC_BIG;   // 两份都没有：原样交，ComfyUI 报它找不到文件
}

/** 这台 ComfyUI 上 MOSS 模型该用的文字编码器文件名。 */
export async function pickMossEnc(baseUrl) {
    const mode = encMode();
    return chooseEnc(mode, mode === 'small' ? null : await encFiles(baseUrl));
}

/**
 * 工作流里写着大的那份的 CLIPLoader 换成该用的那份（就地改）。不是 MOSS 的工作流不动。
 * @returns {Promise<string>} 用的文件名；没有 MOSS 的文字编码器返回 ''
 */
export async function useMossEnc(wf, baseUrl) {
    const loaders = Object.values(wf || {}).filter(n => n?.class_type === 'CLIPLoader' && n.inputs?.clip_name === MOSS_ENC_BIG);
    if (!loaders.length) return '';
    const file = await pickMossEnc(baseUrl);
    for (const n of loaders) n.inputs.clip_name = file;
    return file;
}

/** 测试用：忘掉问过的文件列表。 */
export function resetEncFiles() { filesByUrl.clear(); }

// ── 设置面板里的一行（index.js 建好"画图"那一块以后自己插进去，不用改 index.js）──
function mountEncRow() {
    const host = document.querySelector('#sig_settings .inline-drawer-content');
    if (!host) return false;
    if (host.querySelector('#sig_moss_enc')) return true;
    const label = document.createElement('label');
    label.htmlFor = 'sig_moss_enc';
    label.textContent = '文字编码器（MOSS 这一类模型用）';
    const sel = document.createElement('select');
    sel.id = 'sig_moss_enc';
    sel.className = 'text_pole';
    sel.innerHTML = '<option value="auto">自动（优先大的）</option><option value="small">只用小的</option>';
    sel.title = '大的是 8 位那份（11 GB），电脑上没有就自动用小的（4 位，7 GB）';
    sel.value = encMode();
    sel.addEventListener('change', () => {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const s = ctx?.extensionSettings?.[EXT];
        if (!s) return;
        s.mossEnc = sel.value === 'small' ? 'small' : 'auto';
        ctx.saveSettingsDebounced?.();
    });
    // 放在"谁用哪个模型"那几行后面
    const after = host.querySelector('label[for="sig_real_elder"]') || host.querySelector('label[for="sig_save_local"]');
    if (after) { after.after(label); label.after(sel); } else host.append(label, sel);
    return true;
}
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    const start = () => {
        if (mountEncRow()) return;
        const obs = new MutationObserver(() => { if (mountEncRow()) obs.disconnect(); });
        obs.observe(document.body || document.documentElement, { childList: true, subtree: true });
        setTimeout(() => obs.disconnect(), 120000);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
}
