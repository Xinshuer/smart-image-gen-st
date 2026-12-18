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
    ['a slim oval face with a softly tapered chin', ''],
    ['a slim heart-shaped face with a small pointed chin', ''],
    ['a narrow face with high cheekbones and a clean jawline', ''],
    ['a delicate slim face with a slightly long chin', ''],
    ['a slim face with a gently squared jaw', ''],
    ['a small slim face with a neat V-shaped jawline', ''],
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
    ['almond-shaped eyes with neat double eyelids', ''],
    ['long narrow eyes that tilt up slightly at the outer corners', 'tsurime'],
    ['large round eyes with clear double eyelids', ''],
    ['soft downturned eyes', 'tareme'],
    ['single-eyelid eyes with a calm look', ''],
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
    return f;
}

/**
 * @param {{name:string, base:string, race?:string}} person 卡里的人物（base = 长相那一串 tag）
 * @param {object} [opt]
 * @param {boolean} [opt.asian] 是不是亚裔（scene-compose 的 raceInfo）
 * @param {number|string} [opt.salt] 她现在这张形象的种子；没抽过形象是 0
 * @param {number} [opt.bump] 换一套的编号（网友跟固定角色撞脸时用），0 = 不换
 * @returns {{sentence:string, hair:string, tags:string, hairTags:string}}
 *   sentence 脸的那一句（照片模型）；hair 接在头发后面的半句；tags / hairTags 给读 tag 的动漫模型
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
    // 结尾再点一句脸颊：照片模型画年轻女人爱给一张圆脸，光说脸型它不大听（12-18 同种子对照过）
    return { sentence: `Her face: ${en.join(', ')}. Her cheeks are slim and her jawline is clean, with no baby fat.`, hair, tags: tags.join(', '), hairTags };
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
