import { headwearOf } from './outfit-match.js';
import { faceOf, plainFace } from './face-variety.js';

// 吃句子的真人模型（MOSS-Image 系、FLUX.2 Klein 系）用的 prompt：
// 这类模型的文字编码器是语言模型，读的是英文描述，不认 danbooru 的加权括号和质量词，
// 所以不走 prompt-builder，这里把"人物条目里的 tag + 这一楼的画面"写成一段英文。
//
// 人物条目还是原来那一份 tag（长相、衣着、裸体），不用另写一套；
// 画面优先用 scene-llm 回的 caption（英文句子），没有就退回它的 tag。

/**
 * 各模型的出图参数。
 *   lead      作者要求放在最前面的触发词
 *   negative  false = CFG 是 1，反向词不起作用，不发
 *   mature / young  熟妇档、青春档写给模型的岁数。各模型照岁数画出来的老嫩不一样，实测调的：
 *             Jade 和 GonzaLomo 偏嫩（写 38 出来像三十出头），Lust 偏老（写 38 出来像四十五）；
 *             Jade 的年轻脸偏娃娃脸，青春档写 24。
 */
// 欧美照片模型胸围的用词提一档，原因和试过的写法见下面 BUST_LEAD 上头的说明
const WEST_BUST = { 'large breasts': 'very large full breasts', 'huge breasts': 'huge heavy breasts', 'gigantic breasts': 'gigantic heavy breasts' };
export const SENTENCE_MODELS = {
    // Jade 不带作者的触发词 jadestyle（12-19）：带着它，所有人都是同一张甜笑的年轻脸，脸怎么写都不听（见 lib/face-variety.js 开头）。
    // 岁数：带触发词时写 38 画出来像三十出头；不带以后写 38 像四十多，同种子比过，写 34 是三十五上下的熟妇脸。
    jade_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 34, young: 24 },
    gonzalomo_moss: { lead: '', width: 896, height: 1280, steps: 7, cfg: 1.0, sampler: 'dpmpp_2m', scheduler: 'simple', negative: false, mature: 38, young: 22, bust: WEST_BUST },
    lust_klein: { lead: '', width: 896, height: 1216, steps: 20, cfg: 4.0, sampler: 'euler', scheduler: 'simple', negative: true, mature: 32, young: 22, bust: WEST_BUST, bustLead: true },
    // 0.21.0 四个 MOSS 模型。岁数：Moody、PaxSinica 照 Jade 的写；Realistic Blend 的脸偏熟（写 38 画出来像四十五），照 Lust 的写。
    // 胸围这几个照卡里的词画就够大，不用提一档。画幅、步数为什么不一样见 workflows.js 里的说明。
    moody_moss: { lead: '', width: 1024, height: 1344, steps: 8, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 24 },
    paxsinica_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 24 },
    realblend_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 32, young: 22 },
    // 动漫模型：12-18 起跟别的 MOSS 模型一样挂加速 LoRA、CFG 1、4 步（原因见 workflows.js），反向词不起作用、不发。
    // 要是改回不挂 LoRA 的跑法（8 步 CFG 3.5），反向词要用画的那一套（negText），不用照片那一套（里面有 cartoon、illustration）。
    clmd_anime_moss: { lead: '', width: 896, height: 1216, steps: 4, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 24,
        negText: 'worst quality, low quality, blurry, lowres, bad anatomy, deformed hands, extra fingers, watermark, text, speech bubble, jpeg artifacts, child, loli' },
};
const SFW_NEG = 'nipples, nipple outline, see-through clothes, braless, nude';

export function isSentenceModel(model) {
    return Object.prototype.hasOwnProperty.call(SENTENCE_MODELS, model);
}

// danbooru 的行话换成照片模型看得懂的说法；值是 '' 的直接不要
const RENAME = {
    'mature female': '', 'milf': '', 'dark-skinned female': '', 'aged up': '',
    'tall female': 'tall',
    'tsurime': 'upturned eyes', 'tareme': 'soft downturned eyes', 'jitome': 'half-lidded eyes',
    'sidelocks': 'loose side locks', 'ahoge': 'a stray lock of hair on top', 'hime cut': 'straight blunt bangs with cheek-length side locks',
    'hair over shoulder': 'hair draped over one shoulder', 'hair behind ear': 'hair tucked behind one ear',
    'tan': 'tanned skin', 'dark skin': 'dark brown skin',
    'small breasts': 'small breasts', 'medium breasts': 'medium-sized breasts', 'large breasts': 'large full breasts',
    'huge breasts': 'very large heavy breasts', 'gigantic breasts': 'enormous heavy breasts',
    'perky breasts': 'firm high-set breasts', 'sagging breasts': 'heavy breasts that hang naturally',
    'toned': 'toned body', 'abs': 'visible abs', 'voluptuous': 'voluptuous figure', 'curvy': 'curvy figure',
    'skinny': 'slim build', 'plump': 'soft full figure', 'huge ass': 'big round buttocks', 'small ass': 'small buttocks',
    'fat mons': 'full mons', 'female pubic hair': 'pubic hair', 'excessive pubic hair': 'thick pubic hair', 'hairless pussy': 'shaved hairless vulva',
};
const HAIR = /hair|ponytail|twintails|braid|bangs|\bbun\b|locks|bob cut|hime cut/;
const FACE = /eye|eyebrow|eyelash|lips|mole|freckle|makeup|lipstick|glasses|face|nose|cheek/;
const SKIN = /skin|tan\b|tanned/;

function tagList(tags) {
    return String(tags || '').split(',').map(t => t.trim().replace(/^\(+|\)+$/g, '').replace(/:[\d.]+$/, ''))
        .filter(t => t && !/^(1girl|1boy|solo)$/i.test(t));
}

function plain(tags) {
    return tagList(tags).map(t => (t in RENAME ? RENAME[t] : t)).filter(Boolean);
}

/** 长相 tag 分成 头发 / 脸 / 皮肤 / 身材 四组，各写一句。 */
// 欧美的照片模型同一个词画出来的胸比卡里写的小一截（12-17 用户："欧美真人的怎么感觉胸还是比较小"），用词提一档（配置里的 bust）。
// 只换"Her figure:"那串词里的那一项，别的写法都试过、不能用：
//   · 单独写一句（"Her breasts are very large: …"）或者加 "deep cleavage"、挪到那串词最前面——GonzaLomo 在内衣自拍的画面里
//     整张不听提示词，五个种子全画成不相干的人（它的文本编码器是个语言模型，胸写得重了就乱）；抽形象那种穿戴整齐的画面倒没事。
//   · LUST Klein 换词不够，还要在开头那句点一下、负面词里压小胸（配置里的 bustLead），它用的是另一个编码器，三种画面都稳。
const BUST_LEAD = {
    'huge breasts': { lead: 'busty ', tail: ' with very large breasts' },
    'gigantic breasts': { lead: 'very busty ', tail: ' with huge breasts' },
};
function bustOf(base) {
    const tags = tagList(base);
    return BUST_LEAD[tags.includes('gigantic breasts') ? 'gigantic breasts' : tags.includes('huge breasts') ? 'huge breasts' : ''] || null;
}

