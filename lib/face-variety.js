// 每个人一张自己的脸。
//
// 卡里的"长相"多数只写了发色、发型、眼睛颜色（一张卡七八十个人里四十多个是"黑发、长发、黑眼睛"），
// 照片模型拿到一样的字就给同一张脸，而且偏圆（12-18 用户："多数角色出现撞脸问题""真人模型出现圆脸情况，
// 应该是瘦一点的脸型，对于欧美则更加棱角分明一点，这两点不要用力过猛"）。
// 这里按"名字 + 她现在这张形象的种子"给每个人定一套脸型、眼型、鼻子、嘴唇、眉毛、痣、刘海：
//   · 同一个人每张图都是同一套（名字和种子没变）；
//   · 换一张形象（种子变了）就换一套，所以"抽形象"抽到的脸，后面的图跟着它走；
//   · 卡里已经写了的（吊眼角、粗眉、厚唇、雀斑、齐刘海……）照卡里的，不另配。
// 脸型都在"瘦"的范围里挑（没有圆脸），欧美人的多一点轮廓，用词都是平常的说法，不加权重。
//
// 12-19 用户："亚裔模型生成的人物脸都高度相似，特别是同辈角色"（长辈跟长辈、晚辈跟晚辈）。同种子对照查到的：
//   · Jade 句首带着作者的触发词 jadestyle 时，脸怎么写都不听（写"瘦长冷脸单眼皮"和"圆脸大眼"画出来是同一张甜笑的年轻脸），
//     去掉这个词才开始听。所以 scene-sentence.js 里 Jade 不再带它。
//   · 原来这里的词太细（"下巴略尖""鼻头精致"），模型不认；它认的是粗的、反差大的：脸的长短和下巴形状、单眼皮还是大双眼皮、
//     口红颜色和眼线、笑不笑。地域（东北、四川、广东）它不认。"方下巴、眉骨突出"配上红头发会直接画成欧美人，不用。
//   · 所以：亚裔的脸型、眼型换成粗的说法，并在句首"woman"后面先点一次（faceOf 的 lead）；每个人配一种妆（makeup）；
//     抽形象时的表情不全是甜笑（refPortrait）。同一个人还是每张图同一套。
//   · PaxSinica、Moody 的脸比 Jade 更死，脸型眼型怎么写都几乎不变，在它们身上拉开人靠的主要是妆、表情、头发。

export function hashStr(s) {
    let h = 2166136261;
    const str = String(s ?? '');
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
}

/** 从一组里按"钥匙 + 栏名"挑一个（同样的钥匙永远挑到同一个）。 */
export function pickBy(key, slot, arr) {
    return arr[hashStr(`${key}|${slot}`) % arr.length];
}

// [照片模型看的英文, 动漫模型看的 tag（没有合适的 tag 就空着）]
const SHAPE_ASIAN = [
    ['a long oval face with a high nose bridge', ''],
    ['a small V-shaped face with a delicate pointed chin', ''],
    ['a heart-shaped face with high cheekbones', ''],
    ['a narrow face with a straight nose and a defined jawline', ''],
    ['a neat oval face with a small mouth', ''],
    ['a diamond-shaped face with sharp cheekbones', ''],
    ['a slim face with a gently squared jaw', ''],
];
const SHAPE_WEST = [
    ['a slim face with high cheekbones and a defined jawline', ''],
    ['a slim oval face with sculpted cheekbones', ''],
    ['a narrow face with a defined jaw and a neat chin', ''],
    ['a heart-shaped face with clear cheekbones and a slim chin', ''],
    ['a slim face with a straight, well-defined jawline', ''],
    ['a slightly long slim face with angular cheekbones', ''],
];
const EYES_ASIAN = [
    ['long almond-shaped eyes', ''],
    ['upturned fox-like eyes', 'tsurime'],
    ['large round double-eyelid eyes', ''],
    ['gentle downturned eyes', 'tareme'],
    ['narrow single-eyelid eyes', ''],
    ['deep-set eyes with long lashes', 'long eyelashes'],
    ['wide-set bright eyes', ''],
];
const EYES_WEST = [
    ['deep-set almond eyes', ''],
    ['large wide-set eyes', ''],
    ['hooded eyes with long lashes', 'long eyelashes'],
    ['upturned cat-like eyes', 'tsurime'],
    ['round bright eyes', ''],
    ['soft downturned eyes', 'tareme'],
];
const NOSE_ASIAN = ['a straight narrow nose', 'a small nose with a rounded tip', 'a high slender nose bridge', 'a slightly upturned nose', 'a fine nose with a delicate tip'];
const NOSE_WEST = ['a straight narrow nose', 'a slightly upturned nose', 'a straight nose with a high bridge', 'a slender nose with a fine tip', 'a slightly aquiline nose'];
const LIPS = ['full lips', 'thin well-defined lips', 'a small mouth with a full lower lip', "lips with a clear cupid's bow", 'a wide mouth with soft lips'];
const BROWS = [
    ['straight eyebrows', ''],
    ['softly arched eyebrows', ''],
    ['thin high-arched eyebrows', 'thin eyebrows'],
    ['thick straight eyebrows', 'thick eyebrows'],
    ['natural feathered eyebrows', ''],
];
// 十个里四个有痣
const MARKS = [
    ['a small mole under her left eye', 'mole under eye'],
    ['a small mole under her right eye', 'mole under eye'],
    ['a tiny mole beside her mouth', 'mole under mouth'],
    ['a small mole on her cheek', 'mole on cheek'],
    ['a small beauty mark above her lip', 'mole above mouth'],
    ['a faint mole on her neck', 'mole on neck'],
];
const HAIR_FRONT = [
    ['parted in the middle', 'parted bangs'],
    ['parted to one side', 'swept bangs'],
    ['with wispy see-through bangs', 'see-through bangs'],
    ['with curtain bangs framing her face', 'curtained hair'],
    ['with straight-cut bangs', 'blunt bangs'],
    ['swept back off her forehead', 'forehead'],
    ['with one side tucked behind her ear', 'hair behind ear'],
];

