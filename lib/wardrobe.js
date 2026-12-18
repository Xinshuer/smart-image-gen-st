// 通用服装库：每个人穿得不一样，不用粉色。
//
// 12-18 用户："多数角色出现撞衣问题""多数角色的衣服都是粉色""每个人应该有不同的衣服样式（设置通用服装库，
// 库增加服装库服装数量），避免粉色，用常见的黑/白/香槟色/淡蓝/深蓝/红/淡黄/灰色/卡其色/驼色/咖啡色/焦糖色/米杏色/
// 摩卡棕/巧克力深棕/沙色/燕麦色"。
// 查出来的来源：卡里年轻角色的"平时"一大片是"粉色吊带 + 白色短裙"，"健身"几乎人人是运动内衣加瑜伽裤，
// 抽形象、发自拍时就全撞了。
//
// 做法（画图时现配，不改卡）：
//   1. 卡里的衣着照人物顺序过一遍：款式跟前面的人撞了的（主要衣物一样），从库里给她换一套同一类的；没撞的留着。
//      头纱、头巾、发饰、首饰这些认人的小东西照原样带过去。
//   2. 留下来的衣着里的粉色换成上面那十七种颜色里的一种（按人定，同一个人每次一样）。
//   3. 卡里没有画图条目的人（网友、路人）整套从库里配。
// 只管 平时 / 场合 / 私下 / 健身 / 内衣 这五类；上学、出勤、比赛这类职业装不换（制服本来就该一样）。

import { hashStr } from './face-variety.js';
import { garmentsOf } from './outfit-match.js';

// 给画图模型看的颜色词（中文是用户列的那十七种）
export const PALETTE = [
    'black',                 // 黑
    'white',                 // 白
    'champagne',             // 香槟色
    'light blue',            // 淡蓝
    'navy blue',             // 深蓝
    'red',                   // 红
    'pale yellow',           // 淡黄
    'grey',                  // 灰
    'khaki',                 // 卡其
    'camel',                 // 驼色
    'coffee brown',          // 咖啡色
    'caramel',               // 焦糖色
    'apricot beige',         // 米杏色
    'mocha brown',           // 摩卡棕
    'dark chocolate brown',  // 巧克力深棕
    'sand beige',            // 沙色
    'oatmeal',               // 燕麦色
];
const NEUTRAL = ['black', 'white', 'grey', 'oatmeal', 'sand beige', 'khaki', 'camel', 'apricot beige', 'champagne'];
// 内衣、睡衣常见的颜色
const INTIMATE = ['black', 'white', 'red', 'champagne', 'navy blue', 'light blue', 'grey', 'mocha brown', 'caramel', 'dark chocolate brown', 'apricot beige'];
const SPORTY = ['black', 'white', 'grey', 'navy blue', 'light blue', 'red', 'khaki', 'mocha brown', 'oatmeal', 'pale yellow', 'coffee brown'];

