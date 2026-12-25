// smart-image-gen: NSFW-aware image generation extension for SillyTavern.
//
// Public API exposed on window.smartImageGen:
//   - generateFromPicTag(picTag, { contacts, hint })   -> imageUrl
//   - generateReferenceImage({ characterName, anchorPrompt, existingSeed }) -> {imageUrl, seed}
//
// Behavior:
//   - Listens to MESSAGE_RECEIVED, finds <pic prompt="..."> tags in AI replies
//   - Looks at LAST USER MESSAGE for SFW/NSFW intent (this is the user's
//     pain point: "给我看看你的小穴" must add pussy/spread/close-up tags)
//   - Resolves character from contacts (smart-phone exposes window.smartPhone.getContacts)
//   - Routes to ComfyUI via direct POST with bundled workflow templates
//   - Replaces or attaches generated image to the message

import { extension_settings, getContext } from '../../../extensions.js';
import { eventSource, event_types, saveSettingsDebounced, updateMessageBlock } from '../../../../script.js';
// 整个模块引进来，用里面新旧版本不一定都有的导出（appendMediaToMessage、ensureMessageMediaIsArray）
import * as ST from '../../../../script.js';
import * as stUtils from '../../../utils.js';

import { classifyMessage, isNSFW } from './lib/nsfw-classifier.js';
import { buildPrompt, buildReferencePrompt, buildReferencePromptFull, buildGroupPrompt, extractCoreAppearance, detectStrangerKind, extractStrangerCore } from './lib/prompt-builder.js';
import { resolveContact, getAnchorBundle } from './lib/character-anchor.js';
import { ComfyUIBridge, warmableModel, recoverSubmitted } from './lib/comfyui-bridge.js';
import { picKey, has as submittedHas } from './lib/submitted.js';
import { isDMD2Model } from './lib/lora-matcher.js';
import { matchPosePreset } from './lib/pose-presets.js';
import { workflowTemplates } from './lib/workflows.js';
import { loadAnchors, invalidateAnchors, findMentioned, currentBookName, setAnchorOptions } from './lib/card-anchors.js';
import { buildSceneRequest, parseSceneReply, fallbackScene, cleanMessageText, cleanTags, cleanCaption } from './lib/scene-llm.js';
import { composeScene, raceInfo, isAnimeTagModel, animeWho } from './lib/scene-compose.js';
import { isSentenceModel, composePlainSentence, faceHiddenTags, wantsEyeBar, dropEyeBarTags, fixFaceHide, handHidden } from './lib/scene-sentence.js';
import { recolorPinkInTags, wardrobeFor, PALETTE } from './lib/wardrobe.js';
import { faceSig, clearBump, FACE_CLASH, refPortrait } from './lib/face-variety.js';
import { isManLook, manPerson, manWear, manRefPortrait, tagsHaveWoman, tagsHaveMan } from './lib/man-look.js';
import { isCrossMan as crossManOf, dropFaceToFace, crossPoseKey } from './lib/cross-man.js';
import { buildWearing, recordWear, latestWear, pruneWear } from './lib/wear-state.js';
import { enqueue, trackBridge, modelSwitched, queueInfo } from './lib/gen-queue.js';
import { notePic, dropPic, drawWarm, warmList } from './lib/cond-warm.js';
import { noteCleanCopy, unmaskCheck, unmaskRedraw } from './lib/unmask.js';
import { drawInfo, onDrawChange, stopAllDrawing, mountStopRow } from './lib/stop-all.js';
import { poseToolUrl, poseList, poseGet, poseMenuText, poseMatch, picGuide, isForumOnlyPose } from './lib/pose-tool.js';
import { matchOutfit, splitTags } from './lib/outfit-match.js';
import { menCount, buildPlanRequest, parsePlanReply, fallbackKind, pickStaged } from './lib/shot-plan.js';
import { HOSTS } from './lib/hosts.js';

const EXT = 'smart-image-gen';

const defaults = {
    enabled: true,
    backend: 'comfyui',
    comfyuiUrl: 'http://127.0.0.1:8188',
    fallbackModel: 'nova_orange_xl',
    // v0.14.0 按需画图（点楼层上的调色板按钮才画，平时聊天不带任何画图提示词）
    model: '',              // 0.14 的单一模型设置，0.15 起只在头一回用来给 animeModel 定初值
    // v0.15.0 画风分流：动漫 = 所有人都走 animeModel；真人 = 亚裔走 realAsianModel，其他族裔走 realWestModel
    style: 'anime',         // anime | real
    animeModel: '',
    realAsianModel: 'asianjugg_moss',      // 0.16 起默认用读句子的两个 MOSS 模型；老的 asian_realism / lustify_v8 还能选
    realWestModel: 'lox_realism_xl',
    realRoute: 'auto',      // 真人画风下谁用哪个模型：auto 按人物族裔分 / asian 全用亚裔模型 / west 全用欧美模型
    realAsianElderWest: false, // 真人画风下，33 岁以上的亚裔人物改用欧美模型（亚裔模型画不出熟妇脸）
    saveLocal: true,        // 画好的图转存进酒馆（关掉只留 ComfyUI 的链接，ComfyUI 清图后会裂）
    forceNsfwForExplicit: true,
    insertMode: 'replace', // replace | inline | new
    // v0.12.0 姿势 ControlNet：聊天检测到姿势关键词 → 用 OpenPose 骨架锁定体位。
    poseControl: true,      // 关掉则完全走原 txt2img
    poseStrength: 0.85,     // ControlNet 强度（0.6 松/0.95 硬锁）
    poseUseNohead: true,    // 用去头骨架，脸不被姿势锁定（留给角色锚/模型）
};

// v0.12.0 统一构造 poseControl 参数：检测姿势预设 → { image, strength, endPercent, preset }。
// 未启用 / 未命中返回 null（bridge 会走原 txt2img）。命中时把预设 booru tags 并入 intent.tags、
// 并返回预设画布尺寸供覆盖 latent（骨架 AR 必须与出图 AR 一致，否则姿势被拉伸）。
function resolvePose(userText, intent, s) {
    if (!s.poseControl) return null;
    const preset = matchPosePreset(userText);
    if (!preset) return null;
    if (intent && Array.isArray(intent.tags)) {
        for (const t of preset.tags) if (!intent.tags.includes(t)) intent.tags.push(t);
    }
    return {
        preset: preset.name,
        image: s.poseUseNohead ? preset.nohead : preset.file,
        strength: s.poseStrength,
        endPercent: 0.9,
        width: preset.width,
        height: preset.height,
    };
}

$(function () {
    if (!extension_settings[EXT]) extension_settings[EXT] = structuredClone(defaults);
    for (const k of Object.keys(defaults)) {
        if (extension_settings[EXT][k] === undefined) extension_settings[EXT][k] = defaults[k];
    }

    // 旧版默认值 'pony' 早就没有对应的工作流了
    if (!workflowTemplates[extension_settings[EXT].fallbackModel]) extension_settings[EXT].fallbackModel = defaults.fallbackModel;

    injectMenuButton();
    injectSettingsPanel();
    injectMessageButton();
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);
    if (event_types.WORLDINFO_UPDATED) eventSource.on(event_types.WORLDINFO_UPDATED, invalidateAnchors);
    if (event_types.CHAT_CHANGED) eventSource.on(event_types.CHAT_CHANGED, () => { invalidateAnchors(); refreshCardInfo(); setTimeout(() => pruneDeadMedia().catch(() => {}), 1500); });
    ensureComfy().catch(() => {});

    console.log(`[${EXT}] loaded`);
});

function injectMenuButton() {
    if ($('#smart-image-gen-menu-btn').length) return;
    $('#extensionsMenu').append(`
        <div id="smart-image-gen-menu-btn" class="list-group-item flex-container flexGap5">
            <div class="fa-solid fa-images"></div>
            <span>画最后一楼</span>
        </div>
    `);
    $('#smart-image-gen-menu-btn').on('click', () => {
        const chat = getContext().chat || [];
        for (let i = chat.length - 1; i >= 0; i--) {
            if (!chat[i].is_user && !chat[i].is_system) return void drawMessage(i);
        }
        toastr.info('还没有可以画的楼层');
    });
}

// ────────────────────────────────────────────────────────────────────
// Auto-process AI replies
// ────────────────────────────────────────────────────────────────────

const PIC_RE = /<pic[^>]*\sprompt="([^"]*)"[^>]*>/g;

async function onMessageReceived() {
    const s = extension_settings[EXT];
    if (!s.enabled) return;

    const ctx = getContext();
    const idx = ctx.chat.length - 1;
    const msg = ctx.chat[idx];
    if (!msg || msg.is_user) return;

    // If smart-phone is active and the message contains a PHONE block, let smart-phone
    // handle all rendering — skip ST bubble image generation entirely.
    if (window.smartPhone && /<PHONE>/i.test(msg.mes || '')) return;

    const mesOutsidePhone = (msg.mes || '').replace(/<PHONE>[\s\S]*?<\/PHONE>/gi, '');
    const picMatches = [...mesOutsidePhone.matchAll(PIC_RE)];
    if (!picMatches.length) return;

    // v0.8.3: scan recent 3 user messages instead of just last one — covers compound NSFW scenes
    // where character count / scene / fluids hints span across multiple turns.
    const userText = getRecentUserContext(ctx.chat, 3);
    const intent = classifyMessage(userText);

    // v0.12.0 姿势预设检测（会把预设 tags 并入 intent.tags；null = 不用骨架）
    const pose = resolvePose(userText, intent, s);
    if (pose) toastr.info(`姿势骨架：${pose.preset}`, 'ControlNet', { timeOut: 3000 });

    if (intent.level === 'explicit') {
        toastr.info(`检测到 NSFW 意图：${intent.tags.slice(0, 3).join(', ')}`);
    }

    const contacts = window.smartPhone?.getContacts?.() || [];
    const model = window.smartPhone?.getCurrentModel?.() || s.fallbackModel;
    const baseUrl = await ensureComfy();
    const bridge = new ComfyUIBridge({ baseUrl });

    for (const m of picMatches) {
        const aiPrompt = m[1] || '';
        const tag = m[0];

        try {
            const contact = resolveContact(tag, contacts, { context: msg.mes });
            const anchor = getAnchorBundle(contact);
            // Use full SD anchor whenever locked + has sdPrompt (NSFW path included).
        // Safety relies on Fix 4 — sdPrompt template no longer carries scene/composition/style
        // tokens, so NSFW intent tags (nude, spread legs, etc.) won't conflict with the base.
        const useFullAnchor = anchor.locked && !!anchor.sdPrompt;

            const built = buildPrompt({
                aiPrompt,
                characterAnchor: anchor.prompt,
                // SFW + locked → full SD prompt (max reference fidelity)
                // NSFW + locked → appearance-only anchor (avoid clothing/composition conflicts)
                characterFullPrompt: useFullAnchor ? anchor.sdPrompt : '',
                intent,
                model,
                userText, // v0.11.19 intent 分类 + 历史复合上下文
                // v0.11.21 LoRA trigger 严格只看本回合，防止跨回合 dogeza 等 LoRA 误粘连
                loraTriggerText: getLatestUserMessage(ctx.chat),
            });

            // v0.11.19 LoRA toast + DMD2 提示
            notifyLoraLoaded(built.lorasApplied, model);

            const { imageUrl } = await bridge.generate({
                model,
                positive: built.positive,
                negative: built.negative,
                // v0.12.0 有骨架时用预设画布尺寸（AR 必须与骨架一致，否则姿势被拉伸）
                width: pose ? pose.width : built.width,
                height: pose ? pose.height : built.height,
                steps: built.steps,
                cfg: built.cfg,
                sampler: built.sampler,
                scheduler: built.scheduler,
                seed: anchor.locked ? anchor.seed : null,
                denoise: 1.0,
                // v0.11.16 本地组织：散文 pic tag 路径 → worldbook/character/inline/
                pathContext: { worldbookName: contact?.bookName, characterName: contact?.name, category: 'inline' },
                lorasApplied: built.lorasApplied, // v0.11.19 触发式 LoRA
                poseControl: pose, // v0.12.0 姿势 ControlNet（null 时走原 txt2img）
            });

            // Replace tag with <img>
            const newImgTag = `<img src="${imageUrl}" class="smart-imgen-result" data-prompt="${escapeAttr(aiPrompt)}" data-intent="${intent.level}">`;
            msg.mes = msg.mes.replace(tag, newImgTag);
        } catch (err) {
            // 点了"停止所有画图"：标签换成"停了，没画"，不弹错（这一楼后面的图用的是同一个连接，也都停了）
            if (err?.stopped) { msg.mes = msg.mes.replace(tag, '<span class="smart-imgen-error">[停了，没画]</span>'); continue; }
            console.error(`[${EXT}] generation failed:`, err);
            toastr.error(`生图失败: ${err.message || err}`);
            // Replace with error placeholder so the broken tag doesn't keep retrying
            msg.mes = msg.mes.replace(tag, `<span class="smart-imgen-error">[生图失败: ${escapeAttr(err.message || String(err))}]</span>`);
        }
    }

    updateMessageBlock(idx, msg);
    eventSource.emit(event_types.MESSAGE_UPDATED, idx);
    await ctx.saveChat();
}

function findLastUserMessage(chat) {
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i].is_user) return chat[i];
    }
    return null;
}

// v0.8.3: 取最近 n 条用户消息拼起来，用于 NSFW 复合场景识别。
// 复杂 NSFW 场景常跨多条 user msg："让妈妈姐姐一起来"在第 1 条，"开始吧"在第 3 条 ——
// 单消息扫不到 2girls 维度，多消息上下文能补救。
function getRecentUserContext(chat, n = 3) {
    if (!Array.isArray(chat)) return '';
    const collected = [];
    for (let i = chat.length - 1; i >= 0 && collected.length < n; i--) {
        if (chat[i].is_user) collected.push(chat[i].mes || '');
    }
    return collected.reverse().join('\n');
}

// v0.11.21 LoRA trigger 专用 — 只取最新一条用户消息。
// 修跨回合 LoRA 泄漏 bug：之前 LoRA 触发用 getRecentUserContext(3) → 上回合说过的"土下座"
// 后续 1-2 回合都会让 dogeza LoRA 误触发。LoRA 触发必须严格当前回合，跟 NSFW 多消息复合分类是
// 两套需求。intent 分类继续用 3-msg context（不变），LoRA 触发改用单消息。
function getLatestUserMessage(chat) {
    if (!Array.isArray(chat)) return '';
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i].is_user) return chat[i].mes || '';
    }
    return '';
}

