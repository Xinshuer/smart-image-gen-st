// 手机插件里的配图：聊天模型自己写了一串衣服 tag（sports bra, yoga pants…），这里拿它跟卡里
// 这个人的几套衣着对一对——对上哪一套，就用卡里那一套的写法画（颜色、款式都照卡里定的），并把模型写的衣服 tag 拿掉。
// 不用模型配合，不多占聊天的字数。

// 多词的款式先认（认出来分量重），再认单个的衣物名
const PHRASES = [
    'evening gown', 'evening dress', 'shirt dress', 'slip dress', 'sweater dress', 'wedding dress', 'china dress', 'sun dress', 'sundress',
    'sports bra', 'yoga pants', 'bike shorts', 'gym shorts', 'track pants', 'track jacket', 'sportswear', 'gym uniform',
    'suit jacket', 'business suit', 'pencil skirt', 'pleated skirt', 'tank top', 't-shirt', 'crop top', 'tube top', 'dress shirt', 'off-shoulder dress',
    'school uniform', 'police uniform', 'nurse uniform', 'maid outfit', 'bunny suit', 'one-piece swimsuit', 'lab coat', 'trench coat',
    'denim shorts', 'hot pants', 'garter belt', 'bath towel', 'naked apron', 'naked shirt', 'naked towel',
];
const NOUNS = [
    'gown', 'dress', 'skirt', 'miniskirt', 'microskirt', 'shirt', 'blouse', 'jacket', 'blazer', 'coat', 'sweater', 'hoodie', 'cardigan', 'vest',
    'jeans', 'pants', 'trousers', 'leggings', 'shorts', 'bikini', 'swimsuit', 'nightgown', 'nightdress', 'pajamas', 'robe', 'bathrobe',
    'bra', 'panties', 'thong', 'lingerie', 'underwear', 'babydoll', 'negligee', 'camisole', 'teddy', 'corset', 'bustier',
    'uniform', 'kimono', 'yukata', 'qipao', 'cheongsam', 'hanfu', 'apron', 'leotard', 'bodysuit', 'suit', 'towel', 'cape', 'cloak',
    'thighhighs', 'pantyhose', 'stockings', 'socks', 'kneehighs', 'heels', 'sneakers', 'boots', 'sandals', 'slippers', 'shoes', 'footwear',
    'gloves', 'choker', 'veil', 'hat', 'scarf', 'necktie', 'belt',
];
// 配件、鞋袜：只在两套打平时帮着分高下，单靠它们不算对上
const MINOR = new Set(['thighhighs', 'pantyhose', 'stockings', 'socks', 'kneehighs', 'heels', 'sneakers', 'boots', 'sandals', 'slippers', 'shoes', 'footwear',
    'gloves', 'choker', 'veil', 'hat', 'scarf', 'necktie', 'belt', 'garter belt']);
// 不同叫法算同一种
const SAME = {
    gown: 'dress', 'evening dress': 'evening gown', miniskirt: 'skirt', microskirt: 'skirt', blazer: 'jacket', trousers: 'pants', leggings: 'pants',
    bathrobe: 'robe', cheongsam: 'qipao', 'china dress': 'qipao', thong: 'panties', underwear: 'lingerie', negligee: 'nightgown', nightdress: 'nightgown',
    babydoll: 'nightgown', sundress: 'sun dress', stockings: 'thighhighs', shoes: 'footwear',
};
const COLORS = ['black', 'white', 'red', 'wine red', 'dark red', 'pink', 'blue', 'dark blue', 'navy', 'green', 'dark green', 'yellow', 'purple', 'grey', 'gray', 'beige', 'brown', 'gold', 'silver', 'orange'];
// 说的是衣服此刻的状态，不是另一身衣服：这类 tag 留着
const STATE = /lift|pull|aside|open |unbutton|undress|removing|torn|untied|slip(?!\s*dress)|down|no bra|no panties|wet|see-through|taking off|half-dressed|partially/;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PHRASE_RE = PHRASES.map(p => [p, new RegExp(`(?<![a-z])${esc(p)}(?![a-z])`)]);
const NOUN_RE = NOUNS.map(n => [n, new RegExp(`(?<![a-z])${esc(n)}(?![a-z])`)]);
const canon = (w) => SAME[w] || w;

export function splitTags(s) {
    return String(s || '').replace(/@@STAGE:[^@]*@@/gi, '').split(/[,，\n]/)
        .map(t => t.trim().toLowerCase().replace(/^\(+|\)+$/g, '').replace(/:[\d.]+$/, '').replace(/_/g, ' ').trim())
        .filter(Boolean);
}

/** 一串 tag 里有哪些衣物：phrases（款式）、main（主要衣物）、minor（鞋袜配件）、colors（衣物 tag 里带的颜色）、garmentTags（是衣物的那些 tag）。 */
export function garmentsOf(tags) {
    const list = Array.isArray(tags) ? tags : splitTags(tags);
    const out = { phrases: new Set(), main: new Set(), minor: new Set(), colors: new Set(), garmentTags: [] };
    for (const tag of list) {
        let hit = false;
        for (const [p, re] of PHRASE_RE) {
            if (re.test(tag)) {
                hit = true;
                const c = canon(p);
                if (MINOR.has(c)) out.minor.add(c); else out.phrases.add(c);
            }
        }
        for (const [n, re] of NOUN_RE) {
            if (re.test(tag)) {
                hit = true;
                const c = canon(n);
                if (MINOR.has(c) || MINOR.has(n)) out.minor.add(c); else out.main.add(c);
            }
        }
        if (hit) {
            out.garmentTags.push(tag);
            for (const col of COLORS) if (new RegExp(`(?<![a-z])${col}(?![a-z])`).test(tag)) out.colors.add(col.replace(/^(dark|wine) /, ''));
        }
    }
    return out;
}

