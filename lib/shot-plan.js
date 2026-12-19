// 一次排好几张图（0.23.0）。
//   · planShots：他叫她发帖、没附图，照他说的话从姿势库里挑 N 个姿势排成一组（3 / 6 / 9 张）；
//   · castShots：群里的多人照片（多女一男、多男一女），从姿势库的"多人"那一组里按先后挑几张；
//   · peopleCount：一张图的 tag 里写了几个男人。
// 这个文件只管拼要问模型的话、收拾模型回的东西，不碰界面，node 能直接跑。

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) : t; };

const CROWD_RE = /(?<![a-z])(crowd|onlookers|audience|people watching|multiple people watching|bystanders|spectators)(?![a-z])/;
// 写了这些就是有男人在弄她，不是光围观
const TOUCH_RE = /(?<![a-z])(gangbang|bukkake|group sex|multiple penises|surrounded by penises|spitroast|double penetration|penis|sex|vaginal|anal|fellatio|handjob|paizuri|groping|fingering|grabbing another's breast)(?![a-z])/;
/** 一张图的 tag 里男人有几个：0 / 1 / 2 / 3（3 = 三个以上）。要在去掉人数词之前看。 */
export function menCount(rawTags, cast = '') {
    if (cast === 'mmmf') return 3;
    if (cast === 'mmf') return 2;
    const t = String(rawTags || '').toLowerCase();
    // 当着一堆人露（姿势库 cast: crowd）：围观的人只看不碰她，不算跟她做的男人——写了 multiple boys 也不算，
    // 不然画的时候会写成"几个男人在弄她"
    if (cast === 'crowd' || (CROWD_RE.test(t) && !TOUCH_RE.test(t))) {
        return /(?<![a-z])(1boy|hetero)(?![a-z])/.test(t) ? 1 : 0;
    }
    if (/(?<![a-z])(multiple boys|3boys|4boys|gangbang|bukkake|surrounded by penises|after gangbang)(?![a-z])/.test(t)) return 3;
    if (/(?<![a-z])(2boys|mmf threesome|spitroast|double penetration|multiple penises|double handjob)(?![a-z])/.test(t)) return 2;
    if (/(?<![a-z])(1boy|hetero|penis|fellatio|paizuri|handjob|footjob)(?![a-z])/.test(t)) return 1;
    return 0;
}

const PLATFORM_RULE = {
    moments: '这条发在朋友圈，熟人都看得见：他没明说要露，就只挑穿着衣服的日常和撩人的姿势。',
    forum: '这条发在公开的论坛上：他没明说要露，最多挑到撩人的。',
    xhs: '这条发在小红书上：他没明说要露，最多挑到撩人的。',
    dark: '这条发在匿名论坛上，尺度没有上限：他要多露骨就多露骨；他没说尺度的，从撩人排到露出。',
};

/**
 * 问模型的那两段话。
 * @param {object} p
 * @param {string} p.name 她的名字
 * @param {Record<string,string>} p.outfits 她那几套衣着（名字 → tag）
 * @param {string} p.text 他的原话
 * @param {number} p.n 要几张
 * @param {string} p.platform moments | forum | xhs | dark
 * @param {string} p.menu 姿势表（pose-tool.js 的 poseMenuText）
 */
export function buildPlanRequest({ name = '她', userName = '他', outfits = {}, text = '', n = 3, platform = 'moments', menu = '' }) {
    const system = `你在给一部成人向互动小说里的手机排照片，登场的人都是成年人。${userName} 叫 ${name} 发一条帖子，要配 ${n} 张照片：照片是她自己拍的（自拍、对着镜子拍、手机架着拍），或者别人给她拍的。你照他说的话，从【姿势表】里挑 ${n} 个姿势排成一组。只回一个 JSON 数组，不要解释，不要代码块。

数组里每张一项：
- "pose"：姿势表里等号前面的英文 key，照抄。${n} 张各不相同。
- "outfit"：这一张她穿哪一套——【她的衣着】里冒号前面的名字，照抄；一件不穿写 "nude"。
- "extra"：这一张另外要画出来的东西，3 到 8 个英文 danbooru tag：地点和光线、手上的东西、表情、衣服此刻的状态（掀起、拉开、褪到哪儿）。不写镜头和姿势（姿势表那边有），不写发色、眼睛、身材、人数。
- "zh"：这一张的画面，中文一句，二十个字上下。

怎么排：
- 他说的画面、地点、衣服、尺度都照办：他说要露哪儿、怎么摆，就挑露着那儿、那么摆的姿势；他没提要露的，不挑露点和做爱的姿势。
- ${n} 张是同一回拍的：同一个地方，同一套衣服一路下来（脱掉的不再穿回去），有先后——先整齐后撩人，或者照他说的顺序。
- ${PLATFORM_RULE[platform] || PLATFORM_RULE.forum}
- 带男人的姿势，只在他的话里说到跟人做、被人弄的时候才挑。`;
    const wear = Object.entries(outfits || {}).map(([k, v]) => `${k}：${clip(v, 160)}`).join('\n') || '（卡里没写，outfit 一律写 ""，衣服写进 extra）';
    const user = `【她的衣着】\n${wear}\n\n【姿势表】\n${menu}\n\n【他的话】\n${clip(text, 500)}\n\n要 ${n} 张。只回 JSON 数组。`;
    return { system, user };
}

const BANNED = /(?<![a-z-])(loli|lolicon|child|kid|toddler|teen|teenage|young|aged down|petite|shortstack|flat chest|baby face|childish|shota)(?![a-z-])/i;
function cleanExtra(s) {
    const out = [];
    for (let t of String(Array.isArray(s) ? s.join(',') : s || '').split(/[,，\n]/)) {
        t = t.trim().toLowerCase().replace(/^\(+|\)+$/g, '').replace(/:[\d.]+$/, '').replace(/_/g, ' ').trim();
        if (!t || /[^\x20-\x7e]/.test(t) || t.length > 40 || BANNED.test(t)) continue;
        if (/^(1girl|2girls|1boy|solo|masterpiece|best quality)$/.test(t)) continue;
        if (!out.includes(t)) out.push(t);
    }
    return out.slice(0, 8);
}

/**
 * 收拾模型回的数组：只留姿势表里有的、不重样的。
 * @returns {{pose:string, outfit:string, nude:boolean, extra:string[], zh:string}[]}
 */
export function parsePlanReply(raw, { poseKeys = null, outfitNames = [], n = 3 } = {}) {
    let arr = null;
    try {
        const m = String(raw || '').match(/\[[\s\S]*\]/);
        arr = m ? JSON.parse(m[0]) : null;
    } catch { arr = null; }
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (const it of arr) {
        const pose = String(it?.pose || '').trim();
        if (!pose || seen.has(pose) || (poseKeys && !poseKeys.has(pose))) continue;
        seen.add(pose);
        const o = String(it?.outfit || '').trim();
        const nude = /^(nude|naked|全裸|不穿|没穿)$/i.test(o);
        const outfit = nude ? '' : (outfitNames.find(k => k === o) || outfitNames.find(k => o && (o.includes(k) || k.includes(o))) || '');
        out.push({ pose, outfit, nude, extra: cleanExtra(it?.extra), zh: clip(String(it?.zh || '').replace(/["<>]/g, ''), 60) });
        if (out.length >= n) break;
    }
    return out;
}

/** 模型没排出来时的退路：照他的话里的词定一种相册（albumShots 的 kind）。 */
export function fallbackKind(text = '', platform = '') {
    const t = String(text || '');
    if (/自慰|自己玩|玩自己|震动棒|假阳具|跳蛋|自己抠|自己揉/.test(t)) return 'mast';
    if (/电击|电棒|电极|乳夹|乳头夹|调教|土下座|捆[着起住]|绑[着起住]/.test(t)) return 'sm';
    if (/露出|当众|当着.{0,6}(人|面)|围观|野战|打野炮|掀起.{0,3}裙|掀裙|拨开.{0,3}内裤|掏出.{0,3}奶/.test(t)
        || (/小巷|巷子|电梯|公园|地铁|商场|酒吧|广场|楼梯间|街上|大街/.test(t) && /操|干她|干我|做爱|插|脱|撩|裸|光着|露/.test(t))) return 'expose';
    if (/做爱|挨操|被操|操她|操我|插进|内射|口交|后入|骑乘|事后|精液|鸡巴|肉棒|肛交|屁眼|后庭|扯奶|掐奶|捏奶/.test(t)) return 'sex';
    if (/全裸|裸照|脱光|内衣|露点|露奶|露逼|奶子|小穴|私房|掰开|骚|浪|情趣|丁字裤/.test(t)) return 'private';
    if (platform === 'dark') return 'private';
    if (/自拍/.test(t)) return 'selfie';
    return 'daily';
}

/** 多人的姿势排在哪一段：0 开头（亲热前、用嘴用手用奶）/ 1 中间（插着）/ 2 收尾（射了以后、事后）。 */
export function stageOf(p) {
    const t = String(p?.tags || '').toLowerCase();
    if (/(?<![a-z])(after sex|after gangbang|bukkake|facial|cum on face|cumdrip|cum in pussy)(?![a-z])/.test(t)) return 2;
    if (/(?<![a-z])(vaginal|anal|double penetration|spitroast)(?![a-z])/.test(t)) return 1;
    return 0;
}

/**
 * 从一组多人的姿势里按先后挑 n 张：n=3 是开头、中间、收尾各一张；多于 3 张的多出来的放在中间。
 * @param {object[]} pool 带 tags 的姿势
 */
export function pickStaged(pool, n = 3, rnd = Math.random) {
    const shuffle = (a) => a.map(x => [rnd(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
    const by = [0, 1, 2].map(s => shuffle(pool.filter(p => stageOf(p) === s)));
    const want = n <= 1 ? [0, 1, 0] : n === 2 ? [0, 1, 1] : [1, n - 2, 1];
    // 哪一段不够就让给中间那一段，再不够给开头
    const take = [0, 1, 2].map(s => Math.min(want[s], by[s].length));
    let short = n - take.reduce((a, b) => a + b, 0);
    for (const s of [1, 0, 2]) { const more = Math.min(short, by[s].length - take[s]); take[s] += more; short -= more; }
    return [0, 1, 2].flatMap(s => by[s].slice(0, take[s]));
}