function escapeAttr(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// v0.11.19 LoRA toast — 命中时秀"已加载 N 个 LoRA"+ 列表。
// DMD2 路径下补一条 "切到 unholy_desire 获得满血效果" 提示（每 session 只秀一次防刷屏）。
const _dmd2HintShown = new Set();
function notifyLoraLoaded(lorasApplied, model) {
    if (!Array.isArray(lorasApplied) || lorasApplied.length === 0) return;
    const names = lorasApplied.map((l) => `${l.id} (w=${l.weight.model.toFixed(2)})`).join('、');
    toastr.info(`已加载 ${lorasApplied.length} 个 LoRA：${names}`, '触发式 LoRA', { timeOut: 4500 });

    if (isDMD2Model(model) && !_dmd2HintShown.has(model)) {
        _dmd2HintShown.add(model);
        toastr.info('当前模型走 DMD2 蒸馏 (CFG 1.6 / 8 步)，LoRA 表达力受限。切到 unholy_desire 获得满血效果。', '提示', { timeOut: 8000 });
    }
}

// ────────────────────────────────────────────────────────────────────
// Public API for smart-phone
// ────────────────────────────────────────────────────────────────────

window.smartImageGen = {
    /** Called by smart-phone for in-bubble image slots */
    async generateFromPicTag(picTag, { contacts = [], hint = {} } = {}) {
        const m = picTag.match(/<pic[^>]*\sprompt="([^"]*)"/);
        if (!m) throw new Error('Invalid pic tag');
        let aiPrompt = m[1];  // v0.11.46 改 const→let，物品聚焦时要剥 1girl 类 tag

        const ctx = getContext();
        // v0.8.3: 多消息上下文识别（最近 3 条用户消息）
        const userText = getRecentUserContext(ctx.chat, 3);
        const postText = hint.context || '';
        const userIntent = classifyMessage(userText);
        const postIntent = postText ? classifyMessage(postText) : { level: 'sfw', tags: [] };
        const LEVELS = ['sfw', 'suggestive', 'explicit'];
        let intent = {
            level: LEVELS[Math.max(LEVELS.indexOf(userIntent.level), LEVELS.indexOf(postIntent.level))],
            tags: [...new Set([...userIntent.tags, ...postIntent.tags])],
        };

        // v0.11.42 朋友圈/小红书/论坛 **自动刷新** 强制 SFW —— 三大公共 feed 是匿名陌生人/熟人
        // 社交场景，AI 易自发生成 NSFW prompt（看到 worldbook 含 NSFW lore 就把所有 stranger
        // 帖子都往 NSFW 写）。用户操作路径（_user / _command 后缀）保留 NSFW 能力。
        // v0.11.43 不仅 level=sfw + stripNsfwTokens，还在 intent.tags 注入"穿衣"正向词 —
        // anime 模型默认 nude 偏见太强，光剥 NSFW token 留下 `1girl, abs, indoor` 仍会出
        // 裸体；必须显式喂模型 `casual clothing / fully clothed / modest outfit` 才能保证
        // 出穿衣体（这几个 token 加在 intent.tags 上 → buildPrompt 内自动拼到 positive）。
        //
        // ⚠️ 三类 source 区分：
        //   'xhs' / 'moments' / 'forum'        → 自动刷新陌生帖（force SFW）
        //   'xhs_user' / 'moments_user' / 'forum_user'       → user 本人发的（NSFW 可）
        //   'xhs_command' / 'moments_command' / 'forum_command' → AI 命令角色发的（NSFW 可）
        const AUTO_REFRESH_SFW_SOURCES = new Set(['moments', 'xhs', 'forum']);
        if (AUTO_REFRESH_SFW_SOURCES.has(hint.source)) {
            intent = {
                level: 'sfw',
                tags: ['(casual clothing:1.2)', '(fully clothed:1.2)', 'modest outfit', 'normal attire'],
            };
        }

        // v0.11.45 ⭐ 主题判定 fallback — 世界观无关版（避免硬编 灵石/丹/符 等修仙词）
        // 检测 hint.context (=帖子 title+body) 的语义意图：
        //   A. 自我展示（我穿/OOTD/晒妆/cosplay） — 保留 selfie
        //   B. 物品/景观/事件聚焦（动词 + 短宾语，subject 不是"我自己"） — 强制 no humans
        //   C. 第三人称叙事（X骂我/X看我/X罚我，X 是第三方角色） — 禁 selfie 用第三人称
        //   D. 其他 — 不动
        const _ctx = (hint.context || '').slice(0, 500); // title + body 截短
        const _picLow = (picTag || '').toLowerCase();
        const _hasNoHumansInPic = /no humans|no people/.test(_picLow);
        const _hasSelfieInPic = /selfie|mirror selfie/.test(_picLow);
        const _isAutoRefreshFeed = AUTO_REFRESH_SFW_SOURCES.has(hint.source);

        // A. 自我展示 — 通用（任何世界观）
        const _SELF_DISPLAY_RE = /(?:我穿|我搭|我换|今日穿搭|今日打扮|今天的(?:妆|穿|搭)|OOTD|晒妆|晒新|new outfit|cosplay|我.{0,3}自拍|新发型|理发|换装|穿这身|这一?身|穿上|试穿|改短|校服|制服|泳装|礼服|旗袍|新裙|新衣|开播|直播间)/i;

        // B. 物品/景观/事件聚焦 — 通用动词集（不限定具体世界观）
        //    v0.11.47 加宠物/动物互动动词（偷吃/瘫/趴/躺/睡/爬/蜷/打滚/嚼/咬）+
        //              商业/价格动词（涨价/打折/降价/卖完/抢光）+ 已有的生产/获取/观察类
        const _OBJECT_FOCUS_RE = /(?:看到|遇到|见到|发现|捡到|拿到|得到|收到|买到|拍到|淘到|搞到|入手|开箱|拆|晒|做了|做出|画了|画出|带回|尝了|去了|炼出|炼成|制出|制成|造出|写出|缝出|绣出|雕出|煮了|烤了|烤出|烹|泡了|煎了|烹饪|做菜|出炉|捧着|拿着|偷吃|偷喝|偷拿|偷抓|嚼|咬|瘫|趴|躺|睡|爬|蜷|打滚|抱着|揣着|涨价|降价|打折|卖完|抢光|售罄|断货|出价|开盘)/;
        const _OBJECT_NOUN_HINT = /(?:东西|商品|新品|限量|联名|文玩|手办|周边|玩具|包包|鞋|首饰|配饰|食物|料理|菜|甜点|咖啡|风景|奇景|事件|新闻|物件|宝贝|价格|食堂)/;

        // v0.11.47 加宠物/动物 subject 检测 — "我家/师父的/X 的 + 灵兽/灵狐/猫/狗/狐/兔/兽" 类
        // 帖子主角是宠物/动物时，pic 应该出动物图不是人形
        const _PET_SUBJECT_RE = /(?:我家|师父的|师尊的|家里的|这只)\s*[^\s，。]{0,3}(?:灵兽|灵狐|灵鸟|灵鱼|灵猫|灵犬|宠物|小宠|宝贝|猫|狗|狐狸|狐|狼|兔|鸟|雀|鸭|鹅|鱼|龙|凤|麒麟|麟|鹿|熊|虎|豹|蛇|龟|鹰)/;

        // C. 第三人称叙事 — 通用敬称/称谓（cross-world）
        const _NARRATIVE_3RD_RE = /(?:师尊|师父|师兄|师姐|师妹|师弟|师傅|前辈|长老|掌门|老板|领导|总监|总裁|大人|主子|公子|少爷|大佬|某位|某人|那位)(?:.{0,15})(?:骂|打|赏|罚|看|说|让|找|抓|怀疑|训|教|抱|碰|揍|训斥|怒|来|去)/;

        if (_isAutoRefreshFeed && _ctx && !_SELF_DISPLAY_RE.test(_ctx)) {
            const objectFocus = (_OBJECT_FOCUS_RE.test(_ctx) || _OBJECT_NOUN_HINT.test(_ctx)) && !_NARRATIVE_3RD_RE.test(_ctx);
            const petSubject = _PET_SUBJECT_RE.test(_ctx);
            if (petSubject) {
                // v0.11.47 ⭐ 宠物/动物主角 — 强制 no humans + 加动物 booru tag
                // 防 AI 把"我家灵狐瘫蒲团上"画成 1girl 拟人化兽娘
                const HUMAN_TAGS_RE = /^(?:1girl|1boy|solo|looking at viewer|selfie|mirror selfie|portrait|kemonomimi|animal ears|fox girl|furry|kemono|cat girl|wolf girl)$/i;
                aiPrompt = aiPrompt
                    .split(',')
                    .map(t => t.trim())
                    .filter(t => t && !HUMAN_TAGS_RE.test(t))
                    .join(', ');
                // 推断动物类（regex match group）
                const animalMatch = _ctx.match(_PET_SUBJECT_RE);
                const animalHint = animalMatch ? animalMatch[0].replace(/^(?:我家|师父的|师尊的|家里的|这只)\s*/, '') : 'animal';
                const animalToken = /狐/.test(animalHint) ? 'fox' : /猫/.test(animalHint) ? 'cat' : /狗|犬/.test(animalHint) ? 'dog' : /鸟|雀/.test(animalHint) ? 'bird' : /兔/.test(animalHint) ? 'rabbit' : /龙/.test(animalHint) ? 'dragon' : /蛇/.test(animalHint) ? 'snake' : /龟/.test(animalHint) ? 'turtle' : 'animal';
                intent = {
                    level: 'sfw',
                    tags: ['(no humans:1.5)', '(no people:1.4)', `(${animalToken}:1.4)`, 'animal focus', 'full body shot', 'realistic animal'],
                };
                console.log(`[smart-image-gen v0.11.47] 宠物主角检测: ${animalHint} → ${animalToken}, 强制 no humans + animal focus`);
            } else if (objectFocus) {
                // v0.11.46/47 物品/景观聚焦 — 剥光 aiPrompt 人物 tag
                const HUMAN_TAGS_RE = /^(?:1girl|1boy|solo|looking at viewer|selfie|mirror selfie|portrait|looking down|looking up|looking away|looking at another)$/i;
                aiPrompt = aiPrompt
                    .split(',')
                    .map(t => t.trim())
                    .filter(t => t && !HUMAN_TAGS_RE.test(t))
                    .join(', ');
                intent = {
                    level: 'sfw',
                    tags: ['(no humans:1.5)', '(no people:1.4)', 'still life', 'object focus', 'no characters'],
                };
                console.log('[smart-image-gen v0.11.47] 物品/景观聚焦，剥 aiPrompt + 强制 no humans:', _ctx.slice(0, 60));
            } else if (_NARRATIVE_3RD_RE.test(_ctx)) {
                // v0.11.47 第三人称叙事 — 无条件触发（之前需 _hasSelfieInPic 太严）
                // 主角是别人（师姐/老板/某人），pic 应该是 action shot from third person，不是 selfie portrait
                const STRIP_RE = /^(?:selfie|mirror selfie|looking at viewer|holding phone|posing for camera|smiling at viewer)$/i;
                aiPrompt = aiPrompt
                    .split(',')
                    .map(t => t.trim())
                    .filter(t => t && !STRIP_RE.test(t))
                    .join(', ');
                intent.tags.push('(third person view:1.3)', '(from side:1.2)', 'action shot', 'dynamic pose');
                console.log('[smart-image-gen v0.11.47] 第三人称叙事，剥 selfie + 加 action shot:', _ctx.slice(0, 60));
            }
        }

        // 聊天里新认识的人（手机插件记了她的陌生人锚、通讯录里没有同名的）：就画她，不按名字去通讯录里模糊找
        // （原来"许嘉"会被认成通讯录里的"许嘉宜"，帖子里提到引荐人的名字也会被认成引荐人；v28-U5）
        const _newFace = !!hint.from && !contacts.some(c => c.name === hint.from)
            && !!window.smartPhone?.getStrangerAnchor?.(getContext().chatId || 'default', hint.from);
        const contact = _newFace ? null : resolveContact(picTag, contacts, hint);

        // v0.10.0 陌生人路径 — contact==null 且 hint.from 有效时触发
        // 首次出现 → detectStrangerKind + extractStrangerCore + 缓存
        // 再次出现 → 复用 cached core 注入 characterAnchor 路径保持视觉一致
        let strangerCore = '';
        if (!contact && hint.from && window.smartPhone?.getStrangerAnchor) {
            const ctx2 = getContext();
            const chatId2 = ctx2.chatId || 'default';
            const existing = window.smartPhone.getStrangerAnchor(chatId2, hint.from);
            if (existing && existing.core) {
                // 男的陌生人：抽出来的核心 tag 里没有 1boy，补上（不然下面拼的句子不说他是男人）
                strangerCore = existing.kind === 'fictional_male' && !isManLook(existing.core) ? `1boy, ${existing.core}` : existing.core;
                window.smartPhone.incrementStrangerAppearCount?.(chatId2, hint.from);
            } else {
                // 首次：识别 kind + 抽取 core + 缓存
                const kind = detectStrangerKind(aiPrompt, hint);
                const core = extractStrangerCore(aiPrompt, kind);
                if (core) {
                    window.smartPhone.saveStrangerAnchor?.(chatId2, hint.from, {
                        kind, core, picTagSource: aiPrompt,
                    });
                    strangerCore = kind === 'fictional_male' ? `1boy, ${core}` : core;
                }
            }
        }

        const anchor = getAnchorBundle(contact);

        const _noPeople = intent.tags.some(t => /no humans|no people|object focus|animal focus/.test(t)) || /no humans|no people/.test(aiPrompt.toLowerCase());
        // v0.17 卡里有"画图·人名"条目的联系人：长相、衣着用条目里的，认她现在穿哪一身衣服，按选的模型（含真人）出图
        if (contact && !_noPeople) {
            const viaCard = await phonePicViaCard({ contact, aiPrompt, picTag, hint, forceSfw: AUTO_REFRESH_SFW_SOURCES.has(hint.source) });
            if (viaCard) return viaCard;
        }

        // 聊天里新认识的人（陌生人锚）：长相记在 strangerCore 里，也拿来看像不像欧美人（不然照片 tag 没写发色时她被分到亚裔模型，加进通讯录以后抽的形象又是欧美模型，两边不是一个人；v28-U5）
        const model = phoneModel(null, /blonde|caucasian|european|american|latina|dark skin|dark-skinned|black skin/i.test(`${aiPrompt}, ${anchor.prompt || strangerCore || ''}`));
        const baseUrl = await ensureComfy();
        const bridge = trackBridge(new ComfyUIBridge({ baseUrl }));

        // 选了读句子的真人模型：没有画图条目的人（陌生网友、路人）、物品、风景，拼一段通用的句子
        if (isSentenceModel(model)) {
            const plainBuilt = composePlainSentence({
                tags: _noPeople ? aiPrompt : `${aiPrompt}, ${intent.level === 'sfw' ? 'fully clothed' : ''}`,
                people: _noPeople ? [] : [anchor.prompt || strangerCore || ''],
                model, level: intent.level, noHumans: _noPeople,
                faceName: contact?.name || hint.from || '', western: realModelFor(false) === model && realModelFor(true) !== model,
            });
            const _cat = ({ sms: 'sms', group: 'group', moments: 'moments', forum: 'forum', xhs: 'xhs' })[hint.source] || 'misc';
            const { imageUrl: plainUrl } = await bridge.generate({
                model, positive: plainBuilt.positive, negative: plainBuilt.negative, width: plainBuilt.width, height: plainBuilt.height,
                steps: plainBuilt.steps, cfg: plainBuilt.cfg, sampler: plainBuilt.sampler, scheduler: plainBuilt.scheduler,
                seed: null, denoise: 1.0,
                pathContext: { worldbookName: contact?.bookName || (strangerCore ? 'strangers' : ''), characterName: contact?.name || hint.from || '', category: _cat },
                lorasApplied: [],
            });
            return plainUrl;
        }

        // Use full SD anchor whenever locked + has sdPrompt (NSFW path included).
        // Safety relies on Fix 4 — sdPrompt template no longer carries scene/composition/style
        // tokens, so NSFW intent tags (nude, spread legs, etc.) won't conflict with the base.
        const useFullAnchor = anchor.locked && !!anchor.sdPrompt;
        // v0.10.0 陌生人 core 走 characterAnchor 路径（已有加权处理，不双重加权）
        // 无 contact 但有 strangerCore 时用 stranger.core 替代 anchor.prompt
        const effectiveAnchor = anchor.prompt || strangerCore;
        // 聊天里新认识的人、他没要露骨的：跟读句子的模型那边一样写明穿着衣服（v28-U5：动漫 SDXL 模型上"介绍个保姆"的照片常常是光着的）
        if (!contact && strangerCore && intent.level === 'sfw' && !_noPeople && !PHONE_EXPLICIT.test(aiPrompt.toLowerCase())) intent.tags.push('(fully clothed:1.2)');

        // v0.12.0 姿势预设检测 — 跳过 no-humans（物品/宠物）与自动刷新 SFW feed
        const _noHumans = intent.tags.some(t => /no humans|no people|object focus|animal focus/.test(t));
        const pose = (_noHumans || AUTO_REFRESH_SFW_SOURCES.has(hint.source))
            ? null : resolvePose(userText, intent, extension_settings[EXT]);
        if (pose) toastr.info(`姿势骨架：${pose.preset}`, 'ControlNet', { timeOut: 3000 });

        const built = buildPrompt({
            aiPrompt,
            characterAnchor: effectiveAnchor,
            // SFW locked → full SD prompt; NSFW locked → appearance only
            characterFullPrompt: useFullAnchor ? anchor.sdPrompt : '',
            intent,
            model,
            userText, // v0.11.19 intent 分类 + 历史复合上下文
            // v0.11.21 LoRA trigger 严格只看本回合，防止跨回合 dogeza 等 LoRA 误粘连
            loraTriggerText: getLatestUserMessage(ctx.chat),
            // 画的是个男人（陌生人的长相写了 1boy、画面里没有女人）：不用 (1girl) 和女人身材那一套
            male: isManLook(effectiveAnchor) && !tagsHaveWoman(aiPrompt),
        });

        // v0.11.19 LoRA toast + DMD2 提示
        notifyLoraLoaded(built.lorasApplied, model);

        // On reroll: ignore locked seed so user gets a different image. Otherwise reuse anchor.seed for consistency.
        const useLockedSeed = anchor.locked && !hint.reroll;
        // v0.11.16 本地组织：按 source 分目录 sms/group/moments/forum/xhs
        // 联系人来源用 contact.bookName；陌生人无 worldbook → 'strangers'
        // v0.11.17: 陌生人优先从 strangerAnchor.worldbook 读（来自 NPC_PROFILE 的 WORLDBOOK 属性）
        //          这样升级前后路径一致（不需要"搬家"），新 NPC 图直接存到对应世界书目录
        const _categoryFromSource = ({ sms: 'sms', group: 'group', moments: 'moments', forum: 'forum', xhs: 'xhs' })[hint.source] || 'misc';
        let _worldbook = contact?.bookName || '';
        if (!_worldbook && hint.from) {
            // 尝试从 strangerAnchor 拿 worldbook（v0.14.42 NPC_PROFILE 存的）
            const ctxLocal2 = getContext();
            const chatId3 = ctxLocal2.chatId || 'default';
            const sa = window.smartPhone?.getStrangerAnchor?.(chatId3, hint.from);
            if (sa?.worldbook) _worldbook = sa.worldbook;
        }
        if (!_worldbook && strangerCore) _worldbook = 'strangers'; // 兜底
        const _charName = contact?.name || hint.from || '';
        const { imageUrl } = await bridge.generate({
            model,
            positive: built.positive,
            negative: built.negative,
            width: pose ? pose.width : built.width,
            height: pose ? pose.height : built.height,
            steps: built.steps,
            cfg: built.cfg,
            sampler: built.sampler,
            scheduler: built.scheduler,
            seed: useLockedSeed ? anchor.seed : null,
            denoise: 1.0,
            pathContext: { worldbookName: _worldbook, characterName: _charName, category: _categoryFromSource },
            lorasApplied: built.lorasApplied, // v0.11.19 触发式 LoRA
            poseControl: pose, // v0.12.0 姿势 ControlNet
        });
        return imageUrl;
    },

    /**
     * v0.14.0 多角色合影 API — 群聊模式 ② / ⑤ 用
     * @param picTag 含 prompt="..." 的 pic 标签
     * @param subjects 成员名字数组（已由协议层 SUBJECTS 属性传入）
     * @param contacts 全部联系人（用于解析每人 anchor）
     * @param hint context / source / reroll
     */
    async generateGroupPicTag(picTag, { subjects = [], contacts = [], hint = {} } = {}) {
        const m = picTag.match(/<pic[^>]*\sprompt="([^"]*)"/);
        if (!m) throw new Error('Invalid pic tag');
        const aiPrompt = m[1];

        // 0.23.0 卡里有画图条目的人同框（合影、多女一男）：长相和衣着照条目，姿势照姿势库
        const viaCard = await groupPicViaCard({ picTag, aiPrompt, subjects, contacts, hint });
        if (viaCard) return viaCard;

        // 对每个 subject 解析 anchor + 抽核心 5-7 tag
        // 跳过没 anchor 的成员（应在 UI 层已被 disabled，但兜底）
        const memberCoreList = subjects
            .map((name) => {
                // 优先从 contacts 找
                // 新认识的人（有陌生人锚、通讯录里没有同名的）不去模糊找，免得认成名字相近的人（v28-U5）
                const c = contacts.find(x => x.name === name)
                    || (window.smartPhone?.getStrangerAnchor?.(getContext().chatId || 'default', name) ? null
                        : contacts.find(x => x.name && (x.name.includes(name) || name.includes(x.name))));
                if (c) {
                    const sd = c.anchor?.sdPrompt || c.anchor?.prompt || '';
                    const core = extractCoreAppearance(sd);
                    // 抽核心 tag 时 1boy 会丢：男人记下来，拼的时候写明是男人
                    if (core) return { name: c.name, core, male: isManLook(c.anchor?.prompt || sd) };
                }
                // v0.10.0 fallback: contact 找不到 → 查 strangerAnchors（合影含临时 NPC）
                if (window.smartPhone?.getStrangerAnchor) {
                    const ctxLocal = getContext();
                    const chatId2 = ctxLocal.chatId || 'default';
                    const sa = window.smartPhone.getStrangerAnchor(chatId2, name);
                    if (sa?.core) return { name, core: sa.core };
                }
                return null;
            })
            .filter(Boolean);

        if (memberCoreList.length === 0) {
            throw new Error('多角色合影：所有成员都没解析到外貌锚点');
        }

        // intent 从最近 user 消息识别（同 generateFromPicTag）
        const ctx = getContext();
        const userText = getRecentUserContext(ctx.chat, 3);
        const userIntent = classifyMessage(userText);
        const postIntent = hint.context ? classifyMessage(hint.context) : { level: 'sfw', tags: [] };
        const LEVELS = ['sfw', 'suggestive', 'explicit'];
        const intent = {
            level: LEVELS[Math.max(LEVELS.indexOf(userIntent.level), LEVELS.indexOf(postIntent.level))],
            tags: [...new Set([...userIntent.tags, ...postIntent.tags])],
        };

        const model = phoneModel(null);
        const baseUrl = await ensureComfy();
        const bridge = trackBridge(new ComfyUIBridge({ baseUrl }));

        if (isSentenceModel(model)) {
            const g = composePlainSentence({ tags: aiPrompt, people: memberCoreList.map(m => (m.male ? `1boy, ${m.core}` : m.core)), model, level: intent.level });
            const { imageUrl: gUrl } = await bridge.generate({
                model, positive: g.positive, negative: g.negative, width: g.width, height: g.height, steps: g.steps, cfg: g.cfg,
                sampler: g.sampler, scheduler: g.scheduler, seed: null, denoise: 1.0,
                pathContext: { worldbookName: '', characterName: subjects.join('+').slice(0, 60), category: 'group_photo' }, lorasApplied: [],
            });
            return gUrl;
        }

        // 性别：成员里有男人（长相写了 1boy 的）就不是"全是女人"
        const nMen = memberCoreList.filter(m => m.male).length;
        const genderHint = !nMen ? 'all_female' : nMen === memberCoreList.length ? 'all_male' : 'mixed';

        const built = buildGroupPrompt({
            aiPrompt,
            memberCoreList,
            intent,
            model,
            genderHint,
        });

        // 多角色不锁 seed（每次都重生成）
        // v0.11.16 本地组织：群体合影 → 用第 1 个成员的 contact.bookName 作 worldbook 目录
        const _firstMember = subjects[0] || 'group';
        const _firstContact = contacts.find(c => c.name === _firstMember)
            || contacts.find(c => c.name && (c.name.includes(_firstMember) || _firstMember.includes(c.name)));
        const _worldbookGrp = _firstContact?.bookName || '';
        const { imageUrl } = await bridge.generate({
            model,
            positive: built.positive,
            negative: built.negative,
            width: built.width,
            height: built.height,
            steps: built.steps,
            cfg: built.cfg,
            sampler: built.sampler,
            scheduler: built.scheduler,
            seed: null,
            denoise: 1.0,
            pathContext: { worldbookName: _worldbookGrp, characterName: subjects.join('+').slice(0, 60), category: 'group_photo' },
        });
        return imageUrl;
    },

    /** Called by smart-phone settings to make a per-character reference image */
    async generateReferenceImage({ characterName, anchorPrompt, anchorSdPrompt = '', existingSeed = null, faceSalt = null, self = false }) {
        // 卡里有她的画图条目时，人设图也按条目画（长相、年龄、族裔、平时那一身衣服），真人模型按族裔分
        // 男人（卡里写了"性别: 男"的、男网友、长相写了 1boy 的）也走这条路，composeScene 里男人单走一套（lib/man-look.js）。
        // 原来这里只认女人，男人掉到下面"没有画图条目"的老路上，拼出来一个字都没说他是男人，画成了女人（12-19）
        let cardWho = null;
        // v28-U8 self：抽的是男主自己的形象（手机插件"我的形象"）：照他记下的长相、族裔、衣服画，不按名字去卡里找
        if (self) { const u = userMan(); if (String(u.base || '').trim()) cardWho = { ...u, base: anchorPrompt || u.base }; }
        else try { const all = await loadAnchors(); cardWho = findWoman(all, characterName) || manOfContact(all, characterName, anchorSdPrompt || anchorPrompt); } catch { /* 没有世界书 */ }
        const model = phoneModel(cardWho, /blonde|caucasian|european|american|latina|dark skin/i.test(anchorPrompt || ''));
        const baseUrl = await ensureComfy();
        const bridge = trackBridge(new ComfyUIBridge({ baseUrl }));

        // 卡里有她的画图条目：不管真人模型还是动漫模型，都按条目画（长相、年龄、平时那一身衣服）。
        // 原来只有真人模型走这条路，动漫模型走的是老办法（只拿外貌 tag 拼，不带衣服、不带年龄），
        // 抽出来的形象是光着的、身材也跟卡里写的对不上（12-17 用户在手机上用动漫模型抽形象发现的）。
        // 脸型五官按"名字 + 这张形象的种子"定（lib/face-variety.js）：种子在这里先定下来，后面她的图都照这张形象的脸画
        if (existingSeed == null) existingSeed = Math.floor(Math.random() * 0xfffffffff);
        // 脸型五官跟哪个数走：没另给就跟这张形象的种子走（换一张 = 换一张脸）；
        // 头一回抽形象时手机插件给的是 0：没抽形象的时候帖子里的图就是按 0 配的脸，抽出来的形象跟那些图是同一张脸
        const salt = faceSalt == null ? existingSeed : faceSalt;
        if (isSentenceModel(model) || cardWho) {
            // 阿拉伯裔的形象图不戴头巾、面纱（12-18 用户定的）
            const refOutfit = cardWho ? refWear((cardWho.male ? manWear(cardWho, { upperOnly: true }) : Object.values(cardWho.outfits)[0]) || '') : '';
            const wearNoScarf = cardWho && /阿拉伯|中东|波斯|土耳其/.test(cardWho.race || '')
                ? refOutfit.split(',').map(t => t.trim()).filter(t => t && !/(?<![a-z])(hijab|headscarf|head scarf|veil|niqab|mantilla|burqa|chador)(?![a-z])/i.test(t)).join(', ')
                : refOutfit;
            // 头像的表情按人分三种（浅笑、抿嘴笑、沉静不笑），不然一排头像全是同一个甜笑（lib/face-variety.js 的 refPortrait）
            // 读 tag 的动漫模型：头像表情按合进"动漫脸"那一行的长相挑（冷眼的不给咧嘴笑）
            const refLook = cardWho ? (cardWho.male ? manRefPortrait(cardWho, { salt }) : isAnimeTagModel(model) ? refPortrait(animeWho(cardWho), { salt, anime: true }) : refPortrait(cardWho, { salt, anime: false })) : null;
            const b = cardWho
                ? composeScene({ who: cardWho, also: null, man: null, level: 'sfw', wear: wearNoScarf, wear2: '', scene: refLook.scene, caption: refLook.caption, faceSalt: salt, faceBump: await netFaceBump(cardWho, salt) }, model)
                : composePlainSentence({ tags: REF_SCENE, people: [anchorSdPrompt || anchorPrompt], model, level: 'sfw' });
            const _c = window.smartPhone?.findContact?.(characterName);
            const out = await bridge.generate({
                model, positive: b.positive, negative: b.negative, width: b.width, height: b.height, steps: b.steps, cfg: b.cfg,
                sampler: b.sampler, scheduler: b.scheduler, seed: existingSeed, denoise: 1.0,
                pathContext: { worldbookName: _c?.bookName || '', characterName, category: 'ref' }, lorasApplied: b.lorasApplied || [],
            });
            return { imageUrl: out.imageUrl, seed: out.seed, faceSalt: salt, model };
        }

        // If a full SD prompt was generated by ✨ AI, use it directly (skip prefix assembly)
        // Otherwise fall back to building from appearance tags
        const built = anchorSdPrompt
            ? buildReferencePromptFull({ sdPrompt: anchorSdPrompt, model })
            : buildReferencePrompt({ characterAnchor: anchorPrompt, model });

        // v0.11.16 本地组织：ref 图归 worldbook/character/ref/。worldbook 从 smart-phone 联系人拿
        const _contact = window.smartPhone?.findContact?.(characterName);
        const _worldbookRef = _contact?.bookName || '';
        const { imageUrl, seed } = await bridge.generate({
            model,
            positive: built.positive,
            negative: built.negative,
            width: built.width,
            height: built.height,
            steps: built.steps,
            cfg: built.cfg,
            sampler: built.sampler,
            scheduler: built.scheduler,
            seed: existingSeed,
            denoise: 1.0,
            pathContext: { worldbookName: _worldbookRef, characterName, category: 'ref' },
        });
        return { imageUrl, seed, faceSalt: salt, model };
    },

    classifyIntent: classifyMessage,

    /** 服装库：给没有画图条目的人配整套衣服（平时、场合、私下、健身、内衣）。 */
    wardrobeFor: (name, opt) => wardrobeFor(name, opt),
    palette: () => [...PALETTE],

    /**
     * 相册里的照片：按种类从姿势库里随机挑 count 个姿势，回 [{pose, zh, tags, outfit, level, man}]。
     * kind：daily 日常 / selfie 自拍 / private 私房 / sex 亲热 / mast 自慰 / expose 在外面（露出、在外面干、当众）/ sm 电击土下座。
     * 姿势库连不上时用内置的几个。
     */
    async albumShots(kind = 'daily', count = 3) {
        const n = Math.max(1, Math.min(12, Number(count) || 1));      // 匿名论坛叫她发帖一律 12 张，planShots 拿它补
        const FALLBACK = {
            daily: [['stand_front', '站着，正面对镜头', 'cowboy shot, standing, facing viewer, looking at viewer'], ['sit_chair', '坐着，正面', 'sitting, on chair, crossed legs, looking at viewer'], ['candid_walk_back', '走在前面回头', 'walking, from behind, looking back, full body, street']],
            selfie: [['selfie', '举着手机自拍', 'selfie, from above, upper body, looking at viewer'], ['mirror_selfie', '对着镜子自拍', 'mirror selfie, holding phone, standing, cowboy shot']],
            private: [['mirror_underwear', '对镜自拍，只穿内衣', 'mirror selfie, underwear only, standing, holding phone'], ['mirror_nude', '对镜自拍，脱光了', 'mirror selfie, completely nude, standing, holding phone, breasts, nipples, pussy'], ['spread_m', '张开腿', 'sitting, m legs, spread legs, pussy, nude']],
            mast: [['masturbate', '仰躺自慰，手伸在腿间', 'masturbation, fingering, lying, on back, spread legs, hand between legs, pussy, pussy juice, from above'], ['mast_breasts_only', '两只手揉着自己的奶子', 'masturbation, grabbing own breast, nipple tweak, breasts, nipples, topless, upper body'], ['mast_after_spent', '自慰事后瘫着', 'after masturbation, lying, on back, spread legs, nude, pussy, pussy juice, wet spot, sweat, from above']],
            sex: [['missionary_pov', '正常位', '1boy, pov, missionary, sex, vaginal, lying, on back, spread legs, from above, penis, hetero'], ['cowgirl_pov', '女上位', '1boy, pov, cowgirl position, girl on top, sex, vaginal, from below, hetero'], ['after_creampie', '事后', 'after sex, cum in pussy, cumdrip, lying, on back, spread legs, pussy, from above']],
            expose: [['expose_skirt_street', '夜里街边，他在旁边掀起她的裙子', '1boy, exhibitionism, public indecency, skirt lift, lifted by another, panties, standing, street, outdoors, night, faceless male, hetero'], ['pubsex_alley_behind', '小巷里扶着墙被后入', '1boy, public sex, exhibitionism, standing sex, sex from behind, vaginal, bent over, against wall, alley, outdoors, night, from side, faceless male, hetero'], ['crowd_flash_street', '街上当着一堆路人拉开大衣', 'crowd, onlookers, people watching, exhibitionism, public nudity, flashing, open coat, naked coat, breasts, nipples, pussy, standing, street, outdoors, full body']],
            sm: [['dogeza_nude', '全裸土下座', 'dogeza, completely nude, kneeling, bowing, head down, hands on floor, on floor, from above, full body'], ['shock_clamps_kneel', '反绑着跪着，奶头上夹着通电的乳夹', 'bdsm, nipple clamps, electrodes, wires, electric shock, bondage, bound wrists, arms behind back, kneeling, completely nude, breasts, nipples']],
        };
        const pickN = (arr, k) => arr.map(x => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]).slice(0, k);
        // 在外面露、在外面干的：穿着平时出门的那一身衣服（掀起、拨开、掏出来照 tag 画）；脱光了的不穿
        const outfitOf = (p) => (p.group === 'expose' ? (/(?<![a-z])(completely nude|naked coat)(?![a-z])/.test(p.tags || '') ? '' : '平时') : p.level === 'sfw' ? '平时' : p.level === 'suggestive' ? (/underwear|lingerie/.test(p.tags || '') ? '内衣' : '私下') : (/(?<![a-z])(nude|completely nude)(?![a-z])/.test(p.tags || '') ? '' : '私下'));
        let pool = [];
        try {
            const list = await poseList(sigPoseUrl());
            const all = list?.poses || [];
            const isSelfie = (p) => /^(selfie|mirror)/.test(p.key);
            if (kind === 'selfie') pool = all.filter(p => isSelfie(p) && p.level === 'sfw');
            else if (kind === 'private') pool = all.filter(p => !p.man && (p.group === 'tease' || p.group === 'solo') && !isForumOnlyPose(p.key));
            else if (kind === 'mast') pool = all.filter(p => p.group === 'mast' || (p.group === 'solo' && /^(masturbate|self_finger|selfie_finger)/.test(p.key)));
            else if (kind === 'sex') pool = all.filter(p => p.man && ['fore', 'sex', 'oral', 'after'].includes(p.group)).concat(all.filter(p => p.group === 'after' && !p.man)).filter(p => !isForumOnlyPose(p.key));
            else if (kind === 'expose' || kind === 'sm') pool = all.filter(p => p.group === kind && !isForumOnlyPose(p.key));
            else pool = all.filter(p => p.group === 'daily' && p.level === 'sfw' && !/^(sneak|meet)_/.test(p.key) && !/barbell|dumbbell|treadmill|yoga|squat_rack/.test(p.key));
        } catch { pool = []; }
        const out = [];
        for (const p of pickN(pool, n)) {
            const full = await poseGet(sigPoseUrl(), p.key);
            const tags = full?.tags || p.tags || '';
            out.push({ pose: p.key, zh: p.name, tags, level: p.level, man: !!p.man, outfit: outfitOf({ ...p, tags }) });
        }
        if (!out.length) {
            for (const [pose, zh, tags] of pickN(FALLBACK[kind] || FALLBACK.daily, n)) {
                const level = ['sex', 'mast', 'expose', 'sm'].includes(kind) || /nude|pussy/.test(tags) ? 'explicit' : kind === 'private' ? 'suggestive' : 'sfw';
                out.push({ pose, zh, tags, level, man: /1boy/.test(tags), outfit: outfitOf({ level, tags, group: kind === 'expose' ? 'expose' : '' }) });
            }
        }
        // 要的张数比挑得出的姿势多：从头再轮一遍
        for (let i = 0; out.length < n && out.length; i++) out.push({ ...out[i % out.length] });
        return out.slice(0, n);
    },

    /**
     * 0.23.0 他叫她发帖、没附图：照他说的话从姿势库里排 n 张（1 / 3 / 6 / 9）。
     * 回 [{pose, zh, tags, outfit, level, man}]；outfit 是她那几套衣着的名字（不穿的是 ''，tags 里带 completely nude）。
     * 模型没排出来、姿势库连不上时，照他话里的词挑一种相册顶上（albumShots）。
     * @param {object} o
     * @param {string} o.who 人名  @param {string} o.text 他的原话  @param {number} o.n 张数
     * @param {string} o.platform moments | forum | xhs | dark
     */
    async planShots({ who = '', text = '', n = 3, platform = 'moments' } = {}) {
        const count = Math.max(1, Math.min(12, Number(n) || 3));      // 匿名论坛一律 12 张
        const ctx = getContext();
        let card = null;
        try { card = findWoman(await loadAnchors(), who); } catch { /* 没有世界书 */ }
        const outfits = card?.outfits || {};
        const outfitNames = Object.keys(outfits);
        let out = [];
        try {
            await ensureComfy();
            const list = await poseList(sigPoseUrl());
            if (list?.poses?.length) {
                // 匿名论坛、他话里带露骨词的：给露出、自慰、亲热那几组；别的只给日常和撩人
                const hot = platform === 'dark' ? `${text} 小穴` : text;
                const menu = poseMenuText(list, { text: hot || '日常' });
                const req = buildPlanRequest({ name: who, userName: ctx.name1 || '他', outfits, text, n: count, platform, menu });
                const whole = (t) => String(t ?? '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
                const raw = await ctx.generateRaw({ prompt: whole(req.user), systemPrompt: whole(req.system), responseLength: 4000 });
                const picked = parsePlanReply(raw, { poseKeys: new Set(list.poses.map(p => p.key)), outfitNames, n: count });
                if (!picked.length) console.warn(`[${EXT}] 排照片：模型回的不是能用的 JSON`, raw);
                for (const it of picked) {
                    const p = await poseGet(sigPoseUrl(), it.pose);
                    if (!p?.tags) continue;
                    // 朋友圈：他没明说要露，露点和做爱的姿势不要
                    if (platform === 'moments' && p.level === 'explicit' && fallbackKind(text) === 'daily') continue;
                    const bare = it.nude || (p.level === 'explicit' && !it.outfit && /(?<![a-z])(nude|completely nude)(?![a-z])/.test(p.tags));
                    const tags = cleanTags([p.tags, it.extra.join(', '), bare ? 'completely nude' : ''].filter(Boolean).join(', '));
                    out.push({ pose: p.key, zh: it.zh || p.name, tags, outfit: bare ? '' : (it.outfit || outfitNames[0] || ''), level: p.level, man: !!p.man });
                }
            }
        } catch (e) {
            console.warn(`[${EXT}] 排照片时出错，照他话里的词挑一种相册顶上`, e);
        }
        if (out.length < count) {
            const have = new Set(out.map(x => x.pose));
            const more = await window.smartImageGen.albumShots(fallbackKind(text, platform), count);
            for (const sh of more) {
                if (out.length >= count) break;
                if (have.has(sh.pose)) continue;
                have.add(sh.pose);
                out.push({ ...sh, tags: sh.outfit || /(?<![a-z])(nude|completely nude)(?![a-z])/.test(sh.tags) || sh.level === 'sfw' ? sh.tags : `${sh.tags}, completely nude` });
            }
        }
        console.log(`[${EXT}] 排照片 ${who}｜${platform}｜要 ${count} 张，排出 ${out.length} 张：${out.map(x => x.pose).join('、')}`);
        return out.slice(0, count);
    },

    /**
     * 0.23.0 群里的多人照片：从姿势库"多人"那一组里按先后（开头、中间、收尾）挑 n 张。
     * cast：ffm 两女一男 / fffm 三女一男 / mmf 一女两男 / mmmf 一女一群男人。
     * 回 [{pose, zh, tags, cast, level}]；姿势库连不上回 []。
     */
    async castShots(cast = 'ffm', n = 3) {
        try {
            await ensureComfy();
            const list = await poseList(sigPoseUrl(), { force: true });
            const all = (list?.poses || []).filter(p => p.cast);
            // 三女一男的姿势少，不够的拿两女一男的补；一女两男没有收尾的，拿"一群男人"里射了以后的那几张补
            let pool = all.filter(p => p.cast === cast);
            const full = [];
            for (const p of pool) { const d = await poseGet(sigPoseUrl(), p.key); if (d?.tags) full.push({ ...p, tags: d.tags }); }
            if (cast === 'mmf') {
                for (const p of all.filter(x => x.cast === 'mmmf')) { const d = await poseGet(sigPoseUrl(), p.key); if (d?.tags && /bukkake|after gangbang/.test(d.tags)) full.push({ ...p, tags: d.tags }); }
            }
            return pickStaged(full, Math.max(1, Math.min(6, Number(n) || 3))).map(p => ({ pose: p.key, zh: p.name.replace(/^[^：]*：/, ''), tags: p.tags, cast: p.cast, level: p.level }));
        } catch (e) {
            console.warn(`[${EXT}] 多人的姿势没取到`, e);
            return [];
        }
    },

    /** smart-phone 里换了生图模型：这边的画风跟着走（聊天楼层上的调色板按钮也用同一套）。 */
    onPhoneModel(model) {
        const s = sigSettings();
        if (model === REAL_AUTO) s.style = 'real';
        else if (ANIME_MODELS.includes(model)) { s.style = 'anime'; s.animeModel = model; }
        else return;
        saveSettingsDebounced();
        $('#sig_style').val(s.style).trigger('change');
        $('#sig_anime_model').val(s.animeModel);
    },
};

