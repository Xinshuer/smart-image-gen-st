// NSFW pose presets — OpenPose (COCO-18) skeleton library for ControlNet pose control.
//
// v0.13.0: solo poses now come from REAL COM3D2 game motions (extracted via .anm+.model
// forward-kinematics, auto-classified by geometry, ControlNet-validated). These replace the
// earlier hand-authored FK skeletons for the poses the game covers — real poses have exact
// anatomy. Hand-authored skeletons are kept only where the game set lacked a pose (cowgirl,
// reverse cowgirl, against-wall, on-side, standing-leg-up, dogeza) and for the 2P/3P contact
// skeletons (female + male authored together). See tools/poselib.py (hand) and the COM3D2
// extractor (motion_final.py/pose_classify.py/assemble.py) in the scratchpad.
//
// Skeleton PNGs live in ComfyUI input/ (skel_*.png + _nohead). We default to _nohead so the
// character's own face is not pose-locked. Files must exist in the ComfyUI the plugin POSTs to.

export const POSE_PRESETS = {
    // ── REAL game poses (COM3D2) ──────────────────────────────────────────────
    // 后入 / 四肢着地
    g_allfours_1:   { file:'skel_g_allfours_1.png',   nohead:'skel_g_allfours_1_nohead.png',   width:832,  height:1216, subjects:1, desc:'四肢着地(游戏)',   tags:['all fours','on all fours','from behind','ass','presenting'] },
    g_allfours_2:   { file:'skel_g_allfours_2.png',   nohead:'skel_g_allfours_2_nohead.png',   width:832,  height:1216, subjects:1, desc:'四肢着地2(游戏)',  tags:['all fours','on all fours','from behind','ass','presenting'] },
    g_allfours_3:   { file:'skel_g_allfours_3.png',   nohead:'skel_g_allfours_3_nohead.png',   width:832,  height:1216, subjects:1, desc:'四肢着地3(游戏)',  tags:['all fours','on all fours','from behind','ass','presenting'] },
    // 仰躺抬腿大开 / 传教士POV
    g_lie_spread_1: { file:'skel_g_lie_spread_1.png', nohead:'skel_g_lie_spread_1_nohead.png', width:1216, height:832,  subjects:1, desc:'仰躺抬腿大开(游戏)', tags:['lying','on back','legs up','spread legs','pov'] },
    g_lie_spread_2: { file:'skel_g_lie_spread_2.png', nohead:'skel_g_lie_spread_2_nohead.png', width:832,  height:1216, subjects:1, desc:'仰躺抬腿大开2(游戏)',tags:['lying','on back','legs up','spread legs','pov'] },
    g_lie_spread_3: { file:'skel_g_lie_spread_3.png', nohead:'skel_g_lie_spread_3_nohead.png', width:832,  height:1216, subjects:1, desc:'仰躺抬腿大开3(游戏)',tags:['lying','on back','legs up','spread legs','pov'] },
    // 仰躺抬腿 / 种付屈曲
    g_lie_legsup_1: { file:'skel_g_lie_legsup_1.png', nohead:'skel_g_lie_legsup_1_nohead.png', width:832,  height:1216, subjects:1, desc:'仰躺抬腿(游戏)',   tags:['lying','on back','legs up','knees up','mating press'] },
    g_lie_legsup_2: { file:'skel_g_lie_legsup_2.png', nohead:'skel_g_lie_legsup_2_nohead.png', width:1216, height:832,  subjects:1, desc:'仰躺抬腿2(游戏)',  tags:['lying','on back','legs up','knees up','mating press'] },
    // 蹲开腿 / M字
    g_squat_spread_1:{ file:'skel_g_squat_spread_1.png',nohead:'skel_g_squat_spread_1_nohead.png',width:832,height:1216, subjects:1, desc:'蹲姿张膝(游戏)',   tags:['squatting','spread legs','knees apart','m legs'] },
    g_squat_spread_2:{ file:'skel_g_squat_spread_2.png',nohead:'skel_g_squat_spread_2_nohead.png',width:832,height:1216, subjects:1, desc:'蹲姿张膝2(游戏)',  tags:['squatting','spread legs','knees apart','m legs'] },
    g_squat_spread_3:{ file:'skel_g_squat_spread_3.png',nohead:'skel_g_squat_spread_3_nohead.png',width:832,height:1216, subjects:1, desc:'蹲姿张膝3(游戏)',  tags:['squatting','spread legs','knees apart','m legs'] },
    // 跪开腿
    g_kneel_spread_1:{ file:'skel_g_kneel_spread_1.png',nohead:'skel_g_kneel_spread_1_nohead.png',width:832,height:1216, subjects:1, desc:'跪姿张膝(游戏)',   tags:['kneeling','on knees','knees apart','spread'] },
    g_kneel_spread_2:{ file:'skel_g_kneel_spread_2.png',nohead:'skel_g_kneel_spread_2_nohead.png',width:832,height:1216, subjects:1, desc:'跪姿张膝2(游戏)',  tags:['kneeling','on knees','knees apart','spread'] },
    // 跪
    g_kneel_1:      { file:'skel_g_kneel_1.png',      nohead:'skel_g_kneel_1_nohead.png',      width:832,  height:1216, subjects:1, desc:'跪姿(游戏)',       tags:['kneeling','on knees'] },
    g_kneel_2:      { file:'skel_g_kneel_2.png',      nohead:'skel_g_kneel_2_nohead.png',      width:832,  height:1216, subjects:1, desc:'跪姿2(游戏)',      tags:['kneeling','on knees'] },
    // 弯腰撅臀
    g_bent_over_1:  { file:'skel_g_bent_over_1.png',  nohead:'skel_g_bent_over_1_nohead.png',  width:1216, height:832,  subjects:1, desc:'弯腰撅臀(游戏)',   tags:['bent over','from behind','ass','top-down bottom-up','leaning forward'] },
    g_bent_over_2:  { file:'skel_g_bent_over_2.png',  nohead:'skel_g_bent_over_2_nohead.png',  width:1216, height:832,  subjects:1, desc:'弯腰撅臀2(游戏)',  tags:['bent over','from behind','ass','top-down bottom-up','leaning forward'] },
    // 平躺开腿
    g_lie_flat_spread_1:{ file:'skel_g_lie_flat_spread_1.png',nohead:'skel_g_lie_flat_spread_1_nohead.png',width:832,height:1216, subjects:1, desc:'平躺开腿(游戏)', tags:['lying','on back','spread legs'] },
    g_lie_flat_spread_2:{ file:'skel_g_lie_flat_spread_2.png',nohead:'skel_g_lie_flat_spread_2_nohead.png',width:832,height:1216, subjects:1, desc:'平躺开腿2(游戏)',tags:['lying','on back','spread legs'] },
    // 蹲
    g_squat_1:      { file:'skel_g_squat_1.png',      nohead:'skel_g_squat_1_nohead.png',      width:832,  height:1216, subjects:1, desc:'蹲姿(游戏)',       tags:['squatting'] },
    g_squat_2:      { file:'skel_g_squat_2.png',      nohead:'skel_g_squat_2_nohead.png',      width:832,  height:1216, subjects:1, desc:'蹲姿2(游戏)',      tags:['squatting'] },
    // 站立张腿
    g_stand_spread_1:{ file:'skel_g_stand_spread_1.png',nohead:'skel_g_stand_spread_1_nohead.png',width:832,height:1216, subjects:1, desc:'站立张腿(游戏)',   tags:['standing','spread legs'] },
    g_stand_spread_2:{ file:'skel_g_stand_spread_2.png',nohead:'skel_g_stand_spread_2_nohead.png',width:832,height:1216, subjects:1, desc:'站立张腿2(游戏)',  tags:['standing','spread legs'] },

    // ── hand-authored (kept: game set lacked these) ───────────────────────────
    cowgirl:         { file:'skel_cowgirl.png',         nohead:'skel_cowgirl_nohead.png',         width:832,  height:1216, subjects:1, desc:'骑乘正面',      tags:['cowgirl position','straddling','girl on top','sitting','looking at viewer','pov'] },
    reverse_cowgirl: { file:'skel_reverse_cowgirl.png', nohead:'skel_reverse_cowgirl_nohead.png', width:832,  height:1216, subjects:1, desc:'反向骑乘背视',  tags:['reverse cowgirl position','straddling','from behind','ass','back'] },
    against_wall:    { file:'skel_against_wall.png',    nohead:'skel_against_wall_nohead.png',    width:832,  height:1216, subjects:1, desc:'贴墙背视',      tags:['standing','against wall','from behind','ass','back'] },
    on_side:         { file:'skel_on_side.png',         nohead:'skel_on_side_nohead.png',         width:1216, height:832,  subjects:1, desc:'侧躺',          tags:['lying on side','spooning','from behind','curled'] },
    stand_legup:     { file:'skel_stand_legup.png',     nohead:'skel_stand_legup_nohead.png',     width:832,  height:1216, subjects:1, desc:'站立抬腿',      tags:['standing','leg up','leg lift','spread','one leg raised','looking at viewer'] },
    dogeza:          { file:'skel_dogeza_front.png',    nohead:'skel_dogeza_front.png',           width:1152, height:896,  subjects:1, desc:'土下座跪拜',    tags:['dogeza','prostration','kneeling','head down','bowing','submission'] },
    // ── hand-authored 2P/3P contact (female + male posed together) ────────────
    missionary:      { file:'skel_missionary.png',      nohead:'skel_missionary_nohead.png',      width:1216, height:832,  subjects:2, desc:'传教士双人',    tags:['sex','missionary','1boy','1girl','on back','legs up','vaginal','pov'] },
    doggy_pair:      { file:'skel_doggy_pair.png',      nohead:'skel_doggy_pair_nohead.png',      width:1216, height:832,  subjects:2, desc:'后入双人',      tags:['sex','doggystyle','from behind','1boy','1girl','all fours','vaginal'] },
    cowgirl_pair:    { file:'skel_cowgirl_pair.png',    nohead:'skel_cowgirl_pair_nohead.png',    width:832,  height:1216, subjects:2, desc:'骑乘双人',      tags:['sex','girl on top','cowgirl position','1boy','1girl','straddling','vaginal'] },
    spitroast:       { file:'skel_spitroast.png',       nohead:'skel_spitroast_nohead.png',       width:1216, height:832,  subjects:3, desc:'前后夹击三人',  tags:['sex','spitroast','group sex','2boys','1girl','all fours','oral','vaginal','double penetration'] },
};

