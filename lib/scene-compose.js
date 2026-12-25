// 把"画谁、穿什么、画面是什么"拼成发给 ComfyUI 的正反 prompt。
// 人物长相来自卡里的画图条目，衣着和画面来自 scene-llm 那一次模型调用。
// 质量词、反向词、各模型的参数沿用 prompt-builder 的 buildPrompt。

import { buildPrompt, extractCoreAppearance, COMIC_MODELS } from './prompt-builder.js';
import { composeSentence, isSentenceModel, openEyes, eyesMayShut, defaultExpressionTags, boostExpressionTags, hasExpressionTag, faceHiddenTags, boostFaceHideTags, faceHideNegative, stripFaceTags, headOutOfFrame, dropNeedsHead } from './scene-sentence.js';
import { headwearOf } from './outfit-match.js';
import { faceOf, ANIME_FACE_TAG, ANIME_FACE_W } from './face-variety.js';
import { SENTENCE_MODELS } from './scene-sentence.js';
import { composeMan, manWithHerTags, manFaceShown } from './man-look.js';

// 卡里的人物都是成年人，画出来也必须是。
const ADULT_NEG = 'loli, child, aged down, toddler, kid';
// 这个模型偶尔会在角上画出网址水印
const MARK_NEG = '(watermark:1.5), (patreon username:1.4), (patreon logo:1.4), web address, artist name, logo';

/**
 * 按年龄分三档年龄感（条目里写了"年龄"才分；没写就照"长相"里原有的词）：
 *   33 岁以上：熟妇——成熟的脸、妆、一点法令纹
 *   23–32 岁：年轻女人
 *   18–22 岁：模型默认的年轻脸，不带妆
 */
// 12-25：33 岁以上原来一律 "makeup, lipstick, eyeshadow"，长辈画出来人人同一种紫粉眼影。现在只留 makeup，
// 口红眼影每人一种（face-variety.js 的 animeTags）。makeup 这个词不能拿掉：Nova Orange 上熟女的身材是它带出来的，
// 三样全拿掉胸小两号、人也显嫩（伊沁梅换三个种子都是这样），留它一个就回来了
export function ageLook(age) {
    if (!age) return null;
    if (age >= 33) return { pos: '(mature female:1.4), milf, aged up, (nasolabial folds:0.7), makeup', neg: 'teenage, baby face, round face' };
    if (age >= 23) return { pos: 'mature female, lipstick', neg: 'baby face' };
    return { pos: '', neg: 'makeup, lipstick, eyeshadow, mature female' };
}

// ── 真人模型 ──
export const REAL_MODELS = new Set(['asian_realism', 'lustify_v8', 'lox_realism_xl']);
/** 读 tag 的动漫模型（Nova、WAI、Unholy、Zenitt、Atomico……）：不是真人模型、也不是读句子的（MOSS 动漫读句子）。 */
export function isAnimeTagModel(model) {
    return !!model && !REAL_MODELS.has(model) && !isSentenceModel(model);
}

/**
 * 画图条目里"动漫脸"那一行（card-anchors.js）：只给读 tag 的动漫模型，等于把这几个词写在长相末尾——
 * 带权重、挡住 face-variety.js 自己配的同类（写了眼型就不配眼型，写了眉就不配眉，写了唇色就不配别的唇色）、头像按它挑表情。
 * 长相真人模型也读，真人的脸定过稿的卡不能动长相，所以另起一行。没有这一行的原样返回（同一个对象）。
 */
export function animeWho(who) {
    const extra = String(who?.animeFace || '').split(',').map(t => t.trim()).filter(Boolean);
    if (!extra.length) return who;
    const have = new Set(String(who.base || '').split(',').map(t => t.trim()));
    const add = extra.filter(t => !have.has(t));
    return add.length ? { ...who, base: [who.base, ...add].filter(Boolean).join(', ') } : who;
}

/**
 * 卡里写的族裔 → 是不是亚裔、给真人模型看的族裔词。
 * 没写族裔的按亚裔算（多数卡是中日背景）；写了但对不上的按非亚裔算、不加族裔词。
 */