const shared = (a, b) => [...a].filter(x => b.has(x)).length;

/**
 * @param {{outfits: Record<string,string>}} who 卡里的人物（几套衣着：名字 → tag）
 * @param {string} picTags 聊天模型给这张图写的 tag
 * @param {object} [opt]
 * @param {string} [opt.hintText] 用户最近发的那句话（里面点了哪一套的名字就偏向它）
 * @param {string} [opt.last] 上回记下的那一套
 * @returns {{outfit: string, custom: boolean, wroteClothes: boolean, tags: string[], scores: Record<string,number>}}
 *   outfit 对上的那一套（没对上是 ''）；custom = 模型写了衣服但哪一套都不是（穿的是别的）；
 *   tags = 拿掉衣服本身以后剩下的 tag（对上了才拿掉；掀起、拉下这类状态留着）
 */
export function matchOutfit(who, picTags, { hintText = '', last = '' } = {}) {
    const list = splitTags(picTags);
    const pic = garmentsOf(list);
    const names = Object.keys(who?.outfits || {});
    const wroteClothes = pic.phrases.size + pic.main.size > 0;
    const scores = {};
    let best = '';
    let bestScore = 0;
    let tie = false;
    for (const name of names) {
        const set = garmentsOf(who.outfits[name]);
        let score = 0;
        if (wroteClothes) {
            const hitP = shared(pic.phrases, set.phrases);
            const hitN = shared(pic.main, set.main);
            const core = hitP * 3 + hitN;
            // 图里写的主要衣物，这一套得盖住一半以上才算（"女仆装、围裙、连衣裙"只对上一个 dress，不算穿的是这套）；
            // 主要衣物一件都没对上，颜色、鞋袜再像也不算
            const covered = (hitP + hitN) / (pic.phrases.size + pic.main.size);
            if (core > 0 && covered >= 0.5) score = core + shared(pic.minor, set.minor) * 0.25 + shared(pic.colors, set.colors) * 0.5;
        }
        // 用户这句话里点了这一套的名字
        if (hintText && name.length >= 2 && hintText.includes(name)) score += wroteClothes ? 2 : 3;
        scores[name] = score;
        if (score > bestScore + 1e-9) { best = name; bestScore = score; tie = false; }
        else if (score > 0 && Math.abs(score - bestScore) < 1e-9) tie = true;
    }
    if (tie) {
        // 打平：上回穿的那套在打平的里面就接着算它，不然当没对上
        if (last && Math.abs((scores[last] || 0) - bestScore) < 1e-9) best = last;
        else best = '';
    }
    if (bestScore < 1) best = '';
    const gset = new Set(pic.garmentTags);
    const tags = best ? list.filter(t => !gset.has(t) || STATE.test(t)) : list;
    return { outfit: best, custom: wroteClothes && !best, wroteClothes, tags, scores };
}

// ── 头纱、面纱、头巾 ──
const COLOR_WORD = /^(black|white|red|dark red|wine red|pink|blue|dark blue|light blue|navy|green|dark green|yellow|purple|light purple|grey|gray|light grey|dark grey|beige|brown|gold|silver|orange)\b/;
const FACE_VEIL_RE = /(?<![a-z])(face veil|mouth veil|niqab)(?![a-z])/;
const HEAD_VEIL_RE = /(?<![a-z])veil(?![a-z])/;
const SCARF_RE = /(?<![a-z])(hijab|headscarf|head scarf|mantilla)(?![a-z])/;

/**
 * 一串衣着 tag 里头上戴的东西：
 *   kind  '' 没有 / 'head' 头纱（披在头发上，脸露着）/ 'face' 面纱（蒙住下半张脸）
 *   color, lace 头纱或面纱的颜色、是不是蕾丝
 *   scarf 头巾那个 tag（hijab / headscarf），没有是 ''
 *   rest  拿掉头纱、面纱以后剩下的 tag（头巾留着）
 */
export function headwearOf(wear) {
    const list = String(wear || '').split(',').map(t => t.trim()).filter(Boolean);
    let kind = '', color = '', lace = false, scarf = '';
    const rest = [];
    for (const t of list) {
        const low = t.toLowerCase();
        if (FACE_VEIL_RE.test(low)) { kind = 'face'; color = (low.match(COLOR_WORD) || [color])[0]; if (/lace/.test(low)) lace = true; continue; }
        if (HEAD_VEIL_RE.test(low)) { if (!kind) kind = 'head'; if (!color) color = (low.match(COLOR_WORD) || [''])[0]; if (/lace/.test(low)) lace = true; continue; }
        if (SCARF_RE.test(low)) scarf = low;
        rest.push(t);
    }
    return { kind, color, lace, scarf, rest };
}