function lookSentences(base, skinMap = {}, noFace = false, noHair = false) {
    const hair = [], face = [], skin = [], body = [];
    for (const t of tagList(base).map(x => skinMap[x] || (x in RENAME ? RENAME[x] : x)).filter(Boolean)) {
        if (HAIR.test(t)) hair.push(t);
        else if (SKIN.test(t)) skin.push(t);
        else if (FACE.test(t)) face.push(t);
        else body.push(t);
    }
    const out = [];
    const head = [...(noHair ? [] : hair), ...(noFace ? [] : face), ...skin];
    if (head.length) out.push(`She has ${head.join(', ')}.`);
    if (body.length) out.push(`Her figure: ${body.join(', ')}.`);
    return out.join(' ');
}

// 卡里写 dark skin / tan 的人，照片模型照字面画会偏深：拉丁裔画成非裔。按族裔换成该有的肤色。
const SKIN_BY_RACE = [
    [/latina|mexican/, { 'dark skin': 'light golden-tan skin', 'tan': 'light golden-tan skin' }],
    [/arab|middle eastern/, { 'dark skin': 'olive skin', 'tan': 'light olive skin' }],
    [/indian|south asian/, { 'dark skin': 'brown skin' }],
    [/black|african/, { 'dark skin': 'dark brown skin' }],
];
function skinRename(info) {
    const p = String(info?.phrase || '');
    for (const [re, map] of SKIN_BY_RACE) if (re.test(p)) return map;
    return { 'dark skin': 'tanned skin' };
}

// 卡里"长相"那一串里，照片模型照字面画会画偏的几样，按人换个说法（只管长相，不管画面里的表情词）：
//   · 亚裔的人头发是红、金、粉这类颜色：不说明是染的，模型会连人种一起换（12-19 顾晚晴红头发，画出来是欧美人的脸）；
//   · half-closed eyes（半垂着眼）是她的长相：头像里会画成眯着、快闭上（用户："皱眉可以闭眼不行"）。
const DYED = ['red', 'dark red', 'auburn', 'brown', 'light brown', 'blonde', 'platinum blonde', 'pink', 'blue', 'light blue', 'aqua', 'purple', 'green', 'silver', 'white', 'grey', 'gray', 'orange'];
function baseRename(info) {
    const map = { 'half-closed eyes': 'heavy-lidded eyes that are open' };
    if (info?.asian) {
        for (const c of DYED) map[`${c} hair`] = `dyed ${c} hair`;
        // 晒黑的皮肤也一样：只写 tanned skin，Jade 会画成拉丁裔的脸（12-19 顾蜜儿）
        for (const t of ['tan', 'tanned', 'tanned skin', 'dark skin']) map[t] = 'lightly tanned East Asian skin';
    }
    return map;
}

function raceWord(info) {
    if (/mexican/.test(String(info?.phrase || ''))) return 'Mexican';
    const first = String(info?.phrase || '').split(',')[0].replace(/\s*woman$/, '').trim();
    if (first) return first.charAt(0).toUpperCase() + first.slice(1);
    return info?.asian ? 'East Asian' : '';
}