export function raceInfo(race) {
    const r = String(race || '').trim();
    if (!r) return { asian: true, phrase: '' };
    const TABLE = [
        [/日本|和裔|日裔/, true, 'japanese woman'],
        [/韩|朝鲜/, true, 'korean woman'],
        [/华|中国|汉人|汉族|台湾|香港|新加坡|亚裔|东亚|越南|泰国|蒙古/, true, 'chinese woman'],
        [/爱尔兰/, false, 'irish woman, caucasian'],
        [/俄|斯拉夫|乌克兰|东欧/, false, 'russian woman, slavic'],
        [/墨西哥|拉丁|拉美|西班牙|巴西/, false, 'latina woman, mexican'],
        [/阿拉伯|中东|波斯|土耳其/, false, 'arab woman, middle eastern'],
        [/黑人|非裔|非洲/, false, 'black woman, african'],
        [/印度|南亚/, false, 'indian woman, south asian'],
        [/白人|欧|美国|英|法|德|意大利|北欧/, false, 'caucasian woman'],
    ];
    for (const [re, asian, phrase] of TABLE) if (re.test(r)) return { asian, phrase };
    return { asian: false, phrase: '' };
}

// 真人模型不认 mature female 这类画的 tag，直接写岁数管用
function realAgeLook(age) {
    if (!age) return { pos: '', neg: '' };
    // 真人模型照岁数实打实地画：写 36 岁出来是四十多岁的脸，所以熟妇写 32 岁再加 mature、milf
    if (age >= 33) return { pos: 'beautiful mature woman, milf, 32 years old, elegant makeup, lipstick', neg: 'teenage, baby face, old woman, wrinkles' };
    if (age >= 23) return { pos: 'beautiful woman, 25 years old', neg: 'baby face, old woman, wrinkles' };
    return { pos: 'beautiful adult woman, 21 years old', neg: 'heavy makeup, old woman, wrinkles' };
}

// 真人模型是拿照片学的，同一个 huge/gigantic breasts 画出来小很多，要加权；
// 插件默认加的"健身、苗条、比例匀称"那批词在真人模型上会把身材压瘦，大胸和丰满的人物去掉这批词
const REAL_BREASTS = {
    asian_realism: { 'gigantic breasts': '(gigantic breasts:1.2), (huge breasts:1.2)', 'huge breasts': '(huge breasts:1.2), large breasts' },
    lustify_v8: { 'gigantic breasts': '(gigantic breasts:1.2), huge natural breasts', 'huge breasts': '(huge breasts:1.1), large natural breasts' },
    // Absolute Realism 反过来：照卡里的词画出来是气球，降一档正好
    lox_realism_xl: { 'gigantic breasts': 'huge breasts', 'huge breasts': 'large breasts' },
};
const LUSTIFY_CLOTHED_BREASTS = { 'gigantic breasts': 'gigantic breasts, huge natural breasts, busty', 'huge breasts': 'huge breasts, busty' };
const SLIM_WORDS = /, (?:\(fit body:1\.3\)|athletic body|toned abs|\(flat stomach:1\.3\)|defined waist|slim waist|toned body|slender curves|natural breast shape|balanced proportions|aesthetic body|body harmony|fitness influencer|realistic proportions)(?=,|$)/g;
const ANTI_BIG_NEG = /, (?:oversized breasts deformity|balloon breasts|pillow breasts|distorted breasts|breast warping|bag of sand breasts|thick body|bulky body)(?=,|$)/g;
const FULL_BODY = /\b(?:huge|gigantic) breasts\b|\bvoluptuous\b|\bplump\b|\bcurvy\b|\bthick thighs\b|\bhuge ass\b/;

