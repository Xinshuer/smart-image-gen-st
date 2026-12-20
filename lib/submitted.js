// 交给 ComfyUI 的手机配图：记下"哪张图（按 pic 标签算的一串字）→ ComfyUI 里的任务号"（12-20 晚，手机真机测试查出来的）。
//
// 为什么：画到一半刷新页面（或者手机酒馆被关掉），ComfyUI 那边那张其实接着画完了，可页面已经没了、没收到；
// 重开以后这张又从头画一遍（12-20 手机上实测：多画 1 张，十来秒）。
// 记在这台设备的 localStorage 里：交出去的那一刻记上，这张图正常收尾（画好、停了、报错）就删掉。
// 所以还留着的，就是"交出去以后页面没了"的那几张；重开以后轮到同一个标签时，先按任务号去 ComfyUI 取结果（comfyui-bridge.js 的 recoverSubmitted）。
// 只留最近 60 条、两小时以内的（ComfyUI 的历史记录也会被挤掉，太老的取不到）。

const KEY = 'smartImageGen.submitted';
const MAX = 60;
const TTL = 2 * 60 * 60 * 1000;

function read() {
    try {
        const o = JSON.parse(localStorage.getItem(KEY) || '{}');
        return o && typeof o === 'object' ? o : {};
    } catch { return {}; }
}
function write(o) {
    try {
        const now = Date.now();
        const rows = Object.entries(o).filter(([, v]) => v && now - (v.at || 0) < TTL).sort((a, b) => a[1].at - b[1].at).slice(-MAX);
        localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(rows)));
    } catch { /* 存不了：重开以后照旧重画，不影响别的 */ }
}

/** pic 标签 → 短的一串字（标签很长，不整段存）。 */
export function picKey(tag) {
    const s = String(tag || '');
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    }
    return `p${h1.toString(36)}${h2.toString(36)}${s.length.toString(36)}`;
}

/** 交出去了：记下任务号（黑图重画再交一次的，记最后那一次）。 */
export function note(key, base, id) {
    if (!key || !id) return;
    const o = read();
    o[key] = { base: String(base || ''), id: String(id), at: Date.now() };
    write(o);
}
export function get(key) {
    if (!key) return null;
    const v = read()[key];
    return v && Date.now() - (v.at || 0) < TTL ? v : null;
}
export function has(key) { return !!get(key); }
/** 这张图收尾了（画好、停了、报错都算）。 */
export function forget(key) {
    if (!key) return;
    const o = read();
    if (!(key in o)) return;
    delete o[key];
    write(o);
}
