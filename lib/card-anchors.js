// 卡里的人物画图条目：世界书里名字以"画图·"开头、关着的条目。
// 关着的条目不参加扫描、不进聊天，一个字都不占；只有这里在画图时把它读出来。
//
// 条目内容一行一项，冒号前是栏名：
//   别名: 婉清, 娘亲
//   长相: 1girl, mature female, black hair, ...
//   动漫脸: tsurime, thick eyebrows, red lips   ← 可以没有。只有读 tag 的动漫模型读（等于写在长相末尾），真人模型、读句子的模型不读
//                                                 （真人的脸定过稿的卡，长相不能再加脸的词，动漫模型要拉开脸就写在这一行；见 scene-compose.js 的 animeWho）
//   平时: dark green dress, ...          ← 除了 别名/长相/动漫脸/裸体/性别/年龄/族裔 以外的栏都算一套衣着
//   裸体: pink nipples, ...
//   年龄: 36                              ← 画出来的年龄感按它分档（见 scene-compose.js 的 ageLook）
//   族裔: 日本人                          ← 画风选"真人"时按它分亚裔模型、欧美模型（见 scene-compose.js 的 raceInfo）
//   性别: 男                              ← 男角色写这一栏，长相写 1boy 那一串

import { loadWorldInfo } from '../../../../world-info.js';
import { getContext } from '../../../../extensions.js';
import { dressAnchors, wardrobeFor } from './wardrobe.js';

export const ANCHOR_PREFIX = '画图·';
const RESERVED = new Set(['别名', '长相', '动漫脸', '裸体', '性别', '年龄', '族裔']);

let cache = { book: '', at: 0, list: [] };
// dress = 衣着去重、换掉粉色（lib/wardrobe.js）；extra = 卡以外的人（手机插件里认识的网友），由 smart-phone 给
const options = { dress: true, extra: () => globalThis.smartPhone?.getNetAnchors?.() || [] };
export function setAnchorOptions(patch) {
    Object.assign(options, patch || {});
    invalidateAnchors();
}

/** 卡以外的人：没写衣着的整套从服装库配。 */
function extraAnchors() {
    let list = [];
    try { list = (typeof options.extra === 'function' ? options.extra() : []) || []; } catch { list = []; }
    return list.filter(a => a && a.name && a.base).map(a => ({
        alias: [], nude: '', male: false, age: 0, race: '', ...a,
        outfits: (a.outfits && Object.keys(a.outfits).length) ? a.outfits : (a.male ? {} : wardrobeFor(a.name, { age: a.age || 0 })),
        extra: true,
    }));
}

export function invalidateAnchors() {
    cache = { book: '', at: 0, list: [] };
}

export function currentBookName() {
    const ctx = getContext();
    const ch = ctx.characters?.[ctx.characterId];
    return ch?.data?.extensions?.world || '';
}

export function parseAnchorEntry(name, content) {
    const a = { name, alias: [], base: '', nude: '', male: false, age: 0, race: '', outfits: {} };
    for (const raw of String(content || '').split('\n')) {
        const m = raw.match(/^\s*([^:：]{1,20})[:：]\s*(.*)$/);
        if (!m) continue;
        const key = m[1].trim();
        const val = m[2].trim();
        if (!val) continue;
        if (key === '别名') a.alias = val.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
        else if (key === '长相') a.base = val;
        else if (key === '动漫脸') a.animeFace = val;
        else if (key === '裸体') a.nude = val;
        else if (key === '性别') a.male = /男/.test(val);
        else if (key === '年龄') a.age = parseInt(val, 10) || 0;
        else if (key === '族裔') a.race = val;
        else if (!RESERVED.has(key)) a.outfits[key] = val;
    }
    return a;
}

/** 读当前这张卡的全部画图条目。读不到返回 []。 */
export async function loadAnchors({ force = false } = {}) {
    const card = await loadCardAnchors({ force });
    const names = new Set(card.map(a => a.name));
    return [...card, ...extraAnchors().filter(a => !names.has(a.name))];
}

async function loadCardAnchors({ force = false } = {}) {
    const book = currentBookName();
    if (!book) return [];
    if (!force && cache.book === book && Date.now() - cache.at < 60_000) return cache.list;
    let data = null;
    try {
        data = await loadWorldInfo(book);
    } catch (e) {
        console.warn('[smart-image-gen] 世界书读不了', book, e);
    }
    const list = [];
    for (const e of Object.values(data?.entries || {})) {
        const title = String(e.comment || '');
        if (!title.startsWith(ANCHOR_PREFIX)) continue;
        const a = parseAnchorEntry(title.slice(ANCHOR_PREFIX.length).trim(), e.content);
        if (a.name && a.base) list.push(a);
    }
    const dressed = options.dress ? dressAnchors(list) : list;
    cache = { book, at: Date.now(), list: dressed };
    return dressed;
}

function countHits(text, word) {
    if (!word) return 0;
    let n = 0, i = -1;
    while ((i = text.indexOf(word, i + 1)) >= 0) n++;
    return n;
}

/**
 * 这段文字里提到了哪些人。按提到的次数排，名字算 3 分、别名算 1 分。
 * @returns {{anchor: object, score: number}[]}
 */
export function findMentioned(anchors, text) {
    const out = [];
    for (const a of anchors) {
        let score = countHits(text, a.name) * 3;
        for (const al of a.alias) score += countHits(text, al);
        if (score > 0) out.push({ anchor: a, score });
    }
    return out.sort((x, y) => y.score - x.score);
}