// ── Lox's Absolute Realism（12-19；Illustrious 系的真人模型，读 tag，挂 DMD2 加速 8 步，一张不到两秒）──
// 它不跟老的两个读 tag 的真人模型走同一套写法，四样不一样（都是同种子对照出来的，图在 画图prompt\模型对比_1219_欧美新模型）：
//   · 反向词用短的一串。buildPrompt 攒下来的那一百多个带权重的反向词，在作者的 CFG 6 上会把整张图烧成绿的
//     （拆开验过：只换反向词就好，只去正向词的权重不行）；现在挂加速是 CFG 1.6，烧不起来，但也用不着那一长串。
//   · 正向词里统一加的权重（画面词的 1.15、(solo:1.4) 这些）去掉，只留有用意的（表情、头纱、挡脸、人数）。
//   · 带颜色的词加权（发色、肤色 1.3，衣服 1.2）：挂加速以后它不大听颜色，白金发画成深金、红发画成棕红。
//   · 身材（对应读句子那条路的 slimTop）：胳膊细、腰收紧、小腹平；健身的角色换成腹肌。卡里的 broad shoulders 去掉（带着它胳膊就粗），
//     反向词里压粗胳膊粗腰。下身卡里写了宽胯粗腿的照卡里的词就够丰满，不另加。卡里写肌肉发达（muscular）的不管。
export const PLAIN_TAG_MODELS = new Set(['lox_realism_xl']);
// futanari：用户 12-19 深夜让加的（这个模型偶尔给她画出一根）
const PLAIN_NEG = 'futanari, worst quality, bad quality, worst detail, lowres, bad anatomy, bad hands, extra fingers, watermark, text, signature, censored, anime, cartoon, 3d, illustration, painting';
const PLAIN_BODY_NEG = 'thick arms, muscular arms, broad shoulders, thick waist, belly fat';
const PLAIN_SFW_NEG = 'nude, nipples, topless, pussy';
function plainBody(base) {
    const t = stripCount(base).split(',').map(x => x.trim()).filter(Boolean);
    if (t.some(x => /muscular/.test(x))) return '';
    const fit = t.some(x => /^(toned|abs|athletic|fit|toned female|athletic female)$/.test(x));
    return `slim arms, narrow waist, ${fit ? 'toned stomach, abs, obliques' : 'flat stomach'}`;
}
const COLOR_WORD = /(?<![a-z])(red|orange|blonde|silver|white|black|brown|pink|purple|blue|green|grey|gray|navy|beige|gold|yellow|tan|dark skin|pale skin)(?![a-z])/;
const KEEP_WEIGHT = new Set(['solo', '1girl', 'perfect anatomy']);
/** 统一加的权重去掉，有用意的留着；没加权的带颜色的词加权。 */
function plainWeights(positive) {
    return positive.split(',').map(x => x.trim()).filter(Boolean).map(tag => {
        const m = tag.match(/^\(([^():]+):([\d.]+)\)$/);
        if (m) return (Number(m[2]) <= 1.15 || KEEP_WEIGHT.has(m[1])) ? colorWeight(m[1]) : tag;
        return colorWeight(tag);
    }).join(', ');
}
function colorWeight(tag) {
    if (tag.includes('(') || !COLOR_WORD.test(tag)) return tag;
    return `(${tag}:${/ hair$|skin/.test(tag) ? '1.3' : '1.2'})`;
}

