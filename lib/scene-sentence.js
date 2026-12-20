import { headwearOf } from './outfit-match.js';
import { faceOf, plainFace } from './face-variety.js';
import { manWithHerSentence, manFaceShown, isManLook, tagsHaveWoman, manDuoSentence } from './man-look.js';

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
 *   poseFirst true = 一男一女的画面，姿势的句子放在她的长相前面（见 composeSentence 里 poseFirst 的说明）
 *             12-20 晚起带男人、两个人同框的图都走 composeDuo（所有模型都是姿势在前），这个开关只在 __sigDebug.oldDuo 走回老写法时还起作用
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
    // Asians JuggerNauts（12-19）：glam = 开头句、结尾句用"好看"的那一套（见 glamAgeWords）。熟妇档写 38 岁——
    // 这套写法里的"超模、网红"会把脸往年轻带，写 34 画出来像二十八九；写 38 是三十出头到三十五六的人妻脸。
    asianjugg_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 24, glam: true },
    // RETINA NCT MOSS（12-19）：照别的模型的写法它把人画得很胖（胸、腰、胯都大一圈），所以用 lean 这一套（见 LEAN_RENAME 上头的说明）。
    // 作者的设置是 26 步 CFG 2.8（这台机器一张 53 秒），挂 8 步加速 LoRA、CFG 1、6 步画出来几乎一样，一张 9 秒。
    retina_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 22, lean: true },
    // Dirty Moss V3（12-19 深夜）：底子是手机随手拍的素人，一男一女的姿势很少画错乱（20 个姿势里两三个，GonzaLomo 是一半以上）。
    //   glam 'west' = 超模网红脸、嘴唇不厚（见 westGlamWords）；bust + bustLead + bustSized = 胸围提一档、开头点一下、露胸那句带上大小；
    //   slimFrame = 胸提档以后把人收瘦（见 slimFrameText）。poseFirst 开和不开各跑了 20 个姿势，看不出差别，照 MOSS 提示词指南的顺序开着。
    dirty_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 22, poseFirst: true,
        glam: 'west', bust: WEST_BUST, bustLead: true, bustSized: true, slimFrame: true },
    // Realism by Stable Yogi V2.5 Extended（12-19 深夜，用户点名要接）：作者自己就是少步数的模型，不挂加速 LoRA（挂了发白、衣服丢）。
    //   euler / simple 6 步跟 8 步、跟作者的 er_sde / beta 10 步 CFG 1.5 看不出差别。脸是年轻的网红娃娃脸，写成熟也不变。
    //   胸照卡里的词就画得很大，不提档（提档加开头点一下，穿着健身服的画面会把胸整个露出来）；身子本来就瘦，不用 slimFrame。
    //   改不掉的毛病：胸上一圈晒痕和细点（写"肤色均匀""没有晒痕"都没用，作者的设置下也有）。
    yogi_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 22, poseFirst: true, glam: 'west' },
    lust_klein: { lead: '', width: 896, height: 1216, steps: 20, cfg: 4.0, sampler: 'euler', scheduler: 'simple', negative: true, mature: 32, young: 22, bust: WEST_BUST, bustLead: true },
    // 0.21.0 四个 MOSS 模型。岁数：Moody、PaxSinica 照 Jade 的写；Realistic Blend 的脸偏熟（写 38 画出来像四十五），照 Lust 的写。
    // 胸围这几个照卡里的词画就够大，不用提一档。画幅、步数为什么不一样见 workflows.js 里的说明。
    moody_moss: { lead: '', width: 1024, height: 1344, steps: 8, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 24 },
    paxsinica_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 24 },
    realblend_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 32, young: 22 },
    // 动漫模型：12-18 起跟别的 MOSS 模型一样挂加速 LoRA、CFG 1、4 步（原因见 workflows.js），反向词不起作用、不发。
    // 要是改回不挂 LoRA 的跑法（8 步 CFG 3.5），反向词要用画的那一套（negText），不用照片那一套（里面有 cartoon、illustration）。
    clmd_anime_moss: { lead: '', width: 896, height: 1216, steps: 6, cfg: 1.0, sampler: 'euler', scheduler: 'simple', negative: false, mature: 38, young: 24,
        negText: 'worst quality, low quality, blurry, lowres, bad anatomy, deformed hands, extra fingers, watermark, text, speech bubble, jpeg artifacts, child, loli' },
};
const SFW_NEG = 'nipples, nipple outline, see-through clothes, braless, nude';
// 配置里写了 lean 的模型（RETINA）：模型自己就往胖里画，身材的词要往瘦里说。同种子试过四种：
//   胸围不提档、再降一档、voluptuous/curvy 换成 hourglass 并去掉"腰以下丰满"那句——都还是胖；
//   再加一句点明"人是瘦的"、宽胯粗腿换成 shapely hips / long legs 才瘦下来，胸和胯照样够大。
const LEAN_RENAME = { 'huge breasts': 'large full breasts', 'gigantic breasts': 'very large full breasts', 'voluptuous': 'hourglass figure', 'curvy': 'hourglass figure',
    'wide hips': 'shapely hips', 'thick thighs': 'long legs' };
const LEAN_LEAD = 'She is slim and fit, not overweight, with a slender frame, a small ribcage and long slim legs. ';
function leanText(text) {
    return text.replace(/hourglass figure, hourglass figure/g, 'hourglass figure').replace(/long legs, long legs/g, 'long legs').replace('Her figure: ', LEAN_LEAD + 'Her figure: ');
}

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
    if (spec.glam) return glamAgeWords(age, spec);
    if (!age) return { lead: 'a beautiful adult', tail: '' };
    if (age >= 33) return { lead: 'a beautiful, elegant', tail: `, a ${spec.mature}-year-old mature woman with a mature womanly face, fine lines at the corners of her eyes, defined cheekbones and tasteful makeup` };
    // 12-18 试过把这一档改成"a grown woman … with a grown-up adult face"和"a 26-year-old woman with a grown woman's face: defined cheekbones…"，
    // 同种子对照，Jade 画出来的脸看不出差别（二十几岁的人脸偏小是模型的习惯，不在这半句上），两样都撤了。
    if (age >= 23) return { lead: 'a beautiful', tail: ', a young woman in her late twenties' };
    return { lead: 'a beautiful', tail: `, a ${spec.young}-year-old adult woman with a grown-up face and light natural makeup` };
}

