// 记住每个人物"现在穿的是哪一身衣服"。
// 聊天里让她换了衣服，后面几楼正文不再提，画图时也要接着画那一身衣服。办法是两样一起给画图那次模型调用：
//   1. 上一张图里她穿的是哪一套（存在这个聊天的 metadata 里，跟着聊天文件走）；
//   2. 那之后到要画的这一楼之间，说到换衣服、脱衣服的句子（用户的话和正文都算），有〈记要〉的卡直接取最晚一条衣着栏。
// 这里只管存、取、摘句子，哪一身衣服由模型看了再定。

const KEY = 'sig_wear';
const MAX_PER_NAME = 30;
const LOOK_BACK = 30;
const CLUE_MAX = 6;
const CLUE_CHARS = 700;

// 说到换、穿、脱的句子。只认动作，不认"裙子""衬衫"这类名词（每楼都有，摘出来全是噪音）
const CHANGE_RE = /换上|换成|换回|换好|换了(?:一?身|一?件|一?条|一?套|衣|裙|鞋)|换(?:一?身|一?件|一?条|一?套)|穿上|穿回|穿好|套上|披上|裹上|系上|脱下|脱掉|脱了|脱光|脱得|脱去|扒下|扒掉|扒光|剥下|剥掉|褪下|褪到|褪去|只穿|只剩|没穿|光着身|赤裸|一丝不挂|全裸/;

function store(meta) {
    if (!meta || typeof meta !== 'object') return {};
    if (!meta[KEY] || typeof meta[KEY] !== 'object') meta[KEY] = {};
    return meta[KEY];
}

/** 这个人物在第 mesId 楼（含）之前最晚的一条记录；没有返回 null。 */
export function latestWear(meta, name, mesId) {
    const list = meta?.[KEY]?.[name];
    if (!Array.isArray(list)) return null;
    let hit = null;
    for (const e of list) {
        if (e.mesId <= mesId && (!hit || e.mesId >= hit.mesId)) hit = e;
    }
    return hit;
}

/** 记一条：第 mesId 楼她穿的是 outfit 这一套（不在她那几套里就留空，只记 wear 的 tag）。同一楼重画就覆盖。 */
export function recordWear(meta, name, { mesId, outfit = '', wear = '', manual = false }) {
    const s = store(meta);
    const old = Array.isArray(s[name]) ? s[name] : [];
    // 用户手动定的那一条，不让同一楼自动记的盖掉
    if (!manual && old.some(e => e.mesId === mesId && e.manual)) return;
    const list = old.filter(e => e.mesId !== mesId);
    list.push(manual ? { mesId, outfit, wear, manual: true } : { mesId, outfit, wear });
    list.sort((a, b) => a.mesId - b.mesId);
    s[name] = list.slice(-MAX_PER_NAME);
}

/** 楼层被删、聊天被截短以后，把指到不存在楼层的记录清掉。 */
export function pruneWear(meta, chatLength) {
    const s = meta?.[KEY];
    if (!s) return;
    for (const name of Object.keys(s)) {
        s[name] = (s[name] || []).filter(e => e.mesId < chatLength);
        if (!s[name].length) delete s[name];
    }
}

function memoWear(text) {
    const m = String(text || '').match(/<记要>[\s\S]*?衣着[：:]([\s\S]*?)(?:[；;]\s*(?:亲热|经过|变化)[：:]|<\/记要>)/);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

/**
 * 从第 fromId 楼到第 toId 楼（都含）摘出说到换衣服的话，从早到晚。
 * @param {Array<{mes:string,is_user?:boolean,is_system?:boolean}>} chat
 * @param {(mes:string)=>string} clean 把楼层原文收拾成正文的函数
 * @returns {string[]}
 */
export function wearClues(chat, fromId, toId, clean = (x) => String(x || '')) {
    let out = [];
    for (let i = Math.max(0, fromId); i <= toId && i < chat.length; i++) {
        const m = chat[i];
        if (!m || m.is_system) continue;
        const text = clean(m.mes);
        if (m.is_user) {
            if (CHANGE_RE.test(text)) out.push(`第 ${i} 楼，用户说：${text.replace(/\s+/g, ' ').slice(0, 120)}`);
            continue;
        }
        const memo = memoWear(text);
        if (memo) {
            // 〈记要〉的衣着栏写的是这一楼结尾的样子，比它早的都不用看了
            out = [`第 ${i} 楼结尾〈记要〉衣着：${memo.slice(0, 260)}`];
            continue;
        }
        const body = text.replace(/<记要>[\s\S]*?<\/记要>/g, '');
        const hits = body.split(/(?<=[。！？!?\n])/).map(x => x.trim()).filter(x => x && CHANGE_RE.test(x));
        for (const h of hits.slice(-3)) out.push(`第 ${i} 楼正文：${h.slice(0, 110)}`);
    }
    out = out.slice(-CLUE_MAX);
    while (out.length > 1 && out.join('\n').length > CLUE_CHARS) out.shift();
    return out;
}

/**
 * 拼出给模型看的【此前的衣着】一段；没有可说的返回 ''。
 * @param {object} p
 * @param {object} p.meta 聊天的 metadata
 * @param {Array} p.chat 聊天
 * @param {number} p.mesId 要画的楼
 * @param {Array<{name:string, male?:boolean, outfits:object}>} p.candidates 在场人物
 * @param {(mes:string)=>string} p.clean
 */
export function buildWearing({ meta, chat, mesId, candidates, clean }) {
    const lines = [];
    let from = Math.max(0, mesId - LOOK_BACK);
    let earliest = mesId;
    for (const a of candidates) {
        if (a.male) continue;
        // 自动记的只看这一楼之前的（重画同一楼不受它自己上回结果影响）；用户手动定在这一楼的也算
        const self = latestWear(meta, a.name, mesId);
        const e = self && (self.mesId < mesId || self.manual) ? self : latestWear(meta, a.name, mesId - 1);
        if (!e) { earliest = Math.min(earliest, from); continue; }
        earliest = Math.min(earliest, e.mesId);
        const what = e.outfit && a.outfits?.[e.outfit] ? `"${e.outfit}"那一套` : (e.wear || '');
        if (!what) continue;
        lines.push(e.manual ? `${a.name}：用户定了，从第 ${e.mesId} 楼起穿${what}` : `${a.name}：第 ${e.mesId} 楼的图里穿的是${what}`);
    }
    from = Math.max(from, earliest);
    const clues = wearClues(chat, from, mesId - 1, clean);
    return [...lines, ...clues].join('\n');
}