function baseForReal(person, model, showNude) {
    const race = raceInfo(person.race);
    const look = realAgeLook(person.age);
    // Lustify 胸的词一加权，穿着衣服的画面也容易画成露点；不露的画面不加权
    const sizes = (model === 'lustify_v8' && !showNude) ? LUSTIFY_CLOTHED_BREASTS : (REAL_BREASTS[model] || {});
    const tags = stripCount(person.base).split(',').map(t => t.trim()).filter(Boolean)
        .filter(t => !/^\(?(mature female|milf)/.test(t))
        .filter(t => !(PLAIN_TAG_MODELS.has(model) && t === 'broad shoulders' && plainBody(person.base)))
        .map(t => sizes[t] || t);
    return { base: [race.phrase, look.pos, ...tags].filter(Boolean).join(', '), neg: look.neg };
}

// ── 读 tag 的动漫模型上的肤色（12-25，同种子对照的图在 画图prompt\动漫撞脸对照_1225\拉丁裔）──
// 用户："前面几张卡里会把墨西哥裔画出黑人"，说的是两个美漫模型（Zenitt、Atomico）。卡里拉丁裔的长相写的是 tan，
// 或者 dark skin + dark-skinned female；真人那一路按族裔换过肤色（scene-sentence.js 的 SKIN_BY_RACE），这一路原样送进去：
//   · 两个美漫模型把 dark skin / dark-skinned female 画成深褐色，再配上卷发，就是非裔的样子（0.28.5 就这样，权重不是源头）；
//     换成一个不加权的 tan 以后是小麦色，不像非裔了，跟卡里写的焦糖色、蜜棕色对得上。
//     反向词里再压"很深的肤色、黑人"会过头，好几个人快画成白皮肤，不用；卷发换 wavy、加 latina、去 thick lips 都不管用，不改。
//   · Nova 这类（Illustrious、Pony 底的）本来就没画成非裔；它们不加权就不听 tan（伊娃、萨尔玛不加权画成白皮肤），
//     所以只把 dark skin 换成 tan，权重照旧 1.2。
//   · 美漫模型不加权也听肤色，0.28.6 加的 1.2 在它们上面去掉（伊沁梅这种中国人小麦色的也一样）。
// 阿拉伯裔、中国人、日本人写的 tan / dark skin 不按族裔换（没画偏）。
const SKIN_TAG = /^(?:tan|tanned|dark skin|dark-skinned female)$/;
function animeSkin(tags, person, model) {
    let out = tags;
    if (/latina|mexican/.test(raceInfo(person.race).phrase) && out.some(t => t === 'dark skin' || t === 'dark-skinned female')) {
        const at = out.findIndex(t => SKIN_TAG.test(t));
        out = out.filter(t => !SKIN_TAG.test(t));
        out.splice(at, 0, 'tan');
    }
    // 脸的词加了权重以后，没加权的小麦色皮肤就被盖过去了（伊沁梅在 Nova Orange 上画成了白皮肤，同种子对照），肤色也加一点
    if (!COMIC_MODELS.includes(model)) out = out.map(t => (SKIN_TAG.test(t) ? `(${t}:1.2)` : t));
    return out;
}

function baseWithAge(person, model) {
    const look = ageLook(person.age);
    // 卡里写的眼型、眉、唇、痣、妆加权重：不加权动漫模型不听（face-variety.js 的"读 tag 的动漫模型"）
    const tags = animeSkin(stripCount(person.base).split(',').map(t => t.trim()).filter(Boolean), person, model)
        .map(t => (ANIME_FACE_TAG.test(t) ? `(${t}:${ANIME_FACE_W})` : t));
    if (!look) return { base: tags.join(', '), neg: '' };
    // 0.28.6 以前这里有一句去掉重复的 mature female / milf，正则里混进了一个退格符，从来没生效过；
    // 动漫模型上熟女的样子一直是"两个都留着"画出来的，这回不动它（12-25）
    return { base: [look.pos, ...tags].filter(Boolean).join(', '), neg: look.neg };
}
const NUDE_RE = /(?<![a-z])(nude|topless|bottomless|nipples?|areolae?|pussy|breasts out|no bra|no panties)(?![a-z])/;

function stripCount(tags) {
    return String(tags || '').split(',').map(t => t.trim()).filter(t => t && !/^(1girl|1boy|solo)$/i.test(t)).join(', ');
}

/**
 * @param {object} scene parseSceneReply 的结果：{who, also, man, level, wear, wear2, scene}
 * @param {string} model 模型 id
 * @returns {{positive, negative, width, height, steps, cfg, sampler, scheduler, lorasApplied, label}}
 */
export function composeScene(scene, model) {
    // 画的是个男人（卡里写了"性别: 男"的、男网友）：男人单走一套，下面全是按女人写的（见 lib/man-look.js）
    if (scene?.who?.male) return composeMan(scene, model, { raceOf: raceInfo, spec: isSentenceModel(model) ? SENTENCE_MODELS[model] : null });
    // 吃句子的真人模型（MOSS-Image、Klein）另有一套写法，不走 danbooru tag 那条路
    if (isSentenceModel(model)) return composeSentence(scene, model, raceInfo);
    // 眼睛睁着（12-18 用户："皱眉可以闭眼不行"）：睡着、亲嘴、高潮以外，closed eyes 这类词拿掉，并放进反向词
    const shutOk = eyesMayShut(scene.scene);
    scene = { ...scene, scene: openEyes(scene.scene) };
    const { also, man, level } = scene;
    const explicit = level === 'explicit';
    const showNude = explicit || NUDE_RE.test(`${scene.wear}, ${scene.scene}`);

    const real = REAL_MODELS.has(model);
    // 画图条目里的"动漫脸"一行只给读 tag 的动漫模型，跟写在长相里一样（真人、读句子的模型不看它）
    const who = real ? scene.who : animeWho(scene.who);
    const aged = real ? baseForReal(who, model, showNude) : baseWithAge(who, model);
    const face = faceOf(who, { asian: !!raceInfo(who.race).asian, salt: scene.faceSalt || 0, bump: scene.faceBump || 0 });
    const plainTag = PLAIN_TAG_MODELS.has(model);
    // 动漫模型拿带权重的那一套（眼型、眉、痣、妆），读 tag 的真人模型照旧
    const anchorParts = [[aged.base, real ? face.tags : face.animeTags, face.hairTags, plainTag ? plainBody(who.base) : ''].filter(Boolean).join(', ')];
    if (showNude && who.nude) anchorParts.push(who.nude);

    const aiParts = [];
    // 头纱、面纱写明确并加权重（只写 veil 的话模型一会儿蒙嘴、一会儿披头上、一会儿不画）
    const hw = headwearOf(scene.wear);
    let veilNeg = '';
    if (hw.kind === 'head') {
        const c = hw.color ? hw.color + ' ' : '';
        // 实测（Nova Orange，12-17）：写 veil / head veil，模型多半画成罩在脸上的黑纱或蒙嘴的面罩；
        // 写成 mantilla + headscarf、把"罩脸"放进反向词，四个姿势都稳定地披在头发上、脸露着
        const l = hw.lace ? 'lace ' : '';
        aiParts.push(`(${c}${l}mantilla:1.3), (${c}${l}headscarf:1.2), ${hw.lace ? 'lace on hair' : 'cloth on hair'}, uncovered face`);
        veilNeg = '(mouth veil:1.3), (mouth mask:1.3), (veil over face:1.4), (covered face:1.3), covered eyes, face veil, mask';
    } else if (hw.kind === 'face') {
        const c = hw.color ? hw.color + ' ' : '';
        aiParts.push(`(${c}mouth veil:1.25), (${c}face veil:1.2), covered mouth, veil over lower face`);
    }
    if (hw.rest.length) aiParts.push(hw.rest.map(t => (/(?<![a-z])(hijab|headscarf|head scarf)(?![a-z])/i.test(t) ? `(${t}:1.2)` : t)).join(', '));
    // 多人的画面（0.23.0）：also2 = 第三个女人；men = 男人有几个（1 / 2 / 3 = 三个以上）
    const also2 = also ? (scene.also2 || null) : null;
    const men = man ? Math.max(1, Math.min(3, Number(scene.men) || 1)) : 0;
    for (const [w, wear] of [[also, scene.wear2], [also2, scene.wear3]]) {
        if (!w) continue;
        // 另外的女人只带最认得出的几样（发色发型眼睛肤色），带多了几个人的特征会串
        const core = extractCoreAppearance(w.base);
        const breasts = (w.base.match(/\b(?:small|medium|large|huge|gigantic) breasts\b/) || [''])[0];
        aiParts.push([core, breasts, wear].filter(Boolean).join(', '));
    }
    // 脸挡着的照片：挡脸的 tag 换成画得稳的一组，"看镜头、回头看"放进反向词，画脸画眼睛的 tag 拿掉
    const hideFace = faceHiddenTags(scene.scene);
    const headOut = hideFace && headOutOfFrame(scene.scene);
    if (scene.scene) aiParts.push(hideFace ? boostFaceHideTags(headOut ? dropNeedsHead(scene.scene) : scene.scene) : boostExpressionTags(scene.scene));
    const exprTags = defaultExpressionTags(scene);
    if (exprTags) aiParts.push(exprTags);
    // 写了不是笑的表情（或者补了默认表情）：把笑放进反向词，不然动漫模型照样给一张笑脸
    const noSmile = (exprTags || hasExpressionTag(scene.scene)) && !/(?<![a-z])(smile|smiling|grin|laughing|happy|smirk|smug)(?![a-z])/.test(String(scene.scene || '').toLowerCase());
    if (man) {
        // 有画图条目的男人（黄子豪、男网友）：他的长相 tag，鸡巴只在露骨的画面里带；男主（base 是空的）照旧
        // v27-R 他的脸入镜的带上他那套脸的 tag；真人模型带上他的族裔词（欧美模型画东亚网友时靠它）
        // 第 8 条：scene.manCross 时不写族裔词、头在画面外（index.js 的 markCrossMan 定）
        const manBase = man.base ? manWithHerTags(man, { explicit, shown: manFaceShown(scene), raceOf: real ? raceInfo : null, cross: !!scene.manCross }) : '';
        aiParts.push(manBase ? `hetero, ${manBase}` : 'hetero, faceless male');
        // v28-U8 没在露骨的画面（当面相处时搂着、抱着、亲一下）：他是穿着衣服的（不写的话真人模型把他画成光着的、顺手画出鸡巴）
        if (!explicit && !showNude) aiParts.push('clothed male');
        if (men >= 2) aiParts.push(men === 2 ? 'mmf threesome, multiple penises' : 'gangbang, group sex, multiple penises');
    }

    const built = buildPrompt({
        aiPrompt: aiParts.join(', '),
        characterAnchor: anchorParts.filter(Boolean).join(', '),
        intent: { level, tags: [] },
        model,
        userText: '',
        loraTriggerText: `${scene.wear}, ${scene.scene}`,
        rawIdentity: true,
        hasMan: !!man,
    });

    // buildPrompt 默认按"一个女人独照"加 (solo)(1girl) 和反多人词；同框有别人时换掉
    let positive = built.positive;
    let negative = plainTag
        ? [level === 'sfw' ? PLAIN_SFW_NEG : '', plainBody(who.base) ? PLAIN_BODY_NEG : '', PLAIN_NEG].filter(Boolean).join(', ')
        : built.negative;
    if (also || man) {
        const girls = also2 ? '(3girls:1.3)' : also ? '(2girls:1.3)' : '(1girl:1.2)';
        const boys = men >= 3 ? ', (multiple boys:1.2)' : men === 2 ? ', (2boys:1.2)' : men === 1 ? ', (1boy:1.1)' : '';
        const count = `${girls}${boys}`;
        positive = positive.replace('(solo:1.4), (1girl:1.4)', count);
    }
    if (also) {
        negative = negative
            .replace('(multiple girls:1.5), ', '')
            .replace('(multiple characters:1.5), ', '')
            .replace(/(?<=, )(?:2girls|3girls|twins|duplicate|two side by side), /g, '');
    }
    if (men >= 2) negative = negative.replace('(multiple characters:1.5), ', '');
    if (real && (plainTag || FULL_BODY.test(who.base))) {
        positive = positive.replace(SLIM_WORDS, '');
        negative = negative.replace(ANTI_BIG_NEG, '');
    }
    negative = [ADULT_NEG, MARK_NEG, aged.neg, veilNeg, noSmile ? '(smile:1.3), grin, happy' : '', !shutOk && !hideFace ? '(closed eyes:1.2)' : '', hideFace ? `(looking at viewer:1.4), (looking back:1.4), eye contact, (visible face:1.2), face focus, ${faceHideNegative(scene.scene)}` : '', negative].filter(Boolean).join(', ');

    if (hideFace) positive = stripFaceTags(positive);
    if (plainTag) positive = plainWeights(positive);
    // 对镜自拍：默认反向词里防镜像的那几个要拿掉，不然画不出镜子
    if (/(?<![a-z])(mirror selfie|mirror)(?![a-z])/.test(String(scene.scene || '').toLowerCase())) {
        negative = negative.replace(/\((?:mirror|reflection|full-length mirror|mirror image):[\d.]+\),\s*/g, '');
    }
    const label = [who.name, also?.name, also2?.name, man ? (men >= 2 ? `${men === 2 ? '两个' : '几个'}男人` : man.user ? '男主' : man.name) : ''].filter(Boolean).join('、');
    // 姿势库标了横幅的姿势（两个人横着躺、趴、弯腰），读 tag 的动漫模型也用横幅
    const wide = scene.canvas === 'landscape' && built.height > built.width;
    return { ...built, ...(wide ? { width: built.height, height: built.width } : {}), positive, negative, label };
}