// 妆：口红颜色、眼线这些照片模型画得很准，是把人拉开最管用的一样。长辈的浓一点，年轻的淡。
// 卡里长相写了妆的（makeup、lipstick、eyeliner、eyeshadow）照卡里的，不另配。
const MAKEUP_MATURE = [
    'red lipstick and thin winged eyeliner',
    'rose-pink lipstick and soft brown eyeshadow',
    'nude lipstick and light, barely-there makeup',
    'berry lipstick and softly defined eyebrows',
    'coral lipstick and a touch of blush',
    'a glossy natural lip and long dark lashes',
];
const MAKEUP_YOUNG = [
    'a sheer pink lip tint and no other makeup',
    'a glossy peach lip',
    'a natural bare face with no makeup',
    'a soft red lip tint and thin eyeliner',
    'a coral lip and a light blush',
    'a clear lip gloss and natural brows',
];
// 抽形象（头像）时的表情：都看着镜头、眼睛睁着。[画面 tag, 写进那句话里的半句]
const REF_LOOKS = [
    ['light smile', 'with a light smile'],
    ['smile, closed mouth', 'with a gentle closed-lip smile'],
    ['serious', 'with a calm, composed look, her lips closed'],
];

// ── 读 tag 的动漫模型（12-25 用户："用动漫模型出图是人脸几乎都是一样的"）──
// 同种子对照（Nova Orange XL，图在 画图prompt\动漫撞脸对照_1225）查到的：
//   · 提示词里画质、身材、衣服、画面的词几十个都带权重（1.15–1.4），脸的 tag 不带权重，模型基本不理，
//     出来都是它自己那张脸（细长半垂的眼、浓眼影、抿嘴笑）。同一个 tag 加到 1.25–1.3 就听了。
//   · 听得最明显的：眼型（tsurime / tareme / round eyes / narrow eyes / jitome / half-closed eyes）、表情、刘海；
//     其次 thick eyebrows、red lips、痣、large eyes。几乎不听的：sanpaku、wide eyes、thin eyebrows、eyeshadow、
//     eyeliner、no makeup、thick lips、fang、freckles（不加权都不听，加权也很弱）。
//   · 长辈原来一律 "makeup, lipstick, eyeshadow"，画出来人人同一种紫粉眼影；现在年龄那串只留 makeup（它带着熟女的身材，
//     拿掉胸小两号，见 scene-compose.js 的 ageLook），口红眼影每人一种（MAKEUP_ANIME_*）。
//   · 脸的词加了权重，没加权的小麦色皮肤会被盖过去，所以 scene-compose 里 tan / dark skin 也加一点。
//   · 抽形象的表情动漫模型另有一套（animeRefPortrait），露牙笑、面无表情、得意它都听。
//   · MOSS 动漫（读句子的）不走这里：它脸型眼型刘海年龄几乎都不听（人人齐刘海、同一双眼睛），只听表情和发色、角、眼镜这些。
// 下面每一样跟照片模型那一套一一对应（同一个人照片模型是细长眼、动漫模型也是细长眼），只给动漫模型用；
// 照片模型、读 tag 的真人模型拿的还是 faceOf 原来那几栏，一个字没变。
export const ANIME_FACE_W = 1.25;
const EYES_ANIME_ASIAN = ['narrow eyes', 'tsurime', 'round eyes', 'tareme', 'jitome', 'half-closed eyes', 'large eyes'];
const EYES_ANIME_WEST = ['narrow eyes', 'large eyes', 'half-closed eyes', 'tsurime', 'round eyes', 'tareme'];
const BROWS_ANIME = ['', '', 'thin eyebrows', 'thick eyebrows', ''];
const MAKEUP_ANIME_MATURE = ['red lips', 'eyeshadow', 'light makeup', 'lipstick', 'blush', 'pink lips'];
const MAKEUP_ANIME_YOUNG = ['pink lips', 'shiny lips', '', 'red lips', 'blush', ''];
// 卡里长相里写了的这几样（tsurime、thick eyebrows、red lips、mole under eye……），动漫模型上也要加权才听
export const ANIME_FACE_TAG = /^(?:tsurime|tareme|jitome|sanpaku|narrow eyes|round eyes|large eyes|half-closed eyes|upturned eyes|long eyelashes|(?:thick|thin|short) eyebrows|(?:red|pink|black|purple|thick|shiny) lips|lipstick|(?:red |purple |blue |pink )?eyeshadow|eyeliner|makeup|light makeup|mole(?: under (?:eye|mouth)| on (?:cheek|neck)| above mouth)?|freckles|fang|skin fang|blush)$/;
const ANIME_MAKEUP_IN_BASE = /(?<![a-z])(?:lipstick|eyeshadow|eyeliner|makeup|(?:red|pink|black|purple) lips)(?![a-z])/;

