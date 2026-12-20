// 男人的画法：卡里的男角色（画图条目写了"性别: 男"的）、网上认识的男网友、卡里没有画图条目但长相写了 1boy 的人。
//
// 12-19 用户："现在的模型在生成黄子豪/男网友的时候都会生成女人"。查到的源头：
//   · 画图这边认人只认女人（index.js 的 findWoman 跳过 male），男人抽形象、发照片全掉到"没有画图条目的人"那条老路上；
//   · 老路给读句子的模型拼的是 "an adult person: …"，长相里的 1boy 当成 danbooru 的人数词删掉了，一个字都没说他是男人，
//     后面还按名字配了一句女人的脸（"Her cheeks are slim…"），模型就照它最熟的画——年轻女人；
//   · 读 tag 的动漫模型那条老路，开头写死了 (solo)(1girl) 和一串女人身材的词；
//   · 男网友的长相是聊天模型照"发色、发型、眼睛、身材"现写的，跟他油腻下头男的档案对不上，画出来是个普通的年轻人。
// 所以男人单走这一套：开头写清楚是个多大岁数的男人，岁数照实写（女人那套"写 34 画出来像三十五"的校准是女人的脸），
// 身材、脸、衣服、表情都用男人的说法，不带胸、腰、臀、妆这类词。女人的那一套一个字不动。
//
// 男网友都是网上那种油腻下头男（smart-phone 的 lib/oily-netizen.js）：画出来要像——发福、头发油、胡子拉碴、衣服邋遢、笑得猥琐。
// 新加的网友长相 tag 里就带着这些（generateNetFriend 照 oily-netizen.js 的 OILY_MAN_LOOK 写）；
// 12-19 以前加的男网友长相里没有，这里按"缺哪样补哪样"补上（oily = 网友档案里性别是男，smart-phone 的 netFriendAnchor 给）。

import { buildPrompt } from './prompt-builder.js';
import { hashStr, pickBy } from './face-variety.js';

const MAN_TAG = /(?<![a-z])(1boy|male focus|solo male|2boys|3boys|multiple boys)(?![a-z])/i;
const GIRL_TAG = /(?<![a-z])(1girl|2girls|3girls|multiple girls|solo female)(?![a-z])/i;

/** 一串长相 tag 写的是不是男人（有 1boy、没有 1girl）。 */
export function isManLook(tags) {
    const t = String(tags || '');
    return MAN_TAG.test(t) && !GIRL_TAG.test(t);
}

/** 卡里没有画图条目、长相写了 1boy 的人：拼一个画图条目的样子出来。 */
export function manPerson(name, look, extra = {}) {
    return { name: String(name || ''), alias: [], base: String(look || ''), nude: '', male: true, age: 0, race: '', outfits: {}, ...extra };
}

// ── 长相 tag 分组 ──

function tagList(tags) {
    return String(tags || '').split(',').map(t => t.trim().replace(/^\(+|\)+$/g, '').replace(/:[\d.]+$/, '').replace(/_/g, ' ').trim())
        .filter(t => t && !/^(1girl|1boy|solo|male focus|solo male|masterpiece|best quality)$/i.test(t));
}

// 女人才有的词：男人的长相、画面里出现了也不要（卡里写错、聊天模型写串了的）
const FEMALE_WORD = /(?<![a-z])(breasts?|cleavage|nipples?|areolae?|pussy|vulva|waist|hips|thighs|curvy|voluptuous|hourglass|female|woman|girl|makeup|lipstick|eyeshadow|eyeliner|eyelashes|milf|mature female|petite|cameltoe|panties|bra)(?![a-z])/i;
// 鸡巴的词：露出来的画面才写
const PENIS_WORD = /(?<![a-z])(penis|cock|testicles|erection|foreskin)(?![a-z])/i;
const HAIR = /hair|bald|buzz cut|crew cut|undercut|mullet|ponytail|bangs|receding/;
const FACE = /eye|eyebrow|brow|lips|mole|freckle|glasses|face|nose|cheek|chin|jaw|beard|stubble|mustache|moustache|goatee|sideburns|teeth|acne|pimple|scar|wrinkle|ugly/;
const SKIN = /(?<![a-z])(skin|tan|tanned)(?![a-z])/;   // 挡住 skinny
const BUILD = /(?<![a-z])(fat|chubby|plump|obese|overweight|belly|paunch|beer gut|skinny|slim|thin|lanky|bony|muscular|toned|abs|athletic|stocky|burly|broad shoulders|tall|short stature|average build|out of shape|flabby|pudgy|heavyset)(?![a-z])/;
const FACIAL_HAIR = /beard|stubble|mustache|moustache|goatee|unshaven|clean-shaven|sideburns/;
const ACCESSORY = /necklace|chain|earrings?|ring\b|watch|bracelet|tattoo|piercing|\bhat\b|\bcap\b|beanie|headband/;