// ── 好看的那一套写法（配置里写了 glam 的模型，现在只有 Asians JuggerNauts）──
// 12-19 用户看了对照说"画出来的都不够好看""往超模/网红脸上靠"，四种写法里选了"混合"（超模的骨相 + 网红的妆和皮肤），
// 又要"进一步改善长辈的脸的人妻感"。同提示词同种子比过：
//   · 原来那套是往素人上写的（candid 抓拍、眼角细纹、毛孔质感），换成这套脸明显好看；同样的话放到 Jade 上脸几乎不变，所以只给听得懂的模型。
//   · 只写"网红"：偏嫩，三十六岁的人像二十出头。去掉各人自己的脸型那句：人人长出刘海、撞脸。所以各人的脸型（face.lead、Her face 那句）都留着。
//   · 熟妇档（33 岁以上）= 人妻：混合的骨架原样留着（小脸、超模加网红、无瑕的皮肤），加上已婚、妻子和母亲、岁数加四岁、成熟的眼皮、
//     温柔沉静的眼神、眼角淡淡的笑纹、妆收着，并写明脸是瘦的、下颌细。只加"温柔、优雅的妻子"这类形容而不写脸的样子，画出来跟混合看不出差别。
//   · 试过又撤了的：①"一看就是三十七八岁的脸、不是小姑娘""脸颊略丰、下颌线条柔"、结尾改"保养得好的皮肤"——人妻感最足，
//     但用户看了说"脸偏胖"；只去掉"脸颊略丰"那两句、改写瘦脸也还是圆，胖是因为丢了"小脸、网红、无瑕"这几个把脸收住的词，所以这几个词不能丢。
//     ②再往重了写（眼尾下垂、珍珠耳钉）：会改发型（平白多出斜刘海）、人人戴珍珠。
//   photo  开头是什么照片；plain  脸挡着的照片里只留岁数的那半句；faceTail  结尾那句
const GLAM_FACE = 'a perfectly proportioned small face, sculpted cheekbones, a sleek jawline, big bright captivating eyes with long lashes, a high straight nose, full glossy lips, flawless glowing skin and polished glamorous makeup';
const GLAM_TAIL = 'Flawless glowing skin, soft flattering light, sharp focus on her face, rich true colors, shot on a full-frame camera with shallow depth of field.';
// ── 欧美的"好看"写法（配置里 glam: 'west'，现在只有 Dirty Moss）──
// 12-19 深夜用户看了 Dirty Moss 的图："脸不够漂亮，有点普罗大众的感觉，不是超模/网红脸（不要厚嘴唇）"。
// 这个模型的底子是手机随手拍的素人，同提示词同种子一层层加着比过（六个长辈的人设图）：
//   · 上面亚裔那一套原样拿来：脸收了一点，还是邻家；它写的是 full glossy lips，用户不要厚嘴唇，换成 slim, elegantly shaped lips，
//     每个人自己那句里的 full lips 也去掉（见 westLips）。
//   · 加"网红妆"（眉、眼线、修容、裸色唇）是变化最大的一步——原来写的是"妆收着"，素人感一半在这儿。
//   · 开头换成专业写真、结尾换成棚拍的光和修过的皮肤：再好看一点。
//   · 去掉"成熟的眼皮、眼角笑纹、妻子和母亲"：最像超模，岁数照写。人看着三十上下。
const WEST_LOOK = "who looks like a Victoria's Secret supermodel and a top Instagram beauty influencer";
const WEST_FACE = 'a perfectly proportioned small slim face with a slender jawline and sculpted high cheekbones, striking captivating eyes with long lashes and a confident, alluring gaze, a high straight nose, slim, elegantly shaped lips, flawless glowing skin and polished full-glam makeup with defined brows, winged eyeliner, contoured cheekbones and a satin nude lip';
const WEST_TAIL = 'Flawless glowing retouched skin, professional beauty lighting, sharp focus on her face, rich true colors, magazine-quality photo shot on a full-frame camera with shallow depth of field.';
function westGlamWords(age, spec) {
    const photo = 'Professional glamour photograph of';
    if (!age) return { photo, lead: 'a breathtakingly gorgeous adult', tail: `, ${WEST_LOOK}: ${WEST_FACE}`, plain: '', faceTail: WEST_TAIL };
    if (age >= 33) return { photo, lead: 'a breathtakingly gorgeous married', tail: `, ${spec.mature} years old, a stunning mature beauty ${WEST_LOOK}: ${WEST_FACE}`, plain: `, ${spec.mature} years old`, faceTail: WEST_TAIL };
    if (age >= 23) return { photo, lead: 'a breathtakingly gorgeous', tail: `, a young woman in her late twenties ${WEST_LOOK}: ${WEST_FACE}`, plain: ', a young woman in her late twenties', faceTail: WEST_TAIL };
    return { photo, lead: 'a breathtakingly gorgeous', tail: `, a ${spec.young}-year-old adult woman with a grown-up face, ${WEST_LOOK}: ${WEST_FACE}`, plain: `, a ${spec.young}-year-old adult woman`, faceTail: WEST_TAIL };
}
// 每个人自己的脸那句（lib/face-variety.js）里带"厚嘴唇"的两种说法
function westLips(text) {
    return text.replace(/, full lips/g, '').replace(/a small mouth with a full lower lip/g, 'a small mouth');
}
// 配置里写了 slimFrame 的模型（Dirty Moss）：胸围提一档、开头再点一下以后胸够大了，人也跟着胖一圈（胳膊粗、肚子软）。
// 同种子比过：把"肩窄、背薄"加回去只收一点；在"Her figure"前面点明"人是瘦的，胸长在瘦身架上"收得最多，胸不掉。
// 卡里写肌肉发达、丰腴的人不加。
function slimFrameText(text, base) {
    const t = tagList(base);
    if (t.some(x => /muscular|plump|chubby/.test(x))) return text;
    const busty = t.some(x => /^(large|huge|gigantic) breasts$/.test(x));
    return text.replace('Her figure: ', `She is slim and fit, not overweight, with a slender frame, a small ribcage and slim arms${busty ? ', and a very large bust on that slim frame' : ''}. Her figure: `);
}

function glamAgeWords(age, spec) {
    if (spec.glam === 'west') return westGlamWords(age, spec);
    const photo = 'Photograph of';
    if (!age) return { photo, lead: 'a breathtakingly gorgeous adult', tail: `, who looks like a supermodel and a top beauty influencer: ${GLAM_FACE}`, plain: '', faceTail: GLAM_TAIL };
    if (age >= 33) return {
        photo, lead: 'a breathtakingly gorgeous married',
        tail: `, ${spec.mature} years old, a mature beauty with the ripe, graceful charm of an elegant wife and mother, who looks like a supermodel and a top beauty influencer: a perfectly proportioned small slim face with a slender jawline and soft mature contours, mature eyelids, gentle warm captivating eyes with long lashes, a tender, composed gaze and the faintest smile lines at their corners, a high straight nose, full glossy lips, flawless glowing skin and refined, understated makeup`,
        plain: `, ${spec.mature} years old`, faceTail: GLAM_TAIL,
    };
    if (age >= 23) return { photo, lead: 'a breathtakingly gorgeous', tail: `, a young woman in her late twenties who looks like a supermodel and a top beauty influencer: ${GLAM_FACE}`, plain: ', a young woman in her late twenties', faceTail: GLAM_TAIL };
    return {
        photo, lead: 'a breathtakingly gorgeous',
        tail: `, a ${spec.young}-year-old adult woman with a grown-up face, who looks like a young fashion model and a popular beauty influencer: a perfectly proportioned small face, big bright eyes with long lashes, a high straight nose, soft full lips, flawless glowing skin and light fresh makeup`,
        plain: `, a ${spec.young}-year-old adult woman`, faceTail: GLAM_TAIL,
    };
}