// age: y = 二十五岁以下合适，m = 三十岁以上合适，a = 都行。{a} 主色，{b} 配色（从素色里挑，跟主色不一样）。
const L = (id, age, tags) => ({ id, age, tags });
export const WARDROBE = {
    daily: [
        L('d01', 'a', '{a} knit sweater, ribbed sweater, v-neck, tight sweater, {b} jeans, high-waist jeans, skinny jeans, {b} ankle boots'),
        L('d02', 'a', '{a} shirt, silk shirt, collared shirt, partially unbuttoned, {b} pants, wide-leg pants, high-waist pants, thin belt, {b} high heels'),
        L('d03', 'y', '{a} t-shirt, cropped t-shirt, midriff, {b} denim shorts, short shorts, high-waist shorts, white sneakers'),
        L('d04', 'a', '{a} dress, knit dress, tight dress, short dress, long sleeves, square neckline, {b} knee boots'),
        L('d05', 'm', '{a} blouse, satin blouse, bow blouse, long sleeves, {b} pencil skirt, high-waist skirt, side slit, skin-colored pantyhose, {b} pumps'),
        L('d06', 'y', '{a} hoodie, oversized hoodie, {b} skirt, pleated skirt, miniskirt, white socks, white sneakers'),
        L('d07', 'a', '{a} trench coat, open coat, {b} turtleneck, tight turtleneck, {b} skirt, a-line skirt, short skirt, black pantyhose, ankle boots'),
        L('d08', 'a', '{a} dress, wrap dress, plunging neckline, short sleeves, knee-length dress, waist tie, {b} sandals, strappy heels'),
        L('d09', 'y', '{a} cardigan, cropped cardigan, buttoned cardigan, {b} skirt, denim skirt, miniskirt, {b} loafers, white socks'),
        L('d10', 'a', '{a} tank top, ribbed tank top, tight top, {b} pants, cargo pants, low-waist pants, midriff, white sneakers'),
        L('d11', 'm', '{a} dress, shirt dress, belted dress, collared dress, midi dress, rolled sleeves, {b} high heels'),
        L('d12', 'a', '{a} blazer, oversized blazer, open blazer, white camisole, {b} shorts, tailored shorts, high-waist shorts, {b} loafers'),
        L('d13', 'y', '{a} off-shoulder top, long sleeves, tight top, {b} jeans, flared jeans, high-waist jeans, platform sneakers'),
        L('d14', 'a', '{a} sweater, turtleneck sweater, sleeveless sweater, tight sweater, {b} skirt, leather skirt, miniskirt, black thighhighs, ankle boots'),
        L('d15', 'a', '{a} dress, slip dress, satin dress, midi dress, spaghetti straps, {b} cardigan, open cardigan, long cardigan, strappy sandals'),
        L('d16', 'y', '{a} polo shirt, tight shirt, short sleeves, {b} skirt, tennis skirt, pleated skirt, miniskirt, white sneakers, ankle socks'),
        L('d17', 'm', '{a} sweater, cashmere sweater, boat neck, {b} pants, cigarette pants, cropped pants, {b} flats, pointed flats'),
        L('d18', 'a', '{a} denim jacket, open jacket, white tank top, {b} skirt, long skirt, flowing skirt, side slit, sandals'),
        L('d19', 'a', '{a} bodysuit, long sleeves, scoop neck, tight bodysuit, {b} jeans, straight jeans, high-waist jeans, thin belt, high heels'),
        L('d20', 'y', '{a} crop top, halter top, bare shoulders, midriff, {b} skirt, wrap skirt, miniskirt, strappy sandals'),
        L('d21', 'a', '{a} dress, sweater dress, off-shoulder dress, short dress, long sleeves, {b} thigh boots'),
        L('d22', 'm', '{a} qipao, short qipao, cap sleeves, side slit, floral embroidery, {b} high heels'),
        L('d23', 'a', '{a} leather jacket, cropped jacket, open jacket, {b} t-shirt, tight t-shirt, black jeans, skinny jeans, ankle boots'),
        L('d24', 'y', '{a} shirt, oversized shirt, rolled sleeves, partially unbuttoned, {b} bike shorts, white sneakers, crew socks'),
        L('d25', 'a', '{a} camisole, satin camisole, lace trim, {b} pants, linen pants, wide-leg pants, high-waist pants, flat sandals'),
        L('d26', 'a', '{a} dress, sundress, square neckline, puffy short sleeves, short dress, {b} espadrilles'),
        L('d27', 'm', '{a} knit top, wrap top, plunging neckline, long sleeves, {b} skirt, satin skirt, midi skirt, bias-cut skirt, {b} mules'),
        L('d28', 'y', '{a} sweater vest, white shirt, collared shirt, {b} skirt, plaid skirt, pleated skirt, miniskirt, black kneehighs, loafers'),
        L('d29', 'a', '{a} jumpsuit, sleeveless jumpsuit, v-neck, wide-leg, waist belt, {b} high heels'),
        L('d30', 'a', '{a} corset top, strapless, tight top, {b} jeans, baggy jeans, low-waist jeans, midriff, sneakers'),
        L('d31', 'm', '{a} coat, wool coat, long coat, open coat, {b} dress, knit dress, tight dress, knee-length dress, black pantyhose, knee boots'),
        L('d32', 'y', '{a} tube top, bare shoulders, midriff, {b} overalls, denim overalls, short overalls, sneakers'),
        L('d33', 'a', '{a} shirt, linen shirt, tied shirt, front-tie top, midriff, {b} shorts, linen shorts, high-waist shorts, sandals'),
        L('d34', 'a', '{a} dress, bodycon dress, sleeveless dress, turtleneck dress, knee-length dress, back slit, {b} high heels'),
        L('d35', 'y', '{a} zip hoodie, cropped hoodie, partially unzipped, {b} leggings, high-waist leggings, chunky sneakers'),
        L('d36', 'm', '{a} vest, tailored vest, sleeveless, buttoned vest, {b} pants, suit pants, wide-leg pants, {b} high heels'),
        L('d37', 'a', '{a} cardigan, long cardigan, open cardigan, {b} dress, tank dress, ribbed dress, tight dress, short dress, sneakers'),
        L('d38', 'a', '{a} peplum top, square neckline, short sleeves, {b} skirt, pencil skirt, knee-length skirt, {b} slingback heels'),
        L('d39', 'y', '{a} baby tee, tight t-shirt, midriff, {b} skirt, cargo skirt, miniskirt, low-waist skirt, platform boots'),
        L('d40', 'a', '{a} blouse, chiffon blouse, see-through sleeves, tie neck, {b} shorts, high-waist shorts, pleated shorts, {b} block heels'),
        L('d41', 'a', '{a} sweater, off-shoulder sweater, oversized sweater, {b} skirt, satin skirt, miniskirt, bare legs, ankle boots'),
        L('d42', 'm', '{a} dress, halter dress, backless dress, midi dress, flowing dress, {b} wedge sandals'),
        L('d43', 'y', '{a} bomber jacket, open jacket, {b} crop top, sports bra top, {b} pants, track pants, sneakers'),
        L('d44', 'a', '{a} dress, shirt dress, denim dress, buttoned dress, short dress, waist belt, white sneakers'),
    ],
    formal: [
        L('f01', 'a', '{a} dress, evening gown, satin dress, strapless dress, long dress, side slit, {b} high heels'),
        L('f02', 'a', '{a} dress, cocktail dress, off-shoulder dress, tight dress, knee-length dress, {b} high heels, stiletto heels'),
        L('f03', 'm', '{a} qipao, long qipao, silk qipao, high collar, sleeveless, high side slit, {b} high heels'),
        L('f04', 'a', '{a} dress, slip dress, silk dress, backless dress, cowl neck, long dress, strappy heels'),
        L('f05', 'a', '{a} suit jacket, tailored jacket, plunging neckline, no shirt, {b} pants, suit pants, wide-leg pants, high heels'),
        L('f06', 'a', '{a} dress, halter dress, backless dress, long dress, sequins, {b} high heels'),
        L('f07', 'm', '{a} dress, velvet dress, long sleeves, plunging neckline, long dress, side slit, {b} pumps'),
        L('f08', 'y', '{a} dress, mini dress, strapless dress, corset dress, tulle skirt, {b} high heels, ankle strap heels'),
        L('f09', 'a', '{a} dress, one-shoulder dress, draped dress, long dress, thigh slit, {b} strappy heels'),
        L('f10', 'a', '{a} blazer dress, double-breasted, plunging neckline, short dress, black pantyhose, {b} high heels'),
        L('f11', 'm', '{a} dress, lace dress, long sleeves, see-through sleeves, knee-length dress, tight dress, {b} pumps'),
        L('f12', 'a', '{a} dress, mermaid dress, sweetheart neckline, strapless dress, long dress, {b} high heels'),
        L('f13', 'y', '{a} dress, cutout dress, tight dress, short dress, long sleeves, waist cutout, {b} thigh boots'),
        L('f14', 'a', '{a} top, satin top, cowl neck, spaghetti straps, {b} skirt, long skirt, satin skirt, high side slit, strappy heels'),
        L('f15', 'a', '{a} dress, backless dress, turtleneck dress, sleeveless dress, long dress, tight dress, {b} high heels'),
        L('f16', 'm', '{a} suit jacket, peplum jacket, {b} skirt, pencil skirt, knee-length skirt, back slit, skin-colored pantyhose, {b} pumps, pearl necklace'),
        L('f17', 'a', '{a} dress, plunging neckline, deep v-neck, long dress, flowing dress, waist sash, {b} high heels'),
        L('f18', 'y', '{a} dress, babydoll dress, puffy sleeves, square neckline, short dress, {b} mary janes, white thighhighs'),
        L('f19', 'a', '{a} dress, corset dress, lace-up back, off-shoulder dress, midi dress, {b} stiletto heels'),
        L('f20', 'a', '{a} jumpsuit, strapless jumpsuit, tight jumpsuit, wide-leg, waist belt, {b} high heels'),
        L('f21', 'm', '{a} dress, wrap dress, satin dress, long sleeves, plunging neckline, midi dress, {b} slingback heels'),
        L('f22', 'a', '{a} dress, sequin dress, spaghetti straps, short dress, tight dress, low back, {b} high heels'),
        L('f23', 'a', '{a} dress, high-low dress, strapless dress, ruffled dress, {b} strappy heels'),
        L('f24', 'a', '{a} dress, asymmetrical dress, long sleeves, single bare shoulder, tight dress, knee-length dress, {b} pumps'),
        L('f25', 'y', '{a} two-piece dress, cropped top, strapless top, {b} skirt, long skirt, high-waist skirt, side slit, high heels'),
        L('f26', 'm', '{a} dress, column dress, cape sleeves, high neck, long dress, {b} high heels, drop earrings'),
        L('f27', 'a', '{a} dress, bandage dress, square neckline, wide straps, knee-length dress, tight dress, {b} high heels'),
        L('f28', 'a', '{a} dress, tuxedo dress, lapels, plunging neckline, short dress, {b} thighhighs, {b} stiletto heels'),
    ],
    home: [
        L('h01', 'a', '{a} nightgown, silk nightgown, slip dress, spaghetti straps, short dress, lace trim, barefoot'),
        L('h02', 'a', '{a} pajamas, satin pajamas, long sleeves, buttoned shirt, partially unbuttoned, pajama shorts, barefoot'),
        L('h03', 'a', '{a} shirt, oversized shirt, boyfriend shirt, partially unbuttoned, bare legs, no pants, barefoot'),
        L('h04', 'm', '{a} robe, silk robe, short robe, loosely tied sash, cleavage, bare legs, barefoot'),
        L('h05', 'y', '{a} t-shirt, oversized t-shirt, off-shoulder, {b} shorts, dolphin shorts, bare legs, barefoot'),
        L('h06', 'a', '{a} camisole, ribbed camisole, tight camisole, {b} shorts, lounge shorts, cotton shorts, barefoot'),
        L('h07', 'a', '{a} sweater, oversized sweater, off-shoulder sweater, sweater dress, bare legs, {b} thigh socks'),
        L('h08', 'a', '{a} bathrobe, terry cloth robe, open robe, loosely tied, bare legs, slippers'),
        L('h09', 'y', '{a} tank top, cropped tank top, midriff, {b} sweatpants, low-waist pants, barefoot'),
        L('h10', 'm', '{a} nightgown, long nightgown, satin nightgown, plunging neckline, lace neckline, thigh slit, barefoot'),
        L('h11', 'a', '{a} babydoll, chiffon babydoll, see-through, open front, {a} panties, barefoot'),
        L('h12', 'a', '{a} lounge set, knit top, long sleeves, cropped top, {a} pants, knit pants, wide-leg pants, barefoot'),
        L('h13', 'a', '{a} chemise, lace chemise, short chemise, thin straps, low back, barefoot'),
        L('h14', 'y', '{a} hoodie, oversized hoodie, hood down, bare legs, no pants, {b} socks, crew socks'),
        L('h15', 'a', '{a} apron, naked apron, bare shoulders, sideboob, bare legs, barefoot'),
        L('h16', 'a', '{a} bralette, lace bralette, {b} cardigan, open cardigan, long cardigan, {a} shorts, lounge shorts, barefoot'),
        L('h17', 'm', '{a} kimono robe, satin robe, floral print, long robe, open robe, {a} slip dress, short dress, barefoot'),
        L('h18', 'a', '{a} towel, bath towel, naked towel, wrapped towel, bare shoulders, wet hair, barefoot'),
        L('h19', 'y', '{a} pajamas, camisole top, lace trim, {a} shorts, frilled shorts, barefoot'),
        L('h20', 'a', '{a} shirt, linen shirt, open shirt, {b} bra, lace bra, {b} panties, bare legs, barefoot'),
    ],
    gym: [
        L('g01', 'a', '{a} sports bra, racerback, {b} leggings, high-waist leggings, yoga pants, white sneakers'),
        L('g02', 'a', '{a} tank top, cropped tank top, tight top, midriff, {b} bike shorts, high-waist shorts, sneakers, ankle socks'),
        L('g03', 'y', '{a} sports bra, crisscross straps, {a} shorts, running shorts, split-side shorts, sneakers, sweatband'),
        L('g04', 'a', '{a} track jacket, cropped jacket, partially unzipped, {b} sports bra, {a} leggings, sneakers'),
        L('g05', 'a', '{a} bodysuit, sleeveless bodysuit, unitard, tight bodysuit, scoop back, sneakers'),
        L('g06', 'a', '{a} tennis dress, sleeveless dress, pleated skirt, short dress, white sneakers, visor'),
        L('g07', 'm', '{a} t-shirt, tight t-shirt, v-neck, {b} leggings, capri leggings, high-waist leggings, sneakers'),
        L('g08', 'y', '{a} crop top, long sleeves, thumb holes, tight top, midriff, {b} leggings, flared leggings, sneakers'),
        L('g09', 'a', '{a} sports bra, zip-front bra, high neck, {b} shorts, gym shorts, loose shorts, sneakers'),
        L('g10', 'a', '{a} leotard, long sleeves, highleg leotard, {b} leggings, footless leggings, ballet flats'),
        L('g11', 'a', '{a} swimsuit, one-piece swimsuit, competition swimsuit, highleg swimsuit, barefoot, wet'),
        L('g12', 'a', '{a} sports bra, one-shoulder bra, {a} leggings, cutout leggings, mesh panels, sneakers'),
        L('g13', 'y', '{a} tube top, bandeau, {b} sweatpants, joggers, low-waist pants, midriff, sneakers'),
        L('g14', 'a', '{a} tank top, open-side tank top, loose tank top, {b} sports bra, {b} bike shorts, sneakers'),
        L('g15', 'm', '{a} jacket, windbreaker, open jacket, {b} sports bra, {b} leggings, high-waist leggings, running shoes'),
        L('g16', 'a', '{a} polo shirt, sleeveless polo, tight shirt, {b} skirt, golf skirt, pleated skirt, miniskirt, white sneakers, visor'),
        L('g17', 'a', '{a} sports bra, longline bra, square neckline, {a} shorts, bike shorts, high-waist shorts, barefoot, yoga mat'),
        L('g18', 'y', '{a} hoodie, cropped hoodie, {b} leggings, high-waist leggings, sneakers, high ponytail'),
        L('g19', 'a', '{a} bikini, sports bikini, {b} shorts, board shorts, low-waist shorts, barefoot'),
        L('g20', 'a', '{a} wrap top, ballet top, long sleeves, {b} shorts, dance shorts, {b} leg warmers, barefoot'),
        L('g21', 'a', '{a} sports bra, strappy back, v-neck, {b} skirt, running skirt, miniskirt, sneakers'),
        L('g22', 'a', '{a} shirt, boxing shirt, sleeveless shirt, cropped shirt, {b} shorts, boxing shorts, hand wraps, sneakers'),
    ],
    lingerie: [
        L('l01', 'a', '{a} bra, lace bra, {a} panties, lace panties, {a} garter belt, black thighhighs, high heels'),
        L('l02', 'a', '{a} corset, lace-up corset, underbust corset, {a} thong, garter straps, {b} thighhighs, stiletto heels'),
        L('l03', 'a', '{a} teddy, lace teddy, plunging neckline, highleg, see-through, barefoot'),
        L('l04', 'a', '{a} babydoll, see-through babydoll, open front, {a} thong, barefoot'),
        L('l05', 'a', '{a} bodysuit, lace bodysuit, long sleeves, see-through, highleg, high heels'),
        L('l06', 'a', '{a} bra, balconette bra, satin bra, {a} panties, satin panties, side-tie panties, barefoot'),
        L('l07', 'm', '{a} bustier, satin bustier, {a} panties, high-waist panties, garter straps, skin-colored thighhighs, pumps'),
        L('l08', 'y', '{a} bralette, cotton bralette, {a} panties, cotton panties, low-rise panties, white thighhighs'),
        L('l09', 'a', '{a} bra, strappy bra, harness bra, {a} thong, strappy thong, black thighhighs, high heels'),
        L('l10', 'a', '{a} chemise, satin chemise, lace trim, short chemise, {a} thong, barefoot'),
        L('l11', 'a', '{a} bra, sheer bra, see-through bra, embroidered bra, {a} panties, sheer panties, see-through panties, high heels'),
        L('l12', 'a', '{a} bra, push-up bra, {a} g-string, {a} garter belt, fishnet thighhighs, stiletto heels'),
        L('l13', 'm', '{a} slip, silk slip, lace neckline, short slip, no panties, skin-colored thighhighs, lace-trimmed legwear'),
        L('l14', 'a', '{a} bra, cupless bra, open-cup bra, {a} panties, crotchless panties, {a} garter belt, black thighhighs'),
        L('l15', 'y', '{a} bra, bow bra, frilled bra, {a} panties, frilled panties, side-tie panties, white kneehighs'),
        L('l16', 'a', '{a} bodystocking, fishnet bodystocking, see-through, open crotch, high heels'),
        L('l17', 'a', '{a} bra, triangle bra, mesh bra, {a} thong, mesh thong, bare legs, barefoot'),
        L('l18', 'a', '{a} camisole, lace camisole, see-through camisole, {a} panties, tap pants, satin shorts, barefoot'),
        L('l19', 'm', '{a} bra, full-cup bra, lace bra, {a} panties, lace panties, black pantyhose, crotch seam, high heels'),
        L('l20', 'a', '{a} bra, halter bra, front-closure bra, {a} panties, cheeky panties, lace-trimmed panties, thigh strap'),
        L('l21', 'a', '{a} robe, see-through robe, open robe, lace robe, {a} bra, {a} thong, high heels'),
        L('l22', 'a', '{a} bra, bandeau bra, strapless bra, {a} panties, seamless panties, low-rise panties, barefoot'),
        L('l23', 'y', '{a} sports bra, ribbed bra, logo waistband, {a} panties, boyshorts, ribbed panties, white ankle socks'),
        L('l24', 'a', '{a} bra, velvet bra, underwire bra, {a} panties, velvet panties, high-cut panties, {a} choker, high heels'),
        L('l25', 'a', '{a} teddy, satin teddy, cutout teddy, backless, thong back, {b} thighhighs, lace-trimmed legwear'),
        L('l26', 'm', '{a} bra, longline bra, lace bra, {a} thong, lace thong, {a} garter belt, garter straps, black thighhighs, back-seam legwear, stiletto heels'),
        L('l27', 'a', '{a} bikini, micro bikini, string bikini, side-tie bikini bottom, barefoot'),
        L('l28', 'a', '{a} bra, shelf bra, quarter-cup bra, {a} panties, string panties, {a} lace gloves, high heels'),
        L('l29', 'a', '{a} bodysuit, mesh bodysuit, sleeveless, see-through, snap crotch, black thighhighs'),
        L('l30', 'a', '{a} bra, plunge bra, satin bra, {a} panties, brazilian panties, lace waistband, skin-colored thighhighs, pumps'),
    ],
};
const COLORS_FOR = { daily: PALETTE, formal: PALETTE, home: INTIMATE, gym: SPORTY, lingerie: INTIMATE };