// Chinese chat keyword -> preset. Scanned top-down; FIRST hit wins, so put more specific /
// multi-person phrases above the generic ones. Solo 体位 point at the top-scored game variant.
const KEYWORD_MAP = [
    // 3人 / 多人
    { zh:['前后夹击','前后夹','一前一后','双龙','双插','两根一起'], preset:'spitroast' },
    // 显式双人接触
    { zh:['双人骑乘','侧面骑乘','面对面坐上'], preset:'cowgirl_pair' },
    { zh:['双人后入','两人后入'], preset:'doggy_pair' },
    // 传教士 / 正常位 (real game solo POV)
    { zh:['传教士','正常位','面对面插','面对面做'], preset:'g_lie_spread_1' },
    // 后入 / 四肢着地 (real game)
    { zh:['后入式','后入位','背后进入','从后面操','从背后进','狗爬式被','四肢着地','趴跪','狗爬','跪趴','后入'], preset:'g_allfours_1' },
    // 反向 必须在 骑乘 之前 (hand)
    { zh:['反向骑乘','背对骑乘','背坐骑','背对着坐上'], preset:'reverse_cowgirl' },
    { zh:['骑乘','女上位','骑上来','骑到','跨坐上','坐上来动'], preset:'cowgirl' },
    // 种付 / 屈曲 / 仰躺抬腿 (real game)
    { zh:['种付','折叠位','屈曲位','折叠','屈曲'], preset:'g_lie_legsup_1' },
    // 仰躺开腿类 (real game)
    { zh:['仰躺开腿','平躺张腿','躺着张开','仰面抬腿','抬腿张开','躺下张腿'], preset:'g_lie_spread_1' },
    { zh:['仰躺抬腿','抬起双腿'], preset:'g_lie_legsup_1' },
    // 蹲开腿 / M字 (real game)
    { zh:['m字开腿','M字开腿','ｍ字','蹲下张','蹲着开','蹲开腿','半蹲开','蹲下岔','岔开腿蹲'], preset:'g_squat_spread_1' },
    // 跪开腿 (real game)
    { zh:['跪着张','跪下张','双膝跪','跪坐张','跪姿张膝','跪着开'], preset:'g_kneel_spread_1' },
    // 弯腰撅臀 (real game)
    { zh:['弯腰撅','撅起','撅着','趴桌','扶墙撅','弯腰翘臀','撅高'], preset:'g_bent_over_1' },
    // 平躺开腿 (real game)
    { zh:['平躺开腿','躺着开','平躺分腿'], preset:'g_lie_flat_spread_1' },
    // 侧躺 (hand)
    { zh:['侧躺','侧卧','侧入','侧身躺','侧着躺'], preset:'on_side' },
    // 贴墙 (hand)
    { zh:['贴墙','靠墙背对','壁咚背后','扶墙站','面壁'], preset:'against_wall' },
    // 站立抬腿 (hand)
    { zh:['单腿抬','金鸡独立','站立抬腿','抬腿站','抬起一条腿'], preset:'stand_legup' },
    // 土下座 (hand)
    { zh:['土下座','跪拜','磕头','跪地求','伏地'], preset:'dogeza' },
    // 站立张腿 (real game)
    { zh:['站立张腿','叉腿站','大字站','张腿站'], preset:'g_stand_spread_1' },
    // 蹲 (real game)
    { zh:['蹲下','蹲着','蹲姿','半蹲'], preset:'g_squat_1' },
    // 跪 (real game) — 放最后兜底
    { zh:['跪着','跪下','跪姿','跪坐','跪地'], preset:'g_kneel_1' },
];

// Return { name, ...preset } for the first matching keyword, or null.
export function matchPosePreset(text) {
    if (!text) return null;
    for (const { zh, preset } of KEYWORD_MAP) {
        for (const k of zh) {
            if (text.includes(k)) {
                const p = POSE_PRESETS[preset];
                if (p) return { name: preset, ...p };
            }
        }
    }
    return null;
}

export function getPosePreset(name) {
    const p = POSE_PRESETS[name];
    return p ? { name, ...p } : null;
}
