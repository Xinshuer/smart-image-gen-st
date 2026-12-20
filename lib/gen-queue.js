// 手机里的图排队画：一张画完再交下一张。
//
// 原来一条帖子有九张图，九张是一口气全交给 ComfyUI 的，用哪个模型在交的那一刻就定死了；
// 画到一半换模型，后面八张照旧拿旧模型画完（12-18 晚用户："生图过程中切换模型则后续的直接用切换后的模型进行生成"
// "生成帖子图片时切换模型应该立刻停下然后换成新模型跑图"）。现在：
//   · 每张图轮到它的时候才拼提示词、才定用哪个模型，所以排着的图自然用换过以后的模型；
//   · 换模型的那一刻（modelSwitched），正在画的那一张立刻让 ComfyUI 停下：
//       restart = true 的（短信、帖子里的图）按新模型从头再来一遍，调用的人感觉不到；
//       restart = false 的（抽形象）报一个 err.modelSwitched = true 的错，由调用的人决定怎么办
//       （一键抽形象要看这个人在新模型下有没有形象，没有才排回去）。
// 聊天楼层上调色板按钮画的图不走这里（它用的是画图插件自己选的画风，不跟手机里的模型走）。

import { forget as forgetSubmitted } from './submitted.js';

let epoch = 0;          // 画图模型每换一次加一
let running = null;     // 正在画的那一张：{ run, restart, label, pic, key, resolve, reject, bridge }
const pending = [];
const JOB_TIMEOUT = 20 * 60 * 1000;

let stops = 0;          // 点过几回"停止所有画图"
const changeFns = new Set();

/**
 * 排队的样子。running 正在跑的那一项是什么（'' = 没有）；runningPic 它是不是一张图；
 * waiting 排着的图有几张；tasks 排着、正在跑的不是图的任务（"先编提示词"）有几个。
 * 停止按钮上的"还剩 N 张"只数图（12-20 手机上"先编"时按钮写 37 张、实际 36 张图：多出来的 1 是先编那个任务）。
 */
export function queueInfo() {
    const live = running && !running.stopped ? running : null;
    const pics = pending.filter(j => j.pic !== false).length;
    return {
        epoch, running: live ? live.label : '', runningPic: !!live && live.pic !== false,
        waiting: pics, tasks: pending.length - pics + (live && live.pic === false ? 1 : 0), stops,
    };
}

/** 排队有变化（排上、开始画、画完、停了）时通知。返回取消订阅的函数。 */
export function onQueueChange(fn) {
    changeFns.add(fn);
    return () => changeFns.delete(fn);
}
function changed() {
    for (const fn of changeFns) { try { fn(); } catch { /* 不要紧 */ } }
}

/**
 * 一键停止：排着的全部拿掉（各自的 Promise 报 err.stopped），正在画的那张也马上报 err.stopped，
 * 它的连接标上停（ComfyUI 那边由 comfyui-bridge 的 stopAllComfy 打断）。之后再排的图照常画。
 * @param {() => Error} makeErr 造"停了"的错
 * @returns {{dropped:number, running:number}}
 */
export function stopQueue(makeErr) {
    stops++;
    const dropped = pending.splice(0);
    for (const j of dropped) { forgetSubmitted(j.key); j.reject(makeErr()); }
    const job = running;
    let cut = 0;
    if (job && !job.stopped) {
        job.stopped = true;
        cut = job.pic !== false ? 1 : 0;      // 停掉的是"先编提示词"这种任务的：不算一张图
        forgetSubmitted(job.key);
        job.bridge?.markStopped?.();
        // 调用的人马上知道停了（界面回到"还没画"）；这张的 run() 自己收尾以后才轮到下一张
        job.reject(makeErr());
    }
    changed();
    return { dropped: dropped.filter(j => j.pic !== false).length, running: cut };
}

/**
 * 排一张图。
 * @param {() => Promise<any>} run 轮到的时候调：现拼提示词、现定模型、交给 ComfyUI、等结果
 * @param {object} [opt]
 * @param {boolean} [opt.restart] 画的时候模型换了：true = 按新模型重画（默认）；false = 报错（err.modelSwitched）
 * @param {string} [opt.label] 日志里认得出是哪张
 * @param {boolean} [opt.pic] 是不是一张图（"先编提示词"这种任务给 false：停止按钮上不算张数）
 * @param {string} [opt.key] 这张图的记号（lib/submitted.js 的 picKey）：交给 ComfyUI 时记下任务号，收尾时删掉
 */
export function enqueue(run, { restart = true, label = '', pic = true, key = '' } = {}) {
    return new Promise((resolve, reject) => {
        pending.push({ run, restart, label, pic, key, resolve, reject, bridge: null });
        changed();
        pump();
    });
}

// "先编后画"（lib/cond-warm.js）：排着的几张图先各自试拼一遍提示词，只记下来不画。
// 试拼期间建的连接都带上 planOnly，bridge.generate 见到它就把提示词记进去、不交给 ComfyUI。
let planInto = null;
export function planMode(collector) { planInto = collector || null; }

/** 这一张图用的 ComfyUI 连接（换模型时靠它让正在画的停下）。只在排着队的图里面调。 */
export function trackBridge(bridge) {
    if (planInto && bridge) { bridge.planOnly = planInto; return bridge; }
    if (running) {
        running.bridge = bridge;
        if (bridge) { bridge._queued = true; bridge.jobKey = running.key || ''; }
        // 拼提示词的时候就点了停：连接一建好就是停的，不交给 ComfyUI
        if (running.stopped) bridge?.markStopped?.();
    }
    return bridge;
}

function withTimeout(p, ms) {
    let timer;
    return Promise.race([
        p,
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('这张图画了二十分钟还没出来，先放掉，免得后面的图一直排着')), ms); }),
    ]).finally(() => clearTimeout(timer));
}

async function pump() {
    if (running) return;
    const job = pending.shift();
    if (!job) return;
    running = job;
    changed();
    try {
        for (let round = 0; ; round++) {
            const e0 = epoch;
            job.bridge = null;
            try {
                const out = await withTimeout(job.run(), JOB_TIMEOUT);
                // 画完的时候模型已经换了（停的指令没赶上）：这张是旧模型画的，照样按新模型重画（一键停止了的不重画）
                if (epoch !== e0 && job.restart && !job.stopped && round < 5) continue;
                if (epoch !== e0 && !job.restart) { const err = new Error('画的时候换了画图模型'); err.modelSwitched = true; err.result = out; throw err; }
                job.resolve(out);
            } catch (err) {
                if (epoch !== e0 && job.restart && !job.stopped && round < 5) {
                    console.log(`[smart-image-gen] ${job.label || '这张图'}画到一半换了模型，按新模型重画`);
                    continue;
                }
                if (epoch !== e0 && err && typeof err === 'object') err.modelSwitched = true;
                job.reject(err);
            }
            break;
        }
    } finally {
        forgetSubmitted(job.key);      // 收尾了（画好、停了、报错）：不用再按任务号去取
        running = null;
        changed();
        pump();
    }
}

/**
 * 画图模型换了：正在画的那一张立刻停下（排着的不用管，轮到时自然用新模型）。
 * @returns {Promise<{stopped:boolean, waiting:number}>}
 */
export async function modelSwitched() {
    epoch++;
    const job = running;
    let stopped = false;
    if (job?.bridge?.cancel) {
        try { stopped = await job.bridge.cancel(); } catch { /* 停不了就等它画完，画完也会按新模型重画 */ }
    }
    return { stopped, waiting: pending.length + (job ? 1 : 0) };
}