// 卡里的衣着栏名 → 库里的类
const KEY_CAT = { 平时: 'daily', 日常: 'daily', 场合: 'formal', 正式: 'formal', 私下: 'home', 居家: 'home', 睡衣: 'home', 健身: 'gym', 运动: 'gym', 内衣: 'lingerie' };
export function categoryOf(key) { return KEY_CAT[String(key || '').trim()] || ''; }

const PINK_RE = /(?<![a-z-])(?:(?:light|hot|pale|rose|dark|baby|pastel|dusty|soft|bright|deep) )?pink(?![a-z-])/g;
/** 一串衣着 tag 里的粉色换成色板里的一种。key 一样换成的颜色就一样。 */
export function recolorPink(tags, key) {
    const s = String(tags || '');
    if (!/(?<![a-z-])pink(?![a-z-])/.test(s)) return s;
    // 这一套里已经有的颜色不再用（"粉色吊带 + 白色短裙"换成"白色吊带 + 白色短裙"就又是一个颜色了）
    const used = PALETTE.filter(c => new RegExp(`(?<![a-z])${c.split(' ').pop()}(?![a-z])`).test(s));
    const pool = PALETTE.filter(c => !used.includes(c));
    const color = (pool.length ? pool : PALETTE)[hashStr(`${key}|pink`) % (pool.length || PALETTE.length)];
    return s.replace(PINK_RE, color);
}
/** 聊天模型现写的 tag：只换衣物 tag 里的粉色（粉色的头发、乳头不动）。 */
export function recolorPinkInTags(tagList, key) {
    const g = new Set(garmentsOf(tagList).garmentTags);
    return tagList.map(t => (g.has(t) ? recolorPink(t, key) : t));
}