// danbooru 的叫法换成照片模型看得懂的说法
const RENAME = {
    'ugly man': 'a homely face with coarse, uneven features', 'ugly': 'a homely face with coarse, uneven features', 'ugly bastard': 'a homely face with coarse, uneven features',
    'fat man': 'overweight', 'fat': 'overweight', 'skinny': 'skinny, bony build', 'muscular': 'muscular build', 'muscular male': 'muscular build',
    'toned': 'lean, toned build', 'toned male': 'lean, toned build', 'abs': 'visible abs', 'bara': 'big, heavily muscled build',
    'tan': 'tanned skin', 'dark skin': 'dark brown skin', 'dark-skinned male': 'dark brown skin', 'mature male': '', 'old man': '', 'middle-aged': '',
    'beer belly': 'a round beer belly', 'belly': 'a soft belly', 'greasy hair': 'greasy, unwashed hair', 'oily skin': 'oily, shiny skin',
};
// 亚裔的人头发是金、红、黄这类颜色：写明是染的，不然模型连人种一起换（跟女人那边 baseRename 的说法一样）
const DYED = ['red', 'dark red', 'auburn', 'blonde', 'platinum blonde', 'yellow', 'orange', 'pink', 'blue', 'purple', 'green', 'silver', 'white', 'grey', 'gray'];

function rename(t, asian) {
    if (asian) {
        for (const c of DYED) if (t === `${c} hair`) return `dyed ${c} hair`;
        if (/^(tan|tanned|tanned skin|dark skin)$/.test(t)) return 'tanned East Asian skin';
    }
    return t in RENAME ? RENAME[t] : t;
}

/** 油腻下头男缺的那几样（长相里已经写了体型、头发、胡子的不另补）。 */
// 不胖不瘦的说法：对油腻下头男不算写了体型（12-19 以前的男网友长相多半是 average build、slim 这类）
const PLAIN_BUILD = /^(average build|medium build|normal build|average height|slim|slim build|fit|lean)$/;
function oilyFill(tags) {
    const add = [];
    const all = tags.filter(t => !PLAIN_BUILD.test(t)).join(', ');
    if (!BUILD.test(all)) add.push('overweight', 'beer belly');
    else if (/(?<![a-z])(fat|chubby|plump|overweight|obese|heavyset|pudgy)(?![a-z])/.test(all) && !/belly|paunch|gut/.test(all)) add.push('beer belly');
    if (!/greasy|oily hair|unwashed|bald|balding|thinning/.test(all)) add.push('greasy hair');
    if (!FACIAL_HAIR.test(all)) add.push('stubble');
    if (!/oily skin|shiny skin|greasy skin/.test(all)) add.push('oily skin');
    return add;
}

/**
 * 他的长相分成 头发 / 脸 / 皮肤 / 体型 / 鸡巴 几组（已经换成照片模型的说法）。
 * @returns {{hair:string[], face:string[], skin:string[], build:string[], acc:string[], penis:string[], fat:boolean}}
 */
export function manLookParts(man, { asian = true } = {}) {
    let tags = tagList(man?.base).filter(t => !FEMALE_WORD.test(t));
    if (man?.oily) tags = [...tags.filter(t => !PLAIN_BUILD.test(t)), ...oilyFill(tags)];
    const out = { hair: [], face: [], skin: [], build: [], acc: [], penis: [], fat: false };
    for (const raw of [...new Set(tags)]) {
        if (PENIS_WORD.test(raw)) { out.penis.push(raw); continue; }
        const t = rename(raw.toLowerCase(), asian);
        if (!t) continue;
        if (/(?<![a-z])(fat|chubby|plump|overweight|obese|heavyset|pudgy|belly|beer gut)(?![a-z])/.test(raw)) out.fat = true;
        if (ACCESSORY.test(t)) out.acc.push(t);
        else if (HAIR.test(t) && !FACE.test(t.replace(/hair/g, ''))) out.hair.push(t);
        else if (SKIN.test(t)) out.skin.push(t);
        else if (FACE.test(t)) out.face.push(t);
        else out.build.push(t);
    }
    return out;
}