// ── 手机里的图排队画（lib/gen-queue.js）──
// 三个入口都改成"排上队、轮到了才拼提示词定模型"：换模型以后排着的图自然用新模型；
// 正在画的那张由 modelSwitched() 停下，短信和帖子里的图按新模型重画，抽形象的报 err.modelSwitched 让手机插件自己安排。
{
    const api = window.smartImageGen;
    const rawPic = api.generateFromPicTag.bind(api);
    const rawGroup = api.generateGroupPicTag.bind(api);
    const rawRef = api.generateReferenceImage.bind(api);
    // 先编后画（lib/cond-warm.js）：一帖的图是同一刻排上来的，轮到头一张时把排着的几张的提示词一次编完，再连着画
    const warmDeps = {
        ensureComfy: () => ensureComfy(),
        snapshot: () => JSON.stringify(getContext().chatMetadata?.sig_wear_phone || null),
        restore: (snap) => { const meta = getContext().chatMetadata; if (meta && snap !== undefined) { const v = JSON.parse(snap); if (v) meta.sig_wear_phone = v; else delete meta.sig_wear_phone; } },
    };
    // 画到一半刷新了页面（12-20 手机实测）：ComfyUI 那边那张其实画完了，重开以后轮到同一个标签，先按记着的任务号去取，取到了就不重画
    // （lib/submitted.js；只在头一轮试，换模型重画的那几轮不取，免得拿回旧模型画的；点了"重画"的不取）
    const recoverPic = async (key) => {
        if (!submittedHas(key)) return null;
        try {
            const bridge = trackBridge(new ComfyUIBridge({ baseUrl: await ensureComfy() }));
            const got = await recoverSubmitted(bridge, key);
            if (!got) return null;
            if (got.cleanUrl) await noteCleanCopy(got.imageUrl, got.cleanUrl);
            console.log(`[${EXT}] 刷新前交给 ComfyUI 的那张已经画好了（任务 ${got.promptId}），直接拿来，不重画`);
            return got.imageUrl;
        } catch (e) {
            if (e?.stopped) throw e;
            return null;
        }
    };
    api.generateFromPicTag = (tag, opt) => {
        const it = notePic(rawPic, tag, opt);
        const key = picKey(tag);
        let first = !opt?.hint?.reroll;
        const p = enqueue(async () => {
            if (first) { first = false; const got = await recoverPic(key); if (got) return got; }
            return drawWarm(it, warmDeps);
        }, { restart: true, label: '手机配图', key });
        p.then(() => dropPic(it), () => dropPic(it));
        return p;
    };
    api.generateGroupPicTag = (tag, opt) => {
        const key = picKey(tag);
        let first = !opt?.hint?.reroll;
        return enqueue(async () => {
            if (first) { first = false; const got = await recoverPic(key); if (got) return got; }
            return rawGroup(tag, opt);
        }, { restart: true, label: '合影', key });
    };
    // 12-20 手机插件暗格帖子写好就排队画、一次只交一张（smart-phone lib/dark-draw.js）：这一帖的几张先试拼、一次编完留着，不画。
    // list = [{ tag, opt }]，opt 跟之后真画时传给 generateFromPicTag 的一样。排在画图那条队里（试拼时不能有别的图在拼）。
    // 文字编码器在模型文件里的模型（SDXL 那些）、电脑上没装节点的：bridge.warm 什么都不做。回 { planned, texts, warmed }
    api.warmPicTags = (list = []) => enqueue(() => warmList((list || []).map(x => ({ raw: rawPic, tag: x.tag, opt: x.opt })), warmDeps), { restart: false, label: '先编提示词', pic: false });
    /** 画这几个人的模型里有没有值得先编的（文字编码器单独一个文件、电脑上装了节点）。手机插件拿它定要不要等一批帖子写完再一起编。 */
    api.canWarmFor = async (names = []) => {
        const models = [...new Set(Object.values(await api.modelsForContacts(names || [])).filter(Boolean))];
        if (!models.length) return true;
        const base = await ensureComfy();
        for (const m of models) if (await warmableModel(base, m)) return true;
        return false;
    };
    api.generateReferenceImage = (opt) => enqueue(async () => {
        const phoneModel = window.smartPhone?.getCurrentModel?.() || '';   // 轮到它的这一刻手机里选的是哪个模型
        const out = await rawRef(opt);
        return { ...out, phoneModel };
    }, { restart: false, label: `抽形象 ${opt?.characterName || ''}` });
    /** 照手机里现在选的模型，这些人各自实际用哪个模型画（真人照片按族裔分亚裔模型、欧美模型）。名字 → 模型 id。 */
    api.modelsForContacts = async (names = []) => {
        let anchors = [];
        try { anchors = await loadAnchors(); } catch { /* 没有世界书 */ }
        const out = {};
        for (const n of names) {
            if (n === '__self__') { out[n] = phoneModel(userMan(), false); continue; }   // v28-U8 男主自己
            const c = window.smartPhone?.findContact?.(n);
            const who = findWoman(anchors, n) || manOfContact(anchors, n, c?.anchor?.prompt || '');
            out[n] = phoneModel(who, /blonde|caucasian|european|american|latina|dark skin/i.test(c?.anchor?.prompt || ''));
        }
        return out;
    };
    // v27-R 网友、暗格楼主的族裔（smart-phone 的 lib/net-race.js）：分哪一边用这里的 raceInfo，卡里人物的族裔分布从画图条目读
    /** 族裔 → { asian, phrase }（亚裔模型那边还是欧美模型那边）。 */
    api.raceInfo = (race) => raceInfo(race);
    /** 卡里每个有画图条目的人：[{ name, alias, race, male }]（不含网友）。 */
    api.cardRaces = async () => {
        let anchors = [];
        try { anchors = await loadAnchors(); } catch { /* 没有世界书 */ }
        return anchors.filter(a => !a.extra).map(a => ({ name: a.name, alias: a.alias || [], race: a.race || '', male: !!a.male }));
    };
    /** 手机里换了画图模型（或者换了真人模型的分配）：正在画的那张立刻停下。 */
    api.modelSwitched = () => modelSwitched();
    // 排队信息（lib/stop-all.js）：{ running, waiting, direct, total, busy, stops, epoch }；direct = 聊天楼层上正在画的
    api.queueInfo = () => drawInfo();
    /** 排队有变化时回调 fn(info)，订上先回调一次；返回取消订阅的函数。也发 window 事件 'smartImageGen:queue'。 */
    api.onQueueChange = (fn) => onDrawChange(fn);
    /** 一键停止所有画图（手机里排着的、正在画的、聊天楼层上的），回 { stopped, … }；停完发 window 事件 'smartImageGen:stopped'。 */
    api.stopAll = (opt) => stopAllDrawing(opt);
}