// 认人的小东西：换款式的时候照原样带过去
const KEEPSAKE = /(?<![a-z])(veil|hijab|headscarf|head scarf|mantilla|niqab|hair ornament|hairclip|hairpin|hairband|hair ribbon|hair bow|hair flower|necklace|earrings|glasses|eyewear|choker|bracelet|ring|watch|tiara|crown|headphones|animal ears|cat ears)(?![a-z])/;
function keepsakes(tags) {
    return String(tags || '').split(',').map(t => t.trim()).filter(t => t && KEEPSAKE.test(t.toLowerCase()));
}

const COLOR_WORDS = /(?<![a-z])(?:(?:light|dark|pale|deep|navy|wine|sand|apricot|coffee|mocha|chocolate|skin-colored) )*(?:black|white|red|blue|navy|green|yellow|purple|grey|gray|beige|brown|gold|silver|orange|champagne|khaki|camel|caramel|oatmeal|skin-colored)\s+/g;
const FOOT = /(?<![a-z])(thighhighs|pantyhose|stockings|socks|kneehighs|heels|sneakers|boots|sandals|slippers|shoes|footwear|pumps|loafers|flats|mary janes|legwear)(?![a-z])/;
/** 这一套的款式：是衣物的那些 tag（去掉颜色，不算鞋袜）。两套的款式重合六成以上算撞。 */
export function styleOf(tags) {
    const g = garmentsOf(tags);
    return [...new Set(g.garmentTags.map(t => t.replace(COLOR_WORDS, '').trim()).filter(t => t && !FOOT.test(t) && !KEEPSAKE.test(t)))].sort();
}
function overlap(x, y) {
    if (!x.length || !y.length) return 0;
    const ys = new Set(y);
    const hit = x.filter(t => ys.has(t)).length;
    return hit / (x.length + y.length - hit);
}

