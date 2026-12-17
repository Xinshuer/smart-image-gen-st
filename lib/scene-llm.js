// 画图时才调的那一次模型：把要画的这一楼看一遍，回"画谁、此刻穿什么、画面是什么"。
// 这段提示词只在点画图时发，不进正常聊天。

const SYSTEM = `你是给生图模型写 danbooru tag 的助手。下面给你一段小说正文（要画的这一楼）和在场人物各自的几套衣着 tag。你挑出这一楼里最适合画成一张图的那一刻，只回一行 JSON，不要解释，不要代码块。

JSON 各栏：
- "who"：画面的主角，从【人物】里挑一个女人，写她的全名，照抄。
- "also"：同框的第二个女人的全名（也要在【人物】里）；没有、或者她不在画面里就写 ""。
- "man"：画面里有没有男人的身体入镜。没有写 ""；有就写他的名字，是用户扮演的主角就写 "user"。只是在场、不入镜的不算。
- "manlook"：这个男人不在【人物】里、也不是用户扮演的主角时，照正文写他两三个长相 tag（fat man, old man, bald, beard, muscular male, dark-skinned male 这类）；别的情况写 ""。
- "level"：这一刻的尺度。"sfw"（衣着整齐的日常）、"suggestive"（走光、内衣、摸、亲、半脱）、"explicit"（露出奶头或下身、做爱、口交）。
- "outfit"：主角此刻穿的是她那几套衣着里的哪一套，写那一套的名字（【人物】里她名下每行冒号前面的那个词，照抄）。按这个先后认：这一楼正文或〈记要〉的衣着栏写了她穿什么、换上了什么，照它；这一楼没写，就看【此前的衣着】里最晚的一条，她接着穿那一身衣服（之前让她换上的，后面没再换就一直穿着）；都没有，再按这一楼的场合挑一套。她身上穿的不是这几套里的任何一套（正文写的是别的衣服），写 ""。
- "wear"：主角此刻身上的衣着，英文 danbooru tag。把 outfit 那一套照抄过来，再按这一刻改：已经脱掉的那几件删掉；掀起、拉下、解开的加上对应 tag（dress lift, skirt lift, shirt lift, clothes pull, open shirt, unbuttoned, strap slip, panties aside, panty pull, bra pull, torn clothes 这类）；一件不剩写 completely nude。outfit 是 "" 的时候，照正文或【此前的衣着】写的那一身衣服翻成 tag。
- "outfit2"、"wear2"：同框第二个女人的，写法同上；没有第二个人都写 ""。
- "scene"：这一刻的画面，10–18 个英文 danbooru tag，按这个顺序：镜头（cowboy shot, upper body, full body, close-up, from behind, from above, from below, from side, pov 选一两个）、姿势和动作、表情、露出来的部位（suggestive 和 explicit 才写：cleavage, nipples, breasts out, pussy, ass 这类）、性行为（explicit 才写：sex, vaginal, doggystyle, missionary, cowgirl position, fellatio, paizuri, handjob, fingering, cum, cum in pussy, pussy juice 这类）、地点和光线。

写 tag 的规矩：
- 全部英文小写 danbooru tag，逗号分隔，不写句子，不加括号权重。
- 不写发色、眼睛、肤色、胸的大小、身材，这些另有人填。
- 不写质量词（masterpiece 之类）和人数词（1girl、solo、1boy）。
- 画面里的人都是成年人；不写 loli、child、teen、young、petite 这类词。
- 一张图只画一个时刻：别把这一楼先后发生的几件事都塞进去。`;

// 画风选了吃句子的真人模型时才多要这一栏，平时不要（省字数）
const CAPTION_RULE = `

这一回 JSON 里多加一栏 "caption"：把这一刻的画面写成 2–4 句英文，给读句子的真人照片模型看。按这个顺序写：镜头远近和角度；她的姿势、手和腿在做什么；视线和表情；衣服此刻的状态（哪件掀起、解开、滑到哪）；露出来的部位（suggestive 和 explicit 才写）；有性行为就直白写清楚体位、谁在对谁做什么（explicit 才写）；地点和光线。主角写 "she"，第二个女人写 "the second woman"，男人写 "the man"；不写名字，不写发色、眼睛、肤色、胸的大小、身材，不写年龄。只写这一刻看得见的东西。她手里举着、肩上扛着、身上压着、嘴里含着的东西，要写清它在她身体的哪个位置、在身体前面还是后面、离脸和头多远，被身体挡住还是挡在身体前面（比如卧推的杠铃写 "both arms stretched straight up, holding the barbell high above her chest, well clear of her face and head"；从背后看她扛着杠铃深蹲写 "the steel bar lies across the back of her shoulders in plain view, nearer to the camera than her neck, one unbroken straight line over her upper back, her whole head above the bar"），不能只写 "holding the barbell" "gripping the bar across her shoulders"，不然模型会把东西画得穿过她的头或脖子。隔着衣服顶出形状是衣服还穿着，写 "the fabric clings to the shape of her breasts"，不写成露出。`;