// ── 脸：按"名字 + 形象的种子"配，同一个人每张图一样（跟女人那边 face-variety.js 的做法一样，词是男人的）──
const SHAPE_ASIAN = ['a broad face with a square jaw', 'a long narrow face with a pointed chin', 'a flat wide face with high cheekbones', 'a lean face with hollow cheeks', 'an oval face with a soft jawline', 'a short wide face with a blunt chin'];
const SHAPE_WEST = ['a broad face with a strong square jaw', 'a long face with a prominent chin', 'a lean angular face', 'a wide face with a heavy brow ridge', 'an oval face with a soft jawline'];
const SHAPE_FAT = ['a round fleshy face with a double chin', 'a wide puffy face with heavy jowls', 'a broad face with chubby cheeks and a double chin'];
const EYES_ASIAN = ['small narrow eyes', 'single-eyelid eyes', 'droopy eyes', 'puffy eyes with bags under them', 'deep-set eyes', 'small wide-set eyes'];
const EYES_WEST = ['small deep-set eyes', 'heavy-lidded eyes', 'close-set eyes', 'droopy eyes with bags under them', 'narrow eyes'];
const NOSE = ['a broad flat nose', 'a large fleshy nose', 'a straight nose', 'a slightly crooked nose', 'a wide nose'];
const BROWS = ['thick straight eyebrows', 'sparse thin eyebrows', 'heavy dark eyebrows', 'bushy eyebrows'];
const SHAVE = ['clean-shaven', 'light stubble', 'patchy stubble', 'a thin mustache', 'a scruffy goatee', 'clean-shaven'];
const SHAVE_OILY = ['patchy stubble on his jaw and double chin', 'a scruffy, unshaven jaw', 'a thin greasy mustache and stubble'];

/**
 * @returns {{lead:string, sentence:string, tags:string}} lead 放在开头"man"后面的短说法；sentence 脸那一句；tags 给读 tag 的模型
 */
export function manFace(man, { asian = true, salt = 0, parts = null } = {}) {
    const p = parts || manLookParts(man, { asian });
    const key = `${man?.name || ''}#${salt || 0}`;
    const base = p.face.join(', ');
    const fat = p.fat;
    const shape = /homely|coarse/.test(base) && !fat ? 'a homely face with coarse, uneven features' : pickBy(key, 'm-shape', fat ? SHAPE_FAT : asian ? SHAPE_ASIAN : SHAPE_WEST);
    // 卡里写了眼型、鼻子、眉毛的照卡里的（只写了眼睛颜色的不算眼型）
    const eyes = /(narrow|small|droopy|deep-set|puffy|single-eyelid|almond|round|sleepy|squinty|beady|tsurime|tareme|half-closed) eyes|tsurime|tareme/.test(base) ? '' : pickBy(key, 'm-eyes', asian ? EYES_ASIAN : EYES_WEST);
    const nose = /nose/.test(base) ? '' : pickBy(key, 'm-nose', NOSE);
    const brows = /eyebrow|(?<![a-z])brows?(?![a-z])/.test(base) ? '' : pickBy(key, 'm-brows', BROWS);
    const shave = FACIAL_HAIR.test(base) ? '' : pickBy(key, 'm-shave', man?.oily ? SHAVE_OILY : SHAVE);
    const list = [shape, eyes, nose, brows, shave].filter(Boolean);
    return {
        lead: [shape.replace(/ with .*$/, ''), eyes].filter(Boolean).join(' and '),
        sentence: `His face: ${list.join(', ')}.`,
        tags: [fat ? 'round face, double chin' : '', shave && /stubble|unshaven/.test(shave) ? 'stubble' : shave && /mustache/.test(shave) ? 'mustache' : shave && /goatee/.test(shave) ? 'goatee' : ''].filter(Boolean).join(', '),
    };
}

// ── 衣服：男人没写衣着的从这里配（服装库 wardrobe.js 里全是女装）。[上身, 下身] ──
const WEAR_MAN = [
    ['black t-shirt', 'blue jeans'], ['white button-up shirt, sleeves rolled up', 'dark trousers'], ['grey hoodie', 'black jeans'],
    ['navy polo shirt', 'khaki pants'], ['denim jacket over a white t-shirt', 'jeans'], ['black leather jacket over a grey t-shirt', 'jeans'],
    ['plain dark sweater', 'jeans'], ['loose flower-print short-sleeve shirt', 'black shorts'],
];
const WEAR_OILY = [
    ['wrinkled faded t-shirt stretched tight over his belly', 'baggy shorts'], ['tight striped polo shirt with a stain on the front', 'cargo shorts'],
    ['old grey hoodie hanging open over a stained white undershirt', 'sweatpants'], ['sweat-stained white tank top', 'baggy shorts'],
    ['cheap checked short-sleeve shirt, half unbuttoned over his belly', 'wrinkled trousers'], ['shiny tracksuit jacket over a tight t-shirt', 'tracksuit pants'],
];

/**
 * 他穿什么。卡里写了衣着的用卡里的第一套；没写的按名字从上面配一套。
 * @param {boolean} [upperOnly] 只要上身（抽形象是腰以上的，写了裤子模型会把镜头拉远）
 */
