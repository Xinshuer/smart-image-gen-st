// 一键停止所有画图（12-19 用户："给所有生图都做一个停止按钮，一键停止所有生图队列"）
//
// 画图有两条路：
//   · 手机里的图（短信、群聊、帖子、匿名论坛一帖多张、评论带图、抽形象）走 lib/gen-queue.js 一张一张排；
//   · 聊天楼层上的调色板按钮、/sigdraw、设置里的"直接画人物"、正文里的 <pic> 直接交 ComfyUI，不排队。
// stopAllDrawing() 两条一起停：
//   1. 排队里还没交的全部拿掉，正在画的那张也马上报 err.stopped（调用的人把格子放回"还没画"）；
//   2. 在那以前建的 ComfyUI 连接全标成停了（等结果的地方一秒多以内抛 err.stopped，兜底重画不再交）；
//   3. 问一次 ComfyUI 的 /queue：这个页面交的、排着的删掉，正在画的打断。别的程序交的不碰。
// 停的标记只管点停那一刻已经在的图，之后再画照常。
//
// 界面用：drawInfo() 现在几张在画、几张排着；onDrawChange(fn) 有变化时回调（也发 window 事件 'smartImageGen:queue'）；
// 停完发 window 事件 'smartImageGen:stopped'（detail 是停的结果），手机插件靠它把一键抽形象那一轮也收掉。

import { stopQueue, queueInfo as rawQueueInfo, onQueueChange as onRawQueueChange } from './gen-queue.js';
import { stopAllComfy, stoppedError, activeBridges, onBridgeChange } from './comfyui-bridge.js';

/**
 * 现在的画图排队。
 * @returns {{epoch:number, running:string, waiting:number, stops:number, direct:number, total:number, busy:boolean}}
 *   running 正在画的那张（手机里的）是什么，'' = 没有；waiting 手机里还排着几张；
 *   direct 不排队、正在画的（聊天楼层上的）；total 一共还剩几张（正在画的也算）；stops 点过几回停
 */
export function drawInfo() {
    const q = rawQueueInfo();
    const a = activeBridges();
    // 只数图：排着、正在跑的"先编提示词"不算一张（q.tasks）
    const total = q.waiting + (q.runningPic ? 1 : 0) + a.untracked;
    return { ...q, direct: a.untracked, total, busy: total > 0 || q.tasks > 0 };
}

const subs = new Set();
let scheduled = false;
let lastKey = '';
function fire() {
    scheduled = false;
    const info = drawInfo();
    const key = `${info.total}|${info.waiting}|${info.running}|${info.direct}|${info.stops}|${info.tasks}`;
    if (key === lastKey) return;
    lastKey = key;
    for (const fn of subs) { try { fn(info); } catch (e) { console.warn('[smart-image-gen] 排队变化的回调出错', e); } }
    try { window.dispatchEvent(new CustomEvent('smartImageGen:queue', { detail: info })); } catch { /* 不要紧 */ }
}
function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(fire);
}
onRawQueueChange(schedule);
onBridgeChange(schedule);

/**
 * 订阅排队变化。订上时先回调一次现在的样子。
 * @param {(info: ReturnType<typeof drawInfo>) => void} fn
 * @returns {() => void} 取消订阅
 */
export function onDrawChange(fn) {
    subs.add(fn);
    try { fn(drawInfo()); } catch { /* 不要紧 */ }
    return () => subs.delete(fn);
}

let stopping = null;

/**
 * 停下所有画图。
 * @param {object} [opt]
 * @param {boolean} [opt.quiet] 不弹提示
 * @returns {Promise<{stopped:number, dropped:number, running:number, direct:number, interrupted:number, deleted:number, errors:string[]}>}
 *   stopped 一共停了几张；dropped 手机里排着、拿掉的；running 手机里正在画、停掉的；direct 聊天楼层上正在画、停掉的；
 *   interrupted / deleted ComfyUI 那边打断了几张、从队列里删了几张
 */
export function stopAllDrawing({ quiet = false } = {}) {
    if (stopping) return stopping;
    stopping = (async () => {
        const before = drawInfo();
        const q = stopQueue(stoppedError);
        const c = await stopAllComfy();
        const stopped = Math.max(q.dropped + q.running + before.direct, c.deleted + c.interrupted);
        const result = { stopped, dropped: q.dropped, running: q.running, direct: before.direct, interrupted: c.interrupted, deleted: c.deleted, errors: c.errors };
        console.log(`[smart-image-gen] 停止所有画图：停了 ${stopped} 张（排着的 ${q.dropped}、手机里正在画的 ${q.running}、楼层上的 ${before.direct}；ComfyUI 打断 ${c.interrupted}、删 ${c.deleted}）`, c.errors);
        try { window.dispatchEvent(new CustomEvent('smartImageGen:stopped', { detail: result })); } catch { /* 不要紧 */ }
        if (!quiet && typeof toastr !== 'undefined') {
            if (c.errors.length) toastr.warning(`停了 ${stopped} 张。电脑上的 ComfyUI 没连上，那边正在画的那张可能还会画完（画完也不会贴上来）`, '停止画图', { timeOut: 7000 });
            else if (stopped) toastr.success(`停了 ${stopped} 张图`, '停止画图', { timeOut: 4000 });
            else toastr.info('现在没有图在画', '停止画图', { timeOut: 3000 });
        }
        schedule();
        return result;
    })().finally(() => { stopping = null; });
    return stopping;
}

/**
 * 画图插件设置面板里的"停止所有画图"那一行。
 * @param {Element|null} host 放在它里面（插在最前面，"启用"那一行后面）
 */
export function mountStopRow(host) {
    if (!host || host.querySelector('#sig_stop_row')) return;
    const row = document.createElement('div');
    row.id = 'sig_stop_row';
    row.className = 'flex-container alignItemsCenter';
    row.innerHTML = '<div id="sig_stop_all" class="menu_button" title="正在画的打断，排着的全部拿掉（只动这个页面交的图）">停止所有画图</div><small id="sig_stop_info"></small>';
    const after = host.querySelector('label[for="sig_enabled"]');
    if (after?.nextSibling) host.insertBefore(row, after.nextSibling);
    else host.prepend(row);
    const btn = row.querySelector('#sig_stop_all');
    const info = row.querySelector('#sig_stop_info');
    onDrawChange((st) => {
        info.textContent = st.total ? `还剩 ${st.total} 张在画或排着` : '现在没有图在画';
        btn.classList.toggle('disabled', !st.total);
    });
    btn.addEventListener('click', () => { stopAllDrawing(); });
}