const has = (base, re) => re.test(base);

/** 这个人的脸挑出来是哪几样（faceOf 和比对撞脸都用它）。 */
function pickFace(person, { asian = true, salt = 0, bump = 0 } = {}) {
    const base = String(person?.base || '').toLowerCase();
    // bump：网上认识的人跟卡里的固定角色撞脸时，换一套（见 clearBump）；0 = 不换，跟原来一样
    const key = `${person?.name || ''}#${salt || 0}${bump ? '~' + bump : ''}`;
    const f = { base, key };
    f.shape = pickBy(key, 'shape', asian ? SHAPE_ASIAN : SHAPE_WEST);
    const eyesInBase = base.match(/tsurime|tareme|narrow eyes|jitome|half-closed eyes|round eyes|upturned eyes/);
    f.eyes = eyesInBase ? null : pickBy(key, 'eyes', asian ? EYES_ASIAN : EYES_WEST);
    f.eyesKey = eyesInBase ? eyesInBase[0] : (f.eyes[1] || f.eyes[0]);
    f.nose = pickBy(key, 'nose', asian ? NOSE_ASIAN : NOSE_WEST);
    // 卡里已经写了眉毛、嘴唇的照卡里的，不另配（判断的办法跟原来一样，免得老角色的脸变了）
    f.brows = has(base, /eyebrows/) ? null : pickBy(key, 'brows', BROWS);
    f.browsKey = f.brows ? (f.brows[1] || f.brows[0]) : (base.match(/[a-z]+ eyebrows/) || ['eyebrows'])[0];
    f.lips = has(base, /lips/) ? null : pickBy(key, 'lips', LIPS);
    f.lipsKey = f.lips || (base.match(/[a-z]+ lips/) || ['lips'])[0];
    f.mark = (!has(base, /mole|freckle|beauty mark/) && hashStr(`${key}|mark?`) % 10 < 4) ? pickBy(key, 'mark', MARKS) : null;
    f.hairFront = has(base, /bangs|hime cut|parted|forehead|hair behind ear|hair over one eye|hair over eyes|curtained hair|very short hair|buzz cut|bald/)
        ? null : pickBy(key, 'hair', HAIR_FRONT);
    f.makeup = has(base, /makeup|lipstick|eyeliner|eyeshadow/) ? '' : pickBy(key, 'makeup', (Number(person?.age) || 0) >= 33 ? MAKEUP_MATURE : MAKEUP_YOUNG);
    return f;
}

