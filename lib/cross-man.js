// 第 8 条（12-20 晚，用户定的）：男人跟她不是同一类模型时，同框的图只用不露他脸的画法。
//
// 一张图只能用一个模型，模型跟着画面里的女角色走。东亚网友配欧美女角色时，欧美模型（RETINA 等）不听"Chinese man"，
// 把他画成白人老头，跟他的单人照不是一张脸（12-20 手机实测）。用户在三个办法里选了"这种组合只用不露他脸的姿势"：
//   · 两边一样的（日本楼主配日本女人、黑人或白人楼主配欧美女人、中国楼主配日本女人）照旧，脸入镜时写他那套脸；
//   · 不是一边的：本来就不露他脸的姿势（只露身子、第一人称）照旧；会露他脸的姿势（库里 12-20 只有 kiss）换成意思最近、不露脸的；
//     没套姿势、模型现写的画面：提示词按"只露身子"写——不写他的族裔词、头发、脸，写肤色、体型、手，写明他的头在画面外
//     （scene.manCross，man-look.js 的 manFaceShown / manWithHerSentence / manWithHerTags 认它）。
// 纯函数，node 能直接测（index.js 的 groupPicViaCard、phonePicViaCard 调）。

import { raceInfo } from './scene-compose.js';
import { manFaceShown } from './man-look.js';
import { hashStr } from './face-variety.js';

/**
 * 这个模型是亚裔那一边还是欧美那一边。两份列表都有的（PaxSinica）、都没有的（动漫模型）返回 ''（不算不同类）。
 * @param {string} model
 * @param {{asian:string[], west:string[]}} lists index.js 的 REAL_ASIAN_ORDER / REAL_WEST_ORDER
 */
export function modelSide(model, lists) {
    const a = (lists?.asian || []).includes(model), w = (lists?.west || []).includes(model);
    return a && !w ? 'asian' : w && !a ? 'west' : '';
}

/** 画面里这个有长相的男人（网友、楼主）跟这张图的模型不是一边。男主没有长相的不算；v28-U8 男主有了形象（手机插件"我的形象"）照他的族裔算。 */
export function isCrossMan(man, model, lists) {
    if (!man || !String(man.base || '').trim()) return false;
    const side = modelSide(model, lists);
    return !!side && !!raceInfo(man.race).asian !== (side === 'asian');
}

// 脸对脸的画面 tag：不露他脸时拿掉（留着的话模型照样把两张脸画在一起）
const FACE_TO_FACE = /^(kiss|kissing|french kiss|deep kiss|imminent kiss|kiss on cheek|looking at another|eye contact|face-to-face|profile|hand on another's face)$/;
export function dropFaceToFace(tags) {
    return String(tags || '').split(',').map(t => t.trim()).filter(t => t && !FACE_TO_FACE.test(t)).join(', ');
}

// 会露他脸的姿势换成意思最近、不露脸的：kiss → 他从背后抱着她（脸藏在她头后面）。
// 试过"她侧坐在他腿上搂着他脖子、他的脸转开"（sit_lap）：RETINA 真画 2 张有 1 张照样画出他的侧脸（12-20 晚），不用
export const CROSS_POSE_SWAP = { kiss: ['hug_behind'] };

/**
 * 这个姿势要不要换、换成哪个。本来就不露他脸（只露身子、第一人称）的返回 ''；会露的按标签挑一个（同一个标签总挑到同一个）。
 * @param {{key?:string, tags?:string, caption?:string}|null} p 姿势库的一条
 */
export function crossPoseKey(p, picTag = '') {
    if (!p?.caption) return '';
    if (manFaceShown({ scene: '', poseTags: p.tags || '', caption: p.caption, men: 1 }) !== 'face') return '';
    const alts = CROSS_POSE_SWAP[p.key] || ['hug_behind'];
    return alts[hashStr(String(picTag || '')) % alts.length];
}