export function manWear(man, { upperOnly = false } = {}) {
    const own = Object.values(man?.outfits || {})[0];
    if (own) return String(own);
    const pair = pickBy(man?.name || '', 'm-wear', man?.oily ? WEAR_OILY : WEAR_MAN);
    return upperOnly ? pair[0] : pair.join(', ');
}

// ── 抽形象（联系人头像）：腰以上、素墙，跟女人那边 refPortrait 一样的镜头，表情是男人的 ──
const REF_LOOKS = [
    ['light smile', 'with a casual half smile'],
    ['smirk', 'with a cocky smirk'],
    ['serious', 'with a flat, unsmiling look'],
];
const REF_LOOKS_OILY = [
    ['grin, smug', 'with a sleazy, leering grin'],
    ['smirk', 'with a greasy, self-satisfied smirk'],
];
export function manRefPortrait(man, { salt = 0 } = {}) {
    const key = `${man?.name || ''}#${salt || 0}`;
    const look = pickBy(key, 'm-look', man?.oily ? REF_LOOKS_OILY : REF_LOOKS);
    return {
        scene: `upper body, looking at viewer, ${look[0]}, simple background, grey background, soft lighting`,
        caption: `Medium shot from the waist up at eye level, taken from about one meter away. He stands facing the camera in a relaxed pose ${look[1]}, looking straight into the lens, in front of a plain wall in a softly lit room.`,
    };
}

// ── 族裔、岁数 ──
function raceWordMan(info) {
    const p = String(info?.phrase || '');
    if (/mexican|latina/.test(p)) return 'Latino';
    const first = p.split(',')[0].replace(/\s*woman$/, '').trim();
    if (first) return first.charAt(0).toUpperCase() + first.slice(1);
    return info?.asian ? 'East Asian' : '';
}
/** "a 42-year-old" / "a young adult"：男人照实写岁数。 */
function ageLead(age) {
    const a = Number(age) || 0;
    if (!a) return 'a young adult';
    // 8、11、18、80 几开头的岁数用 an
    const art = /^(8|11|18)/.test(String(a)) ? 'an' : 'a';
    if (a >= 45) return `${art} ${a}-year-old middle-aged`;
    // 卡里写 18、19 岁的：跟女人那边一样，画成二十出头的成年人，不把这么小的岁数写给模型
    if (a < 22) return 'a young adult in his early twenties';
    if (a < 26) return `a ${a}-year-old young`;
    return `${art} ${a}-year-old`;
}
function ageTags(age) {
    const a = Number(age) || 0;
    if (a >= 40) return 'mature male, middle-aged man';
    if (a >= 28) return 'adult male';
    return 'young man';
}

// 鸡巴、全身露出：画面写了这些才写
const NUDE_RE = /(?<![a-z])(nude|naked|completely nude|penis|erection|bottomless|shirtless|topless male)(?![a-z])/;
const BODY_TAIL = 'Natural skin texture, natural light, everything in focus, true-to-life colors.';
const FACE_TAIL = 'Natural skin texture with visible pores, natural light, sharp focus on his face, true-to-life colors, shot on a full-frame camera with shallow depth of field.';

/**
 * 他一个人的照片（抽形象、他自己发的照片）。
 * @param {object} scene {who(男人), level, wear, scene, caption, faceSalt}
 * @param {string} model
 * @param {object} o
 * @param {(race:string)=>{asian:boolean, phrase:string}} o.raceOf scene-compose 的 raceInfo
 * @param {object|null} o.spec 读句子的模型的参数（scene-sentence.js 的 SENTENCE_MODELS[model]）；读 tag 的模型是 null
 */
