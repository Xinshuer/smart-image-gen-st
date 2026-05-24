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

import { classifyMessage, isNSFW } from './lib/nsfw-classifier.js';
import { buildPrompt, buildReferencePrompt, buildReferencePromptFull, buildGroupPrompt, extractCoreAppearance, detectStrangerKind, extractStrangerCore } from './lib/prompt-builder.js';
import { resolveContact, getAnchorBundle } from './lib/character-anchor.js';
import { ComfyUIBridge } from './lib/comfyui-bridge.js';
import { isDMD2Model } from './lib/lora-matcher.js';

const EXT = 'smart-image-gen';

const defaults = {
    enabled: true,
    backend: 'comfyui',
    comfyuiUrl: 'http://127.0.0.1:8188',
    fallbackModel: 'pony',
    forceNsfwForExplicit: true,
    insertMode: 'replace', // replace | inline | new
};

$(function () {
    if (!extension_settings[EXT]) extension_settings[EXT] = structuredClone(defaults);
    for (const k of Object.keys(defaults)) {
        if (extension_settings[EXT][k] === undefined) extension_settings[EXT][k] = defaults[k];
    }

    injectMenuButton();
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);

    console.log(`[${EXT}] loaded`);
});

function injectMenuButton() {
    if ($('#smart-image-gen-menu-btn').length) return;
    $('#extensionsMenu').append(`
        <div id="smart-image-gen-menu-btn" class="list-group-item flex-container flexGap5">
            <div class="fa-solid fa-images"></div>
            <span>Smart Image Gen</span>
        </div>
    `);
    $('#smart-image-gen-menu-btn').on('click', () => {
        const s = extension_settings[EXT];
        s.enabled = !s.enabled;
        saveSettingsDebounced();
        toastr.info(`Smart Image Gen ${s.enabled ? '已启用' : '已禁用'}`);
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

    if (intent.level === 'explicit') {
        toastr.info(`检测到 NSFW 意图：${intent.tags.slice(0, 3).join(', ')}`);
    }

    const contacts = window.smartPhone?.getContacts?.() || [];
    const model = window.smartPhone?.getCurrentModel?.() || s.fallbackModel;
    const baseUrl = window.smartPhone?.getComfyuiUrl?.() || s.comfyuiUrl;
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
                width: built.width,
                height: built.height,
                steps: built.steps,
                cfg: built.cfg,
                sampler: built.sampler,
                scheduler: built.scheduler,
                seed: anchor.locked ? anchor.seed : null,
                denoise: 1.0,
                // v0.11.16 本地组织：散文 pic tag 路径 → worldbook/character/inline/
                pathContext: { worldbookName: contact?.bookName, characterName: contact?.name, category: 'inline' },
                lorasApplied: built.lorasApplied, // v0.11.19 触发式 LoRA
            });

            // Replace tag with <img>
            const newImgTag = `<img src="${imageUrl}" class="smart-imgen-result" data-prompt="${escapeAttr(aiPrompt)}" data-intent="${intent.level}">`;
            msg.mes = msg.mes.replace(tag, newImgTag);
        } catch (err) {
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
        const _SELF_DISPLAY_RE = /(?:我穿|我搭|我换|今日穿搭|今日打扮|今天的(?:妆|穿|搭)|OOTD|晒妆|晒新|new outfit|cosplay|我.{0,3}自拍|新发型|理发|换装)/i;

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

        const contact = resolveContact(picTag, contacts, hint);

        // v0.10.0 陌生人路径 — contact==null 且 hint.from 有效时触发
        // 首次出现 → detectStrangerKind + extractStrangerCore + 缓存
        // 再次出现 → 复用 cached core 注入 characterAnchor 路径保持视觉一致
        let strangerCore = '';
        if (!contact && hint.from && window.smartPhone?.getStrangerAnchor) {
            const ctx2 = getContext();
            const chatId2 = ctx2.chatId || 'default';
            const existing = window.smartPhone.getStrangerAnchor(chatId2, hint.from);
            if (existing && existing.core) {
                strangerCore = existing.core;
                window.smartPhone.incrementStrangerAppearCount?.(chatId2, hint.from);
            } else {
                // 首次：识别 kind + 抽取 core + 缓存
                const kind = detectStrangerKind(aiPrompt, hint);
                const core = extractStrangerCore(aiPrompt, kind);
                if (core) {
                    window.smartPhone.saveStrangerAnchor?.(chatId2, hint.from, {
                        kind, core, picTagSource: aiPrompt,
                    });
                    strangerCore = core;
                }
            }
        }

        const anchor = getAnchorBundle(contact);

        const model = window.smartPhone?.getCurrentModel?.() || extension_settings[EXT].fallbackModel;
        const baseUrl = window.smartPhone?.getComfyuiUrl?.() || extension_settings[EXT].comfyuiUrl;
        const bridge = new ComfyUIBridge({ baseUrl });

        // Use full SD anchor whenever locked + has sdPrompt (NSFW path included).
        // Safety relies on Fix 4 — sdPrompt template no longer carries scene/composition/style
        // tokens, so NSFW intent tags (nude, spread legs, etc.) won't conflict with the base.
        const useFullAnchor = anchor.locked && !!anchor.sdPrompt;
        // v0.10.0 陌生人 core 走 characterAnchor 路径（已有加权处理，不双重加权）
        // 无 contact 但有 strangerCore 时用 stranger.core 替代 anchor.prompt
        const effectiveAnchor = anchor.prompt || strangerCore;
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
            width: built.width,
            height: built.height,
            steps: built.steps,
            cfg: built.cfg,
            sampler: built.sampler,
            scheduler: built.scheduler,
            seed: useLockedSeed ? anchor.seed : null,
            denoise: 1.0,
            pathContext: { worldbookName: _worldbook, characterName: _charName, category: _categoryFromSource },
            lorasApplied: built.lorasApplied, // v0.11.19 触发式 LoRA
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

        // 对每个 subject 解析 anchor + 抽核心 5-7 tag
        // 跳过没 anchor 的成员（应在 UI 层已被 disabled，但兜底）
        const memberCoreList = subjects
            .map((name) => {
                // 优先从 contacts 找
                const c = contacts.find(x => x.name === name)
                    || contacts.find(x => x.name && (x.name.includes(name) || name.includes(x.name)));
                if (c) {
                    const sd = c.anchor?.sdPrompt || c.anchor?.prompt || '';
                    const core = extractCoreAppearance(sd);
                    if (core) return { name: c.name, core };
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

        const model = window.smartPhone?.getCurrentModel?.() || extension_settings[EXT].fallbackModel;
        const baseUrl = window.smartPhone?.getComfyuiUrl?.() || extension_settings[EXT].comfyuiUrl;
        const bridge = new ComfyUIBridge({ baseUrl });

        // 性别推测：从所有 member core 里看 1boy/1girl 比例
        // 简化版：默认 all_female (后续可由 anchor 标志位指定)
        const genderHint = 'all_female';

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
    async generateReferenceImage({ characterName, anchorPrompt, anchorSdPrompt = '', existingSeed = null }) {
        const model = window.smartPhone?.getCurrentModel?.() || extension_settings[EXT].fallbackModel;
        const baseUrl = window.smartPhone?.getComfyuiUrl?.() || extension_settings[EXT].comfyuiUrl;
        const bridge = new ComfyUIBridge({ baseUrl });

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
        return { imageUrl, seed };
    },

    classifyIntent: classifyMessage,
};