// ── 匿名论坛"去码"（lib/unmask.js）──
// unmaskCheck(url)：读 PNG 里记着的工作流，看这张有没有黑条（不画图）→ { bar, clean?, same?, gone?, offline?, fail? }
// unmaskRedraw(url)：老图照原来的工作流去掉黑条节点重画，排在手机配图那条队里 → { clean } | { fail } | { error }
window.smartImageGen.unmaskCheck = (url) => unmaskCheck(url, { ensureComfy });
window.smartImageGen.unmaskRedraw = (url) => unmaskRedraw(url, { enqueue, trackBridge, ensureComfy, ComfyUIBridge, templates: workflowTemplates });

// ── 手机插件（smart-phone）里的配图：卡里有画图条目的人 ──

const REAL_AUTO = 'real_auto';
const PHONE_EXPLICIT = /(?<![a-z])(nipples?|pussy|penis|sex|vaginal|anal|fellatio|paizuri|handjob|footjob|cum|nude|naked|topless|bottomless|breasts out|spread pussy|masturbation|fingering|cunnilingus|areolae?)(?![a-z])/;
const PHONE_SUGGESTIVE = /(?<![a-z])(panties|bra|lingerie|underwear|cleavage|see-through|skirt lift|shirt lift|dress lift|undressing|bikini|swimsuit|towel|ass focus|cameltoe|nightgown|garter belt|thong|babydoll|negligee|naked apron|bathing|showering)(?![a-z])/;

/** smart-phone 里选的模型实际用哪个。选的是"真人（自动）"时：有画图条目的按族裔分，没有的看着像不像欧美人。 */
function phoneModel(who = null, looksWestern = false) {
    const s = sigSettings();
    const pm = window.smartPhone?.getCurrentModel?.();
    const ok = (id, fb) => (workflowTemplates[id] ? id : fb);
    // 男人不按岁数分（"亚裔长辈用欧美模型"那一项是给熟妇的脸定的）
    if (pm === REAL_AUTO) return who && !who.guess ? realModelFor(raceInfo(who.race).asian, who.male ? 0 : (who.age || 0)) : realModelFor(!looksWestern);
    return ok(pm, ok(s.fallbackModel, 'nova_orange_xl'));
}

/** 用户最近在手机里发的那句话（聊天记录里那一楼是一长段指令，真话夹在"=== user 消息 ==="中间）。 */
function latestPhoneUserText() {
    const chat = getContext().chat || [];
    for (let i = chat.length - 1; i >= 0 && i >= chat.length - 6; i--) {
        const m = chat[i];
        if (!m?.is_user) continue;
        const hit = String(m.mes || '').match(/===\s*user\s*消息\s*===\s*([\s\S]*?)\s*===\s*完\s*===/);
        return hit ? hit[1].slice(0, 300) : '';
    }
    return '';
}

// 手机里每个人现在穿哪一套：记在这个聊天的 metadata 里（每出一张认出了衣着的图就更新）
function phoneWearGet(name) {
    return getContext().chatMetadata?.sig_wear_phone?.[name] || null;
}

function phoneWearSet(name, outfit) {
    const ctx = getContext();
    const meta = ctx.chatMetadata;
    if (!meta) return;
    if (!meta.sig_wear_phone || typeof meta.sig_wear_phone !== 'object') meta.sig_wear_phone = {};
    if (meta.sig_wear_phone[name]?.outfit === outfit) return;
    meta.sig_wear_phone[name] = { outfit, at: Date.now() };
    (ctx.saveMetadataDebounced || ctx.saveMetadata)?.();
}

/**
 * 网上认识的人，脸不能跟卡里的固定角色撞（12-18 用户定）。
 * 脸是按"名字 + 形象的种子"从几样脸型、眼型里挑的，卡里七八十个人，新来的人挑到的那一套有三成会跟其中一个差不多。
 * 这里拿她的脸跟卡里同一族裔的女人挨个比，撞了就换一套（faceOf 的 bump）。
 * 算过的记在设置里（名字 + 种子 → 编号）：后面的图都用同一套，固定角色以后换了形象也不会让她的脸跟着变。
 * @returns {Promise<number>} 0 = 原来那一套
 */
async function netFaceBump(who, salt) {
    if (!who?.extra || who.male) return 0;
    const s = sigSettings();
    if (!s.netFace || typeof s.netFace !== 'object') s.netFace = {};
    const key = `${who.name}#${salt || 0}`;
    if (Number.isInteger(s.netFace[key])) return s.netFace[key];
    let pick = { bump: 0, worst: 0, like: '' };
    try {
        const asian = !!raceInfo(who.race).asian;
        const others = (await loadAnchors()).filter(a => !a.extra && !a.male && !!raceInfo(a.race).asian === asian).map((a) => {
            const c = window.smartPhone?.findContact?.(a.name)?.anchor;
            const has = !!c?.referenceImage || !!c?.refs?.[c?.refKey]?.lost;
            return faceSig(a, { asian, salt: has ? (c.face ?? c.seed ?? 0) : 0 });
        });
        pick = clearBump(who, { asian, salt }, others);
        console.log(`[${EXT}] 网友 ${who.name} 的脸：跟卡里 ${others.length} 个人比过，用第 ${pick.bump} 套；最像的是 ${pick.like || '（没有）'}，${pick.worst} 分（${FACE_CLASH} 分算撞脸）`);
    } catch (e) {
        console.warn(`[${EXT}] 网友的脸没比成，用原来那一套`, e);
    }
    s.netFace[key] = pick.bump;
    saveSettingsDebounced();
    return pick.bump;
}

/**
 * 0.23.0 几个人同框的图（群里的合影、多女一男）：这几个人里卡里有画图条目的女人不少于两个时走这里——
 * 头一个当主角（长相写全），第二、第三个带最认得出的几样；衣服各穿各上回记下的那一套（没记过就平时那一身衣服），
 * 画面写了脱光的都脱光；姿势照 pic 标签上的 pose，没有就拿 tag 去姿势库配（库里"多人"那一组）。
 * @returns {Promise<string|null>} 图的地址；人不够两个返回 null（调用方走老路）
 */