/**
 * @param {{name:string, base:string, race?:string}} person 卡里的人物（base = 长相那一串 tag）
 * @param {object} [opt]
 * @param {boolean} [opt.asian] 是不是亚裔（scene-compose 的 raceInfo）
 * @param {number|string} [opt.salt] 她现在这张形象的种子；没抽过形象是 0
 * @param {number} [opt.bump] 换一套的编号（网友跟固定角色撞脸时用），0 = 不换
 * @returns {{sentence:string, hair:string, tags:string, hairTags:string, lead:string, makeup:string, animeTags:string}}
 *   sentence 脸的那一句（照片模型）；hair 接在头发后面的半句；tags / hairTags 给读 tag 的模型（tags 现在只有读 tag 的真人模型用）；
 *   lead 脸型加眼型的短说法，放在句首"woman"后面先点一次；makeup 她的妆（卡里写了妆的是空的）；
 *   animeTags 给读 tag 的动漫模型的眼型、眉、痣、妆（带权重，scene-compose 里动漫模型用它代替 tags）
 */
export function faceOf(person, opt = {}) {
    const f = pickFace(person, opt);
    const en = [], tags = [];
    const add = (pair) => { en.push(pair[0]); if (pair[1]) tags.push(pair[1]); };
    add(f.shape);
    if (f.eyes) add(f.eyes);
    en.push(f.nose);
    if (f.brows) add(f.brows);
    if (f.lips) en.push(f.lips);
    if (f.mark) add(f.mark);
    const hair = f.hairFront ? f.hairFront[0] : '';
    const hairTags = f.hairFront ? f.hairFront[1] : '';
    // 给读 tag 的动漫模型的（见上面"读 tag 的动漫模型"）：眼型、眉、痣、妆，带权重
    const aw = (t) => (t ? t.split(', ').map(x => `(${x}:${ANIME_FACE_W})`).join(', ') : '');
    const asian = opt.asian !== false;
    const anime = [];
    if (f.eyes) anime.push(aw((asian ? EYES_ANIME_ASIAN : EYES_ANIME_WEST)[(asian ? EYES_ASIAN : EYES_WEST).indexOf(f.eyes)]));
    if (f.brows) anime.push(aw(BROWS_ANIME[BROWS.indexOf(f.brows)]));
    if (f.mark) anime.push(`(${f.mark[1]}:1.2)`);
    if (f.makeup && !ANIME_MAKEUP_IN_BASE.test(f.base)) {
        const mature = (Number(person?.age) || 0) >= 33;
        anime.push(aw((mature ? MAKEUP_ANIME_MATURE : MAKEUP_ANIME_YOUNG)[(mature ? MAKEUP_MATURE : MAKEUP_YOUNG).indexOf(f.makeup)]));
    }
    const animeTags = anime.filter(Boolean).join(', ');
    // 结尾再点一句脸颊：照片模型画年轻女人爱给一张圆脸，光说脸型它不大听（12-18 同种子对照过）
    const lead = [f.shape[0], f.eyes ? f.eyes[0] : ''].filter(Boolean).join(' and ');
    return { sentence: `Her face: ${en.join(', ')}. Her cheeks are slim and her jawline is clean, with no baby fat.`, hair, tags: tags.join(', '), hairTags, lead, makeup: f.makeup || '', animeTags };
}

/**
 * 抽形象（联系人头像）的画面：腰以上、素墙。表情按人分三种（浅笑、抿嘴笑、不笑的沉静脸），不然一排头像全是同一个甜笑。
 * 卡里写了吊眼角、细长眼、冷脸的偏沉静，写了垂眼角的偏笑；别的按名字和形象的种子挑。
 * @returns {{scene:string, caption:string}}
 */
export function refPortrait(person, { salt = 0, anime = false } = {}) {
    const base = String(person?.base || '').toLowerCase();
    const key = `${person?.name || ''}#${salt || 0}`;
    if (anime) return animeRefPortrait(base, key);
    const look = /tsurime|narrow eyes|jitome|expressionless|serious|cold/.test(base) ? REF_LOOKS[hashStr(`${key}|look`) % 3 === 0 ? 1 : 2]
        : /tareme/.test(base) ? REF_LOOKS[hashStr(`${key}|look`) % 2]
        : pickBy(key, 'look', REF_LOOKS);
    return {
        scene: `upper body, looking at viewer, ${look[0]}, simple background, grey background, soft lighting`,
        caption: `Medium shot from the waist up at eye level, taken from about one meter away. She stands facing the camera in a relaxed pose ${look[1]}, looking straight into the lens, in front of a plain wall in a softly lit room.`,
    };
}

