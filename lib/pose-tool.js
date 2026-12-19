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

// 只在匿名论坛那种不露脸的照片里用的姿势（手挡脸、鸡巴挡脸、没发觉时被拍、连载赴约时拍的）：相册、聊天楼层挑姿势时不给
const FORUM_ONLY = /^(sneak|meet)_|_(arm_eyes|his_hand|hands_face|hand_face|hand_eyes)$|^penis_over_eyes|_phone_face$/;
export function isForumOnlyPose(key) {
    return FORUM_ONLY.test(String(key || ''));
}
const HOT_TEXT = /插|肏|操她|操我|干她|干我|抽送|抽插|肉棒|鸡巴|阴茎|龟头|小穴|骚穴|屄|逼里|花穴|阴唇|阴蒂|后庭|屁眼|高潮|射[了在进精]|精液|内射|口交|含住|吞吐|舔[穴逼屄]|乳交|足交|手交|自慰|抠|奶头|乳头|乳晕|骑乘|后入|掰开|一字马|翻白眼|阿黑颜|做爱|交合|肛交|肛门|爆菊|捏奶|揉奶|扯奶|掐奶|电击|土下座/;
// 在外面露、在外面干、当着人露的（expose 组）；电击、捆着、踩着的（sm 组）：这段文字写到了才给
const EXPOSE_TEXT = /露出|当众|当着.{0,6}(人|面)|围观|野战|打野炮|掀起.{0,3}裙|掀裙|拨开.{0,3}内裤|掏出.{0,3}奶/;
// 外面的地方：光写地方不算（"去商场逛逛"），跟脱、摸、插这类词一起出现才给 expose 组
const OUTSIDE_TEXT = /路人|大街|街上|街边|小巷|巷子|电梯|公园|地铁|商场|酒吧|广场|楼梯间|户外|外面|车上/;
const SM_TEXT = /电击|电棒|电极|通电|乳夹|乳头夹|调教|捆|绑[着起住]|土下座|磕头|踩[着在她]|(?<![a-z])sm(?![a-z])/i;
const MANY_TEXT = /两个女人|两女|三女|双飞|三飞|姐妹一起|母女一起|一起伺候|一起舔|一起含|两个男人|几个男人|一群男人|三个男人|多人|群交|轮奸|轮着|轮流|前后夹|三明治|双龙|3p|4p|三人行/i;
const WARM_TEXT = /脱|解开|扯开|撩起|掀起|内衣|内裤|胸罩|睡裙|浴巾|光着|赤裸|裸|乳沟|胸口|奶子|酥胸|吻|亲[了着他她上]|搂|抱[着住]|摸|揉|捏|丝袜|大腿|洗澡|淋浴|浴缸|撩|勾引|自拍/;

/**
 * 给挑姿势的模型看的姿势表：一组一行，"key=名字"用分号隔开。
 * 姿势库有一百五十多个，整张表给模型看要多读四千来字；这里先按这一楼的文字筛一遍，只给用得上的那几组：
 *   · 写到插入、口交、自慰这类的：给撩人、露出、前戏、口手乳足、插入、事后，不给日常；
 *   · 只写到脱衣服、亲、摸的：给日常、撩人和她一个人露出的；
 *   · 别的：只给日常和撩人。
 * 多人、在外面（露出、在外面干、当众）、SM（电击、捆着）这三组只在文字写到了的时候另外加上。
 * 只在匿名论坛用的（手挡脸、没发觉时被拍）不给。text 不传就是整张表。
 */
export function poseMenuText(list, { text = '' } = {}) {
    if (!list?.poses?.length) return '';
    let poses = list.poses;
    if (text) {
        const t = String(text);
        const groups = HOT_TEXT.test(t) ? ['tease', 'solo', 'mast', 'fore', 'oral', 'sex', 'after']
            : WARM_TEXT.test(t) ? ['daily', 'tease', 'solo'] : ['daily', 'tease'];
        // 多人的姿势（多女一男、多男一女）只在这段文字写到好几个人一起的时候给
        if (MANY_TEXT.test(t)) groups.push('multi');
        if (EXPOSE_TEXT.test(t) || (OUTSIDE_TEXT.test(t) && (HOT_TEXT.test(t) || /脱|撩|掀|裸|光着|奶子|内裤|露/.test(t)))) groups.push('expose');
        if (SM_TEXT.test(t)) groups.push('sm');
        poses = poses.filter(p => groups.includes(p.group) && !FORUM_ONLY.test(p.key));
    }
    const by = new Map();
    for (const p of poses) {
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