// 电脑上的姿势库连得上时才加这一段：让模型从现成的姿势里挑，姿势本身的 prompt 画图时再去电脑上取
const POSE_RULE = `

这一回有【姿势表】，里面每个姿势都有现成写好的画法。JSON 里多加一栏 "pose"：从姿势表里挑跟这一刻最接近的一个，写等号前面那个英文 key，照抄。挑的时候三样要对得上：她的身体姿势和朝向；尺度（衣着整齐的日常画面不挑露出、插入的姿势）；有没有男人的身体入镜（"man" 是 "" 就不挑带男人的姿势）。表里没有接近的就写 ""，不硬凑：她的身体姿势对不上（比如正文是坐在地上压腿、蹲着系鞋带、趴在窗台上，表里只有站着弯腰），宁可写 "" 自己照正文写，也不挑一个样子不一样的。
挑了 pose 以后：镜头、姿势、体位、谁在对谁做什么都由姿势表那边出，你这边不再写——"scene" 只写表情、此刻露出的部位、手上拿的东西、地点和光线，6–10 个 tag；有 "caption" 的话也只写两三句：视线和表情，衣服此刻的状态和露出的部位，地点和光线。pose 写 "" 的时候，scene 和 caption 照原来的规矩写全。`;

function clip(text, max) {
    const t = String(text || '');
    if (t.length <= max) return t;
    const head = Math.floor(max * 0.2);
    return t.slice(0, head) + '\n……\n' + t.slice(t.length - (max - head));
}