// 动漫模型的头像表情（12-25）：只有浅笑、抿嘴笑、不笑三种时，动漫模型一排头像几乎都是同一个抿嘴笑；
// 同种子对照里它听得最清楚的是露牙笑、面无表情、严肃、得意，所以多给三种。都看着镜头、眼睛睁着。
const ANIME_REF_LOOKS = {
    light: ['light smile', 'with a light smile'],
    closed: ['smile, closed mouth', 'with a gentle closed-lip smile'],
    serious: ['serious, closed mouth', 'with a calm, composed look, her lips closed'],
    grin: ['grin, open mouth, teeth', 'with a wide open-mouthed smile'],
    blank: ['expressionless, closed mouth', 'with a blank, expressionless face'],
    smug: ['smug', 'with a smug little smile'],
};
function animeRefPortrait(base, key) {
    const pool = /tsurime|narrow eyes|jitome|half-closed eyes|expressionless|serious|cold/.test(base) ? ['serious', 'blank', 'smug', 'light']
        : /tareme|round eyes/.test(base) ? ['light', 'grin', 'closed']
        : ['light', 'closed', 'serious', 'grin', 'blank', 'smug'];
    const look = ANIME_REF_LOOKS[pickBy(key, 'alook', pool)];
    return {
        scene: `upper body, looking at viewer, ${look[0]}, simple background, grey background, soft lighting`,
        caption: `Medium shot from the waist up at eye level, taken from about one meter away. She stands facing the camera in a relaxed pose ${look[1]}, looking straight into the lens, in front of a plain wall in a softly lit room.`,
    };
}

// ── 撞脸 ──
// 照片模型拿到一样的字就给同一张脸。两个人脸型、眼型都一样，头发颜色又一样（或者鼻子嘴眉毛里再有两样一样），画出来就是一个人。
const HAIR_COLOR = /(platinum blonde|light brown|dark brown|black|brown|blonde|red|auburn|orange|silver|white|grey|gray|pink|blue|purple|green) hair/;
const HAIR_LEN = /(very long|very short|long|medium|short) hair/;
/** 一张脸的几样，写成能比的样子。 */
export function faceSig(person, opt = {}) {
    const f = pickFace(person, opt);
    return {
        name: person?.name || '', shape: f.shape[0], eyes: f.eyesKey, nose: f.nose, lips: f.lipsKey, brows: f.browsKey,
        hairColor: (f.base.match(HAIR_COLOR) || [])[1] || '', hairLen: (f.base.match(HAIR_LEN) || [])[1] || '',
    };
}
/** 两张脸有多像：脸型、眼型各 3 分，头发颜色 2 分，鼻子、嘴、眉毛、头发长短各 1 分（满分 12）。 */
export function faceLikeness(a, b) {
    return (a.shape === b.shape ? 3 : 0) + (a.eyes === b.eyes ? 3 : 0) + (a.hairColor && a.hairColor === b.hairColor ? 2 : 0)
        + (a.nose === b.nose ? 1 : 0) + (a.lips === b.lips ? 1 : 0) + (a.brows === b.brows ? 1 : 0) + (a.hairLen && a.hairLen === b.hairLen ? 1 : 0);
}
export const FACE_CLASH = 8;   // 到这个分数算撞脸：脸型、眼型都一样，再加头发颜色一样（或者别的两样一样）
/**
 * 给这个人挑一个"换一套"的编号，让她的脸跟 others 里谁都不撞。
 * 0 号（原来那一套）不撞就用 0；不然 1、2、3…挨个试，头一个不撞的；都撞就用最不像的那个。
 * @param {object[]} others faceSig 的结果
 * @returns {{bump:number, worst:number, like:string}} worst = 跟最像的那个人的分数，like = 那个人的名字
 */
export function clearBump(person, opt, others, { tries = 16 } = {}) {
    let best = { bump: 0, worst: 99, like: '' };
    for (let bump = 0; bump < tries; bump++) {
        const sig = faceSig(person, { ...opt, bump });
        let worst = 0, like = '';
        for (const o of others) { const v = faceLikeness(sig, o); if (v > worst) { worst = v; like = o.name; } }
        if (worst < best.worst) best = { bump, worst, like };
        if (worst < FACE_CLASH) break;
    }
    return best;
}

/** 没有画图条目的人（路人、网友）：只按名字给一句脸型，免得都是一张圆脸。 */
export function plainFace(name, western = false) {
    if (!name) return '';
    const f = faceOf({ name, base: '' }, { asian: !western, salt: 0 });
    return f.sentence.replace(/^Her face/, 'The face');
}