export function composeMan(scene, model, { raceOf, spec = null } = {}) {
    const who = scene.who;
    const info = raceOf(who.race);
    const asian = !!info.asian;
    const parts = manLookParts(who, { asian });
    const face = manFace(who, { asian, salt: scene.faceSalt || 0, parts });
    const sceneTags = tagList(scene.scene).filter(t => !FEMALE_WORD.test(t) && !/^(1girl|girl|woman|hetero)$/i.test(t));
    const level = scene.level || 'sfw';
    const nude = /completely nude|^nude$/.test(scene.wear || '');
    const showPenis = level === 'explicit' || NUDE_RE.test(`${scene.wear || ''}, ${sceneTags.join(', ')}`);
    const wear = nude ? '' : String(scene.wear || '');
    const label = who.name;

    if (spec) {
        const race = raceWordMan(info);
        const out = [];
        out.push(`${spec.lead || ''}Realistic candid photograph of ${ageLead(who.age)} ${race ? race + ' ' : ''}man${face.lead ? ` with ${face.lead}` : ''}.`);
        // 网上那种油腻下头男：照片模型爱把人画好看，正着说一句他就是个普通的、不好看的男人
        if (who.oily) out.push('He is an ordinary, unattractive, out-of-shape man, not a model.');
        const head = [...parts.hair, ...parts.skin];
        if (head.length) out.push(`He has ${head.join(', ')}.`);
        if (parts.build.length) out.push(`His build: ${parts.build.join(', ')}.`);
        const faceMore = parts.face.filter(t => !face.sentence.includes(t));
        out.push(face.sentence + (faceMore.length ? ` Also: ${faceMore.join(', ')}.` : ''));
        if (parts.acc.length) out.push(`He also wears: ${parts.acc.join(', ')}.`);
        if (nude) out.push('He is completely naked.');
        else if (wear) out.push(`He is wearing: ${tagList(wear).join(', ')}.`);
        if (showPenis && parts.penis.length) out.push(`His intimate details: ${parts.penis.join(', ')}.`);
        if (scene.caption) out.push(scene.caption);
        else if (sceneTags.length) out.push(`The moment: ${sceneTags.join(', ')}.`);
        out.push('He is the only person in the picture.');
        if (level === 'sfw') out.push('He is decently dressed for a public place.');
        if (level !== 'sfw') out.push('His body is anatomically correct: exactly two arms, two hands with five fingers each, and two legs.');
        out.push(scene.frame === 'body' ? BODY_TAIL : FACE_TAIL);
        const negative = spec.negative
            ? ['woman, female, girl, breasts, makeup, lipstick, long eyelashes', spec.negText || 'worst quality, bad anatomy, deformed hands, extra fingers, watermark, text, logo, jpeg artifact, child, teenager, plastic skin, cartoon, illustration'].join(', ')
            : '';
        return {
            positive: out.filter(Boolean).join(' '), negative,
            width: spec.width, height: spec.height, steps: spec.steps, cfg: spec.cfg, sampler: spec.sampler, scheduler: spec.scheduler,
            lorasApplied: [], label,
        };
    }

    // 读 tag 的模型
    const rawBase = tagList(who.base).filter(t => !FEMALE_WORD.test(t) && (showPenis || !PENIS_WORD.test(t)));
    const anchor = [ageTags(who.age), ...rawBase, ...(who.oily ? oilyFill(rawBase) : []), face.tags].filter(Boolean).join(', ');
    const ai = [nude ? 'completely nude' : wear, sceneTags.join(', ')].filter(Boolean).join(', ');
    const built = buildPrompt({
        aiPrompt: ai, characterAnchor: anchor, intent: { level, tags: [] }, model, userText: '',
        loraTriggerText: `${scene.wear || ''}, ${scene.scene || ''}`, rawIdentity: true, male: true,
    });
    return {
        ...built,
        negative: ['(1girl:1.3), (female:1.3), woman, (breasts:1.2), makeup, lipstick', 'loli, child, aged down, toddler, kid', built.negative].join(', ').replace(/(,\s*){2,}/g, ', '),
        label,
    };
}

// ── v27-R 同框的图里他的脸入不入镜 ──
// 用户（12-20 傍晚）同意"同框时把他那套固定的脸部用词也写进去"：原来同框只写头发、肤色、体型，脸是模型现编的，
// 跟他单人照（manFace 按"名字 + 形象的种子"挑的那一套）不是一张脸。可第一人称视角、只露身体的姿势不能写脸——写了模型会硬把他的脸画进来。
// 姿势库的句子里，他的脸不入镜的都明说了（"his face is hidden behind her head""his face is out of frame""turned away"）。
const POV_RE = /(?<![a-z])(pov|pov hands|first-person view|male pov)(?![a-z])/i;
// 姿势库给男人脸不入镜的姿势都标了 faceless male（tag）
const FACELESS_RE = /(?<![a-z])(faceless male|head out of frame|glory hole)(?![a-z])/i;
// 姿势库里的说法（poses.yaml 12-20 版逐条看过）：his face is hidden… / His head is cut off by the top of the frame / shown from the neck down /
// cropped at the chest / only the back of his head / Shot from behind the man / over the man's hips / which hides his face
const HIS_FACE_OFF = /(his|the man's|the men's) (face|head|heads)[^.]{0,40}?(hidden|out of frame|outside the frame|turned away|not visible|cropped|cut off|never)|only (the man's|his|the men's) (body|bodies)|never (his|their) (face|head)s?|from his point of view|his face (is )?(pressed|buried)|(he is|his body( is)?|shown) (cut off|cropped)|cut off (by|at) the (top|chest)|from the (neck|waist) down|cropped at the chest|only the back of his head|shot from behind (the man|him)|over the man's (hips|shoulders?|back)|hides his face/i;
/**
 * 这张同框的图里他的脸会不会入镜。scene：{ scene, poseTags, caption, men }。
 * @returns {'face'|'body'|'pov'} face = 脸入镜（写那一套脸）；body = 只露身子、脸挡着或在画面外；pov = 第一人称（他是拍照的人，连头发也不写）
 */