const ANY_COLOR = /(?<![a-z])(black|white|red|blue|navy|green|yellow|purple|grey|gray|beige|brown|gold|silver|orange|champagne|khaki|camel|caramel|oatmeal|skin-colored)(?![a-z])/;
function firstColor(tags) {
    return (String(tags || '').toLowerCase().match(ANY_COLOR) || [''])[0];
}

function fill(tpl, a, b) {
    return tpl.replace(/\{a\}/g, a).replace(/\{b\}/g, b);
}

/**
 * 从库里给这个人挑一套。
 * @param {'daily'|'formal'|'home'|'gym'|'lingerie'} cat
 * @param {string} key 一般是人名（同一个人每次挑到同一套）
 * @param {object} [opt]
 * @param {number} [opt.age]
 * @param {Set<string>} [opt.taken] 别人已经用掉的："库里的编号"和"编号+颜色"。挑到以后会记进去。
 * @param {string[]} [opt.avoidColors] 不用的颜色
 * @returns {{id:string, tags:string, color:string}}
 */
export function pickOutfit(cat, key, { age = 0, taken = null, avoidColors = [] } = {}) {
    const all = WARDROBE[cat] || WARDROBE.daily;
    const band = age && age <= 25 ? 'y' : age >= 30 ? 'm' : '';
    const pool = all.filter(o => o.age === 'a' || !band || o.age === band);
    const colors = (COLORS_FOR[cat] || PALETTE).filter(c => !avoidColors.includes(c));
    const h = hashStr(`${key}|${cat}`);
    let item = null, color = '';
    // 先找别人没穿过的款；款都用过了，找"款 + 颜色"没用过的
    for (let i = 0; i < pool.length && !item; i++) {
        const o = pool[(h + i) % pool.length];
        if (!taken || !taken.has(o.id)) item = o;
    }
    const start = hashStr(`${key}|${cat}|color`);
    if (!item) {
        outer: for (let i = 0; i < pool.length; i++) {
            const o = pool[(h + i) % pool.length];
            for (let j = 0; j < colors.length; j++) {
                const c = colors[(start + j) % colors.length];
                if (!taken.has(`${o.id}/${c}`)) { item = o; color = c; break outer; }
            }
        }
    }
    if (!item) item = pool[h % pool.length];
    if (!color) {
        color = colors[start % colors.length];
        for (let j = 0; taken && j < colors.length && taken.has(`${item.id}/${color}`); j++) color = colors[(start + j + 1) % colors.length];
    }
    const neutrals = NEUTRAL.filter(c => c !== color);
    const second = neutrals[hashStr(`${key}|${cat}|b`) % neutrals.length];
    if (taken) { taken.add(item.id); taken.add(`${item.id}/${color}`); }
    return { id: item.id, color, tags: fill(item.tags, color, second) };
}