// 胸露出来的照片：正着写一句胸是什么样。
// 12-18 晚用户先说"胸部不够自然，像是隆胸后的硅胶胸"：照片模型拿到 large full breasts 这类词，画的是两个又圆又硬、
// 挤在一起的球，仰躺着也立着不动。头一版写了"往下坠、沉、摊开"，同种子对照是自然了，用户看了说
// "奶子应该画的挺拔一点，不是下垂严重的"。所以定成：自然、饱满、位置高、挺，形状是水滴形（上面一道缓坡），
// 两只之间留一点缝，不写"下垂""沉""挂"这类词；仰躺的只说"略微往两边松开"。
// 被手抓着、夹着鸡巴的不写（形状本来就被挤着）。句子里不提"假胸""硅胶"这类词，提了模型反倒往那边画。
export function naturalBust(base, sceneTags, { off = false } = {}) {
    if (off) return '';
    const t = tagList(base);
    const s = String(sceneTags || '').toLowerCase();
    if (/(?<![a-z])(paizuri|breasts squeezed together|breasts squeezed|breast grab|grabbing another's breast|grabbing own breast|breast sucking|breast lift|nipple pull)(?![a-z])/.test(s)) return '';
    if (/(?<![a-z])(from behind|facing away)(?![a-z])/.test(s) && !/(?<![a-z])(looking back|mirror)(?![a-z])/.test(s)) return '';
    if (t.includes('sagging breasts')) return '';          // 卡里写明下垂的照卡里的
    if (t.includes('flat chest') || t.includes('small breasts')) return 'Her breasts are natural, small and perky with a gentle slope.';
    if (/(?<![a-z])(on back|missionary|mating press|legs on shoulders)(?![a-z])/.test(s) && !/(?<![a-z])(girl on top|cowgirl position)(?![a-z])/.test(s))
        return 'Her breasts are natural, full and firm: as she lies on her back they keep their rounded shape and ease only slightly apart, with the soft give of real flesh.';
    if (/(?<![a-z])(all fours|doggystyle|bent over|leaning forward|top-down bottom-up|on stomach)(?![a-z])/.test(s))
        return 'Her breasts are natural, full and firm, keeping their shape as she leans forward.';
    return 'Her breasts are natural, full and perky: they sit high on her chest in a firm teardrop shape with a soft slope on top, a little apart from each other, with the soft give of real flesh.';
}

// 写岁数要正着写清楚是成年人；三档跟动漫那边的 熟妇 / 年轻女人 / 青春 对应
function ageWords(age, spec) {
    if (!age) return { lead: 'a beautiful adult', tail: '' };
    if (age >= 33) return { lead: 'a beautiful, elegant', tail: `, a ${spec.mature}-year-old mature woman with a mature womanly face, fine lines at the corners of her eyes, defined cheekbones and tasteful makeup` };
    // 12-18 试过把这一档改成"a grown woman … with a grown-up adult face"和"a 26-year-old woman with a grown woman's face: defined cheekbones…"，
    // 同种子对照，Jade 画出来的脸看不出差别（二十几岁的人脸偏小是模型的习惯，不在这半句上），两样都撤了。
    if (age >= 23) return { lead: 'a beautiful', tail: ', a young woman in her late twenties' };
    return { lead: 'a beautiful', tail: `, a ${spec.young}-year-old adult woman with a grown-up face and light natural makeup` };
}

// 露出来的才写私处细节：上身露了写奶头那几样，下身露了写阴部那几样。
// "隔着衣服顶出形状"（nipple outline）、"露一点乳晕边"不算露出，写了细节模型会直接把整个奶子画出来。
const NOT_EXPOSED = /nipple outline|covered nipples|nipple bulge|areola slip|pokies/g;
const UPPER_RE = /(?<![a-z])(nude|topless|nipples?|breasts out|no bra)(?![a-z])/;
const LOWER_RE = /(?<![a-z])(nude|bottomless|pussy|no panties|vaginal|anal|cameltoe)(?![a-z])/;
const UPPER_TAG = /nipple|areola|breast/;

// 表情。danbooru 的表情 tag → 照片模型看得懂的一句。排前面的先认，最多拼三样。
// 12-17 用户："表情怎么都是笑容，要根据不同情景下有不同表情，比如说嫌弃，啊黑颜等等"。
const EXPRESSIONS = [
    [/(?<![a-z])(ahegao|rolling eyes|rolled eyes|fucked silly|cross-eyed)(?![a-z])/, 'an ahegao face: her eyes rolled upward, her mouth hanging wide open with her tongue out, drool on her chin, her cheeks flushed deep red'],
    [/(?<![a-z])(orgasm|climax|trembling|female orgasm)(?![a-z])/, 'the moment of orgasm: eyes squeezed shut, mouth open in a cry, brows drawn tight, face flushed'],
    [/(?<![a-z])(empty eyes|mind break|dazed|vacant|blank stare|unconscious)(?![a-z])/, 'a dazed, vacant stare with her mouth slack'],
    [/(?<![a-z])(disgust|disgusted|contempt|scowl|sneer|looking down on|shaded face)(?![a-z])/, 'a look of open disgust: brows knitted, eyes narrowed, upper lip curled, looking at the camera with contempt, mouth closed'],
    [/(?<![a-z])(angry|anger|glaring|glare|furious)(?![a-z])/, 'an angry glare, brows low and jaw set, mouth closed'],
    [/(?<![a-z])(annoyed|irritated|frown|frowning|impatient|tsundere)(?![a-z])/, 'an annoyed frown, brows drawn together and lips pressed flat'],
    [/(?<![a-z])(crying|tears|teary|tearing up|sobbing|streaming tears)(?![a-z])/, 'crying, tears running down her cheeks'],
    [/(?<![a-z])(embarrassed|shy|flustered|ashamed|humiliated)(?![a-z])/, 'an embarrassed, flustered look: cheeks burning red, eyes turned away from the camera, lips pressed together'],
    [/(?<![a-z])(scared|fear|afraid|nervous|worried|uneasy)(?![a-z])/, 'a nervous, uneasy look'],
    [/(?<![a-z])(surprised|shocked|wide-eyed|startled)(?![a-z])/, 'a startled look, eyes wide and mouth slightly open'],
    [/(?<![a-z])(expressionless|emotionless|cold|deadpan|bored|indifferent)(?![a-z])/, 'a cold, expressionless face, mouth closed and eyes flat'],
    [/(?<![a-z])(pout|pouting|sulking)(?![a-z])/, 'a sulky pout'],
    [/(?<![a-z])(smug|smirk|smirking|naughty face|evil smile)(?![a-z])/, 'a smug smirk, one corner of her mouth raised and her chin lifted'],
    [/(?<![a-z])(biting lip|lip biting|biting own lip|clenched teeth|gritted teeth|enduring|holding back)(?![a-z])/, 'biting her lower lip with her brows drawn, holding back a moan'],
    [/(?<![a-z])(moaning|moan|screaming|panting|heavy breathing)(?![a-z])/, 'her mouth open in a moan'],
    [/(?<![a-z])(half-closed eyes|bedroom eyes|lustful|seductive|aroused|in heat|naughty)(?![a-z])/, 'her eyes open but heavy-lidded, lips slightly parted'],
    [/(?<![a-z])(sleepy|drowsy|tired|exhausted)(?![a-z])/, 'a tired, drowsy face'],
    [/(?<![a-z])(drunk|tipsy)(?![a-z])/, 'a tipsy, flushed face with unfocused eyes'],
    [/(?<![a-z])(serious|stern|focused|determined)(?![a-z])/, 'a serious, focused face, mouth closed'],
    // 前面要挡住连字符：half-closed eyes（半垂着眼）原来也被这条认成"闭眼"，12-18 那张皱眉闭眼的自拍就是这么来的
    [/(?<![a-z-])(closed eyes|eyes closed)(?![a-z])/, 'her eyes closed'],
    [/(?<![a-z])(laughing|grin|grinning|happy|:d)(?![a-z])/, 'a bright laugh'],
    [/(?<![a-z])(seductive smile|teasing smile|playful)(?![a-z])/, 'a teasing little smile'],
    [/(?<![a-z])(smile|smiling|light smile|soft smile|gentle smile)(?![a-z])/, 'a soft smile'],
    [/(?<![a-z])(blush|blushing|flushed)(?![a-z])/, 'flushed cheeks'],
];
// ── 眼睛睁着 ──
// 12-18 用户看了一张皱着眉、闭着眼的自拍："皱眉可以闭眼不行"。
// 源头：表情表里认 closed eyes 的那条把 half-closed eyes 也认了进去，提示词里多出一句"her eyes closed"（那条已改）。
// 另外定下：睡着、亲嘴、高潮那一下、蒙着眼以外，眼睛一律睁着——写了 closed eyes 的拿掉；
// 皱眉、生气、害羞旁边的 half-closed eyes 也拿掉（"眉头皱着 + 眼皮耷着"模型容易画成闭眼）。
const EYES_SHUT_OK = /(?<![a-z])(sleeping|asleep|kiss|kissing|french kiss|orgasm|climax|unconscious|passed out|blindfold|ahegao)(?![a-z])/;
const SHUT_TAG = /^(closed eyes|eyes closed|eyes shut|squeezing eyes shut|squinting|wince|wincing)$/;
const LIDDED_TAG = /^(half-closed eyes|narrowed eyes|jitome)$/;
const FROWN_RE = /(?<![a-z])(annoyed|irritated|frown|frowning|impatient|tsundere|angry|anger|glaring|glare|disgust|disgusted|contempt|scowl|embarrassed|shy|flustered|pout|pouting|serious|stern|expressionless|cold|crying|tears|biting lip)(?![a-z])/;
/** 这张图允许闭眼吗（睡着、亲嘴、高潮、蒙眼）。 */
export function eyesMayShut(tags) {
    return EYES_SHUT_OK.test(String(tags || '').toLowerCase());
}
/**
 * 画面词里让眼睛闭上的拿掉。
 * @param {boolean} [sentence] 吃句子的真人模型：皱眉、生气、害羞这类表情旁边的 half-closed eyes 也拿掉（这两样拼在一起会画成闭眼）
 */
export function openEyes(tags, { sentence = false } = {}) {
    const low = String(tags || '').toLowerCase();
    if (EYES_SHUT_OK.test(low)) return String(tags || '');
    const frown = sentence && FROWN_RE.test(low);
    return String(tags || '').split(',').map(t => t.trim()).filter(Boolean).filter((t) => {
        const plainTag = t.replace(/^\(+|\)+$/g, '').replace(/:\s*[\d.]+$/, '').trim().toLowerCase();
        return !SHUT_TAG.test(plainTag) && !(frown && LIDDED_TAG.test(plainTag));
    }).join(', ');
}

// ── 脸挡着的照片 ──
// 画面 tag 里写了怎么挡脸 → 一句英文，放在整段最前面。排前面的先认。
const FACE_HIDES = [
    [/(?<![a-z])(penis over eyes|penis on face)(?![a-z])/, "The man's erect penis rests across her face, covering her eyes and the bridge of her nose.", '(penis over eyes:1.35), (penis on face:1.2), covered eyes', ''],
    [/(?<![a-z])(covering another's eyes|hand over another's eyes)(?![a-z])/, "The man's hand is spread over her eyes and forehead, hiding the upper half of her face.", "(covering another's eyes:1.35), (hand over another's eyes:1.35), covered eyes", ''],
    [/(?<![a-z])(arm over eyes|covering own eyes)(?![a-z])/, 'Her own forearm lies across her eyes, hiding the upper half of her face; only her mouth and chin show.', '(arm over eyes:1.35), (covering own eyes:1.35), covered eyes', '(peeking through fingers:1.3), peeking, (one eye covered:1.2)'],
    [/(?<![a-z])(hands on own face|covering face with both hands)(?![a-z])/, 'Both of her hands are pressed over her face and cover it completely.', '(covering own eyes:1.4), (hands on own face:1.2), (arm over eyes:1.15), covered eyes', '(peeking through fingers:1.3), peeking, (one eye covered:1.2)'],
    [/(?<![a-z])(phone covering face)(?![a-z])/, 'She holds the smartphone up directly in front of her face at eye level: the back of the phone completely hides her eyes, nose and mouth, and only her hair shows around it.', '(phone covering face:1.4), (covering face:1.3), covered eyes, covered face, (head out of frame:1.1)', '(peeking through fingers:1.3), peeking, (one eye covered:1.2)'],
    [/(?<![a-z])(covering face|covering own face|hand over face)(?![a-z])/, 'One of her hands is pressed flat over her face, covering her eyes and nose, so her face cannot be recognized.', '(covering own eyes:1.4), (arm over eyes:1.25), (covering face:1.15), covered eyes', '(peeking through fingers:1.3), peeking, (one eye covered:1.2)'],
    [/(?<![a-z])(face in pillow|face down)(?![a-z])/, 'Her face is pressed down into the pillow and completely hidden; only her hair and the back of her head are visible.', '(facing away:1.4), (head out of frame:1.15), face in pillow', '(profile:1.2), looking to the side, head turned'],
    [/(?<![a-z])(hair over face)(?![a-z])/, 'Her loose hair has fallen forward over her face and hides it completely.', '(hair over eyes:1.4), (hair over face:1.3), covered eyes', ''],
    [/(?<![a-z])(head out of frame|faceless female|faceless(?! male))(?![a-z])/, 'The photo is framed from the neck down: the top edge of the picture cuts across her neck, so her head and her face are outside the frame.', '(head out of frame:1.4)', ''],
    [/(?<![a-z])(facing away)(?![a-z])/, 'The camera is behind her: her back is toward the lens the whole time, and only the back of her head is visible, never her face.', '(facing away:1.4)', '(profile:1.2), looking to the side, head turned'],
];
// 12-18 晚用户："出现头发完全挡住正脸情况看起来就像是头反着的一样"。
// 源头：身子正对着镜头的姿势（正常位、女上位、自拍、张腿）配上了"背对镜头 / 脸埋着 / 头发盖住脸"这种挡法，
// 模型两头都照办，就画成正面的身子上一个后脑勺。这种对不上的组合改成照常画脸、出图以后打黑条。
const AWAY_HIDE = /^(facing away|face in pillow|face down)$/;
const FRONT_POSE = /(?<![a-z])(missionary|mating press|on back|cowgirl position|facing viewer|looking at viewer|selfie|paizuri|fellatio|from front|straight-on|m legs|spread pussy|breasts out|legs on shoulders)(?![a-z])/;
const BACK_POSE = /(?<![a-z])(from behind|reverse cowgirl position|doggystyle|sex from behind|on stomach|prone bone|top-down bottom-up|bent over|all fours|back focus|ass focus|spooning|looking back|against glass)(?![a-z])/;
/**
 * 挡脸的办法跟姿势对不上的，改成黑条。
 * @returns {{tags:string, bar:boolean}} bar = 这张图改用黑条挡（调用方出图以后画）
 */
export function fixFaceHide(tags) {
    const low = String(tags || '').toLowerCase();
    let list = String(tags || '').split(',').map(t => t.trim()).filter(Boolean);
    let bar = false;
    if (list.some(t => /^hair over face$/i.test(t))) { list = list.filter(t => !/^hair over face$/i.test(t)); bar = true; }
    if (list.some(t => AWAY_HIDE.test(t.toLowerCase())) && FRONT_POSE.test(low) && !BACK_POSE.test(low)) {
        list = list.filter(t => !AWAY_HIDE.test(t.toLowerCase()));
        bar = true;
    }
    return { tags: list.join(', '), bar };
}
/** 这张图的脸是用手、小臂、鸡巴挡的（不是背对、不是头在画面外）。 */
const HAND_HIDE = /(?<![a-z])(penis over eyes|penis on face|covering another's eyes|hand over another's eyes|arm over eyes|covering own eyes|hands on own face|covering face with both hands|phone covering face|covering face|covering own face|hand over face)(?![a-z])/;
export function handHidden(tags) {
    return HAND_HIDE.test(String(tags || '').toLowerCase());
}
// 黑条遮眼：这几个 tag 不进提示词（让模型画黑条画不稳，三个模型都试过），出图以后在 ComfyUI 里认脸、把黑条画上去。
// 所以这种照片照常画脸、画表情，不用手和别的东西挡。
const EYE_BAR = /(?<![a-z])(bar censor|censored eyes|eye bar|black bar over eyes)(?![a-z])/;
export function wantsEyeBar(tags) {
    return EYE_BAR.test(String(tags || '').toLowerCase());
}
export function dropEyeBarTags(tags) {
    return String(tags || '').split(',').map(t => t.trim()).filter(t => t && !EYE_BAR.test(t.toLowerCase())).join(', ');
}
const FACE_HIDDEN = new RegExp(FACE_HIDES.map(([re]) => re.source).join('|'));

// 头在画面外的照片：要拍全身、要拍头的词跟它打架，拿掉
const HEAD_OUT = /(?<![a-z])(head out of frame|faceless female|faceless(?! male))(?![a-z])/;
const NEEDS_HEAD = /(?<![a-z])(full body|full-body|whole body|head to toe|portrait|face focus|close-up)(?![a-z])/i;
export function headOutOfFrame(tags) {
    return HEAD_OUT.test(String(tags || '').toLowerCase());
}
/** 一串 tag 或一段句子里，把要拍全身、要拍头的词去掉。 */
export function dropNeedsHead(text) {
    return String(text || '')
        .split(/,\s*/).filter(t => !NEEDS_HEAD.test(t) || t.length > 40).join(', ')
        .replace(/\b(?:full[- ]body|whole[- ]body|head[- ]to[- ]toe)\b\s*/gi, '');
}

/** 这张图脸怎么挡的那一句；没挡返回 ''。 */
export function faceHideSentence(tags) {
    const t = String(tags || '').toLowerCase();
    const hit = FACE_HIDES.find(([re]) => re.test(t));
    return hit ? hit[1] : '';
}

// 姿势的句子里说视线、说脸的分句：脸挡着的照片里要去掉（"她回头看镜头"跟"脸埋在枕头里"打架，模型会照前一句画）
const GAZE_RE = /\b(looks?|looking|gaze|gazes|glanc\w*|eye contact|her eyes|her face|her head turned|turns her head|smil\w*|expression|the camera|the viewer|the lens)\b/i;
// 说怎么挡脸的分句（"her right forearm lies across her eyes"）里也有 her eyes / her face，这种要留着
const COVER_CLAUSE = /\b(across her (eyes|face)|over her (own )?(eyes|face)|cover\w*|hid\w*|hides)\b/i;
export function stripGaze(caption) {
    return String(caption || '').split(/(?<=[.!?])\s+/).map((sent) => {
        if (!GAZE_RE.test(sent)) return sent;
        if (COVER_CLAUSE.test(sent) && !/\b(looks?|looking|smil\w*|the viewer|the lens)\b/i.test(sent)) return sent;
        if (/^(shot|first-person|side-view|full-body|medium|close|low|a mirror|a selfie)/i.test(sent) && !/\b(looks?|looking|her eyes|her face|smil\w*)\b/i.test(sent)) return sent;   // 讲镜头位置的那句留着
        const kept = sent.replace(/[.!?]$/, '').split(/,\s*(?:and\s+)?|;\s*|\s+and\s+(?=she\b|her\b)/).filter(c => c && (!GAZE_RE.test(c) || COVER_CLAUSE.test(c)));
        if (!kept.length) return '';
        const out = kept.join(', ');
        return out.charAt(0).toUpperCase() + out.slice(1) + '.';
    }).filter(Boolean).join(' ');
}

/**
 * 这张图她的表情写成一句；没什么可写的返回 ''。
 * 画面里写了表情 tag 的照 tag；没写的按情景：正在跟男人做的不对着镜头笑，她一个人露出的是勾人的脸，日常的不管。
 */
// 含着鸡巴的照片：嘴占着，表情写在眉眼上（"嘴闭着""张着嘴叫"跟含着打架）
const ORAL_RE = /(?<![a-z])(fellatio|licking penis|deepthroat|irrumatio)(?![a-z])/;
const ORAL_EXPRS = [
    [/(?<![a-z])(ahegao|rolling eyes|fucked silly)(?![a-z])/, 'her eyes rolled upward, tears on her cheeks and saliva running from the corners of her stretched lips'],
    [/(?<![a-z])(disgust|disgusted|annoyed|frown|angry|glaring|contempt)(?![a-z])/, 'her brows knitted and her eyes glaring up at the camera with open disgust while her mouth is full'],
    [/(?<![a-z])(crying|tears|teary)(?![a-z])/, 'tears welling in her half-closed eyes, her cheeks flushed'],
    [/(?<![a-z])(empty eyes|dazed)(?![a-z])/, 'a dazed, unfocused stare'],
    [/(?<![a-z])(embarrassed|shy)(?![a-z])/, 'her cheeks burning red, her eyes turned away from the camera'],
];
// 眼睛被手、小臂、鸡巴挡着的照片：只写看得见的嘴
const EYES_COVERED = /(?<![a-z])(penis over eyes|penis on face|covering another's eyes|hand over another's eyes|arm over eyes|covering own eyes)(?![a-z])/;
const MOUTH_ONLY = [
    [/(?<![a-z])(ahegao|fucked silly|tongue out)(?![a-z])/, 'her mouth hangs wide open with her tongue stuck far out and drool running down her chin'],
    [/(?<![a-z])(orgasm|climax|female orgasm)(?![a-z])/, 'her mouth is wide open in a cry and her head is thrown back'],
    [/(?<![a-z])(disgust|disgusted|annoyed|frown|angry|glaring)(?![a-z])/, 'her lips are pressed into a thin tight line with the corners turned down'],
    [/(?<![a-z])(biting lip|clenched teeth|enduring)(?![a-z])/, 'she bites her lower lip hard'],
    [/(?<![a-z])(moaning|moan|panting|open mouth)(?![a-z])/, 'her mouth is open in a moan and her cheeks are flushed'],
    [/(?<![a-z])(empty eyes|dazed|drooling)(?![a-z])/, 'her mouth hangs slack with drool at the corner'],
];

export function expressionSentence(scene) {
    const tags = String(scene?.scene || '').toLowerCase();
    const oral = ORAL_RE.test(tags);
    if (FACE_HIDDEN.test(tags)) {
        if (!EYES_COVERED.test(tags) || oral || /(?<![a-z])(covering face|hands on own face|hand over face)(?![a-z])/.test(tags)) return '';
        const hit = MOUTH_ONLY.find(([re]) => re.test(tags));
        if (hit) return `Below what covers her eyes, ${hit[1]}.`;
        return scene?.level === 'explicit' && scene?.man ? 'Below what covers her eyes, her lips are parted in a moan and her cheeks are flushed.' : '';
    }
    if (oral) {
        const hit = ORAL_EXPRS.find(([re]) => re.test(tags));
        return `Her facial expression: ${hit ? hit[1] : 'heavy-lidded eyes looking up at the camera, her cheeks flushed'}.`;
    }
    const hits = [];
    for (const [re, phrase] of EXPRESSIONS) {
        if (re.test(tags) && !hits.includes(phrase)) hits.push(phrase);
        if (hits.length >= 3) break;
    }
    // "flushed cheeks" 跟别的重了就不单说；笑和不笑的同时命中时留不笑的（排在前面的）
    let list = hits.filter((h, i) => !(h === 'flushed cheeks' && hits.length > 1) && !(i > 0 && /smile|laugh/.test(h) && !/smile|laugh/.test(hits[0])));
    // 眼睛睁着（睡着、亲嘴、高潮以外）：表情里没说到眼睛的补一句，不然皱眉、忍着这类模型爱画成闭眼
    if (list.length && !EYES_SHUT_OK.test(tags) && !list.some(h => /eyes|glare|stare/.test(h))) list.push('her eyes are open');
    if (list.length) return `Her facial expression: ${list.join('; ')}.`;
    if (scene?.level === 'explicit' && scene?.man) return 'Her facial expression: overwhelmed by pleasure, cheeks flushed, brows drawn together, eyes half closed and lips parted in a moan; she is not posing or smiling for the camera.';
    if (scene?.level === 'explicit') return 'Her facial expression: flushed cheeks, heavy-lidded eyes and slightly parted lips.';
    return '';
}

/** 读 tag 的动漫模型用：画面里有没有挡脸的 tag；有的话把这些 tag 加权重。 */
export function faceHiddenTags(tags) {
    return FACE_HIDDEN.test(String(tags || '').toLowerCase());
}
/** 画面 tag 里挡脸的那几个换成这种挡法在动漫模型上画得稳的一组，放在最前面。 */
export function boostFaceHideTags(tags) {
    const list = String(tags || '').split(',').map(t => t.trim()).filter(Boolean);
    const hit = FACE_HIDES.find(([re]) => re.test(String(tags || '').toLowerCase()));
    if (!hit) return list.join(', ');
    const rest = list.filter(t => !FACE_HIDDEN.test(t.toLowerCase()));
    return [hit[2], ...rest].join(', ');
}
/** 这种挡法要放进反向词的（手指缝里露眼睛、侧过脸）。 */
export function faceHideNegative(tags) {
    const hit = FACE_HIDES.find(([re]) => re.test(String(tags || '').toLowerCase()));
    return hit ? hit[3] : '';
}
// 画脸、画眼睛的 tag：脸挡着的照片里从整段提示词拿掉（留着的话模型会想办法把脸和眼睛画出来）
const FACE_TAG_RE = /^(?:ultra[- ]detailed (?:face|eyes)|detailed (?:face|eyes)|beautiful (?:face|eyes)|beautiful detailed eyes|perfect face|face focus|[a-z]+ eyes|eyeshadow|eyeliner|(?:long |thick )?eyelashes|tsurime|tareme|slit pupils|heterochromia|mole under eye|freckles)$/;
export function stripFaceTags(positive) {
    return String(positive || '').split(',').map(t => t.trim()).filter(Boolean).filter((t) => {
        const plain = t.replace(/^\(+|\)+$/g, '').replace(/:\s*[\d.]+$/, '').trim().toLowerCase();
        if (/cover|over |censor/.test(plain)) return true;      // 挡脸的 tag 自己（covered eyes、arm over eyes）留着
        return !FACE_TAG_RE.test(plain);
    }).join(', ');
}

/** 画面的 tag 里有没有写表情。 */
export function hasExpressionTag(tags) {
    const t = String(tags || '').toLowerCase();
    return EXPRESSIONS.some(([re]) => re.test(t));
}

/** 读 tag 的动漫模型用：画面里的表情 tag 加权重（混在二三十个 tag 里权重一样的话，哭、忍着这类画不出来）。 */
export function boostExpressionTags(tags) {
    return String(tags || '').split(',').map(t => t.trim()).filter(Boolean)
        .map(t => (/[():]/.test(t) || !EXPRESSIONS.some(([re]) => re.test(t.toLowerCase())) ? t : `(${t}:1.3)`)).join(', ');
}

/** 读 tag 的动漫模型用：画面里一个表情 tag 都没有、又是露骨的图时，补几个表情 tag（不然模型默认给一张对着镜头笑的脸）。 */
export function defaultExpressionTags(scene) {
    const tags = String(scene?.scene || '').toLowerCase();
    if (scene?.level !== 'explicit' || FACE_HIDDEN.test(tags) || EXPRESSIONS.some(([re]) => re.test(tags))) return '';
    return scene?.man ? 'blush, open mouth, half-closed eyes, sweat' : 'blush, half-closed eyes, parted lips';
}

// 取景。实测（GonzaLomo，12-17）：每张图都写"对焦在她脸上、浅景深"，遇到侧面看两个人、从背后看、抱起来这类
// 脸不朝镜头或者要拍下整个身体的姿势，模型会硬把脸和胸拉到跟前，两个身体挤成一团、肢体错位；
// 两个人横着躺、趴的姿势放在竖幅里也摆不下。所以这类姿势：取景句放最前、结尾不提对焦在脸；横着的用横幅。
//   frame  'body' = 拍下整个身体（姿势库里标了就用标的，没标按 tag 猜）
//   canvas 'landscape' = 横幅
const BODY_TAIL = 'Natural skin texture, natural light, everything in focus, true-to-life colors.';
const FACE_TAIL = 'Natural skin texture with fine pores, natural light, sharp focus on her face, true-to-life colors, shot on a full-frame camera with shallow depth of field.';
// 两个人的画面、她自己露出的画面最容易多画一只手、一条腿：结尾正着说一句每个人几条胳膊几条腿
const LIMBS_TWO = 'Both bodies are anatomically correct: each person has exactly two arms, two hands and two legs, and every hand belongs to a visible arm.';
const LIMBS_MANY = 'Every body is anatomically correct: each person has exactly two arms, two hands and two legs, every hand belongs to a visible arm, and no body parts are merged between people.';
const NUM = ['zero', 'one', 'two', 'three', 'four'];
const LIMBS_ONE = 'Her body is anatomically correct: exactly two arms, two hands with five fingers each, and two legs.';
const SIDE_RE = /(?<![a-z])(from side|profile)(?![a-z])/;
const LOW_RE = /(?<![a-z])(doggystyle|all fours|missionary|lying|on stomach|on back|prone bone|bent over|sex from behind|top-down bottom-up)(?![a-z])/;
const BODY_RE = /(?<![a-z])(full body|standing sex|suspended congress|carrying|top-down bottom-up|presenting|spooning)(?![a-z])/;

export function framingOf(scene) {
    const tags = String(scene?.scene || '').toLowerCase();
    const two = !!scene?.man || !!scene?.also;
    // 三个人以上的画面一律按"拍下整个身体"来：结尾不写对焦在她脸上（写了模型把她的脸拉到跟前，别的人挤没了）
    const crowd = (scene?.also ? 1 : 0) + (scene?.also2 ? 1 : 0) + (scene?.man ? Math.max(1, Number(scene.men) || 1) : 0) >= 2;
    let frame = scene?.frame || '';
    let canvas = scene?.canvas || '';
    if (!scene?.pose) {
        // 没用姿势库（模型现写的画面）：按 tag 猜
        if (!frame && ((two && (SIDE_RE.test(tags) || BODY_RE.test(tags))) || /top-down bottom-up|presenting/.test(tags))) frame = 'body';
        if (!canvas && two && ((SIDE_RE.test(tags) && LOW_RE.test(tags)) || /(?<![a-z])(spooning|on side)(?![a-z])/.test(tags))) canvas = 'landscape';
    }
    return { frame: frame === 'body' ? 'body' : 'face', canvas: canvas === 'landscape' ? 'landscape' : 'portrait', crowd };
}

/**
 * @param {object} scene {who, also, man, level, wear, wear2, scene, caption, frame?, canvas?, pose?}
 * @param {string} model SENTENCE_MODELS 里的模型 id
 * @param {(race:string)=>{asian:boolean, phrase:string}} raceOf scene-compose 的 raceInfo
 */
export function composeSentence(scene, model, raceOf) {
    const spec = SENTENCE_MODELS[model];
    // 眼睛睁着：让眼睛闭上的画面词先拿掉
    scene = { ...scene, scene: openEyes(scene.scene, { sentence: true }) };
    const { who, also, man, level } = scene;
    // 多人的画面（0.23.0）：also2 = 第三个女人；men = 男人有几个（1 / 2 / 3 = 三个以上）
    const also2 = also ? (scene.also2 || null) : null;
    const men = man ? Math.max(1, Math.min(3, Number(scene.men) || 1)) : 0;
    const explicit = level === 'explicit';
    const wearTags = plain(scene.wear);
    const shown = `${scene.wear}, ${scene.scene}`.replace(NOT_EXPOSED, '');
    const showUpper = explicit || UPPER_RE.test(shown);
    const showLower = explicit || LOWER_RE.test(shown.replace(/cameltoe/g, ''));
    const fullyNude = /completely nude|^nude$/.test(scene.wear || '');

    const race = raceWord(raceOf(who.race));
    const age = ageWords(who.age, spec);
    const parts = [];
    const framing = framingOf(scene);
    const wideLead = framing.frame === 'body' && !(framing.crowd && !scene.frame)
        ? (framing.crowd
            ? 'Wide shot taken from three meters away: all of their whole bodies fit inside the frame, small in the frame, with the room visible around them. '
            : (also || man)
            ? 'Wide shot taken from three meters away: both of their whole bodies fit inside the frame from head to knees, small in the frame, with the room visible around them. '
            : 'Wide shot taken from three meters away: her whole body fits inside the frame, small in the frame, with the room visible around her. ')
        : '';
    // 脸挡着的照片：怎么挡放在最前面；开头不写她的脸；姿势句子里说视线的分句去掉
    const hide = faceHideSentence(scene.scene);
    const face = faceOf(who, { asian: !!raceOf(who.race).asian, salt: scene.faceSalt || 0, bump: scene.faceBump || 0 });
    const headOut = !!hide && headOutOfFrame(scene.scene);
    if (headOut) scene = { ...scene, scene: dropNeedsHead(scene.scene), caption: dropNeedsHead(scene.caption) };
    // 开头那句也点一下胸围（只给配置里写了 bustLead 的模型）
    const bust = spec.bustLead ? bustOf(who.base) : null;
    const bustLead = bust ? bust.lead : '';
    const bustTail = bust ? bust.tail : '';
    if (hide) {
        const ageTail = age.tail.replace(/ with a [^.]*$/, '');
        parts.push(`${spec.lead}${wideLead}Realistic candid amateur photograph of ${race ? 'a ' + bustLead + race : 'an adult ' + bustLead.trim()} woman${bustTail}${ageTail}, taken so that her face cannot be seen. ${hide}`);
        parts.push(lookSentences(who.base, { ...skinRename(raceOf(who.race)), ...baseRename(raceOf(who.race)), ...(spec.bust || {}) }, true, headOut));
        // 脸挡着的照片里认人靠头发：发型单独再说一句（同一帖的几张图发型要一样）
        if (!headOut) {
            const hairTags = tagList(who.base).map(x => (x in RENAME ? RENAME[x] : x)).filter(t => t && HAIR.test(t));
            if (hairTags.length) {
                parts.push(handHidden(scene.scene)
                    ? `Her hair is the same as always: ${hairTags.join(', ')}; it is pushed back off her face and does not fall across it.`
                    : `Her hair is clearly visible and looks the same as always: ${hairTags.join(', ')}${face.hair ? ', worn ' + face.hair : ''}.`);
            }
        }
    } else {
        // 脸型、眼型在句首先点一次（紧跟在 woman 后面），后面"Her face"那句再细说
        const faceLead = face.lead ? (bustTail ? ` with ${face.lead} and${bustTail.replace(/^ with/, '')}` : ` with ${face.lead}`) : bustTail;
        parts.push(`${spec.lead}${wideLead}Realistic candid photograph of ${age.lead} ${bustLead}${race ? race + ' ' : ''}woman${faceLead}${age.tail}.`);
        parts.push(lookSentences(who.base, { ...skinRename(raceOf(who.race)), ...baseRename(raceOf(who.race)), ...(spec.bust || {}) }));
        // 每个人自己的脸型五官和妆（lib/face-variety.js）
        parts.push(`${face.sentence}${face.makeup ? ` She wears ${face.makeup}.` : ''}${face.hair ? ` Her hair is worn ${face.hair}.` : ''}`);
    }

    if (fullyNude) parts.push('She is completely nude.');
    else if (wearTags.length) {
        // 头纱、面纱单独说清楚戴在哪儿
        const hw = headwearOf(scene.wear);
        const c = hw.color ? hw.color + ' ' : '';
        const body = hw.kind ? plain(hw.rest.join(', ')) : wearTags;
        const veil = hw.kind === 'head'
            ? ` On her head she wears a ${c}${hw.lace ? 'lace ' : ''}veil draped over her hair and falling to her shoulders; her whole face is uncovered.`
            : hw.kind === 'face'
                ? ` A ${c}${hw.lace ? 'lace ' : ''}veil covers the lower half of her face from the bridge of her nose down; only her eyes and forehead show.`
                : '';
        parts.push(`She is wearing: ${body.join(', ')}.${veil}`);
    }
    if ((showUpper || showLower) && who.nude) {
        const details = plain(who.nude).filter(t => (UPPER_TAG.test(t) ? showUpper : showLower));
        if (details.length) parts.push(`Her intimate details: ${details.join(', ')}.`);
    }
    if (showUpper) parts.push(naturalBust(who.base, `${scene.scene}, ${scene.poseTags || ''}`, { off: !!globalThis.__sigDebug?.noNaturalBust }));

    if (also) {
        const alsoRace = raceWord(raceOf(also.race));
        const look = plain(also.base).filter(t => HAIR.test(t) || SKIN.test(t) || /eyes|breasts/.test(t)).slice(0, 7).join(', ');
        const wear2 = /completely nude/.test(scene.wear2 || '') ? '' : plain(scene.wear2).join(', ');
        parts.push(`With her is a second adult ${alsoRace ? alsoRace + ' ' : ''}woman with ${look}${wear2 ? `, wearing: ${wear2}` : (fullyNude || /completely nude/.test(scene.wear2 || '') ? ', also completely nude' : '')}.`);
    }
    if (also2) {
        const race3 = raceWord(raceOf(also2.race));
        const look3 = plain(also2.base).filter(t => HAIR.test(t) || SKIN.test(t) || /eyes|breasts/.test(t)).slice(0, 7).join(', ');
        const wear3 = /completely nude/.test(scene.wear3 || '') ? '' : plain(scene.wear3).join(', ');
        parts.push(`There is also a third adult ${race3 ? race3 + ' ' : ''}woman with ${look3}${wear3 ? `, wearing: ${wear3}` : (fullyNude || /completely nude/.test(scene.wear3 || '') ? ', also completely nude' : '')}.`);
    }
    if (man && men >= 2) {
        // 只说男人的脸不入镜的话，模型连她的头也一起裁掉（12-19 实测十张里七张）：把"她的脸在画面里"紧跟着说清楚
        parts.push(`${men === 2 ? 'Two adult men are' : 'Several adult men are'} with her. Only the men's bodies are shown, never their heads.${hide ? '' : ' Her own head and face are completely inside the frame, clearly visible.'}`);
    } else if (man) {
        const manLook = plain(man.base).join(', ');
        parts.push(manLook ? `An adult man is with her: ${manLook}.` : 'An adult man is with her; his face is out of frame.');
    }
    // 画面里一共几个人说清楚（多人的画面模型爱多画一个、少画一个）
    if (also || men >= 2) {
        const nw = 1 + (also ? 1 : 0) + (also2 ? 1 : 0);
        const mw = men >= 3 ? 'several men' : men === 2 ? 'two men' : men === 1 ? 'one man' : '';
        parts.push(`The picture contains exactly ${NUM[nw]} ${nw > 1 ? 'women' : 'woman'}${mw ? ` and ${mw}` : ' and nobody else'}.`);
    }

    if (scene.caption) parts.push(hide ? stripGaze(scene.caption) : scene.caption);
    else if (scene.scene) parts.push(`The moment: ${plain(scene.scene).join(', ')}.`);
    if (hide) parts.push(`Again: ${hide}`);
    // 表情单独一句，跟在姿势后面（scene-llm 写的 caption 自己带表情，那种不再加默认的）
    let expr = expressionSentence(scene.caption && !scene.pose ? { ...scene, level: '', man: null } : scene);
    // 要拍下整个身体的取景：表情只带一句短的。实测（GonzaLomo 后入侧面）表情写长了，模型又把脸拉到跟前、两个身体挤成一团；
    // 画面没写表情的，这类取景就不写了
    if (expr && framing.frame === 'body') {
        const m = expr.match(/^Her facial expression: (.+)\.$/);
        const short = m && hasExpressionTag(scene.scene) ? m[1].split(';').map(x => x.split(':')[0].trim()).join(', ') : '';
        expr = short ? `Her face shows ${short}.` : '';
    }
    if (expr) parts.push(expr);

    if (!also && !man) parts.push('She is the only person in the picture.');
    if (level === 'sfw') parts.push('She is decently dressed for a public place: her clothes are opaque and cover her chest and hips completely.');
    if (framing.crowd && !hide) parts.push('The photo is framed so that her whole head, with her face in focus, is inside the picture.');
    if (framing.crowd) parts.push(LIMBS_MANY);
    else if (also || man) parts.push(LIMBS_TWO);
    else if (explicit || level === 'suggestive') parts.push(LIMBS_ONE);
    parts.push(framing.frame === 'body' || framing.crowd || hide ? BODY_TAIL : FACE_TAIL);

    const negative = spec.negative
        ? [bust ? 'small breasts, medium breasts, flat chest' : '', showUpper ? 'breast implants, fake breasts, perfectly round breasts' : '', (spec.negText || 'worst quality, bad anatomy, deformed hands, extra fingers, watermark, text, logo, jpeg artifact, child, teenager, plastic skin, cartoon, illustration'),
            level === 'sfw' ? SFW_NEG : ''].filter(Boolean).join(', ')
        : '';

    const label = [who.name, also?.name, also2?.name, man ? (men >= 2 ? `${men === 2 ? '两个' : '几个'}男人` : man.user ? '男主' : man.name) : ''].filter(Boolean).join('、');
    const wide = framing.canvas === 'landscape';
    return {
        positive: parts.filter(Boolean).join(' '),
        negative,
        width: wide ? spec.height : spec.width, height: wide ? spec.width : spec.height, steps: spec.steps, cfg: spec.cfg,
        sampler: spec.sampler, scheduler: spec.scheduler,
        lorasApplied: [],
        label,
    };
}

/**
 * 给读句子的真人模型拼一段通用的：卡里没有画图条目的人（陌生网友、路人）、物品、风景、合影。
 * @param {object} p
 * @param {string} p.tags 聊天模型写的 tag
 * @param {string[]} [p.people] 画面里每个人的长相 tag（一人一串）
 * @param {string} p.model
 * @param {'sfw'|'suggestive'|'explicit'} [p.level]
 * @param {boolean} [p.noHumans] 没有人的图（物品、风景、宠物）
 */
export function composePlainSentence({ tags = '', people = [], model, level = 'sfw', noHumans = false, faceName = '', western = false }) {
    const spec = SENTENCE_MODELS[model];
    const drop = /^(1girl|2girls|3girls|multiple girls|1boy|solo|masterpiece|best quality|no humans|no people|score_\d.*|rating.*)$/i;
    const strip = (s) => String(s || '').split(/[,，]/)
        .map(t => t.trim().replace(/^\(+|\)+$/g, '').replace(/:[\d.]+$/, '').replace(/_/g, ' ').trim())
        .filter(t => t && !drop.test(t) && !/[^\x20-\x7e]/.test(t));
    const t = plain(strip(openEyes(tags, { sentence: true })).join(', '));
    const parts = [];
    if (noHumans) {
        // 没有人的图不带 jadestyle 这类触发词：画面里有招牌、包装、屏幕时，模型会把它当成上面的字写出来
        parts.push(`Realistic photograph with no people in it: ${t.join(', ')}. No text, no captions, no watermark.`);
    } else {
        const who = people.filter(Boolean).map(p => plain(strip(p).join(', ')).join(', ')).filter(Boolean);
        if (who.length > 1) parts.push(`${spec.lead}Realistic candid photograph of ${who.length} adult people together. ${who.map((w, i) => `Person ${i + 1}: ${w}.`).join(' ')}`);
        else if (who.length === 1) parts.push(`${spec.lead}Realistic candid photograph of an adult person: ${who[0]}.${faceName && !/1boy|(?<![a-z])(man|male)(?![a-z])/.test(who[0]) ? ' ' + plainFace(faceName, western) : ''}`);
        else parts.push(`${spec.lead}Realistic candid photograph.`);
        if (t.length) parts.push(`The moment: ${t.join(', ')}.`);
        parts.push('Everyone in the picture is an adult.');
        if (level === 'sfw') parts.push('Everyone is decently dressed: clothes are opaque and cover the chest and hips completely.');
    }
    parts.push('Natural light, sharp focus, true-to-life colors, shot on a full-frame camera.');
    const negative = spec.negative
        ? [(spec.negText || 'worst quality, bad anatomy, deformed hands, extra fingers, watermark, text, logo, jpeg artifact, child, teenager, plastic skin, cartoon, illustration'),
            level === 'sfw' ? SFW_NEG : ''].filter(Boolean).join(', ')
        : '';
    return {
        positive: parts.join(' '), negative,
        width: spec.width, height: spec.height, steps: spec.steps, cfg: spec.cfg,
        sampler: spec.sampler, scheduler: spec.scheduler, lorasApplied: [],
    };
}