async function groupPicViaCard({ picTag, aiPrompt, subjects = [], contacts = [], hint = {} }) {
    let anchors = [];
    try { anchors = await loadAnchors(); } catch { return null; }
    const women = [], named = [];
    for (const n of subjects) {
        // 聊天里新认识的人（有陌生人锚）只认同名的，不按包含关系认成卡里名字相近的人（v28-U5）
        const fresh = !!window.smartPhone?.getStrangerAnchor?.(getContext().chatId || 'default', n);
        const a = fresh ? (anchors.find(x => !x.male && x.name === n) || null) : findWoman(anchors, n);
        if (a && !a.male && !women.includes(a)) { women.push(a); continue; }
        // 同框的是卡里的男人（黄子豪、男网友）：记下来，画面里的男人就是他（原来他被跳过，两个人的合照里没有他、只剩她，12-19）
        const c0 = a ? null : (contacts.find(x => x.name === n) || window.smartPhone?.findContact?.(n));
        const m = a ? null : manOfContact(anchors, n, c0?.anchor?.prompt || '');
        if (m && !named.some(x => x.name === m.name)) named.push({ ...m, faceSalt: manSaltOf(c0) });   // v27-R 同框时也写他那套脸
    }
    if (women.length < 2 && !(women.length === 1 && named.length)) return null;
    const [who, also = null, also2 = null] = women;

    const raw = String(aiPrompt || '').replace(/@@STAGE:[^@]*@@/gi, '').toLowerCase();
    const castAttr = ((picTag.match(/\scast\s*=\s*"([^"]*)"/i) || [])[1] || '').trim();
    let tags = cleanTags(dropEyeBarTags(raw));
    const nude = /(?<![a-z])(completely nude|nude|naked)(?![a-z])/.test(tags);
    const wearOf = (w) => {
        if (nude) return 'completely nude';
        const names = Object.keys(w.outfits);
        const last = phoneWearGet(w.name)?.outfit || '';
        const o = (last && w.outfits[last]) ? last : (names[0] || '');
        return o ? w.outfits[o] : '';
    };
    const wear = wearOf(who), wear2 = also ? wearOf(also) : '', wear3 = also2 ? wearOf(also2) : '';
    const menN = named.length ? Math.max(named.length, menCount(raw, castAttr)) : menCount(raw, castAttr);
    const man = named.length === 1 && menN === 1 ? named[0] : menN ? userMan() : null;
    const all = `${wear}, ${tags}`;
    const level = PHONE_EXPLICIT.test(all) ? 'explicit' : PHONE_SUGGESTIVE.test(all) ? 'suggestive' : 'sfw';
    const c = contacts.find(x => x.name === who.name) || window.smartPhone?.findContact?.(who.name);
    const hasLook = !!c?.anchor?.referenceImage || !!c?.anchor?.refs?.[c?.anchor?.refKey]?.lost;
    const faceSalt = hasLook ? (c.anchor.face ?? c.anchor.seed ?? 0) : 0;
    const scene = { who, also, also2, man, men: menN, level, outfit: '', wear, wear2, wear3, scene: tags || 'group photo, looking at viewer', caption: '', faceSalt, faceBump: await netFaceBump(who, faceSalt) };

    const model = phoneModel(who);
    await ensureComfy();
    // 第 8 条：他跟这张图的模型不是一边 → 只用不露他脸的画法（脸对脸的 tag 拿掉、会露脸的姿势换掉）
    const cross = isCrossMan(man, model);
    if (cross) { scene.manCross = true; tags = dropFaceToFace(tags); scene.scene = tags || 'group photo, looking at viewer'; }
    const order = ['sfw', 'suggestive', 'explicit'];
    const poseKey = ((picTag.match(/\spose\s*=\s*"([^"]*)"/i) || [])[1] || '').trim();
    let p = poseKey ? await poseGet(sigPoseUrl(), poseKey) : null;
    if (!p?.caption && isSentenceModel(model) && tags) {
        const head = [also2 ? '3girls' : also ? '2girls' : '1girl', menN >= 3 ? 'multiple boys' : menN === 2 ? '2boys' : menN === 1 ? '1boy' : ''].filter(Boolean).join(', ');
        p = await poseMatch(sigPoseUrl(), { tags: `${head}, ${tags}`, level, man: !!man });
    }
    if (cross) p = await crossPose(p, picTag);
    if (p?.caption) {
        scene.pose = p.key || poseKey;
        scene.frame = p.frame || '';
        scene.canvas = p.canvas || '';
        scene.poseTags = p.tags || '';
        if (p.man && !scene.man) { scene.man = userMan(); scene.men = 1; }
        if (order.indexOf(p.level) > order.indexOf(scene.level)) scene.level = p.level;
        if (isSentenceModel(model)) {
            const used = new Set(String(p.tags || '').split(',').map(t => t.trim()));
            const rest = tags.split(', ').filter(t => t && !used.has(t));
            scene.caption = `${p.caption}${rest.length ? ` Other details: ${rest.join(', ')}.` : ''}`;
        }
    }
    const built = composeScene(scene, model);
    console.log(`[${EXT}] 手机配图（同框）${women.map(w => w.name).join('、')}${menN ? `＋${menN >= 3 ? '几个' : menN}男` : ''}｜${MODEL_LABELS[model] || model}｜${scene.level}${scene.pose ? `｜姿势：${scene.pose}` : ''}｜${tags}`);
    const bridge = trackBridge(new ComfyUIBridge({ baseUrl: await ensureComfy() }));
    const { imageUrl } = await bridge.generate({
        model, positive: built.positive, negative: built.negative, width: built.width, height: built.height,
        steps: built.steps, cfg: built.cfg, sampler: built.sampler, scheduler: built.scheduler,
        seed: Number(globalThis.__sigDebug?.seed) || null, denoise: 1.0,
        pathContext: { worldbookName: c?.bookName || currentBookName(), characterName: [...women, ...named].map(w => w.name).join('+').slice(0, 60), category: 'group_photo' },
        lorasApplied: built.lorasApplied,
    });
    return imageUrl;
}

/**
 * 手机里某个联系人发的图，卡里有她的画图条目：长相和衣着用条目的，聊天模型写的 tag 当画面。
 * 她穿哪一套：pic 标签上的 outfit 属性 → 没写、tag 里也没写别的衣服，就接着穿上回记下的那一套 → 都没有就平时那一身衣服。
 * @returns {Promise<string|null>} 图的地址；卡里没有这个人返回 null（调用方走老路）
 */
async function phonePicViaCard({ contact, aiPrompt, picTag, hint, forceSfw, withMan = null }) {
    let who = null;
    try { who = findWoman(await loadAnchors(), contact.name); } catch { return null; }
    // 发图的是个男人（黄子豪、男网友）：男人那一套（manPicViaCard）
    if (!who) return withMan ? null : manPicViaCard({ contact, aiPrompt, picTag, hint, forceSfw });

    const raw = String(aiPrompt || '').toLowerCase();
    const names = Object.keys(who.outfits);
    const last = phoneWearGet(who.name)?.outfit || '';
    // 她穿哪一套：聊天模型写的衣服 tag 跟卡里几套对一对（用户刚发的话里点了哪套的名字也算），对上就用卡里那一套的写法
    const attr = ((picTag.match(/\soutfit\s*=\s*"([^"]*)"/i) || [])[1] || '').trim();
    const said = forceSfw ? '' : latestPhoneUserText();
    let m = matchOutfit(who, aiPrompt, { hintText: said, last });
    // 服装库给她换过款的那几套：聊天模型照卡里的文字写衣服，跟原来的写法对得上也算穿的是这一套（画的时候用换过的）
    if (!m.outfit && who.outfitsOrig) {
        const m0 = matchOutfit({ outfits: who.outfitsOrig }, aiPrompt, { hintText: said, last });
        if (m0.outfit) m = m0;
    }
    let outfit = (attr && (names.find(k => k === attr) || names.find(k => attr.includes(k) || k.includes(attr)))) || m.outfit;
    if (forceSfw) {
        // 朋友圈这类公开的帖子：不拿私下、内衣那几套去发，也不改"她现在穿哪套"的记录
        if (outfit && (PHONE_SUGGESTIVE.test(who.outfits[outfit]) || PHONE_EXPLICIT.test(who.outfits[outfit]))) outfit = '';
        if (!outfit && !m.custom) outfit = names[0] || '';
    } else if (outfit && hint?.source === 'darkforum') {
        // 匿名论坛上的照片是别的时候拍的，不改"她现在穿哪一身衣服"的记录
    } else if (outfit) {
        phoneWearSet(who.name, outfit);
    } else if (!m.custom) {
        // 模型没写衣服：接着穿上回那一套，没记过就平时那一身衣服
        outfit = (last && who.outfits[last]) ? last : (names[0] || '');
    }
    // 模型现写的衣服里的粉色换掉（用户这句话里自己点了粉色的不换）
    const picList = outfit ? m.tags : splitTags(aiPrompt);
    let tags = cleanTags((/粉/.test(said) ? picList : recolorPinkInTags(picList, who.name)).join(', '));
    // v28-U8 当面相处的场景图：镜头是他的眼睛，不是她拍给他的照片——自拍、举着手机这类 tag 拿掉，下面配姿势时也不配自拍的
    const meetScene = hint?.source === 'meet';
    if (meetScene) tags = tags.split(', ').filter(t => t && !/^(selfie|mirror selfie|mirror|holding phone|phone|cellphone|smartphone|taking photo|holding camera|reflection)$/.test(t)).join(', ');
    // 黑条遮眼：tag 里写了 bar censor / pic 标签上写了 hide="bar"。这几个 tag 不进提示词，出图以后在 ComfyUI 里画上去
    const hideAttr = ((picTag.match(/\shide\s*=\s*"([^"]*)"/i) || [])[1] || '').trim();
    let wantBar = !forceSfw && (hideAttr === 'bar' || wantsEyeBar(tags));
    tags = dropEyeBarTags(tags);
    // 挡脸的办法跟姿势对不上的（身子正对镜头却写了背对、脸埋着、头发盖住脸）：照常画脸，出图以后打黑条
    if (!forceSfw && faceHiddenTags(tags)) {
        const fixed = fixFaceHide(tags);
        if (fixed.bar) { tags = fixed.tags; wantBar = true; }
    }
    if (forceSfw) tags = tags.split(', ').filter(t => !PHONE_EXPLICIT.test(t) && !PHONE_SUGGESTIVE.test(t)).join(', ');
    const nude = !forceSfw && /(?<![a-z])(completely nude|nude|naked)(?![a-z])/.test(tags);
    const wear = nude ? 'completely nude' : (outfit ? who.outfits[outfit] : '');
    // 画面要露出下身、她身上又穿着内裤（或者连体的泳衣、连裤袜）：聊天模型没写这件怎么处理时，补上"拨到一边"。
    // 不补的话"穿着丁字裤"和"露出小穴"一起给模型，十个模型里六个照样把内裤画在上面（12-17 把模型全跑一遍时发现的）。
    if (!forceSfw && !nude && /(?<![a-z])(pussy|spread pussy|anus|vaginal|anal|cumdrip|cum in pussy)(?![a-z])/.test(tags)
        && !/(?<![a-z])(no panties|panties aside|panty pull|panties pull|pantyhose pull|bottomless|clothing aside|thong aside|swimsuit aside|leotard aside|torn pantyhose|torn clothes)(?![a-z])/.test(tags)) {
        if (/(?<![a-z])(leotard|swimsuit|one-piece|bodysuit|pantyhose)(?![a-z])/.test(wear)) tags = `${tags}, clothing aside`;
        else if (/(?<![a-z])(panties|thong|g-string|panty|briefs|bikini)(?![a-z])/.test(wear)) tags = `${tags}, panties aside`;
    }

    const all = `${wear}, ${tags}`;
    const level = forceSfw ? 'sfw' : PHONE_EXPLICIT.test(all) ? 'explicit' : PHONE_SUGGESTIVE.test(all) ? 'suggestive' : 'sfw';
    // 男人有几个（多男一女：2boys、gangbang、spitroast 这类；pic 标签上的 cast="mmf" 也算）
    const castAttr = ((picTag.match(/\scast\s*=\s*"([^"]*)"/i) || [])[1] || '').trim();
    // withMan：他（黄子豪、男网友）发来的跟她在一起的照片，画面里的男人是他，不是男主
    const menN = withMan ? Math.max(1, forceSfw ? 1 : menCount(raw, castAttr)) : (forceSfw ? 0 : menCount(raw, castAttr));
    const man = withMan && menN === 1 ? withMan : menN ? userMan() : null;
    // 脸型五官跟着她现在这张形象的种子走（没抽过形象就只按名字）
    // 形象的图在电脑上被删了、还没重画的（refs 里那一条标着 lost）：种子和脸的配法还留着，照原来的脸画
    const hasLook = !!contact?.anchor?.referenceImage || !!contact?.anchor?.refs?.[contact?.anchor?.refKey]?.lost;
    // 每个画图模型的形象是隔离的：换了模型、这个模型下还没抽过，就按名字配（0），不拿别的模型下的
    const faceSalt = hasLook ? (contact.anchor.face ?? contact.anchor.seed ?? 0) : 0;
    const scene = { who, also: null, man, men: menN, level, outfit, wear, wear2: '', scene: tags || DIRECT_SCENE, caption: '', faceSalt, faceBump: await netFaceBump(who, faceSalt) };

    const model = phoneModel(who);
    await ensureComfy();
    // 第 8 条：他（男网友、楼主）跟这张图的模型不是一边 → 只用不露他脸的画法（脸对脸的 tag 拿掉、会露脸的姿势换掉）
    const cross = isCrossMan(man, model);
    if (cross) { scene.manCross = true; tags = dropFaceToFace(tags); scene.scene = tags || DIRECT_SCENE; }
    // pic 标签上点了姿势（匿名论坛的套图、相册里的照片）：直接按编号取，重画也还是这个姿势
    const poseKey = ((picTag.match(/\spose\s*=\s*"([^"]*)"/i) || [])[1] || '').trim();
    const fixedPose0 = poseKey ? await poseGet(sigPoseUrl(), poseKey) : null;
    const fixedPose = cross ? await crossPose(fixedPose0, picTag) : fixedPose0;
    if (fixedPose?.caption) {
        scene.pose = fixedPose.key || (fixedPose === fixedPose0 ? poseKey : '');
        scene.frame = fixedPose.frame || '';
        scene.canvas = fixedPose.canvas || '';
        scene.poseTags = fixedPose.tags || '';
        if (fixedPose.man && !scene.man) { scene.man = userMan(); scene.men = 1; }
        if (fixedPose.cast === 'mmf' || fixedPose.cast === 'mmmf') scene.men = fixedPose.cast === 'mmf' ? 2 : 3;
        // 姿势本身是露出的，尺度跟上（不然"手伸进内裤"这类 tag 里没有露骨词的，会被当成日常照、加上"衣着整齐"那句）
        const order = ['sfw', 'suggestive', 'explicit'];
        if (!forceSfw && order.indexOf(fixedPose.level) > order.indexOf(scene.level)) scene.level = fixedPose.level;
        if (isSentenceModel(model)) {
            const used = new Set(String(fixedPose.tags || '').split(',').map(t => t.trim()));
            const rest = tags.split(', ').filter(t => t && !used.has(t));
            scene.caption = `${fixedPose.caption}${rest.length ? ` Other details: ${rest.join(', ')}.` : ''}`;
        }
    }
    // 读句子的模型：按这串 tag 去电脑上的姿势库配一段姿势的句子，剩下的 tag 跟在后面
    if (isSentenceModel(model) && tags && !scene.caption) {
        const p00 = await poseMatch(sigPoseUrl(), { tags: menN >= 2 ? `${menN === 2 ? '2boys' : 'multiple boys'}, ${tags}` : tags, level, man: !!man });
        const p0 = meetScene && p00 && /selfie|mirror/i.test(`${p00.key || ''} ${p00.tags || ''}`) ? null : p00;   // v28-U8 当面的场景图不配自拍的姿势
        const p = cross ? await crossPose(p0, picTag) : p0;
        if (p?.caption) {
            const used = new Set(String(p.tags || '').split(',').map(t => t.trim()));
            const rest = tags.split(', ').filter(t => !used.has(t));
            scene.pose = p.key;
            scene.poseTags = p.tags || '';
            scene.frame = p.frame || '';
            scene.canvas = p.canvas || '';
            scene.caption = `${p.caption}${rest.length ? ` Other details: ${rest.join(', ')}.` : ''}`;
        }
    }
    const built = composeScene(scene, model);
    console.log(`[${EXT}] 手机配图 ${who.name}｜${MODEL_LABELS[model] || model}｜${level}｜衣着：${outfit || '（按 tag）'}${scene.pose ? `｜姿势：${scene.pose}` : ''}｜${tags}`);
    const bridge = trackBridge(new ComfyUIBridge({ baseUrl: await ensureComfy() }));
    const category = ({ sms: 'sms', group: 'group', moments: 'moments', forum: 'forum', xhs: 'xhs', darkforum: 'forum', album: 'sms', meet: 'meet' })[String(hint.source || '').replace(/_(user|command)$/, '')] || 'misc';
    const { imageUrl, cleanUrl } = await bridge.generate({
        model, positive: built.positive, negative: built.negative, width: built.width, height: built.height,
        steps: built.steps, cfg: built.cfg, sampler: built.sampler, scheduler: built.scheduler,
        seed: Number(globalThis.__sigDebug?.seed) || null, denoise: 1.0,
        pathContext: { worldbookName: contact.bookName || (who.extra ? 'net_friends' : currentBookName()), characterName: who.name, category },
        lorasApplied: built.lorasApplied,
        // 匿名论坛：要黑条的画黑条；靠构图挡脸的（脸埋着、背对、头在画面外）万一画出了脸也补一条（safety）；
        // 用手、用鸡巴挡的，挡住了就不动，眼睛清清楚楚露出来了才补（leak）
        eyeBar: wantBar ? 'bar' : (hint?.source === 'darkforum' && !/\sface\s*=\s*"show"/i.test(picTag) && faceHiddenTags(tags) ? (handHidden(tags) ? 'leak' : 'safety') : ''),
    });
    // 打了黑条的：没黑条那一份的地址交给手机插件记着（匿名论坛"去码"，lib/unmask.js）
    if (cleanUrl) await noteCleanCopy(imageUrl, cleanUrl);
    return imageUrl;
}

/**
 * 联系人是个男人（黄子豪、男网友、长相写了 1boy 的）发来的图。
 *   · 画面里有女人、聊天里点了卡里哪个女人的名字：画她（照她的条目），画面里有男人的话那个男人是他；
 *   · 别的：画他自己（lib/man-look.js）。
 * 原来这种图走"没有画图条目的人"那条老路，拼出来一个字都没说他是男人，画成了女人（12-19）。
 * @returns {Promise<string|null>} 不是男人返回 null（调用方走老路）
 */
async function manPicViaCard({ contact, aiPrompt, picTag, hint, forceSfw }) {
    let anchors = [];
    try { anchors = await loadAnchors(); } catch { return null; }
    const man = manOfContact(anchors, contact.name, contact.anchor?.prompt || '');
    if (!man) return null;
    const raw = cleanTags(dropEyeBarTags(String(aiPrompt || '').toLowerCase()));
    if (tagsHaveWoman(raw)) {
        const said = `${hint?.context || ''}\n${forceSfw ? '' : latestPhoneUserText()}`;
        const her = findMentioned(anchors.filter(a => !a.male), said)[0]?.anchor;
        if (her) {
            const herContact = window.smartPhone?.findContact?.(her.name) || { name: her.name, anchor: {}, bookName: contact.bookName };
            const url = await phonePicViaCard({ contact: herContact, aiPrompt, picTag, hint, forceSfw, withMan: tagsHaveMan(raw) ? { ...man, faceSalt: manSaltOf(contact) } : null });
            if (url) return url;
        }
    }
    let tags = raw;
    if (forceSfw) tags = tags.split(', ').filter(t => !PHONE_EXPLICIT.test(t) && !PHONE_SUGGESTIVE.test(t)).join(', ');
    const nude = !forceSfw && /(?<![a-z])(completely nude|nude|naked)(?![a-z])/.test(tags);
    const level = forceSfw ? 'sfw' : PHONE_EXPLICIT.test(tags) ? 'explicit' : PHONE_SUGGESTIVE.test(tags) ? 'suggestive' : 'sfw';
    const hasLook = !!contact?.anchor?.referenceImage || !!contact?.anchor?.refs?.[contact?.anchor?.refKey]?.lost;
    const faceSalt = hasLook ? (contact.anchor.face ?? contact.anchor.seed ?? 0) : 0;
    const scene = { who: man, also: null, man: null, level, wear: nude ? 'completely nude' : manWear(man), scene: tags || DIRECT_SCENE, caption: '', faceSalt };
    const model = phoneModel(man, /blonde|caucasian|european|american|latina|dark skin/i.test(contact.anchor?.prompt || ''));
    const built = composeScene(scene, model);
    console.log(`[${EXT}] 手机配图（男）${man.name}｜${MODEL_LABELS[model] || model}｜${level}｜${tags}`);
    const bridge = trackBridge(new ComfyUIBridge({ baseUrl: await ensureComfy() }));
    const category = ({ sms: 'sms', group: 'group', moments: 'moments', forum: 'forum', xhs: 'xhs', darkforum: 'forum', album: 'sms' })[String(hint?.source || '').replace(/_(user|command)$/, '')] || 'misc';
    const { imageUrl } = await bridge.generate({
        model, positive: built.positive, negative: built.negative, width: built.width, height: built.height,
        steps: built.steps, cfg: built.cfg, sampler: built.sampler, scheduler: built.scheduler,
        seed: Number(globalThis.__sigDebug?.seed) || null, denoise: 1.0,
        pathContext: { worldbookName: contact.bookName || (man.extra ? 'net_friends' : currentBookName()), characterName: man.name, category },
        lorasApplied: built.lorasApplied,
    });
    return imageUrl;
}

// ────────────────────────────────────────────────────────────────────
// v0.14.0 按需画图
//
// 平时聊天不带任何画图提示词。人物的画图 prompt 放在卡的世界书里、名字以"画图·"开头、
// 关着的条目里（关着的条目不进聊天）。用户点楼层上的调色板按钮时才做三件事：
//   1. 读这张卡的画图条目，看这一楼提到了谁；
//   2. 单独调一次模型，问"画谁、此刻穿什么、画面是什么"（lib/scene-llm.js）；
//   3. 拼 prompt 发给 ComfyUI，图转存进酒馆，贴到这一楼上（存在 extra 里，不进提示词）。
// ────────────────────────────────────────────────────────────────────

const MODEL_LABELS = {
    nova_orange_xl: 'Nova Orange XL（最准，推荐）',
    nova_asian_il: 'Nova Asian IL（线条干净）',
    unholy_desire: 'Unholy Desire（光影好）',
    wai_anihentai: 'WAI AniHentai（脸好看，不大照办）',
    zenitt_anima: 'Aristo Zenitt（美漫，脸最西式）',
    atomico_anima: 'Atomico v7（美漫，线条干净）',
    asian_realism: 'Asian Coser v3（老模型，棚拍感）',
    lustify_v8: 'Lustify v8（老模型）',
    asianjugg_moss: 'Asians JuggerNauts（推荐，最快，脸好看）',
    jade_moss: 'Jade Moss v1.2（素人脸）',
    lox_realism_xl: 'Absolute Realism（推荐，最快，写真感）',
    retina_moss: 'RETINA NCT MOSS（最听体位，网红脸）',
    dirty_moss: 'Dirty Moss V3（听体位，像实拍）',
    yogi_moss: 'Stable Yogi Realism V2.5（网红娃娃脸，胸有晒痕）',
    moody_moss: 'Moody Moss Mix v7.2（出图最快）',
    paxsinica_moss: 'Moss-PaxSinica V3（东西方的脸都画）',
    realblend_moss: 'Realistic Blend MOSS（脸偏成熟）',
    clmd_anime_moss: 'MOSS 动漫 1.0（半厚涂）',
    lust_klein: 'LUST Klein 9B（慢，吃显存）',
};

function sigSettings() {
    return extension_settings[EXT];
}

const ANIME_MODELS = ['nova_orange_xl', 'nova_asian_il', 'unholy_desire', 'wai_anihentai', 'zenitt_anima', 'atomico_anima', 'clmd_anime_moss'];
// 三份列表各管各的：动漫、真人·亚裔、真人·欧美（和其他族裔）
// PaxSinica 两份都放：作者说它东西方审美都有，实测亚裔、欧美的脸都画得对
const REAL_ASIAN_ORDER = ['asianjugg_moss', 'jade_moss', 'moody_moss', 'paxsinica_moss', 'asian_realism'];
// GonzaLomo 12-19 深夜拿掉了（人物错乱太多），欧美默认暂时是 Absolute Realism
const REAL_WEST_ORDER = ['lox_realism_xl', 'dirty_moss', 'yogi_moss', 'retina_moss', 'realblend_moss', 'paxsinica_moss', 'lust_klein', 'lustify_v8'];
const REAL_ROUTES = ['auto', 'asian', 'west'];

// ── 第 8 条（12-20 晚，用户定的）：男人跟她不是同一类模型时，同框的图只用不露他脸的画法（lib/cross-man.js 开头有说明）──
const CROSS_LISTS = { asian: REAL_ASIAN_ORDER, west: REAL_WEST_ORDER };
function isCrossMan(man, model) { return crossManOf(man, model, CROSS_LISTS); }
/** 不露他脸的姿势：这个姿势本来就不露（只露身子、第一人称）原样返回；会露的换一个（同一个标签总换成同一个）。 */
async function crossPose(p, picTag) {
    const alt = crossPoseKey(p, picTag);
    if (!alt) return p;
    const q = await poseGet(sigPoseUrl(), alt).catch(() => null);
    if (q?.caption) { console.log(`[${EXT}] 他跟这张图的模型不是一边：姿势 ${p.key} 换成不露他脸的 ${alt}`); return { ...q, key: q.key || alt }; }
    return p;      // 换不成：照原姿势画，manCross 让提示词按"只露身子"写
}

/** 真人画风下这个人用亚裔模型还是欧美模型。asian = 这个人是不是亚裔（没有画图条目的陌生人是"看着像不像"）。 */
function realModelFor(asian, age = 0) {
    const s = sigSettings();
    const ok = (id, fb) => (workflowTemplates[id] ? id : fb);
    const route = REAL_ROUTES.includes(s.realRoute) ? s.realRoute : 'auto';
    const useAsian = route === 'asian' || (route === 'auto' && asian && !(s.realAsianElderWest && age >= 33));
    return useAsian ? ok(s.realAsianModel, 'jade_moss') : ok(s.realWestModel, 'lox_realism_xl');
}

/** 这个人物用哪个模型画：画风是动漫就用选定的动漫模型；是真人就按族裔分亚裔模型、欧美模型。 */
function sigModelFor(who) {
    const s = sigSettings();
    const ok = (id, fallback) => (workflowTemplates[id] ? id : fallback);
    if (s.style === 'real') return realModelFor(raceInfo(who?.race).asian, who?.age || 0);
    return ok(s.animeModel, ok(s.model, 'nova_orange_xl'));
}

// ComfyUI 的地址有两处记着（这里的设置、smart-phone 的设置），手机走热点时电脑的内网地址还会变。
// 所以用之前先试一下：现在这个连不上，就把两处记的和推送时写的线索挨个试，连得上的那个定下来、两处一起改。
let comfyResolved = '';

function sigComfyUrl() {
    return (comfyResolved || window.smartPhone?.getComfyuiUrl?.() || sigSettings().comfyuiUrl || '').replace(/\/+$/, '');
}

function adoptComfy(url) {
    const u = String(url || '').trim().replace(/\/+$/, '');
    if (!u) return;
    const s = sigSettings();
    comfyResolved = u;
    if (s.comfyuiUrl !== u) {
        s.comfyuiUrl = u;
        saveSettingsDebounced();
    }
    $('#sig_url').val(u);
    try {
        if (window.smartPhone?.getComfyuiUrl?.() !== u) window.smartPhone?.setComfyuiUrl?.(u);
    } catch { /* smart-phone 没装或是老版本 */ }
}

/** 返回一个连得上的 ComfyUI 地址；都连不上就返回现在记着的那个（后面的请求会报连不上）。 */
async function ensureComfy() {
    const cur = sigComfyUrl();
    if (cur && comfyResolved === cur && await probeComfy(cur, 2500)) return cur;
    const seen = new Set();
    const cands = [cur, sigSettings().comfyuiUrl, window.smartPhone?.getComfyuiUrl?.(), ...(await hintedHosts())]
        .map(u => String(u || '').trim().replace(/\/+$/, ''))
        .filter(u => u && !seen.has(u) && seen.add(u));
    for (const u of cands) {
        if (await probeComfy(u, 2000)) {
            if (u !== cur) console.log(`[${EXT}] ComfyUI 地址换成连得上的 ${u}（原来 ${cur || '空'}）`);
            adoptComfy(u);
            refreshPoseInfo(true);
            return u;
        }
    }
    return cur;
}

/** 电脑上姿势库（draw-poses MCP 服务）的地址。 */
function sigPoseUrl() {
    return poseToolUrl(sigComfyUrl(), sigSettings().poseUrl);
}

/**
 * 把从电脑上取来的姿势并进画面：镜头、姿势、体位用姿势库的，表情、衣服状态、地点用模型现写的。
 * 读句子的模型看 caption，读 tag 的模型看 scene，两样都并上。
 */
async function applyPose(scene, key) {
    if (!key) return null;
    const p = await poseGet(sigPoseUrl(), key);
    if (!p) return null;
    scene.pose = p.key;
    scene.poseName = p.name;
    scene.frame = p.frame || '';
    scene.canvas = p.canvas || '';
    if (p.caption) scene.caption = [p.caption, scene.caption].filter(Boolean).join(' ');
    if (p.tags) scene.scene = cleanTags(`${p.tags}, ${scene.scene || ''}`);
    // 姿势里有男人，画面就得有男人；姿势是露出的，尺度跟上
    if (p.man && !scene.man) scene.man = userMan();
    const order = ['sfw', 'suggestive', 'explicit'];
    if (order.indexOf(p.level) > order.indexOf(scene.level)) scene.level = p.level;
    return p;
}

// ── ComfyUI 地址：测试、自动找 ──

async function probeComfy(base, timeoutMs = 2500) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
        const r = await fetch(`${String(base).replace(/\/+$/, '')}/system_stats`, { signal: ctl.signal });
        return r.ok;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

// lib/hosts.js 里可以写上电脑的地址（["http://电脑IP:8188", ...]），给"自动找"当线索
async function hintedHosts() {
    return Array.isArray(HOSTS) ? HOSTS.filter(x => typeof x === 'string' && x) : [];
}

/** 找一个连得上的 ComfyUI：先试现在的地址和线索，再把它们所在的网段扫一遍。 */
async function findComfy(onProgress = () => {}) {
    const firsts = [...new Set([sigSettings().comfyuiUrl, ...(await hintedHosts()), 'http://127.0.0.1:8188'].filter(Boolean).map(u => u.replace(/\/+$/, '')))];
    for (const u of firsts) {
        onProgress(`试 ${u}`);
        if (await probeComfy(u)) return u;
    }
    const nets = [];
    for (const u of firsts) {
        const m = u.match(/^(https?:\/\/)(\d+\.\d+\.\d+)\.\d+(:\d+)?$/);
        if (m && m[2] !== '127.0.0' && !nets.some(n => n.net === m[2])) nets.push({ scheme: m[1], net: m[2], port: m[3] || ':8188' });
    }
    for (const n of nets) {
        onProgress(`扫 ${n.net}.x`);
        const ips = Array.from({ length: 254 }, (_, i) => `${n.scheme}${n.net}.${i + 1}${n.port}`);
        for (let i = 0; i < ips.length; i += 48) {
            const hits = await Promise.all(ips.slice(i, i + 48).map(async u => (await probeComfy(u, 2000)) ? u : null));
            const ok = hits.find(Boolean);
            if (ok) return ok;
        }
    }
    return '';
}

// ── 设置面板 ──

function injectSettingsPanel() {
    if ($('#sig_settings').length) return;
    const host = $('#extensions_settings2').length ? $('#extensions_settings2') : $('#extensions_settings');
    if (!host.length) return;
    const s = sigSettings();
    const optionsOf = (ids) => ids.filter(k => workflowTemplates[k]).map(k => `<option value="${k}">${MODEL_LABELS[k] || k}</option>`).join('');
    if (!workflowTemplates[s.animeModel]) s.animeModel = workflowTemplates[s.model] && ANIME_MODELS.includes(s.model) ? s.model : 'nova_orange_xl';
    // 0.16 起真人默认换成两个 MOSS 模型。老版本存下来的如果还是当时的默认（没动过），换过来；只换这一次，之后用户选什么就是什么
    if (!s.realDefaultsV16) {
        if (s.realAsianModel === 'asian_realism') s.realAsianModel = 'jade_moss';
        if (s.realWestModel === 'lustify_v8') s.realWestModel = 'lox_realism_xl';
        s.realDefaultsV16 = true;
        saveSettingsDebounced();
    }
    // 0.25 起亚裔默认换成 Asians JuggerNauts（12-19 用户对照后定的）。存下来的还是原来的默认 Jade 的，换过来；只换这一次
    if (!s.realDefaultsV25) {
        if (s.realAsianModel === 'jade_moss' && workflowTemplates.asianjugg_moss) s.realAsianModel = 'asianjugg_moss';
        s.realDefaultsV25 = true;
        saveSettingsDebounced();
    }
    if (!workflowTemplates[s.realAsianModel]) s.realAsianModel = 'jade_moss';
    if (!workflowTemplates[s.realWestModel]) s.realWestModel = 'lox_realism_xl';   // 存的是已经拿掉的模型（GonzaLomo）也走这儿
    if (!REAL_ASIAN_ORDER.includes(s.realAsianModel)) s.realAsianModel = 'jade_moss';
    if (!REAL_WEST_ORDER.includes(s.realWestModel)) s.realWestModel = 'lox_realism_xl';
    if (!REAL_ROUTES.includes(s.realRoute)) s.realRoute = 'auto';
    if (s.style !== 'real') s.style = 'anime';
    host.append(`
        <div id="sig_settings">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>画图（Smart Image Gen）</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <label class="checkbox_label" for="sig_enabled"><input type="checkbox" id="sig_enabled"><span>启用</span></label>
                    <label for="sig_url">ComfyUI 地址（电脑上 启动ComfyUI.bat 窗口里"手机端访问"那一行）</label>
                    <input id="sig_url" class="text_pole" type="text" placeholder="http://电脑IP:8188">
                    <div class="flex-container">
                        <div id="sig_test" class="menu_button">测试连接</div>
                        <div id="sig_find" class="menu_button">自动找</div>
                    </div>
                    <label for="sig_pose_url">姿势库地址（电脑上的 MCP 服务；留空 = 跟 ComfyUI 同一台电脑的 8189 端口）</label>
                    <div class="flex-container">
                        <input id="sig_pose_url" class="text_pole" type="text" placeholder="留空自动：http://电脑IP:8189/mcp">
                        <div id="sig_pose_test" class="menu_button">测试</div>
                    </div>
                    <small id="sig_pose_info"></small>
                    <label for="sig_style">画风</label>
                    <select id="sig_style" class="text_pole">
                        <option value="anime">动漫（所有人物都用下面选的动漫模型）</option>
                        <option value="real">真人（亚裔用亚裔模型，其他族裔用欧美模型）</option>
                    </select>
                    <label for="sig_anime_model">动漫模型</label>
                    <select id="sig_anime_model" class="text_pole">${optionsOf(ANIME_MODELS)}</select>
                    <label for="sig_real_asian">真人·亚裔人物用</label>
                    <select id="sig_real_asian" class="text_pole">${optionsOf(REAL_ASIAN_ORDER)}</select>
                    <label for="sig_real_west">真人·欧美和其他族裔人物用</label>
                    <select id="sig_real_west" class="text_pole">${optionsOf(REAL_WEST_ORDER)}</select>
                    <label for="sig_real_route">真人·谁用哪个</label>
                    <select id="sig_real_route" class="text_pole">
                        <option value="auto">按人物的族裔自动分（推荐）</option>
                        <option value="asian">所有人都用亚裔模型</option>
                        <option value="west">所有人都用欧美模型</option>
                    </select>
                    <label class="checkbox_label" for="sig_real_elder"><input type="checkbox" id="sig_real_elder"><span>真人·33 岁以上的亚裔人物也用欧美模型（亚裔模型选 Asian Coser 时用，它画不出熟妇脸）</span></label>
                    <label class="checkbox_label" for="sig_dress"><input type="checkbox" id="sig_dress"><span>衣着去重、不用粉色：卡里几个人的衣服款式撞了的，从通用服装库里给后面的人换一套；粉色换成黑、白、香槟、驼色这些（只在画图时换，不改卡）</span></label>
                    <label class="checkbox_label" for="sig_save_local"><input type="checkbox" id="sig_save_local"><span>画好的图存进酒馆（关掉就只留 ComfyUI 的链接）</span></label>
                    <small id="sig_card_info"></small>
                    <div id="sig_dc_row">
                        <label for="sig_dc_who">直接画人物（不看楼层，按人物 + 衣着出图）</label>
                        <div class="flex-container">
                            <select id="sig_dc_who" class="text_pole"></select>
                            <select id="sig_dc_outfit" class="text_pole"></select>
                        </div>
                        <select id="sig_dc_pose" class="text_pole"><option value="">姿势：站着看镜头</option></select>
                        <input id="sig_dc_hint" class="text_pole" type="text" placeholder="画面要求（可不填，写英文）：sitting on sofa, from side">
                        <div class="flex-container">
                            <div id="sig_dc_go" class="menu_button">画这一身衣服</div>
                            <div id="sig_dc_set" class="menu_button" title="之后画楼层时，她就穿这一身衣服，直到正文里再换">之后的图都穿这身衣服</div>
                        </div>
                        <div id="sig_dc_preview"></div>
                    </div>
                    <div id="sig_clean_row">
                        <label>清图（省硬盘）</label>
                        <label class="checkbox_label" for="sig_clean_floors"><input type="checkbox" id="sig_clean_floors" checked><span>贴在楼层上的图也删</span></label>
                        <div class="flex-container">
                            <div id="sig_clean_go" class="menu_button">清空聊天和帖子的图（留人设图）</div>
                            <div id="sig_clean_all" class="menu_button" title="聊天和帖子里的图、每个人的形象全部删掉，电脑上的文件也删">全部清掉（人设图也清）</div>
                        </div>
                        <small id="sig_clean_info"></small>
                    </div>
                    <small>用法：楼层右上角"…"里的调色板按钮，或者魔棒菜单里的"画最后一楼"。聊天里让她换了哪一身衣服，后面的图就接着画那一身衣服，到她再换为止；想手动定就在上面选好人物和衣着点"之后的图都穿这身衣服"。也可以直接选人物和衣着画一张，或者发 /sigdraw 人名 衣着名。人物 prompt 读的是世界书里名字以"画图·"开头的条目，这些条目保持关闭就行，不占聊天字数。</small>
                </div>
            </div>
        </div>
    `);
    $('#sig_enabled').prop('checked', !!s.enabled).on('change', function () { s.enabled = this.checked; saveSettingsDebounced(); });
    $('#sig_url').val(sigComfyUrl() || s.comfyuiUrl).on('change', function () { adoptComfy(this.value); refreshPoseInfo(true); });
    const showRows = () => {
        const real = s.style === 'real';
        $('#sig_anime_model, label[for="sig_anime_model"]').toggle(!real);
        $('#sig_real_asian, label[for="sig_real_asian"], #sig_real_west, label[for="sig_real_west"], #sig_real_route, label[for="sig_real_route"], label[for="sig_real_elder"]').toggle(real);
    };
    $('#sig_style').val(s.style).on('change', function () { s.style = this.value === 'real' ? 'real' : 'anime'; saveSettingsDebounced(); showRows(); });
    $('#sig_anime_model').val(s.animeModel).on('change', function () { s.animeModel = this.value; saveSettingsDebounced(); });
    $('#sig_real_asian').val(s.realAsianModel).on('change', function () { s.realAsianModel = this.value; saveSettingsDebounced(); });
    $('#sig_real_west').val(s.realWestModel).on('change', function () { s.realWestModel = this.value; saveSettingsDebounced(); });
    $('#sig_real_route').val(s.realRoute).on('change', function () { s.realRoute = REAL_ROUTES.includes(this.value) ? this.value : 'auto'; saveSettingsDebounced(); });
    $('#sig_real_elder').prop('checked', !!s.realAsianElderWest).on('change', function () { s.realAsianElderWest = this.checked; saveSettingsDebounced(); });
    setAnchorOptions({ dress: s.dressFix !== false });
    $('#sig_dress').prop('checked', s.dressFix !== false).on('change', function () { s.dressFix = this.checked; saveSettingsDebounced(); setAnchorOptions({ dress: this.checked }); });
    showRows();
    $('#sig_save_local').prop('checked', s.saveLocal !== false).on('change', function () { s.saveLocal = this.checked; saveSettingsDebounced(); });
    $('#sig_test').on('click', async () => {
        toastr.info(`正在连 ${sigComfyUrl()}`);
        const u = await ensureComfy();
        if (await probeComfy(u, 4000)) toastr.success(`连上了：${u}`);
        else toastr.error('连不上。看看电脑上 ComfyUI 开着没有、手机和电脑在不在同一个网里，或者点"自动找"。');
    });
    $('#sig_find').on('click', async () => {
        toastr.info('正在找，最多半分钟');
        const u = await findComfy();
        if (!u) return void toastr.error('没找到。把电脑上"手机端访问"那一行的地址填进来再试。');
        adoptComfy(u);
        refreshPoseInfo(true);
        toastr.success(`找到了：${u}`);
    });
    $('#sig_dc_go').on('click', () => drawCharacter($('#sig_dc_who').val(), $('#sig_dc_outfit').val(), String($('#sig_dc_hint').val() || ''), String($('#sig_dc_pose').val() || '')));
    $('#sig_pose_url').val(s.poseUrl || '').on('change', function () { s.poseUrl = String(this.value || '').trim().replace(/\/+$/, ''); saveSettingsDebounced(); refreshPoseInfo(true); });
    $('#sig_pose_test').on('click', () => refreshPoseInfo(true, true));
    refreshPoseInfo();
    $('#sig_dc_set').on('click', () => setWearing($('#sig_dc_who').val(), $('#sig_dc_outfit').val()));
    $('#sig_clean_go').on('click', () => cleanupGenerated());
    $('#sig_clean_all').on('click', () => cleanupGenerated({ refs: true }));
    mountStopRow(document.querySelector('#sig_settings .inline-drawer-content'));   // 停止所有画图（lib/stop-all.js）
    refreshCardInfo();
}

async function refreshCardInfo() {
    const el = $('#sig_card_info');
    if (!el.length) return;
    try {
        const list = await loadAnchors({ force: true });
        el.text(list.length ? `这张卡：读到 ${list.length} 个人物的画图条目。` : '这张卡：世界书里没有"画图·"开头的条目，画不了卡里的人物。');
        fillDirectDraw(list);
    } catch {
        el.text('');
    }
}

// ── 楼层按钮 ──

function injectMessageButton() {
    // 按钮直接放在楼层右上角那一排（"…"的左边），不用先点开"…"再找——手机上那一排图标又小又挤
    const html = '<div title="画这一楼" class="mes_button sig_draw fa-solid fa-palette"></div>';
    const place = (bar) => {
        const $bar = $(bar);
        $bar.find('.extraMesButtons .sig_draw').remove();
        if ($bar.children('.sig_draw').length) return;
        const hint = $bar.children('.extraMesButtonsHint');
        if (hint.length) hint.before(html);
        else $bar.prepend(html);
    };
    $('#message_template .mes_buttons').each(function () { place(this); });
    $('#chat .mes .mes_buttons').each(function () { place(this); });
    $(document).off('click.sig').on('click.sig', '.sig_draw', function () {
        const id = Number($(this).closest('.mes').attr('mesid'));
        if (Number.isInteger(id)) drawMessage(id);
    });
}

function setDrawing(mesId, on) {
    $(`#chat .mes[mesid="${mesId}"] .sig_draw`).toggleClass('sig_busy fa-spinner fa-spin', on).toggleClass('fa-palette', !on);
}

// ── 画一楼 ──

const sigBusy = new Set();

async function drawMessage(mesId, hint = '') {
    const s = sigSettings();
    if (!s.enabled) return void toastr.info('画图没启用，到扩展设置里的"画图"打开。');
    const ctx = getContext();
    const msg = ctx.chat?.[mesId];
    if (!msg) return;
    if (sigBusy.has(mesId)) return void toastr.info('这一楼正在画');
    if (document.body.dataset.generating === 'true') return void toastr.info('等这一回合出完再画');

    sigBusy.add(mesId);
    setDrawing(mesId, true);
    const note = (text) => toastr.info(text, '画图', { timeOut: 6000 });
    try {
        const anchors = await loadAnchors();
        if (!anchors.length) return void toastr.warning('这张卡的世界书里没有"画图·"开头的人物条目，画不了。');

        const text = cleanMessageText(msg.mes);
        const prevText = (ctx.chat.slice(Math.max(0, mesId - 2), mesId) || []).map(m => cleanMessageText(m.mes)).join('\n');
        let found = findMentioned(anchors, text);
        // 这一楼没点名（整楼都是"她"）就连前两楼一起找
        if (!found.some(x => !x.anchor.male)) found = findMentioned(anchors, `${prevText}\n${text}`);
        const women = found.filter(x => !x.anchor.male).slice(0, 6).map(x => x.anchor);
        const men = found.filter(x => x.anchor.male).slice(0, 2).map(x => x.anchor);
        if (!women.length) return void toastr.warning('这一楼和前两楼里没提到卡里有画图条目的人。');
        const candidates = [...women, ...men];

        note('正在看这一楼画什么…');
        // 画风是真人、而且选的真人模型里有读句子的，才让模型多写一栏英文画面描述
        const caption = s.style === 'real' ? [s.realAsianModel, s.realWestModel].some(isSentenceModel) : isSentenceModel(s.animeModel);   // 动漫列表里也有读句子的了（MOSS 动漫）
        // 她之前穿的是哪一身衣服、之后有没有换过：上一张图的记录 + 这之间说到换衣服的话
        const meta = ctx.chatMetadata || {};
        pruneWear(meta, ctx.chat.length);
        const wearing = buildWearing({ meta, chat: ctx.chat, mesId, candidates, clean: cleanMessageText });
        // 电脑上的姿势库连得上，就让模型从里面挑姿势；连不上照旧现写
        await ensureComfy();
        const poseMenu = await poseList(sigPoseUrl());
        const poseKeys = poseMenu ? new Set(poseMenu.poses.map(p => p.key)) : null;
        const req = buildSceneRequest({ candidates, text, before: prevText.slice(-500), userName: ctx.name1 || '', hint, caption, wearing, poses: poseMenuText(poseMenu, { text: `${prevText.slice(-300)}\n${text}\n${hint || ''}` }) });
        let scene = null;
        try {
            // 落单的半个字符（被截成两半的表情符号）先去掉：手机酒馆的后端收到它会一直不返回
            const whole = (t) => String(t ?? '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
            const raw = await ctx.generateRaw({ prompt: whole(req.user), systemPrompt: whole(req.system), responseLength: 4000 });
            scene = parseSceneReply(raw, candidates, poseKeys);
            if (!scene) console.warn(`[${EXT}] 模型回的不是能用的 JSON：`, raw);
        } catch (e) {
            console.warn(`[${EXT}] 看这一楼时模型调用出错`, e);
        }
        if (!scene) {
            scene = fallbackScene(candidates, latestWear(meta, candidates.find(a => !a.male)?.name, mesId)?.outfit || '');
            toastr.warning('模型没回出画面，先按默认姿势画一张。');
        }
        if (scene.pose && !(await applyPose(scene, scene.pose))) scene.pose = '';
        // 记下这一楼她穿的是哪一身衣服，后面的楼没再提衣服就接着画这一身衣服。脱光的不记（穿回去时还得知道原来是哪一套）
        if (!scene.fallback) {
            const nude = (w) => /completely nude/.test(w || '');
            if (scene.wear && !nude(scene.wear)) recordWear(meta, scene.who.name, { mesId, outfit: scene.outfit || '', wear: scene.outfit ? '' : scene.wear });
            if (scene.also && scene.wear2 && !nude(scene.wear2)) recordWear(meta, scene.also.name, { mesId, outfit: scene.outfit2 || '', wear: scene.outfit2 ? '' : scene.wear2 });
        }

        const { url, built, model } = await renderScene(scene, 'scene', note);
        const title = `${built.label}｜${scene.outfit ? scene.outfit + '：' : ''}${scene.wear}｜${scene.scene}`;
        await attachImageToMessage(mesId, url, title, { who: scene.who.name, model, level: scene.level, outfit: scene.outfit || '', pose: scene.pose || '', wear: scene.wear, scene: scene.scene, wearing });
        toastr.success(`画好了：${built.label}${[scene.outfit ? `${scene.outfit}那一身衣服` : '', scene.poseName || ''].filter(Boolean).map(x => `（${x}）`).join('')}`, '画图');
    } catch (err) {
        if (err?.stopped) return void toastr.info('停了，这一楼没画', '画图', { timeOut: 3000 });   // 点了"停止所有画图"
        console.error(`[${EXT}] 画图失败`, err);
        const m = String(err?.message || err);
        toastr.error(/Failed to fetch|NetworkError|abort/i.test(m) ? '连不上 ComfyUI。到扩展设置的"画图"里点"测试连接"或"自动找"。' : `画图失败：${m.slice(0, 200)}`);
    } finally {
        sigBusy.delete(mesId);
        setDrawing(mesId, false);
    }
}

/** 拼 prompt、发 ComfyUI、存进酒馆。画楼层和直接画人物共用。 */
async function renderScene(scene, category, note = () => {}) {
    const s = sigSettings();
    const model = sigModelFor(scene.who);
    const built = composeScene(scene, model);
    console.log(`[${EXT}] 画 ${built.label}｜${MODEL_LABELS[model] || model}｜${scene.level}｜衣着：${scene.wear}｜画面：${scene.scene}`);
    note(`正在画：${built.label}（${MODEL_LABELS[model] || model}）`);

    const bridge = new ComfyUIBridge({ baseUrl: await ensureComfy() });
    const { imageUrl } = await bridge.generate({
        model,
        positive: built.positive,
        negative: built.negative,
        width: built.width,
        height: built.height,
        steps: built.steps,
        cfg: built.cfg,
        sampler: built.sampler,
        scheduler: built.scheduler,
        seed: null,
        denoise: 1.0,
        pathContext: { worldbookName: currentBookName(), characterName: scene.who.name, category },
        lorasApplied: built.lorasApplied,
    });

    let url = imageUrl;
    if (s.saveLocal !== false) {
        try {
            url = await saveImageToTavern(imageUrl);
        } catch (e) {
            console.warn(`[${EXT}] 图没存进酒馆，先用 ComfyUI 的链接`, e);
        }
    }
    return { url, built, model };
}

// ── 不看楼层，直接画某个人物穿某一套衣着 ──
// 画图条目里每个人都有几套衣着（日常、正式、健身……各一行 tag），这里按"人名 + 衣着名"直接出图，
// 不调聊天模型。衣着名可以只写开头几个字；不写就是第一套；写"裸体"就是不穿。

const DIRECT_SCENE = 'cowboy shot, standing, looking at viewer, light smile, indoors, soft lighting';
const DIRECT_CAPTION = 'Medium shot from the thighs up at eye level. She stands facing the camera in a relaxed pose with a light smile, in a softly lit room.';
// 抽形象（联系人头像）用的画面：镜头近，腰以上；背景只有一面素墙。
// 原来用上面"直接画人物"那一套（大腿以上、在房间里），真人模型常画成全身站在走廊里、家具灯具一堆，做头像时脸太小。
const REF_SCENE = 'upper body, looking at viewer, light smile, simple background, grey background, soft lighting';
// 这句话照着"直接画人物"那句的口气写，只把取景换成腰以上、地点换成一面素墙。
// 头一版写的是 "Half-length portrait … plain light-grey wall … no furniture and no other objects"，GonzaLomo 十张里九张把脸画成娃娃样、颜色发艳、人显小；
// 换成下面这句，同一组种子三张都是正常的照片（"portrait"、一条条否定句这类影棚腔的话它不吃）。
const REF_CAPTION = 'Medium shot from the waist up at eye level, taken from about one meter away. She stands facing the camera in a relaxed pose with a light smile, in front of a plain wall in a softly lit room.';
// 腰以下的衣物（袜子、鞋）画面里拍不到，写进去模型会把镜头拉远去拍它们
const REF_OFFFRAME_WEAR = /(?<![a-z])(thighhighs|stockings|pantyhose|socks|kneehighs|legwear|leggings|heels|shoes|boots|sandals|sneakers|loafers|pumps|slippers|footwear|barefoot|garter straps?|anklet)(?![a-z])/;
function refWear(wear) {
    return String(wear || '').split(',').map(t => t.trim()).filter(t => t && !REF_OFFFRAME_WEAR.test(t.toLowerCase())).join(', ');
}

function findWoman(anchors, name) {
    const n = String(name || '').trim();
    if (!n) return null;
    const women = anchors.filter(a => !a.male);
    return women.find(a => a.name === n) || women.find(a => a.alias.includes(n)) || women.find(a => a.name.includes(n) || n.includes(a.name)) || null;
}

/** 画图条目里的男人（卡里写了"性别: 男"的、男网友）。名字要对得上（不按包含关系猜，免得把她认成他）。 */
function findMan(anchors, name) {
    const n = String(name || '').trim();
    if (!n) return null;
    const men = anchors.filter(a => a.male);
    return men.find(a => a.name === n) || men.find(a => a.alias.includes(n)) || null;
}
/** 联系人是个男人：有画图条目的照条目；没有的，长相写了 1boy 也算（别的卡里没写画图条目的男角色）。 */
function manOfContact(anchors, name, look = '') {
    // guess = 没有画图条目、不知道族裔：真人照片照"看着像不像欧美人"分模型，跟原来一样
    // v27-R 网友联系人记了族裔（netData.race）的照族裔分，不再猜
    const race = String(window.smartPhone?.findContact?.(name)?.netData?.race || '');
    return findMan(anchors, name) || (isManLook(look) ? manPerson(name, look, race ? { race } : { guess: true }) : null);
}
/**
 * v28-U8 画面里的男主。手机插件给他记了形象（联系人页"我的形象"，smart-phone 的 lib/self-look.js）就照它：
 * 长相 tag、族裔、岁数、平时那一身衣服、这个模型下定下来的那张的脸的种子——两人同框时身材、肤色、衣服跟他的形象一致。
 * 没有（老版本手机插件）就跟原来一样：一个没有长相的男人。
 */
function userMan() {
    try {
        const u = window.smartPhone?.userLook?.();
        if (u && String(u.base || '').trim()) return { alias: [], nude: '', outfits: {}, ...u, name: u.name || 'user', male: true, user: true };
    } catch { /* 老版本手机插件 */ }
    return { name: 'user', base: '', male: true, user: true };
}

/** v27-R 他的脸那一套的种子：照他联系人上这个模型下定下来的形象（没抽过就只按名字，跟他单人照一样）。 */
function manSaltOf(contact) {
    const a = contact?.anchor;
    return (a?.referenceImage || a?.refs?.[a?.refKey]?.lost) ? (a.face ?? a.seed ?? 0) : 0;
}

function pickOutfit(who, outfit) {
    const o = String(outfit || '').trim();
    const names = Object.keys(who.outfits);
    if (/^(裸体|裸|全裸|nude)$/i.test(o)) return { name: '裸体', tags: 'completely nude', nude: true };
    if (!o) return names.length ? { name: names[0], tags: who.outfits[names[0]] } : null;
    const hit = names.find(k => k === o) || names.find(k => k.startsWith(o)) || names.find(k => k.includes(o) || o.includes(k));
    return hit ? { name: hit, tags: who.outfits[hit] } : null;
}

/**
 * @param {string} name 人物名（画图条目里的名字或别名）
 * @param {string} outfit 衣着名；空 = 第一套；"裸体" = 不穿
 * @param {string} hint 画面要求，英文（tag 或句子都行），空 = 站着看镜头
 * @returns {Promise<string|null>} 图的地址
 */
async function drawCharacter(name, outfit = '', hint = '', poseKey = '') {
    const s = sigSettings();
    if (!s.enabled) return void toastr.info('画图没启用，到扩展设置里的"画图"打开。');
    if (sigBusy.has('direct')) return void toastr.info('上一张还在画');
    const note = (text) => toastr.info(text, '画图', { timeOut: 6000 });
    sigBusy.add('direct');
    $('#sig_dc_go').addClass('sig_busy');
    try {
        await ensureComfy();
        const anchors = await loadAnchors();
        const who = findWoman(anchors, name);
        if (!who) return void toastr.warning(`这张卡的画图条目里没有"${String(name || '').trim()}"。`);
        const picked = pickOutfit(who, outfit);
        if (!picked) return void toastr.warning(`${who.name} 没有叫"${outfit}"的衣着。她有：${Object.keys(who.outfits).join('、') || '（没写衣着）'}`);

        const tags = cleanTags(hint);
        const sentence = /[a-z]{3,}\s+[a-z]{2,}\s+[a-z]{2,}/i.test(hint) ? cleanCaption(hint) : '';
        const scene = {
            who, also: null, man: null,
            // 内衣、泳装、睡衣这类也是衣着，不按"日常整齐"画；裸体按露出画
            level: picked.nude ? 'explicit' : 'suggestive',
            wear: picked.tags, wear2: '',
            scene: tags || DIRECT_SCENE,
            caption: sentence || (tags ? '' : DIRECT_CAPTION),
        };
        // 选了姿势库里的姿势：镜头和姿势用它的，画面要求里写的并在后面
        if (poseKey) {
            if (!tags && !sentence) { scene.scene = ''; scene.caption = ''; }
            const p = await applyPose(scene, poseKey);
            if (!p) toastr.warning('姿势库没连上（电脑上的姿势库服务没开？），先按站着画。');
            if (!p && !tags && !sentence) { scene.scene = DIRECT_SCENE; scene.caption = DIRECT_CAPTION; }
            if (picked.nude) scene.level = 'explicit';
        }
        const { url, built } = await renderScene(scene, 'outfit', note);
        const title = `${built.label}｜${picked.name}${scene.poseName ? '｜' + scene.poseName : ''}｜${scene.wear}`;
        const ctx = getContext();
        const last = (ctx.chat?.length || 0) - 1;
        if (last >= 0) await attachImageToMessage(last, url, title, { who: who.name, outfit: picked.name, wear: scene.wear, scene: scene.scene });
        $('#sig_dc_preview').html(`<img src="${url}" title="${title.replace(/"/g, '&quot;')}">`);
        toastr.success(`画好了：${who.name}（${picked.name}）${last >= 0 ? '，贴在最后一楼' : ''}`, '画图');
        return url;
    } catch (err) {
        if (err?.stopped) return null;   // 点了"停止所有画图"
        console.error(`[${EXT}] 直接画人物失败`, err);
        const m = String(err?.message || err);
        toastr.error(/Failed to fetch|NetworkError|abort/i.test(m) ? '连不上 ComfyUI。到扩展设置的"画图"里点"测试连接"或"自动找"。' : `画图失败：${m.slice(0, 200)}`);
        return null;
    } finally {
        sigBusy.delete('direct');
        $('#sig_dc_go').removeClass('sig_busy');
    }
}

/**
 * 手动定：从最后一楼起，这个人物穿这一身衣服。之后画楼层就按它来，直到正文里她再换。
 * @param {string} name 人物名
 * @param {string} outfit 衣着名
 */
async function setWearing(name, outfit) {
    const anchors = await loadAnchors();
    const who = findWoman(anchors, name);
    if (!who) return void toastr.warning(`这张卡的画图条目里没有"${String(name || '').trim()}"。`);
    const picked = pickOutfit(who, outfit);
    if (!picked || picked.nude) return void toastr.warning(`${who.name} 没有叫"${outfit}"的衣着。她有：${Object.keys(who.outfits).join('、') || '（没写衣着）'}`);
    const ctx = getContext();
    const last = (ctx.chat?.length || 0) - 1;
    if (last < 0) return void toastr.warning('先打开一个聊天。');
    recordWear(ctx.chatMetadata, who.name, { mesId: last, outfit: picked.name, wear: '', manual: true });
    await ctx.saveChat();
    toastr.success(`记下了：从现在这一楼起，${who.name}穿"${picked.name}"那一身衣服。`, '画图');
}

/** 看电脑上的姿势库连不连得上，把结果写在面板上，顺手填"直接画人物"的姿势下拉框。 */
async function refreshPoseInfo(force = false, loud = false) {
    const el = $('#sig_pose_info');
    if (!el.length) return;
    const url = sigPoseUrl();
    const list = await poseList(url, { force });
    // 等的这几秒里地址换过了（启动时会自动换到连得上的电脑地址），这一回的结果作废
    if (url !== sigPoseUrl()) return;
    el.text(list ? `姿势库：连上了，${list.poses.length} 个姿势（${url}）。画图时姿势从电脑上取。` : `姿势库：没连上（${url || '没有地址'}）。画图照常，姿势由模型现写。`);
    if (loud) toastr[list ? 'success' : 'warning'](list ? `姿势库连上了，${list.poses.length} 个姿势` : '姿势库没连上。电脑上"启动ComfyUI.bat"会一起把它起来；或者单独开"启动姿势库.bat"。', '画图');
    const sel = $('#sig_dc_pose');
    if (!sel.length) return;
    const keep = sel.val();
    sel.empty().append($('<option>').val('').text('姿势：站着看镜头'));
    if (list) {
        const by = new Map();
        for (const p of list.poses) {
            if (!by.has(p.group)) by.set(p.group, $('<optgroup>').attr('label', list.groups?.[p.group] || p.group));
            by.get(p.group).append($('<option>').val(p.key).text(p.name));
        }
        for (const g of by.values()) sel.append(g);
        if (keep) sel.val(keep);
    }
}

/** 设置面板里"直接画人物"的两个下拉框：人物、她的衣着。 */
function fillDirectDraw(anchors) {
    const whoSel = $('#sig_dc_who');
    if (!whoSel.length) return;
    const women = anchors.filter(a => !a.male);
    const keep = whoSel.val();
    whoSel.empty();
    for (const a of women) whoSel.append($('<option>').val(a.name).text(a.name));
    if (keep && women.some(a => a.name === keep)) whoSel.val(keep);
    const fillOutfits = () => {
        const who = women.find(a => a.name === whoSel.val());
        const sel = $('#sig_dc_outfit').empty();
        for (const k of Object.keys(who?.outfits || {})) sel.append($('<option>').val(k).text(k));
        if (who?.nude) sel.append($('<option>').val('裸体').text('裸体'));
    };
    whoSel.off('change.sig').on('change.sig', fillOutfits);
    fillOutfits();
    $('#sig_dc_row').toggle(women.length > 0);
}

// ComfyUI 出的是 1664×2432 的 PNG，一张四五兆；转成 webp（不行就 jpg）再存进酒馆的图片目录
async function saveImageToTavern(remoteUrl) {
    const blob = await (await fetch(remoteUrl)).blob();
    let dataUrl = '';
    let format = 'png';
    try {
        const bmp = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        canvas.getContext('2d').drawImage(bmp, 0, 0);
        dataUrl = canvas.toDataURL('image/webp', 0.9);
        format = 'webp';
        if (!dataUrl.startsWith('data:image/webp')) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.92);
            format = 'jpg';
        }
    } catch {
        dataUrl = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result));
            fr.onerror = reject;
            fr.readAsDataURL(blob);
        });
        format = 'png';
    }
    const ctx = getContext();
    const folder = ctx.characters?.[ctx.characterId]?.name || 'smart-image-gen';
    const saved = await stUtils.saveBase64AsFile(dataUrl.split(',')[1], folder, `sig_${Date.now()}`, format);
    // 记个账：一键清图时照着这份单子删（别的聊天里贴的图也删得到）
    const s = sigSettings();
    if (!Array.isArray(s.savedImages)) s.savedImages = [];
    s.savedImages.push(saved);
    if (s.savedImages.length > 5000) s.savedImages.splice(0, s.savedImages.length - 5000);
    saveSettingsDebounced();
    return saved;
}

// ── 一键清图：聊天、帖子用过的图都删掉，只留人设图 ──
// 三处：电脑上 ComfyUI 的 output（最占地方，一张四五兆）；存进酒馆、贴在楼层上的图；smart-phone 里记着的图片地址。

const SIG_FILE_RE = /(?:^|\/)sig_\d+\.(?:webp|jpe?g|png)(?:\?.*)?$/i;

function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    return `${Math.round(n / 1024)} KB`;
}