export function manFaceShown(scene) {
    const tags = `${scene?.scene || ''}, ${scene?.poseTags || ''}`;
    if (POV_RE.test(tags) || /point of view|first-person/i.test(scene?.caption || '')) return 'pov';
    // 第 8 条（12-20 晚，用户定的）：他跟这张图的模型不是一边（东亚网友 + 欧美女角色用的欧美模型），只用不露他脸的画法
    if (scene?.manCross) return 'body';
    if ((Number(scene?.men) || 1) >= 2) return 'body';
    if (FACELESS_RE.test(tags)) return 'body';
    if (HIS_FACE_OFF.test(String(scene?.caption || ''))) return 'body';
    return 'face';
}

/**
 * 她的照片里跟她在一起的那个男人（有画图条目的：黄子豪、男网友），给读句子的模型的一句。
 * 他的鸡巴只在露骨的画面里写；衣服只在不露骨的画面里写（露骨的画面他穿没穿由姿势那句说）。
 * v27-R：shown（manFaceShown 的结果）是 face 时带上他那套固定的脸（种子 man.faceSalt，跟他单人照同一套）；
 *   body 时脸上的词都不写；pov 时头发、脸都不写。
 */
export function manWithHerSentence(man, { raceOf, explicit = false, shown = 'face', cross = false } = {}) {
    const info = raceOf(man.race);
    const asian = !!info.asian;
    const parts = manLookParts(man, { asian });
    // cross（第 8 条）：模型不听"Chinese man"这种族裔词、画出来是另一张脸，干脆不写族裔、头发、脸，只写肤色（跟他的族裔对上）、体型、手
    const race = cross ? '' : raceWordMan(info);
    const skin = cross && !parts.skin.length ? [skinOfRace(info)].filter(Boolean) : parts.skin;
    // 换成照片说法以后会撞在一起的（dark skin、dark-skinned male 都是 dark brown skin）只留一个
    const desc = [...new Set([
        ...(shown === 'pov' || cross ? [] : parts.hair), ...skin, ...parts.build, ...(shown === 'face' ? parts.face : []), ...parts.acc,
        ...(explicit ? parts.penis : []),
    ])];
    const wear = explicit ? '' : manWear(man);
    const face = shown === 'face' ? manFace(man, { asian, salt: man.faceSalt || 0, parts }) : null;
    const tail = face ? ` ${face.sentence.replace(/^His face:/, 'His face (the same face in every photo):')}`
        : shown === 'pov' ? ' The photo is taken from his point of view: only his body is in the picture, never his head or face.'
            : cross ? ' His head is out of frame: the top edge of the photo cuts across his neck, so his head and face are completely outside the picture and never visible. Her own head and face are completely inside the frame, clearly visible.'
                : ' His face is not in the picture.';
    return `An adult man is with her: ${ageLead(man.age)} ${race ? race + ' ' : ''}man${desc.length ? ` with ${desc.join(', ')}` : ''}${wear ? `, wearing ${tagList(wear).join(', ')}` : ''}${man.oily ? '; he is an ordinary, unattractive, out-of-shape man' : ''}.${tail}`;
}

// ── P2（12-20 晚）同框的图里他那一段：短而具体，让模型明白这是另一个人、是个男的 ──
// 今晚真画的图里画错人的（男人身上长了女人的胸和腿、穿着她的裤子和凉鞋、下半身画成女人）几乎都是"没在做爱、两个人都站着入镜"的画面，
// 而提示词里他只有一句"An adult man is with her"，整段全是她的长相、身材、衣服——模型拿她的东西把他补全了。
// 所以每张同框的图都给他一段：岁数、肤色、体型、平坦的男人胸膛、男人的手、他自己的一身男装（跟她身上的颜色、款式都不一样）；
// 他的头入不入镜照 manFaceShown 写死；第一人称时只写手和小臂。
const WEAR_COLOR = /(?<![a-z])(black|white|grey|gray|navy|blue|khaki|beige|camel|brown|tan|cream|olive|green|red|pink|purple|denim|jeans|leather|striped|checked)(?![a-z])/g;
/**
 * 他穿什么：卡里写了衣着的照卡里的；没写的从 WEAR_MAN 里按名字挑，跟她身上的颜色、料子撞了就往后挑一套不撞的。
 * @param {string} key 挑衣服用的钥匙（同一个人、同一张图总挑到同一套）
 */