/** 没有画图条目的人：整套从库里配（平时、场合、私下、健身、内衣）。 */
export function wardrobeFor(name, { age = 0 } = {}) {
    const out = {};
    for (const [key, cat] of [['平时', 'daily'], ['场合', 'formal'], ['私下', 'home'], ['健身', 'gym'], ['内衣', 'lingerie']]) {
        out[key] = pickOutfit(cat, name, { age }).tags;
    }
    return out;
}

/**
 * 卡里的画图条目过一遍：撞了款式的换成库里的，粉色换掉。原来的写法留在 outfitsOrig 里（认"她穿的是哪一套"时两份都对）。
 * 返回新的一组（不改传进来的）。
 */
export function dressAnchors(list) {
    const seen = {};    // 类 → 已经有人穿的：[{style, color}]
    const taken = {};   // 类 → 库里已经用掉的
    return (list || []).map((a) => {
        if (!a || a.male || !a.outfits) return a;
        const outfits = {};
        const swapped = [];
        for (const [key, raw] of Object.entries(a.outfits)) {
            const cat = categoryOf(key);
            let tags = recolorPink(raw, `${a.name}|${key}`);
            if (cat) {
                seen[cat] = seen[cat] || [];
                taken[cat] = taken[cat] || new Set();
                // 平时、场合看款式（抽形象、发自拍看到的就是这两套）；私下、健身、内衣款式本来就那几种，款式和颜色都一样才算撞
                const byStyle = cat === 'daily' || cat === 'formal';
                const style = styleOf(tags);
                const color = firstColor(tags);
                const clash = style.length && seen[cat].some(o => overlap(style, o.style) >= 0.6 && (byStyle || o.color === color));
                if (clash) {
                    const pick = pickOutfit(cat, a.name, { age: a.age, taken: taken[cat] });
                    tags = [...keepsakes(raw).map(t => recolorPink(t, `${a.name}|${key}`)), pick.tags].join(', ');
                    swapped.push(key);
                    seen[cat].push({ style: styleOf(pick.tags), color: firstColor(pick.tags) });
                } else if (style.length) {
                    seen[cat].push({ style, color });
                }
            }
            outfits[key] = tags;
        }
        return { ...a, outfits, outfitsOrig: a.outfits, swapped };
    });
}