/** 把一楼的原文收拾成给模型看的正文：去掉变量更新块和 HTML，留下〈记要〉。 */
export function cleanMessageText(mes) {
    return String(mes || '')
        .replace(/<(UpdateVariable|JSONPatch|Analysis)>[\s\S]*?<\/\1>/gi, '')
        .replace(/<StatusPlaceHolderImpl\/?>/gi, '')
        .replace(/<img[^>]*>/gi, '')
        .replace(/<\/?(?:p|br|div|span|font|b|i|em|strong|details|summary)[^>]*>/gi, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function buildSceneRequest({ candidates, text, before = '', userName = '', hint = '', caption = false, wearing = '', poses = '' }) {
    const people = candidates.map((a) => {
        const outfits = Object.entries(a.outfits).map(([k, v]) => `  ${k}：${v}`).join('\n');
        const alias = a.alias.length ? `（也叫：${a.alias.join('、')}）` : '';
        return `${a.name}${alias}${a.male ? '（男）' : ''}\n${outfits}`;
    }).join('\n\n');
    const parts = [`【人物】\n${people}`];
    if (userName) parts.push(`【用户扮演的主角】${userName}（男，正文里的"你"也是他）`);
    if (wearing) parts.push(`【此前的衣着，从早到晚，只用来认她现在穿哪一身衣服】\n${wearing}`);
    if (before) parts.push(`【上一楼结尾，只供了解前情，不画它】\n${clip(before, 500)}`);
    parts.push(`【要画的这一楼】\n${clip(text, 3600)}`);
    if (poses) parts.push(`【姿势表】\n${poses}`);
    if (hint) parts.push(`【用户对这张图的要求，优先照办】\n${hint}`);
    parts.push('只回一行 JSON。');
    return { system: SYSTEM + (caption ? CAPTION_RULE : '') + (poses ? POSE_RULE : ''), user: parts.join('\n\n') };
}

const LEVELS = new Set(['sfw', 'suggestive', 'explicit']);
const BANNED = /(?<![a-z-])(loli|lolicon|child|kid|toddler|teen|teenage|young|aged down|petite|shortstack|flat chest|baby face|childish|shota)(?![a-z-])/i;

/** 收拾一串 tag：小写、去中文、去权重括号、去人数词、去不许写的词、去重。 */
export function cleanTags(s) {
    const seen = new Set();
    const out = [];
    for (let t of String(s || '').split(/[,，\n]/)) {
        t = t.trim().toLowerCase().replace(/^\(+|\)+$/g, '').replace(/:[\d.]+$/, '').replace(/_/g, ' ').trim();
        if (!t || /[^\x20-\x7e]/.test(t) || t.length > 60) continue;
        if (/^(1girl|2girls|3girls|1boy|2boys|solo|multiple girls|multiple boys|masterpiece|best quality)$/.test(t)) continue;
        if (BANNED.test(t)) continue;
        if (seen.has(t)) continue;
        seen.add(t);
        out.push(t);
    }
    return out.join(', ');
}

/** 收拾 caption：只留英文、去掉不许写的词、限长。 */
export function cleanCaption(s) {
    return String(s || '')
        .replace(/[^\x20-\x7e]/g, ' ')
        .replace(new RegExp(BANNED.source, 'gi'), '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+([,.])/g, '$1')
        .trim()
        .slice(0, 900);
}

/** 从模型的回话里取出 JSON。取不到返回 null。 */
export function parseSceneReply(raw, candidates, poseKeys = null) {
    const text = String(raw || '').replace(/```[a-z]*\n?/gi, '').replace(/```/g, '');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    let j;
    try {
        j = JSON.parse(m[0]);
    } catch {
        try {
            j = JSON.parse(m[0].replace(/[“”]/g, '"').replace(/,\s*\}/g, '}'));
        } catch {
            return null;
        }
    }
    const women = candidates.filter(a => !a.male);
    const pick = (name) => {
        const n = String(name || '').trim();
        if (!n) return null;
        return women.find(a => a.name === n)
            || women.find(a => a.alias.includes(n))
            || women.find(a => n.includes(a.name) || a.name.includes(n))
            || null;
    };
    const who = pick(j.who);
    if (!who) return null;
    let also = pick(j.also);
    if (also === who) also = null;
    const manName = String(j.man || '').trim();
    const manAnchor = candidates.find(a => a.male && (a.name === manName || a.alias.includes(manName))) || null;
    const level = LEVELS.has(j.level) ? j.level : 'sfw';
    const isUser = /^(user|用户|主角|男主)$/i.test(manName);
    // 模型写的那一套的名字，对得上她名下的才算
    const setName = (a, v) => {
        const n = String(v || '').replace(/["“”「」]/g, '').trim();
        if (!a || !n) return '';
        const names = Object.keys(a.outfits || {});
        return names.find(k => k === n) || names.find(k => n.includes(k) || k.includes(n)) || '';
    };
    const outfit = setName(who, j.outfit);
    const outfit2 = setName(also, j.outfit2);
    const nudeRe = /completely nude|^nude$/;
    let wear = cleanTags(j.wear);
    let wear2 = also ? cleanTags(j.wear2) : '';
    // 认出了是哪一套、却没把 tag 抄过来，就用条目里那一套
    if (!wear && outfit) wear = who.outfits[outfit];
    if (also && !wear2 && outfit2) wear2 = also.outfits[outfit2];
    return {
        who,
        also,
        pose: poseKeys && poseKeys.has(String(j.pose || '').trim()) ? String(j.pose).trim() : '',
        outfit: nudeRe.test(wear) ? '' : outfit,
        outfit2: nudeRe.test(wear2) ? '' : outfit2,
        man: manName && !/^(无|没有|none|no|false)$/i.test(manName) ? (manAnchor || { name: manName, base: isUser ? '' : cleanTags(j.manlook), male: true, user: isUser }) : null,
        level,
        wear,
        wear2,
        scene: cleanTags(j.scene),
        caption: cleanCaption(j.caption),
    };
}

/** 模型没回出能用的 JSON 时的兜底：画被提到最多的那个女人，穿上回记下的那一套（没记过就第一套），站着。 */
export function fallbackScene(candidates, lastOutfit = '') {
    const who = candidates.find(a => !a.male);
    if (!who) return null;
    const outfit = who.outfits[lastOutfit] ? lastOutfit : (Object.keys(who.outfits)[0] || '');
    return {
        who,
        also: null,
        man: null,
        level: 'sfw',
        outfit,
        outfit2: '',
        wear: who.outfits[outfit] || '',
        wear2: '',
        scene: 'cowboy shot, standing, looking at viewer, light smile, indoors',
        fallback: true,
    };
}