// 同框用的男装只写一层（12-20 晚：写"牛仔外套套白 T 恤"，RETINA 三个种子都多画出一个穿白 T 恤的男人，一件衣服当成了两个人）
const WEAR_DUO = [
    ['plain black t-shirt', 'dark blue jeans'], ['white button-up shirt', 'dark trousers'], ['grey hoodie', 'black jeans'],
    ['navy polo shirt', 'khaki trousers'], ['dark green sweater', 'grey trousers'], ['plain white t-shirt', 'black trousers'],
];
const WEAR_DUO_OILY = [
    ['faded grey t-shirt stretched tight over his belly', 'baggy shorts'], ['tight striped polo shirt with a stain on the front', 'cargo shorts'],
    ['sweat-stained white tank top', 'baggy sweatpants'], ['cheap checked short-sleeve shirt half unbuttoned over his belly', 'wrinkled trousers'],
];
export function manWearAgainst(man, herWear = '', key = '') {
    const own = Object.values(man?.outfits || {})[0];
    if (own) return String(own);
    const list = man?.oily ? WEAR_DUO_OILY : WEAR_DUO;
    const hers = new Set(String(herWear || '').toLowerCase().match(WEAR_COLOR) || []);
    const start = hashStr(`${man?.name || ''}#${key}|m-wear2`) % list.length;
    for (let i = 0; i < list.length; i++) {
        const pair = list[(start + i) % list.length];
        const words = pair.join(' ').toLowerCase().match(WEAR_COLOR) || [];
        if (!words.some(w => hers.has(w))) return pair.join(', ');
    }
    return list[start].join(', ');
}

/**
 * 同框的图里"他"那一段（读句子的模型）。
 * @param {object} man 有画图条目的男人，或者男主 / 楼主这种没有长相的（base 是空的）
 * @param {object} o
 * @param {(race:string)=>{asian:boolean, phrase:string}} o.raceOf
 * @param {'face'|'body'|'pov'} o.shown manFaceShown 的结果
 * @param {boolean} o.explicit 露骨的画面（他的鸡巴才写）
 * @param {boolean} o.sex 正在做（插着、口交、乳交这类）：他光着；没在做的（摸、托、掀、搂、亲）他穿着自己的一身男装
 * @param {boolean} o.cross 第 8 条：他跟这张图的模型不是一边，不写族裔、头发、脸
 * @param {string} o.herWear 她身上的衣服（给他挑一身颜色不撞的）
 * @param {string} o.herRace 没有长相的男人：肤色跟着她这一边写
 * @param {boolean} o.headSaid 姿势句子里已经写了他的头在画面外（不再说第二遍）
 * @param {string} o.key 挑衣服的钥匙
 */
export function manDuoSentence(man, { raceOf, shown = 'body', explicit = false, sex = false, cross = false, herWear = '', herRace = '', headSaid = false, neckCut = false, key = '', close = false } = {}) {
    const hasLook = !!String(man?.base || '').trim();
    const info = raceOf(hasLook ? man.race : herRace);
    const asian = !!info.asian;
    const parts = hasLook ? manLookParts(man, { asian }) : { hair: [], face: [], skin: [], build: [], acc: [], penis: [], fat: false };
    const race = hasLook && !cross ? raceWordMan(info) : '';
    const skin = parts.skin.length ? parts.skin : [skinOfRace(info)];
    const age = hasLook ? ageLead(man.age) : 'an adult';
    if (shown === 'pov') {
        // 今晚"后仰骑乘"那张鸡巴竖在她身前像她自己长的：正在做的第一人称写明鸡巴从他自己的胯下伸过来
        return `The man is the one taking the photo, so his head and face are never in the picture; any hands, forearms, hips or penis that reach in from the edge of the frame are his: large male hands with ${[...new Set(skin)].join(', ')}.${sex ? ' His hips and thighs are at the bottom of the frame, and his penis comes from his own hips, between his thighs.' : ''}${explicit && sex && parts.penis.length ? ` His intimate details: ${parts.penis.join(', ')}.` : ''}`;
    }
    const build = parts.build.length ? parts.build : ['an average build'];
    const desc = [...new Set([...skin, ...build, ...(cross ? [] : parts.hair), ...(shown === 'face' && !cross ? parts.face : []), ...parts.acc])];
    const out = [`The only man in the picture is ${age} ${race ? race + ' ' : ''}man with ${desc.join(', ')}, a flat, broad male chest and large male hands${man?.oily ? '; he is an ordinary, unattractive, out-of-shape man' : ''}.`];
    if (sex) out.push('He is naked.');
    // close：头肩、半身的近景（接吻这类）只写上身那件——写了裤子鞋子模型会把镜头拉成全身（V 对照里"接吻画成全身"）
    else out.push(`He is fully dressed in his own men's clothes: ${tagList(close ? manWearAgainst(man, herWear, key).split(/,\s*(?=[^,]*(?:pants|jeans|trousers|shorts|sweatpants)\b)/)[0] : manWearAgainst(man, herWear, key)).join(', ')}.`);
    if (shown === 'face' && !cross) {
        const face = hasLook ? manFace(man, { asian, salt: man.faceSalt || 0, parts }) : null;
        if (face) out.push(face.sentence.replace(/^His face:/, 'His face (the same face in every photo):'));
    } else if (!headSaid || cross) out.push('He is a head taller than she is, so the top edge of the frame cuts across his neck: his head is outside the picture, while her own head and face are inside the frame.');
    // 姿势句子里已经说了"他从脖子以下入镜"的，再补一句他比她高一头（12-20 晚同种子试过：只靠姿势那句，镜头一拉近他的下巴、嘴、眼睛会露进来）
    else if (neckCut) out.push('He is a head taller than she is, which is why his head is above the top edge of the picture.');
    if (explicit && sex && parts.penis.length) out.push(`His intimate details: ${parts.penis.join(', ')}.`);
    return out.join(' ');
}