async function comfyCleanup(method, { refs = false } = {}) {
    const r = await fetch(`${await ensureComfy()}/sig/cleanup${refs ? '?refs=1' : ''}`, { method });
    if (r.status === 404 || r.status === 405) throw new Error('NO_ENDPOINT');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
}

/** 把一楼上插件贴的图摘掉（只摘 sig_ 开头的，用户自己贴的不动）。摘到了返回摘下来的地址。 */
function stripSigMedia(msg, only = null) {
    const ex = msg?.extra;
    if (!ex) return [];
    const gone = [];
    const hit = (u) => typeof u === 'string' && SIG_FILE_RE.test(u) && (!only || only.has(u));
    if (Array.isArray(ex.media)) {
        const keep = ex.media.filter(m => { if (hit(m?.url)) { gone.push(m.url); return false; } return true; });
        if (gone.length) {
            if (keep.length) {
                ex.media = keep;
                ex.media_index = Math.min(Number(ex.media_index) || 0, keep.length - 1);
            } else {
                delete ex.media;
                delete ex.media_index;
                delete ex.inline_image;
            }
        }
    }
    if (hit(ex.image)) {
        gone.push(ex.image);
        delete ex.image;
        delete ex.title;
        delete ex.inline_image;
    }
    if (gone.length && !ex.media && !ex.image) delete ex.sig_scene;
    return gone;
}