// 身材：上身瘦、下身可以丰满（12-19 用户看了新模型的对镜自拍："手臂太粗，腰不够细，下肢可以丰满点，但上肢要瘦"；
// 后来说别的真人模型也要改，又说"健身的角色腹肌要明显一点"）。
// 卡里写 voluptuous、broad shoulders、plump 的人，照片模型照字面画成粗胳膊、腰和胯一样宽。
// 做法："Her figure"那句原样留着，后面补一句胳膊细、肩窄、背薄、腰收紧、小腹平。同种子比过的别的写法：
//   · 开头加个总括"Her upper body is slim: …"——胳膊和腰收得一样，但胸跟着小一截（GonzaLomo 最明显，Jade 也有），
//     写"Apart from her large bust, …"没用；结尾加"which make her bust look even bigger"胸是回来了，但有的图奶子从胸罩里掉出来。所以只逐项列，不说"上身瘦"。
//   · 去掉 voluptuous / broad shoulders 换成 hourglass——差不多，胳膊反倒带肌肉线条；把瘦的那几个词插进"Her figure"那串里——收得最少。
// 下身那半句只给卡里本来就写了宽胯、大臀、粗腿、丰满的人；卡里写瘦的不硬加。
// 健身的角色（卡里写了 toned、abs 这类）：小腹那半句换成紧实，再单独写一句腹肌。只在那句里带一个"clearly defined abs"、
//   或者只写"six-pack"，腹肌都只是隐约一道线；单独一句（中线、两侧的斜线）才明显，也没练成健美选手。
// 卡里写肌肉发达（muscular）的不管。动漫那个模型不加。
// 欧美的照片模型（配置里有 bust 的：GonzaLomo、LUST）另一种列法：逐项列的那句放上去，胸还是比卡里写的小一号
//   （它们本来就要把胸围的词提一档才够大）。去掉"肩窄、背薄"、开头点一下胸丰满，胸回来了，胳膊和腰照样收住。
//   这句的两个 and 是照测过的原样留的。
const SLIM_ARMS = 'She has slender arms, narrow delicate shoulders, a slim back, a tightly cinched narrow waist';
const SLIM_ARMS_WEST = 'slender arms and a tightly cinched narrow waist';
const STOMACH_FLAT = ' and a flat stomach.';
const STOMACH_FIT = ' and a firm stomach. Her abdominal muscles are clearly defined: a visible six-pack with a deep center line and sharp oblique lines, the body of a woman who trains hard at the gym.';
const FULL_BELOW = 'Below the waist she is full: wide hips, round buttocks and thick thighs.';
const NO_SLIM_TOP = new Set(['clmd_anime_moss']);
function wantsSlimTop(model) {
    return !NO_SLIM_TOP.has(model) && !globalThis.__sigDebug?.noSlimTop;
}
function slimTop(base, spec = {}) {
    const t = tagList(base);
    if (t.some(x => /muscular/.test(x))) return '';
    const fit = t.some(x => /^(toned|abs|athletic|fit|toned female|athletic female)$/.test(x));
    const full = t.some(x => /^(wide hips|huge ass|thick thighs|voluptuous|curvy|plump)$/.test(x));
    const busty = t.some(x => /^(large|huge|gigantic) breasts$/.test(x));
    const arms = spec.bust ? `She has ${busty ? 'a full heavy bust, ' : ''}${SLIM_ARMS_WEST}` : SLIM_ARMS;
    return `${arms}${fit ? STOMACH_FIT : STOMACH_FLAT}${full && !spec.lean ? ' ' + FULL_BELOW : ''}`;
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
    // 暗格套图按回数的三种底色（整句另有一张表，见下面 MOODS；这三条只用来认"写了表情"、给动漫模型加权重、取景远时的短句）
    [/(?<![a-z-])(heart-shaped pupils|heart pupils|heart eyes|lovestruck|love-struck)(?![a-z])/, 'a fawning, besotted look with pink heart-shaped pupils'],
    [/(?<![a-z])(eager to please)(?![a-z])/, 'an eager-to-please smile at the camera'],
    [/(?<![a-z])(submissive|obedient|docile|meek)(?![a-z])/, 'a meek, submissive look with smooth, relaxed brows and flushed cheeks'],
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
// after fellatio（含完了、嘴空着，比如暗格那张满脸精液比耶的）不算含着
const ORAL_RE = /(?<![a-z])(?<!after )(fellatio|licking penis|deepthroat|irrumatio)(?![a-z])/;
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

// ── 暗格套图按回数的底色（12-19）──
// 用户："第2、3、4次约出同一个角色时，图片上的表情应该是从嫌弃到顺从，到讨好，到谄媚"。
// smart-phone lib/darkforum-expr.js 的 EXPR 给第 2 回带 submissive（顺从）、第 3 回带 eager to please（讨好）、第 4 回以后带 heart-shaped pupils（谄媚）。
// 带了这几个词的，表情整句照下面这张表写，不跟 EXPRESSIONS 里的几条拼（拼起来"眉头松着"跟"咬着嘴唇皱着眉忍着"打架）。
// 黑条盖在眼睛上，所以每一句都写到眉毛、嘴、脸红；去码以后眼睛看得见，所以眼神也写，眼睛睁着（翻白眼那几句除外）。
// 不写"不皱眉"这种反话（读句子的模型见了 frowning 这个词反倒会画皱眉），只正着说"眉头松着"。
const MOOD_AHEGAO = /(?<![a-z])(ahegao|rolling eyes|rolled eyes|fucked silly)(?![a-z])/;
const MOOD_ORGASM = /(?<![a-z])(orgasm|climax|female orgasm)(?![a-z])/;
const MOOD_TONGUE = /(?<![a-z])(tongue out)(?![a-z])/;
const MOOD_MOAN = /(?<![a-z])(moaning|moan|panting)(?![a-z])/;
const MOOD_BITE = /(?<![a-z])(biting lip|lip biting|biting own lip)(?![a-z])/;
const MOOD_DAZED = /(?<![a-z])(empty eyes|dazed)(?![a-z])/;
const MOOD_DOWN = /(?<![a-z])(looking down|downcast eyes)(?![a-z])/;
const MOOD_BEDROOM = /(?<![a-z])(bedroom eyes|seductive smile)(?![a-z])/;
const MOOD_TEARS = /(?<![a-z])(tears|teary|crying)(?![a-z])/;
// 露出的照片才有的几样（smart-phone darkforum-expr.js 的 x2_*、x3_*、x4_*）：冲着围观的人、讨着要、兴奋、心慌、满足
const MOOD_CROWD = /(?<![a-z])(smiling at onlookers|looking at onlookers)(?![a-z])/;
const MOOD_BEG = /(?<![a-z])(begging)(?![a-z])/;
const MOOD_EXCITED = /(?<![a-z])(excited)(?![a-z])/;
const MOOD_NERVOUS = /(?<![a-z])(nervous)(?![a-z])/;
const MOOD_SATISFIED = /(?<![a-z])(satisfied|contented)(?![a-z])/;
// face 看得到脸的；oral 含着鸡巴的（嘴占着，写眉眼）；mouth 眼睛被手、被鸡巴挡着的（只写嘴）。每张表排前面的先认，最后一条是没对上时用的。
// 第一项是一组词的（[A, B]），要几个词都在才算。
const MOODS = [
    {   // 第 4 回以后：谄媚
        re: /(?<![a-z-])(heart-shaped pupils|heart pupils|heart eyes|lovestruck|love-struck)(?![a-z])/,
        face: [
            [[MOOD_CROWD, MOOD_TONGUE], 'a besotted grin with heart-shaped pupils and her tongue stuck out, aimed at the people watching her: her head turned slightly to the onlookers, her eyes wide open with pink heart-shaped pupils, her brows raised eagerly, her tongue stuck out of a silly grin with drool hanging from it, her cheeks flushed hot pink'],
            [[MOOD_CROWD, MOOD_SATISFIED], 'a blissful, satisfied grin with heart-shaped pupils, aimed at the people watching her: her head turned slightly to the onlookers, her eyes open with pink heart-shaped pupils, her brows relaxed, a dreamy satisfied grin with drool glistening on her lips, her cheeks flushed'],
            [[MOOD_CROWD, MOOD_EXCITED], 'a thrilled open-mouthed grin with heart-shaped pupils, aimed at the people watching her: her head turned slightly to the onlookers, her eyes wide open and sparkling with pink heart-shaped pupils, her brows raised high, her mouth open in an excited grin, her cheeks flushed hot pink'],
            [MOOD_CROWD, 'a cheeky, lewd grin with heart-shaped pupils, aimed at the people watching her: her head turned slightly to the onlookers, her eyes open with pink heart-shaped pupils, her brows raised, the corners of her mouth pulled wide, her cheeks flushed hot pink'],
            [MOOD_BEG, 'a begging face with heart-shaped pupils and her tongue out: her eyes wide open and pleading up at the camera with pink heart-shaped pupils, her brows tilted up imploringly, her tongue stuck out as she pants, drool hanging from it, her cheeks flushed hot pink'],
            [MOOD_EXCITED, 'a giddy open-mouthed grin with heart-shaped pupils: her eyes wide open and sparkling at the camera with pink heart-shaped pupils, her brows raised high, her mouth open in an excited grin, her cheeks flushed hot pink'],
            [MOOD_SATISFIED, 'a blissful, satisfied smile with heart-shaped pupils: her eyes open and soft with pink heart-shaped pupils, her brows relaxed, a dreamy grin with drool glistening on her lips, her cheeks flushed'],
            [MOOD_AHEGAO, 'a love-struck ahegao: her eyes rolled half upward with pink heart-shaped pupils, her brows raised high, her mouth hanging open in a sloppy grin with her tongue lolling out and drool running down her chin, her cheeks flushed deep red'],
            [MOOD_ORGASM, 'a fawning orgasm face: her eyes wide open and fixed on the camera with pink heart-shaped pupils, her brows raised and trembling, her tongue hanging out of her open, grinning mouth, drool on her chin, her face flushed deep red'],
            [MOOD_MOAN, 'a fawning, besotted face while she moans: her eyes wide open and fixed on the camera with pink heart-shaped pupils, her brows raised eagerly, her open mouth curled into a silly grin with drool at the corners, her cheeks flushed hot pink'],
            [MOOD_TONGUE, 'a fawning grin with heart-shaped pupils and her tongue stuck out: her eyes wide open and fixed on the camera with pink heart-shaped pupils, her brows raised eagerly, her mouth open in a silly grin with her tongue stuck out and waiting, drool hanging from it, her cheeks flushed hot pink'],
            [null, 'a fawning, besotted grin with heart-shaped pupils: her eyes wide open and fixed on the camera with pink heart-shaped pupils, her brows raised eagerly, a cheeky, lewd open-lipped grin, her cheeks flushed hot pink'],
        ],
        oral: [
            [MOOD_AHEGAO, 'her eyes rolled half upward with pink heart-shaped pupils, her brows raised, saliva running from the corners of her stretched lips'],
            [null, 'her eyes wide open and gazing up at the camera adoringly with pink heart-shaped pupils, her brows raised eagerly, her cheeks flushed, drool running from the corners of her stretched lips'],
        ],
        mouth: [
            [/(?<![a-z])(tongue out|ahegao)(?![a-z])/, 'her mouth hangs open in a sloppy grin with her tongue stuck far out and drool running down her chin'],
            [/(?<![a-z])(moaning|moan|drooling)(?![a-z])/, 'her mouth is open in a moaning, silly grin with drool running from its corners, her cheeks flushed hot pink'],
            [null, 'she grins wide and cheekily with drool glistening on her lips, her cheeks flushed hot pink'],
        ],
    },
    {   // 第 3 回：讨好
        re: /(?<![a-z])(eager to please)(?![a-z])/,
        face: [
            [[MOOD_CROWD, MOOD_TONGUE], 'a playful smile with her tongue stuck out, aimed at the people watching her: her head turned slightly to the onlookers, her eyes open and bright, her brows lifted, her tongue stuck out on purpose, her cheeks flushed'],
            [[MOOD_CROWD, MOOD_SATISFIED], 'a contented smile at the people watching her: her head turned slightly to the onlookers, her eyes open and crinkled with the smile, her brows relaxed, her cheeks glowing pink'],
            [MOOD_CROWD, 'a bashful but eager smile at the people watching her: her head turned slightly to the onlookers, her eyes open, her brows lifted, her lips curved up, her cheeks flushed red'],
            [MOOD_BEG, 'an eager, pleading smile: her eyes open and looking up at the camera hopefully, her brows tilted up, her lips parted in a small smile, her cheeks flushed'],
            [MOOD_EXCITED, 'an excited, eager-to-please grin at the camera: her eyes open and sparkling, her brows lifted, a wide open-mouthed smile, her cheeks flushed'],
            [MOOD_NERVOUS, 'a nervous but eager-to-please smile at the camera: her eyes open and a little wide, her brows lifted, her lips curved in a shaky smile, her cheeks flushed red'],
            [MOOD_SATISFIED, 'a satisfied, eager-to-please smile at the camera: her eyes open and crinkled with the smile, her brows relaxed, her lips curved up, her cheeks glowing pink'],
            [MOOD_AHEGAO, 'a smiling ahegao: her eyes rolled upward, her tongue out and drool on her chin, yet the corners of her mouth are still curled up in a smile, her brows relaxed, her cheeks flushed deep red'],
            [MOOD_ORGASM, 'an eager-to-please orgasm face: her eyes open and still looking into the camera, her brows lifted, her mouth open in a cry with her tongue out, her face flushed'],
            [MOOD_MOAN, 'an eager-to-please face while she moans: her eyes open and looking into the camera, her brows relaxed and lifted, her mouth open in a moan but its corners curled up in a smile, her cheeks flushed'],
            [MOOD_TONGUE, 'a playful, eager-to-please face: smiling at the camera with her tongue stuck out on purpose, her eyes open and bright, her brows relaxed and lifted, her cheeks flushed'],
            [MOOD_BEDROOM, 'giving the camera bedroom eyes: her eyes open and looking straight into the lens with the lids lowered just slightly, her brows relaxed, a coy closed-lip smile, her cheeks flushed'],
            [null, 'a sweet, eager-to-please smile aimed straight at the camera: her eyes open and bright, her brows relaxed and lifted, her lips curved up, her cheeks flushed'],
        ],
        oral: [
            [MOOD_AHEGAO, 'her eyes rolled upward but crinkled at the corners as if smiling, her brows relaxed, saliva running from the corners of her stretched lips'],
            [MOOD_BEDROOM, 'her eyes looking up into the camera with the lids lowered just slightly in a coy, flirty look, her brows relaxed, her cheeks flushed'],
            [null, 'her eyes smiling up at the camera, crinkled at the corners, her brows lifted happily, her cheeks flushed'],
        ],
        mouth: [
            [/(?<![a-z])(tongue out|ahegao)(?![a-z])/, 'her mouth is open with her tongue stuck out, and its corners are curled up in a smile'],
            [MOOD_MOAN, 'her mouth is open in a moan but its corners are curled up in a smile'],
            [null, 'her lips are curved up in a sweet, eager smile and her cheeks are flushed'],
        ],
    },
    {   // 第 2 回：顺从
        re: /(?<![a-z])(submissive|obedient|docile|meek)(?![a-z])/,
        face: [
            [MOOD_NERVOUS, 'a meek, nervous look: her brows smooth but slightly raised, her eyes open and glancing at the camera, her lips pressed softly together, her cheeks flushed pink'],
            [MOOD_SATISFIED, 'a meek, contented look: her brows smooth and relaxed, her eyes open and lowered, a faint shy smile, her cheeks flushed pink'],
            [MOOD_DAZED, 'a dazed, docile look: her brows smooth and relaxed, her eyes open but unfocused, gazing meekly up at the camera, her mouth hanging slightly open, her cheeks flushed'],
            [MOOD_MOAN, 'a meek, docile face while she moans softly: her brows smooth, relaxed and slightly raised, her eyes open and looking up at the camera obediently, her mouth open in a soft moan, her cheeks flushed'],
            [MOOD_BITE, 'a meek, docile face: her brows smooth and relaxed, her eyes open and lowered, gently biting her lower lip, her cheeks flushed pink'],
            [MOOD_DOWN, 'a meek, submissive look with lowered eyes: her brows smooth and relaxed, her eyes open but lowered shyly, her lips softly closed, her cheeks flushed pink'],
            [null, 'a meek, submissive look up at the camera: her brows smooth and relaxed, her eyes open and looking up at the camera obediently, her lips softly closed, her cheeks flushed pink'],
        ],
        oral: [
            [MOOD_DAZED, 'her brows relaxed, her eyes open but dazed and unfocused, still gazing up at the camera, her cheeks flushed'],
            [MOOD_TEARS, 'her brows relaxed and slightly raised, her eyes open and wet with tears, looking up at the camera obediently, her cheeks flushed'],
            [null, 'her brows smooth and relaxed, her eyes open and looking up at the camera obediently, her cheeks flushed'],
        ],
        mouth: [
            [MOOD_BITE, 'she gently bites her lower lip and her cheeks are flushed pink'],
            [MOOD_MOAN, 'her lips are parted in a soft moan and her cheeks are flushed'],
            [MOOD_DAZED, 'her mouth hangs slightly open and her cheeks are flushed'],
            [null, 'her lips are softly closed, relaxed rather than pressed tight, and her cheeks are flushed pink'],
        ],
    },
];
const moodOf = (tags) => MOODS.find(m => m.re.test(tags)) || null;
const moodLine = (list, tags) => (list.find(([re]) => !re || (Array.isArray(re) ? re.every(r => r.test(tags)) : re.test(tags))) || [null, ''])[1];

export function expressionSentence(scene) {
    const tags = String(scene?.scene || '').toLowerCase();
    const oral = ORAL_RE.test(tags);
    const mood = moodOf(tags);
    if (FACE_HIDDEN.test(tags)) {
        if (!EYES_COVERED.test(tags) || oral || /(?<![a-z])(covering face|hands on own face|hand over face)(?![a-z])/.test(tags)) return '';
        if (mood) return `Below what covers her eyes, ${moodLine(mood.mouth, tags)}.`;
        const hit = MOUTH_ONLY.find(([re]) => re.test(tags));
        if (hit) return `Below what covers her eyes, ${hit[1]}.`;
        return scene?.level === 'explicit' && scene?.man ? 'Below what covers her eyes, her lips are parted in a moan and her cheeks are flushed.' : '';
    }
    if (oral) {
        if (mood) return `Her facial expression: ${moodLine(mood.oral, tags)}.`;
        const hit = ORAL_EXPRS.find(([re]) => re.test(tags));
        return `Her facial expression: ${hit ? hit[1] : 'heavy-lidded eyes looking up at the camera, her cheeks flushed'}.`;
    }
    if (mood) return `Her facial expression: ${moodLine(mood.face, tags)}.`;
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
    // 带男人、两个人以上同框的画面另走一套（composeDuo，12-20 晚 P2）；她一个人的照旧，下面一个字没动
    if ((scene?.man || scene?.also) && !globalThis.__sigDebug?.oldDuo) return composeDuo(scene, model, raceOf);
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
    // 姿势放最前（12-19 深夜，GonzaLomo 人物错乱）：一男一女的画面，原来是先写一大段她的长相（脸、胸、身材），最后才说姿势，
    // 模型先照长相摆出一个正面的她，再硬往姿势上凑——背对镜头的姿势屁股朝镜头、胸和脸也朝镜头（上身拧反），
    // 抱着的姿势两个身体接错、男人画成第二个女人。MOSS 的提示词指南也是这个顺序：先说画面里有谁、镜头、在做什么，再说每个人的长相。
    // 同种子对照（用户圈出的 15 张）：只挪这一处，身体拧反、接错的都正过来了；加步数（10、12 步）不管用，
    // 去代词、加"正好两个人"看不出差别。开头不能写"having sex"（抠的姿势会被画成插入）。
    // 只管一男一女、脸不挡着的画面：多人的、挡脸的没测，照旧。
    // 现在没有模型开着它：是在 GonzaLomo 上测出来的，GonzaLomo 后来拿掉了。新接 MOSS 模型时先拿一男一女的姿势试一遍开和不开。
    const poseFirst = !!spec.poseFirst && !!man && men === 1 && !also && !hide && !!scene.caption && !globalThis.__sigDebug?.noPoseFirst;
    let headAt = -1;
    if (headOut) scene = { ...scene, scene: dropNeedsHead(scene.scene), caption: dropNeedsHead(scene.caption) };
    // 开头那句也点一下胸围（只给配置里写了 bustLead 的模型）
    const bust = spec.bustLead ? bustOf(who.base) : null;
    const bustLead = bust ? bust.lead : '';
    const bustTail = bust ? bust.tail : '';
    if (hide) {
        const ageTail = age.plain != null ? age.plain : age.tail.replace(/ with a [^.]*$/, '');
        parts.push(`${spec.lead}${wideLead}Realistic candid amateur photograph of ${race ? 'a ' + bustLead + race : 'an adult ' + bustLead.trim()} woman${bustTail}${ageTail}, taken so that her face cannot be seen. ${hide}`);
        parts.push(lookSentences(who.base, { ...skinRename(raceOf(who.race)), ...baseRename(raceOf(who.race)), ...(spec.bust || {}), ...(spec.lean ? LEAN_RENAME : {}) }, true, headOut));
        if (wantsSlimTop(model)) parts.push(slimTop(who.base, spec));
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
        const herLead = `${age.lead} ${bustLead}${race ? race + ' ' : ''}woman${faceLead}${age.tail}.`;
        if (poseFirst) { headAt = parts.length; parts.push(`The woman: ${herLead}`); }
        else parts.push(`${spec.lead}${wideLead}${age.photo || 'Realistic candid photograph of'} ${herLead}`);
        parts.push(lookSentences(who.base, { ...skinRename(raceOf(who.race)), ...baseRename(raceOf(who.race)), ...(spec.bust || {}), ...(spec.lean ? LEAN_RENAME : {}) }));
        if (wantsSlimTop(model)) parts.push(slimTop(who.base, spec));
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
    if (showUpper) {
        let nb = naturalBust(who.base, `${scene.scene}, ${scene.poseTags || ''}`, { off: !!globalThis.__sigDebug?.noNaturalBust });
        // 配置里写了 bustSized 的模型（Dirty Moss）：胸露出来的照片里这句不带大小，裸体、内衣的胸比穿着衣服的小一号
        // （用户："胸为什么这么小？特别是裸体和只穿内衣情况下"）。把卡里那一档的词写进这句。
        const sizeWord = spec.bustSized && spec.bust ? ['gigantic breasts', 'huge breasts', 'large breasts'].map(t => tagList(who.base).includes(t) && spec.bust[t]).find(Boolean) : '';
        if (sizeWord) nb = nb.replace('Her breasts are natural, full and', `Her ${sizeWord} are natural, full and`);
        parts.push(nb);
    }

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
        // 有画图条目的男人（黄子豪、男网友）：岁数、体型、头发照他的条目写成男人的说法（lib/man-look.js）；男主没有长相，照旧
        // v27-R 他的脸入镜的画面带上他那套固定的脸；第一人称、只露身子的不写脸（man-look.js 的 manFaceShown）
        // 第 8 条：scene.manCross（他跟这张图的模型不是一边）时只写不露脸的那种（index.js 的 markCrossMan 定）
        if (plain(man.base).length) parts.push(manWithHerSentence(man, { raceOf, explicit, shown: manFaceShown(scene), cross: !!scene.manCross }));
        else if (!poseFirst) parts.push('An adult man is with her; his face is out of frame.');
    }
    // 画面里一共几个人说清楚（多人的画面模型爱多画一个、少画一个）
    if (also || men >= 2) {
        const nw = 1 + (also ? 1 : 0) + (also2 ? 1 : 0);
        const mw = men >= 3 ? 'several men' : men === 2 ? 'two men' : men === 1 ? 'one man' : '';
        parts.push(`The picture contains exactly ${NUM[nw]} ${nw > 1 ? 'women' : 'woman'}${mw ? ` and ${mw}` : ' and nobody else'}.`);
    }

    if (scene.caption) { if (!poseFirst) parts.push(hide ? stripGaze(scene.caption) : scene.caption); }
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

    // 当着一堆人露（姿势库 cast: crowd）：围观的人要画出来，不说"画面里只有她"，改说清楚那些人只看不碰她
    if (!also && !man && /(?<![a-z])(crowd|onlookers|people watching)(?![a-z])/.test(`${scene.poseTags || ''}, ${scene.scene || ''}`)) parts.push('She is the only one who is undressed; everyone else in the picture is a fully clothed onlooker standing back and watching her.');
    else if (!also && !man) parts.push('She is the only person in the picture.');
    if (level === 'sfw') parts.push('She is decently dressed for a public place: her clothes are opaque and cover her chest and hips completely.');
    if (framing.crowd && !hide) parts.push('The photo is framed so that her whole head, with her face in focus, is inside the picture.');
    if (framing.crowd) parts.push(LIMBS_MANY);
    else if (also || man) parts.push(LIMBS_TWO);
    else if (explicit || level === 'suggestive') parts.push(LIMBS_ONE);
    parts.push(framing.frame === 'body' || framing.crowd || hide ? BODY_TAIL : (age.faceTail || FACE_TAIL));

    const negative = spec.negative
        ? [bust ? 'small breasts, medium breasts, flat chest' : '', showUpper ? 'breast implants, fake breasts, perfectly round breasts' : '', (spec.negText || 'worst quality, bad anatomy, deformed hands, extra fingers, watermark, text, logo, jpeg artifact, child, teenager, plastic skin, cartoon, illustration'),
            level === 'sfw' ? SFW_NEG : ''].filter(Boolean).join(', ')
        : '';

    if (poseFirst && headAt >= 0) {
        const faceless = !plain(man.base).length || !!scene.manCross;
        parts.splice(headAt, 0, `${spec.lead}${wideLead}${age.photo || 'Realistic candid photograph of'} exactly two people, one woman and one man${faceless ? "; only the man's body is shown, never his face" : ''}.`, scene.caption);
    }
    const label = [who.name, also?.name, also2?.name, man ? (men >= 2 ? `${men === 2 ? '两个' : '几个'}男人` : man.user ? '男主' : man.name) : ''].filter(Boolean).join('、');
    const wide = framing.canvas === 'landscape';
    let positive = parts.filter(Boolean).join(' ');
    if (spec.lean) positive = leanText(positive);
    if (spec.glam === 'west') positive = westLips(positive);
    if (spec.slimFrame) positive = slimFrameText(positive, who.base);
    return {
        positive,
        negative,
        width: wide ? spec.height : spec.width, height: wide ? spec.width : spec.height, steps: spec.steps, cfg: spec.cfg,
        sampler: spec.sampler, scheduler: spec.scheduler,
        lorasApplied: [],
        label,
    };
}

// ═══ 带男人、两个人以上同框的画面（12-20 晚 P2）═══
// 用户看了 12-20 晚手机上真画的图："男人身上长了女人的胸、腿，下半身画成女人""更多是 prompt 问题"，又补了两句：
// "地铁，电梯，只要是非做爱的两个人（男女）NSFW场景就会出现问题"、"后背位常常把女角色上半身和下半身对调"。
// 把今晚带男人、两个人同框的提示词对着图逐条看过（G:\Temp\v27\p2\分析.md），老写法的毛病：
//   1. 取景两处打架：开头通用的"远景、两个人从头到膝盖都在画面里"，姿势句子里又写"他从脖子以下入镜""从她的头拍到大腿"；
//   2. 他几乎没有描写（"An adult man is with her"），整段全是她的长相、身材、衣服，模型拿她的东西把他补全——
//      男人穿着她的裤子和凉鞋、长着她的胸，下半身画成她的光腿和裙子（都是两个人站着、没在做爱的画面；做爱的体位他多半只露手和胯，不显）；
//   3. 身体部位没写是谁的（"his right hand lifts both bare breasts out"）；
//   4. 看不见的私处也写：穿着长裤写阴毛；从背后拍还写奶头乳晕、腹肌、"breasts out"（后入的图上下身拧反的那张就是这样）；
//   5. 她的长相写三遍、这张图要画的事排在一千五百字以后；表情说两遍。
// 这里的写法：先说几个人、谁在哪、谁对谁做什么、镜头怎么取（姿势句子；部位补上主人），
// 再写她（长相一遍；看不见脸的不写脸，从背后拍的不写胸和腹肌），再写他（man-look.js 的 manDuoSentence），最后细节、表情各一遍。
// 跟原来 poseFirst（只给 Dirty Moss、Stable Yogi 开着）是同一个意思，这里所有读句子的模型、所有同框的画面都这么排，poseFirst 不再用到。
// __sigDebug.oldDuo = true 走回老写法（对照用）。
const DUO_FRAMING = /\b(shot|framed|frame|close-up|first-person|point of view|photo (?:inside|in|on|at|of|taken)|taken from|seen from|selfie|picture|reflection)\b/i;
const FRONT_CUE = /\b(faces the camera|facing the camera|and toward the camera|from the front|in front of her|looking in through)\b/i;
const BACK_CUE = /(?:behind her[^.]{0,40}looking down|(?:taken|shot|seen|viewed) from behind her|(?:her|with her) back (?:is )?(?:to|toward|towards) the (?:camera|lens)|facing away(?! from him)|only the back of her|over the man's hips|over the backs of her thighs|moving away from the camera)/i;
const LOOK_BACK = /\b(look(?:s|ing)? back|over her shoulder|one eye looks back)\b/i;
/** 这张图是不是从她背后拍的（看得到背和屁股、看不到胸）。姿势句子说了算；没有姿势句子按 tag。 */
export function herBackView(scene, poseCap) {
    const c = String(poseCap || '');
    // "Only the back of her body faces the camera" 说的是背，不算正对镜头
    if (c) return !FRONT_CUE.test(c.replace(/the back of her (?:body|head)[^.;]*/gi, '')) && BACK_CUE.test(c);
    const t = `${scene?.scene || ''}, ${scene?.poseTags || ''}`.toLowerCase();
    return /(?<![a-z])(facing away|from behind)(?![a-z])/.test(t) && !/(?<![a-z])(facing viewer|from front|looking at viewer)(?![a-z])/.test(t);
}

// 身体部位补上主人：女人才有的（胸、奶头、阴部、内裤）前面补 her，男人才有的（鸡巴、蛋）补 his。
// 前面已经有 her / his / the man's / own / of 的不动；手、腿、屁股、腰这类两个人都有的拿不准，不动。
// 只在画面里正好一个女人的时候补（两个女人的说不准是谁的）。
const FEM_PART = 'breasts?|nipples?|areolae?|areolas?|vulva|pussy|labia|clitoris|panties';
const MALE_PART = 'penis|cock|testicles|erection';
const PART_ADJ = '(?:(?:bare|naked|big|large|huge|heavy|full|round|soft|erect|thick|hard|wet|exposed|left|right|swollen|pink|dark|lacy|white|black)\\s+){0,3}';
// 前面两个词以内有主人（her upturned vulva、his softening wet penis、outside of each breast）、或者紧挨着 that / each 这类指代词的，不动
const OWN_BEFORE = /(?:\b(?:her|his|their|own|its|my|your|of)|man's|woman's|men's|women's)\s+(?:[a-z-]+\s+){0,2}$|\b(?:that|this|these|those|each|either|every|whose|which)\s+$/i;
export function ownParts(text, { women = 1, men = 1 } = {}) {
    if (women !== 1) return String(text || '');
    if (men !== 1) return fixOwn(String(text || ''), FEM_PART, 'her');
    return fixOwn(fixOwn(String(text || ''), FEM_PART, 'her'), MALE_PART, 'his');
}
function fixOwn(s, nouns, owner) {
    return s.replace(new RegExp(`\\b(?:(both|the|a|an|one|two)\\s+)?(${PART_ADJ})(${nouns})\\b`, 'gi'), (all, det, adj, noun, off, str) => {
        if (OWN_BEFORE.test(str.slice(Math.max(0, off - 40), off))) return all;
        const d = String(det || '').toLowerCase();
        const cap = !!det && det[0] === det[0].toUpperCase();
        const who = cap ? owner.charAt(0).toUpperCase() + owner.slice(1) : owner;
        if (d === 'both' || d === 'two') return `${det} of ${owner} ${adj}${noun}`;
        if ((d === 'a' || d === 'an' || d === 'one') && /^(breast|nipple|areola)$/i.test(noun)) return `${cap ? 'One' : 'one'} of ${owner} ${adj}${noun}s`;
        return `${who} ${adj}${noun}`;
    });
}
// 脸挡着的同框图：只去掉说"看、笑、表情、脸朝哪"的分句。单人那条路的 stripGaze 见了 the camera 就整个分句去掉，
// 后入的姿势句子里"屁股离镜头最近、头在画面最上面、背对镜头"全靠带 the camera 的这几句，不能去。
const DUO_GAZE = /\b(looks? (?:back|up at|at|into|over)|looking (?:back|at|into|over|up at)|gaze|gazes|glanc\w*|eye contact|smil\w*|expression|her face (?:is )?(?:toward|turned|inside)|turns her head)\b/i;
function duoStripGaze(caption) {
    return String(caption || '').split(/(?<=[.!?])\s+/).map((sent) => {
        if (!DUO_GAZE.test(sent)) return sent;
        if (COVER_CLAUSE.test(sent) && !/\b(looks?|looking|smil\w*)\b/i.test(sent)) return sent;
        const kept = sent.replace(/[.!?]$/, '').split(/,\s*(?:and\s+)?|;\s*|\s+and\s+(?=she\b|her\b)/).filter(c => c && (!DUO_GAZE.test(c) || COVER_CLAUSE.test(c)));
        if (!kept.length) return '';
        const out = kept.join(', ');
        return out.charAt(0).toUpperCase() + out.slice(1) + '.';
    }).filter(Boolean).join(' ');
}

// 姿势句子跟她身上的衣服打架的：穿的是长裤却写"掀起裙子"（今晚卡门那两张）、写了没穿内裤却写"穿着内裤露着屁股"。
export function fixWearConflict(caption, wear, otherTags = []) {
    let c = String(caption || '');
    const w = String(wear || '').toLowerCase();
    if (/skirt/i.test(c) && !/(skirt|dress|gown|qipao|cheongsam|kimono|robe|nude)/.test(w) && /(pants|trousers|jeans|shorts|leggings|slacks)/.test(w)) {
        c = c.split(/(?<=[.;])\s+/).map(s => (!/skirt/i.test(s) ? s : s
            .replace(/the (front|back) hem of her skirt/gi, 'the $1 of her trousers')
            .replace(/the (front|back) of her skirt/gi, 'the $1 of her trousers')
            .replace(/\bher skirt\b/gi, 'her trousers')
            .replace(/\bholds it lifted up to her waist\b/gi, 'holds them pulled down below her hips')
            .replace(/\b(?:lifted|held|pulled|pushed|bunched) up (?:over her hips|to her waist|at her waist|above her waist|around her waist)/gi, 'pulled down below her hips')
            .replace(/\bup at her waist\b/gi, 'down below her hips')
            .replace(/\bskirt\b/gi, 'trousers'))).join(' ');
    }
    if ((otherTags || []).some(t => /^(no panties|bottomless)$/.test(t))) {
        c = c.replace(/ in her panties/g, ' with nothing underneath').replace(/her panties and /g, '').replace(/showing her panties/g, 'showing her bare crotch');
    }
    return c;
}

const DUO_UPPER = /(?<![a-z])(breasts out|bare breasts?|topless|nipples?|areolae?|nude|naked|completely nude|hanging breasts|breasts on glass|paizuri|breast sucking|breasts? (?:are |is )?(?:bare|exposed|showing|out))(?![a-z])/;
const DUO_LOWER = /(?<![a-z])(pussy|vulva|vagina|vaginal|labia|clitoris|bottomless|pubic|nude|naked|completely nude|anus|anal|cumdrip|cum in pussy|panties aside|spread pussy)(?![a-z])/;
// 正在做（插着、口交、乳交）：他光着；没在做的（摸、托、掀、搂、亲、电击）他穿着自己的一身男装
const DUO_SEX = /(?<![a-z])(?<!after )(sex|vaginal|anal|fellatio|paizuri|handjob|footjob|cunnilingus|irrumatio|deepthroat|licking penis|penis on face|penis over eyes)(?![a-z])/;
const HIS_HEAD_SAID = /(neck down|across his neck|his head is cut off|his head and shoulders are above the top edge|his (?:face|head) is hidden|face hidden|his face is out of frame|cut off at the chest|hidden above the frame|cannot be seen at all|never his (?:head|face))/i;
const MOOD_TAG = /(?<![a-z-])(heart-shaped pupils|heart pupils|heart eyes|lovestruck|love-struck|eager to please|submissive|obedient|docile|meek|excited|begging|satisfied|contented|smiling at onlookers|looking at onlookers|bedroom eyes|seductive smile|empty eyes|dazed|looking down|downcast eyes)(?![a-z])/;
const isExprTag = (t) => MOOD_TAG.test(t) || EXPRESSIONS.some(([re]) => re.test(t));

/**
 * 两个女人同框时各自那一段开头怎么叫。姿势句子里管主角叫 she、管另一个叫 the second woman（库里多人的姿势都这么写），
 * 所以开头先接上这个叫法，再点明她是哪一个：族裔不一样说族裔，发色不一样说发色，都一样就只说第几个。
 */
function duoLabels(list, raceOf) {
    const races = list.map(w => raceWord(raceOf(w.race)));
    const hair = (w) => (tagList(w.base).find(t => /^[a-z ]+ hair$/.test(t) && !/(long|short|medium|straight|wavy|curly|messy|very|side|parted)/.test(t)) || '').replace(/ hair$/, '');
    const hs = list.map(hair);
    const tag = races.every(Boolean) && new Set(races).size === list.length ? races.map(r => `the ${r} woman`)
        : hs.every(Boolean) && new Set(hs).size === list.length ? hs.map(h => `the ${h}-haired woman`) : null;
    const call = ['She', 'The second woman', 'The third woman'];
    return list.map((_, i) => (tag ? `${call[i]} is ${tag[i]}` : call[i]));
}

/** 她穿什么那一句（跟单人那条路一样的说法，头纱、面纱单独说）。 */
function wearSentence(wear, who = 'She') {
    if (/completely nude|^nude$/.test(wear || '')) return `${who} is completely nude.`;
    const wearTags = plain(wear);
    if (!wearTags.length) return '';
    const hw = headwearOf(wear);
    const c = hw.color ? hw.color + ' ' : '';
    const body = hw.kind ? plain(hw.rest.join(', ')) : wearTags;
    const veil = hw.kind === 'head'
        ? ` On her head she wears a ${c}${hw.lace ? 'lace ' : ''}veil draped over her hair and falling to her shoulders; her whole face is uncovered.`
        : hw.kind === 'face'
            ? ` A ${c}${hw.lace ? 'lace ' : ''}veil covers the lower half of her face from the bridge of her nose down; only her eyes and forehead show.`
            : '';
    return `${who} is wearing: ${body.join(', ')}.${veil}`;
}

function composeDuo(scene, model, raceOf) {
    const spec = SENTENCE_MODELS[model];
    scene = { ...scene, scene: openEyes(scene.scene, { sentence: true }) };
    const { who, also, man, level } = scene;
    const also2 = also ? (scene.also2 || null) : null;
    const men = man ? Math.max(1, Math.min(3, Number(scene.men) || 1)) : 0;
    const explicit = level === 'explicit';
    const fullyNude = /completely nude|^nude$/.test(scene.wear || '');
    const framing = framingOf(scene);
    const hide = faceHideSentence(scene.scene);
    const headOut = !!hide && headOutOfFrame(scene.scene);
    if (headOut) scene = { ...scene, scene: dropNeedsHead(scene.scene), caption: dropNeedsHead(scene.caption) };
    const women = [who, also, also2].filter(Boolean);

    // 姿势句子和 index.js 跟在后面的 "Other details: …" 分开
    const capRaw = String(scene.caption || '');
    const oi = capRaw.indexOf(' Other details: ');
    const poseCap = oi >= 0 ? capRaw.slice(0, oi) : capRaw;
    let other = oi >= 0 ? capRaw.slice(oi + 16).replace(/\.\s*$/, '').split(/,\s*/).map(t => t.trim()).filter(Boolean) : [];
    const back = herBackView(scene, poseCap);
    const faceSeen = !hide && (!back || LOOK_BACK.test(poseCap));
    const chestSeen = !back;
    let cap = hide ? duoStripGaze(poseCap) : poseCap;
    cap = fixWearConflict(cap, scene.wear, other);
    cap = ownParts(cap, { women: women.length, men });
    const close = /\b(close-up|close side-view|close shot|heads? and shoulders|waist up|upper body|from the chest up)\b/i.test(cap);
    // 细节里的表情词挪到表情那一句；从背后拍的不说露奶
    other = other.filter(t => !isExprTag(t.toLowerCase()) && !(back && /^(breasts out|nipples|hanging breasts|breasts)$/.test(t)));

    const shownText = `${fullyNude ? 'nude' : ''}, ${scene.scene}, ${scene.poseTags || ''}, ${cap}`.toLowerCase().replace(NOT_EXPOSED, '');
    const showUpper = chestSeen && DUO_UPPER.test(shownText);
    const showLower = DUO_LOWER.test(shownText);
    const sexNow = DUO_SEX.test(`${scene.poseTags || ''}, ${scene.scene || ''}`.toLowerCase());

    const age = ageWords(who.age, spec);
    const parts = [];
    // ① 几个人、都是成年人、脸挡着的话怎么挡
    const nWomen = women.length;
    const mw = men >= 3 ? 'several men' : men === 2 ? 'two men' : men === 1 ? 'one man' : '';
    const photo = hide ? 'Realistic candid amateur photograph of' : (age.photo || 'Realistic candid photograph of');
    const count = man ? `exactly ${nWomen === 1 ? 'one woman' : NUM[nWomen] + ' women'} and ${mw}, all adults` : `exactly ${NUM[nWomen]} adult women and nobody else`;
    parts.push(`${spec.lead}${photo} ${count}${hide ? ', taken so that her face cannot be seen' : ''}.`);
    // ② 取景只说一种：姿势句子自己说了镜头的，不再加通用的远景
    if (!DUO_FRAMING.test(cap) && framing.frame === 'body') {
        const manBody = man && men === 1 && (!String(man.base || '').trim() || manFaceShown(scene) !== 'face');
        parts.push(framing.crowd
            ? 'Wide shot taken from three meters away: all of their whole bodies fit inside the frame, small in the frame, with the room visible around them.'
            : manBody
                ? 'Wide shot taken from three meters away: her whole body from head to knees is inside the frame, small in the frame, with the room visible around them.'
                : 'Wide shot taken from three meters away: both of their whole bodies fit inside the frame from head to knees, small in the frame, with the room visible around them.');
    }
    // 暗格"落地窗站着后入"这类：挡脸用的是"镜头在她背后"，姿势却是侧面看两个人——两句打架，换成"脸转向另一边"
    let hideSay = hide;
    if (/^The camera is behind her/.test(hide) && /\b(side-view|from the side|in profile)\b/i.test(cap)) hideSay = 'Her head is turned away from the camera toward the far side, so only her hair and the back of her head show, never her face.';
    if (hideSay) parts.push(hideSay);
    // ③ 这张图要画的事
    if (cap) parts.push(cap);
    else if (scene.scene) parts.push(`The moment: ${plain(scene.scene.split(/,\s*/).filter(t => !isExprTag(t.toLowerCase())).join(', ')).join(', ')}.`);

    // ④ 她（几个女人各一段）
    const labels = nWomen > 1 ? duoLabels(women, raceOf) : ['The woman'];
    const bust = spec.bustLead && chestSeen ? bustOf(who.base) : null;
    women.forEach((w, i) => {
        const info = raceOf(w.race);
        const race = raceWord(info);
        const a = i === 0 ? age : ageWords(w.age, spec);
        const agePlain = a.plain != null ? a.plain : a.tail.replace(/ with a [^.]*$/, '');
        const head = i === 0
            ? `${labels[i]}: ${a.lead} ${bust ? bust.lead : ''}${race ? race + ' ' : ''}woman${bust ? bust.tail : ''}${faceSeen ? a.tail : agePlain}.`
            : `${labels[i]}${/ is the /.test(labels[i]) || !race ? '' : `, a ${race} woman`}${agePlain}.`;
        const out = [head];
        const base = chestSeen ? w.base : tagList(w.base).filter(t => !/breasts/.test(t)).join(', ');
        const map = { ...skinRename(info), ...baseRename(info), ...(spec.bust || {}), ...(spec.lean ? LEAN_RENAME : {}) };
        const face = faceOf(w, { asian: !!info.asian, salt: i === 0 ? (scene.faceSalt || 0) : 0, bump: i === 0 ? (scene.faceBump || 0) : 0 });
        out.push(lookSentences(base, map, !faceSeen, !faceSeen));
        if (i === 0 && wantsSlimTop(model) && !close) {
            // 腹肌那一长句只在肚子露着时写（穿着衣服、从背后拍的看不见）
            if (chestSeen && (fullyNude || /(?<![a-z])(nude|naked|topless|completely nude)(?![a-z])/.test(shownText))) out.push(slimTop(w.base, spec));
            else if (chestSeen) out.push(slimTop(w.base, spec).replace(STOMACH_FIT, ' and a firm stomach.'));
            else if (!tagList(w.base).some(x => /muscular/.test(x))) out.push(`She has ${spec.bust ? SLIM_ARMS_WEST : SLIM_ARMS.replace(/^She has /, '')}.`);
        }
        if (faceSeen) out.push(`${face.sentence}${face.makeup ? ` She wears ${face.makeup}.` : ''}${face.hair ? ` Her hair is worn ${face.hair}.` : ''}`);
        else if (!headOut) {
            const hairTags = tagList(w.base).map(x => (x in RENAME ? RENAME[x] : x)).filter(t => t && HAIR.test(t));
            if (hairTags.length) out.push(hide && handHidden(scene.scene)
                ? `Her hair is the same as always: ${hairTags.join(', ')}; it is pushed back off her face and does not fall across it.`
                : `Her hair looks the same as always: ${hairTags.join(', ')}${face.hair ? ', worn ' + face.hair : ''}.`);
        }
        const wearW = i === 0 ? scene.wear : i === 1 ? scene.wear2 : scene.wear3;
        const nudeW = /completely nude|^nude$/.test(wearW || '') || (i > 0 && fullyNude && !wearW);
        // 头肩、半身的近景：鞋不写（写了模型把镜头拉成全身）
        out.push(nudeW ? 'She is completely nude.' : wearSentence(close ? String(wearW || '').split(',').map(t => t.trim()).filter(t => !/(heels|sandals|shoes|boots|pumps|sneakers|loafers|flats|slippers)$/.test(t)).join(', ') : wearW));
        // 穿着长裤、画面又要露出下身的（今晚卡门坐在他腿上被抠那张，裤子还穿着，两个人的腿画成一团）：写明裤子褪到膝盖
        if (i === 0 && !nudeW && showLower && /(pants|trousers|jeans|leggings|slacks)/.test(String(wearW || '')) && !/(skirt|dress)/.test(String(wearW || ''))) out.push('Her trousers and panties are pulled down around her knees, so her crotch is bare.');
        // 私处细节：看得见的才写；从背后拍的一样不写（奶头看不见，阴毛从后面也看不清，写了模型会把她转过来）；头肩近景也不写
        if (i === 0 && !back && !close && (showUpper || showLower) && w.nude) {
            const details = plain(w.nude).filter(t => (UPPER_TAG.test(t) ? showUpper : showLower));
            if (details.length) out.push(`Her intimate details: ${details.join(', ')}.`);
        }
        if (i === 0 && showUpper && !close) {
            let nb = naturalBust(w.base, `${scene.scene}, ${scene.poseTags || ''}`, { off: !!globalThis.__sigDebug?.noNaturalBust });
            const sizeWord = spec.bustSized && spec.bust ? ['gigantic breasts', 'huge breasts', 'large breasts'].map(t => tagList(w.base).includes(t) && spec.bust[t]).find(Boolean) : '';
            if (sizeWord) nb = nb.replace('Her breasts are natural, full and', `Her ${sizeWord} are natural, full and`);
            out.push(nb);
        }
        parts.push(out.filter(Boolean).join(' '));
    });

    // ⑤ 他
    if (man && men >= 2) {
        parts.push(`${men === 2 ? 'Two adult men are' : 'Several adult men are'} with her, men with flat male chests and large male hands. Only the men's bodies are shown, never their heads.${hide ? '' : ' Her own head and face are completely inside the frame, clearly visible.'}`);
    } else if (man) {
        // 没有长相的男人（男主、楼主占位）跟原来一样不露脸：第一人称照旧，别的一律只露脖子以下
        const shown = String(man.base || '').trim() ? manFaceShown(scene) : (manFaceShown(scene) === 'pov' ? 'pov' : 'body');
        parts.push(manDuoSentence(man, {
            raceOf, shown, explicit, sex: sexNow, cross: !!scene.manCross,
            herWear: scene.wear, herRace: who.race, headSaid: HIS_HEAD_SAID.test(cap), neckCut: /(neck down|across his neck|his head is cut off by the top|above the top edge)/i.test(cap), key: `${who.name}#${scene.pose || ''}`, close,
        }));
    }
    if (also && men >= 2) parts.push(`The picture contains exactly ${NUM[nWomen]} women and ${mw}.`);

    // ⑥ 细节、表情各一遍
    if (other.length) parts.push(`Other details: ${other.join(', ')}.`);
    if (hideSay) parts.push(`Again: ${hideSay}`);
    let expr = faceSeen || hide ? expressionSentence(scene.caption && !scene.pose ? { ...scene, level: '', man: null } : scene) : '';
    if (expr && framing.frame === 'body') {
        const m = expr.match(/^Her facial expression: (.+)\.$/);
        const short = m && hasExpressionTag(scene.scene) ? m[1].split(';').map(x => x.split(':')[0].trim()).join(', ') : '';
        expr = short ? `Her face shows ${short}.` : '';
    }
    if (expr) parts.push(expr);
    if (level === 'sfw') parts.push('She is decently dressed for a public place: her clothes are opaque and cover her chest and hips completely.');
    if (framing.crowd && !hide) parts.push('The photo is framed so that her whole head, with her face in focus, is inside the picture.');
    parts.push(framing.crowd ? LIMBS_MANY : nWomen + men === 2 ? 'Each of the two people has exactly two arms and two legs, and every hand belongs to one of them.' : LIMBS_TWO);
    parts.push(framing.frame === 'body' || framing.crowd || hide || !faceSeen ? BODY_TAIL : (age.faceTail || FACE_TAIL));

    const negative = spec.negative
        ? [bust ? 'small breasts, medium breasts, flat chest' : '', showUpper ? 'breast implants, fake breasts, perfectly round breasts' : '', (spec.negText || 'worst quality, bad anatomy, deformed hands, extra fingers, watermark, text, logo, jpeg artifact, child, teenager, plastic skin, cartoon, illustration'),
            level === 'sfw' ? SFW_NEG : ''].filter(Boolean).join(', ')
        : '';
    const label = [who.name, also?.name, also2?.name, man ? (men >= 2 ? `${men === 2 ? '两个' : '几个'}男人` : man.user ? '男主' : man.name) : ''].filter(Boolean).join('、');
    const wide = framing.canvas === 'landscape';
    let positive = parts.filter(Boolean).join(' ');
    if (spec.lean) positive = leanText(positive);
    if (spec.glam === 'west') positive = westLips(positive);
    if (spec.slimFrame) positive = slimFrameText(positive, who.base);
    return {
        positive, negative,
        width: wide ? spec.height : spec.width, height: wide ? spec.width : spec.height, steps: spec.steps, cfg: spec.cfg,
        sampler: spec.sampler, scheduler: spec.scheduler, lorasApplied: [], label,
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
        // 1boy 在上面当人数词删掉了：男人先记下来，句子里写明他是个男人（不写的话模型照它最熟的画成女人，12-19）
        const list = people.filter(Boolean).map(p => ({ w: plain(strip(p).join(', ')).join(', '), man: isManLook(p) })).filter(x => x.w);
        const who = list.map(x => x.w);
        if (who.length > 1) parts.push(`${spec.lead}Realistic candid photograph of ${who.length} adult people together. ${list.map((x, i) => `Person ${i + 1}${x.man ? ' (a man)' : ''}: ${x.w}.`).join(' ')}`);
        else if (who.length === 1 && list[0].man) parts.push(`${spec.lead}Realistic candid photograph of an adult man: ${who[0]}.`);
        else if (who.length === 1) parts.push(`${spec.lead}Realistic candid photograph of an adult person: ${who[0]}.${faceName && !/1boy|(?<![a-z])(man|male)(?![a-z])/.test(who[0]) ? ' ' + plainFace(faceName, western) : ''}`);
        else parts.push(`${spec.lead}Realistic candid photograph${isManLook(tags) && !tagsHaveWoman(tags) ? ' of an adult man' : ''}.`);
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