/** 族裔 → 肤色的说法（第 8 条：不写族裔词时，肤色还要跟他的族裔对上）。 */
function skinOfRace(info) {
    const p = String(info?.phrase || '');
    if (/black|african/.test(p)) return 'dark brown skin';
    if (/latina|mexican/.test(p)) return 'warm olive-tan skin';
    if (/arab|middle eastern/.test(p)) return 'light brown skin';
    if (/indian|south asian/.test(p)) return 'medium brown skin';
    if (info?.asian) return 'light warm-beige skin';
    return 'fair skin';
}

/**
 * 同上，给读 tag 的模型：他的长相 tag（不带 1boy、solo；鸡巴只在露骨的画面里带）。
 * v27-R：shown 是 face 时带上他那套脸的 tag；不是 face 时脸上的 tag 拿掉（pov 时头发也拿掉）。
 *   raceOf 给了（真人模型）就在前面带一个族裔词，欧美模型画东亚网友、亚裔模型画欧美楼主时靠它。
 */
export function manWithHerTags(man, { explicit = false, shown = 'face', raceOf = null, cross = false } = {}) {
    let raw = tagList(man.base).filter(t => !FEMALE_WORD.test(t) && (explicit || !PENIS_WORD.test(t)));
    const fill = man.oily ? oilyFill(raw) : [];
    if (shown !== 'face') raw = raw.filter(t => !FACE.test(t.replace(/hair/g, '')) || HAIR.test(t));
    if (shown === 'pov' || cross) raw = raw.filter(t => !HAIR.test(t));
    const info = raceOf ? raceOf(man.race) : (cross ? { asian: true, phrase: '' } : null);
    // cross（第 8 条）：不写族裔词，写肤色；他的头在画面外
    const race = info && !cross ? raceWordMan(info) : '';
    const skin = cross && !raw.some(t => SKIN.test(t)) ? skinOfRace(raceOf ? raceOf(man.race) : info) : '';
    const face = shown === 'face' ? manFace(man, { asian: info ? !!info.asian : !raceOf, salt: man.faceSalt || 0 }).tags : '';
    const fillKeep = fill.filter(t => (shown === 'face' || !/stubble/.test(t)) && (shown !== 'pov' && !cross || !/hair/.test(t)));
    return [...new Set([ageTags(man.age), race ? `${race.toLowerCase()} man` : '', skin, ...raw, ...fillKeep, ...String(face).split(', '), cross && shown !== 'pov' ? 'head out of frame, faceless male' : ''].filter(Boolean))].join(', ');
}

/** 画面 tag 里有没有女人（他发的照片里拍的是不是她）。 */
export function tagsHaveWoman(tags) {
    return /(?<![a-z])(1girl|2girls|3girls|multiple girls|girls?|woman|women|hetero|couple|her|breasts?|nipples?|pussy|vaginal|cleavage|pov|yuri)(?![a-z])/i.test(String(tags || ''));
}
/** 画面 tag 里有没有男人在画面里（1boy、hetero、做爱的那些）。 */
export function tagsHaveMan(tags) {
    return /(?<![a-z])(1boy|2boys|multiple boys|hetero|couple|sex|vaginal|anal|fellatio|paizuri|handjob|penis|kissing|hug|holding hands)(?![a-z])/i.test(String(tags || ''));
}

export const __test = { tagList, oilyFill, hashStr };