async function deleteTavernImage(url) {
    try {
        const path = decodeURIComponent(String(url).split('?')[0]).replace(/^\/+/, '');
        const r = await fetch('/api/images/delete', { method: 'POST', headers: getContext().getRequestHeaders(), body: JSON.stringify({ path }) });
        return r.ok;
    } catch {
        return false;
    }
}

async function askConfirm(text) {
    const ctx = getContext();
    try {
        if (typeof ctx.callGenericPopup === 'function' && ctx.POPUP_TYPE) {
            return !!(await ctx.callGenericPopup(`<div class="sig-confirm">${text.replace(/\n/g, '<br>')}</div>`, ctx.POPUP_TYPE.CONFIRM, '', { okButton: '清空', cancelButton: '取消' }));
        }
    } catch { /* 用下面的 */ }
    return window.confirm(text);
}

/**
 * 一键清图。默认人设图不动；refs = true 是"全部清掉"：人设图的文件也删，手机里记着的形象也清空。
 * @param {object} [opt]
 * @param {boolean} [opt.floors] 楼层上贴的图（存在酒馆里的）也删；不传就看设置面板里那个勾
 * @param {boolean} [opt.ask] 先弹确认
 * @param {boolean} [opt.refs] 人设图也清
 */
async function cleanupGenerated({ floors, ask = true, refs = false } = {}) {
    const s = sigSettings();
    const withFloors = floors ?? ($('#sig_clean_floors').length ? $('#sig_clean_floors').prop('checked') : true);
    if (sigBusy.size) return void toastr.info('有图正在画，等画完再清。');

    // 先看电脑上有多少
    let stat = null;
    let comfyErr = '';
    try {
        stat = await comfyCleanup('GET', { refs });
    } catch (e) {
        comfyErr = String(e?.message || e);
    }
    // 电脑上装的是老版的清图接口：不认"人设图也删"，回来的结果里没有 refs
    const oldNode = refs && stat && stat.refs !== true;
    const refCount = refs && stat && !oldNode ? (stat.byCategory?.ref?.files || 0) : 0;
    const ctx = getContext();
    const tracked = new Set(Array.isArray(s.savedImages) ? s.savedImages : []);
    for (const m of ctx.chat || []) {
        for (const x of m?.extra?.media || []) if (SIG_FILE_RE.test(x?.url || '')) tracked.add(x.url);
        if (SIG_FILE_RE.test(m?.extra?.image || '')) tracked.add(m.extra.image);
    }
    // 没记过账的老图（加这个功能以前存的）：到酒馆的图片目录里把 sig_ 开头的都找出来。接口没有就算了
    if (withFloors) {
        try {
            const headers = ctx.getRequestHeaders();
            const folders = await (await fetch('/api/images/folders', { method: 'POST', headers, body: '{}' })).json();
            for (const folder of Array.isArray(folders) ? folders : []) {
                const files = await (await fetch('/api/images/list', { method: 'POST', headers, body: JSON.stringify({ folder }) })).json();
                for (const f of Array.isArray(files) ? files : []) {
                    if (SIG_FILE_RE.test(`/${f}`)) tracked.add(`user/images/${folder}/${f}`);
                }
            }
        } catch { /* 有的酒馆（手机端）没有列目录的接口，就只删记过账的 */ }
    }
    if (ask) {
        const lines = [refs ? '把插件画过的图全部清掉：聊天和帖子里的图、每个人的形象都清。' : '把聊天和帖子里用过的图清掉，人设图留着。', ''];
        if (stat && refs && !oldNode) lines.push(`· 电脑上 ComfyUI 出的图：${stat.files} 张，${fmtSize(stat.bytes)}（里面人设图 ${refCount} 张，一起删）`);
        else if (stat && oldNode) lines.push(`· 电脑上 ComfyUI 出的图：${stat.files} 张，${fmtSize(stat.bytes)}。人设图的文件（${stat.keptRef} 张）这回删不了：电脑上的清图接口是老版的，把插件目录里的 comfyui/sig_cleanup 重新拷进 ComfyUI 的 custom_nodes、重开 ComfyUI 再清一次`);
        else if (stat) lines.push(`· 电脑上 ComfyUI 出的图：${stat.files} 张，${fmtSize(stat.bytes)}（人设图 ${stat.keptRef} 张不动）`);
        else if (comfyErr === 'NO_ENDPOINT') lines.push('· 电脑上 ComfyUI 出的图：清不了——ComfyUI 上没装清图接口（插件目录 comfyui/sig_cleanup 放进 ComfyUI 的 custom_nodes，重启 ComfyUI）');
        else lines.push('· 电脑上 ComfyUI 出的图：清不了——现在连不上 ComfyUI');
        if (withFloors) lines.push(`· 贴在楼层上的图：${new Set([...tracked].map(u => String(u).replace(/^\/+/, ''))).size} 张（存在酒馆里的，所有聊天的都算）`);
        if (window.smartPhone?.resetPicCaches) lines.push('· 手机插件里短信、群聊、朋友圈、论坛、小红书的图：清掉，再打开时按原来的画面重新出');
        if (refs && window.smartPhone?.resetPicCaches) lines.push('· 每个人的形象（各个模型下抽的都算，定下来的也算）：清空，头像变回一个字，要重新抽');
        lines.push('', '清了找不回来。');
        if (!(await askConfirm(lines.join('\n')))) return null;
    }

    const out = { comfy: null, floors: 0, phone: null };
    // 1. 电脑上 ComfyUI 的 output
    if (stat) {
        try {
            out.comfy = await comfyCleanup('POST', { refs });
        } catch (e) {
            console.warn(`[${EXT}] 清 ComfyUI 的图出错`, e);
        }
    }
    // 2. 楼层上贴的图：这个聊天的当场摘掉；别的聊天的文件先删，下回打开那个聊天时把空位摘掉
    if (withFloors) {
        let touched = false;
        for (const m of ctx.chat || []) if (stripSigMedia(m).length) touched = true;
        const uniq = new Set([...tracked].map(u => decodeURIComponent(String(u).split('?')[0]).replace(/^\/+/, '')));
        for (const u of uniq) if (await deleteTavernImage(u)) out.floors++;
        s.savedImages = [];
        s.lastCleanup = Date.now();
        saveSettingsDebounced();
        if (touched) {
            if (ctx.chatMetadata) ctx.chatMetadata.sig_pruned_at = Date.now();
            await ctx.saveChat();
            try { await ctx.reloadCurrentChat(); } catch { /* 画面没刷新不要紧，下回打开就没了 */ }
        }
    }
    // 3. smart-phone 里记着的图片地址（人设图那边自己留着）
    try {
        out.phone = window.smartPhone?.resetPicCaches?.({ refs }) || null;
    } catch (e) {
        console.warn(`[${EXT}] 清手机插件的图片缓存出错`, e);
    }

    const parts = [];
    if (out.comfy) parts.push(`电脑上删了 ${out.comfy.deleted} 张，腾出 ${fmtSize(out.comfy.freed)}`);
    else if (comfyErr) parts.push(comfyErr === 'NO_ENDPOINT' ? '电脑上的没清（ComfyUI 没装清图接口）' : '电脑上的没清（连不上 ComfyUI）');
    if (withFloors) parts.push(`楼层上的图删了 ${out.floors} 张`);
    if (out.phone) parts.push(`手机插件里清了 ${out.phone.pics + out.phone.posts} 处${out.phone.refs ? `、${out.phone.refs} 个人的形象` : ''}`);
    if (oldNode) parts.push('人设图的文件没删掉（电脑上的清图接口是老版的）');
    toastr[out.comfy || out.floors || out.phone ? 'success' : 'warning'](parts.join('；') || '没有可清的。', '清图', { timeOut: 9000 });
    $('#sig_clean_info').text('');
    return out;
}

