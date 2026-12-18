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

let epoch = 0;          // 画图模型每换一次加一
let running = null;     // 正在画的那一张：{ run, restart, label, resolve, reject, bridge }
const pending = [];
const JOB_TIMEOUT = 20 * 60 * 1000;

export function queueInfo() {
    return { epoch, running: running ? running.label : '', waiting: pending.length };
}

/**
 * 排一张图。
 * @param {() => Promise<any>} run 轮到的时候调：现拼提示词、现定模型、交给 ComfyUI、等结果
 * @param {object} [opt]
 * @param {boolean} [opt.restart] 画的时候模型换了：true = 按新模型重画（默认）；false = 报错（err.modelSwitched）
 * @param {string} [opt.label] 日志里认得出是哪张
 */
export function enqueue(run, { restart = true, label = '' } = {}) {
    return new Promise((resolve, reject) => {
        pending.push({ run, restart, label, resolve, reject, bridge: null });
        pump();
    });
}

/** 这一张图用的 ComfyUI 连接（换模型时靠它让正在画的停下）。只在排着队的图里面调。 */
export function trackBridge(bridge) {
    if (running) running.bridge = bridge;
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
    try {
        for (let round = 0; ; round++) {
            const e0 = epoch;
            job.bridge = null;
            try {
                const out = await withTimeout(job.run(), JOB_TIMEOUT);
                // 画完的时候模型已经换了（停的指令没赶上）：这张是旧模型画的，照样按新模型重画
                if (epoch !== e0 && job.restart && round < 5) continue;
                if (epoch !== e0 && !job.restart) { const err = new Error('画的时候换了画图模型'); err.modelSwitched = true; err.result = out; throw err; }
                job.resolve(out);
            } catch (err) {
                if (epoch !== e0 && job.restart && round < 5) {
                    console.log(`[smart-image-gen] ${job.label || '这张图'}画到一半换了模型，按新模型重画`);
                    continue;
                }
                if (epoch !== e0 && err && typeof err === 'object') err.modelSwitched = true;
                job.reject(err);
            }
            break;
        }
    } finally {
        running = null;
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
