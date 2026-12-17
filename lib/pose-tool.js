// 电脑上的姿势库（draw-poses，HTTP MCP 服务）。姿势的 prompt 都放在电脑上，画图时来取，卡里和聊天里都不放。
// 服务没开、连不上的时候返回 null，画图照旧由模型现写姿势。

const LIST_TTL = 10 * 60 * 1000;
const FAIL_TTL = 60 * 1000;

let listCache = { url: '', at: 0, data: null };
const poseCache = new Map();
let rpcId = 0;

/** 姿势库地址：设置里填了就用填的；没填就是 ComfyUI 那台电脑的 8189 端口。 */
export function poseToolUrl(comfyUrl, override = '') {
    const o = String(override || '').trim().replace(/\/+$/, '');
    if (o) return /\/mcp$/.test(o) ? o : `${o}/mcp`;
    try {
        const u = new URL(comfyUrl);
        return `${u.protocol}//${u.hostname}:8189/mcp`;
    } catch {
        return '';
    }
}

/** 调一次 MCP 工具（tools/call），返回工具给的对象。出错抛异常。 */
async function callTool(url, name, args, timeoutMs = 4000) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
        const r = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args || {} } }),
            signal: ctl.signal,
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'MCP error');
        const res = j.result || {};
        if (res.isError) throw new Error(res.content?.[0]?.text || 'tool error');
        if (res.structuredContent) return res.structuredContent;
        return JSON.parse(res.content?.[0]?.text || '{}');
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 姿势表（不含 prompt）：{ groups: {daily:'日常',…}, poses: [{key,name,group,level,man}] }；连不上返回 null。
 * 连上的结果记十分钟，连不上的记一分钟（免得每画一张都白等几秒）。
 */
export async function poseList(url, { force = false } = {}) {
    if (!url) return null;
    const now = Date.now();
    const fresh = listCache.url === url && now - listCache.at < (listCache.data ? LIST_TTL : FAIL_TTL);
    if (!force && fresh) return listCache.data;
    let data = null;
    try {
        const d = await callTool(url, 'pose_list', {});
        if (Array.isArray(d?.poses) && d.poses.length) data = { groups: d.groups || {}, poses: d.poses };
    } catch (e) {
        console.warn('[smart-image-gen] 姿势库没连上，姿势由模型现写：', String(e?.message || e));
    }
    listCache = { url, at: now, data };
    return data;
}

/** 取一个姿势的 prompt：{key,name,level,man,tags,caption}；取不到返回 null。 */
export async function poseGet(url, key) {
    if (!url || !key) return null;
    const id = `${url}|${key}`;
    const hit = poseCache.get(id);
    if (hit && Date.now() - hit.at < LIST_TTL) return hit.data;
    try {
        const data = await callTool(url, 'pose_get', { key, family: 'all' });
        if (!data?.caption && !data?.tags) return null;
        poseCache.set(id, { at: Date.now(), data });
        return data;
    } catch (e) {
        console.warn(`[smart-image-gen] 姿势 ${key} 没取到：`, String(e?.message || e));
        return null;
    }
}

/** 给挑姿势的模型看的姿势表：一组一行，"key 名字"用分号隔开。 */
export function poseMenuText(list) {
    if (!list?.poses?.length) return '';
    const by = new Map();
    for (const p of list.poses) {
        if (!by.has(p.group)) by.set(p.group, []);
        by.get(p.group).push(`${p.key}=${p.name}`);
    }
    return [...by.entries()].map(([g, items]) => `〔${list.groups?.[g] || g}〕${items.join('；')}`).join('\n');
}

const matchCache = new Map();

/**
 * 按一串 tag 在电脑上的姿势库里找最对得上的姿势（聊天模型写的 pic tag → 姿势的句子）。
 * @returns {Promise<{key,name,level,man,tags,caption}|null>} 没对上、没连上都返回 null
 */
export async function poseMatch(url, { tags = '', level = '', man = null } = {}) {
    if (!url || !tags) return null;
    // 姿势表连不上的那一分钟里不再去试
    if (listCache.url === url && !listCache.data && Date.now() - listCache.at < FAIL_TTL) return null;
    const id = `${url}|${level}|${man}|${tags}`;
    if (matchCache.has(id)) return matchCache.get(id);
    try {
        const args = { tags, level };
        if (man !== null) args.man = !!man;
        const d = await callTool(url, 'pose_match', args, 3500);
        const m = d?.match || null;
        if (matchCache.size > 200) matchCache.clear();
        matchCache.set(id, m);
        return m;
    } catch (e) {
        listCache = { url, at: Date.now(), data: null };
        console.warn('[smart-image-gen] 姿势库没连上，这张图不配姿势句子：', String(e?.message || e));
        return null;
    }
}

/**
 * 手机插件要图的回合来取"怎么写图片 tag"的表（体位、服装、镜头、场景、多图叙事…）。
 * 表放在电脑上（card-mcp/kb/draw/pic_guide/），按用户这句话挑相关的几份。
 * @returns {Promise<{text:string, files:string[], nsfw:boolean, multi:boolean}|null>} 没连上返回 null
 */
export async function picGuide(url, { text = '', recent = '', thread = 'sms' } = {}, timeoutMs = 3000) {
    if (!url) return null;
    if (listCache.url === url && !listCache.data && Date.now() - listCache.at < FAIL_TTL) return null;
    try {
        const d = await callTool(url, 'pic_guide', { text: String(text).slice(0, 600), recent: String(recent).slice(0, 2000), thread }, timeoutMs);
        return d?.text ? d : null;
    } catch (e) {
        console.warn('[smart-image-gen] 写图片 tag 的表没取到，这回合用简表：', String(e?.message || e));
        return null;
    }
}