/** 清过图以后头一回打开别的聊天：把指到已删文件的楼层图摘掉，免得留一排裂图。 */
async function pruneDeadMedia() {
    const s = sigSettings();
    const ctx = getContext();
    const meta = ctx.chatMetadata;
    if (!s.lastCleanup || !meta || !ctx.chat?.length) return;
    if ((meta.sig_pruned_at || 0) >= s.lastCleanup) return;
    const chatId = ctx.chatId;
    const urls = new Set();
    for (const m of ctx.chat) {
        for (const x of m?.extra?.media || []) if (SIG_FILE_RE.test(x?.url || '')) urls.add(x.url);
        if (SIG_FILE_RE.test(m?.extra?.image || '')) urls.add(m.extra.image);
    }
    const dead = new Set();
    for (const u of urls) {
        try {
            const r = await fetch(u, { method: 'HEAD' });
            if (r.status === 404) dead.add(u);
        } catch { /* 查不了就当还在 */ }
    }
    if (getContext().chatId !== chatId) return;
    meta.sig_pruned_at = Date.now();
    if (!dead.size) return;
    for (const m of ctx.chat) stripSigMedia(m, dead);
    await ctx.saveChat();
    try { await ctx.reloadCurrentChat(); } catch { /* 同上 */ }
}

// 图挂在楼层的 extra 上：酒馆自己显示、能点开放大、能删，不会发给聊天模型
async function attachImageToMessage(mesId, url, title, info) {
    const ctx = getContext();
    const msg = ctx.chat[mesId];
    if (!msg) return;
    if (!msg.extra || typeof msg.extra !== 'object') msg.extra = {};
    if (typeof ST.ensureMessageMediaIsArray === 'function') {
        ST.ensureMessageMediaIsArray(msg);
        if (!Array.isArray(msg.extra.media)) msg.extra.media = [];
        msg.extra.media.push({ url, type: 'image', title, source: 'generated' });
        msg.extra.media_index = msg.extra.media.length - 1;
    } else {
        msg.extra.image = url;
        msg.extra.title = title;
    }
    msg.extra.inline_image = true;
    msg.extra.sig_scene = info;
    const el = $(`#chat .mes[mesid="${mesId}"]`);
    if (el.length && typeof ST.appendMediaToMessage === 'function') ST.appendMediaToMessage(msg, el);
    await ctx.saveChat();
}

window.smartImageGen.drawMessage = drawMessage;
window.smartImageGen.drawCharacter = drawCharacter;
window.smartImageGen.setWearing = setWearing;
// smart-phone 设置页里的模型选择：三份列表（动漫 / 真人·亚裔 / 真人·欧美）和现在选的
window.smartImageGen.getModelPrefs = () => {
    const s = sigSettings();
    const list = (ids) => ids.filter(k => workflowTemplates[k]).map(k => ({ id: k, label: MODEL_LABELS[k] || k }));
    return {
        style: s.style, animeModel: s.animeModel, realAsianModel: s.realAsianModel, realWestModel: s.realWestModel,
        realRoute: REAL_ROUTES.includes(s.realRoute) ? s.realRoute : 'auto',
        lists: { anime: list(ANIME_MODELS), asian: list(REAL_ASIAN_ORDER), west: list(REAL_WEST_ORDER) },
    };
};
window.smartImageGen.setModelPrefs = (p = {}) => {
    const before = JSON.stringify(window.smartImageGen.getModelPrefs());
    setTimeout(() => { try { if (JSON.stringify(window.smartImageGen.getModelPrefs()) !== before) modelSwitched(); } catch { /* 不要紧 */ } }, 0);
    const s = sigSettings();
    if (REAL_ASIAN_ORDER.includes(p.realAsianModel) && workflowTemplates[p.realAsianModel]) s.realAsianModel = p.realAsianModel;
    if (REAL_WEST_ORDER.includes(p.realWestModel) && workflowTemplates[p.realWestModel]) s.realWestModel = p.realWestModel;
    if (REAL_ROUTES.includes(p.realRoute)) s.realRoute = p.realRoute;
    saveSettingsDebounced();
    $('#sig_real_asian').val(s.realAsianModel);
    $('#sig_real_west').val(s.realWestModel);
    $('#sig_real_route').val(s.realRoute);
    return window.smartImageGen.getModelPrefs();
};
// smart-phone 要图的回合来取"怎么写图片 tag"的表（表在电脑上的 draw-poses 服务里）；取不到返回 null
window.smartImageGen.picGuide = async (args) => {
    try {
        if (!comfyResolved) await ensureComfy();
        return await picGuide(sigPoseUrl(), args);
    } catch { return null; }
};
window.smartImageGen.cleanupGenerated = cleanupGenerated;
// 用户点"换一张"以后，被顶掉的那张人设图从电脑上删掉。地址不是 ComfyUI 的人设图、电脑上没装清图接口，都返回 false，不报错。
window.smartImageGen.deleteRefImage = async (url) => {
    try {
        const q = new URL(String(url)).searchParams;
        const filename = q.get('filename') || '';
        const subfolder = (q.get('subfolder') || '').replace(/\\/g, '/');
        if (!filename || !/\/ref$/.test(subfolder) || (q.get('type') || 'output') !== 'output') return false;
        const r = await fetch(`${await ensureComfy()}/sig/cleanup/ref`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subfolder, filename }) });
        if (!r.ok) return false;
        return !!(await r.json()).deleted;
    } catch { return false; }
};
// /sigdraw 人名 衣着名 [画面要求]    衣着名不写 = 第一套；写"裸体" = 不穿
try {
    getContext().registerSlashCommand?.('sigdraw', (_args, value) => {
        const [name = '', outfit = '', ...rest] = String(value || '').trim().split(/\s+/);
        // 第三个词是姿势库里的 key（比如 sit_chair）就按那个姿势画，别的当画面要求
        (async () => {
            const list = rest.length === 1 ? await poseList(sigPoseUrl()) : null;
            const isKey = !!list?.poses.some(p => p.key === rest[0]);
            drawCharacter(name, outfit, isKey ? '' : rest.join(' '), isKey ? rest[0] : '');
        })();
        return '';
    }, ['画人物'], '<span class="monospace">人名 衣着名 [画面要求]</span> – 按画图条目直接画这个人物穿这一身衣服（不看楼层）', true, true);
    getContext().registerSlashCommand?.('sigwear', (_args, value) => {
        const [name = '', outfit = ''] = String(value || '').trim().split(/\s+/);
        setWearing(name, outfit);
        return '';
    }, ['穿这身衣服'], '<span class="monospace">人名 衣着名</span> – 从现在这一楼起，画图时这个人物穿这一身衣服，直到正文里她再换', true, true);
} catch (e) {
    console.warn(`[${EXT}] /sigdraw 没注册上`, e);
}
window.smartImageGen.findComfy = findComfy;
