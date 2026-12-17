import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";
/* 專案原始碼與素材的 ZIP 包（scripts/package-source.py 打包產生，
   改版後重跑該腳本更新）；畫面上的「下載原始碼」按鈕下載它。 */
import sourceZipUrl from "./assets/wu-xia-wen-zi-mud-source.zip";

/* ================= 資料定義 ================= */

type SectId = "shaolin" | "wudang" | "huashan" | "emei" | "gaibang" | "xueshan" | "gumu" | "tangmen" | "mingjiao" | "xiaoyao";
/* kind "ult" 為舊存檔相容：原絕招欄位已取消，tier 3 武功改為可裝備出招的鎮派武功，
   殺招改由各攻擊武功在使用中機率領悟（見 KILL_MOVES）。 */
type SkillKind = "attack" | "ult" | "passive";
type Gender = "male" | "female";
type AttrKey = "str" | "agi" | "con" | "wit";
const ATTR_LABEL: Record<AttrKey, string> = { str: "臂力", agi: "身法", con: "根骨", wit: "悟性" };
const ATTR_DESC: Record<AttrKey, string> = {
str: "影響招式傷害，臂力越高出招越重。",
agi: "影響閃避、暴擊、逃跑與攻擊速度（身法高有機會連出第二招）。",
con: "影響氣血上限與受傷減免，根骨越厚越耐打，內力成長也更穩。",
wit: "影響熟練度取得、殺招領悟機率與內力上限，悟性越高學武越快。",
};
/* 門派性別鎖：少林只收男弟子、峨嵋與古墓只收女弟子，其餘七派男女都收。
   性別不影響數值強弱，只影響稱呼、劇情與門派氛圍。
   既有弟子與曾拜入該派者不受新規定影響，可回原門派。 */
const SECT_GENDER_LOCK: Partial<Record<SectId, Gender>> = { shaolin: "male", emei: "female", gumu: "female" };
function sectGenderLockText(sectId: SectId): string {
const lock = SECT_GENDER_LOCK[sectId];
return lock === "male" ? "只收男弟子" : lock === "female" ? "只收女弟子" : "男女弟子都收";
}
function heroTitle(g: { gender?: Gender | null }): string {
return g.gender === "female" ? "女俠" : "少俠";
}
/* 招式所屬兵器類型：劍法欄位裝劍術、拳法欄位裝拳腳掌法、棒法欄位裝棒法。
   被拆卸兵器後，劍術／棒法都使不出來，只能改用拳法欄位的招式。 */
type WeaponType = "sword" | "fist" | "staff" | "blade" | "dart" | "none";
const WEAPON_TYPE_LABEL: Record<WeaponType, string> = {
sword: "劍", fist: "拳掌", staff: "棍棒", blade: "刀", dart: "暗器", none: "無",
};
const WEAPON_SLOT_LABEL: Record<Exclude<WeaponType, "none">, string> = {
sword: "劍法欄位", blade: "刀法欄位", staff: "棍棒法欄位", fist: "拳掌欄位", dart: "暗器欄位",
};
/* 異常狀態：中毒（持續掉氣血，解毒丹解）、流血（持續掉血，金創藥／止血散止血）、
   內傷（內力回復變慢，打坐運轉週天或養氣丹養好）、麻痺點穴（出招變慢、閃躲招架下降，時間到自解）。
   依武功性質合理分配：刀法易流血、暗器淬毒易中毒、拳掌內功易內傷、指法點穴易麻痺。 */
type StatusType = "poison" | "bleed" | "internal" | "paralyze";
const STATUS_LABEL: Record<StatusType, string> = { poison: "中毒", bleed: "流血", internal: "內傷", paralyze: "麻痺點穴" };
interface StatusEffect { type: StatusType; rounds: number; power: number }

interface Skill {
id: string;
name: string;
kind: SkillKind;
mp: number;
power: number; // 傷害倍率
tier: number; // 0 基礎/通用，1 入門，2 進階，3 絕招
foundationReq: number; // 學習門檻：基礎武功（基礎劍術等）需達到的等級
literacyReq: number; // 研讀秘笈門檻：讀書識字需達到的等級
manualPrice: number; // 秘笈售價（銀兩，0=無秘笈）
learnCost: number; // 師父教導所需銀兩（另耗門派貢獻）
desc: string;
lines: string[];
weaponType?: WeaponType; // 未標示者由 SKILL_WEAPON_TYPE 對照表判定
disarmChance?: number; // 拆卸兵器招式：命中時拆掉對方兵器的基礎機率（0~1）
parry?: number; // 暗定的招架數值（基礎招架機率）：介面不顯示數字，只顯示攻守傾向，玩家自由搭配
status?: { type: StatusType; chance: number }; // 命中時附加異常狀態的機率（依武功性質）
critBonus?: number; // 暴擊率加成（華山快劍類）
resist?: Partial<Record<StatusType, number>>; // 內功心法的異常防護（1=免疫，特殊武功才有）
prereq?: { skillId: string; level: number }[]; // 前置武學樹：須先學會並練到等級
attrs?: AttrKey[]; // 對應屬性：熟練度與殺招領悟以悟性為主、對應屬性輔助（約七三比）
speedBonus?: number; // 攻擊速度加成（連出第二招機率）
innerEffects?: InnerEffects; // 內功心法複合特色
}
/* 內功心法複合特色：一套心法同時組合防禦／療傷／恢復／攻擊／氣血／招架／抗異常等，
   依門派特色搭配，不是單一取向。 */
interface InnerEffects {
mpBonus?: number; // 內力上限加成（另隨心法等級微增）
regen?: number; // 內力回復加成（戰鬥與平時）
atkPct?: number; // 攻擊加成比例
defPct?: number; // 受傷減免比例
hpBonus?: number; // 氣血上限加成
healPct?: number; // 療傷（金創藥／打坐）加成比例
crit?: number; // 暴擊率加成
dodge?: number; // 閃避率加成
parry?: number; // 招架率加成
speed?: number; // 攻擊速度加成
}

interface Sect {
id: SectId;
name: string;
master: string;
hallName: string; // 門派所在地（申請入門、學藝、接任務之處）
locationHint: string; // 從青石鎮前往的方向提示
rumor: string; // 高級武學的傳聞敘述（手冊用，保留神秘感）
npcs: { guide: string; teacher: string; elder: string; steward: string; librarian: string };
weapon: string;
foundationType?: WeaponType; // 基礎武功所屬武器種類（刀派基礎刀法、暗器派基礎暗器…）
inner: string;
desc: string;
bonus: { str: number; agi: number; con: number; wit: number};
trait: string;
skills: Skill[];
}

const COMMON_SKILLS: Skill[] = [
{
id: "basic", name: "基本拳腳", kind: "attack", weaponType: "fist", mp: 0, power: 1, tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "江湖人人會的拳腳，不耗內力。",
lines: ["你揮拳直擊{foe}面門", "你飛起一腳，踢向{foe}腰際", "你沉肩墜肘，一拳搗向{foe}胸口"],
},
{
id: "basic_inner", name: "一般吐納", kind: "passive", mp: 0, power: 0, tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "江湖人人會的吐納法門，裝備在內功心法欄位時緩緩回復內力；持續打坐運轉週天也能慢慢突破內力上限，只是比門派內功慢。拜入門派、修習門派內功後可改裝更高深的心法。",
lines: [],
},
];

/* 通用拳法（拆卸兵器專用）：不屬任何門派，在鎮上武館向教頭學習，
   門檻看基本拳腳等級。裝備在拳法招式欄位，切換拳腳出招後使用；
   命中持兵器的敵人時有機率拆卸其兵器，對方被拆後只能改以拳腳應敵。 */
const FIST_SKILLS: Skill[] = [
{
id: "qinna", name: "擒拿手", kind: "attack", weaponType: "fist", disarmChance: 0.12, mp: 4, power: 1.15, tier: 0, foundationReq: 10, literacyReq: 0, manualPrice: 0, learnCost: 10,
desc: "專扣手腕、拿捏關節的擒拿功夫。命中持兵器的敵人時，約 12% 機率拆卸其兵器（招式等級越高機率越高），被拆卸者只能改以拳腳應敵，攻擊大幅下降。基本拳腳達 10 級後，到鎮上武館向教頭學習（銀兩 40），裝備在拳法招式欄位。",
lines: ["你探手扣向{foe}持兵器的手腕，一招擒拿手拿捏其腕脈", "你身形一矮，擒拿手反扣{foe}手肘，順勢一扭", "你五指如鉤，擒拿手直拿{foe}肩井穴"],
},
{
id: "kongshou", name: "空手入白刃", kind: "attack", weaponType: "fist", disarmChance: 0.2, mp: 8, power: 1.3, tier: 0, foundationReq: 30, literacyReq: 0, manualPrice: 0, learnCost: 25,
desc: "空手奪白刃的絕活：看準來勢，雙掌一合夾住兵器順勢奪下。命中持兵器的敵人時，約 20% 機率拆卸其兵器（招式等級越高機率越高），被拆卸者只能改以拳腳應敵。基本拳腳達 30 級後，到鎮上武館向教頭學習（銀兩 105），裝備在拳法招式欄位。",
lines: ["你看準{foe}兵器來勢，雙掌一合——空手入白刃！", "你側身避過鋒芒，反手扣住{foe}兵器，空手入白刃順勢一奪", "你不退反進，空手入白刃直入{foe}中宮，雙掌夾向其兵器"],
},
];
const FIST_LEARN_COST: Record<string, { silver: number }> = {
qinna: { silver: 40 },
kongshou: { silver: 105 },
};
/* 江湖通用武功（不屬門派，向鎮上人物拜師學習）：
   刀法易流血、暗器淬毒易中毒、指法點穴易麻痺——異常狀態依武功性質分配。 */
const COMMON_EXTRA_SKILLS: Skill[] = [
{
id: "blade1", name: "血戰刀法", kind: "attack", weaponType: "blade", status: { type: "bleed", chance: 0.22 }, mp: 5, power: 1.4, tier: 0, foundationReq: 10, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "鎮上武館教頭私藏的刀法，刀刀見血，命中約 22% 機率使對手流血不止。基本拳腳達 10 級後到武館學習（銀兩 60），裝備在兵器招式欄位。",
lines: ["你血戰刀法一刀劈下，刀光帶血斬向{foe}", "你刀走偏鋒，斜削{foe}肋下，血光迸現"],
},
{
id: "blade2", name: "斷魂刀法", kind: "attack", weaponType: "blade", status: { type: "bleed", chance: 0.3 }, critBonus: 0.05, mp: 10, power: 1.85, tier: 0, foundationReq: 40, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "血戰刀法的進階，刀勢狠辣，命中約 30% 機率使對手流血。基本拳腳達 40 級後到武館學習（銀兩 180）。",
lines: ["你斷魂刀法刀光如練，連環三刀斬向{foe}", "你大喝一聲，斷魂刀直劈{foe}面門"],
},
{
id: "dart1", name: "淬毒暗器", kind: "attack", weaponType: "dart", status: { type: "poison", chance: 0.28 }, mp: 6, power: 1.2, tier: 0, foundationReq: 15, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "鎮西巷口老乞丐的壓箱底本事：暗器淬毒，命中約 28% 機率使對手中毒。攻擊不高，勝在陰毒。基本拳腳達 15 級後向老乞丐學習（銀兩 80），裝備在兵器招式欄位。",
lines: ["你手腕一抖，三枚淬毒暗器悄無聲息射向{foe}", "你袖中寒光一閃，淬毒暗器直取{foe}咽喉"],
},
{
id: "point1", name: "點穴指法", kind: "attack", weaponType: "fist", status: { type: "paralyze", chance: 0.22 }, mp: 6, power: 1.25, tier: 0, foundationReq: 20, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "專點穴道的指法，命中約 22% 機率使對手麻痺、出招遲滯。基本拳腳達 20 級後到武館向教頭學習（銀兩 90），裝備在拳法招式欄位。",
lines: ["你點穴指法指尖如錐，點向{foe}肩井穴", "你身形一晃，兩指疾點{foe}麻穴"],
},
];
const COMMON_EXTRA_LEARN: Record<string, { silver: number; roomId: string; teacher: string }> = {
blade1: { silver: 60, roomId: "wuguan", teacher: "武館教頭" },
blade2: { silver: 180, roomId: "wuguan", teacher: "武館教頭" },
dart1: { silver: 80, roomId: "westlane", teacher: "老乞丐" },
point1: { silver: 90, roomId: "wuguan", teacher: "武館教頭" },
};
/* 特殊內功（異常防護）：極難取得——傳說洞穴寶箱與 Boss 身上才有極低機率出現秘笈，
   研讀門檻也高。裝備在內功心法欄位時提供異常防護。 */
const SPECIAL_INNERS: Skill[] = [
{
id: "jiuyin", name: "九陰真經（殘卷）", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 0, literacyReq: 120, manualPrice: 0, learnCost: 0,
resist: { paralyze: 1, poison: 0.5 },
desc: "傳說中的絕世心法殘卷。裝備在內功心法欄位時：免疫點穴麻痺、中毒機率減半，內力上限 +40、回復加快。取得極難，研讀需讀書識字 120 級。",
lines: [],
},
{
id: "jiuyang", name: "九陽神功（殘卷）", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 0, literacyReq: 120, manualPrice: 0, learnCost: 0,
resist: { internal: 1, poison: 0.5 },
desc: "至陽至剛的絕世心法殘卷。裝備在內功心法欄位時：免疫內傷、中毒機率減半，內力上限 +40、回復加快。取得極難，研讀需讀書識字 120 級。",
lines: [],
},
];
/* 生活技能：製作四門。採圖紙制——初階圖紙向 NPC 拜師學藝，
   熟練度到 30／80 級有瓶頸，須找更厲害的師父指點才能再提升。 */
type CraftSkillId = "forging" | "tailoring" | "alchemy" | "crafting";
const CRAFT_SKILLS: Skill[] = [
{ id: "forging", name: "鍛造", kind: "passive", mp: 0, power: 0, tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0, desc: "生活技能。打造兵器與金屬防具，品質隨熟練度提升。向鐵匠鋪老周拜師學習；30 級後須找荒廢驛站的鑄劍師指點，80 級後找少林寺鑄造大師。", lines: [] },
{ id: "tailoring", name: "裁縫", kind: "passive", mp: 0, power: 0, tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0, desc: "生活技能。縫製衣物、褲子、鞋靴與布甲。向市集裁縫娘拜師學習；30 級後須找峨嵋外院繡娘指點，80 級後找峨嵋金頂的織造師太。", lines: [] },
{ id: "alchemy", name: "煉藥", kind: "passive", mp: 0, power: 0, tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0, desc: "生活技能。煉製金創藥、解毒丹、止血散與養氣丹。向藥鋪老郎中拜師學習；30 級後須找竹林幽谷採藥老人指點，80 級後找峨嵋派藥王師姐。", lines: [] },
{ id: "crafting", name: "巧匠", kind: "passive", mp: 0, power: 0, tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0, desc: "生活技能。製作項鍊、戒指等飾品與精巧器物。向鎮西巷口老乞丐拜師學習；30 級後須找武當後山機關道人指點，80 級後找丐幫庫房老算盤。", lines: [] },
];
const CRAFT_CAPS = [30, 80, 300];
/* 各製作技能的師父：stage 0 拜師、1 進階指點（30 級瓶頸）、2 宗師指點（80 級瓶頸） */
const CRAFT_MASTERS: Record<CraftSkillId, { roomId: string; name: string; cost: number }[]> = {
forging: [
{ roomId: "blacksmith", name: "鐵匠老周", cost: 60 },
{ roomId: "abandoned_station", name: "隱居鑄劍師", cost: 200 },
{ roomId: "shaolin_outer", name: "少林鑄造大師", cost: 500 },
],
tailoring: [
{ roomId: "market", name: "裁縫娘", cost: 50 },
{ roomId: "emei_outer", name: "峨嵋繡娘", cost: 180 },
{ roomId: "emei_hall", name: "織造師太", cost: 450 },
],
alchemy: [
{ roomId: "pharmacy", name: "老郎中", cost: 50 },
{ roomId: "deep_valley", name: "採藥老人", cost: 180 },
{ roomId: "emei_hall", name: "藥王師姐", cost: 450 },
],
crafting: [
{ roomId: "westlane", name: "老乞丐", cost: 60 },
{ roomId: "wudang_back", name: "機關道人", cost: 200 },
{ roomId: "gaibang_hall", name: "庫房老算盤", cost: 450 },
],
};
/* 各門派招式的兵器類型：劍派招式多為劍術，但峨嵋金頂綿掌、丐幫蓮花掌與降龍掌是拳掌，
   要裝備在拳法欄位；少林全是拳掌；打狗棒法是棒法。 */
const SKILL_WEAPON_TYPE: Record<string, WeaponType> = {
sl1: "fist", sl2: "fist", sl3: "fist",
wd1: "sword", wd2: "sword", wd3: "sword",
hs1: "sword", hs2: "sword", hs3: "sword",
em1: "sword", em2: "fist", em3: "sword",
gb1: "fist", gb2: "staff", gb3: "fist",
sl1b: "fist", sl2b: "fist", wd1b: "sword", wd2b: "sword",
hs1b: "sword", hs2b: "sword", em1b: "sword", em2b: "fist",
gb1b: "fist", gb2b: "fist",
sl_staff1: "staff", sl_staff2: "staff", wd_fist1: "fist", wd_fist2: "fist", hs_fist2: "fist",
xs1: "blade", xs1b: "blade", xs2: "blade", xs2b: "blade", xs_fist1: "fist", xs_fist2: "fist", xs3: "blade",
gm1: "sword", gm1b: "sword", gm2: "sword", gm_dart1: "dart", gm_dart2: "dart", gm2b: "fist", gm3: "sword",
tm1: "dart", tm1b: "dart", tm2: "dart", tm2b: "dart", tm_fist1: "fist", tm_knife2: "blade", tm3: "dart",
mj1: "blade", mj1b: "fist", mj2: "blade", mj2b: "fist", mj_fist2: "fist", mj3: "fist",
xy1: "fist", xy1b: "fist", xy2: "fist", xy2b: "fist", xy_sword1: "sword", xy_sword2: "sword", xy3: "fist",
};

/* 每種戰鬥武功暗定的招架數值：有些武功招架高、攻擊低（如太極劍、擒拿手），
   有些攻擊高、招架低（如狂風快劍、絕招）。玩家把一門武功裝進「招架欄位」，
   戰鬥中被攻擊時依該武功的招架數值（隨等級微增）判定是否招架成功；
   攻擊欄位與招架欄位可自由搭配，走攻守取捨。數值不公開，介面只顯示傾向。 */
const SKILL_PARRY: Record<string, number> = {
basic: 0.06, foundation: 0.08, qinna: 0.14, kongshou: 0.16,
sl1: 0.1, sl2: 0.07, sl3: 0.05,
wd1: 0.18, wd2: 0.12, wd3: 0.08,
hs1: 0.05, hs2: 0.03, hs3: 0.02,
em1: 0.14, em2: 0.1, em3: 0.05,
gb1: 0.09, gb2: 0.13, gb3: 0.04,
sl1b: 0.15, sl2b: 0.07, wd1b: 0.17, wd2b: 0.11,
hs1b: 0.05, hs2b: 0.04, em1b: 0.13, em2b: 0.09,
gb1b: 0.1, gb2b: 0.06, blade1: 0.06, blade2: 0.04, dart1: 0.03, point1: 0.12,
sl_staff1: 0.13, sl_staff2: 0.06, wd_fist1: 0.17, wd_fist2: 0.11, hs_fist2: 0.05,
xs1: 0.08, xs1b: 0.14, xs2: 0.05, xs2b: 0.07, xs_fist1: 0.1, xs_fist2: 0.08, xs3: 0.03,
gm1: 0.13, gm1b: 0.16, gm2: 0.08, gm_dart1: 0.04, gm_dart2: 0.05, gm2b: 0.1, gm3: 0.04,
tm1: 0.04, tm1b: 0.06, tm2: 0.03, tm2b: 0.05, tm_fist1: 0.09, tm_knife2: 0.06, tm3: 0.02,
mj1: 0.07, mj1b: 0.12, mj2: 0.05, mj2b: 0.14, mj_fist2: 0.06, mj3: 0.05,
xy1: 0.12, xy1b: 0.15, xy2: 0.09, xy2b: 0.1, xy_sword1: 0.11, xy_sword2: 0.07, xy3: 0.06,
};
function parryValueOf(skill: Skill): number {
return skill.parry ?? SKILL_PARRY[skill.id] ?? 0.05;
}
/* 招架傾向（不洩露暗定數值，讓玩家憑傾向搭配攻守） */
function parryLabel(skill: Skill): string {
const v = parryValueOf(skill);
if (v >= 0.14) return "擅長招架";
if (v >= 0.1) return "攻守均衡";
if (v >= 0.07) return "招架平平";
return "重攻輕守";
}

const SECTS: Sect[] = [
{
id: "shaolin", name: "少林派", master: "慧明大師", weapon: "拳掌", inner: "易筋經（入門）",
desc: "天下武功出少林。拳勢沉穩，根骨深厚，最耐打。",
bonus: { str: 3, agi: 0, con: 3, wit: 0}, trait: "防禦 +20%",
hallName: "少林寺·大雄寶殿", locationHint: "青石鎮西，經客棧往西上嵩山",
rumor: "江湖傳聞，少林七十二絕技深藏藏經閣，歷代高僧能練成一門者已是鳳毛麟角；至於那門掌出如山崩的絕學，更只在老江湖的酒後談資裡出現，見過的人都說不清。",
npcs: { guide: "接引僧慧空", teacher: "外門教頭慧能", elder: "傳功長老慧遠", steward: "執事弟子慧真", librarian: "藏經閣執事慧文" },
skills: [
{ id: "sl1", name: "羅漢拳", kind: "attack", mp: 4, power: 1.35, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "少林入門拳法，招招扎實。", lines: ["你使出羅漢拳「黑虎掏心」，直取{foe}心窩", "你一招「羅漢獻杵」，雙拳齊出轟向{foe}"]},
{ id: "sl2", name: "韋陀掌", kind: "attack", status: { type: "internal", chance: 0.18 }, mp: 9, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力剛猛，開碑裂石，掌力透體易震出內傷。", lines: ["你掌運內力，一式韋陀掌拍向{foe}天靈", "你大喝一聲，韋陀掌挾風雷之勢壓向{foe}"]},
{ id: "sl1b", name: "伏虎拳", kind: "attack", mp: 4, power: 1.25, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "少林入門拳法，守勢沉穩、擅長招架，攻擊平平但穩扎穩打。", lines: ["你伏虎拳沉腰坐馬，一拳穩穩轟向{foe}", "你拳勢如伏虎待發，倏地撲向{foe}"]},
{ id: "sl2b", name: "般若掌", kind: "attack", status: { type: "internal", chance: 0.25 }, mp: 10, power: 1.7, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力綿密如潮，專震對手內腑，易造成內傷，內力消耗略高。", lines: ["你般若掌掌力如潮，一波波湧向{foe}胸腹", "你雙掌連環，般若掌暗勁透入{foe}經脈"]},
{ id: "sl_staff1", name: "羅漢棍", kind: "attack", weaponType: "staff", mp: 4, power: 1.3, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "少林棍法入門，棍勢沉穩、攻守均衡，須裝備棍棒使用。重臂力、根骨。", lines: ["你羅漢棍一棍橫掃，棍風沉沉壓向{foe}", "你棍走中宮，一式「羅漢獻杵」點向{foe}胸口"]},
{ id: "sl_staff2", name: "瘋魔杖法", kind: "attack", weaponType: "staff", mp: 9, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "棍勢如瘋魔亂舞，勢大力沉，須裝備棍棒使用。需先學羅漢棍並練到 20 級。重臂力、根骨。", lines: ["你瘋魔杖法棍影如山，劈頭蓋臉砸向{foe}", "你大喝一聲，長棍挾風雷之勢橫掃{foe}"]},
{ id: "sl3", name: "大力金剛掌", kind: "ult", status: { type: "internal", chance: 0.35 }, mp: 30, power: 3.2, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "少林絕學，掌出如山崩。", lines: ["你雙掌合十，旋即推出——大力金剛掌！掌風如山，壓向{foe}"]},
],
},
{
id: "wudang", name: "武當派", master: "清虛道長", weapon: "長劍", inner: "純陽無極功（入門）",
desc: "以柔克剛，後發制人。劍意綿綿，善於化解攻勢。",
bonus: { str: 0, agi: 2, con: 1, wit: 3}, trait: "招架率 +15%",
hallName: "武當派·紫霄宮", locationHint: "青石鎮北，經鎮上武館往北上武當山",
rumor: "傳說武當劍法練到極致，劍意能與天地陰陽相合，一劍既出如太極圖流轉；只是清虛道長從不示人，弟子們也只敢在夜深人靜時私下猜測。",
npcs: { guide: "接引道童清風", teacher: "外門教頭清松", elder: "傳功長老清玄", steward: "執事弟子清河", librarian: "藏經閣執事清書" },
skills: [
{ id: "wd1", name: "太極劍", kind: "attack", disarmChance: 0.04, mp: 4, power: 1.35, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "劍走圓弧，連綿不絕，擅長招架。劍圈纏住對方兵器時，約 4% 機率順勢拆卸其兵器。", lines: ["你長劍畫圓，一招太極劍纏向{foe}", "你劍尖輕顫，太極劍意如水銀瀉地，罩向{foe}"]},
{ id: "wd2", name: "柔雲劍法", kind: "attack", mp: 9, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "劍勢如雲，虛實難測。", lines: ["你劍光一閃，柔雲劍法幻出三道劍影，刺向{foe}", "你身隨劍走，一式「雲捲雲舒」削向{foe}手腕"]},
{ id: "wd1b", name: "繞指柔劍", kind: "attack", disarmChance: 0.06, mp: 5, power: 1.25, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "劍身柔軟如帶，專纏對方兵器，招架上乘、拆卸兵器機率略高，攻擊平平。", lines: ["你繞指柔劍劍光如帶，纏向{foe}兵器", "你手腕輕抖，柔劍如蛇般捲向{foe}"]},
{ id: "wd2b", name: "神門十三劍", kind: "attack", status: { type: "paralyze", chance: 0.2 }, mp: 10, power: 1.7, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "劍尖專點神門穴，命中易使對手手腕麻痺、出招遲滯。", lines: ["你神門十三劍劍尖連點，專取{foe}手腕神門穴", "你劍光一閃，點向{foe}腕脈"]},
{ id: "wd_fist1", name: "太極拳", kind: "attack", weaponType: "fist", disarmChance: 0.05, mp: 4, power: 1.3, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "武當拳法入門，以柔克剛、擅長招架，空手使用；拳圈纏住對方兵器時約 5% 機率拆卸。重身法、悟性。", lines: ["你太極拳雙手畫圓，攬雀尾纏向{foe}", "你一式「雲手」撥開{foe}攻勢，順勢一掌推出"]},
{ id: "wd_fist2", name: "武當綿掌", kind: "attack", weaponType: "fist", status: { type: "internal", chance: 0.2 }, mp: 9, power: 1.75, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力綿柔後勁長，暗勁透體易震出內傷，空手使用。需先學太極拳並練到 20 級。重身法、悟性。", lines: ["你武當綿掌一掌輕飄飄拍出，暗勁透入{foe}體內", "你掌影連綿，綿掌如水般湧向{foe}"]},
{ id: "wd3", name: "太極劍意", kind: "ult", mp: 30, power: 3.2, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "陰陽相濟，一劍定乾坤。", lines: ["你劍意陡盛，太極圖在劍尖流轉——一劍刺出，{foe}避無可避"]},
],
},
{
id: "huashan", name: "華山派", master: "岳清風", weapon: "長劍", inner: "紫霞功（入門）",
desc: "劍宗氣宗之爭未休，出劍奇險，快如閃電。",
bonus: { str: 2, agi: 3, con: 0, wit: 1}, trait: "暴擊率 +12%",
hallName: "華山派·正氣堂", locationHint: "青石鎮東，經回春藥鋪往東走華山險道",
rumor: "華山劍宗與氣宗之爭未休，江湖上只知華山有一門三劍連環、劍劍奪命的鎮派絕招；據說出劍之快，旁人連劍光都看不清，更別說拆解招式。",
npcs: { guide: "接引弟子林青", teacher: "外門教頭趙一峰", elder: "傳功長老寧清羽", steward: "執事弟子施青山", librarian: "藏經閣執事書劍" },
skills: [
{ id: "hs1", name: "華山劍法", kind: "attack", status: { type: "bleed", chance: 0.08 }, critBonus: 0.05, mp: 4, power: 1.4, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "奇險峻秀，招招奪命。", lines: ["你一招「白虹貫日」，劍光直刺{foe}咽喉", "你劍走偏鋒，華山劍法斜削{foe}肋下"]},
{ id: "hs2", name: "狂風快劍", kind: "attack", status: { type: "bleed", chance: 0.14 }, critBonus: 0.08, mp: 9, power: 1.85, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "劍速如狂風驟雨，暴擊頻頻，劍劍見血易造成流血。", lines: ["你狂風快劍連出七劍，劍劍不離{foe}要害", "你身形疾轉，劍光織成一片光幕罩向{foe}"]},
{ id: "hs1b", name: "希夷劍法", kind: "attack", critBonus: 0.1, mp: 5, power: 1.3, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "劍招若有若無、虛實難測，暴擊率高，招架平平。", lines: ["你希夷劍法劍光忽隱忽現，刺向{foe}", "你一劍似虛似實，{foe}看不清來路"]},
{ id: "hs2b", name: "太岳三青峰", kind: "attack", status: { type: "bleed", chance: 0.2 }, mp: 10, power: 1.75, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "三劍如三峰並起，劍勢沉重，割傷極深易流血不止。", lines: ["你太岳三青峰三劍連環，劍劍沉重劈向{foe}", "你劍勢如山峰壓下，斬向{foe}肩頭"]},
{ id: "hs_fist2", name: "劈石破玉拳", kind: "attack", weaponType: "fist", status: { type: "bleed", chance: 0.12 }, critBonus: 0.05, mp: 9, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "華山拳法，拳勢剛猛、劈石破玉，空手使用。需先學華山劍法並練到 20 級。重臂力、身法。", lines: ["你劈石破玉拳一拳劈下，拳風如刀斬向{foe}", "你沉腰坐馬，一記重拳轟向{foe}胸口"]},
{ id: "hs3", name: "奪命連環三仙劍", kind: "ult", mp: 30, power: 3.3, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "華山鎮派絕招，三劍連環。", lines: ["奪命連環三仙劍！三道劍光首尾相連，刺向{foe}"]},
],
},
{
id: "emei", name: "峨嵋派", master: "靜慧師太", weapon: "長劍", inner: "峨嵋九陽功（入門）",
desc: "劍法輕靈，內外兼修，醫理與療傷之術冠絕江湖。",
bonus: { str: 0, agi: 2, con: 1, wit: 3}, trait: "金創藥與打坐療傷效果 +50%",
hallName: "峨嵋派·金頂大殿", locationHint: "青石鎮東南，經竹林往東上峨嵋山",
rumor: "峨嵋劍法輕靈，內外兼修；傳聞金頂之上另有一門決絕無比的劍意，歷代掌門秘而不宣，江湖中人只聞其名，未見其招。",
npcs: { guide: "接引弟子靜心", teacher: "外門教頭靜慈", elder: "傳功長老靜玄", steward: "執事弟子靜安", librarian: "藏經閣執事靜文" },
skills: [
{ id: "em1", name: "峨嵋劍法", kind: "attack", disarmChance: 0.04, mp: 4, power: 1.35, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "輕靈飄逸，如佛光普照。劍尖點中對方手腕時，約 4% 機率拆卸其兵器。", lines: ["你劍尖輕點，一招「佛光普照」刺向{foe}", "你身姿曼妙，峨嵋劍法如行雲流水攻向{foe}"]},
{ id: "em2", name: "金頂綿掌", kind: "attack", status: { type: "internal", chance: 0.2 }, mp: 9, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力陰柔，後勁綿長，暗勁透體易震出內傷。", lines: ["你一掌輕飄飄拍出，金頂綿掌的暗勁透入{foe}體內", "你掌影翻飛，綿掌如潮水般湧向{foe}"]},
{ id: "em1b", name: "回風拂柳劍", kind: "attack", mp: 3, power: 1.25, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "劍勢如柳枝拂風，攻守均衡、內力消耗低，適合久戰。", lines: ["你回風拂柳劍劍光輕拂，削向{foe}", "你身隨劍走，一式拂柳式點向{foe}"]},
{ id: "em2b", name: "佛光掌", kind: "attack", status: { type: "internal", chance: 0.22 }, mp: 10, power: 1.7, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌出如佛光普照，掌力溫和卻後勁驚人，易震傷對手經脈。", lines: ["你佛光掌一掌拍出，掌風溫潤卻沉重，壓向{foe}", "你雙掌合十旋即推出，佛光掌勁力透入{foe}體內"]},
{ id: "em3", name: "滅絕劍意", kind: "ult", mp: 30, power: 3.2, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "劍意決絕，不留餘地。", lines: ["你劍意陡然決絕，滅絕劍意化作一道寒光，斬向{foe}"]},
],
},
{
id: "gaibang", name: "丐幫", master: "洪九公", weapon: "竹棒", inner: "混天功（入門）",
desc: "天下第一大幫，弟子遍布江湖，打狗棒法名震天下。",
bonus: { str: 2, agi: 2, con: 2, wit: 0}, trait: "戰利銀兩 +30%",
hallName: "丐幫分舵·破廟", locationHint: "青石鎮西南，經鎮口往西、沿破廟小徑往南",
rumor: "丐幫弟子遍布天下，鎮幫絕學據說掌出龍吟、威震江湖；只是幫主傳功向來只傳親傳弟子，尋常江湖人連遠遠看一眼的機會都沒有。",
npcs: { guide: "接引弟子阿福", teacher: "外門教頭陳阿九", elder: "傳功長老鐵拐劉", steward: "執事弟子小六子", librarian: "庫房執事老算盤" },
skills: [
{ id: "gb1", name: "蓮花掌", kind: "attack", mp: 4, power: 1.35, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "丐幫入門掌法，樸實無華。", lines: ["你一招蓮花掌拍向{foe}胸口", "你掌勢連綿，蓮花掌如落英繽紛罩向{foe}"]},
{ id: "gb2", name: "打狗棒法", kind: "attack", status: { type: "paralyze", chance: 0.1 }, disarmChance: 0.07, mp: 9, power: 1.85, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "棒影重重，專打惡狗。「挑」字訣點中手腕時，約 7% 機率挑飛對方兵器。", lines: ["你竹棒一抖，打狗棒法「棒打雙犬」掃向{foe}雙腿", "你棒走偏門，一式「挑」字訣點向{foe}手腕"]},
{ id: "gb1b", name: "銅錘手", kind: "attack", status: { type: "paralyze", chance: 0.12 }, mp: 4, power: 1.3, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "雙手如銅錘，專砸對手關節，命中易使對手麻痺遲滯。", lines: ["你銅錘手雙拳如錘，砸向{foe}肩頭", "你一拳搗向{foe}肘關節"]},
{ id: "gb2b", name: "劈空掌", kind: "attack", status: { type: "internal", chance: 0.22 }, mp: 10, power: 1.75, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力隔空而發，專震內腑，易造成內傷。", lines: ["你劈空掌隔空一劈，掌風直透{foe}胸腹", "你沉腰吐氣，劈空掌勁力如牆壓向{foe}"]},
{ id: "gb3", name: "降龍掌", kind: "ult", status: { type: "internal", chance: 0.35 }, mp: 30, power: 3.3, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "丐幫鎮幫絕學，掌出龍吟。", lines: ["你雙掌推出，降龍掌掌力化作龍形，咆哮著撲向{foe}"]},
],
},{
id: "xueshan", name: "雪山派", master: "白寒松", weapon: "單刀", foundationType: "blade", inner: "寒玉功（入門）",
desc: "地處極北雪山，刀法為主，刀勢帶寒勁。路途險遠，能走到山門的，都是有毅力的人。",
bonus: { str: 3, agi: 2, con: 1, wit: 0}, trait: "寒勁：刀法易使對手手腳麻痺",
hallName: "雪山派·凌霄殿", locationHint: "青石鎮西北，經嵩山後山往西走西行官道，過寒松驛再北上雪山（路途險遠，備足乾糧）",
rumor: "江湖傳聞雪山派有一門刀法，刀出如飛狐掠雪，寒氣透骨；歷代掌門只傳親傳弟子，見過的人都說刀光過處，連雪花都凝在半空。",
npcs: { guide: "接引弟子韓雪", teacher: "外門教頭石鐵山", elder: "傳功長老冷梅", steward: "執事弟子白小樓", librarian: "藏經閣執事雪青" },
skills: [
{ id: "xs1", name: "雪山刀法", kind: "attack", weaponType: "blade", status: { type: "bleed", chance: 0.16 }, mp: 4, power: 1.4, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "雪山入門刀法，刀刀帶寒，割傷易流血，須裝備刀。重臂力、身法。", lines: ["你雪山刀法一刀劈下，寒光帶雪斬向{foe}", "你刀走雪原，一式「寒梅映雪」斜削{foe}肋下"]},
{ id: "xs1b", name: "寒梅刀法", kind: "attack", weaponType: "blade", mp: 4, power: 1.28, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "守勢如寒梅傲雪，擅長招架，須裝備刀。重臂力、身法。", lines: ["你寒梅刀法刀光如梅枝橫斜，封住{foe}來勢順勢反削", "你刀勢沉穩，一式「傲雪凌霜」劈向{foe}"]},
{ id: "xs2", name: "冷月刀法", kind: "attack", weaponType: "blade", status: { type: "bleed", chance: 0.22 }, critBonus: 0.06, mp: 9, power: 1.85, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "刀光如冷月清輝，暴擊與流血兼具，須裝備刀。需先學雪山刀法並練到 20 級。重臂力、身法。", lines: ["你冷月刀法刀光如月，連環三刀斬向{foe}", "你身隨刀走，一式「月照雪原」直劈{foe}面門"]},
{ id: "xs2b", name: "雪夜刀法", kind: "attack", weaponType: "blade", status: { type: "paralyze", chance: 0.2 }, mp: 10, power: 1.75, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "寒勁透刀，命中易使對手手腳麻痺，須裝備刀。需先學寒梅刀法並練到 20 級。重臂力、身法。", lines: ["你雪夜刀法寒氣逼人，一刀削向{foe}手腕", "你刀光隱沒於風雪，倏地劈向{foe}肩頭"]},
{ id: "xs_fist1", name: "雪山掌", kind: "attack", weaponType: "fist", status: { type: "internal", chance: 0.16 }, mp: 4, power: 1.32, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "雪山拳掌，掌力帶寒、暗勁透體，空手使用。重臂力、身法。", lines: ["你雪山掌一掌拍出，寒風撲向{foe}胸腹", "你雙掌連環，掌影如雪片紛飛罩向{foe}"]},
{ id: "xs_fist2", name: "寒冰掌", kind: "attack", weaponType: "fist", status: { type: "paralyze", chance: 0.24 }, mp: 10, power: 1.78, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力冰寒刺骨，命中易使對手麻痺遲滯，空手使用。需先學雪山掌並練到 20 級。重臂力、身法。", lines: ["你寒冰掌掌風冰寒，一掌印向{foe}胸口", "你掌力凝霜，雙掌齊出凍向{foe}雙臂"]},
{ id: "xs3", name: "飛狐刀法", kind: "ult", weaponType: "blade", status: { type: "bleed", chance: 0.3 }, critBonus: 0.08, mp: 30, power: 3.3, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "雪山鎮派刀法，刀出如飛狐掠雪。需冷月刀法與雪夜刀法各 25 級。", lines: ["飛狐刀法！你刀光化作一道白影掠雪而過，斬向{foe}"]},
],
},
{
id: "gumu", name: "古墓派", master: "林素心", weapon: "長劍", foundationType: "sword", inner: "玉女心經（入門）",
desc: "終南山古墓之中，劍法輕靈、輕功絕世，只收女弟子。墓中清冷，弟子心性淡泊，出手卻毫不留情。",
bonus: { str: 0, agi: 3, con: 1, wit: 2}, trait: "身法靈動：閃避 +5%",
hallName: "古墓派·寒玉堂", locationHint: "青石鎮南，經密林往南走終南山道，過終南山麓小鎮再入古墓外松林",
rumor: "傳聞古墓派劍法練到極致，劍光如玉女穿梭、無跡可尋；墓中寒玉床與玉蜂更是江湖奇談，只是古墓派只收女弟子，外人連墓門都難近。",
npcs: { guide: "接引弟子小環", teacher: "外門教頭孫婆婆", elder: "傳功長老李莫愁衣缽傳人李青蘿", steward: "執事弟子程英", librarian: "藏經閣執事陸無雙" },
skills: [
{ id: "gm1", name: "玉女劍法", kind: "attack", weaponType: "sword", disarmChance: 0.04, mp: 4, power: 1.36, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "劍勢輕靈如玉女起舞，劍尖點腕約 4% 機率拆卸兵器，須裝備劍。重身法、悟性。", lines: ["你玉女劍法劍光輕靈，一劍點向{foe}手腕", "你身姿曼妙，劍隨身轉刺向{foe}咽喉"]},
{ id: "gm1b", name: "素心劍法", kind: "attack", weaponType: "sword", mp: 3, power: 1.26, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "心如止水，守勢上乘、擅長招架，內力消耗低，須裝備劍。重身法、悟性。", lines: ["你素心劍法劍光如水，封住{foe}攻勢順勢反刺", "你一劍平平刺出，後發先至點向{foe}"]},
{ id: "gm2", name: "玉女素心劍", kind: "attack", weaponType: "sword", critBonus: 0.08, status: { type: "bleed", chance: 0.12 }, mp: 9, power: 1.86, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "雙劍合璧的路數化作單劍，劍速極快、暴擊頻頻，須裝備劍。需先學玉女劍法並練到 20 級。重身法、悟性。", lines: ["你玉女素心劍劍光如練，連環刺向{foe}要害", "你身形疾轉，劍影織成一片寒光罩向{foe}"]},
{ id: "gm_dart1", name: "玉蜂針", kind: "attack", weaponType: "dart", status: { type: "poison", chance: 0.22 }, mp: 5, power: 1.28, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "細如蜂針的暗器，淬有玉蜂毒，命中易中毒，須裝備暗器。重身法、悟性。", lines: ["你指尖一彈，玉蜂針悄無聲息射向{foe}", "你袖中寒光一閃，三枚玉蜂針分取{foe}上中下三路"]},
{ id: "gm_dart2", name: "冰魄銀針", kind: "attack", weaponType: "dart", status: { type: "poison", chance: 0.32 }, critBonus: 0.05, mp: 10, power: 1.72, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "針身冰寒、毒性猛烈，須裝備暗器。需先學玉蜂針並練到 20 級。重身法、悟性。", lines: ["你冰魄銀針破空而至，寒光直取{foe}咽喉", "你雙手連彈，冰魄銀針如雨罩向{foe}"]},
{ id: "gm2b", name: "寒玉掌", kind: "attack", weaponType: "fist", status: { type: "internal", chance: 0.22 }, mp: 9, power: 1.76, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "在寒玉床上練就的掌力，陰寒透體易震出內傷，空手使用。需先學素心劍法並練到 20 級。重身法、悟性。", lines: ["你寒玉掌一掌拍出，陰寒掌力透入{foe}體內", "你掌影翻飛，寒氣逼得{foe}連連後退"]},
{ id: "gm3", name: "天羅地網劍", kind: "ult", weaponType: "sword", status: { type: "paralyze", chance: 0.25 }, mp: 30, power: 3.25, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "古墓鎮派劍法，劍光織成天羅地網。需玉女素心劍與寒玉掌各 25 級。", lines: ["天羅地網劍！你劍光如網罩下，{foe}避無可避"]},
],
},
{
id: "tangmen", name: "唐門", master: "唐無影", weapon: "暗器", foundationType: "dart", inner: "唐門毒經（入門）",
desc: "蜀地唐門，暗器與毒冠絕江湖。唐門弟子出手不見光，江湖人寧可得罪少林，也不願被唐門惦記。",
bonus: { str: 1, agi: 3, con: 0, wit: 2}, trait: "抗毒：中毒機率大減，暗器更易使對手中毒",
hallName: "唐門·唐家堡", locationHint: "青石鎮東南，經峨嵋藏經閣外蜀道棧道南下，過唐家堡外鎮與蜀地竹海",
rumor: "唐門暗器手法千變萬化，傳聞最厲害的一門暗器出手時如孔雀開屏，見過的人都已經不在人世；唐門的毒更是無藥可解的代名詞。",
npcs: { guide: "接引弟子唐小刀", teacher: "外門教頭唐鐵手", elder: "傳功長老唐毒翁", steward: "執事弟子唐靈", librarian: "藏經閣執事唐書" },
skills: [
{ id: "tm1", name: "唐門暗器", kind: "attack", weaponType: "dart", status: { type: "poison", chance: 0.26 }, mp: 5, power: 1.32, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "唐門入門暗器，淬毒見血封喉，須裝備暗器。重身法、悟性。", lines: ["你手腕一抖，唐門暗器悄無聲息射向{foe}", "你袖中寒光連閃，暗器分取{foe}要害"]},
{ id: "tm1b", name: "飛蝗石", kind: "attack", weaponType: "dart", status: { type: "paralyze", chance: 0.14 }, mp: 4, power: 1.26, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "石子打穴的手法，命中易使對手麻痺，須裝備暗器。重身法、悟性。", lines: ["你飛蝗石脫手而出，專打{foe}穴道", "你指尖連彈，石子如蝗群撲向{foe}"]},
{ id: "tm2", name: "暴雨梨花針", kind: "attack", weaponType: "dart", status: { type: "poison", chance: 0.3 }, critBonus: 0.06, mp: 10, power: 1.84, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "針如暴雨梨花，避無可避，須裝備暗器。需先學唐門暗器並練到 20 級。重身法、悟性。", lines: ["暴雨梨花針！漫天寒光罩向{foe}", "你雙手連揮，銀針如雨潑向{foe}"]},
{ id: "tm2b", name: "子母追魂膽", kind: "attack", weaponType: "dart", status: { type: "bleed", chance: 0.2 }, mp: 9, power: 1.78, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "子母雙膽、追魂奪命，命中易流血不止，須裝備暗器。需先學飛蝗石並練到 20 級。重身法、悟性。", lines: ["你子母追魂膽一前一後，呼嘯著砸向{foe}", "你暗器出手帶著弧線，繞向{foe}背後要害"]},
{ id: "tm_fist1", name: "唐門毒掌", kind: "attack", weaponType: "fist", status: { type: "poison", chance: 0.24 }, mp: 5, power: 1.34, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "掌上淬毒，拍中即中毒，空手使用。重身法、悟性。", lines: ["你唐門毒掌一掌拍向{foe}胸口，掌風帶腥", "你雙掌翻飛，毒掌影影綽綽罩向{foe}"]},
{ id: "tm_knife2", name: "毒龍刀法", kind: "attack", weaponType: "blade", status: { type: "poison", chance: 0.26 }, mp: 9, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "唐門短刀淬毒，刀刀見血封喉，須裝備刀。需先學唐門毒掌並練到 20 級。重身法、悟性。", lines: ["你毒龍刀法刀光泛青，一刀削向{foe}咽喉", "你短刀連環，刀刀不離{foe}要害"]},
{ id: "tm3", name: "孔雀翎", kind: "ult", weaponType: "dart", status: { type: "poison", chance: 0.4 }, critBonus: 0.1, mp: 30, power: 3.35, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "唐門鎮派暗器，出手如孔雀開屏。需暴雨梨花針與子母追魂膽各 25 級。", lines: ["孔雀翎！你暗器出手化作一片絢爛光幕，罩向{foe}"]},
],
},
{
id: "mingjiao", name: "明教", master: "陽頂天衣缽傳人謝遜風", weapon: "單刀", foundationType: "blade", inner: "聖火心法（入門）",
desc: "光明頂上明教，刀法與拳掌並重，教眾如火如荼。明教行事亦正亦邪，江湖人敬而遠之。",
bonus: { str: 3, agi: 1, con: 2, wit: 0}, trait: "爆發：氣血越低，攻擊越猛",
hallName: "明教·光明頂", locationHint: "青石鎮極西，經西行官道、寒松驛再西入荒漠，過黃沙驛與瀚海石林上光明頂",
rumor: "傳聞明教鎮教神功練成後，掌力可挪移乾坤、借力打力；光明頂聖火不熄，歷代教主的武功深淺，江湖上從來沒人摸得清。",
npcs: { guide: "接引弟子殷野王門下殷離", teacher: "外門教頭韋一笑門下韋青", elder: "傳功長老范遙", steward: "執事弟子楊逍門下楊不悔", librarian: "藏經閣執事小昭" },
skills: [
{ id: "mj1", name: "烈火刀法", kind: "attack", weaponType: "blade", status: { type: "bleed", chance: 0.18 }, mp: 4, power: 1.42, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "刀勢如烈火燎原，割傷易流血，須裝備刀。重臂力、根骨。", lines: ["你烈火刀法一刀劈下，刀光如火斬向{foe}", "你刀勢連綿，如野火燎原罩向{foe}"]},
{ id: "mj1b", name: "聖火拳", kind: "attack", weaponType: "fist", status: { type: "internal", chance: 0.16 }, mp: 4, power: 1.34, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "明教入門拳法，拳勢剛猛、暗勁透體，空手使用。重臂力、根骨。", lines: ["你聖火拳一拳轟出，拳風灼熱逼向{foe}", "你雙拳連環，如聖火跳動罩向{foe}"]},
{ id: "mj2", name: "乾坤刀法", kind: "attack", weaponType: "blade", critBonus: 0.07, status: { type: "bleed", chance: 0.2 }, mp: 9, power: 1.88, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "刀法暗合乾坤挪移之意，暴擊凌厲，須裝備刀。需先學烈火刀法並練到 20 級。重臂力、根骨。", lines: ["你乾坤刀法刀光一轉，借勢反劈{foe}", "你大喝一聲，刀勢如乾坤倒轉壓向{foe}"]},
{ id: "mj2b", name: "大挪移掌", kind: "attack", weaponType: "fist", status: { type: "internal", chance: 0.24 }, disarmChance: 0.06, mp: 10, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "借力打力、挪移乾坤，擅長招架，約 6% 機率拆卸兵器，空手使用。需先學聖火拳並練到 20 級。重臂力、根骨。", lines: ["你大挪移掌一引一推，將{foe}的勁力挪移反震", "你掌圈流轉，順勢一掌拍向{foe}胸口"]},
{ id: "mj_fist2", name: "烈火掌", kind: "attack", weaponType: "fist", status: { type: "internal", chance: 0.28 }, mp: 10, power: 1.82, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力灼熱如火，專震內腑，空手使用。需先學聖火拳並練到 20 級。重臂力、根骨。", lines: ["你烈火掌一掌拍出，熱浪撲向{foe}面門", "你雙掌齊出，掌力如火山噴發轟向{foe}"]},
{ id: "mj3", name: "乾坤大挪移", kind: "ult", weaponType: "fist", status: { type: "internal", chance: 0.35 }, mp: 30, power: 3.35, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "明教鎮教神功，挪移乾坤、借力打力。需乾坤刀法與大挪移掌各 25 級。", lines: ["乾坤大挪移！你雙掌一引一推，{foe}的勁力盡數反震回去"]},
],
},
{
id: "xiaoyao", name: "逍遙派", master: "無崖子衣缽傳人蘇星河", weapon: "拳掌", foundationType: "fist", inner: "逍遙心法（入門）",
desc: "逍遙派隱居擂鼓山，拳掌與輕功出神入化，收徒最重悟性與緣分——不是走過去就能拜的。",
bonus: { str: 0, agi: 2, con: 1, wit: 3}, trait: "內力生生不息：內力回復加快，運轉週天更快",
hallName: "逍遙派·逍遙谷", locationHint: "青石鎮東北，經華山藏經閣外東行官道到洛水渡口，再北上擂鼓山（入門需悟性與奇遇）",
rumor: "逍遙派武功飄然若仙，傳聞其內功練到極致可返老還童、近乎先天；擂鼓山珍瓏棋局數十年無人能解，解棋之人，或許便是逍遙派要等的人。",
npcs: { guide: "接引弟子函谷八友之薛慕華", teacher: "外門教頭康廣陵", elder: "傳功長老蘇星河", steward: "執事弟子苟讀", librarian: "藏經閣執事吳領軍" },
skills: [
{ id: "xy1", name: "逍遙掌", kind: "attack", weaponType: "fist", mp: 4, power: 1.36, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "掌勢飄然若仙，攻守均衡，空手使用。重悟性、身法。", lines: ["你逍遙掌一掌拍出，掌影飄忽罩向{foe}", "你身形一晃，掌勢如行雲流水攻向{foe}"]},
{ id: "xy1b", name: "凌波掌", kind: "attack", weaponType: "fist", disarmChance: 0.05, mp: 4, power: 1.28, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "步法與掌法相合，擅長招架，約 5% 機率拆卸兵器，空手使用。重悟性、身法。", lines: ["你凌波掌踏著卦位，一掌繞向{foe}手腕", "你身形如凌波微步，掌勢連綿罩向{foe}"]},
{ id: "xy2", name: "天山折梅手", kind: "attack", weaponType: "fist", status: { type: "paralyze", chance: 0.22 }, disarmChance: 0.08, mp: 10, power: 1.84, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "天下武功招式盡在其中，專拿關節穴道，空手使用。需先學逍遙掌並練到 20 級。重悟性、身法。", lines: ["你天山折梅手五指如梅，扣向{foe}關節", "你招式千變萬化，一式折梅手拿向{foe}腕脈"]},
{ id: "xy2b", name: "白虹掌", kind: "attack", weaponType: "fist", status: { type: "internal", chance: 0.24 }, mp: 9, power: 1.8, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "掌力曲直如意、隔空傷人，空手使用。需先學凌波掌並練到 20 級。重悟性、身法。", lines: ["你白虹掌掌力一曲，繞過{foe}防禦印在其胸口", "你隔空一掌，白虹般的掌力直透{foe}體內"]},
{ id: "xy_sword1", name: "逍遙劍法", kind: "attack", weaponType: "sword", mp: 4, power: 1.36, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 40, learnCost: 20, desc: "劍勢逍遙自在、不拘一格，須裝備劍。重悟性、身法。", lines: ["你逍遙劍法劍光飄忽，一劍刺向{foe}", "你劍隨意走，劍尖挽出劍花罩向{foe}"]},
{ id: "xy_sword2", name: "秋水劍法", kind: "attack", weaponType: "sword", critBonus: 0.07, status: { type: "bleed", chance: 0.14 }, mp: 9, power: 1.84, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 120, learnCost: 50, desc: "劍光如秋水長天，暴擊凌厲，須裝備劍。需先學逍遙劍法並練到 20 級。重悟性、身法。", lines: ["你秋水劍法劍光如水，連環刺向{foe}", "你一劍西來，如秋水共長天一色斬向{foe}"]},
{ id: "xy3", name: "北冥神掌", kind: "ult", weaponType: "fist", status: { type: "internal", chance: 0.35 }, mp: 30, power: 3.3, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 300, learnCost: 120, desc: "逍遙鎮派掌法，掌力如北冥之海、深不可測。需天山折梅手與白虹掌各 25 級。", lines: ["北冥神掌！你雙掌推出，掌力如海潮般湧向{foe}"]},
],
},
];

function sectOf(id: SectId): Sect {
return SECTS.find((s) => s.id === id)?? (SECTS[0] as Sect);
}
/* ================= 前置武學樹 / 對應屬性 / 複合效果 =================
   高階武功須先學會前置一至兩種武功並練到等級，不能跳級；師父、藏經閣與
   武功說明都會標明前置條件與還差多少。資料結構以 skillId 對照表擴充，
   第二批雪山、古墓、唐門、明教、逍遙五派與藏經閣分層可直接沿用。
   對應屬性：熟練度取得與殺招領悟都以悟性為主、對應屬性輔助，約七三比。 */
const SKILL_PREREQ: Record<string, { skillId: string; level: number }[]> = {
sl2: [{ skillId: "sl1", level: 20 }], sl2b: [{ skillId: "sl1b", level: 20 }],
sl_staff2: [{ skillId: "sl_staff1", level: 20 }],
sl3: [{ skillId: "sl2", level: 25 }, { skillId: "sl2b", level: 25 }],
wd2: [{ skillId: "wd1", level: 20 }], wd2b: [{ skillId: "wd1b", level: 20 }],
wd_fist2: [{ skillId: "wd_fist1", level: 20 }],
wd3: [{ skillId: "wd2", level: 25 }, { skillId: "wd2b", level: 25 }],
hs2: [{ skillId: "hs1", level: 20 }], hs2b: [{ skillId: "hs1b", level: 20 }],
hs_fist2: [{ skillId: "hs1", level: 20 }],
hs3: [{ skillId: "hs2", level: 25 }, { skillId: "hs2b", level: 25 }],
em2: [{ skillId: "em1", level: 20 }], em2b: [{ skillId: "em1b", level: 20 }],
em3: [{ skillId: "em2", level: 25 }, { skillId: "em2b", level: 25 }],
gb2: [{ skillId: "gb1", level: 20 }], gb2b: [{ skillId: "gb1b", level: 20 }],
gb3: [{ skillId: "gb2", level: 25 }, { skillId: "gb2b", level: 25 }],
blade2: [{ skillId: "blade1", level: 25 }],
kongshou: [{ skillId: "qinna", level: 20 }],
qg_sl2: [{ skillId: "qg_sl1", level: 20 }], qg_sl3: [{ skillId: "qg_sl2", level: 25 }],
qg_wd2: [{ skillId: "qg_wd1", level: 20 }], qg_wd3: [{ skillId: "qg_wd2", level: 25 }],
qg_hs2: [{ skillId: "qg_hs1", level: 20 }], qg_hs3: [{ skillId: "qg_hs2", level: 25 }],
qg_em2: [{ skillId: "qg_em1", level: 20 }], qg_em3: [{ skillId: "qg_em2", level: 25 }],
qg_gb2: [{ skillId: "qg_gb1", level: 20 }], qg_gb3: [{ skillId: "qg_gb2", level: 25 }],
xs2: [{ skillId: "xs1", level: 20 }], xs2b: [{ skillId: "xs1b", level: 20 }],
xs_fist2: [{ skillId: "xs_fist1", level: 20 }],
xs3: [{ skillId: "xs2", level: 25 }, { skillId: "xs2b", level: 25 }],
gm2: [{ skillId: "gm1", level: 20 }], gm2b: [{ skillId: "gm1b", level: 20 }],
gm_dart2: [{ skillId: "gm_dart1", level: 20 }],
gm3: [{ skillId: "gm2", level: 25 }, { skillId: "gm2b", level: 25 }],
tm2: [{ skillId: "tm1", level: 20 }], tm2b: [{ skillId: "tm1b", level: 20 }],
tm_knife2: [{ skillId: "tm_fist1", level: 20 }],
tm3: [{ skillId: "tm2", level: 25 }, { skillId: "tm2b", level: 25 }],
mj2: [{ skillId: "mj1", level: 20 }], mj2b: [{ skillId: "mj1b", level: 20 }],
mj_fist2: [{ skillId: "mj1b", level: 20 }],
mj3: [{ skillId: "mj2", level: 25 }, { skillId: "mj2b", level: 25 }],
xy2: [{ skillId: "xy1", level: 20 }], xy2b: [{ skillId: "xy1b", level: 20 }],
xy_sword2: [{ skillId: "xy_sword1", level: 20 }],
xy3: [{ skillId: "xy2", level: 25 }, { skillId: "xy2b", level: 25 }],
qg_xs2: [{ skillId: "qg_xs1", level: 20 }], qg_xs3: [{ skillId: "qg_xs2", level: 25 }],
qg_gm2: [{ skillId: "qg_gm1", level: 20 }], qg_gm3: [{ skillId: "qg_gm2", level: 25 }],
qg_tm2: [{ skillId: "qg_tm1", level: 20 }], qg_tm3: [{ skillId: "qg_tm2", level: 25 }],
qg_mj2: [{ skillId: "qg_mj1", level: 20 }], qg_mj3: [{ skillId: "qg_mj2", level: 25 }],
qg_xy2: [{ skillId: "qg_xy1", level: 20 }], qg_xy3: [{ skillId: "qg_xy2", level: 25 }],
};
/* 各門派武功對應屬性（依 id 前綴判定，學遍各家也正確） */
const SECT_ATTR_AFFINITY: Record<string, AttrKey[]> = {
sl: ["str", "con"], wd: ["agi", "wit"], hs: ["agi", "str"],
em: ["agi", "wit"], gb: ["str", "con"],
xs: ["str", "agi"], gm: ["agi", "wit"], tm: ["agi", "wit"],
mj: ["str", "con"], xy: ["wit", "agi"],
};
const SKILL_ATTRS: Record<string, AttrKey[]> = {
basic: ["str", "con"], foundation: ["str", "agi"], footwork: ["agi"],
qinna: ["agi", "str"], kongshou: ["agi", "wit"],
blade1: ["str", "agi"], blade2: ["str", "agi"], dart1: ["agi", "wit"], point1: ["agi", "wit"],
basic_inner: ["con", "wit"], literacy: ["wit"], lockpick: ["agi", "wit"],
forging: ["str", "con"], tailoring: ["agi", "wit"], alchemy: ["wit", "con"], crafting: ["agi", "wit"],
jiuyin: ["wit", "agi"], jiuyang: ["con", "str"],
};
function skillAttrs(skill: Skill): AttrKey[] {
if (skill.attrs) return skill.attrs;
if (SKILL_ATTRS[skill.id]) return SKILL_ATTRS[skill.id] as AttrKey[];
const prefix = skill.id.replace(/^qg_/, "").slice(0, 2);
if (SECT_ATTR_AFFINITY[prefix]) return SECT_ATTR_AFFINITY[prefix] as AttrKey[];
if (skill.id.startsWith("inner_")) {
const sectId = skill.id.split("_")[1] as SectId;
const pre = { shaolin: "sl", wudang: "wd", huashan: "hs", emei: "em", gaibang: "gb", xueshan: "xs", gumu: "gm", tangmen: "tm", mingjiao: "mj", xiaoyao: "xy" }[sectId];
if (pre && SECT_ATTR_AFFINITY[pre]) return SECT_ATTR_AFFINITY[pre] as AttrKey[];
}
return ["wit"];
}
function skillAttrsText(skill: Skill): string {
return `重${skillAttrs(skill).map((a) => ATTR_LABEL[a]).join("、")}`;
}
/* 攻擊武功複合效果：攻速加成（另有攻擊、招架、異常狀態、暴擊等既有效果組合） */
const SKILL_SPEED: Record<string, number> = {
hs1: 0.04, hs2: 0.1, hs1b: 0.07, hs3: 0.06, em1: 0.04, em1b: 0.05,
wd1: 0.03, wd_fist1: 0.03, dart1: 0.06, point1: 0.05, gb2: 0.04, sl_staff2: 0.03,
gm1: 0.05, gm2: 0.1, gm_dart1: 0.07, gm_dart2: 0.09, gm3: 0.06,
tm1: 0.07, tm2: 0.11, tm2b: 0.06, tm3: 0.08, xy1: 0.05, xy1b: 0.08, xy2: 0.09, xy_sword2: 0.07,
xs2: 0.05, mj2: 0.04,
};
function enrichSkill(skill: Skill): Skill {
return {
...skill,
prereq: skill.prereq ?? SKILL_PREREQ[skill.id],
attrs: skillAttrs(skill),
speedBonus: skill.speedBonus ?? SKILL_SPEED[skill.id] ?? 0,
};
}
/* 前置條件文字與缺口（師父／藏經閣／武功說明共用） */
function prereqText(g: GameState, sect: Sect | null, skill: Skill): string | null {
const reqs = skill.prereq ?? SKILL_PREREQ[skill.id];
if (!reqs || reqs.length === 0) return null;
const parts = reqs.map((r) => {
const name = skillOf(sect, r.skillId)?.name ?? r.skillId;
const lv = g.skillLevels[r.skillId] ?? 0;
const learned = g.learned.includes(r.skillId);
return learned
? `「${name}」${r.level} 級（目前 ${lv} 級${lv >= r.level ? "，已達標" : `，還差 ${r.level - lv} 級`}）`
: `先學會「${name}」並練到 ${r.level} 級（尚未學會）`;
});
return `前置：${parts.join("、")}`;
}
function prereqGateMsg(g: GameState, sect: Sect | null, skill: Skill): string | null {
const reqs = skill.prereq ?? SKILL_PREREQ[skill.id];
if (!reqs) return null;
const missing = reqs.filter((r) => !g.learned.includes(r.skillId) || (g.skillLevels[r.skillId] ?? 0) < r.level);
if (missing.length === 0) return null;
return `「${skill.name}」是高階武功，須先打好根基：${prereqText(g, sect, skill)}。把前置武功練上去再來吧——武學一途，跳級不得。`;
}

/* ================= 殺招系統（取代絕招欄位） =================
   每套攻擊武功練到等級門檻後，不會立刻學會殺招，而是在後續使用該武功時
   純機率領悟（不加保底，運氣也是實力的一部分），領悟率以悟性為主、
   對應屬性輔助。殺招有自己的等級與熟練度，只有觸發時才增加；等級越高
   觸發機率與傷害越高。發動額外消耗內力，內力不足則不觸發。
   招架／閃躲成功後，下一招反擊觸發已領悟殺招的機率大幅提高。 */
interface KillMoveDef { name: string; threshold: number; line: string; learnLine: string }
const KILL_MOVES: Record<string, KillMoveDef> = {
basic: { name: "黑虎掏心·殺", threshold: 25, line: "你忽然拳勢一變，一記殺招直搗{foe}心窩！", learnLine: "你日日苦練基本拳腳，這一拳打出，忽然覺得拳路中多了一分從未有過的變化——你領悟了基本拳腳的殺招！" },
foundation: { name: "根基一擊", threshold: 25, line: "你根基招式陡然加速，一式殺招直取{foe}破綻！", learnLine: "基礎招式練到純熟，你忽然福至心靈——原來最樸實的招式裡，藏著這樣一記殺招！" },
qinna: { name: "分筋錯骨", threshold: 30, line: "你擒拿手殺招「分筋錯骨」扣住{foe}關節，猛地一錯！", learnLine: "你扣住對方手腕的瞬間，忽然悟通了擒拿手的殺招——分筋錯骨！" },
kongshou: { name: "奪刃反刺", threshold: 40, line: "你空手入白刃殺招奪下兵器，順勢反刺{foe}！", learnLine: "兵器入手的剎那，你忽然明白空手入白刃之後，還藏著一記奪刃反刺的殺招！" },
blade1: { name: "血戰八方", threshold: 30, line: "你血戰刀法殺招「血戰八方」刀光如血幕罩向{foe}！", learnLine: "刀光過處，你忽然領悟了血戰刀法的殺招——血戰八方！" },
blade2: { name: "斷魂一刀", threshold: 45, line: "你斷魂刀法殺招「斷魂一刀」刀出無聲，直取{foe}咽喉！", learnLine: "這一刀劈出，你忽然覺得刀意凝成一線——斷魂刀法的殺招，成了！" },
dart1: { name: "暴雨梨花", threshold: 30, line: "你暗器殺招「暴雨梨花」漫天寒光罩向{foe}！", learnLine: "暗器出手的瞬間，你忽然悟通了漫天花雨的手法——殺招暴雨梨花！" },
point1: { name: "一指封喉", threshold: 30, line: "你點穴指法殺招「一指封喉」指尖如錐，點向{foe}咽喉大穴！", learnLine: "指尖觸及穴道的剎那，你忽然領悟了點穴指法的殺招——一指封喉！" },
sl1: { name: "羅漢伏虎", threshold: 30, line: "你羅漢拳殺招「羅漢伏虎」雙拳齊出，轟向{foe}！", learnLine: "你拳勢一沉，忽然覺得羅漢拳中多了一股伏虎之力——你領悟了它的殺招！" },
sl1b: { name: "伏虎擒龍", threshold: 30, line: "你伏虎拳殺招「伏虎擒龍」拳勢如虎撲，罩住{foe}！", learnLine: "守勢之中，你忽然看見一條從未走過的拳路——伏虎拳的殺招，領悟了！" },
sl2: { name: "韋陀獻杵", threshold: 45, line: "你韋陀掌殺招「韋陀獻杵」掌力如山，壓向{foe}！", learnLine: "掌力吐出的瞬間，你忽然悟通韋陀掌的殺招——韋陀獻杵！" },
sl2b: { name: "般若潮生", threshold: 45, line: "你般若掌殺招「般若潮生」掌力如潮，一波未平一波又起，湧向{foe}！", learnLine: "掌力如潮的感覺忽然貫通——般若掌的殺招，你領悟了！" },
sl_staff1: { name: "羅漢掃山", threshold: 30, line: "你羅漢棍殺招「羅漢掃山」一棍橫掃千軍，掃向{foe}！", learnLine: "棍風過處，你忽然領悟羅漢棍的殺招——羅漢掃山！" },
sl_staff2: { name: "瘋魔亂舞", threshold: 45, line: "你瘋魔杖法殺招棍影如瘋魔亂舞，罩住{foe}全身！", learnLine: "棍勢亂中忽然有序，你悟通了瘋魔杖法的殺招！" },
sl3: { name: "金剛怒目", threshold: 60, line: "你大力金剛掌殺招「金剛怒目」掌出如山崩，{foe}避無可避！", learnLine: "你雙掌推出，忽然覺得掌力中多了一分金剛怒目之威——鎮派武功的殺招，成了！" },
wd1: { name: "太極圓轉", threshold: 30, line: "你太極劍殺招「太極圓轉」劍圈陡然收緊，絞向{foe}！", learnLine: "劍圈流轉間，你忽然看見圓中藏著一記殺招——太極圓轉！" },
wd1b: { name: "柔劍纏魂", threshold: 30, line: "你繞指柔劍殺招劍光如帶，纏魂奪命般捲向{foe}！", learnLine: "柔劍纏住對方兵器的剎那，你悟通了它的殺招！" },
wd2: { name: "雲開見月", threshold: 45, line: "你柔雲劍法殺招「雲開見月」劍影散盡，一劍直刺{foe}！", learnLine: "雲霧般的劍影忽然散開，你看見了柔雲劍法的殺招——雲開見月！" },
wd2b: { name: "十三劍歸一", threshold: 45, line: "你神門十三劍殺招十三劍合而為一，點向{foe}腕脈！", learnLine: "十三劍的劍路忽然在腦中合而為一——神門十三劍的殺招，領悟了！" },
wd_fist1: { name: "太極推手·殺", threshold: 30, line: "你太極拳殺招推手化勁，順勢將{foe}震飛出去！", learnLine: "推手之間，你忽然悟通太極拳的殺招——借力打力，一推千鈞！" },
wd_fist2: { name: "綿掌透骨", threshold: 45, line: "你武當綿掌殺招掌力透骨而入，震得{foe}氣血翻湧！", learnLine: "綿柔的掌力忽然凝成一線透骨而入——武當綿掌的殺招，成了！" },
wd3: { name: "陰陽一劍", threshold: 60, line: "你太極劍意殺招「陰陽一劍」劍意與天地相合，一劍刺出，{foe}避無可避！", learnLine: "你劍意陡盛，忽然覺得陰陽二氣在劍尖交匯——太極劍意的殺招，領悟了！" },
hs1: { name: "有鳳來儀", threshold: 30, line: "你華山劍法殺招「有鳳來儀」劍光如鳳，啄向{foe}咽喉！", learnLine: "劍光一閃，你忽然領悟華山劍法的殺招——有鳳來儀！" },
hs1b: { name: "希夷無形", threshold: 30, line: "你希夷劍法殺招劍光消失無蹤，再現時已到{foe}身前！", learnLine: "若有若無的劍意忽然貫通——希夷劍法的殺招，你悟到了！" },
hs2: { name: "狂風絕劍", threshold: 45, line: "你狂風快劍殺招劍速陡增，化作一片劍幕罩向{foe}！", learnLine: "快劍之中，你忽然覺得還能再快一分——狂風快劍的殺招，成了！" },
hs2b: { name: "三峰壓頂", threshold: 45, line: "你太岳三青峰殺招三劍如三峰壓頂，劈向{foe}！", learnLine: "三劍連環的勢頭忽然凝成一峰——太岳三青峰的殺招，領悟了！" },
hs_fist2: { name: "破玉一拳", threshold: 45, line: "你劈石破玉拳殺招一拳破玉，拳風撕裂空氣轟向{foe}！", learnLine: "拳勢到處，你忽然悟通劈石破玉拳的殺招——破玉一拳！" },
hs3: { name: "三仙歸洞", threshold: 60, line: "你奪命連環三仙劍殺招三劍首尾相連，如三仙歸洞刺向{foe}！", learnLine: "三道劍光忽然首尾相連、循環不息——奪命連環三仙劍的殺招，領悟了！" },
em1: { name: "佛光一劍", threshold: 30, line: "你峨嵋劍法殺招「佛光一劍」劍光如佛光乍現，刺向{foe}！", learnLine: "劍尖輕點的瞬間，你忽然領悟峨嵋劍法的殺招——佛光一劍！" },
em1b: { name: "拂柳驚鴻", threshold: 30, line: "你回風拂柳劍殺招劍勢如驚鴻一瞥，掠向{foe}！", learnLine: "柳枝拂風的劍意忽然一變——回風拂柳劍的殺招，你悟到了！" },
em2: { name: "綿掌摧心", threshold: 45, line: "你金頂綿掌殺招暗勁摧心，透入{foe}胸腹！", learnLine: "綿掌的暗勁忽然凝成一股摧心之力——金頂綿掌的殺招，成了！" },
em2b: { name: "佛光普照·殺", threshold: 45, line: "你佛光掌殺招掌力如佛光普照，罩住{foe}避無可避！", learnLine: "掌力溫潤中忽然多了一分決絕——佛光掌的殺招，領悟了！" },
em3: { name: "滅絕一劍", threshold: 60, line: "你滅絕劍意殺招劍意決絕到極致，一劍斬向{foe}！", learnLine: "你劍意陡然決絕，忽然悟通滅絕劍意的殺招——滅絕一劍！" },
gb1: { name: "蓮花並蒂", threshold: 30, line: "你蓮花掌殺招雙掌如蓮花並蒂，拍向{foe}胸口！", learnLine: "掌勢連綿間，你忽然領悟蓮花掌的殺招——蓮花並蒂！" },
gb1b: { name: "銅錘破甲", threshold: 30, line: "你銅錘手殺招雙拳如錘破甲，砸向{foe}要害！", learnLine: "雙拳砸下的瞬間，你悟通了銅錘手的殺招！" },
gb2: { name: "天下無狗", threshold: 45, line: "你打狗棒法殺招「天下無狗」棒影重重，罩住{foe}全身！", learnLine: "棒影重重間，你忽然看見打狗棒法的殺招——天下無狗！" },
gb2b: { name: "劈空裂石", threshold: 45, line: "你劈空掌殺招掌力隔空裂石，震向{foe}！", learnLine: "掌力隔空而發的感覺忽然貫通——劈空掌的殺招，領悟了！" },
gb3: { name: "亢龍有悔", threshold: 60, line: "你降龍掌殺招「亢龍有悔」掌力化作龍形，咆哮著撲向{foe}！", learnLine: "你雙掌推出，忽然覺得掌力中多了一分亢龍有悔的餘韻——降龍掌的殺招，成了！" },
xs1: { name: "雪山一刀", threshold: 30, line: "你殺招「雪山一刀」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「雪山一刀」！" },
xs1b: { name: "寒梅傲雪", threshold: 30, line: "你殺招「寒梅傲雪」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「寒梅傲雪」！" },
xs2: { name: "冷月無聲", threshold: 45, line: "你殺招「冷月無聲」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「冷月無聲」！" },
xs2b: { name: "雪夜驚魂", threshold: 45, line: "你殺招「雪夜驚魂」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「雪夜驚魂」！" },
xs_fist1: { name: "雪崩掌", threshold: 30, line: "你殺招「雪崩掌」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「雪崩掌」！" },
xs_fist2: { name: "寒冰透骨", threshold: 45, line: "你殺招「寒冰透骨」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「寒冰透骨」！" },
xs3: { name: "飛狐掠雪", threshold: 60, line: "你殺招「飛狐掠雪」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「飛狐掠雪」！" },
gm1: { name: "玉女穿梭", threshold: 30, line: "你殺招「玉女穿梭」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「玉女穿梭」！" },
gm1b: { name: "素心無塵", threshold: 30, line: "你殺招「素心無塵」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「素心無塵」！" },
gm2: { name: "雙劍合璧", threshold: 45, line: "你殺招「雙劍合璧」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「雙劍合璧」！" },
gm_dart1: { name: "玉蜂群刺", threshold: 30, line: "你殺招「玉蜂群刺」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「玉蜂群刺」！" },
gm_dart2: { name: "冰魄追魂", threshold: 45, line: "你殺招「冰魄追魂」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「冰魄追魂」！" },
gm2b: { name: "寒玉透骨", threshold: 45, line: "你殺招「寒玉透骨」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「寒玉透骨」！" },
gm3: { name: "天羅地網", threshold: 60, line: "你殺招「天羅地網」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「天羅地網」！" },
tm1: { name: "見血封喉", threshold: 30, line: "你殺招「見血封喉」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「見血封喉」！" },
tm1b: { name: "飛蝗蔽日", threshold: 30, line: "你殺招「飛蝗蔽日」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「飛蝗蔽日」！" },
tm2: { name: "梨花暴雨", threshold: 45, line: "你殺招「梨花暴雨」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「梨花暴雨」！" },
tm2b: { name: "追魂奪命", threshold: 45, line: "你殺招「追魂奪命」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「追魂奪命」！" },
tm_fist1: { name: "毒掌攻心", threshold: 30, line: "你殺招「毒掌攻心」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「毒掌攻心」！" },
tm_knife2: { name: "毒龍出洞", threshold: 45, line: "你殺招「毒龍出洞」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「毒龍出洞」！" },
tm3: { name: "孔雀開屏", threshold: 60, line: "你殺招「孔雀開屏」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「孔雀開屏」！" },
mj1: { name: "烈火燎原", threshold: 30, line: "你殺招「烈火燎原」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「烈火燎原」！" },
mj1b: { name: "聖火焚身", threshold: 30, line: "你殺招「聖火焚身」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「聖火焚身」！" },
mj2: { name: "乾坤一刀", threshold: 45, line: "你殺招「乾坤一刀」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「乾坤一刀」！" },
mj2b: { name: "挪移反震", threshold: 45, line: "你殺招「挪移反震」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「挪移反震」！" },
mj_fist2: { name: "烈火焚心", threshold: 45, line: "你殺招「烈火焚心」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「烈火焚心」！" },
mj3: { name: "乾坤倒轉", threshold: 60, line: "你殺招「乾坤倒轉」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「乾坤倒轉」！" },
xy1: { name: "逍遙無極", threshold: 30, line: "你殺招「逍遙無極」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「逍遙無極」！" },
xy1b: { name: "凌波無痕", threshold: 30, line: "你殺招「凌波無痕」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「凌波無痕」！" },
xy2: { name: "折梅斷腕", threshold: 45, line: "你殺招「折梅斷腕」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「折梅斷腕」！" },
xy2b: { name: "白虹貫日", threshold: 45, line: "你殺招「白虹貫日」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「白虹貫日」！" },
xy_sword1: { name: "逍遙一劍", threshold: 30, line: "你殺招「逍遙一劍」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「逍遙一劍」！" },
xy_sword2: { name: "秋水長天", threshold: 45, line: "你殺招「秋水長天」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「秋水長天」！" },
xy3: { name: "北冥吞天", threshold: 60, line: "你殺招「北冥吞天」陡然發動，直取{foe}破綻！", learnLine: "你忽然福至心靈，招式中多了一分變化——領悟了殺招「北冥吞天」！" },
};
const KILL_MOVE_MAX_LEVEL = 100;
function killMoveOf(skill: Skill): KillMoveDef | null {
if (skill.kind !== "attack" && skill.kind !== "ult") return null;
return KILL_MOVES[skill.id] ?? {
name: `${skill.name}·殺招`, threshold: skill.tier >= 3 ? 60 : skill.tier === 2 ? 45 : 30,
line: `你「${skill.name}」殺招陡然發動，直取{foe}破綻！`,
learnLine: `你忽然福至心靈，領悟了「${skill.name}」的殺招！`,
};
}
function killMoveExpNeed(lv: number): number { return 3 + Math.floor(lv / 4); }
function killTriggerChance(killLv: number, counter: boolean): number {
const base = Math.min(0.3, 0.06 + killLv * 0.0035);
return counter ? Math.min(0.85, base + 0.35) : base;
}
function killMoveMpCost(killLv: number): number { return Math.ceil(8 + killLv * 0.15); }
function killMoveDamageMult(killLv: number): number { return 1.6 + Math.min(1.2, killLv * 0.012); }
/* 領悟／熟練倍率：悟性為主、對應屬性輔助，約七三比 */
function learnFactor(g: GameState, skill: Skill): number {
const attrs = skillAttrs(skill);
const attrAvg = attrs.reduce((sum, a) => sum + g.attrs[a], 0) / Math.max(1, attrs.length);
const effective = g.attrs.wit * 0.7 + attrAvg * 0.3;
return Math.round((0.4 + effective * 0.06) * 100) / 100;
}
/* 讀書識字：看得懂秘笈的前提。在書院讀書練習、請夫子授課提升，上限 300 級。 */
const LITERACY_SKILL: Skill = {
id: "literacy", name: "讀書識字", kind: "passive", mp: 0, power: 0,
tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "識字讀書的本事。秘笈寫得再好，看不懂也是白搭——研讀各階秘笈需讀書識字達 10 / 40 / 90 級。到書院讀書練習或請夫子授課可提升。",
lines: [],
};

/* 開鎖：生活技能。鎮西巷口曬太陽的老乞丐年輕時是開鎖好手，
   花銀兩拜師才能學；學會後可撬開上鎖寶箱，與內力震開並存。 */
const LOCKPICK_SKILL: Skill = {
id: "lockpick", name: "開鎖", kind: "passive", mp: 0, power: 0,
tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "生活技能。撬鎖開箱的本事，須到鎮西巷口向老乞丐拜師學習（銀兩 50），不能天生就會。開上鎖寶箱時成功率隨等級提升，每次嘗試增加熟練度；內力深厚者也可選擇以內力震開寶箱，兩種方式並存。",
lines: [],
};
const LOCKPICK_LEARN_COST = { silver: 50 };
/* 技能分類：戰鬥技能與生活技能分開顯示。 */
const LIFE_SKILL_IDS = new Set(["literacy", "lockpick", "forging", "tailoring", "alchemy", "crafting"]);
function skillCategory(id: string): "combat" | "life" {
return LIFE_SKILL_IDS.has(id) ? "life" : "combat";
}

/* 基礎身法：人人可練的步法根基，移動、戰鬥閃避、逃跑、苦練都能提升，
   上限 300 級；達 10 / 30 / 60 級才能學門派輕功的入門 / 進階 / 絕招。
   實際影響閃避率、逃跑成功率，以及懸崖險地的通行門檻。 */
const FOOTWORK_SKILL: Skill = {
id: "footwork", name: "基礎身法", kind: "passive", mp: 0, power: 0,
tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "江湖人人練的步法根基。移動、戰鬥中成功閃避、逃跑、苦練都能提升（上限 300 級）；等級越高閃避與逃跑越靈活。基礎身法達 10／30／60 級，才能學門派輕功入門／進階／絕招；某些懸崖險地也需身法達門檻才能攀登。",
lines: [],
};

/* 各派的基礎武功：劍派為「基礎劍術」，是學習更高階武功的門檻根基。 */
const FOUNDATION_INFO: Record<SectId, { name: string; desc: string; lines: string[] }> = {
shaolin: {
name: "基礎拳掌",
desc: "少林根基拳掌。基礎拳掌達 10 / 30 / 60 級，才能學羅漢拳 / 韋陀掌 / 大力金剛掌。",
lines: ["你沉腰坐馬，一記基礎拳掌直取{foe}中宮", "你拳掌連環，招式雖樸實卻扎實無比，攻向{foe}"],
},
wudang: {
name: "基礎劍術",
desc: "武當入門劍術根基。基礎劍術達 10 / 30 / 60 級，才能學太極劍 / 柔雲劍法 / 太極劍意。",
lines: ["你使出基礎劍術，一劍平刺{foe}胸口", "你劍走中宮，基礎劍術「仙人指路」點向{foe}"],
},
huashan: {
name: "基礎劍術",
desc: "華山入門劍術根基。基礎劍術達 10 / 30 / 60 級，才能學華山劍法 / 狂風快劍 / 奪命連環三仙劍。",
lines: ["你使出基礎劍術，一劍斜削{foe}肩頭", "你劍尖輕顫，基礎劍術直刺{foe}面門"],
},
emei: {
name: "基礎劍術",
desc: "峨嵋入門劍術根基。基礎劍術達 10 / 30 / 60 級，才能學峨嵋劍法 / 金頂綿掌 / 滅絕劍意。",
lines: ["你使出基礎劍術，劍光輕靈地刺向{foe}", "你身隨劍走，基礎劍術一劍點向{foe}手腕"],
},
gaibang: {
name: "基礎棒法",
desc: "丐幫根基棒法。基礎棒法達 10 / 30 / 60 級，才能學蓮花掌 / 打狗棒法 / 降龍掌。",
lines: ["你竹棒橫掃，基礎棒法打向{foe}腰際", "你棒尖一點，基礎棒法戳向{foe}胸口"],
},
xueshan: {
name: "基礎刀法",
desc: "雪山根基刀法。基礎刀法達 10 / 30 / 60 級，才能學雪山刀法 / 冷月刀法 / 飛狐刀法。須裝備刀。",
lines: ["你使出基礎刀法，一刀劈向{foe}肩頭", "你刀走中宮，基礎刀法橫削{foe}腰際"],
},
gumu: {
name: "基礎劍術",
desc: "古墓入門劍術根基。基礎劍術達 10 / 30 / 60 級，才能學玉女劍法 / 玉女素心劍 / 天羅地網劍。",
lines: ["你使出基礎劍術，劍光輕靈地刺向{foe}", "你身隨劍走，基礎劍術一劍點向{foe}手腕"],
},
tangmen: {
name: "基礎暗器",
desc: "唐門根基暗器手法。基礎暗器達 10 / 30 / 60 級，才能學唐門暗器 / 暴雨梨花針 / 孔雀翎。須裝備暗器。",
lines: ["你使出基礎暗器手法，一枚鐵蓮子射向{foe}", "你指尖一彈，暗器悄無聲息飛向{foe}"],
},
mingjiao: {
name: "基礎刀法",
desc: "明教根基刀法。基礎刀法達 10 / 30 / 60 級，才能學烈火刀法 / 乾坤刀法 / 乾坤大挪移。須裝備刀。",
lines: ["你使出基礎刀法，一刀劈向{foe}面門", "你刀勢剛猛，基礎刀法連環劈向{foe}"],
},
xiaoyao: {
name: "基礎掌法",
desc: "逍遙根基掌法。基礎掌法達 10 / 30 / 60 級，才能學逍遙掌 / 天山折梅手 / 北冥神掌。空手使用。",
lines: ["你使出基礎掌法，一掌拍向{foe}胸口", "你掌影飄忽，基礎掌法連環罩向{foe}"],
},
};

function foundationSkill(sect: Sect | null): Skill {
if (!sect) {
return {
id: "foundation", name: "基礎武功", kind: "attack", weaponType: "none",
mp: 0, power: 1.05, tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "門派基礎武功的根基，可裝備在劍法、棍棒法或拳掌欄位使用。",
lines: ["你使出基礎武功，一招直取{foe}中宮", "你招式雖樸實卻扎實無比，攻向{foe}"],
};
}
const info = FOUNDATION_INFO[sect.id];
return {
id: "foundation", name: info.name, kind: "attack",
weaponType: sect.foundationType ?? (sect.weapon === "長劍" ? "sword" : sect.weapon === "竹棒" ? "staff" : "fist"),
mp: 0, power: 1.05,
tier: 0, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: info.desc, lines: info.lines,
};
}
/* 各門派專屬身法輕功：比照武功進階制，基礎身法達 10/30/60 級、
   階級達內門/精英/核心弟子後，在門派內找師長學習或研讀秘笈。
   被動生效：大幅提升閃避與逃跑，並可通行懸崖險地。 */
const QINGGONG: Record<SectId, Skill[]> = {
shaolin: [
{ id: "qg_sl1", name: "羅漢步", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "少林入門身法，步法沉穩，閃避 +4%。", lines: [] },
{ id: "qg_sl2", name: "登萍渡水", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身輕如燕，踏水無痕，閃避 +8%。", lines: [] },
{ id: "qg_sl3", name: "一葦渡江", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "少林絕頂輕功，一葦可渡大江，閃避 +14%。", lines: [] },
],
wudang: [
{ id: "qg_wd1", name: "八卦游身步", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "武當入門身法，步踏八卦，閃避 +4%。", lines: [] },
{ id: "qg_wd2", name: "梯雲縱", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身形拔起如登雲梯，閃避 +8%。", lines: [] },
{ id: "qg_wd3", name: "太極游身訣", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "武當絕頂身法，陰陽流轉無跡可尋，閃避 +14%。", lines: [] },
],
huashan: [
{ id: "qg_hs1", name: "華山身法", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "華山入門身法，輕靈奇險，閃避 +4%。", lines: [] },
{ id: "qg_hs2", name: "金雁功", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身如金雁掠空，閃避 +8%。", lines: [] },
{ id: "qg_hs3", name: "飛燕回翔", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "華山絕頂輕功，燕子三抄水，閃避 +14%。", lines: [] },
],
emei: [
{ id: "qg_em1", name: "峨嵋身法", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "峨嵋入門身法，如佛光輕掠，閃避 +4%。", lines: [] },
{ id: "qg_em2", name: "佛光掠影步", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身影如光掠過，閃避 +8%。", lines: [] },
{ id: "qg_em3", name: "天外飛仙步", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "峨嵋絕頂輕功，飄然若仙，閃避 +14%。", lines: [] },
],
gaibang: [
{ id: "qg_gb1", name: "丐幫身法", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "丐幫入門身法，滑溜難抓，閃避 +4%。", lines: [] },
{ id: "qg_gb2", name: "逍遙遊", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身法逍遙自在，閃避 +8%。", lines: [] },
{ id: "qg_gb3", name: "八步趕蟬", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "丐幫絕頂輕功，八步之內追上飛蟬，閃避 +14%。", lines: [] },
],
xueshan: [
{ id: "qg_xs1", name: "踏雪步", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "雪山入門身法，踏雪無痕，閃避 +4%。", lines: [] },
{ id: "qg_xs2", name: "飛狐步", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身如飛狐掠雪，閃避 +8%。需先學踏雪步並練到 20 級。", lines: [] },
{ id: "qg_xs3", name: "凌霄步", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "雪山絕頂輕功，凌霄而上，閃避 +14%。需飛狐步 25 級。", lines: [] },
],
gumu: [
{ id: "qg_gm1", name: "素心步", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "古墓入門身法，輕靈如燕，閃避 +4%。", lines: [] },
{ id: "qg_gm2", name: "玉蜂掠影", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身影如玉蜂掠花，閃避 +8%。需先學素心步並練到 20 級。", lines: [] },
{ id: "qg_gm3", name: "天羅步", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "古墓絕頂輕功，身法織成天羅，閃避 +14%。需玉蜂掠影 25 級。", lines: [] },
],
tangmen: [
{ id: "qg_tm1", name: "唐門身法", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "唐門入門身法，來去無聲，閃避 +4%。", lines: [] },
{ id: "qg_tm2", name: "鬼影步", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身影如鬼魅難測，閃避 +8%。需先學唐門身法並練到 20 級。", lines: [] },
{ id: "qg_tm3", name: "千機步", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "唐門絕頂輕功，千機百變，閃避 +14%。需鬼影步 25 級。", lines: [] },
],
mingjiao: [
{ id: "qg_mj1", name: "聖火步", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "明教入門身法，步法如火，閃避 +4%。", lines: [] },
{ id: "qg_mj2", name: "乾坤挪移步", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "挪移乾坤、方位難測，閃避 +8%。需先學聖火步並練到 20 級。", lines: [] },
{ id: "qg_mj3", name: "光明步", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "明教絕頂輕功，身如聖火流光，閃避 +14%。需乾坤挪移步 25 級。", lines: [] },
],
xiaoyao: [
{ id: "qg_xy1", name: "凌波微步", kind: "passive", mp: 0, power: 0, tier: 1, foundationReq: 10, literacyReq: 10, manualPrice: 0, learnCost: 20, desc: "逍遙入門身法，踏著卦位、飄然若仙，閃避 +4%。", lines: [] },
{ id: "qg_xy2", name: "逍遙游身", kind: "passive", mp: 0, power: 0, tier: 2, foundationReq: 30, literacyReq: 40, manualPrice: 0, learnCost: 50, desc: "身形逍遙自在、無跡可尋，閃避 +8%。需先學凌波微步並練到 20 級。", lines: [] },
{ id: "qg_xy3", name: "北冥游身", kind: "passive", mp: 0, power: 0, tier: 3, foundationReq: 60, literacyReq: 90, manualPrice: 0, learnCost: 120, desc: "逍遙絕頂輕功，如鯤鵬游於北冥，閃避 +14%。需逍遙游身 25 級。", lines: [] },
],
};
function qinggongOf(sect: Sect): Skill[] {
return QINGGONG[sect.id];
}
/* 身法欄位目前裝備的門派輕功階級（裝備基礎身法時為 0）。
   險地通行、閃避、逃跑都看裝備欄位——學會了沒裝備上，就不生效。 */
const ALL_QINGGONG: Skill[] = Object.values(QINGGONG).flat();
function equippedQinggongTier(g: GameState, sect: Sect | null): number {
void sect;
const eq = ALL_QINGGONG.find((sk) => sk.id === g.equipped.dodge);
return eq && g.learned.includes(eq.id) ? eq.tier : 0;
}
/* 身法帶來的閃避加成：基礎身法等級 + 身法欄位裝備的門派輕功。 */
function footworkDodgeBonus(g: GameState, sect: Sect | null): number {
const fw = g.skillLevels.footwork ?? 1;
let bonus = Math.min(0.12, fw * 0.0004);
{
void sect;
const eq = ALL_QINGGONG.find((sk) => sk.id === g.equipped.dodge);
if (eq && g.learned.includes(eq.id)) {
bonus += [0, 0.04, 0.08, 0.14][eq.tier] ?? 0;
bonus += Math.min(0.06, (g.skillLevels[eq.id] ?? 1) * 0.0002);
}
}
return bonus;
}
/* 門派內功心法（裝備欄位用）：每派多種心法，各有複合特色，不是單一取向；
   較高階心法須先學會前置心法並練到等級。裝備在內功心法欄位生效，
   戰鬥運轉、打坐都會增加其熟練度。第三階心法隱隱帶著「先天」影子——
   江湖傳聞內力修到先天境界，或能以武入道，那是後話了。 */
function makeInner(
sectId: SectId, tier: number, name: string, desc: string,
effects: InnerEffects, resist?: Partial<Record<StatusType, number>>,
prereq?: { skillId: string; level: number }[],
): Skill {
return {
id: `inner_${sectId}_${tier}`, name, kind: "passive", mp: 0, power: 0,
tier, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc, lines: [], innerEffects: effects, resist, prereq,
};
}
const SECT_INNERS: Record<SectId, Skill[]> = {
shaolin: [
makeInner("shaolin", 1, "易筋經（入門）", "少林入門心法：內力上限 +25、受傷減免、氣血上限提升，內傷機率降低。重臂力、根骨。", { mpBonus: 25, defPct: 0.06, hpBonus: 20, regen: 1 }, { internal: 0.35 }),
makeInner("shaolin", 2, "洗髓經", "少林進階心法：洗髓伐骨，內力上限 +45、氣血大增、療傷加快，抗內傷更強。需先學易筋經並練到 30 級。重臂力、根骨。", { mpBonus: 45, defPct: 0.08, hpBonus: 45, healPct: 0.2, regen: 1 }, { internal: 0.5 }, [{ skillId: "inner_shaolin_1", level: 30 }]),
makeInner("shaolin", 3, "金剛不壞神功", "少林鎮派心法：金剛不壞，防禦與氣血冠絕，掌力亦隨之大增。傳聞練到極致，內力自生先天之氣。需洗髓經 40 級、易筋經 50 級。重臂力、根骨。", { mpBonus: 70, defPct: 0.14, hpBonus: 80, atkPct: 0.08, regen: 2 }, { internal: 0.65 }, [{ skillId: "inner_shaolin_2", level: 40 }, { skillId: "inner_shaolin_1", level: 50 }]),
],
wudang: [
makeInner("wudang", 1, "純陽無極功（入門）", "武當入門心法：內力上限 +25、內力回復加快、招架提升，麻痺機率降低。重身法、悟性。", { mpBonus: 25, regen: 2, parry: 0.03 }, { paralyze: 0.35 }),
makeInner("wudang", 2, "太極玄功", "武當進階心法：陰陽調和，內力上限 +45、回復更快，招架與閃避俱增。需先學純陽無極功並練到 30 級。重身法、悟性。", { mpBonus: 45, regen: 3, parry: 0.05, dodge: 0.03 }, { paralyze: 0.5 }, [{ skillId: "inner_wudang_1", level: 30 }]),
makeInner("wudang", 3, "先天無極功", "武當鎮派心法：傳聞張真人晚年所創，內力運轉已近先天，回復生生不息，招架如太極圖流轉。需太極玄功 40 級、純陽無極功 50 級。重身法、悟性。", { mpBonus: 75, regen: 4, parry: 0.08, dodge: 0.04, atkPct: 0.05 }, { paralyze: 0.65 }, [{ skillId: "inner_wudang_2", level: 40 }, { skillId: "inner_wudang_1", level: 50 }]),
],
huashan: [
makeInner("huashan", 1, "紫霞功（入門）", "華山入門心法：內力上限 +25、攻擊與暴擊提升，劍勢更利。重身法、臂力。", { mpBonus: 25, atkPct: 0.05, crit: 0.03, regen: 1 }),
makeInner("huashan", 2, "混元功", "華山進階心法：內外兼修，攻擊、暴擊與攻速俱增，氣血亦厚。需先學紫霞功並練到 30 級。重身法、臂力。", { mpBonus: 45, atkPct: 0.08, crit: 0.05, speed: 0.04, hpBonus: 25, regen: 1 }, undefined, [{ skillId: "inner_huashan_1", level: 30 }]),
makeInner("huashan", 3, "紫霞神功", "華山鎮派心法：紫氣東來，攻擊暴擊攻速全面提升。傳聞練到極致，紫霞之氣可通先天。需混元功 40 級、紫霞功 50 級。重身法、臂力。", { mpBonus: 70, atkPct: 0.13, crit: 0.08, speed: 0.07, regen: 2 }, undefined, [{ skillId: "inner_huashan_2", level: 40 }, { skillId: "inner_huashan_1", level: 50 }]),
],
emei: [
makeInner("emei", 1, "峨嵋九陽功（入門）", "峨嵋入門心法：內力上限 +25、療傷效果提升，中毒機率降低。重身法、悟性。", { mpBonus: 25, healPct: 0.25, regen: 1 }, { poison: 0.35 }),
makeInner("emei", 2, "佛光心法", "峨嵋進階心法：佛光普照，療傷與內力回復大增，抗毒更強，閃避提升。需先學峨嵋九陽功並練到 30 級。重身法、悟性。", { mpBonus: 45, healPct: 0.4, regen: 2, dodge: 0.03 }, { poison: 0.55 }, [{ skillId: "inner_emei_1", level: 30 }]),
makeInner("emei", 3, "普渡心法", "峨嵋鎮派心法：普渡眾生，療傷冠絕江湖，內力生生不息。傳聞此功練到極致，隱隱有先天之氣。需佛光心法 40 級、峨嵋九陽功 50 級。重身法、悟性。", { mpBonus: 70, healPct: 0.6, regen: 3, hpBonus: 40, dodge: 0.04 }, { poison: 0.7 }, [{ skillId: "inner_emei_2", level: 40 }, { skillId: "inner_emei_1", level: 50 }]),
],
gaibang: [
makeInner("gaibang", 1, "混天功（入門）", "丐幫入門心法：內力上限 +25、氣血上限與攻擊提升，皮糙肉厚。重臂力、根骨。", { mpBonus: 25, hpBonus: 30, atkPct: 0.04, regen: 1 }),
makeInner("gaibang", 2, "蓮花心法", "丐幫進階心法：氣血更厚，攻擊與閃避提升，江湖越老越辣。需先學混天功並練到 30 級。重臂力、根骨。", { mpBonus: 45, hpBonus: 55, atkPct: 0.07, dodge: 0.03, regen: 1 }, undefined, [{ skillId: "inner_gaibang_1", level: 30 }]),
makeInner("gaibang", 3, "降龍心法", "丐幫鎮派心法：與降龍掌相輔相成，氣血攻擊俱增。傳聞歷代幫主練到極致，掌出龍吟、內力近先天。需蓮花心法 40 級、混天功 50 級。重臂力、根骨。", { mpBonus: 70, hpBonus: 85, atkPct: 0.12, regen: 2 }, undefined, [{ skillId: "inner_gaibang_2", level: 40 }, { skillId: "inner_gaibang_1", level: 50 }]),
],
xueshan: [
makeInner("xueshan", 1, "寒玉功（入門）", "雪山入門心法：內力上限 +25、防禦提升、寒勁護體，麻痺機率降低。重臂力、身法。", { mpBonus: 25, defPct: 0.05, atkPct: 0.04, regen: 1 }, { paralyze: 0.35 }),
makeInner("xueshan", 2, "雪山心法", "雪山進階心法：寒勁與刀勢相合，攻擊、防禦、氣血俱增。需先學寒玉功並練到 30 級。重臂力、身法。", { mpBonus: 45, defPct: 0.07, atkPct: 0.08, hpBonus: 35, regen: 1 }, { paralyze: 0.5 }, [{ skillId: "inner_xueshan_1", level: 30 }]),
makeInner("xueshan", 3, "寒冰真氣", "雪山鎮派心法：真氣冰寒刺骨，攻擊暴擊攻速全面提升。傳聞練到極致，寒氣可凝水成冰，隱隱有先天之象。需雪山心法 40 級、寒玉功 50 級。重臂力、身法。", { mpBonus: 70, defPct: 0.1, atkPct: 0.13, crit: 0.06, speed: 0.05, regen: 2 }, { paralyze: 0.65 }, [{ skillId: "inner_xueshan_2", level: 40 }, { skillId: "inner_xueshan_1", level: 50 }]),
],
gumu: [
makeInner("gumu", 1, "玉女心經（入門）", "古墓入門心法：內力上限 +25、閃避提升、內力回復加快，中毒機率降低。重身法、悟性。", { mpBonus: 25, dodge: 0.04, regen: 2 }, { poison: 0.35 }),
makeInner("gumu", 2, "寒玉心法", "古墓進階心法：在寒玉床上修練，閃避、攻速、內力上限俱增。需先學玉女心經並練到 30 級。重身法、悟性。", { mpBonus: 48, dodge: 0.06, speed: 0.05, regen: 2 }, { poison: 0.5 }, [{ skillId: "inner_gumu_1", level: 30 }]),
makeInner("gumu", 3, "素心神功", "古墓鎮派心法：心如止水、身若驚鴻，閃避暴擊回復冠絕。傳聞練到極致，容顏不老，近乎先天。需寒玉心法 40 級、玉女心經 50 級。重身法、悟性。", { mpBonus: 75, dodge: 0.09, crit: 0.06, speed: 0.07, hpBonus: 35, regen: 3 }, { poison: 0.65 }, [{ skillId: "inner_gumu_2", level: 40 }, { skillId: "inner_gumu_1", level: 50 }]),
],
tangmen: [
makeInner("tangmen", 1, "唐門毒經（入門）", "唐門入門心法：內力上限 +25、抗毒、身法更靈活。重身法、悟性。", { mpBonus: 25, dodge: 0.03, speed: 0.03, regen: 1 }, { poison: 0.55 }),
makeInner("tangmen", 2, "五毒心法", "唐門進階心法：以毒煉體，抗毒更強，攻擊、閃避、攻速俱增。需先學唐門毒經並練到 30 級。重身法、悟性。", { mpBonus: 45, dodge: 0.05, speed: 0.05, atkPct: 0.07, regen: 1 }, { poison: 0.75, bleed: 0.3 }, [{ skillId: "inner_tangmen_1", level: 30 }]),
makeInner("tangmen", 3, "萬毒歸宗", "唐門鎮派心法：萬毒歸宗、百毒不侵，攻擊攻速閃避全面提升。傳聞練到極致，毒氣自成先天之氣。需五毒心法 40 級、唐門毒經 50 級。重身法、悟性。", { mpBonus: 70, dodge: 0.07, speed: 0.08, atkPct: 0.12, crit: 0.05, regen: 2 }, { poison: 0.9, bleed: 0.45 }, [{ skillId: "inner_tangmen_2", level: 40 }, { skillId: "inner_tangmen_1", level: 50 }]),
],
mingjiao: [
makeInner("mingjiao", 1, "聖火心法（入門）", "明教入門心法：內力上限 +25、攻擊與氣血提升，如聖火初燃。重臂力、根骨。", { mpBonus: 25, atkPct: 0.06, hpBonus: 25, regen: 1 }, { internal: 0.3 }),
makeInner("mingjiao", 2, "乾坤心法", "明教進階心法：乾坤挪移之意融入內功，攻擊、暴擊、防禦俱增。需先學聖火心法並練到 30 級。重臂力、根骨。", { mpBonus: 45, atkPct: 0.1, crit: 0.05, defPct: 0.06, hpBonus: 40, regen: 1 }, { internal: 0.45 }, [{ skillId: "inner_mingjiao_1", level: 30 }]),
makeInner("mingjiao", 3, "大挪移心法", "明教鎮派心法：與乾坤大挪移相輔相成，爆發驚人。傳聞歷代教主練到極致，內力可挪移乾坤、近乎先天。需乾坤心法 40 級、聖火心法 50 級。重臂力、根骨。", { mpBonus: 72, atkPct: 0.15, crit: 0.08, speed: 0.05, parry: 0.05, hpBonus: 60, regen: 2 }, { internal: 0.6 }, [{ skillId: "inner_mingjiao_2", level: 40 }, { skillId: "inner_mingjiao_1", level: 50 }]),
],
xiaoyao: [
makeInner("xiaoyao", 1, "逍遙心法（入門）", "逍遙入門心法：內力上限 +35、內力回復加快、閃避提升。重悟性、身法。", { mpBonus: 35, regen: 3, dodge: 0.03 }),
makeInner("xiaoyao", 2, "北冥心法", "逍遙進階心法：內力如北冥之海，內力上限大增、回復生生不息。需先學逍遙心法並練到 30 級。重悟性、身法。", { mpBonus: 62, regen: 4, dodge: 0.05, atkPct: 0.05 }, undefined, [{ skillId: "inner_xiaoyao_1", level: 30 }]),
makeInner("xiaoyao", 3, "小無相功", "逍遙鎮派心法：無形無相、內力深不可測。傳聞練到極致可返老還童，隱隱已是先天境界、以武入道的影子。需北冥心法 40 級、逍遙心法 50 級。重悟性、身法。", { mpBonus: 92, regen: 5, dodge: 0.06, atkPct: 0.09, crit: 0.05, speed: 0.05 }, undefined, [{ skillId: "inner_xiaoyao_2", level: 40 }, { skillId: "inner_xiaoyao_1", level: 50 }]),
],
};
function innersOf(sect: Sect): Skill[] { return SECT_INNERS[sect.id]; }
const ALL_INNERS: Skill[] = Object.values(SECT_INNERS).flat();
/* 舊存檔的單一門派內功（id "inner"）：無門派可對應時保留，不削弱角色 */
const LEGACY_INNER: Skill = {
id: "inner", name: "門派內功（舊）", kind: "passive", mp: 0, power: 0,
tier: 1, foundationReq: 0, literacyReq: 0, manualPrice: 0, learnCost: 0,
desc: "舊存檔保留的門派內功：內力上限 +25、回復加快。",
lines: [], innerEffects: { mpBonus: 25, regen: 1 },
};
/* 目前裝備心法的複合效果（一般吐納與特殊內功也一併計算） */
function innerEffectsOf(g: GameState, sect: Sect | null): InnerEffects {
const inner = skillOf(sect, g.equipped.inner);
if (!inner || !g.learned.includes(inner.id)) return {};
if (inner.innerEffects) return inner.innerEffects;
if (inner.id === "jiuyin" || inner.id === "jiuyang") return { mpBonus: 40, regen: 2, dodge: 0.02 };
if (inner.id === "basic_inner") return { regen: 0 };
return {};
}
function innerEffectsText(e: InnerEffects | undefined): string {
if (!e) return "一般吐納";
const parts: string[] = [];
if (e.mpBonus) parts.push(`內力上限+${e.mpBonus}`);
if (e.hpBonus) parts.push(`氣血上限+${e.hpBonus}`);
if (e.atkPct) parts.push(`攻擊+${Math.round(e.atkPct * 100)}%`);
if (e.defPct) parts.push(`受傷減免${Math.round(e.defPct * 100)}%`);
if (e.healPct) parts.push(`療傷+${Math.round(e.healPct * 100)}%`);
if (e.regen) parts.push(`內力回復+${e.regen}`);
if (e.crit) parts.push(`暴擊+${Math.round(e.crit * 100)}%`);
if (e.dodge) parts.push(`閃避+${Math.round(e.dodge * 100)}%`);
if (e.parry) parts.push(`招架+${Math.round(e.parry * 100)}%`);
if (e.speed) parts.push(`攻速+${Math.round(e.speed * 100)}%`);
return parts.join(" · ");
}
/* 內功學習門檻：階級（藏經閣／師父地位）＋貢獻＋前置心法等級 */
const INNER_RANK_REQS = [2, 3, 3];
const INNER_COSTS = [120, 200, 300];
/* 招式欄位依武器種類分開：劍法、刀法、棍棒法、拳掌、暗器各一欄，
   換武器就用對應欄位的武功，各自磨練。拳掌空手使用；
   兵器被打落時切換拳掌欄位，戰後拾回。 */
function attackSlotName(sect: Sect | null): string {
void sect;
return "兵器招式欄位";
}
const FIST_SLOT_NAME = "拳掌欄位";
function skillWeaponType(sect: Sect | null, skill: Skill): WeaponType {
if (skill.id === "foundation") {
if (sect) return sect.foundationType ?? (sect.weapon === "長劍" ? "sword" : sect.weapon === "竹棒" ? "staff" : "fist");
return "none";
}
if (skill.weaponType) return skill.weaponType;
return SKILL_WEAPON_TYPE[skill.id] ?? "none";
}
type WeaponSlotKey = "sword" | "blade" | "staff" | "fist" | "dart";
function weaponSlotKeyOf(sect: Sect | null, skill: Skill): WeaponSlotKey {
const wt = skillWeaponType(sect, skill);
return wt === "none" ? "fist" : wt;
}
/* 學會一門招式後自動裝備到對應武器欄位 */
function equipSlotForSkill(sect: Sect | null, skill: Skill): keyof EquippedSlots {
if (skill.kind === "passive") {
return skill.id.startsWith("qg") || skill.id === "footwork" ? "dodge" : "inner";
}
return weaponSlotKeyOf(sect, skill);
}
function equipSlotName(sect: Sect | null, skill: Skill): string {
const slot = equipSlotForSkill(sect, skill);
if (slot === "dodge") return "身法欄位";
if (slot === "inner") return "內功心法欄位";
if (slot === "parry") return "招架欄位";
return WEAPON_SLOT_LABEL[slot as WeaponSlotKey];
}

function allSkills(sect: Sect | null): Skill[] {
const common = [...COMMON_SKILLS, ...FIST_SKILLS, ...COMMON_EXTRA_SKILLS, FOOTWORK_SKILL, LITERACY_SKILL, LOCKPICK_SKILL, ...CRAFT_SKILLS, ...SPECIAL_INNERS];
const sectSkills = SECTS.flatMap((x) => [...x.skills, ...qinggongOf(x)]);
return [foundationSkill(sect), ...common, ...sectSkills, ...ALL_INNERS, LEGACY_INNER].map(enrichSkill);
}
function skillOf(sect: Sect | null, id: string): Skill | undefined {
return allSkills(sect).find((s) => s.id === id);
}
function currentSect(g: GameState): Sect | null {
return g.sect ? sectOf(g.sect) : null;
}

/* ================= 門派階級與貢獻 =================
   開局無門無派，玩家自行到門派山門申請拜入，先為外門弟子。
   門派任務是貢獻的主要來源；累計貢獻決定階級，
   可用貢獻則拿來向師長學功法、向藏經閣兌換秘笈與裝備。 */
const RANKS = [
{ name: "外門弟子", need: 0 },
{ name: "內門弟子", need: 60 },
{ name: "精英弟子", need: 180 },
{ name: "核心弟子", need: 420 },
{ name: "親傳弟子", need: 900 },
];
function rankIndexOf(totalContribution: number): number {
let idx = 0;
RANKS.forEach((r, i) => { if (totalContribution >= r.need) idx = i; });
return idx;
}
function rankNameOf(totalContribution: number): string {
return RANKS[rankIndexOf(totalContribution)]?.name ?? "外門弟子";
}
/* 各階武功的階級門檻與貢獻花費（tier 1/2/3） */
/* 貢獻需求不高：高階武功主要卡前置武功等級與藏經閣／師父地位（階級），
   學遍各家是探索，不是刷貢獻苦工。 */
const SKILL_RANK_REQ = [1, 2, 3];
const MASTER_CONTRIBUTION = [25, 70, 160];
const MANUAL_CONTRIBUTION = [20, 55, 120];

/* 增加門派貢獻（直接改 g），回傳訊息（含晉升通知）。 */
function applyContribution(g: GameState, amount: number): string[] {
const before = rankIndexOf(g.sectContributionTotal);
g.sectContribution += amount;
g.sectContributionTotal += amount;
const after = rankIndexOf(g.sectContributionTotal);
const logs = [`門派貢獻 +${amount}（可用 ${g.sectContribution}，累計 ${g.sectContributionTotal}）。`];
if (after > before) {
const sect = currentSect(g);
logs.push(`★ 師門嘉許你的表現，晉升為${sect ? sect.name : ""}「${RANKS[after]?.name}」！更高階的任務、功法與裝備已對你開放，回師門找師長與執事弟子吧。`);
}
return logs;
}

/* ================= 戰鬥敘述變化 =================
   每招除了原本的 lines，再補上更多出招描寫；命中後依傷害輕重、
   是否暴擊、對手殘血程度接上不同的反應句，組合起來幾乎不會重複。 */
const EXTRA_SKILL_LINES: Record<string, string[]> = {
basic: [
"你虛晃一招，趁{foe}分神一拳打在它下巴上",
"你矮身掃堂腿，掃向{foe}下盤",
"你雙掌一推，勁力直逼{foe}胸前",
"你搶步上前，一記肘擊撞向{foe}肋骨",
],
"foundation:shaolin": [
"你扎穩馬步，一拳一掌打得虎虎生風，逼向{foe}",
"你吐氣開聲，基礎拳掌挾著勁風拍向{foe}",
"你步法沉穩，拳掌連環不絕，罩住{foe}上半身",
],
"foundation:wudang": [
"你劍隨身轉，基礎劍術一招「指南針」刺向{foe}",
"你手腕輕抖，劍尖挽出劍花，罩向{foe}",
"你步踏八卦，基礎劍術斜刺{foe}肋下",
],
"foundation:huashan": [
"你劍走輕靈，基礎劍術一招「有鳳來儀」削向{foe}",
"你搶攻三劍，劍劍指向{foe}要害",
"你身形一晃，基礎劍術從意想不到的角度刺向{foe}",
],
"foundation:emei": [
"你劍光如練，基礎劍術輕點{foe}肩井穴",
"你旋身出劍，衣袂飄飄，劍尖已到{foe}眼前",
"你一劍化三，基礎劍術分刺{foe}上中下三路",
],
"foundation:gaibang": [
"你竹棒舞得密不透風，基礎棒法罩向{foe}",
"你棒打連環，一棒快過一棒，砸向{foe}",
"你虛點一棒，隨即橫掃{foe}下盤",
],
sl1: [
"你羅漢拳大開大闔，一招「雙風貫耳」夾擊{foe}",
"你拳出如箭，羅漢拳直搗{foe}面門",
"你沉肩墜肘，羅漢拳的勁力透拳而出，轟向{foe}",
],
sl2: [
"你韋陀掌掌影重重，如排山倒海壓向{foe}",
"你運勁於掌，韋陀掌未到，掌風已吹得{foe}衣衫獵獵",
"你一掌拍出，韋陀掌的剛勁直透{foe}臟腑",
],
sl3: [
"你周身金光隱現，大力金剛掌如佛陀降魔，拍向{foe}",
"你暴喝一聲，大力金剛掌掌力凝成實質，轟向{foe}",
"大力金剛掌！你雙掌齊推，勁風捲起滿地塵土，撲向{foe}",
],
wd1: [
"你太極劍劍圈越畫越小，劍意卻越收越緊，纏住{foe}",
"你以慢打快，太極劍後發先至，點向{foe}腕脈",
"你劍勢圓轉如意，太極劍借力打力，引得{foe}重心一偏",
],
wd2: [
"你柔雲劍法如雲捲雲舒，劍光忽東忽西，罩向{foe}",
"你劍尖輕顫，柔雲劍法幻化無方，刺向{foe}眉心",
"你身法飄忽，柔雲劍法從{foe}身側悄然遞出",
],
wd3: [
"你劍意與天地相合，太極劍意一劍既出，{foe}只覺四面八方都是劍",
"你緩緩舉劍，太極劍意蓄勢已久，驟然刺向{foe}",
"太極劍意！陰陽二氣在劍尖交匯，化作一線寒光射向{foe}",
],
hs1: [
"你華山劍法奇峰突起，一劍刺向{foe}意想不到之處",
"你劍光暴漲，華山劍法「金雁橫空」掠向{foe}",
"你出劍如電，華山劍法直取{foe}咽喉要害",
],
hs2: [
"你狂風快劍越打越快，劍光如暴雨傾盆灑向{foe}",
"你一口氣連刺十三劍，狂風快劍逼得{foe}連連後退",
"你劍隨風勢，狂風快劍捲起一片寒光罩向{foe}",
],
hs3: [
"奪命連環三仙劍第二劍緊隨而至，不給{foe}喘息之機",
"你三劍連環，劍劍奪命，{foe}避得了第一劍，避不了第三劍",
"三仙劍出，劍光如三道驚鴻，齊齊刺向{foe}",
],
em1: [
"你峨嵋劍法如佛光乍現，劍尖輕點{foe}眉心",
"你劍走輕靈，峨嵋劍法一招「玉女穿梭」刺向{foe}",
"你身姿如燕，峨嵋劍法劍光點點，罩向{foe}",
],
em2: [
"你金頂綿掌看似無力，暗勁卻一重接一重透入{foe}體內",
"你掌勢綿綿不絕，金頂綿掌如春蠶吐絲纏向{foe}",
"你一掌印在{foe}胸前，綿掌後勁陡然爆發",
],
em3: [
"你滅絕劍意一出，周遭空氣都冷了三分，劍光斬向{foe}",
"你眼神決絕，滅絕劍意化作必殺一劍刺向{foe}",
"滅絕劍意！這一劍不留退路，直取{foe}性命",
],
gb1: [
"你蓮花掌掌影紛飛，如蓮瓣飄落罩向{foe}",
"你一招蓮花掌「並蒂蓮開」，雙掌分襲{foe}左右",
"你掌勢樸實無華，蓮花掌卻打得{foe}無處可避",
],
gb2: [
"你打狗棒法「惡犬攔路」，竹棒橫在{foe}身前猛地一掃",
"你棒影翻飛，打狗棒法專打{foe}關節要害",
"你一式「棒打狗頭」，竹棒帶著風聲砸向{foe}",
],
qinna: [
"你擒拿手扣住{foe}脈門，五指收緊，專拿其持兵器的手",
"你身形一錯，擒拿手反扭{foe}手腕，逼它撒手",
"你探手如電，擒拿手拿住{foe}肘關節，順勢一抖",
],
kongshou: [
"你雙掌一合，空手入白刃夾住{foe}的兵器，吐勁一奪",
"你看準{foe}招式破綻，空手入白刃直取其兵器",
"你不閃不避，空手入白刃以血肉之軀迎向{foe}鋒芒",
],
gb3: [
"你降龍掌掌力澎湃，隱隱有龍吟之聲，轟向{foe}",
"你雙掌畫圓推出，降龍掌勁力如大江東去，壓向{foe}",
"降龍掌！掌風化作巨龍，張牙舞爪撲向{foe}",
],
};

/* 敵人額外招式描寫 */
const EXTRA_FOE_MOVES: Record<string, string[]> = {
drunk: ["醉漢打了個酒嗝，踉蹌著撞向你", "醉漢掄起板凳，沒頭沒腦地砸過來", "醉漢醉眼朦朧，一拳打向你鼻樑"],
dummy: ["木人樁的橫臂旋轉過來，掃向你的腰", "木人樁被你打得晃了晃，木臂彈回來敲你一下", "木人樁機關轉動，木腿踢向你的小腿"],
dog: ["野狗齜牙低吼，猛地竄起咬向你的手", "野狗圍著你打轉，冷不防撲向你的腳踝", "野狗狂吠著衝來，爪子抓向你的褲管"],
wolf: ["野狼壓低身子，利齒咬向你的大腿", "野狼繞到你背後，悄無聲息地撲上來", "野狼一聲長嚎，爪牙齊出撲向你"],
snake: ["毒蛇盤起身子，三角頭閃電般彈向你的小腿", "毒蛇貼著地面滑近，倏地竄起一口", "毒蛇信子吞吐，毒牙咬向你的手背"],
bandit: ["山賊刀走偏鋒，斜劈你的肩頭", "山賊一腳踢起塵土，趁勢揮刀砍來", "山賊獰笑著連劈兩刀，刀刀不離你要害"],
chief: ["山賊頭目刀勢如狂風暴雨，逼得你喘不過氣", "山賊頭目一招「力劈華山」，大刀當頭劈下", "山賊頭目怒目圓睜，拳刀並用攻向你"],
boar: ["野豬皮糙肉厚，硬挨一下又衝了過來", "野豬獠牙上挑，險些挑中你的大腿"],
spider: ["毒蜘蛛吐出一團蛛絲，纏向你的手腳", "毒蜘蛛在你身邊疾繞，冷不防一口咬下"],
swordsman: ["江湖浪人劍勢如虹，逼得你連連後退", "江湖浪人虛晃一劍，反手刺向你肋下", "江湖浪人劍尖輕顫，專點你持兵器的手腕"],
};

/* 命中後對手的反應：依傷害輕重分級 */
const HIT_REACTIONS: Record<"light" | "normal" | "heavy" | "crit" | "desperate", string[]> = {
light: [
"{foe}只是晃了晃身子，似乎不痛不癢。",
"{foe}擦了擦傷處，冷笑一聲。",
"這一招只擦破{foe}一點皮肉。",
"{foe}悶哼一聲，卻未退半步。",
],
normal: [
"{foe}悶哼一聲，連退兩步。",
"{foe}臉色一變，捂著傷處喘氣。",
"{foe}被打得踉蹌後退，陣腳大亂。",
"{foe}咬牙硬撐，眼中多了幾分忌憚。",
"{foe}身形一晃，險些站立不穩。",
],
heavy: [
"{foe}如遭重錘，整個人倒飛出去，撞得塵土飛揚！",
"{foe}噴出一口鮮血，臉色煞白！",
"{foe}慘叫一聲，重重摔在地上，半天爬不起來！",
"這一招打得{foe}筋骨欲裂，痛得直打哆嗦！",
],
crit: [
"正中要害！{foe}痛得面孔扭曲，幾乎站不住！",
"這一擊恰好打在{foe}舊傷之上，痛徹心扉！",
"{foe}要害受創，鮮血直流，氣勢頓時萎靡！",
],
desperate: [
"{foe}已是強弩之末，搖搖欲墜，隨時可能倒下！",
"{foe}渾身是傷，喘息如牛，眼看撐不了多久了！",
"{foe}傷勢沉重，動作明顯遲緩下來！",
],
};

/* 你被打中時的反應 */
const HURT_REACTIONS: string[] = [
"你咬牙忍住，穩住身形。",
"你只覺一陣劇痛，額頭滲出冷汗。",
"你被震得氣血翻湧，連退三步才站穩。",
"你悶哼一聲，強提一口真氣壓住傷勢。",
"你眼前金星亂冒，險些栽倒。",
];
const LOW_HP_WARNINGS: string[] = [
"你的氣血已所剩無幾，再挨幾下恐怕性命不保——考慮逃跑、療傷或服金創藥！",
"你傷勢沉重，視線漸漸模糊，必須儘快脫身或療傷！",
"你已是強弩之末，耳邊嗡嗡作響，危險！",
];

/* 閃避 / 招架 */
const DODGE_LINES: string[] = [
"{foe}攻勢凌厲，你身形一閃，衣角堪堪擦過，避了開去。",
"你腳踏八卦步，輕巧地繞到{foe}身側，讓這一招落了空。",
"{foe}一招打在空處，收勢不及，險些跌倒。",
"你矮身一縮，{foe}的攻勢從頭頂呼嘯而過。",
"你如柳絮隨風，飄然閃開{foe}的攻擊。",
];
const PARRY_LINES: string[] = [
"你招架住了{foe}的攻勢，卸去大半力道。",
"你以巧勁格開{foe}的攻擊，順勢退開半步。",
"「當」的一聲，你擋下{foe}這一招，手臂微微發麻。",
"你雙掌一圈，化去{foe}的勁力，毫髮無傷。",
];

/* 開打 / 逃跑 / 擊殺 / 連戰 */
const FIGHT_START_LINES: string[] = [
"你大喝一聲，攻向{foe}！（依預設出招自動戰鬥）",
"你目光一凝，搶先出手，攻向{foe}！（依預設出招自動戰鬥）",
"「看招！」你身形暴起，撲向{foe}！（依預設出招自動戰鬥）",
"你不再多言，運起內力，朝{foe}攻去！（依預設出招自動戰鬥）",
];
const FLEE_OK_LINES: string[] = [
"你虛晃一招，抽身而退，逃離了戰鬥。",
"你腳底抹油，幾個起落便甩開了對手。",
"你賣個破綻，趁對手遲疑之際轉身便走，脫離了戰鬥。",
"留得青山在——你且戰且退，終於抽身而去。",
];
const FLEE_FAIL_LINES: string[] = [
"你想逃，卻被對手纏住，脫身不得！",
"你剛轉身，對手已搶到你身前，封住去路！",
"對手如影隨形，你幾次想走都被逼了回來！",
];
const KILL_LINES: string[] = [
"{foe}倒下了！",
"{foe}再也支撐不住，轟然倒地！",
"{foe}眼前一黑，栽倒在地，不再動彈！",
"最後一招落下，{foe}應聲而倒！",
];
const CHAIN_LINES: string[] = [
"你毫不遲疑，轉身攻向{foe}！（自動連戰）",
"你餘勢未衰，順勢攻向{foe}！（自動連戰）",
"戰意正酣，你回身又戰{foe}！（自動連戰）",
];
/* 交手間隙的環境氛圍（偶爾出現） */
const COMBAT_AMBIENT: string[] = [
"兩人交手帶起的勁風捲起滿地落葉，紛紛揚揚。",
"遠處傳來幾聲鳥鳴，驚起林間飛鳥。",
"塵土飛揚中，兩道身影兔起鶻落，難分難解。",
"一陣山風吹過，吹得衣衫獵獵作響。",
"周圍看熱鬧的人群屏息凝神，大氣都不敢喘。",
"夕陽的餘暉灑在場中，影子被拉得老長。",
"兩人招式往來，勁風激得牆角的酒旗獵獵作響。",
"你心念電轉，江湖上那些以弱勝強的傳說，此刻全在腦中閃過。",
"對手眼神一變，似乎也認出你這一路武功的來歷。",
];


type Dir = "north" | "east" | "south" | "west";
const DIR_LABEL: Record<Dir, string> = { north: "北", east: "東", south: "南", west: "西"};

interface Room {
id: string;
name: string;
desc: string;
exits: Partial<Record<Dir, string>>;
npcs: string[];
foes: string[]; // enemy template ids
safe?: boolean;
sectId?: SectId; // 門派山門所在房間
librarySect?: SectId; // 藏經閣所在房間（依階級分層閱覽）
region?: string; // 所屬區域（世界地圖分區顯示）
rest?: boolean; // 可住店休息（客棧／驛站／城鎮）
}

const ROOMS: Record<string, Room> = {
inn: {
id: "inn", name: "悅來客棧",
desc: "青石鎮上唯一的客棧，酒香混著柴火味。掌櫃的撥著算盤，牆上貼著一張剿匪告示。江湖人來來往往，消息最是靈通。",
exits: { east: "street", west: "shaolin_road", south: "westlane", north: "market"}, npcs: ["掌櫃的", "說書先生"], foes: [], safe: true, rest: true, region: "青石鎮",
},
street: {
id: "street", name: "青石街道",
desc: "青石板鋪成的街道，兩旁是雜貨鋪與茶攤。北邊傳來武館的喝聲，東邊藥鋪飄著草藥香，南邊通往鎮口。江湖人議論著十大門派收徒的消息——想拜師學藝，得自己走到門派山門去申請。",
exits: { west: "inn", north: "wuguan", east: "pharmacy", south: "gate"},
npcs: ["賣茶老嫗", "貨郎"], foes: ["drunk"], safe: true,
},
wuguan: {
id: "wuguan", name: "鎮上武館",
desc: "武館院中立著一排木人樁，教頭只教鎮民強身健體的基本拳腳。牆上貼著十大門派的方位圖：少林在西、武當在北、華山在東、峨嵋在東南、丐幫分舵在西南；更遠處雪山派在西北雪山、明教在極西荒漠、古墓派在南邊終南山、唐門在東南蜀地、逍遙派在東北擂鼓山。想學門派武功，得親自到門派裡申請入門。往北是上武當山的山道。",
exits: { south: "street", east: "academy", north: "wudang_road", west: "market"}, npcs: ["武館教頭"], foes: ["dummy"], safe: true,
},
pharmacy: {
id: "pharmacy", name: "回春藥鋪",
desc: "藥櫃一格格排到天花板，老郎中戴著老花鏡抓藥。櫃台上擺著金創藥，行走江湖必備。往東出鎮，是通往華山派的險道。",
exits: { west: "street", north: "academy", east: "huashan_road", south: "blacksmith"}, npcs: ["老郎中"], foes: [], safe: true,
},
academy: {
id: "academy", name: "青石書院",
desc: "書聲琅琅的書院，老夫子搖頭晃腦地講著書，書僮在旁研墨。在這裡可以花銀兩向夫子啟蒙學讀書識字，之後自主讀書練習、請夫子授課——識字夠了，才看得懂門派秘笈。",
exits: { west: "wuguan", south: "pharmacy"}, npcs: ["老夫子", "書僮"], foes: [], safe: true,
},
gate: {
id: "gate", name: "青石鎮口",
desc: "鎮口立著一塊石碑，刻著「青石鎮」三字。往南是山道，近來山賊出沒，行人稀少；往西是鎮西巷口，通往丐幫分舵的破廟。",
exits: { north: "street", south: "road", west: "westlane", east: "blacksmith"}, npcs: ["守鎮民兵"], foes: ["dog"],
},
road: {
id: "road", name: "山道",
desc: "山道蜿蜒，兩旁松林幽深。地上有散落的貨箱，像是商隊被劫後留下的。東邊山坡上隱約看見山賊寨的旗子。",
exits: { north: "gate", south: "bamboo", east: "camp"}, npcs: [], foes: ["bandit", "wolf"],
},
bamboo: {
id: "bamboo", name: "竹林",
desc: "竹影婆娑，風過如潮。林間偶有野獸窺伺，也長著些療傷的草藥。往西是丐幫分舵的破廟，往東是上峨嵋山的山道，往南竹林深處有一道幽谷，谷口陡峭，需身法靈活才能下去。",
exits: { north: "road", west: "gaibang_hall", east: "emei_road", south: "deep_valley"}, npcs: [], foes: ["snake", "wolf"],
},
camp: {
id: "camp", name: "山賊寨門",
desc: "木柵欄圍著山寨，寨門口插著破旗。山賊在此盤踞多時，鎮上百姓苦不堪言。寨內深處傳來頭目的笑聲。往南下山可接峨嵋山道。",
exits: { west: "road", south: "emei_road"}, npcs: [], foes: ["bandit", "bandit", "chief"],
},
shaolin_road: {
id: "shaolin_road", name: "嵩山山道",
desc: "山道盤旋而上，松濤陣陣，遠遠傳來少林寺的鐘聲。往西即是少林寺山門，往東回青石鎮客棧。",
exits: { east: "inn", west: "shaolin_hall", south: "songshan_foot"}, npcs: [], foes: ["wolf"],
},
shaolin_hall: {
id: "shaolin_hall", name: "少林寺·大雄寶殿", sectId: "shaolin",
desc: "千年古剎，香煙繚繞。接引僧慧空在山門迎客，外門教頭慧能在演武場督導弟子扎馬步，傳功長老慧遠與方丈慧明大師在大殿內。執事弟子慧真管門派任務，藏經閣執事慧文管秘笈與裝備兌換。想拜入少林，向接引僧申請即可——先從外門弟子做起。",
exits: { east: "shaolin_road", north: "shaolin_outer", south: "songshan_back"}, npcs: ["接引僧慧空", "外門教頭慧能", "傳功長老慧遠", "慧明大師", "執事弟子慧真", "藏經閣執事慧文"], foes: [], safe: true,
},
wudang_road: {
id: "wudang_road", name: "武當山道",
desc: "石階蜿蜒，雲霧繚繞，兩旁古松參天。往北登上武當山紫霄宮，往南回鎮上武館。",
exits: { south: "wuguan", north: "wudang_hall"}, npcs: [], foes: ["snake"],
},
wudang_hall: {
id: "wudang_hall", name: "武當派·紫霄宮", sectId: "wudang",
desc: "紫霄宮依山而建，道韻天成。接引道童清風在山門迎客，外門教頭清松在劍坪領弟子練基礎劍術，傳功長老清玄與掌門清虛道長在殿內。執事弟子清河管門派任務，藏經閣執事清書管秘笈與裝備兌換。想拜入武當，向接引道童申請即可——先從外門弟子做起。",
exits: { south: "wudang_road", north: "wudang_back", east: "wudang_outer", west: "wudang_library"}, npcs: ["接引道童清風", "外門教頭清松", "傳功長老清玄", "清虛道長", "執事弟子清河", "藏經閣執事清書"], foes: [], safe: true,
},
huashan_road: {
id: "huashan_road", name: "華山險道",
desc: "山道險峻，一側是萬丈深淵，山風獵獵。往東登上華山派正氣堂，往西回青石鎮藥鋪。",
exits: { west: "pharmacy", east: "huashan_hall", south: "abandoned_station"}, npcs: [], foes: ["wolf"],
},
huashan_hall: {
id: "huashan_hall", name: "華山派·正氣堂", sectId: "huashan",
desc: "正氣堂懸在華山絕巔，雲海翻騰。堂後往北是華山絕壁，峭壁如削，傳說崖上思過崖長著靈藥——身法不夠的人，連絕壁都攀不上去。接引弟子林青在山門迎客，外門教頭趙一峰在練劍坪督導弟子，傳功長老寧清羽與掌門岳清風在堂內。執事弟子施青山管門派任務，藏經閣執事書劍管秘笈與裝備兌換。想拜入華山，向接引弟子申請即可——先從外門弟子做起。",
exits: { west: "huashan_road", north: "huashan_cliff", south: "huashan_outer", east: "huashan_library"}, npcs: ["接引弟子林青", "外門教頭趙一峰", "傳功長老寧清羽", "岳清風", "執事弟子施青山", "藏經閣執事書劍"], foes: [], safe: true,
},
emei_road: {
id: "emei_road", name: "峨嵋山道",
desc: "山道清幽，溪聲潺潺，偶有猿啼。往東登上峨嵋派金頂大殿，往西回竹林，往北可通山賊寨。",
exits: { west: "bamboo", east: "emei_hall", north: "camp", south: "riverbank"}, npcs: [], foes: ["snake"],
},
emei_hall: {
id: "emei_hall", name: "峨嵋派·金頂大殿", sectId: "emei",
desc: "金頂大殿雲霧繚繞，佛光普照。接引弟子靜心在山門迎客，外門教頭靜慈在演武場領弟子練劍，傳功長老靜玄與掌門靜慧師太在殿內。執事弟子靜安管門派任務，藏經閣執事靜文管秘笈與裝備兌換。想拜入峨嵋，向接引弟子申請即可——先從外門弟子做起。",
exits: { west: "emei_road", south: "emei_outer", east: "emei_library"}, npcs: ["接引弟子靜心", "外門教頭靜慈", "傳功長老靜玄", "靜慧師太", "執事弟子靜安", "藏經閣執事靜文"], foes: [], safe: true,
},
westlane: {
id: "westlane", name: "鎮西巷口",
desc: "鎮西的巷口，牆根下常有乞丐曬太陽，消息靈通。往北是悅來客棧，往東是鎮口，往南沿破廟小徑可到丐幫分舵。",
exits: { north: "inn", east: "gate", south: "gaibang_path", west: "songshan_foot"}, npcs: ["曬太陽的老乞丐"], foes: [], safe: true,
},
gaibang_path: {
id: "gaibang_path", name: "破廟小徑",
desc: "小徑雜草叢生，兩旁堆著破碗與草蓆。往南即是丐幫分舵的破廟，往北回鎮西巷口。",
exits: { north: "westlane", south: "gaibang_hall"}, npcs: [], foes: ["dog"],
},
huashan_cliff: {
id: "huashan_cliff", name: "華山絕壁",
desc: "絕壁千仞，雲霧在腳下翻騰，棧道只容一人側身而過。往北攀上思過崖，往南回華山派正氣堂。身法稍差，一步踏空便是粉身碎骨。",
exits: { south: "huashan_hall", north: "siguoya"}, npcs: [], foes: ["wolf"],
},
siguoya: {
id: "siguoya", name: "思過崖",
desc: "思過崖孤懸絕壁之上，崖邊長著罕見的靈藥，石壁上刻滿前人劍痕。據說山賊頭目也曾在此藏匿贓物。往南攀下絕壁回華山派。",
exits: { south: "huashan_cliff"}, npcs: [], foes: ["bandit", "chief"],
},
deep_valley: {
id: "deep_valley", name: "竹林幽谷",
desc: "幽谷深處溪水潺潺，草藥遍地，毒蛇也格外多。溪邊住著採藥老人，煉藥到了瓶頸的人會來向他請教。往北攀回竹林，往東是溪畔，往西入密林。",
exits: { north: "bamboo", east: "riverbank", west: "forest"}, npcs: ["採藥老人"], foes: ["snake", "snake"],
},
gaibang_hall: {
id: "gaibang_hall", name: "丐幫分舵·破廟", sectId: "gaibang",
desc: "破廟雖破，卻是丐幫分舵所在，幫眾往來不絕。接引弟子阿福在廟門迎客，外門教頭陳阿九在廟前空地領弟子練棒，傳功長老鐵拐劉與幫主洪九公在廟內。執事弟子小六子管門派任務，庫房執事老算盤管秘笈與裝備兌換。想拜入丐幫，向接引弟子申請即可——先從外門弟子（無袋弟子）做起。",
exits: { north: "gaibang_path", east: "bamboo", south: "forest", west: "gaibang_outer"}, npcs: ["接引弟子阿福", "外門教頭陳阿九", "傳功長老鐵拐劉", "洪九公", "執事弟子小六子", "庫房執事老算盤"], foes: [], safe: true,
},
market: {
id: "market", name: "青石市集",
desc: "鎮北的市集，菜攤、雜貨攤一字排開，吆喝聲此起彼落。雜貨掌櫃什麼都賣：乾糧、水囊、茶餅，連撬鎖的鐵絲都有；旁邊裁縫娘的攤子賣布料衣物，也收徒教裁縫。市集也常招人扛貨搬箱，新手缺銀兩時不妨來打工。",
exits: { south: "inn", east: "wuguan"}, npcs: ["雜貨掌櫃", "菜販阿婆", "裁縫娘"], foes: [], safe: true,
},
blacksmith: {
id: "blacksmith", name: "老周鐵匠鋪",
desc: "爐火通紅，叮叮噹噹的打鐵聲不絕於耳。鐵匠老周膀大腰圓，打造的兵器護具在鎮上小有名氣。爐邊還缺個拉風箱、掄大錘的幫手——新手打工賺銀兩的好去處。",
exits: { west: "gate", north: "pharmacy", east: "abandoned_station"}, npcs: ["鐵匠老周"], foes: [], safe: true,
},
abandoned_station: {
id: "abandoned_station", name: "荒廢驛站",
desc: "鎮東的舊驛站早已荒廢，斷牆殘瓦，野草沒膝。據說山賊偶爾在此歇腳分贓，牆角還留著生火的痕跡。驛站角落住著一位隱居鑄劍師，鍛造到了瓶頸的人會來向他請教。往北接華山險道，往東是華山外院，往西回鐵匠鋪。",
exits: { west: "blacksmith", north: "huashan_road", east: "huashan_outer"}, npcs: ["隱居鑄劍師"], foes: ["bandit", "dog"],
},
songshan_foot: {
id: "songshan_foot", name: "嵩山腳",
desc: "嵩山腳下的小路，松林夾道，偶有樵夫經過。往北上嵩山山道，往西入嵩山後山，往東回鎮西巷口。",
exits: { north: "shaolin_road", east: "westlane", west: "songshan_back"}, npcs: ["樵夫"], foes: ["dog"],
},
songshan_back: {
id: "songshan_back", name: "嵩山後山",
desc: "少林寺後的山林，人跡罕至，野豬與野狼出沒。林深處據說有前朝高僧坐化的石洞，只是從沒人找著。往北回少林寺，往東回嵩山腳。林子陡峭，身法太差容易失足。",
exits: { north: "shaolin_hall", east: "songshan_foot", west: "songshan_west"}, npcs: [], foes: ["boar", "wolf"],
},
wudang_back: {
id: "wudang_back", name: "武當後山",
desc: "武當後山雲霧深鎖，古松盤根。江湖浪人偶爾在此試劍，野狼也常在霧中窺伺。松下有位機關道人，巧匠到了瓶頸的人會來向他請教。往南回紫霄宮。山勢險峻，需身法靈活才能攀登。",
exits: { south: "wudang_hall", east: "wudang_training"}, npcs: ["機關道人"], foes: ["wolf", "swordsman"],
},
forest: {
id: "forest", name: "密林",
desc: "竹林幽谷以西的密林，樹冠遮天蔽日，毒蜘蛛在枝椏間結網，野豬拱土的痕跡隨處可見。往北是丐幫分舵，往東回幽谷。",
exits: { north: "gaibang_hall", east: "deep_valley", west: "gaibang_library", south: "zhongnan_road"}, npcs: [], foes: ["boar", "spider"],
},
riverbank: {
id: "riverbank", name: "溪畔",
desc: "幽谷溪水在此匯成淺灘，水聲潺潺。毒蛇與毒蜘蛛常在水邊草叢埋伏。往西回幽谷，往東是峨嵋外院，往北上峨嵋山道。",
exits: { west: "deep_valley", east: "emei_outer", north: "emei_road", south: "lake_path"}, npcs: [], foes: ["snake", "spider"],
},
shaolin_outer: {
id: "shaolin_outer", name: "少林外院",
desc: "少林外院是外門弟子起居勞作之處，齋堂、柴房、水井一應俱全。管事僧慧真在此分派挑水劈柴的活計，也供應齋飯清水。往南回大雄寶殿。",
exits: { south: "shaolin_hall", north: "shaolin_library", west: "shaolin_training"}, npcs: ["管事僧慧真", "齋堂火頭僧", "少林鑄造大師"], foes: [], safe: true,
},
wudang_outer: {
id: "wudang_outer", name: "武當外院",
desc: "武當外院松風陣陣，外門弟子在此掃階、挑水、看守藥圃。齋堂供應素齋與清茶。往西回紫霄宮。",
exits: { west: "wudang_hall", north: "wudang_training"}, npcs: ["外院管事清源", "齋堂道人"], foes: [], safe: true,
},
huashan_outer: {
id: "huashan_outer", name: "華山外院",
desc: "華山外院建在半山腰，外門弟子在此劈柴挑水、打理劍坪。伙房有熱食與清水供應。往北回正氣堂，往西下山是荒廢驛站。",
exits: { north: "huashan_hall", west: "abandoned_station", east: "huashan_training"}, npcs: ["外院管事施青山", "伙房老媽子"], foes: [], safe: true,
},
emei_outer: {
id: "emei_outer", name: "峨嵋外院",
desc: "峨嵋外院花木扶疏，外門弟子在此採藥、挑水、照料藥圃。齋堂供應素齋與香茶。往北回金頂大殿，往西是溪畔。",
exits: { north: "emei_hall", west: "riverbank", east: "emei_training", south: "emei_back"}, npcs: ["外院管事靜安", "齋堂師姐", "峨嵋繡娘"], foes: [], safe: true,
},
gaibang_outer: {
id: "gaibang_outer", name: "丐幫外院",
desc: "破廟後的空地是丐幫外院，草蓆破碗堆成小山，幫眾在此分派跑腿、探聽消息的活計，也支著一口大鍋熬粥。往東回分舵破廟。",
exits: { east: "gaibang_hall", south: "gaibang_library", west: "gaibang_training"}, npcs: ["外院管事小六子", "熬粥的老丐"], foes: [], safe: true,
},
shaolin_library: {
id: "shaolin_library", name: "少林寺·藏經閣", region: "嵩山", librarySect: "shaolin",
desc: "少林藏經閣經卷如山，慧文執事在此守閣。閣分三層：階級越高，能閱覽的功法越強；高階生活典籍也在此收藏。",
exits: { south: "shaolin_outer" }, npcs: ["藏經閣執事慧文"], foes: [], safe: true,
},
shaolin_training: {
id: "shaolin_training", name: "少林寺·演武場", region: "嵩山",
desc: "少林演武場上木人樁排成一列，外門教頭慧能督導弟子扎馬步、練拳掌。",
exits: { east: "shaolin_outer" }, npcs: ["外門教頭慧能"], foes: ["dummy"], safe: true,
},
wudang_library: {
id: "wudang_library", name: "武當派·藏經閣", region: "武當山", librarySect: "wudang",
desc: "武當藏經閣道藏與劍譜並列，清書執事在此守閣。閣分三層，依階級開放閱覽。",
exits: { east: "wudang_hall" }, npcs: ["藏經閣執事清書"], foes: [], safe: true,
},
wudang_training: {
id: "wudang_training", name: "武當派·劍坪", region: "武當山",
desc: "武當劍坪松風陣陣，木人樁立在坪邊，清松教頭領弟子練基礎劍術。",
exits: { south: "wudang_outer", west: "wudang_back" }, npcs: ["外門教頭清松"], foes: ["dummy"], safe: true,
},
huashan_library: {
id: "huashan_library", name: "華山派·藏經閣", region: "華山", librarySect: "huashan",
desc: "華山藏經閣懸在絕巔，書劍執事在此守閣。劍宗氣宗的典籍分列兩側，依階級開放。往東是東行官道。",
exits: { west: "huashan_hall", south: "huashan_training", east: "dong_road" }, npcs: ["藏經閣執事書劍"], foes: [], safe: true,
},
huashan_training: {
id: "huashan_training", name: "華山派·練劍坪", region: "華山",
desc: "華山練劍坪雲海翻騰，趙一峰教頭督導弟子練劍，木人樁上劍痕累累。往南是蜀北山道。",
exits: { west: "huashan_outer", north: "huashan_library", south: "shu_north" }, npcs: ["外門教頭趙一峰"], foes: ["dummy"], safe: true,
},
emei_library: {
id: "emei_library", name: "峨嵋派·藏經閣", region: "峨嵋山", librarySect: "emei",
desc: "峨嵋藏經閣佛經與劍譜並存，靜文執事在此守閣。往東出山是蜀道棧道，通往蜀地唐門。",
exits: { west: "emei_hall", south: "emei_training", east: "shu_path" }, npcs: ["藏經閣執事靜文"], foes: [], safe: true,
},
emei_training: {
id: "emei_training", name: "峨嵋派·演武場", region: "峨嵋山",
desc: "峨嵋演武場花木扶疏，靜慈教頭領弟子練劍，木人樁立在場邊。",
exits: { west: "emei_outer", north: "emei_library" }, npcs: ["外門教頭靜慈"], foes: ["dummy"], safe: true,
},
emei_back: {
id: "emei_back", name: "峨嵋後山", region: "峨嵋山",
desc: "峨嵋後山藥草遍地，毒蛇與猿猴出沒。山勢陡峭，身法太差容易失足；峨嵋弟子進出自家後山不受阻。",
exits: { north: "emei_outer" }, npcs: [], foes: ["snake", "ape"],
},
gaibang_library: {
id: "gaibang_library", name: "丐幫·庫房藏經閣", region: "丐幫分舵", librarySect: "gaibang",
desc: "破廟後的庫房兼作藏經閣，老算盤在此守著幫中秘笈與圖紙，帳本記得清清楚楚。",
exits: { north: "gaibang_outer", south: "gaibang_back", east: "forest" }, npcs: ["庫房執事老算盤"], foes: [], safe: true,
},
gaibang_training: {
id: "gaibang_training", name: "丐幫·演武空地", region: "丐幫分舵",
desc: "破廟旁的空地是丐幫演武場，陳阿九教頭領弟子練棒，木人樁上棒痕累累。",
exits: { east: "gaibang_outer" }, npcs: ["外門教頭陳阿九"], foes: ["dummy"], safe: true,
},
gaibang_back: {
id: "gaibang_back", name: "破廟後林", region: "丐幫分舵",
desc: "破廟後的林子野狗與野豬出沒，幫眾偶爾在此藏匿消息。林子陡峭，身法太差容易失足；丐幫弟子進出不受阻。",
exits: { north: "gaibang_library" }, npcs: [], foes: ["dog", "boar"],
},
songshan_west: {
id: "songshan_west", name: "嵩山西麓", region: "西行官道",
desc: "嵩山西麓松林夾道，往東回嵩山後山，往西是西行官道，通往雪山與荒漠。樵夫說，越往西越冷，也越兇險。",
exits: { east: "songshan_back", west: "west_road1" }, npcs: ["樵夫"], foes: ["wolf"],
},
west_road1: {
id: "west_road1", name: "西行官道", region: "西行官道",
desc: "官道向西延伸，路旁有廢棄的貨車與馬蹄印。北邊有茶棚歇腳，西邊是寒松驛。",
exits: { east: "songshan_west", north: "tea_shed", west: "hansong_yi" }, npcs: [], foes: ["bandit", "dog"],
},
tea_shed: {
id: "tea_shed", name: "官道茶棚", region: "西行官道",
desc: "官道旁的茶棚，賣茶老漢招呼往來行人。往西是雪原邊緣，往南回西行官道。",
exits: { south: "west_road1", west: "snow_edge" }, npcs: ["賣茶老漢"], foes: [], safe: true,
},
hansong_yi: {
id: "hansong_yi", name: "寒松驛", region: "西行官道", rest: true,
desc: "西行官道上的驛站小鎮，寒松林立。驛丞、老鏢師與雜貨商在此落腳，往北上雪山，往西入荒漠。備足乾糧水囊再趕路。",
exits: { east: "west_road1", north: "snow_edge", west: "desert_edge" }, npcs: ["驛丞", "老鏢師", "雜貨商"], foes: [], safe: true,
},
snow_edge: {
id: "snow_edge", name: "雪原邊緣", region: "雪山",
desc: "雪原邊緣寒風刺骨，雪狼在遠處窺伺。往北是雪山腳，往南回寒松驛，往東是茶棚。",
exits: { east: "tea_shed", south: "hansong_yi", north: "xueshan_foot" }, npcs: [], foes: ["snow_wolf", "wolf"],
},
xueshan_foot: {
id: "xueshan_foot", name: "雪山腳", region: "雪山",
desc: "雪山腳下積雪沒膝，雪蓮在石縫間綻放，雪豹的足跡若隱若現。往北登雪山棧道。",
exits: { south: "snow_edge", north: "xueshan_path" }, npcs: [], foes: ["snow_wolf", "snow_leopard"],
},
xueshan_path: {
id: "xueshan_path", name: "雪山棧道", region: "雪山",
desc: "棧道盤旋而上，一側是萬丈雪谷。雪山刀客在此巡山試刀，往北即是雪山派凌霄殿。",
exits: { south: "xueshan_foot", north: "xueshan_hall" }, npcs: [], foes: ["snow_swordsman", "snow_leopard"],
},
xueshan_hall: {
id: "xueshan_hall", name: "雪山派·凌霄殿", region: "雪山", sectId: "xueshan",
desc: "凌霄殿立於雪山之巔，寒氣逼人。接引弟子韓雪在山門迎客，外門教頭石鐵山在演武場督導弟子，傳功長老冷梅與掌門白寒松在殿內。執事弟子白小樓管任務，藏經閣執事雪青管秘笈兌換。想拜入雪山，向接引弟子申請——先從外門弟子做起。",
exits: { south: "xueshan_path", west: "xueshan_outer", east: "xueshan_training", north: "xueshan_library" }, npcs: ["接引弟子韓雪", "外門教頭石鐵山", "傳功長老冷梅", "白寒松", "執事弟子白小樓", "藏經閣執事雪青"], foes: [], safe: true,
},
xueshan_outer: {
id: "xueshan_outer", name: "雪山派·外院", region: "雪山",
desc: "雪山外院是外門弟子起居勞作之處，伙房供應熱食與清水，管事弟子分派劈柴挑水的活計。往東回凌霄殿，往北是後山雪崖。",
exits: { east: "xueshan_hall", north: "xueshan_back" }, npcs: ["外院管事白小樓", "伙房大娘"], foes: [], safe: true,
},
xueshan_training: {
id: "xueshan_training", name: "雪山派·演武場", region: "雪山",
desc: "雪山演武場風雪獵獵，石鐵山教頭督導弟子練刀，木人樁上刀痕與冰霜並存。",
exits: { west: "xueshan_hall" }, npcs: ["外門教頭石鐵山"], foes: ["dummy"], safe: true,
},
xueshan_library: {
id: "xueshan_library", name: "雪山派·藏經閣", region: "雪山", librarySect: "xueshan",
desc: "雪山藏經閣經卷帶著寒氣，雪青執事在此守閣。閣分三層，依階級開放；高階生活典籍也在此收藏。",
exits: { south: "xueshan_hall", west: "xueshan_back" }, npcs: ["藏經閣執事雪青"], foes: [], safe: true,
},
xueshan_back: {
id: "xueshan_back", name: "雪山後山·雪崖", region: "雪山",
desc: "雪崖陡峭，雪豹與雪山刀客在此出沒，崖邊長著罕見的雪蓮。身法太差容易失足；雪山弟子進出自家後山不受阻。",
exits: { south: "xueshan_outer", east: "xueshan_library" }, npcs: [], foes: ["snow_leopard", "snow_swordsman"],
},
desert_edge: {
id: "desert_edge", name: "荒漠邊緣", region: "荒漠",
desc: "黃沙漫漫，沙蠍在石下埋伏。往東回寒松驛，往西是黃沙驛，往南是沙丘。",
exits: { east: "hansong_yi", west: "huangsha_yi", south: "dune" }, npcs: [], foes: ["scorpion", "desert_bandit"],
},
huangsha_yi: {
id: "huangsha_yi", name: "黃沙驛", region: "荒漠", rest: true,
desc: "荒漠邊緣的驛站小鎮，商隊在此補給。退伍老兵與商隊管事在驛站歇腳，往西是瀚海石林，通往明教光明頂。",
exits: { east: "desert_edge", south: "oasis", west: "shilin" }, npcs: ["驛丞", "退伍老兵", "商隊管事"], foes: [], safe: true,
},
dune: {
id: "dune", name: "沙丘", region: "荒漠",
desc: "連綿沙丘，馬賊偶爾在此埋伏商隊。往北回荒漠邊緣，往西是綠洲。",
exits: { north: "desert_edge", west: "oasis" }, npcs: [], foes: ["desert_bandit", "scorpion"],
},
oasis: {
id: "oasis", name: "瀚海綠洲", region: "荒漠",
desc: "荒漠中的綠洲，水草豐美，沙棘叢生。往北回黃沙驛，往東是沙丘，往西是瀚海古墓口。",
exits: { north: "huangsha_yi", east: "dune", west: "desert_tomb" }, npcs: ["守泉老人"], foes: [], safe: true,
},
desert_tomb: {
id: "desert_tomb", name: "瀚海古墓口", region: "荒漠",
desc: "瀚海深處的古墓口，墓門半掩，寒氣與毒物氣息交雜。墓口陡峭，身法太差下不去。往北是瀚海石林，往東回綠洲。",
exits: { east: "oasis", north: "shilin" }, npcs: [], foes: ["tomb_bat", "scorpion"],
},
shilin: {
id: "shilin", name: "瀚海石林", region: "荒漠",
desc: "怪石林立如迷宮，馬賊與沙蠍出沒。往北登光明頂山道，往東回黃沙驛，往南是古墓口。",
exits: { east: "huangsha_yi", south: "desert_tomb", north: "ming_path" }, npcs: [], foes: ["desert_bandit", "scorpion"],
},
ming_path: {
id: "ming_path", name: "光明頂山道", region: "光明頂",
desc: "山道盤旋而上，聖火旗幟在風中獵獵作響。明教叛徒偶爾在此劫掠，往北即是明教光明頂。",
exits: { south: "shilin", north: "mingjiao_hall" }, npcs: [], foes: ["ming_traitor", "desert_bandit"],
},
mingjiao_hall: {
id: "mingjiao_hall", name: "明教·光明頂", region: "光明頂", sectId: "mingjiao",
desc: "光明頂聖火熊熊，教眾往來如火如荼。接引弟子殷離在山門迎客，外門教頭韋青在演武場領弟子練刀，傳功長老范遙與教主謝遜風在殿內。執事弟子楊不悔管任務，藏經閣執事小昭管秘笈兌換。想拜入明教，向接引弟子申請——先從外門弟子做起。",
exits: { south: "ming_path", west: "mingjiao_outer", east: "mingjiao_training", north: "mingjiao_library" }, npcs: ["接引弟子殷離", "外門教頭韋青", "傳功長老范遙", "謝遜風", "執事弟子楊不悔", "藏經閣執事小昭"], foes: [], safe: true,
},
mingjiao_outer: {
id: "mingjiao_outer", name: "明教·外院", region: "光明頂",
desc: "明教外院伙房供應熱食清水，管事分派挑水劈柴的活計。往東回光明頂，往北是後山聖火崖。",
exits: { east: "mingjiao_hall", north: "mingjiao_back" }, npcs: ["外院管事楊不悔", "伙房老媽子"], foes: [], safe: true,
},
mingjiao_training: {
id: "mingjiao_training", name: "明教·演武場", region: "光明頂",
desc: "明教演武場刀光霍霍，韋青教頭領弟子練烈火刀法，木人樁立在場邊。",
exits: { west: "mingjiao_hall" }, npcs: ["外門教頭韋青"], foes: ["dummy"], safe: true,
},
mingjiao_library: {
id: "mingjiao_library", name: "明教·藏經閣", region: "光明頂", librarySect: "mingjiao",
desc: "明教藏經閣收藏歷代教主手稿，小昭執事在此守閣。閣分三層，依階級開放。",
exits: { south: "mingjiao_hall", west: "mingjiao_back" }, npcs: ["藏經閣執事小昭"], foes: [], safe: true,
},
mingjiao_back: {
id: "mingjiao_back", name: "光明頂後山·聖火崖", region: "光明頂",
desc: "聖火崖陡峭，叛徒與馬賊在此藏匿。身法太差容易失足；明教弟子進出自家後山不受阻。",
exits: { south: "mingjiao_outer", east: "mingjiao_library" }, npcs: [], foes: ["ming_traitor", "desert_bandit"],
},
zhongnan_road: {
id: "zhongnan_road", name: "終南山道口", region: "終南山",
desc: "終南山道口松濤陣陣，往北回密林，往南是終南山麓小鎮，往東是南行官道通往青蘆湖。",
exits: { north: "forest", east: "nan_road", south: "zhongnan_town" }, npcs: ["樵夫"], foes: ["wolf"],
},
nan_road: {
id: "nan_road", name: "南行官道", region: "青蘆湖",
desc: "官道向南延伸，路旁稻田與湖光相映。往西是終南山道口，往東是湖濱小徑。",
exits: { west: "zhongnan_road", east: "lake_path" }, npcs: [], foes: ["bandit", "dog"],
},
lake_path: {
id: "lake_path", name: "湖濱小徑", region: "青蘆湖",
desc: "湖濱小徑蘆葦搖曳，往北回溪畔，往南是青蘆湖畔，往西是南行官道。",
exits: { west: "nan_road", north: "riverbank", south: "lakeshore" }, npcs: [], foes: ["snake", "dog"],
},
zhongnan_town: {
id: "zhongnan_town", name: "終南山麓小鎮", region: "終南山", rest: true,
desc: "終南山麓的小鎮，採藥女與樵夫在此落腳，客棧與藥鋪一應俱全。往西入古墓外松林，往東是終南峭壁。",
exits: { north: "zhongnan_road", west: "gumu_pine", east: "zhongnan_cliff" }, npcs: ["採藥女", "樵夫", "客棧掌櫃"], foes: [], safe: true,
},
gumu_pine: {
id: "gumu_pine", name: "古墓外松林", region: "古墓",
desc: "古墓外的松林幽深寂靜，玉蜂在花間飛舞。往東回小鎮，往西是終南深林，往南即是古墓派寒玉堂。",
exits: { east: "zhongnan_town", west: "zhongnan_forest", south: "gumu_hall" }, npcs: [], foes: ["jade_bee", "snake"],
},
zhongnan_forest: {
id: "zhongnan_forest", name: "終南深林", region: "終南山",
desc: "終南深林樹冠遮天，野豬與毒蛇出沒，偶有江湖浪人試劍。往東回古墓外松林。",
exits: { east: "gumu_pine" }, npcs: [], foes: ["boar", "spider"],
},
zhongnan_cliff: {
id: "zhongnan_cliff", name: "終南峭壁", region: "終南山",
desc: "峭壁上劍痕縱橫，像是前輩高人留下的。江湖浪人常在此觀劍痕試劍。往西回小鎮，往東是青蘆湖畔，往南是劍痕石壁。",
exits: { west: "zhongnan_town", east: "lakeshore", south: "sword_wall" }, npcs: [], foes: ["swordsman", "wolf"],
},
sword_wall: {
id: "sword_wall", name: "劍痕石壁", region: "終南山",
desc: "石壁上刻滿劍痕與幾行模糊的字跡，隱隱透著以武入道的意味。往北回峭壁，往東是蘆葦蕩。",
exits: { north: "zhongnan_cliff", east: "reed_marsh" }, npcs: ["遊方道士"], foes: ["swordsman"],
},
lakeshore: {
id: "lakeshore", name: "青蘆湖畔", region: "青蘆湖",
desc: "青蘆湖碧波蕩漾，漁婦在湖邊補網。往北是湖濱小徑，往東是青蘆鎮，往南是蘆葦蕩，往西是終南峭壁。",
exits: { north: "lake_path", west: "zhongnan_cliff", east: "qinglu_town", south: "reed_marsh" }, npcs: ["漁婦"], foes: ["water_bandit"],
},
qinglu_town: {
id: "qinglu_town", name: "青蘆鎮", region: "青蘆湖", rest: true,
desc: "青蘆湖邊的鎮子，漁市與客棧熱鬧非凡，遊方道士在鎮口擺攤。往東是蜀地官道，往南是湖心小島。",
exits: { west: "lakeshore", east: "shu_road", south: "lake_island" }, npcs: ["漁婦", "客棧掌櫃", "遊方道士", "雜貨商"], foes: [], safe: true,
},
reed_marsh: {
id: "reed_marsh", name: "蘆葦蕩", region: "青蘆湖",
desc: "蘆葦蕩深處水匪盤踞，毒蛇也在草叢埋伏。往北回湖畔，往東是湖心小島，往西是劍痕石壁。",
exits: { north: "lakeshore", east: "lake_island", west: "sword_wall" }, npcs: [], foes: ["water_bandit", "water_chief"],
},
lake_island: {
id: "lake_island", name: "湖心小島", region: "青蘆湖",
desc: "湖心小島孤懸湖中，島上有一座無名石亭，刻著觀星的圖紋。登島需絕頂身法，回程不受阻。往北回青蘆鎮，往西是蘆葦蕩。",
exits: { north: "qinglu_town", west: "reed_marsh" }, npcs: [], foes: ["water_chief", "snake"],
},
gumu_hall: {
id: "gumu_hall", name: "古墓派·寒玉堂", region: "古墓", sectId: "gumu",
desc: "寒玉堂清冷幽深，寒玉床散著寒氣。接引弟子小環在墓門迎客，外門教頭孫婆婆在演武場領弟子練劍，傳功長老李青蘿與掌門林素心在堂內。執事弟子程英管任務，藏經閣執事陸無雙管秘笈兌換。古墓派只收女弟子，向接引弟子申請——先從外門弟子做起。",
exits: { north: "gumu_pine", west: "gumu_outer", east: "gumu_training", south: "gumu_library" }, npcs: ["接引弟子小環", "外門教頭孫婆婆", "傳功長老李青蘿", "林素心", "執事弟子程英", "藏經閣執事陸無雙"], foes: [], safe: true,
},
gumu_outer: {
id: "gumu_outer", name: "古墓派·外院", region: "古墓",
desc: "古墓外院花木扶疏，外門弟子在此養蜂、採藥、照料藥圃，伙房供應素齋香茶。往東回寒玉堂，往南是後山玉蜂谷。",
exits: { east: "gumu_hall", south: "gumu_back" }, npcs: ["外院管事程英", "齋堂師姐"], foes: [], safe: true,
},
gumu_training: {
id: "gumu_training", name: "古墓派·演武場", region: "古墓",
desc: "古墓演武場清幽寂靜，孫婆婆領弟子練玉女劍法，木人樁立在場邊。",
exits: { west: "gumu_hall" }, npcs: ["外門教頭孫婆婆"], foes: ["dummy"], safe: true,
},
gumu_library: {
id: "gumu_library", name: "古墓派·藏經閣", region: "古墓", librarySect: "gumu",
desc: "古墓藏經閣石室幽深，陸無雙執事在此守閣。閣分三層，依階級開放。",
exits: { north: "gumu_hall", west: "gumu_back" }, npcs: ["藏經閣執事陸無雙"], foes: [], safe: true,
},
gumu_back: {
id: "gumu_back", name: "古墓後山·玉蜂谷", region: "古墓",
desc: "玉蜂谷中玉蜂成群，谷底有寒玉礦脈。山勢陡峭，身法太差容易失足；古墓弟子進出自家後山不受阻。",
exits: { north: "gumu_outer", east: "gumu_library" }, npcs: [], foes: ["jade_bee", "tomb_bat"],
},
shu_path: {
id: "shu_path", name: "蜀道棧道", region: "蜀地",
desc: "蜀道棧道險峻，毒蟾在石縫間埋伏。往西回峨嵋藏經閣，往北是蜀北山道，往東是蜀北群山，往南是唐家堡外鎮。",
exits: { west: "emei_library", north: "shu_north", east: "shu_mountains", south: "tang_town" }, npcs: [], foes: ["poison_toad", "snake"],
},
shu_north: {
id: "shu_north", name: "蜀北山道", region: "蜀地",
desc: "蜀北山道竹林夾道，往北是華山練劍坪，往東是青蘆湖東岸，往南是蜀道棧道。",
exits: { south: "shu_path", north: "huashan_training", east: "lake_east" }, npcs: [], foes: ["poison_toad", "wolf"],
},
lake_east: {
id: "lake_east", name: "青蘆湖東岸", region: "青蘆湖",
desc: "青蘆湖東岸漁火點點，水匪偶爾在此出沒。往北是洛水西岸，往西是蜀北山道，往南是蜀北群山。",
exits: { west: "shu_north", south: "shu_mountains", north: "luoshui_west" }, npcs: [], foes: ["water_bandit", "snake"],
},
shu_mountains: {
id: "shu_mountains", name: "蜀北群山", region: "蜀地",
desc: "蜀北群山雲霧繚繞，唐門刺客偶爾在此試探來人。往北是湖東岸，往西是蜀道棧道，往南是唐門演武場。",
exits: { north: "lake_east", west: "shu_path", south: "tangmen_training" }, npcs: [], foes: ["tang_assassin", "poison_toad"],
},
tang_town: {
id: "tang_town", name: "唐家堡外鎮", region: "蜀地", rest: true,
desc: "唐家堡外的鎮子，藥商與暗器匠在此落腳，鎮上人說話都壓低聲音——唐門的地盤，規矩多。往北是蜀道棧道，往南是蜀地竹海。",
exits: { north: "shu_path", south: "tang_bamboo" }, npcs: ["藥商", "暗器匠", "客棧掌櫃"], foes: [], safe: true,
},
tang_bamboo: {
id: "tang_bamboo", name: "蜀地竹海", region: "蜀地",
desc: "蜀地竹海無邊無際，毒蟾與毒蜘蛛出沒，藥田藏在竹林深處。往北回外鎮，往東即是唐門唐家堡，往南是蜀南藥田。",
exits: { north: "tang_town", east: "tangmen_hall", south: "yaotian" }, npcs: [], foes: ["poison_toad", "spider"],
},
yaotian: {
id: "yaotian", name: "蜀南藥田", region: "蜀地",
desc: "蜀南藥田藥香撲鼻，唐門藥農在此照料毒草與藥草。往北是蜀地竹海，往西是蜀地官道，往東是唐門外院。",
exits: { west: "shu_road", north: "tang_bamboo", east: "tangmen_outer" }, npcs: ["唐門藥農"], foes: [], safe: true,
},
shu_road: {
id: "shu_road", name: "蜀地官道", region: "蜀地",
desc: "官道連著青蘆鎮與蜀地，商隊往來不絕，山賊偶爾在此劫道。往西回青蘆鎮，往東是蜀南藥田。",
exits: { west: "qinglu_town", east: "yaotian" }, npcs: [], foes: ["bandit", "dog"],
},
tangmen_hall: {
id: "tangmen_hall", name: "唐門·唐家堡", region: "唐門", sectId: "tangmen",
desc: "唐家堡機關重重，暗器試煉場寒光閃爍。接引弟子唐小刀在堡門迎客，外門教頭唐鐵手在演武場領弟子練暗器，傳功長老唐毒翁與門主唐無影在堡內。執事弟子唐靈管任務，藏經閣執事唐書管秘笈兌換。想拜入唐門，向接引弟子申請——先從外門弟子做起。",
exits: { west: "tang_bamboo", north: "tangmen_training", south: "tangmen_outer", east: "tangmen_library" }, npcs: ["接引弟子唐小刀", "外門教頭唐鐵手", "傳功長老唐毒翁", "唐無影", "執事弟子唐靈", "藏經閣執事唐書"], foes: [], safe: true,
},
tangmen_outer: {
id: "tangmen_outer", name: "唐門·外院", region: "唐門",
desc: "唐門外院藥香與毒氣交雜，外門弟子在此分揀藥材、打磨暗器，伙房供應熱食。往北回唐家堡，往西是蜀南藥田，往東是後山毒谷。",
exits: { west: "yaotian", north: "tangmen_hall", east: "tangmen_back" }, npcs: ["外院管事唐靈", "伙房老媽子"], foes: [], safe: true,
},
tangmen_training: {
id: "tangmen_training", name: "唐門·演武場", region: "唐門",
desc: "唐門演武場立著一排靶子與木人樁，唐鐵手教頭領弟子練暗器手法。往北是蜀北群山。",
exits: { north: "shu_mountains", south: "tangmen_hall" }, npcs: ["外門教頭唐鐵手"], foes: ["dummy"], safe: true,
},
tangmen_library: {
id: "tangmen_library", name: "唐門·藏經閣", region: "唐門", librarySect: "tangmen",
desc: "唐門藏經閣機關暗藏，唐書執事在此守閣。閣分三層，依階級開放；毒經與暗器典籍都在此收藏。",
exits: { west: "tangmen_hall", south: "tangmen_back" }, npcs: ["藏經閣執事唐書"], foes: [], safe: true,
},
tangmen_back: {
id: "tangmen_back", name: "唐門後山·毒谷", region: "唐門",
desc: "毒谷中五毒俱全，毒蟾與唐門刺客在此試煉。谷口陡峭，身法太差容易失足；唐門弟子進出自家後山不受阻。",
exits: { north: "tangmen_library", west: "tangmen_outer" }, npcs: [], foes: ["poison_toad", "tang_assassin"],
},
dong_road: {
id: "dong_road", name: "東行官道", region: "洛水",
desc: "官道向東延伸，洛水在遠處泛著波光。往西回華山藏經閣，往東是洛水渡口，往南是洛水西岸，往北是擂鼓山林。",
exits: { west: "huashan_library", east: "luoshui_ferry", south: "luoshui_west", north: "leigu_forest" }, npcs: [], foes: ["bandit", "wolf"],
},
luoshui_west: {
id: "luoshui_west", name: "洛水西岸", region: "洛水",
desc: "洛水西岸蘆葦搖曳，水匪偶爾在此出沒。往北是東行官道，往東是漁村，往南是青蘆湖東岸。",
exits: { north: "dong_road", east: "fish_village", south: "lake_east" }, npcs: [], foes: ["water_bandit", "dog"],
},
luoshui_ferry: {
id: "luoshui_ferry", name: "洛水渡口", region: "洛水", rest: true,
desc: "洛水渡口舟楫往來，鏢頭與擺棋老人在此落腳。往西是東行官道，往北上擂鼓山，往南是漁村。",
exits: { west: "dong_road", south: "fish_village", north: "leigu_path" }, npcs: ["鏢頭", "擺棋老人", "擺渡人"], foes: [], safe: true,
},
fish_village: {
id: "fish_village", name: "洛水漁村", region: "洛水",
desc: "洛水邊的漁村，漁婦曬網、孩童戲水。往北回渡口，往西是洛水西岸。",
exits: { west: "luoshui_west", north: "luoshui_ferry" }, npcs: ["漁婦"], foes: [], safe: true,
},
leigu_forest: {
id: "leigu_forest", name: "擂鼓山林", region: "擂鼓山",
desc: "擂鼓山林松濤如鼓，山猿在林間跳躍。往東是擂鼓山道，往南是東行官道，往北是逍遙松林。",
exits: { south: "dong_road", east: "leigu_path", north: "xiaoyao_pine" }, npcs: [], foes: ["ape", "wolf"],
},
leigu_path: {
id: "leigu_path", name: "擂鼓山道", region: "擂鼓山",
desc: "山道盤旋而上，松濤如鼓聲陣陣。山猿與江湖浪人出沒，往北是珍瓏棋坪，往南回洛水渡口，往西是擂鼓山林。",
exits: { west: "leigu_forest", south: "luoshui_ferry", north: "chess_ping" }, npcs: [], foes: ["ape", "swordsman"],
},
xiaoyao_pine: {
id: "xiaoyao_pine", name: "逍遙松林", region: "擂鼓山",
desc: "松林清幽，棋子落盤的聲音若隱若現。往東是珍瓏棋坪，往北是逍遙演武場，往南是擂鼓山林。",
exits: { south: "leigu_forest", east: "chess_ping", north: "xiaoyao_training" }, npcs: [], foes: ["ape", "snake"],
},
chess_ping: {
id: "chess_ping", name: "珍瓏棋坪", region: "擂鼓山",
desc: "石坪上刻著一局珍瓏棋局，黑白子縱橫交錯，數十年無人能解。擺棋老人說，解棋之人，便是逍遙派要等的人。往北即是逍遙谷，往南回擂鼓山道，往西是逍遙松林。",
exits: { west: "xiaoyao_pine", south: "leigu_path", north: "xiaoyao_hall" }, npcs: ["擺棋老人"], foes: [], safe: true,
},
xiaoyao_hall: {
id: "xiaoyao_hall", name: "逍遙派·逍遙谷", region: "逍遙谷", sectId: "xiaoyao",
desc: "逍遙谷清幽如仙境，琴棋書畫俱全。接引弟子薛慕華在谷口迎客，外門教頭康廣陵在演武場領弟子練掌，傳功長老與掌門蘇星河在谷內。執事弟子苟讀管任務，藏經閣執事吳領軍管秘笈兌換。逍遙派收徒重悟性與緣分——解開珍瓏棋局、悟性足夠，才能申請拜入，從外門弟子做起。",
exits: { south: "chess_ping", east: "xiaoyao_outer", west: "xiaoyao_training", north: "xiaoyao_library" }, npcs: ["接引弟子薛慕華", "外門教頭康廣陵", "蘇星河", "執事弟子苟讀", "藏經閣執事吳領軍"], foes: [], safe: true,
},
xiaoyao_outer: {
id: "xiaoyao_outer", name: "逍遙派·外院", region: "逍遙谷",
desc: "逍遙外院琴聲悠揚，外門弟子在此種花、煎茶、抄譜，伙房供應素齋清茶。往西回逍遙谷，往北是後山雲台。",
exits: { west: "xiaoyao_hall", north: "xiaoyao_back" }, npcs: ["外院管事苟讀", "齋堂弟子"], foes: [], safe: true,
},
xiaoyao_training: {
id: "xiaoyao_training", name: "逍遙派·演武場", region: "逍遙谷",
desc: "逍遙演武場松風陣陣，康廣陵教頭領弟子練逍遙掌，木人樁立在場邊。往南是逍遙松林。",
exits: { south: "xiaoyao_pine", east: "xiaoyao_hall" }, npcs: ["外門教頭康廣陵"], foes: ["dummy"], safe: true,
},
xiaoyao_library: {
id: "xiaoyao_library", name: "逍遙派·藏經閣", region: "逍遙谷", librarySect: "xiaoyao",
desc: "逍遙藏經閣琴棋書畫與武學典籍並列，吳領軍執事在此守閣。閣分三層，依階級開放。",
exits: { south: "xiaoyao_hall", east: "xiaoyao_back" }, npcs: ["藏經閣執事吳領軍"], foes: [], safe: true,
},
xiaoyao_back: {
id: "xiaoyao_back", name: "逍遙後山·雲台", region: "逍遙谷",
desc: "雲台高懸雲海之上，山猿與江湖浪人偶爾在此試劍。台階陡峭，身法太差容易失足；逍遙弟子進出自家後山不受阻。",
exits: { south: "xiaoyao_outer", west: "xiaoyao_library" }, npcs: [], foes: ["ape", "swordsman"],
},
};

/* 地圖座標：x 向東、y 向北。相鄰格子即出口方向。 */
const ROOM_POS: Record<string, { x: number; y: number; short: string }> = {
inn: { x: 0, y: 1, short: "客棧" },
street: { x: 1, y: 1, short: "街道" },
wuguan: { x: 1, y: 2, short: "武館" },
academy: { x: 2, y: 2, short: "書院" },
pharmacy: { x: 2, y: 1, short: "藥鋪" },
gate: { x: 1, y: 0, short: "鎮口" },
road: { x: 1, y: -1, short: "山道" },
camp: { x: 2, y: -1, short: "山寨" },
bamboo: { x: 1, y: -2, short: "竹林" },
shaolin_road: { x: -1, y: 1, short: "嵩山道" },
shaolin_hall: { x: -2, y: 1, short: "少林寺" },
wudang_road: { x: 1, y: 3, short: "武當道" },
wudang_hall: { x: 1, y: 4, short: "武當派" },
huashan_road: { x: 3, y: 1, short: "華山道" },
huashan_hall: { x: 4, y: 1, short: "華山派" },
emei_road: { x: 2, y: -2, short: "峨嵋道" },
emei_hall: { x: 3, y: -2, short: "峨嵋派" },
westlane: { x: 0, y: 0, short: "西巷口" },
gaibang_path: { x: 0, y: -1, short: "破廟徑" },
gaibang_hall: { x: 0, y: -2, short: "丐幫" },
huashan_cliff: { x: 4, y: 2, short: "絕壁" },
siguoya: { x: 4, y: 3, short: "思過崖" },
deep_valley: { x: 1, y: -3, short: "幽谷" },
market: { x: 0, y: 2, short: "市集" },
blacksmith: { x: 2, y: 0, short: "鐵匠鋪" },
abandoned_station: { x: 3, y: 0, short: "驛站" },
songshan_foot: { x: -1, y: 0, short: "嵩山腳" },
songshan_back: { x: -2, y: 0, short: "嵩山後" },
wudang_back: { x: 1, y: 5, short: "武當後" },
forest: { x: 0, y: -3, short: "密林" },
riverbank: { x: 2, y: -3, short: "溪畔" },
shaolin_outer: { x: -2, y: 2, short: "少林外院" },
wudang_outer: { x: 2, y: 4, short: "武當外院" },
huashan_outer: { x: 4, y: 0, short: "華山外院" },
emei_outer: { x: 3, y: -3, short: "峨嵋外院" },
gaibang_outer: { x: -1, y: -2, short: "丐幫外院" },
shaolin_library: { x: -2, y: 3, short: "少林藏經" },
shaolin_training: { x: -3, y: 2, short: "少林演武" },
wudang_library: { x: 0, y: 4, short: "武當藏經" },
wudang_training: { x: 2, y: 5, short: "武當劍坪" },
huashan_library: { x: 5, y: 1, short: "華山藏經" },
huashan_training: { x: 5, y: 0, short: "華山劍坪" },
emei_library: { x: 4, y: -2, short: "峨嵋藏經" },
emei_training: { x: 4, y: -3, short: "峨嵋演武" },
emei_back: { x: 3, y: -4, short: "峨嵋後山" },
gaibang_library: { x: -1, y: -3, short: "丐幫庫房" },
gaibang_training: { x: -2, y: -2, short: "丐幫演武" },
gaibang_back: { x: -1, y: -4, short: "破廟後林" },
songshan_west: { x: -3, y: 0, short: "嵩山西麓" },
west_road1: { x: -4, y: 0, short: "西行官道" },
tea_shed: { x: -4, y: 1, short: "茶棚" },
hansong_yi: { x: -5, y: 0, short: "寒松驛" },
snow_edge: { x: -5, y: 1, short: "雪原邊緣" },
xueshan_foot: { x: -5, y: 2, short: "雪山腳" },
xueshan_path: { x: -5, y: 3, short: "雪山棧道" },
xueshan_hall: { x: -5, y: 4, short: "雪山派" },
xueshan_outer: { x: -6, y: 4, short: "雪山外院" },
xueshan_training: { x: -4, y: 4, short: "雪山演武" },
xueshan_library: { x: -5, y: 5, short: "雪山藏經" },
xueshan_back: { x: -6, y: 5, short: "雪山後山" },
desert_edge: { x: -6, y: 0, short: "荒漠邊緣" },
huangsha_yi: { x: -7, y: 0, short: "黃沙驛" },
dune: { x: -6, y: -1, short: "沙丘" },
oasis: { x: -7, y: -1, short: "綠洲" },
desert_tomb: { x: -8, y: -1, short: "古墓口" },
shilin: { x: -8, y: 0, short: "瀚海石林" },
ming_path: { x: -8, y: 1, short: "光明頂道" },
mingjiao_hall: { x: -8, y: 2, short: "明教" },
mingjiao_outer: { x: -9, y: 2, short: "明教外院" },
mingjiao_training: { x: -7, y: 2, short: "明教演武" },
mingjiao_library: { x: -8, y: 3, short: "明教藏經" },
mingjiao_back: { x: -9, y: 3, short: "明教後山" },
zhongnan_road: { x: 0, y: -4, short: "終南道口" },
nan_road: { x: 1, y: -4, short: "南行官道" },
lake_path: { x: 2, y: -4, short: "湖濱小徑" },
zhongnan_town: { x: 0, y: -5, short: "終南小鎮" },
gumu_pine: { x: -1, y: -5, short: "古墓松林" },
zhongnan_forest: { x: -2, y: -5, short: "終南深林" },
zhongnan_cliff: { x: 1, y: -5, short: "終南峭壁" },
sword_wall: { x: 1, y: -6, short: "劍痕石壁" },
lakeshore: { x: 2, y: -5, short: "青蘆湖畔" },
qinglu_town: { x: 3, y: -5, short: "青蘆鎮" },
reed_marsh: { x: 2, y: -6, short: "蘆葦蕩" },
lake_island: { x: 3, y: -6, short: "湖心島" },
gumu_hall: { x: -1, y: -6, short: "古墓派" },
gumu_outer: { x: -2, y: -6, short: "古墓外院" },
gumu_training: { x: 0, y: -6, short: "古墓演武" },
gumu_library: { x: -1, y: -7, short: "古墓藏經" },
gumu_back: { x: -2, y: -7, short: "古墓後山" },
shu_path: { x: 5, y: -2, short: "蜀道棧道" },
shu_north: { x: 5, y: -1, short: "蜀北山道" },
lake_east: { x: 6, y: -1, short: "湖東岸" },
shu_mountains: { x: 6, y: -2, short: "蜀北群山" },
tang_town: { x: 5, y: -3, short: "唐家堡鎮" },
tang_bamboo: { x: 5, y: -4, short: "蜀地竹海" },
yaotian: { x: 5, y: -5, short: "蜀南藥田" },
shu_road: { x: 4, y: -5, short: "蜀地官道" },
tangmen_hall: { x: 6, y: -4, short: "唐門" },
tangmen_outer: { x: 6, y: -5, short: "唐門外院" },
tangmen_training: { x: 6, y: -3, short: "唐門演武" },
tangmen_library: { x: 7, y: -4, short: "唐門藏經" },
tangmen_back: { x: 7, y: -5, short: "唐門後山" },
dong_road: { x: 6, y: 1, short: "東行官道" },
luoshui_west: { x: 6, y: 0, short: "洛水西岸" },
luoshui_ferry: { x: 7, y: 1, short: "洛水渡口" },
fish_village: { x: 7, y: 0, short: "漁村" },
leigu_forest: { x: 6, y: 2, short: "擂鼓山林" },
leigu_path: { x: 7, y: 2, short: "擂鼓山道" },
xiaoyao_pine: { x: 6, y: 3, short: "逍遙松林" },
chess_ping: { x: 7, y: 3, short: "珍瓏棋坪" },
xiaoyao_hall: { x: 7, y: 4, short: "逍遙派" },
xiaoyao_outer: { x: 8, y: 4, short: "逍遙外院" },
xiaoyao_training: { x: 6, y: 4, short: "逍遙演武" },
xiaoyao_library: { x: 7, y: 5, short: "逍遙藏經" },
xiaoyao_back: { x: 8, y: 5, short: "逍遙後山" },
};

/* 懸崖險地門檻：只用於更高級地圖與險地，進入需基礎身法達指定等級，
   或身法欄位裝備門派輕功達指定階級。門派山門、外院、學藝與任務主線
   永遠不受門檻阻擋；本門弟子進出自家後山也不受阻；回程不受阻。 */
const ROOM_GATES: Record<string, { footwork: number; qinggongTier: number; desc: string; sectPass?: SectId }> = {
deep_valley: { footwork: 15, qinggongTier: 1, desc: "谷口陡峭濕滑，" },
huashan_cliff: { footwork: 30, qinggongTier: 1, desc: "絕壁如削、棧道險峻，", sectPass: "huashan" },
siguoya: { footwork: 60, qinggongTier: 2, desc: "崖壁近乎垂直，唯有絕頂身法能攀，" },
songshan_back: { footwork: 20, qinggongTier: 1, desc: "後山林子陡峭濕滑，", sectPass: "shaolin" },
wudang_back: { footwork: 35, qinggongTier: 1, desc: "後山雲霧深鎖、石階陡峭，", sectPass: "wudang" },
emei_back: { footwork: 30, qinggongTier: 1, desc: "後山藥草遍地、山勢陡峭，", sectPass: "emei" },
gaibang_back: { footwork: 25, qinggongTier: 1, desc: "後林陡峭濕滑，", sectPass: "gaibang" },
xueshan_back: { footwork: 40, qinggongTier: 1, desc: "雪崖陡峭、寒風刺骨，", sectPass: "xueshan" },
mingjiao_back: { footwork: 40, qinggongTier: 1, desc: "聖火崖陡峭，", sectPass: "mingjiao" },
gumu_back: { footwork: 40, qinggongTier: 1, desc: "玉蜂谷口陡峭，", sectPass: "gumu" },
tangmen_back: { footwork: 40, qinggongTier: 1, desc: "毒谷口陡峭、毒霧瀰漫，", sectPass: "tangmen" },
xiaoyao_back: { footwork: 45, qinggongTier: 2, desc: "雲台台階陡峭、雲霧深鎖，", sectPass: "xiaoyao" },
desert_tomb: { footwork: 40, qinggongTier: 1, desc: "古墓口陡峭、墓土鬆動，" },
lake_island: { footwork: 45, qinggongTier: 2, desc: "湖心小島孤懸湖中，唯有絕頂身法能踏水登島，" },
};
function gatePassable(g: GameState, roomId: string): boolean {
const gate = ROOM_GATES[roomId];
if (!gate) return true;
if (gate.sectPass && g.sect === gate.sectPass) return true;
return (g.skillLevels.footwork ?? 1) >= gate.footwork ||
equippedQinggongTier(g, currentSect(g)) >= gate.qinggongTier;
}

/* 野外地圖：進入或在此擊殺怪物時，有機率發現洞穴／地道（見隨機洞穴）。
   鎮上與門派內部不會觸發。 */
const WILD_ROOMS = new Set([
"road", "bamboo", "camp", "shaolin_road", "wudang_road", "huashan_road",
"emei_road", "gaibang_path", "huashan_cliff", "siguoya", "deep_valley",
"abandoned_station", "songshan_foot", "songshan_back", "wudang_back",
"forest", "riverbank", "emei_back", "gaibang_back",
"songshan_west", "west_road1", "snow_edge", "xueshan_foot", "xueshan_path", "xueshan_back",
"desert_edge", "dune", "desert_tomb", "shilin", "ming_path", "mingjiao_back",
"zhongnan_road", "nan_road", "lake_path", "gumu_pine", "zhongnan_forest", "zhongnan_cliff",
"sword_wall", "lakeshore", "reed_marsh", "lake_island", "gumu_back",
"shu_path", "shu_north", "lake_east", "shu_mountains", "tang_bamboo", "shu_road", "tangmen_back",
"dong_road", "luoshui_west", "leigu_forest", "leigu_path", "xiaoyao_pine", "xiaoyao_back",
]);

function dirBetween(fromId: string, toId: string): Dir | null {
const from = ROOMS[fromId];
if (!from) return null;
const entry = (Object.entries(from.exits) as [Dir, string][]).find(([, id]) => id === toId);
return entry ? entry[0] : null;
}

/* BFS 算出從目前位置到某房間的最短步數 */
function stepsTo(fromId: string, toId: string): number | null {
if (fromId === toId) return 0;
const seen = new Set([fromId]);
let frontier = [fromId];
for (let step = 1; step <= 80; step++) {
const next: string[] = [];
for (const id of frontier) {
for (const dest of Object.values(ROOMS[id]?.exits ?? {})) {
if (!dest || seen.has(dest)) continue;
if (dest === toId) return step;
seen.add(dest);
next.push(dest);
}
}
if (!next.length) return null;
frontier = next;
}
return null;
}

/* BFS 算出自動尋路的方向序列（世界地圖點遠處前往） */
function pathDirs(fromId: string, toId: string): Dir[] | null {
if (fromId === toId) return [];
const prev = new Map<string, { from: string; dir: Dir }>();
const seen = new Set([fromId]);
let frontier = [fromId];
while (frontier.length) {
const next: string[] = [];
for (const id of frontier) {
for (const [dir, dest] of Object.entries(ROOMS[id]?.exits ?? {}) as [Dir, string][]) {
if (!dest || seen.has(dest)) continue;
seen.add(dest);
prev.set(dest, { from: id, dir });
if (dest === toId) {
const dirs: Dir[] = [];
let cur = dest;
while (cur !== fromId) {
const step = prev.get(cur);
if (!step) return null;
dirs.unshift(step.dir);
cur = step.from;
}
return dirs;
}
next.push(dest);
}
}
frontier = next;
}
return null;
}
function roomNameOf(id: string): string {
return ROOMS[id]?.name ?? id;
}
/* 區域歸屬：新房間自帶 region，舊房間依位置歸類（世界地圖分區與霧化用） */
const OLD_ROOM_REGION: Record<string, string> = {
shaolin_road: "嵩山", shaolin_hall: "嵩山", shaolin_outer: "嵩山", songshan_foot: "嵩山", songshan_back: "嵩山",
wudang_road: "武當山", wudang_hall: "武當山", wudang_outer: "武當山", wudang_back: "武當山",
huashan_road: "華山", huashan_hall: "華山", huashan_outer: "華山", huashan_cliff: "華山", siguoya: "華山",
emei_road: "峨嵋山", emei_hall: "峨嵋山", emei_outer: "峨嵋山",
gaibang_path: "丐幫分舵", gaibang_hall: "丐幫分舵", gaibang_outer: "丐幫分舵",
road: "青石鎮周邊", bamboo: "青石鎮周邊", camp: "青石鎮周邊", deep_valley: "青石鎮周邊", forest: "青石鎮周邊", riverbank: "青石鎮周邊",
};
function roomRegion(room: Room): string {
return room.region ?? OLD_ROOM_REGION[room.id] ?? "青石鎮";
}
const REGION_ORDER = ["青石鎮", "青石鎮周邊", "嵩山", "武當山", "華山", "峨嵋山", "丐幫分舵", "西行官道", "雪山", "荒漠", "光明頂", "終南山", "古墓", "青蘆湖", "蜀地", "唐門", "洛水", "擂鼓山", "逍遙谷"];
/* ============ 劇情任務（原創江湖故事：多段、抉擇分支、NPC 對話隨進度變化） ============ */
interface StoryReward {
silver?: number;
items?: Record<string, number>;
contribution?: number;
manualId?: string; // 秘笈線索（贈一本可研讀的秘笈）
blueprintId?: string; // 圖紙（進背包研讀後永久學會）
flag?: string;
innerCapBonus?: number; // 奇遇：內力上限永久小幅提升（以武入道伏筆）
}
interface StoryStage {
objective: string;
kind: "talk" | "goto" | "hunt" | "collect" | "choice";
room?: string; // 目標房間（talk/goto/collect/choice 在此進行）
foe?: string; // hunt 目標怪物
need?: number;
item?: string; // collect 交付物品
lines: string[]; // 抵達/推進時的敘述與 NPC 對話（隨進度變化）
choice?: { prompt: string; options: { label: string; lines: string[]; reward?: StoryReward; requireWit?: number; failLines?: string[]; retry?: boolean }[] };
reward?: StoryReward;
}
interface StoryDef {
id: string;
title: string;
giverRoom: string;
giver: string;
region: string;
intro: string[];
stages: StoryStage[];
}
const STORIES: StoryDef[] = [
{
id: "snow_blade", title: "雪夜尋刀", giverRoom: "hansong_yi", giver: "老鏢師", region: "雪山",
intro: [
"寒松驛老鏢師捻著花白鬍子，壓低聲音：「小俠，我走鏢三十年，十年前在雪原丟了一口寶刀——那是我師父傳下來的。近來雪狼傷人，我懷疑刀還埋在雪狼出沒處。」",
"「你若願意，先去雪原邊緣替我驅一驅雪狼，看看有沒有刀的蹤跡。事成之後，老朽自有重謝。」",
],
stages: [
{ objective: "到雪原邊緣擊敗 3 隻雪狼，尋找寶刀蹤跡", kind: "hunt", room: "snow_edge", foe: "snow_wolf", need: 3,
lines: ["雪狼群散去後，你在雪地裡發現半截斷鞘與凌亂腳印——腳印一路往雪山腳下去。看來刀早被人拾走了。"] },
{ objective: "到雪山派凌霄殿向白寒松打聽寶刀下落", kind: "talk", room: "xueshan_hall",
lines: [
"白寒松聽完來意，沉默良久：「那口刀……十年前雪夜，有人抱著刀死在山門外，刀上刻著『寒江』二字。本派將他葬在雪崖，刀供在祠堂。」",
"「近來有雪山刀客自稱寒江雪，在雪原劫道，用的正是同名刀法。他是死者的師弟，一直以為本派害了他師兄。冤有頭、債有主——你若能解開這段恩怨，刀便物歸原主。」",
] },
{ objective: "抉擇：如何了結寒江雪的恩怨", kind: "choice", room: "xueshan_path",
lines: ["雪山山道上，寒江雪持刀而立，雪花落在刀鋒上：「雪山派的人？來得好！我師兄的命，今天要討回來！」"],
choice: { prompt: "寒江雪刀已出鞘。你如何應對？", options: [
{ label: "先講清真相：你師兄是凍斃山門，雪山派收葬了他", lines: ["你高聲喊出斷鞘與葬處的細節。寒江雪刀勢一滯，眼眶發紅：「師兄……你真的是凍死的？」他收刀抱拳：「我錯怪雪山派十年。這口刀，請替我還給老鏢師，就說寒江雪對不住他。」"], reward: { silver: 60 } },
{ label: "拔刀迎戰，以武服人", lines: ["你與寒江雪在雪地中交手數十招，終於將他逼退。他喘著氣道：「好刀法……你若真是雪山派的人，今日便不會留手。是我錯了。」他解下佩刀，雙手奉上。"], reward: { silver: 30 } },
] } },
{ objective: "回寒松驛把寶刀交還老鏢師", kind: "talk", room: "hansong_yi",
lines: [
"老鏢師接過寶刀，老淚縱橫：「寒江刀……師父的刀回來了。」他從懷中摸出一卷刀譜殘頁：「這是我師父的刀法心得，我老了，用不上了。江湖路遠，你拿著吧。」",
"雪夜恩怨，至此了結。寒江雪後來拜入雪山派守墓，成了雪原上一段佳話。",
],
reward: { silver: 150, manualId: "xs1", items: { snow_lotus: 1 } } },
],
},
{
id: "jade_bee_pact", title: "寒玉之約", giverRoom: "zhongnan_town", giver: "採藥女", region: "古墓",
intro: [
"終南山麓採藥女背著藥簍，神色焦急：「少俠，我阿娘中了玉蜂毒，鎮上郎中說只有古墓派的玉蜂蜜能解。可古墓派不收外客，我連山門都進不去……」",
"「你若肯幫忙，先去古墓外松林看看玉蜂的蹤跡。聽說玉蜂不傷無心之人，你千萬小心。」",
],
stages: [
{ objective: "到古墓外松林擊敗 3 隻玉蜂，取得玉蜂蜜", kind: "hunt", room: "gumu_pine", foe: "jade_bee", need: 3,
lines: ["玉蜂群散去，你採到一小罐玉蜂蜜。松林深處傳來少女清冷的聲音：「何人傷我古墓玉蜂？」"] },
{ objective: "抉擇：如何向古墓派弟子解釋", kind: "choice", room: "gumu_pine",
lines: ["白衣少女立於松梢，劍光如水：「說，你為何傷我玉蜂？」"],
choice: { prompt: "古墓派弟子劍尖指向你。你如何應對？", options: [
{ label: "如實相告：為救中毒的採藥女之母", lines: ["你捧出玉蜂蜜，說明來意。少女收劍，輕嘆：「古墓規矩雖嚴，卻不忍見死不救。蜂蜜你拿去，再替我帶一句話：玉蜂毒須以蜂蜜調溫水服下，不可貪多。」"], reward: { items: { jade_honey: 2 } } },
{ label: "轉身就走，先救人要緊", lines: ["你施展輕功退入林中，身後劍氣如影隨形，終究被你甩開。只是古墓派這筆帳，怕是記下了。"], reward: { silver: 20 } },
] } },
{ objective: "回終南山麓小鎮，把玉蜂蜜交給採藥女", kind: "talk", room: "zhongnan_town",
lines: [
"採藥女接過玉蜂蜜，跪下便拜：「少俠大恩，我阿娘有救了！」她從藥簍底摸出一張藥方：「這是我家祖傳的解毒丹方，送給你，望你行走江湖，少受毒傷之苦。」",
"數日後，古墓派差人送來一籃鮮果，附言：寒玉之約，古墓記下了。",
],
reward: { silver: 100, blueprintId: "r_honey_antidote", items: { antidote: 2 } } },
],
},
{
id: "tang_poison_mist", title: "蜀道毒霧", giverRoom: "tang_town", giver: "藥商", region: "唐門",
intro: [
"唐家堡外鎮藥商愁眉苦臉：「少俠，蜀地竹海近來毒霧瀰漫，毒蟾傷了好幾個採藥人。唐門弟子不管外鎮死活，我這藥鋪都快開不下去了。」",
"「你若肯先去竹海清一清毒蟾，我再備厚禮，陪你上唐門討個說法。」",
],
stages: [
{ objective: "到蜀地竹海擊敗 3 隻毒蟾", kind: "hunt", room: "tang_bamboo", foe: "poison_toad", need: 3,
lines: ["毒蟾散去，竹海毒霧卻未散盡——霧氣是從唐門方向飄來的，像是有人在試毒。"] },
{ objective: "到唐門唐家堡向唐無影討說法", kind: "talk", room: "tangmen_hall",
lines: [
"唐無影把玩著一枚毒針，似笑非笑：「試毒？唐門試毒，何須向外人交代。」他話鋒一轉：「不過，近來有叛門弟子在蜀北群山以唐門名義行刺，毒霧多半是他弄的。」",
"「你若能替唐門清理門戶，唐門欠你一個人情。記住——他的暗器淬了三種毒，別硬接。」",
] },
{ objective: "抉擇：對付唐門刺客的法子", kind: "choice", room: "tangmen_hall",
lines: ["唐毒翁在一旁陰惻惻地說：「小娃娃，老夫這裡有兩條路給你選。」"],
choice: { prompt: "唐毒翁提出兩個法子，你選哪個？", options: [
{ label: "以毒攻毒：服下避毒丹，正面迎戰", lines: ["你服下避毒丹，只覺百毒不侵，膽氣頓壯。唐毒翁點頭：「有膽識。去吧。」"], reward: { items: { antidote: 3 } } },
{ label: "先解毒霧：學唐門解毒手法，救外鎮百姓", lines: ["你跟著唐毒翁學了半日解毒手法，回到外鎮替中毒百姓一一解毒。百姓感念，藥商更是感激涕零。"], reward: { silver: 80, items: { antidote: 1 } } },
] } },
{ objective: "到蜀北群山擊敗 2 名唐門刺客", kind: "hunt", room: "shu_mountains", foe: "tang_assassin", need: 2,
lines: ["刺客倒地，袖中掉出一枚唐門叛門令牌。蜀道毒霧，漸漸散了。"] },
{ objective: "回唐家堡外鎮向藥商交差", kind: "talk", room: "tang_town",
lines: [
"藥商聽聞毒霧已散，長揖到地：「少俠救了整座外鎮！」他捧出一張淬毒暗器的圖紙：「這是唐門流出來的圖紙，我留著無用，送給少俠防身。」",
"唐門也差人送來解毒丹一盒，附言：唐門人情，記下了。",
],
reward: { silver: 160, blueprintId: "r_poison_dart", items: { antidote: 2, tang_poison: 2 } } },
],
},
{
id: "ming_fire", title: "光明頂烽火", giverRoom: "huangsha_yi", giver: "退伍老兵", region: "明教",
intro: [
"黃沙驛退伍老兵望著西邊，喃喃道：「光明頂的烽火，又點起來了。馬賊劫了三支商隊，明教的人說要替天行道，可老朽聽說，劫道的正是明教的叛徒。」",
"「少俠，你先去荒漠邊緣探探馬賊的虛實。若真是叛徒作祟，還請上光明頂報個信。」",
],
stages: [
{ objective: "到荒漠邊緣擊敗 3 名馬賊", kind: "hunt", room: "desert_edge", foe: "desert_bandit", need: 3,
lines: ["馬賊潰散，你從一名馬賊身上搜出明教聖火令的仿製品——果然有人冒充明教劫道。"] },
{ objective: "上光明頂向謝遜風報信", kind: "talk", room: "mingjiao_hall",
lines: [
"謝遜風拍案而起：「叛徒冒充聖教劫道，敗壞我明教名聲！」他盯著你：「少俠，光明頂山道已被叛徒把守。你可願與我明教弟子同上山道，清理門戶？」",
"「事成之後，聖火令碎片與明教的謝禮，一樣不少。」",
] },
{ objective: "抉擇：如何攻打光明頂山道", kind: "choice", room: "mingjiao_hall",
lines: ["韋青在一旁獻策：「山道險要，硬攻傷亡大；夜襲雖險，卻能出其不意。」"],
choice: { prompt: "攻打山道，你選哪種法子？", options: [
{ label: "正面強攻，揚明教威名", lines: ["你與明教弟子正面強攻山道，叛徒節節敗退。謝遜風大笑：「好！這才是江湖兒女！」"], reward: { silver: 60 } },
{ label: "夜襲山道，出其不意", lines: ["月黑風高，你摸上山道，叛徒措手不及，潰不成軍。韋青嘖嘖稱奇：「少俠好身手！」"], reward: { items: { potion: 2 } } },
] } },
{ objective: "到光明頂山道擊敗 2 名明教叛徒", kind: "hunt", room: "ming_path", foe: "ming_traitor", need: 2,
lines: ["叛徒頭目倒地，懷中掉出劫來的商隊貨單。光明頂烽火，終於熄了。"] },
{ objective: "回黃沙驛向老兵交差", kind: "talk", room: "huangsha_yi",
lines: [
"老兵聽完，長舒一口氣：「烽火熄了，商隊能走了。」他解下腰間酒壺：「老朽無以為報，這壺酒與盤纏，你收下。江湖路遠，保重。」",
"明教差人送來精鐵與謝禮，光明頂上，聖火重燃。",
],
reward: { silver: 180, items: { fine_iron: 2, fire_token_shard: 1 } } },
],
},
{
id: "xiaoyao_chess", title: "珍瓏棋局", giverRoom: "luoshui_ferry", giver: "擺棋老人", region: "逍遙",
intro: [
"洛水渡口擺棋老人面前一局殘棋，圍觀者無不搖頭。老人抬眼看你：「小友，擂鼓山上有座珍瓏棋坪，三十年無人能解。你若有緣，不妨一試。」",
"「不過上山道有山猿傷人，先替老朽清一清路。解棋之事，靠的是悟性，急不得。」",
],
stages: [
{ objective: "到擂鼓山道擊敗 2 隻山猿", kind: "hunt", room: "leigu_path", foe: "ape", need: 2,
lines: ["山猿散去，山道盡頭雲霧繚繞，一座棋坪若隱若現。"] },
{ objective: "到珍瓏棋坪解棋（需悟性達 16）", kind: "choice", room: "chess_ping",
lines: ["珍瓏棋坪上，黑白子交錯，殺機四伏。你凝神觀棋，只覺棋局之中藏著一套高深武學的運勁法門。"],
choice: { prompt: "珍瓏棋局，黑子大龍被困。你落子何處？", options: [
{ label: "置之死地而後生：自填一子，斷大龍生路", requireWit: 16,
failLines: ["你凝神良久，棋局變化如雲霧翻湧，始終差了一線。老人搖頭：「悟性未到，強求無益。回去多讀書、多歷練，再來吧。」（需要悟性 16，你還差一些）"],
lines: ["你拈起黑子，填入自家大龍的氣眼——置之死地而後生！棋局豁然開朗，黑子反殺白子大龍。雲霧散處，一位老者撫掌而出：「三十年了，終於有人解開珍瓏。逍遙派的門，為你開了。」"], reward: { flag: "xiaoyao_clue" } },
{ label: "穩紮穩打，先救大龍", retry: true, lines: ["你落子救龍，棋局卻越救越死。老人搖頭：「珍瓏之妙，在於捨得。再想想吧。」"] },
] } },
{ objective: "到逍遙谷拜見蘇星河", kind: "talk", room: "xiaoyao_hall",
lines: [
"蘇星河含笑相迎：「解開珍瓏者，便是與逍遙派有緣之人。谷中武學，你若悟性足夠，儘可來學。」",
"「逍遙派不收庸才，卻也不拒有緣人。記住今日棋局的道理：武學之道，亦在捨得之間。」",
],
reward: { silver: 120, items: { lingherb: 1 }, flag: "xiaoyao_clue" } },
],
},
{
id: "lake_bandits", title: "青蘆湖水匪", giverRoom: "qinglu_town", giver: "漁婦", region: "青蘆湖",
intro: [
"青蘆鎮漁婦抹著眼淚：「少俠，水匪把我家漁船扣了，還打傷我男人。官府不管，我們漁民沒活路了……」",
"「水匪在湖畔出沒，頭目藏在蘆葦蕩深處。你若肯幫忙，我們全鎮漁民都念你的好。」",
],
stages: [
{ objective: "到青蘆湖畔擊敗 3 名水匪", kind: "hunt", room: "lakeshore", foe: "water_bandit", need: 3,
lines: ["水匪潰散，撂下話：「有種到蘆葦蕩來，我們大頭目等著你！」"] },
{ objective: "到蘆葦蕩擊敗水匪大頭目", kind: "hunt", room: "reed_marsh", foe: "water_chief", need: 1,
lines: ["水匪大頭目被你擊敗，跪地求饒：「少俠饒命！我也是被逼落草的……」"] },
{ objective: "抉擇：如何處置水匪大頭目", kind: "choice", room: "reed_marsh",
lines: ["大頭目連連磕頭，蘆葦蕩外，漁民們正趕來。"],
choice: { prompt: "水匪大頭目跪地求饒。你如何處置？", options: [
{ label: "押送官府，依法處置", lines: ["你將大頭目綁了押送官府，漁民拍手稱快。官府賞銀，漁婦更是千恩萬謝。"], reward: { silver: 100 } },
{ label: "放他一條生路，令其改邪歸正", lines: ["你解開繩索：「再敢劫漁民，我必取你性命。」大頭目叩首而去，後來真在湖邊當了擺渡人，青蘆湖從此太平。"], reward: { items: { lake_pearl: 2 } } },
] } },
{ objective: "回青蘆鎮向漁婦交差", kind: "talk", room: "qinglu_town",
lines: [
"漁婦拉著你的手，塞給你一包湖珠與乾糧：「少俠，我們漁民沒什麼好東西，這些你收下。青蘆湖的魚，以後你隨便吃！」",
"湖面波光粼粼，漁歌互答，青蘆湖又恢復了往日的寧靜。",
],
reward: { silver: 140, items: { lake_pearl: 1, silk: 1 } } },
],
},
{
id: "luoshui_escort", title: "洛水鏢局", giverRoom: "luoshui_ferry", giver: "鏢頭", region: "洛水",
intro: [
"洛水渡口鏢頭抱拳道：「少俠，我鏢局接了一趟鏢，要送到下游漁村。可近來水匪猖獗，我人手不足，想請你同行護鏢。」",
"「鏢在人在，事成之後，鏢局自有重謝。」",
],
stages: [
{ objective: "護送鏢車到洛水漁村", kind: "goto", room: "fish_village",
lines: ["鏢車一路平安抵達漁村，鏢頭剛鬆一口氣，蘆葦叢中忽然殺出水匪！"] },
{ objective: "到洛水西岸擊敗 2 名劫鏢水匪", kind: "hunt", room: "luoshui_west", foe: "water_bandit", need: 2,
lines: ["水匪被擊退，鏢車完好無損。鏢頭擦著汗：「好險！少俠好身手！」"] },
{ objective: "抉擇：鏢箱裡是什麼？", kind: "choice", room: "luoshui_west",
lines: ["鏢頭神色古怪地看著鏢箱：「少俠，這趟鏢……其實是空箱。真正的鏢，早就走水路送到了。我們是誘餌。」"],
choice: { prompt: "原來你是誘餌。你如何反應？", options: [
{ label: "一笑置之：江湖規矩，我懂", lines: ["你哈哈一笑：「鏢局的規矩，我懂。誘餌當得值，水匪元氣大傷，洛水能太平一陣了。」鏢頭感激，額外加了賞銀。"], reward: { silver: 80 } },
{ label: "討個說法：下次提前知會", lines: ["你正色道：「護鏢可以，拿命當誘餌，總該先知會一聲。」鏢頭連連賠罪，奉上鏢局令牌：「日後洛水一帶，鏢局上下聽你差遣。」"], reward: { items: { fine_iron: 1 } } },
] } },
{ objective: "回洛水渡口向鏢頭交差", kind: "talk", room: "luoshui_ferry",
lines: [
"鏢頭奉上酬金，抱拳道：「少俠義氣，洛水鏢局記下了。日後走鏢江湖，少俠的名號就是金字招牌。」",
"洛水滔滔，鏢旗獵獵，江湖路又多了一段佳話。",
],
reward: { silver: 160, items: { potion: 1 } } },
],
},
{
id: "desert_caravan", title: "瀚海商隊", giverRoom: "huangsha_yi", giver: "商隊管事", region: "荒漠",
intro: [
"黃沙驛商隊管事焦急道：「少俠，商隊在荒漠遇上沙蠍群，駱駝驚散，水囊也破了。再不找到水，整支商隊都要渴死在瀚海。」",
"「你先替我們清一清沙蠍，再去綠洲取水。事成之後，商隊重謝。」",
],
stages: [
{ objective: "到黃沙驛南的沙丘擊敗 3 隻沙蠍", kind: "hunt", room: "dune", foe: "scorpion", need: 3,
lines: ["沙蠍群散去，商隊暫時安全。管事指著西邊：「綠洲在那邊，拜託你取水回來。」"] },
{ objective: "到荒漠綠洲取水", kind: "goto", room: "oasis",
lines: ["綠洲泉水清冽，守泉老人遞給你滿滿一囊水：「瀚海無情，人有情。拿去吧，救人要緊。」"] },
{ objective: "抉擇：回程路上遇見渴倒的馬賊", kind: "choice", room: "desert_edge",
lines: ["回程路上，一名馬賊渴倒在路邊，嘴唇乾裂，伸手討水。他正是先前劫道的同夥。"],
choice: { prompt: "渴倒的馬賊討水。你如何應對？", options: [
{ label: "分他一口水，救人一命", lines: ["你分給他一口水。馬賊喝完，羞愧道：「少俠以德報怨，我……我以後再不劫道了。」他指了條近路，商隊提前抵達。"], reward: { silver: 70 } },
{ label: "不理他，趕回商隊救人要緊", lines: ["你加快腳步趕回商隊，商隊上下喝到水，歡呼雀躍。只是夜裡，你想起那名馬賊，心裡有些不是滋味。"], reward: { items: { desert_herb: 2 } } },
] } },
{ objective: "回黃沙驛向商隊管事交差", kind: "talk", room: "huangsha_yi",
lines: [
"商隊管事握著你的手：「少俠救了整支商隊！」他奉上酬金與沙棘乾：「瀚海商路，日後少俠隨時來，商隊管吃管住。」",
"駝鈴聲聲，商隊重新上路，瀚海之上，又多了一段傳奇。",
],
reward: { silver: 150, items: { desert_herb: 2, potion: 1 } } },
],
},
{
id: "sword_marks", title: "松林劍痕", giverRoom: "zhongnan_town", giver: "樵夫", region: "終南山",
intro: [
"終南山麓樵夫神秘兮兮地說：「少俠，終南峭壁上有一面劍痕石壁，聽說是百年前一位劍客留下的，看懂的人劍法大進。」",
"「可近來有江湖浪人守在那裡，不許人靠近。你若想去看，先得過他那一關。」",
],
stages: [
{ objective: "到終南峭壁查看劍痕石壁", kind: "goto", room: "zhongnan_cliff",
lines: ["峭壁之上，劍痕縱橫，每一道都蘊含著精妙劍意。只是石壁前，一名江湖浪人持劍而立：「此壁是我先發現的，滾！」"] },
{ objective: "擊敗守壁的江湖浪人", kind: "hunt", room: "sword_wall", foe: "swordsman", need: 1,
lines: ["浪人敗退，臨走撂下話：「劍痕再妙，也比不上先天之境……你等著！」先天？那是什麼境界？你心中一動。"] },
{ objective: "抉擇：參悟劍痕石壁", kind: "choice", room: "sword_wall",
lines: ["你站在劍痕石壁前，劍意如潮水湧來。最深的一道劍痕旁，刻著一行小字：「以武入道，先天可期。」"],
choice: { prompt: "劍痕石壁前，你如何參悟？", options: [
{ label: "凝神觀劍，體會劍意", lines: ["你凝神觀劍，只覺經脈中內力流轉陡然加快，一道劍意種子埋入心田。先天之境雖遠，路卻已在腳下。"], reward: { innerCapBonus: 8 } },
{ label: "拓下劍痕，回去慢慢研究", lines: ["你拓下劍痕圖譜，雖未當場領悟，卻得了一份珍貴的劍法圖紙，回去慢慢參詳。"], reward: { blueprintId: "r_cold_jade_pendant" } },
] } },
{ objective: "回終南山麓小鎮向樵夫交差", kind: "talk", room: "zhongnan_town",
lines: [
"樵夫聽你講完劍痕石壁，嘖嘖稱奇：「先天、以武入道……那都是傳說中的事。少俠，你將來怕是要成大人物。」",
"你望向終南山巔，雲霧繚繞。武道之路，似乎才剛開始。",
],
reward: { silver: 110, items: { lingherb: 1 } } },
],
},
{
id: "lake_island_fate", title: "湖心奇遇", giverRoom: "qinglu_town", giver: "遊方道士", region: "青蘆湖",
intro: [
"青蘆鎮遊方道士捻鬚笑道：「小友，青蘆湖心有座小島，島上有座古煉丹爐，是百年前一位以武入道的先輩留下的。」",
"「登島需絕頂身法踏水而行。你若身法未到，先去歷練；若已到，不妨一探。爐中或有機緣，也或有凶險。」",
],
stages: [
{ objective: "收集 2 株靈藥，作為登島祭爐之用", kind: "collect", room: "qinglu_town", item: "lingherb", need: 2,
lines: ["遊方道士接過靈藥，點頭道：「靈藥齊了。登島之時，踏水而行，心無雜念。記住，爐中之物，有緣者得之。」"] },
{ objective: "登上湖心小島（需身法或輕功門檻）", kind: "goto", room: "lake_island",
lines: ["你踏水登島，古煉丹爐靜立島心，爐身刻滿雲紋。爐蓋微啟，藥香撲鼻——不知是百年前留下的丹藥，還是……"] },
{ objective: "抉擇：如何處置古煉丹爐", kind: "choice", room: "lake_island",
lines: ["煉丹爐中，一枚丹藥圓潤如珠，隱隱有光華流轉。爐壁刻字：「武道極致，以武入道。此丹贈有緣人，望勤修不輟。」"],
choice: { prompt: "古煉丹爐中有一枚奇丹。你如何處置？", options: [
{ label: "服下奇丹，感受藥力", lines: ["丹藥入口即化，一股暖流直貫丹田，經脈拓寬，內力上限陡增。你隱隱觸到先天之境的門檻——以武入道，原來不是傳說。"], reward: { innerCapBonus: 15 } },
{ label: "收起奇丹，帶回去研究煉丹之法", lines: ["你小心收起奇丹，又拓下爐壁丹方。煉丹之法若能參透，日後行走江湖，便多一門保命本事。"], reward: { blueprintId: "r_snow_yangqi", items: { lingherb: 2 } } },
] } },
{ objective: "回青蘆鎮向遊方道士交差", kind: "talk", room: "qinglu_town",
lines: [
"遊方道士見你歸來，含笑點頭：「有緣人，果然是你。記住，武道無止境，先天之後，另有天地。」他飄然而去，轉眼不見蹤影。",
"你望著湖心小島，心中種下一顆種子：以武入道，修仙長生——那或許是更遠的江湖。",
],
reward: { silver: 130, items: { yangqi: 1 } } },
],
},
];
function storyOf(id: string | null | undefined): StoryDef | undefined {
return STORIES.find((s) => s.id === id);
}
type StoryState = NonNullable<GameState["story"]>;
function emptyStory(): StoryState { return { activeId: null, stage: 0, progress: 0, done: [], flags: {} }; }
function storyStateOf(g: GameState): StoryState {
if (!g.story) g.story = emptyStory();
return g.story;
}
function activeStory(g: GameState): { def: StoryDef; stage: StoryStage; index: number } | null {
const st = g.story;
if (!st?.activeId) return null;
const def = storyOf(st.activeId);
const stage = def?.stages[st.stage];
if (!def || !stage) return null;
return { def, stage, index: st.stage };
}
function storyTargetRoom(g: GameState): string | null {
const cur = activeStory(g);
if (!cur) return null;
if (cur.stage.room) return cur.stage.room;
if (cur.stage.kind === "hunt" && cur.stage.foe) {
const rooms = Object.values(ROOMS).filter((r) => r.foes.includes(cur.stage.foe as string));
rooms.sort((a, b) => (stepsTo(g.roomId, a.id) ?? 99) - (stepsTo(g.roomId, b.id) ?? 99));
return rooms[0]?.id ?? null;
}
return cur.def.giverRoom;
}
function applyStoryReward(g: GameState, reward: StoryReward | undefined): string[] {
if (!reward) return [];
const logs: string[] = [];
const st = storyStateOf(g);
if (reward.silver) { g.silver += reward.silver; logs.push(`劇情獎勵：銀兩 +${reward.silver}。`); }
if (reward.items) for (const [id, qty] of Object.entries(reward.items)) {
g.inventory[id] = (g.inventory[id] ?? 0) + qty;
logs.push(`劇情獎勵：${ITEMS[id]?.name ?? id} x${qty} 已放入背包。`);
}
if (reward.manualId) {
g.manuals[reward.manualId] = (g.manuals[reward.manualId] ?? 0) + 1;
logs.push(`劇情獎勵：獲得秘笈線索「${skillOf(currentSect(g), reward.manualId)?.name ?? reward.manualId}秘笈」，到背包研讀（須拜入該派並達門檻）。`);
}
if (reward.blueprintId) {
g.blueprintItems[reward.blueprintId] = (g.blueprintItems[reward.blueprintId] ?? 0) + 1;
logs.push(`劇情獎勵：獲得圖紙「${RECIPES.find((r) => r.id === reward.blueprintId)?.name ?? reward.blueprintId}」，到背包研讀後永久學會（非消耗品）。`);
}
if (reward.contribution && g.sect) logs.push(...applyContribution(g, reward.contribution));
if (reward.flag) st.flags[reward.flag] = true;
if (reward.innerCapBonus) {
g.legacyMpBonus = (g.legacyMpBonus ?? 0) + reward.innerCapBonus;
g.mp = Math.min(maxMpOf(g), g.mp + reward.innerCapBonus);
logs.push(`奇遇：內力上限永久 +${reward.innerCapBonus}（以武入道的影子，武道之路又深了一分）。`);
}
return logs;
}
/* 推進劇情一段（直接改 g）：印出該段敘述、給獎勵、進下一段或完成。 */
function advanceStory(g: GameState): string[] {
const cur = activeStory(g);
if (!cur) return [];
const st = storyStateOf(g);
const logs: string[] = [`📖 劇情「${cur.def.title}」：${cur.stage.objective}——達成。`, ...cur.stage.lines];
logs.push(...applyStoryReward(g, cur.stage.reward));
st.stage += 1;
st.progress = 0;
if (st.stage >= cur.def.stages.length) {
st.done = [...new Set([...st.done, cur.def.id])];
st.activeId = null;
st.stage = 0;
logs.push(`★★ 劇情「${cur.def.title}」完成！江湖又多了一段屬於你的故事。`);
} else {
const next = cur.def.stages[st.stage];
if (next) logs.push(`📖 下一步：${next.objective}（目標：${roomNameOf(storyTargetRoom(g) ?? cur.def.giverRoom)}，主畫面目標列可按「前往」）。`);
}
return logs;
}


function sectHallRoomId(sectId: SectId): string {
return Object.values(ROOMS).find((r) => r.sectId === sectId)?.id ?? "inn";
}
/* 目前任務目標房間（地圖標記與自動尋路用） */
function missionTargetRoom(g: GameState): string | null {
if (g.sect && g.sectMission) {
const m = missionOf(g.sectMission.id);
if (m) {
if (g.sectMission.progress >= m.need || m.kind === "duty") return sectHallRoomId(g.sect);
if (m.kind === "deliver" || m.kind === "patrol") return m.target;
if (m.kind === "herb") return "bamboo";
if (m.kind === "hunt") {
const rooms = Object.values(ROOMS).filter((r) => r.foes.includes(m.target));
rooms.sort((a, b) => (stepsTo(g.roomId, a.id) ?? 99) - (stepsTo(g.roomId, b.id) ?? 99));
return rooms[0]?.id ?? null;
}
}
}
const storyTarget = storyTargetRoom(g);
if (storyTarget) return storyTarget;
if (g.questStage === 2) return "inn";
if (g.questStage === 1) return "road";
return null;
}

/* 怪物種類決定掉落：人型掉武器衣物與銀兩，野獸掉皮毛獠牙，
   小型野獸掉毒牙飾品材料，毒物掉蛇膽毒囊——不會從狼身上搜出長劍。 */
type FoeKind = "human" | "beast" | "small" | "venom" | "dummy";
interface FoeTemplate {
id: string; name: string; lilian: number; hp: number; atk: number; def: number;
exp: number; silver: [number, number]; moves: string[];
kind: FoeKind;
eliteName?: string; bossName?: string; // 精英／Boss 變體名稱（出現時敘述明顯不同，玩家可決定打或跑）
statusOnHit?: { type: StatusType; chance: number }; // 命中玩家時附加異常（毒蛇中毒、刀傷流血…）
weapon?: string; // 持有的兵器（可被拆卸招式拆掉，拆掉後改以拳腳應敵）
disarmPlayerChance?: number; // 命中玩家時拆卸玩家兵器的機率
}
const FOES: Record<string, FoeTemplate> = {
drunk: { id: "drunk", name: "醉漢", kind: "human", eliteName: "醉拳高手", lilian: 8, hp: 70, atk: 9, def: 0, exp: 12, silver: [1, 5], moves: ["醉漢掄起酒壺砸向你", "醉漢搖搖晃晃地揮出一拳"]},
dummy: { id: "dummy", name: "木人樁", kind: "dummy", lilian: 5, hp: 130, atk: 3, def: 1, exp: 8, silver: [0, 0], moves: ["木人樁的木臂轉過來，輕輕敲了你一下"]},
dog: { id: "dog", name: "野狗", kind: "small", eliteName: "兇猛野狗", bossName: "野狗王", lilian: 10, hp: 60, atk: 11, def: 0, exp: 14, silver: [0, 2], statusOnHit: { type: "bleed", chance: 0.06 }, moves: ["野狗撲上來咬你的小腿", "野狗繞到側面，猛地一撲"]},
wolf: { id: "wolf", name: "野狼", kind: "beast", eliteName: "精英野狼", bossName: "狼王", lilian: 25, hp: 88, atk: 14, def: 1, exp: 26, silver: [0, 4], statusOnHit: { type: "bleed", chance: 0.12 }, moves: ["野狼低吼著撲向你的咽喉", "野狼利爪劃向你的手臂"]},
snake: { id: "snake", name: "毒蛇", kind: "venom", eliteName: "精英毒蛇", bossName: "蛇王", lilian: 32, hp: 75, atk: 15, def: 0, exp: 30, silver: [0, 6], statusOnHit: { type: "poison", chance: 0.25 }, moves: ["毒蛇彈射而起，咬向你的手腕", "毒蛇吐著信子，倏地一口"]},
bandit: { id: "bandit", name: "山賊", kind: "human", eliteName: "精英山賊", bossName: "山賊二當家", lilian: 48, hp: 150, atk: 18, def: 2, exp: 45, silver: [8, 20], weapon: "鬼頭刀", disarmPlayerChance: 0.03, statusOnHit: { type: "bleed", chance: 0.15 }, moves: ["山賊掄起鬼頭刀劈向你", "山賊一招「黑虎掏心」抓向你胸口", "山賊刀光一閃，橫削你的腰際"]},
chief: { id: "chief", name: "山賊頭目", kind: "human", eliteName: "兇悍的山賊頭目", bossName: "山賊大當家", lilian: 115, hp: 300, atk: 24, def: 4, exp: 140, silver: [60, 120], weapon: "大刀", disarmPlayerChance: 0.05, statusOnHit: { type: "bleed", chance: 0.2 }, moves: ["山賊頭目大刀狂舞，刀風逼人", "山賊頭目一掌拍向你天靈蓋", "山賊頭目怒吼著連劈三刀"]},
boar: { id: "boar", name: "野豬", kind: "beast", eliteName: "精英野豬", bossName: "野豬王", lilian: 35, hp: 125, atk: 17, def: 2, exp: 40, silver: [0, 5], statusOnHit: { type: "internal", chance: 0.1 }, moves: ["野豬獠牙一挑，低頭猛衝過來", "野豬哼哧著刨地，猛地撞向你"]},
spider: { id: "spider", name: "毒蜘蛛", kind: "venom", eliteName: "精英毒蜘蛛", bossName: "蜘蛛女王", lilian: 42, hp: 95, atk: 19, def: 0, exp: 48, silver: [0, 8], statusOnHit: { type: "poison", chance: 0.28 }, moves: ["毒蜘蛛從枝頭垂下，毒牙咬向你脖子", "毒蜘蛛八足疾爬，倏地撲向你面門"]},
swordsman: { id: "swordsman", name: "江湖浪人", kind: "human", eliteName: "劍客高手", bossName: "一劍封喉·冷面劍客", lilian: 78, hp: 220, atk: 23, def: 3, exp: 95, silver: [30, 70], weapon: "長劍", disarmPlayerChance: 0.06, statusOnHit: { type: "bleed", chance: 0.15 }, moves: ["江湖浪人劍光一閃，直刺你咽喉", "江湖浪人劍走偏鋒，削向你手腕", "江湖浪人冷笑一聲，連環三劍攻向你"]},
snow_wolf: { id: "snow_wolf", name: "雪狼", kind: "beast", eliteName: "精英雪狼", bossName: "雪原狼王", lilian: 95, hp: 230, atk: 24, def: 2, exp: 120, silver: [0, 8], statusOnHit: { type: "bleed", chance: 0.16 }, moves: ["雪狼踏雪無聲，猛地撲向你的咽喉", "雪狼利爪劃向你的手臂，寒氣逼人"]},
snow_leopard: { id: "snow_leopard", name: "雪豹", kind: "beast", eliteName: "精英雪豹", bossName: "雪山豹王", lilian: 150, hp: 340, atk: 30, def: 3, exp: 190, silver: [0, 12], statusOnHit: { type: "bleed", chance: 0.2 }, moves: ["雪豹從雪崖躍下，利爪直取你面門", "雪豹身形如電，繞到側面猛撲"]},
snow_swordsman: { id: "snow_swordsman", name: "雪山刀客", kind: "human", eliteName: "雪山刀法高手", bossName: "雪夜刀客·寒江雪", lilian: 175, hp: 400, atk: 33, def: 4, exp: 230, silver: [50, 110], weapon: "單刀", disarmPlayerChance: 0.06, statusOnHit: { type: "paralyze", chance: 0.18 }, moves: ["雪山刀客刀光帶寒，一刀劈向你肩頭", "雪山刀客刀走雪原，寒勁逼得你手腳發麻"]},
scorpion: { id: "scorpion", name: "沙蠍", kind: "venom", eliteName: "精英沙蠍", bossName: "瀚海蠍王", lilian: 85, hp: 190, atk: 23, def: 2, exp: 105, silver: [0, 8], statusOnHit: { type: "poison", chance: 0.3 }, moves: ["沙蠍尾針一翹，毒針刺向你的小腿", "沙蠍從沙下竄出，雙螯夾向你腳踝"]},
desert_bandit: { id: "desert_bandit", name: "馬賊", kind: "human", eliteName: "精英馬賊", bossName: "瀚海馬賊頭目", lilian: 120, hp: 300, atk: 28, def: 3, exp: 160, silver: [40, 90], weapon: "馬刀", disarmPlayerChance: 0.05, statusOnHit: { type: "bleed", chance: 0.18 }, moves: ["馬賊馬刀狂舞，劈向你面門", "馬賊怪叫著連劈三刀，刀刀奪命"]},
ming_traitor: { id: "ming_traitor", name: "明教叛徒", kind: "human", eliteName: "明教叛徒高手", bossName: "叛教護法", lilian: 185, hp: 420, atk: 34, def: 4, exp: 250, silver: [60, 130], weapon: "單刀", disarmPlayerChance: 0.07, statusOnHit: { type: "internal", chance: 0.2 }, moves: ["明教叛徒烈火刀法劈下，刀光如火", "明教叛徒一掌拍出，掌力灼熱震向你胸口"]},
jade_bee: { id: "jade_bee", name: "玉蜂", kind: "venom", eliteName: "精英玉蜂", bossName: "玉蜂王", lilian: 90, hp: 180, atk: 24, def: 1, exp: 110, silver: [0, 6], statusOnHit: { type: "poison", chance: 0.32 }, moves: ["玉蜂嗡嗡作響，毒針刺向你的手腕", "玉蜂繞著你疾飛，倏地一針"]},
tomb_bat: { id: "tomb_bat", name: "古墓蝙蝠", kind: "small", eliteName: "精英古墓蝙蝠", bossName: "墓穴蝠王", lilian: 130, hp: 270, atk: 29, def: 2, exp: 170, silver: [0, 10], statusOnHit: { type: "poison", chance: 0.2 }, moves: ["古墓蝙蝠撲面而來，利爪抓向你眼睛", "古墓蝙蝠尖嘯著俯衝，咬向你脖子"]},
poison_toad: { id: "poison_toad", name: "毒蟾", kind: "venom", eliteName: "精英毒蟾", bossName: "蜀地蟾王", lilian: 110, hp: 280, atk: 27, def: 3, exp: 150, silver: [0, 10], statusOnHit: { type: "poison", chance: 0.34 }, moves: ["毒蟾鼓起毒囊，一口毒液噴向你", "毒蟾猛地躍起，撞向你胸口"]},
tang_assassin: { id: "tang_assassin", name: "唐門刺客", kind: "human", eliteName: "唐門暗器高手", bossName: "唐門千機手", lilian: 195, hp: 410, atk: 35, def: 4, exp: 260, silver: [70, 140], weapon: "暗器", disarmPlayerChance: 0.08, statusOnHit: { type: "poison", chance: 0.3 }, moves: ["唐門刺客袖中寒光一閃，暗器直取你咽喉", "唐門刺客身形一晃，暴雨般的暗器罩向你"]},
water_bandit: { id: "water_bandit", name: "水匪", kind: "human", eliteName: "精英水匪", bossName: "青蘆湖水匪頭目", lilian: 100, hp: 270, atk: 26, def: 3, exp: 135, silver: [35, 80], weapon: "分水刺", disarmPlayerChance: 0.05, statusOnHit: { type: "bleed", chance: 0.16 }, moves: ["水匪分水刺一抖，刺向你肋下", "水匪怪叫著揮刀劈向你"]},
water_chief: { id: "water_chief", name: "水匪大頭目", kind: "human", eliteName: "兇悍的水匪大頭目", bossName: "湖上霸王", lilian: 210, hp: 470, atk: 37, def: 5, exp: 300, silver: [100, 200], weapon: "大刀", disarmPlayerChance: 0.07, statusOnHit: { type: "bleed", chance: 0.22 }, moves: ["水匪大頭目大刀狂舞，刀風逼人", "水匪大頭目怒吼著連劈三刀"]},
ape: { id: "ape", name: "擂鼓山猿", kind: "beast", eliteName: "精英山猿", bossName: "擂鼓猿王", lilian: 110, hp: 260, atk: 24, def: 3, exp: 185, silver: [0, 10], statusOnHit: { type: "internal", chance: 0.16 }, moves: ["山猿捶胸怒吼，一拳砸向你面門", "山猿從樹上躍下，雙掌拍向你天靈"]},
};
/* 怪物強度分級：普通／精英（約 12%）／Boss（約 2.5%，低機率）。
   精英與 Boss 名字與敘述明顯不同，掉落品質也更好——極品裝備只在 Boss 身上掉落。 */
type FoeTier = "normal" | "elite" | "boss";
const FOE_TIER_MULT: Record<FoeTier, { hp: number; atk: number; def: number; reward: number }> = {
normal: { hp: 1, atk: 1, def: 0, reward: 1 },
elite: { hp: 1.8, atk: 1.35, def: 1, reward: 2.2 },
boss: { hp: 3, atk: 1.6, def: 2, reward: 5 },
};
function rollFoeTier(t: FoeTemplate): FoeTier {
if (t.kind === "dummy") return "normal";
const r = Math.random();
if (t.bossName && r < 0.025) return "boss";
if (t.eliteName && r < 0.145) return "elite";
return "normal";
}
function foeTierName(t: FoeTemplate, tier: FoeTier): string {
if (tier === "boss") return t.bossName ?? t.name;
if (tier === "elite") return t.eliteName ?? `精英${t.name}`;
return t.name;
}
function foeSpawnLine(foe: Foe): string | null {
if (foe.tier === "boss")
return `⚠ 一股駭人的氣勢撲面而來——「${foe.name}」緩緩現身，目光森然。這不是尋常對手，準備不足最好繞路或逃跑！`;
if (foe.tier === "elite")
return `⚠ 「${foe.name}」體型與氣勢明顯勝過同類，怕是不好對付——打不打，你自己掂量。`;
return null;
}

interface Foe extends FoeTemplate { uid: number; curHp: number; maxHp: number; disarmed?: boolean; tier: FoeTier; statuses: StatusEffect[] }
/* 被拆卸兵器後的拳腳招式（原本用劍／刀的對象，兵器脫手就只能揮拳踢腿）。 */
function foeFistMoves(foe: Foe): string[] {
return [
`${foe.name}兵器已失，揮拳打向你`,
`${foe.name}赤手空拳，一腳踢向你腰際`,
`${foe.name}咬牙撲上來，雙拳亂打`,
`${foe.name}沒了兵器，只得沉肩撞向你`,
];
}

/* 怪物傷勢不顯示氣血數值，改以小說式敘述呈現（依剩餘氣血比例分級）。 */
function foeConditionText(foe: Foe): string {
const ratio = Math.max(0, foe.curHp) / foe.maxHp;
if (foe.id === "dummy") {
if (ratio > 0.75) return "木人樁樁身完好，機關轉動如常";
if (ratio > 0.5) return "木人樁身上多了幾道裂痕";
if (ratio > 0.3) return "木人樁裂痕遍布，轉動時咯吱作響";
if (ratio > 0.12) return "木人樁搖搖晃晃，隨時可能散架";
return "木人樁已是強弩之末，一碰就要散了";
}
if (ratio > 0.85) return `${foe.name}看起來毫髮無傷，氣勢正盛`;
if (ratio > 0.65) return `${foe.name}受了些傷，但攻勢未減`;
if (ratio > 0.45) return `${foe.name}呼吸漸粗，動作慢了下來`;
if (ratio > 0.28) return `${foe.name}看起來腳步虛浮，傷勢不輕`;
if (ratio > 0.14) return `${foe.name}搖搖欲墜，氣息奄奄`;
return `${foe.name}已是強弩之末，隨時可能倒下`;
}

/* ================= 異常狀態 =================
   同一時間最多中兩種；內功心法與裝備附加能力提供防護（九陰真經免疫點穴等）。 */
const STATUS_APPLY_LINES: Record<StatusType, string> = {
poison: "傷口發黑，毒氣正往上竄——你中毒了！快服解毒丹。",
bleed: "傷口血流不止——你流血了！服金創藥或用止血散止血。",
internal: "胸口一悶，經脈受震——你受了內傷，內力回復變慢。打坐運轉週天或服養氣丹養傷。",
paralyze: "穴道被封，手腳一陣麻痺——你被點穴了，出招與閃躲都變遲滯，過一會兒自解。",
};
const STATUS_FOE_LINES: Record<StatusType, string> = {
poison: "{foe}臉色發青，毒氣攻心，動作慢了下來——中毒了！",
bleed: "{foe}傷口血流不止——流血了！",
internal: "{foe}悶哼一聲，經脈受震——受了內傷！",
paralyze: "{foe}穴道被封，身形一僵——被點穴麻痺了！",
};
function playerStatusResist(g: GameState, sect: Sect | null): Partial<Record<StatusType, number>> {
const resist = { ...gearStats(g).resist };
if (g.sect === "tangmen") resist.poison = Math.min(1, (resist.poison ?? 0) + 0.45); // 唐門特長：抗毒
const inner = skillOf(sect, g.equipped.inner);
if (inner?.resist && g.learned.includes(inner.id))
for (const [k, v] of Object.entries(inner.resist) as [StatusType, number][])
resist[k] = Math.min(1, (resist[k] ?? 0) + v);
return resist;
}
/* 嘗試讓玩家中異常（直接改 g），回傳敘述或 null */
function tryApplyStatusToPlayer(g: GameState, sect: Sect | null, type: StatusType, chance: number): string | null {
const resist = playerStatusResist(g, sect)[type] ?? 0;
if (resist >= 1) return `你內功護體，${STATUS_LABEL[type]}之力被化解於無形。`;
if (Math.random() >= chance * (1 - resist)) return null;
const existing = g.statuses.find((x) => x.type === type);
if (existing) { existing.rounds = Math.max(existing.rounds, 4); return null; }
if (g.statuses.length >= 2) return null; // 最多同時兩種，不疊太兇
g.statuses.push({ type, rounds: type === "paralyze" ? 3 : type === "internal" ? 8 : 5, power: 1 });
return STATUS_APPLY_LINES[type];
}
function tryApplyStatusToFoe(foe: Foe, type: StatusType, chance: number): string | null {
if (foe.kind === "dummy") return null;
if (Math.random() >= chance) return null;
const existing = foe.statuses.find((x) => x.type === type);
if (existing) { existing.rounds = Math.max(existing.rounds, 4); return null; }
if (foe.statuses.length >= 2) return null;
foe.statuses.push({ type, rounds: type === "paralyze" ? 3 : type === "internal" ? 8 : 5, power: 1 });
return STATUS_FOE_LINES[type].replaceAll("{foe}", foe.name);
}
function hasStatus(statuses: StatusEffect[], type: StatusType): boolean {
return statuses.some((x) => x.type === type);
}

/* ================= 怪物掉落（依種類合理分配，掉率壓低） =================
   人型：武器／衣物／材料；野獸：皮毛獠牙骨頭；小型野獸：犬牙與小飾品；
   毒物：毒牙蛇膽蛛絲毒囊。裝備掉率低，品質依普通／精英／Boss 分級，極品只在 Boss。 */
const FOE_MATERIAL_DROPS: Record<string, { item: string; chance: number; qty?: [number, number] }[]> = {
drunk: [{ item: "bun", chance: 0.2 }],
dog: [{ item: "dog_tooth", chance: 0.4 }, { item: "beast_bone", chance: 0.25 }],
wolf: [{ item: "wolf_pelt", chance: 0.45 }, { item: "wolf_fang", chance: 0.35 }, { item: "beast_bone", chance: 0.2 }],
snake: [{ item: "venom_fang", chance: 0.4 }, { item: "snake_gall", chance: 0.22 }, { item: "herb", chance: 0.15 }],
bandit: [{ item: "iron_ore", chance: 0.3 }, { item: "cloth_mat", chance: 0.25 }, { item: "bun", chance: 0.2 }, { item: "leather", chance: 0.18 }],
chief: [{ item: "fine_iron", chance: 0.45 }, { item: "leather", chance: 0.4 }, { item: "gold_thread", chance: 0.15 }],
boar: [{ item: "boar_tusk", chance: 0.4 }, { item: "leather", chance: 0.35 }, { item: "beast_bone", chance: 0.2 }],
spider: [{ item: "spider_silk", chance: 0.45 }, { item: "venom_sac", chance: 0.3 }, { item: "venom_fang", chance: 0.25 }],
swordsman: [{ item: "fine_iron", chance: 0.3 }, { item: "silk", chance: 0.25 }, { item: "jade", chance: 0.12 }],
snow_wolf: [{ item: "wolf_pelt", chance: 0.45 }, { item: "snow_lotus", chance: 0.18 }, { item: "beast_bone", chance: 0.25 }],
snow_leopard: [{ item: "leather", chance: 0.4 }, { item: "snow_lotus", chance: 0.3 }, { item: "jade", chance: 0.15 }],
snow_swordsman: [{ item: "fine_iron", chance: 0.35 }, { item: "snow_lotus", chance: 0.25 }, { item: "silk", chance: 0.2 }],
scorpion: [{ item: "scorpion_tail", chance: 0.45 }, { item: "venom_sac", chance: 0.3 }],
desert_bandit: [{ item: "fine_iron", chance: 0.3 }, { item: "leather", chance: 0.3 }, { item: "desert_herb", chance: 0.25 }],
ming_traitor: [{ item: "fine_iron", chance: 0.4 }, { item: "fire_token_shard", chance: 0.3 }, { item: "gold_thread", chance: 0.15 }],
jade_bee: [{ item: "jade_honey", chance: 0.45 }, { item: "venom_fang", chance: 0.3 }],
tomb_bat: [{ item: "beast_bone", chance: 0.4 }, { item: "cold_jade", chance: 0.25 }, { item: "gem_shard", chance: 0.12 }],
poison_toad: [{ item: "venom_sac", chance: 0.45 }, { item: "tang_poison", chance: 0.3 }, { item: "herb", chance: 0.2 }],
tang_assassin: [{ item: "tang_poison", chance: 0.4 }, { item: "fine_iron", chance: 0.3 }, { item: "silk", chance: 0.25 }],
water_bandit: [{ item: "lake_pearl", chance: 0.25 }, { item: "leather", chance: 0.3 }, { item: "cloth_mat", chance: 0.25 }],
water_chief: [{ item: "lake_pearl", chance: 0.5 }, { item: "fine_iron", chance: 0.4 }, { item: "gold_thread", chance: 0.2 }],
ape: [{ item: "beast_bone", chance: 0.4 }, { item: "lingherb", chance: 0.25 }, { item: "leather", chance: 0.3 }],
};
function dropGearBaseFor(foe: Foe): Equipment | null {
const pool = (ids: string[]) => ids.map((id) => gearOf(id)).filter((e): e is Equipment => Boolean(e));
let candidates: Equipment[] = [];
if (foe.kind === "human")
candidates = pool(foe.id === "chief" || foe.id === "swordsman"
? ["fine_sword", "bandit_blade", "bamboo_staff", "iron_dart", "steel_helmet", "steel_gloves", "leather_armor", "boar_pants", "jade_necklace", "silver_ring"]
: ["bandit_blade", "iron_sword", "bamboo_staff", "iron_dart", "leather_armor", "cloth_pants", "leather_helmet", "cloth_gloves", "light_boots", "copper_ring"]);
else if (foe.kind === "beast")
candidates = pool(["wolf_fang_necklace", "bone_ring", "boar_pants", "leather_boots"]);
else if (foe.kind === "small")
candidates = pool(["bone_ring", "wolf_fang_necklace"]);
else if (foe.kind === "venom")
candidates = pool(["venom_pendant", "bone_ring", "spider_gloves"]);
return candidates.length ? pick(candidates) : null;
}
/* 什麼都沒掉時的小說式敘述，依怪物種類變化，不要空白 */
const EMPTY_DROP_LINES: Record<string, string[]> = {
bandit: ["這山賊窮得可憐，翻遍全身也沒留下什麼，只有一股汗臭味。", "你搜了搜山賊的衣袋，空空如也——看來他最近也沒劫到什麼好東西。"],
chief: ["山賊頭目身上竟沒搜出什麼值錢的，贓物怕是都藏在寨子深處了。"],
drunk: ["醉漢倒在地上呼呼大睡，身上除了酒氣，什麼也沒有。"],
swordsman: ["江湖浪人衣衫雖整，行囊卻空空如也，果然是浪跡天涯的人。"],
wolf: ["野狼的皮毛被打得破破爛爛，剝不下完整的，只好作罷。", "你翻看野狼的屍身，獠牙也崩了，沒什麼可取的。"],
dog: ["野狗瘦骨嶙峋，身上實在沒什麼可取的。"],
snake: ["毒蛇的蛇膽被打爛了，毒液流了一地，只好作罷。"],
spider: ["毒蜘蛛的蛛絲被扯得七零八落，收不起來。"],
boar: ["野豬獠牙崩斷、皮也破了，沒什麼可取的。"],
human: ["你翻遍對方全身，什麼也沒留下。"],
beast: ["這野獸身上沒什麼可取的，你搖搖頭走開。"],
small: ["小小一隻，身上實在沒什麼可取的。"],
venom: ["毒物屍身腥臭，你小心避開，沒搜出什麼。"],
};
function emptyDropLine(foe: Foe): string {
const pool = EMPTY_DROP_LINES[foe.id] ?? EMPTY_DROP_LINES[foe.kind] ?? EMPTY_DROP_LINES.human as string[];
return pickVaried(`empty-drop:${foe.id}`, pool);
}
/* 擊殺掉落結算（直接改 g），回傳敘述。掉落不是必掉，銀兩也不是必掉；
   掉率壓低：普通怪裝備約 5%，精英 18%，Boss 50%。 */
function rollFoeDrops(g: GameState, foe: Foe): string[] {
const logs: string[] = [];
if (foe.kind === "dummy") return logs;
const tierMult = foe.tier === "boss" ? 2 : foe.tier === "elite" ? 1.5 : 1;
for (const drop of FOE_MATERIAL_DROPS[foe.id] ?? []) {
if (Math.random() < Math.min(0.9, drop.chance * tierMult)) {
const qty = foe.tier === "boss" && Math.random() < 0.5 ? 2 : 1;
g.inventory[drop.item] = (g.inventory[drop.item] ?? 0) + qty;
logs.push(`你從${foe.name}身上搜得「${ITEMS[drop.item]?.name ?? drop.item}」x${qty}，放入背包。`);
}
}
const gearChance = foe.tier === "boss" ? 0.5 : foe.tier === "elite" ? 0.18 : foe.kind === "human" ? 0.05 : 0.025;
if (Math.random() < gearChance) {
const base = dropGearBaseFor(foe);
if (base) {
const quality = rollDropQuality(foe.tier);
const inst = makeGearInstance(base, quality);
g.gearBag.push(inst);
logs.push(`★ 你從${foe.name}身上搜得一件【${QUALITY_LABEL[quality]}】「${inst.name}」（${GEAR_SLOT_LABEL[inst.slot]}，${gearInstanceText(inst)}），已放入背包。`);
}
}
/* 寶箱與特殊圖紙：低機率 */
const chestChance = foe.tier === "boss" ? 0.25 : foe.tier === "elite" ? 0.08 : foe.kind === "human" ? 0.01 : 0;
if (Math.random() < chestChance) {
g.inventory.treasure_chest = (g.inventory.treasure_chest ?? 0) + 1;
logs.push(`★ ${foe.name}身上竟藏著一口上鎖的寶箱！已放入背包，可用開鎖技能撬開或以內力震開。`);
}
const blueprintChance = foe.tier === "boss" ? 0.3 : foe.tier === "elite" ? 0.06 : 0;
if (Math.random() < blueprintChance) {
const specials = RECIPES.filter((r) => r.stage === 3 && !g.blueprints.includes(r.id));
if (specials.length) {
const recipe = pick(specials);
g.blueprintItems[recipe.id] = (g.blueprintItems[recipe.id] ?? 0) + 1;
logs.push(`★ 你從${foe.name}身上搜得一張特殊圖紙「${recipe.name}」！需${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name} ${recipe.levelReq} 級、讀書識字 40 級才能研讀，到「製作」頁查看。`);
}
}
/* 特殊內功秘笈：Boss 極低機率 */
if (foe.tier === "boss" && Math.random() < 0.04) {
const unlearned = SPECIAL_INNERS.filter((sk) => !g.learned.includes(sk.id) && (g.manuals[sk.id] ?? 0) === 0);
if (unlearned.length) {
const drop = pick(unlearned);
g.manuals[drop.id] = (g.manuals[drop.id] ?? 0) + 1;
logs.push(`★★ 天大的機緣！你從${foe.name}身上搜得一本「${drop.name}秘笈」！研讀需讀書識字 ${drop.literacyReq} 級，到背包裡查看。`);
}
}
return logs;
}

/* ================= 門派任務（貢獻主要來源） =================
   在師門向執事弟子接取，完成後回師門回報，獲得門派貢獻
   （附帶銀兩）。依階級開放不同難度，可重複接取。 */
type MissionKind = "duty" | "deliver" | "patrol" | "hunt" | "herb";
interface Mission {
id: string;
name: string;
kind: MissionKind;
target: string; // roomId（送信/巡山）或 foeId（剿匪/除害），雜役/採藥為空字串
need: number;
rank: number; // 開放階級 index
contribution: number;
exp: number;
silver: number;
desc: string;
}
const MISSIONS: Mission[] = [
{ id: "m_duty1", name: "雜役掃地", kind: "duty", target: "", need: 3, rank: 0, contribution: 14, exp: 20, silver: 5, desc: "外門弟子先從雜役做起：掃地、挑水、劈柴，把師門打理乾淨。" },
{ id: "m_deliver_inn", name: "送信到悅來客棧", kind: "deliver", target: "inn", need: 1, rank: 0, contribution: 16, exp: 25, silver: 8, desc: "把師門的書信送到青石鎮悅來客棧掌櫃手中，再回師門回報。" },
{ id: "m_patrol_road", name: "巡視山道", kind: "patrol", target: "road", need: 1, rank: 0, contribution: 18, exp: 30, silver: 5, desc: "巡視青石鎮南邊山道，留意山賊動向，再回師門回報。" },
{ id: "m_hunt_dog", name: "驅趕野狗", kind: "hunt", target: "dog", need: 2, rank: 0, contribution: 20, exp: 35, silver: 5, desc: "鎮口與破廟小徑一帶野狗傷人，擊敗 2 隻野狗以安民心。" },
{ id: "m_deliver_academy", name: "送信到青石書院", kind: "deliver", target: "academy", need: 1, rank: 1, contribution: 30, exp: 45, silver: 10, desc: "把師門書信送到青石書院老夫子手中，再回師門回報。" },
{ id: "m_patrol_bamboo", name: "巡視竹林", kind: "patrol", target: "bamboo", need: 1, rank: 1, contribution: 32, exp: 55, silver: 10, desc: "巡視竹林一帶，查看毒蛇野獸出沒情形，再回師門回報。" },
{ id: "m_herb2", name: "採集草藥", kind: "herb", target: "", need: 2, rank: 1, contribution: 34, exp: 50, silver: 10, desc: "到竹林採集療傷草藥，成功採到 2 次（製成的金創藥可自留），再回師門回報。" },
{ id: "m_hunt_bandit3", name: "剿匪", kind: "hunt", target: "bandit", need: 3, rank: 1, contribution: 46, exp: 80, silver: 30, desc: "山道與山賊寨的山賊劫掠商隊，擊敗 3 名山賊。" },
{ id: "m_hunt_wolf", name: "除狼患", kind: "hunt", target: "wolf", need: 3, rank: 2, contribution: 72, exp: 120, silver: 20, desc: "各處山道野狼傷人，擊敗 3 隻野狼。" },
{ id: "m_patrol_camp", name: "探查山賊寨", kind: "patrol", target: "camp", need: 1, rank: 2, contribution: 76, exp: 130, silver: 40, desc: "潛入山賊寨門探查虛實（小心頭目），再回師門回報。" },
{ id: "m_hunt_bandit5", name: "大舉剿匪", kind: "hunt", target: "bandit", need: 5, rank: 2, contribution: 82, exp: 140, silver: 60, desc: "奉師門之命大舉剿匪，擊敗 5 名山賊，挫其銳氣。" },
{ id: "m_herb4", name: "採藥濟世", kind: "herb", target: "", need: 4, rank: 2, contribution: 86, exp: 130, silver: 20, desc: "到竹林採集療傷草藥，成功採到 4 次，供師門藥房之用。" },
{ id: "m_duty_guard", name: "守閣閉關", kind: "duty", target: "", need: 5, rank: 3, contribution: 125, exp: 200, silver: 30, desc: "核心弟子輪值守護藏經閣（庫房），在師門執行守閣勤務 5 次。" },
{ id: "m_hunt_bandit8", name: "掃蕩山賊", kind: "hunt", target: "bandit", need: 8, rank: 3, contribution: 145, exp: 240, silver: 100, desc: "掃蕩山賊勢力，擊敗 8 名山賊，還青石鎮太平。" },
{ id: "m_hunt_chief1", name: "討伐山賊頭目", kind: "hunt", target: "chief", need: 1, rank: 3, contribution: 165, exp: 260, silver: 120, desc: "山賊頭目武功不弱，討伐之，揚師門威名。" },
{ id: "m_hunt_bandit12", name: "靖平山道", kind: "hunt", target: "bandit", need: 12, rank: 4, contribution: 250, exp: 450, silver: 180, desc: "親傳弟子領命靖平山道，擊敗 12 名山賊。" },
{ id: "m_hunt_chief2", name: "再討山賊頭目", kind: "hunt", target: "chief", need: 2, rank: 4, contribution: 320, exp: 520, silver: 250, desc: "山賊頭目捲土重來，討伐 2 次，徹底打散其勢力。" },
{ id: "m_deliver_hansong", name: "送信到寒松驛", kind: "deliver", target: "hansong_yi", need: 1, rank: 2, contribution: 90, exp: 150, silver: 40, desc: "把師門書信送到西行官道寒松驛驛丞手中，再回師門回報。路途遙遠，備足乾糧。" },
{ id: "m_deliver_qinglu", name: "送信到青蘆鎮", kind: "deliver", target: "qinglu_town", need: 1, rank: 2, contribution: 90, exp: 150, silver: 40, desc: "把師門書信送到青蘆鎮客棧掌櫃手中，再回師門回報。" },
{ id: "m_patrol_lake", name: "巡視青蘆湖", kind: "patrol", target: "lakeshore", need: 1, rank: 2, contribution: 85, exp: 140, silver: 35, desc: "巡視青蘆湖畔，留意水匪動向，再回師門回報。" },
{ id: "m_hunt_water", name: "剿滅水匪", kind: "hunt", target: "water_bandit", need: 3, rank: 3, contribution: 150, exp: 260, silver: 90, desc: "青蘆湖水匪劫掠漁民，擊敗 3 名水匪。" },
{ id: "m_hunt_snowwolf", name: "驅趕雪狼", kind: "hunt", target: "snow_wolf", need: 3, rank: 3, contribution: 155, exp: 270, silver: 80, desc: "雪原邊緣雪狼傷人，擊敗 3 隻雪狼。" },
{ id: "m_hunt_scorpion", name: "清除沙蠍", kind: "hunt", target: "scorpion", need: 3, rank: 3, contribution: 145, exp: 250, silver: 80, desc: "荒漠邊緣沙蠍螫傷商隊，擊敗 3 隻沙蠍。" },
{ id: "m_hunt_toad", name: "清除毒蟾", kind: "hunt", target: "poison_toad", need: 3, rank: 3, contribution: 160, exp: 280, silver: 90, desc: "蜀地竹海毒蟾傷人，擊敗 3 隻毒蟾。" },
{ id: "m_patrol_desert", name: "探查瀚海石林", kind: "patrol", target: "shilin", need: 1, rank: 3, contribution: 140, exp: 240, silver: 70, desc: "探查瀚海石林馬賊動向（小心兇險），再回師門回報。" },
{ id: "m_hunt_ape", name: "驅趕山猿", kind: "hunt", target: "ape", need: 3, rank: 4, contribution: 260, exp: 460, silver: 150, desc: "擂鼓山猿傷人，擊敗 3 隻山猿。" },
{ id: "m_hunt_assassin", name: "討伐唐門刺客", kind: "hunt", target: "tang_assassin", need: 2, rank: 4, contribution: 300, exp: 520, silver: 200, desc: "唐門刺客在蜀北群山試探各派弟子，討伐 2 名，揚師門威名。" },
{ id: "m_hunt_traitor", name: "討伐明教叛徒", kind: "hunt", target: "ming_traitor", need: 2, rank: 4, contribution: 300, exp: 520, silver: 200, desc: "明教叛徒在光明頂山道劫掠，討伐 2 名。" },
];
function missionOf(id: string): Mission | undefined {
return MISSIONS.find((m) => m.id === id);
}
function objectiveText(m: Mission): string {
switch (m.kind) {
case "duty": return `在師門執行雜役／守門勤務 ${m.need} 次，再向執事弟子回報`;
case "deliver": return `送信到${ROOMS[m.target]?.name ?? m.target}，再回師門向執事弟子回報`;
case "patrol": return `巡視${ROOMS[m.target]?.name ?? m.target}，再回師門向執事弟子回報`;
case "hunt": return `擊敗${FOES[m.target]?.name ?? m.target} ${m.need} 名，再回師門向執事弟子回報`;
case "herb": return `在竹林採藥成功 ${m.need} 次，再回師門向執事弟子回報`;
}
}

/* ================= 裝備：部位獨立 + 品質 + 附加能力 =================
   部位：武器、衣服、褲子、鞋子、頭盔、手套、項鍊、戒指 x2。
   每件防具只加一點防禦，飾品不加防禦、改加屬性，穿滿有感但不破壞平衡。
   裝備是「實例」：同名裝備品質（普通／精良／稀有／極品）與附加能力各不相同，
   背包裡看得到品質與能力。極品只在 Boss 身上掉落，或靠製作做出來。 */
type GearCategory = "weapon" | "armor" | "misc";
type GearSlot = "weapon" | "clothes" | "pants" | "shoes" | "helmet" | "gloves" | "necklace" | "ring";
type EquipSlot = Exclude<GearSlot, "ring"> | "ring1" | "ring2";
const GEAR_SLOT_LABEL: Record<GearSlot, string> = {
weapon: "武器", clothes: "衣服", pants: "褲子", shoes: "鞋子",
helmet: "頭盔", gloves: "手套", necklace: "項鍊", ring: "戒指",
};
const EQUIP_SLOTS: EquipSlot[] = ["weapon", "clothes", "pants", "shoes", "helmet", "gloves", "necklace", "ring1", "ring2"];
const EQUIP_SLOT_LABEL: Record<EquipSlot, string> = {
weapon: "武器", clothes: "衣服", pants: "褲子", shoes: "鞋子",
helmet: "頭盔", gloves: "手套", necklace: "項鍊", ring1: "戒指一", ring2: "戒指二",
};
type Quality = "common" | "good" | "rare" | "epic";
const QUALITY_LABEL: Record<Quality, string> = { common: "普通", good: "精良", rare: "稀有", epic: "極品" };
const QUALITY_COLOR: Record<Quality, string> = {
common: "text-[var(--dim)]", good: "text-[#3fb950]", rare: "text-[#79c0ff]", epic: "text-[#d2a8ff] font-bold",
};
const QUALITY_TIER: Record<Quality, number> = { common: 0, good: 1, rare: 2, epic: 3 };
interface AttrBonus { str?: number; agi?: number; con?: number; wit?: number }
interface Equipment {
id: string; name: string; desc: string; cost: number; rank: number;
category: GearCategory; slot: GearSlot;
atk: number; def: number;
bonus: AttrBonus;
weaponType?: WeaponType; // 武器種類（劍/刀/棍棒/暗器），武功綁定判定
}
interface GearInstance {
uid: string; baseId: string; name: string; slot: GearSlot; quality: Quality;
weaponType?: WeaponType;
atk: number; def: number; bonus: AttrBonus;
affixLabel?: string;
crit: number; dodge: number; hpBonus: number; mpRegen: number;
resist: Partial<Record<StatusType, number>>;
sellPrice: number;
}
const AFFIXES: { label: string; apply: (g: GearInstance) => void }[] = [
{ label: "鋒利（暴擊率 +3%）", apply: (g) => { g.crit += 0.03; } },
{ label: "輕靈（閃避率 +3%）", apply: (g) => { g.dodge += 0.03; } },
{ label: "堅韌（氣血上限 +20）", apply: (g) => { g.hpBonus += 20; } },
{ label: "聚氣（戰鬥內力回復 +1）", apply: (g) => { g.mpRegen += 1; } },
{ label: "避毒（中毒機率 -30%）", apply: (g) => { g.resist.poison = (g.resist.poison ?? 0) + 0.3; } },
{ label: "定穴（麻痺機率 -30%）", apply: (g) => { g.resist.paralyze = (g.resist.paralyze ?? 0) + 0.3; } },
{ label: "護脈（內傷機率 -30%）", apply: (g) => { g.resist.internal = (g.resist.internal ?? 0) + 0.3; } },
{ label: "止血（流血機率 -30%）", apply: (g) => { g.resist.bleed = (g.resist.bleed ?? 0) + 0.3; } },
];
let gearUid = 1;
function makeGearInstance(base: Equipment, quality: Quality, weaponTypeOverride?: WeaponType): GearInstance {
const qt = QUALITY_TIER[quality];
const inst: GearInstance = {
uid: `g${Date.now().toString(36)}-${gearUid++}`,
baseId: base.id, name: base.name, slot: base.slot, quality,
weaponType: weaponTypeOverride ?? base.weaponType,
atk: base.atk > 0 ? base.atk + qt : 0,
def: base.def > 0 ? base.def + Math.ceil(qt / 2) : 0,
bonus: { ...base.bonus },
crit: 0, dodge: 0, hpBonus: 0, mpRegen: 0, resist: {},
sellPrice: Math.max(3, Math.round(base.cost * (0.35 + qt * 0.45))),
};
if (quality === "epic") {
const keys = Object.keys(inst.bonus) as (keyof AttrBonus)[];
if (keys.length) { const k = pick(keys); inst.bonus[k] = (inst.bonus[k] ?? 0) + 1; }
}
const affixChance = quality === "epic" ? 1 : quality === "rare" ? 0.65 : quality === "good" ? 0.15 : 0;
if (Math.random() < affixChance) {
const affix = pick(AFFIXES);
affix.apply(inst);
inst.affixLabel = affix.label;
}
return inst;
}
function gearBonusText(b: AttrBonus): string {
const parts: string[] = [];
if (b.str) parts.push(`臂力+${b.str}`);
if (b.agi) parts.push(`身法+${b.agi}`);
if (b.con) parts.push(`根骨+${b.con}`);
if (b.wit) parts.push(`悟性+${b.wit}`);
return parts.join(" ");
}
function gearInstanceText(inst: GearInstance): string {
const parts: string[] = [];
if (inst.slot === "weapon" && inst.weaponType) parts.push(`${WEAPON_TYPE_LABEL[inst.weaponType]}類武器`);
if (inst.atk > 0) parts.push(`攻擊+${inst.atk}`);
if (inst.def > 0) parts.push(`防禦+${inst.def}`);
const bt = gearBonusText(inst.bonus);
if (bt) parts.push(bt);
if (inst.affixLabel) parts.push(inst.affixLabel);
return parts.join(" · ") || "無附加能力";
}
/* 目前穿戴裝備的總合能力 */
function gearStats(g: GameState): { atk: number; def: number; crit: number; dodge: number; hpBonus: number; mpRegen: number; resist: Partial<Record<StatusType, number>> } {
const total = { atk: 0, def: 0, crit: 0, dodge: 0, hpBonus: 0, mpRegen: 0, resist: {} as Partial<Record<StatusType, number>> };
for (const slot of EQUIP_SLOTS) {
const uid = g.equippedGear[slot];
const inst = uid ? g.gearBag.find((x) => x.uid === uid) : undefined;
if (!inst) continue;
total.atk += inst.atk; total.def += inst.def; total.crit += inst.crit;
total.dodge += inst.dodge; total.hpBonus += inst.hpBonus; total.mpRegen += inst.mpRegen;
for (const [k, v] of Object.entries(inst.resist) as [StatusType, number][])
total.resist[k] = Math.min(1, (total.resist[k] ?? 0) + v);
}
return total;
}
function equippedInstance(g: GameState, slot: EquipSlot): GearInstance | undefined {
const uid = g.equippedGear[slot];
return uid ? g.gearBag.find((x) => x.uid === uid) : undefined;
}
function isEquipped(g: GameState, inst: GearInstance): boolean {
return EQUIP_SLOTS.some((slot) => g.equippedGear[slot] === inst.uid);
}
/* 手上武器的種類（決定用哪個招式欄位）；無武器或拳掌類武器回傳 fist */
function currentWeaponType(g: GameState): WeaponSlotKey {
const inst = equippedInstance(g, "weapon");
if (!inst) return "fist";
const wt = inst.weaponType ?? gearOf(inst.baseId)?.weaponType;
return wt && wt !== "none" ? wt : "fist";
}
function currentWeaponSlot(g: GameState): WeaponSlotKey {
if (g.disarmedRounds > 0 || g.weaponMode === "fist") return "fist";
return currentWeaponType(g);
}
/* 門派裝備兌換：以貢獻向藏經閣／庫房換取。 */
const EQUIPMENT: Equipment[] = [
{ id: "cloth", name: "外門弟子服", desc: "師門發的弟子服，耐磨保暖。", cost: 30, rank: 0, category: "armor", slot: "clothes", atk: 0, def: 1, bonus: { con: 1 } },
{ id: "sect_pants", name: "弟子褲", desc: "師門弟子褲，結實耐穿。", cost: 30, rank: 0, category: "armor", slot: "pants", atk: 0, def: 1, bonus: {} },
{ id: "sect_shoes", name: "弟子布鞋", desc: "輕便的弟子布鞋。", cost: 30, rank: 0, category: "armor", slot: "shoes", atk: 0, def: 0, bonus: { agi: 1 } },
{ id: "weapon1", name: "門派精鋼兵器", desc: "師門鑄造的精鋼兵器，趁手鋒利。", cost: 80, rank: 1, category: "weapon", slot: "weapon", atk: 4, def: 0, bonus: { str: 2 } },
{ id: "armor1", name: "金絲軟甲", desc: "金絲編織的軟甲，刀劍難傷。", cost: 200, rank: 2, category: "armor", slot: "clothes", atk: 0, def: 3, bonus: { con: 3 } },
{ id: "token", name: "門派玉佩", desc: "刻有門派徽記的玉佩，凝神靜氣。", cost: 350, rank: 2, category: "misc", slot: "necklace", atk: 0, def: 0, bonus: { wit: 2, agi: 1 } },
{ id: "weapon2", name: "鎮派兵器", desc: "師門鎮派之寶，寒光逼人。", cost: 700, rank: 3, category: "weapon", slot: "weapon", atk: 7, def: 0, bonus: { str: 4, agi: 2 } },
];

/* ================= 背包物品 / 材料 / 打工 / 商店 =================
   飽食與口渴會隨行動下降，降到一定程度以文字描述提醒，
   玩家手動到背包吃東西、喝水（不自動進食）。 */
interface ItemDef {
id: string; name: string; price: number; desc: string;
satiety?: number; thirst?: number; hp?: number; mp?: number;
cure?: StatusType | "all"; material?: boolean;
}
const ITEMS: Record<string, ItemDef> = {
bun: { id: "bun", name: "饅頭", price: 3, satiety: 35, desc: "白胖饅頭，充飢實在。飽食 +35。" },
meat: { id: "meat", name: "醬燒肉", price: 9, satiety: 70, hp: 15, desc: "客棧招牌醬燒肉，香氣撲鼻。飽食 +70，氣血 +15。" },
water: { id: "water", name: "水囊", price: 2, thirst: 45, desc: "裝滿清水的皮水囊。口渴值 +45，越高越不渴（喝完即空）。" },
tea: { id: "tea", name: "清茶", price: 5, thirst: 65, mp: 8, desc: "一壺清茶，解渴又提神。口渴值 +65（越高越不渴），內力 +8。" },
lockpick_tool: { id: "lockpick_tool", name: "撬鎖鐵絲", price: 25, desc: "開鎖用的鐵絲工具，學了開鎖技能後撬寶箱更順手（不消耗）。" },
antidote: { id: "antidote", name: "解毒丹", price: 25, cure: "poison", desc: "解毒丹藥，服用解除中毒。藥鋪有售，煉藥也可煉製。" },
hemostat: { id: "hemostat", name: "止血散", price: 18, cure: "bleed", desc: "外敷止血藥粉，使用解除流血（金創藥也能止血）。" },
yangqi: { id: "yangqi", name: "養氣丹", price: 30, cure: "internal", desc: "溫養經脈的丹藥，服用解除內傷。" },
dahuan: { id: "dahuan", name: "大還丹", price: 200, cure: "all", hp: 9999, desc: "療傷聖藥，解除全部異常狀態並回復大量氣血。煉藥高階圖紙才能煉製。" },
treasure_chest: { id: "treasure_chest", name: "上鎖的寶箱", price: 0, desc: "野外怪物身上搜到的上鎖寶箱。在背包開啟：需開鎖技能撬開，或以深厚內力震開。" },
/* 製作材料：野外掉落依怪物種類分配，也可向商人買賣 */
herb: { id: "herb", name: "草藥", price: 8, material: true, desc: "療傷草藥，煉藥材料。竹林可採，藥鋪有售。" },
lingherb: { id: "lingherb", name: "靈藥", price: 40, material: true, desc: "品相極佳的靈藥，高階煉藥材料。險地與寶箱偶得。" },
wolf_pelt: { id: "wolf_pelt", name: "狼皮", price: 15, material: true, desc: "完整的狼皮，裁縫材料。野狼掉落。" },
wolf_fang: { id: "wolf_fang", name: "狼牙", price: 12, material: true, desc: "鋒利的狼牙，巧匠做項鍊的材料。野狼掉落。" },
boar_tusk: { id: "boar_tusk", name: "野豬獠牙", price: 14, material: true, desc: "堅硬的獠牙，巧匠材料。野豬掉落。" },
beast_bone: { id: "beast_bone", name: "獸骨", price: 6, material: true, desc: "野獸骨頭，巧匠材料。野獸掉落。" },
dog_tooth: { id: "dog_tooth", name: "犬牙", price: 5, material: true, desc: "野狗的牙，巧匠材料。" },
snake_gall: { id: "snake_gall", name: "蛇膽", price: 35, material: true, desc: "清熱解毒的蛇膽，煉藥材料。毒蛇掉落。" },
venom_fang: { id: "venom_fang", name: "毒牙", price: 18, material: true, desc: "帶毒的獠牙，煉藥與巧匠材料。毒蛇、毒蜘蛛掉落。" },
spider_silk: { id: "spider_silk", name: "蛛絲", price: 16, material: true, desc: "堅韌的蛛絲，裁縫材料。毒蜘蛛掉落。" },
venom_sac: { id: "venom_sac", name: "毒囊", price: 22, material: true, desc: "毒物的毒囊，煉藥材料。毒蜘蛛掉落。" },
iron_ore: { id: "iron_ore", name: "鐵礦石", price: 10, material: true, desc: "鍛造材料。鐵匠鋪有售，山賊身上也搜得到。" },
fine_iron: { id: "fine_iron", name: "精鐵", price: 45, material: true, desc: "精煉過的鐵，高階鍛造材料。" },
wood: { id: "wood", name: "木材", price: 6, material: true, desc: "鍛造與巧匠材料。市集有售。" },
cloth_mat: { id: "cloth_mat", name: "布料", price: 9, material: true, desc: "裁縫材料。市集裁縫娘有售。" },
leather: { id: "leather", name: "皮革", price: 14, material: true, desc: "鞣製好的皮革，裁縫材料。" },
silk: { id: "silk", name: "絲綢", price: 35, material: true, desc: "上等絲綢，高階裁縫材料。" },
jade: { id: "jade", name: "玉石", price: 60, material: true, desc: "溫潤玉石，巧匠做飾品的材料。" },
gem_shard: { id: "gem_shard", name: "寶石碎片", price: 55, material: true, desc: "閃亮的寶石碎片，高階巧匠材料。Boss 與寶箱偶得。" },
gold_thread: { id: "gold_thread", name: "金線", price: 80, material: true, desc: "金線，高階裁縫與巧匠材料。" },
snow_lotus: { id: "snow_lotus", name: "雪蓮", price: 70, material: true, desc: "雪山特產的雪蓮，高階煉藥材料。雪山一帶掉落與採集。" },
cold_jade: { id: "cold_jade", name: "寒玉", price: 75, material: true, desc: "古墓寒玉礦脈產的寒玉，巧匠材料，觸手冰涼。" },
jade_honey: { id: "jade_honey", name: "玉蜂蜜", price: 45, material: true, desc: "玉蜂釀的蜜，煉藥材料，解毒效果佳。" },
tang_poison: { id: "tang_poison", name: "唐門毒粉", price: 55, material: true, desc: "唐門特製毒粉，煉藥與暗器製作材料。蜀地毒物掉落。" },
scorpion_tail: { id: "scorpion_tail", name: "蠍尾", price: 40, material: true, desc: "沙蠍的毒尾，煉藥材料。荒漠沙蠍掉落。" },
desert_herb: { id: "desert_herb", name: "沙棘", price: 30, material: true, desc: "荒漠綠洲的沙棘，煉藥材料。" },
lake_pearl: { id: "lake_pearl", name: "湖珠", price: 85, material: true, desc: "青蘆湖產的湖珠，巧匠做飾品的材料。" },
fire_token_shard: { id: "fire_token_shard", name: "聖火令碎片", price: 90, material: true, desc: "明教聖火令的碎片，鍛造材料，隱隱透著熱氣。" },
};
function sellPriceOfItem(id: string): number {
const item = ITEMS[id];
if (!item || item.price <= 0) return 0;
return Math.max(1, Math.floor(item.price * 0.4));
}
/* 商店裝備（買下後成為一件普通品質裝備實例，穿戴才生效） */
const SHOP_GEAR: Equipment[] = [
{ id: "iron_sword", name: "精鋼長劍", desc: "鐵匠鋪打造的精鋼長劍，劍法武功須裝備劍。", cost: 60, rank: 0, category: "weapon", slot: "weapon", atk: 3, def: 0, bonus: { str: 1 }, weaponType: "sword" },
{ id: "steel_blade", name: "鋼刀", desc: "鐵匠鋪打造的鋼刀，刀法武功須裝備刀。", cost: 60, rank: 0, category: "weapon", slot: "weapon", atk: 3, def: 0, bonus: { str: 1 }, weaponType: "blade" },
{ id: "white_staff", name: "白蠟棍", desc: "韌性十足的白蠟棍，棍棒法武功須裝備棍棒。", cost: 55, rank: 0, category: "weapon", slot: "weapon", atk: 3, def: 0, bonus: { con: 1 }, weaponType: "staff" },
{ id: "dart_pouch", name: "暗器囊", desc: "裝滿飛蝗石與鐵蓮子的暗器囊，暗器武功須裝備暗器。", cost: 55, rank: 0, category: "weapon", slot: "weapon", atk: 2, def: 0, bonus: { agi: 2 }, weaponType: "dart" },
{ id: "leather_armor", name: "牛皮護甲", desc: "厚實的牛皮護甲。", cost: 50, rank: 0, category: "armor", slot: "clothes", atk: 0, def: 2, bonus: { con: 1 } },
{ id: "cloth_pants", name: "粗布褲", desc: "結實的粗布褲。", cost: 30, rank: 0, category: "armor", slot: "pants", atk: 0, def: 1, bonus: {} },
{ id: "light_boots", name: "輕便快靴", desc: "跑江湖的快靴。", cost: 50, rank: 0, category: "armor", slot: "shoes", atk: 0, def: 0, bonus: { agi: 1 } },
{ id: "leather_helmet", name: "皮盔", desc: "護頭的皮盔。", cost: 40, rank: 0, category: "armor", slot: "helmet", atk: 0, def: 1, bonus: {} },
{ id: "cloth_gloves", name: "布手套", desc: "耐磨的布手套。", cost: 35, rank: 0, category: "armor", slot: "gloves", atk: 0, def: 1, bonus: {} },
{ id: "jade_necklace", name: "玉墜", desc: "溫潤的玉墜，凝神靜氣。", cost: 80, rank: 0, category: "misc", slot: "necklace", atk: 0, def: 0, bonus: { wit: 1 } },
{ id: "copper_ring", name: "銅戒指", desc: "樸實的銅戒指。", cost: 70, rank: 0, category: "misc", slot: "ring", atk: 0, def: 0, bonus: { str: 1 } },
{ id: "silver_ring", name: "銀戒指", desc: "精巧的銀戒指。", cost: 90, rank: 0, category: "misc", slot: "ring", atk: 0, def: 0, bonus: { agi: 1 } },
];
/* 掉落／製作專用裝備底材（依怪物種類合理分配） */
const DROP_GEAR: Equipment[] = [
{ id: "bandit_blade", name: "鬼頭刀", desc: "山賊用的鬼頭刀，刀口帶血。刀類武器。", cost: 70, rank: 0, category: "weapon", slot: "weapon", atk: 4, def: 0, bonus: { str: 1 }, weaponType: "blade" },
{ id: "bamboo_staff", name: "竹棒", desc: "丐幫弟子常用的竹棒。棍棒類武器。", cost: 65, rank: 0, category: "weapon", slot: "weapon", atk: 3, def: 0, bonus: { agi: 1 }, weaponType: "staff" },
{ id: "iron_dart", name: "鐵蓮子", desc: "江湖人用的鐵蓮子暗器。暗器類武器。", cost: 70, rank: 0, category: "weapon", slot: "weapon", atk: 3, def: 0, bonus: { agi: 1 }, weaponType: "dart" },
{ id: "fine_sword", name: "精鋼劍", desc: "江湖人用的精鋼劍。劍類武器。", cost: 110, rank: 0, category: "weapon", slot: "weapon", atk: 5, def: 0, bonus: { agi: 1 }, weaponType: "sword" },
{ id: "xuantie_sword", name: "玄鐵劍", desc: "玄鐵鑄成的重劍，無鋒卻勢大力沉。特殊圖紙才能打造。劍類武器。", cost: 400, rank: 0, category: "weapon", slot: "weapon", atk: 8, def: 0, bonus: { str: 3 }, weaponType: "sword" },
{ id: "steel_helmet", name: "鋼鐵頭盔", desc: "鍛造的鋼鐵頭盔。", cost: 90, rank: 0, category: "armor", slot: "helmet", atk: 0, def: 2, bonus: { con: 1 } },
{ id: "steel_gloves", name: "鋼鐵手套", desc: "鍛造的鋼鐵手套。", cost: 90, rank: 0, category: "armor", slot: "gloves", atk: 0, def: 2, bonus: { str: 1 } },
{ id: "cloth_clothes", name: "粗布衣", desc: "裁縫縫製的粗布衣。", cost: 35, rank: 0, category: "armor", slot: "clothes", atk: 0, def: 1, bonus: {} },
{ id: "boar_pants", name: "野豬皮褲", desc: "野豬皮縫製的褲子，厚實耐磨。", cost: 80, rank: 0, category: "armor", slot: "pants", atk: 0, def: 2, bonus: { con: 1 } },
{ id: "leather_boots", name: "皮靴", desc: "裁縫縫製的皮靴。", cost: 60, rank: 0, category: "armor", slot: "shoes", atk: 0, def: 1, bonus: { agi: 1 } },
{ id: "spider_gloves", name: "蛛絲手套", desc: "蛛絲編織的手套，輕若無物。特殊圖紙才能縫製。", cost: 180, rank: 0, category: "armor", slot: "gloves", atk: 0, def: 1, bonus: { agi: 2 } },
{ id: "gold_silk_clothes", name: "金絲衣", desc: "金絲與絲綢織成的衣裳，刀劍難傷。", cost: 350, rank: 0, category: "armor", slot: "clothes", atk: 0, def: 3, bonus: { con: 2, wit: 1 } },
{ id: "wolf_fang_necklace", name: "狼牙項鍊", desc: "狼牙串成的項鍊，帶著野性。", cost: 60, rank: 0, category: "misc", slot: "necklace", atk: 0, def: 0, bonus: { str: 1 } },
{ id: "venom_pendant", name: "毒牙墜", desc: "毒牙磨成的墜子，以毒攻毒。", cost: 70, rank: 0, category: "misc", slot: "necklace", atk: 0, def: 0, bonus: { agi: 1 } },
{ id: "bone_ring", name: "骨戒指", desc: "獸骨磨成的戒指。", cost: 45, rank: 0, category: "misc", slot: "ring", atk: 0, def: 0, bonus: { con: 1 } },
{ id: "gem_ring", name: "寶石戒指", desc: "鑲著寶石碎片的戒指，流光溢彩。特殊圖紙才能製作。", cost: 300, rank: 0, category: "misc", slot: "ring", atk: 0, def: 0, bonus: { wit: 2, agi: 1 } },
{ id: "gold_necklace", name: "金線項鍊", desc: "金線編織的項鍊，貴氣逼人。", cost: 320, rank: 0, category: "misc", slot: "necklace", atk: 0, def: 0, bonus: { wit: 2, con: 1 } },
];
function gearOf(id: string): Equipment | undefined {
return EQUIPMENT.find((e) => e.id === id) ?? SHOP_GEAR.find((e) => e.id === id) ?? DROP_GEAR.find((e) => e.id === id);
}
/* 裝備屬性只計算目前穿戴的各部位（屬性烘焙進 attrs，換裝時增減）： */
function applyGearBonus(g: GameState, bonus: AttrBonus, sign: 1 | -1) {
g.attrs = {
str: g.attrs.str + sign * (bonus.str ?? 0),
agi: g.attrs.agi + sign * (bonus.agi ?? 0),
con: g.attrs.con + sign * (bonus.con ?? 0),
wit: g.attrs.wit + sign * (bonus.wit ?? 0),
};
}
/* 把一件裝備實例穿上（直接改 g）：卸下同部位舊裝備的屬性，加上新裝備的。
   戒指自動裝到空的戒指欄位，兩格都滿時換下戒指一。 */
function equipGearInPlace(g: GameState, inst: GearInstance, target?: EquipSlot) {
const slot: EquipSlot = target ?? (inst.slot === "ring"
? (!g.equippedGear.ring1 ? "ring1" : !g.equippedGear.ring2 ? "ring2" : "ring1")
: inst.slot);
if (g.equippedGear[slot] === inst.uid) return;
const oldUid = g.equippedGear[slot];
const old = oldUid ? g.gearBag.find((x) => x.uid === oldUid) : undefined;
if (old) applyGearBonus(g, old.bonus, -1);
/* 若此實例原本裝在另一格（戒指換格），先卸下 */
for (const s2 of EQUIP_SLOTS) if (s2 !== slot && g.equippedGear[s2] === inst.uid) g.equippedGear[s2] = null;
applyGearBonus(g, inst.bonus, 1);
g.equippedGear[slot] = inst.uid;
g.hp = Math.min(g.hp, maxHpOf(g));
g.mp = Math.min(g.mp, maxMpOf(g));
}
function unequipGearInPlace(g: GameState, inst: GearInstance) {
for (const slot of EQUIP_SLOTS) {
if (g.equippedGear[slot] === inst.uid) {
applyGearBonus(g, inst.bonus, -1);
g.equippedGear[slot] = null;
}
}
g.hp = Math.min(g.hp, maxHpOf(g));
g.mp = Math.min(g.mp, maxMpOf(g));
}
/* 品質擲骰：普通怪只掉普通／精良，精英掉精良／稀有，
   極品只在 Boss 身上掉落（製作一樣能做出極品，兩條路都通）。 */
function rollDropQuality(tier: FoeTier): Quality {
const r = Math.random();
if (tier === "boss") return r < 0.45 ? "epic" : "rare";
if (tier === "elite") return r < 0.4 ? "rare" : "good";
return r < 0.15 ? "good" : "common";
}
function rollChestQuality(rarity: CaveRarity): Quality {
const r = Math.random();
if (rarity === "legendary") return r < 0.35 ? "epic" : "rare";
if (rarity === "rare") return r < 0.5 ? "rare" : "good";
if (rarity === "uncommon") return r < 0.35 ? "rare" : r < 0.8 ? "good" : "common";
return r < 0.3 ? "good" : "common";
}

/* ================= 小說式動作敘述 =================
   每個動作都像小說在敘事：自己看到第二人稱「你拿起了一把鐵劍」；
   未來多人版同一張地圖的其他玩家，則看到第三人稱「傅青山拿起了一把鐵劍」——
   同一函式以 isSelf 切換主語，屆時把敘述廣播給同地圖玩家即可沿用。 */
interface ActorRef { name: string; isSelf: boolean }
function actorSubject(a: ActorRef): string {
return a.isSelf ? "你" : a.name;
}
function equipGearLine(a: ActorRef, eq: { name: string; slot: GearSlot }): string {
const subj = actorSubject(a);
if (eq.slot === "weapon")
return eq.name.includes("劍")
? `${subj}拿起了「${eq.name}」，掂了掂分量，順手挽了個劍花，寒光一閃。`
: `${subj}拿起了「${eq.name}」，揮了兩下，頗為趁手。`;
if (eq.slot === "shoes") return `${subj}換上了「${eq.name}」，原地蹦了兩下，腳步輕快了許多。`;
if (eq.slot === "necklace" || eq.slot === "ring") return `${subj}戴上了「${eq.name}」，對著水面照了照，頗為滿意。`;
if (eq.slot === "helmet") return `${subj}戴上了「${eq.name}」，繫緊盔帶，敲了敲盔面。`;
if (eq.slot === "gloves") return `${subj}戴上了「${eq.name}」，活動了一下手指。`;
if (eq.slot === "pants") return `${subj}換上了「${eq.name}」，繫緊褲帶，踢了踢腿。`;
return `${subj}穿上了「${eq.name}」，整了整衣襟。`;
}
function unequipGearLine(a: ActorRef, eq: { name: string; slot: GearSlot }): string {
const subj = actorSubject(a);
return eq.slot === "weapon"
? `${subj}把「${eq.name}」收回背包，活動了一下手腕。`
: eq.slot === "necklace" || eq.slot === "ring"
? `${subj}摘下了「${eq.name}」，小心收進背包。`
: `${subj}脫下了「${eq.name}」，摺好放回背包。`;
}
function useItemLine(a: ActorRef, item: ItemDef): string {
const subj = actorSubject(a);
switch (item.id) {
case "bun": return `${subj}從背包裡摸出一個饅頭，掰開來大口啃著，越嚼越香。`;
case "meat": return `${subj}取出醬燒肉，撕下一大塊送入口中，油香四溢，吃得滿嘴是油。`;
case "water": return `${subj}解下水囊，仰頭咕嘟咕嘟灌了幾大口清水，喉嚨舒暢多了。`;
case "tea": return `${subj}捧起清茶慢慢啜飲，茶香沁入心脾，精神為之一振。`;
default: return item.satiety ? `${subj}拿出「${item.name}」吃了起來。` : `${subj}拿出「${item.name}」喝了下去。`;
}
}
function potionLine(a: ActorRef): string {
return `${actorSubject(a)}拔開瓶塞，把金創藥一口服下，藥力化開，傷口漸漸止血。`;
}
/* 各地商店販售清單（itemId 或 gearId 或 "potion" 金創藥） */
const SHOPS: Record<string, string[]> = {
inn: ["bun", "meat", "water", "tea"],
market: ["bun", "water", "tea", "lockpick_tool", "dart_pouch", "light_boots", "cloth_pants", "cloth_gloves", "cloth_mat", "leather", "wood", "silk", "copper_ring"],
blacksmith: ["iron_sword", "steel_blade", "white_staff", "dart_pouch", "leather_armor", "cloth_pants", "light_boots", "leather_helmet", "cloth_gloves", "iron_ore", "fine_iron", "leather", "water"],
pharmacy: ["potion", "antidote", "hemostat", "yangqi", "herb", "tea"],
wuguan: ["bun", "water"],
academy: ["bun", "tea"],
shaolin_outer: ["bun", "water", "potion", "antidote"],
wudang_outer: ["bun", "tea", "potion", "antidote"],
huashan_outer: ["bun", "meat", "water", "potion", "antidote"],
emei_outer: ["bun", "tea", "potion", "antidote", "herb"],
gaibang_outer: ["bun", "water"],
tea_shed: ["bun", "tea", "water"],
hansong_yi: ["bun", "meat", "water", "tea", "potion", "antidote", "steel_blade", "leather_armor", "light_boots"],
huangsha_yi: ["bun", "meat", "water", "tea", "potion", "antidote", "steel_blade", "dart_pouch", "leather_armor"],
zhongnan_town: ["bun", "meat", "water", "tea", "potion", "antidote", "herb", "iron_sword"],
qinglu_town: ["bun", "meat", "water", "tea", "potion", "antidote", "dart_pouch", "cloth_mat", "silk"],
tang_town: ["bun", "water", "tea", "potion", "antidote", "dart_pouch", "herb", "tang_poison"],
luoshui_ferry: ["bun", "meat", "water", "tea", "potion", "iron_sword", "steel_blade", "white_staff", "dart_pouch"],
fish_village: ["bun", "water", "tea"],
oasis: ["bun", "water", "desert_herb"],
yaotian: ["herb", "tang_poison", "antidote", "water"],
xueshan_outer: ["bun", "meat", "water", "potion", "antidote", "steel_blade"],
gumu_outer: ["bun", "tea", "potion", "antidote", "herb", "iron_sword"],
tangmen_outer: ["bun", "water", "potion", "antidote", "dart_pouch", "tang_poison"],
mingjiao_outer: ["bun", "meat", "water", "potion", "antidote", "steel_blade"],
xiaoyao_outer: ["bun", "tea", "potion", "antidote"],
};
/* 商人稱呼（買／賣介面用） */
const MERCHANT_NAME: Record<string, string> = {
inn: "客棧掌櫃", market: "雜貨掌櫃與裁縫娘", blacksmith: "鐵匠老周", pharmacy: "老郎中",
wuguan: "武館伙房", academy: "書院伙房",
shaolin_outer: "齋堂火頭僧", wudang_outer: "齋堂道人", huashan_outer: "伙房老媽子",
emei_outer: "齋堂師姐", gaibang_outer: "熬粥的老丐",
tea_shed: "賣茶老漢", hansong_yi: "驛站雜貨商", huangsha_yi: "驛站雜貨商",
zhongnan_town: "客棧掌櫃與藥鋪", qinglu_town: "雜貨商", tang_town: "藥商與暗器匠",
luoshui_ferry: "渡口雜貨商", fish_village: "漁婦", oasis: "守泉老人", yaotian: "唐門藥農",
xueshan_outer: "伙房大娘", gumu_outer: "齋堂師姐", tangmen_outer: "伙房老媽子",
mingjiao_outer: "伙房老媽子", xiaoyao_outer: "齋堂弟子",
};
/* 製作場合：武俠階段製作必須到特定場合，不能隨身開表單製作。
   鍛造到鐵匠鋪、煉藥到藥鋪、裁縫到裁縫攤、巧匠到老乞丐處，
   各階段師父所在處也可製作。傳聞修仙之人有煉丹爐等法器可隨地煉製——那是後話。 */
const CRAFT_PLACES: Record<CraftSkillId, string[]> = {
forging: ["blacksmith", "abandoned_station", "shaolin_outer", "xueshan_outer", "mingjiao_outer", "luoshui_ferry"],
tailoring: ["market", "emei_outer", "emei_hall", "gumu_outer", "qinglu_town"],
alchemy: ["pharmacy", "deep_valley", "emei_hall", "tangmen_outer", "tang_town", "zhongnan_town"],
crafting: ["westlane", "wudang_back", "gaibang_hall", "xiaoyao_outer", "qinglu_town"],
};
const CRAFT_PLACE_LABEL: Record<CraftSkillId, string> = {
forging: "鐵匠鋪（老周鐵匠鋪等鍛造場合）",
tailoring: "裁縫攤（青石市集等裁縫場合）",
alchemy: "藥鋪（回春藥鋪等煉藥場合）",
crafting: "巧匠場合（鎮西巷口老乞丐處等）",
};
/* ================= 製作圖紙 =================
   圖紙學一次永久學會、非消耗品，有材料可一直製作。
   初階圖紙向師父拜師學藝時傳授，進階圖紙向師父購買，
   特殊圖紙只在野外 Boss 與寶箱掉落，且有學習門檻（技能等級＋讀書識字）。 */
interface Recipe {
id: string; name: string; skill: CraftSkillId;
levelReq: number; stage: number; // 0 初階 1 進階 2 高階 3 特殊（掉落）
materials: Record<string, number>;
outputGear?: string; // 裝備底材 id（品質依熟練度擲骰）
outputItem?: { id: string; qty: number }; // 物品產出（potion=金創藥）
desc: string;
blueprintPrice: number; // 向師父購買圖紙的價格（特殊圖紙不可購買）
}
const RECIPES: Recipe[] = [
{ id: "r_iron_sword", name: "鍛造精鋼長劍", skill: "forging", levelReq: 1, stage: 0, materials: { iron_ore: 3, wood: 1 }, outputGear: "iron_sword", desc: "最基本的鍛造功夫。", blueprintPrice: 0 },
{ id: "r_steel_blade", name: "鍛造鋼刀", skill: "forging", levelReq: 1, stage: 0, materials: { iron_ore: 3, wood: 1 }, outputGear: "steel_blade", desc: "打造刀類武器，刀法武功須裝備刀。", blueprintPrice: 0 },
{ id: "r_white_staff", name: "製作白蠟棍", skill: "forging", levelReq: 3, stage: 0, materials: { wood: 3 }, outputGear: "white_staff", desc: "製作棍棒類武器，棍棒法武功須裝備棍棒。", blueprintPrice: 40 },
{ id: "r_dart_pouch", name: "製作暗器囊", skill: "forging", levelReq: 5, stage: 0, materials: { iron_ore: 2, leather: 1 }, outputGear: "dart_pouch", desc: "製作暗器類武器，暗器武功須裝備暗器。", blueprintPrice: 50 },
{ id: "r_helmet", name: "鍛造皮盔", skill: "forging", levelReq: 5, stage: 0, materials: { iron_ore: 2, leather: 1 }, outputGear: "leather_helmet", desc: "鐵片綴皮的頭盔。", blueprintPrice: 60 },
{ id: "r_fine_sword", name: "鍛造精鋼劍", skill: "forging", levelReq: 15, stage: 1, materials: { fine_iron: 2, wood: 1 }, outputGear: "fine_sword", desc: "精鐵打造的利劍。", blueprintPrice: 150 },
{ id: "r_steel_helmet", name: "鍛造鋼鐵頭盔", skill: "forging", levelReq: 25, stage: 1, materials: { fine_iron: 2, leather: 1 }, outputGear: "steel_helmet", desc: "整塊鋼鐵鍛打的頭盔。", blueprintPrice: 200 },
{ id: "r_steel_gloves", name: "鍛造鋼鐵手套", skill: "forging", levelReq: 35, stage: 2, materials: { fine_iron: 3 }, outputGear: "steel_gloves", desc: "關節靈活的鋼鐵手套。", blueprintPrice: 300 },
{ id: "r_xuantie", name: "鍛造玄鐵劍", skill: "forging", levelReq: 50, stage: 3, materials: { fine_iron: 5, gem_shard: 1 }, outputGear: "xuantie_sword", desc: "特殊圖紙：玄鐵重劍的鑄法，江湖罕見。", blueprintPrice: 0 },
{ id: "r_cloth_clothes", name: "縫製粗布衣", skill: "tailoring", levelReq: 1, stage: 0, materials: { cloth_mat: 3 }, outputGear: "cloth_clothes", desc: "最基本的裁縫功夫。", blueprintPrice: 0 },
{ id: "r_cloth_pants", name: "縫製粗布褲", skill: "tailoring", levelReq: 3, stage: 0, materials: { cloth_mat: 2 }, outputGear: "cloth_pants", desc: "結實耐穿的褲子。", blueprintPrice: 50 },
{ id: "r_leather_boots", name: "縫製皮靴", skill: "tailoring", levelReq: 10, stage: 1, materials: { leather: 2, cloth_mat: 1 }, outputGear: "leather_boots", desc: "輕便合腳的皮靴。", blueprintPrice: 120 },
{ id: "r_boar_pants", name: "縫製野豬皮褲", skill: "tailoring", levelReq: 20, stage: 1, materials: { leather: 2, wolf_pelt: 1 }, outputGear: "boar_pants", desc: "厚皮縫製，防禦不俗。", blueprintPrice: 180 },
{ id: "r_spider_gloves", name: "縫製蛛絲手套", skill: "tailoring", levelReq: 40, stage: 3, materials: { spider_silk: 4, silk: 1 }, outputGear: "spider_gloves", desc: "特殊圖紙：蛛絲編織的手套，輕若無物。", blueprintPrice: 0 },
{ id: "r_gold_silk", name: "織造金絲衣", skill: "tailoring", levelReq: 60, stage: 2, materials: { silk: 3, gold_thread: 2 }, outputGear: "gold_silk_clothes", desc: "金絲與絲綢織成的寶衣。", blueprintPrice: 500 },
{ id: "r_potion", name: "煉製金創藥", skill: "alchemy", levelReq: 1, stage: 0, materials: { herb: 2 }, outputItem: { id: "potion", qty: 1 }, desc: "療傷藥，回復氣血並止血。", blueprintPrice: 0 },
{ id: "r_antidote", name: "煉製解毒丹", skill: "alchemy", levelReq: 5, stage: 0, materials: { herb: 1, venom_fang: 1 }, outputItem: { id: "antidote", qty: 1 }, desc: "以毒攻毒，解除中毒。", blueprintPrice: 80 },
{ id: "r_hemostat", name: "煉製止血散", skill: "alchemy", levelReq: 8, stage: 1, materials: { herb: 2 }, outputItem: { id: "hemostat", qty: 1 }, desc: "外敷止血，解除流血。", blueprintPrice: 100 },
{ id: "r_yangqi", name: "煉製養氣丹", skill: "alchemy", levelReq: 20, stage: 1, materials: { lingherb: 1, herb: 2 }, outputItem: { id: "yangqi", qty: 1 }, desc: "溫養經脈，解除內傷。", blueprintPrice: 200 },
{ id: "r_dahuan", name: "煉製大還丹", skill: "alchemy", levelReq: 55, stage: 3, materials: { lingherb: 2, snake_gall: 1, gem_shard: 1 }, outputItem: { id: "dahuan", qty: 1 }, desc: "特殊圖紙：療傷聖藥的煉法。", blueprintPrice: 0 },
{ id: "r_bone_ring", name: "製作骨戒指", skill: "crafting", levelReq: 1, stage: 0, materials: { beast_bone: 2 }, outputGear: "bone_ring", desc: "獸骨磨製的戒指。", blueprintPrice: 0 },
{ id: "r_wolf_necklace", name: "製作狼牙項鍊", skill: "crafting", levelReq: 6, stage: 0, materials: { wolf_fang: 2, wood: 1 }, outputGear: "wolf_fang_necklace", desc: "狼牙串成的項鍊。", blueprintPrice: 70 },
{ id: "r_venom_pendant", name: "製作毒牙墜", skill: "crafting", levelReq: 12, stage: 1, materials: { venom_fang: 2 }, outputGear: "venom_pendant", desc: "毒牙磨成的墜子。", blueprintPrice: 130 },
{ id: "r_jade_necklace", name: "製作玉墜", skill: "crafting", levelReq: 18, stage: 1, materials: { jade: 1, silk: 1 }, outputGear: "jade_necklace", desc: "溫潤玉墜，凝神靜氣。", blueprintPrice: 180 },
{ id: "r_silver_ring", name: "製作銀戒指", skill: "crafting", levelReq: 28, stage: 2, materials: { fine_iron: 1, jade: 1 }, outputGear: "silver_ring", desc: "精巧的銀戒指。", blueprintPrice: 280 },
{ id: "r_gem_ring", name: "製作寶石戒指", skill: "crafting", levelReq: 50, stage: 3, materials: { gem_shard: 2, gold_thread: 1 }, outputGear: "gem_ring", desc: "特殊圖紙：鑲寶石戒指的做法。", blueprintPrice: 0 },
{ id: "r_gold_necklace", name: "製作金線項鍊", skill: "crafting", levelReq: 60, stage: 2, materials: { gold_thread: 2, jade: 1 }, outputGear: "gold_necklace", desc: "金線編織的項鍊。", blueprintPrice: 500 },
{ id: "r_snow_yangqi", name: "煉製雪蓮養氣丹", skill: "alchemy", levelReq: 35, stage: 2, materials: { snow_lotus: 1, lingherb: 1 }, outputItem: { id: "yangqi", qty: 2 }, desc: "雪蓮入藥的養氣丹，溫養經脈。圖紙典籍藏於各派藏經閣高層。", blueprintPrice: 450 },
{ id: "r_honey_antidote", name: "煉製玉蜂蜜解毒丹", skill: "alchemy", levelReq: 30, stage: 2, materials: { jade_honey: 2, herb: 1 }, outputItem: { id: "antidote", qty: 2 }, desc: "玉蜂蜜調製的解毒丹。圖紙典籍藏於各派藏經閣高層。", blueprintPrice: 400 },
{ id: "r_pearl_ring", name: "製作湖珠戒指", skill: "crafting", levelReq: 45, stage: 2, materials: { lake_pearl: 2, gold_thread: 1 }, outputGear: "gem_ring", desc: "湖珠鑲嵌的戒指，流光溢彩。圖紙典籍藏於各派藏經閣高層。", blueprintPrice: 500 },
{ id: "r_cold_jade_pendant", name: "製作寒玉墜", skill: "crafting", levelReq: 40, stage: 2, materials: { cold_jade: 2, silk: 1 }, outputGear: "jade_necklace", desc: "寒玉磨成的墜子，凝神靜氣。圖紙典籍藏於各派藏經閣高層。", blueprintPrice: 450 },
{ id: "r_poison_dart", name: "製作淬毒暗器囊", skill: "forging", levelReq: 35, stage: 2, materials: { tang_poison: 2, fine_iron: 1, leather: 1 }, outputGear: "dart_pouch", desc: "淬了唐門毒粉的暗器囊。圖紙典籍藏於各派藏經閣高層。", blueprintPrice: 450 },
{ id: "r_fire_blade", name: "鍛造聖火刀", skill: "forging", levelReq: 45, stage: 2, materials: { fire_token_shard: 2, fine_iron: 2 }, outputGear: "bandit_blade", desc: "聖火令碎片鍛成的刀，刀身隱隱透熱。圖紙典籍藏於各派藏經閣高層。", blueprintPrice: 500 },
];
/* 製作品質擲骰：熟練度越高，品質越好；極品靠製作也做得出來（需熟練度夠高）。 */
function rollCraftQuality(skillLv: number): Quality {
const r = Math.random();
const epicChance = skillLv >= 60 ? Math.min(0.18, (skillLv - 50) * 0.004) : 0;
const rareChance = Math.min(0.45, 0.05 + skillLv * 0.006);
const goodChance = Math.min(0.6, 0.25 + skillLv * 0.008);
if (r < epicChance) return "epic";
if (r < epicChance + rareChance) return "rare";
if (r < epicChance + rareChance + goodChance) return "good";
return "common";
}
const POTION_PRICE = 12;
/* 打工點：新手賺銀兩之處。打工消耗飽食與口渴，工錢隨機；
   門派外院的活計，本門弟子另得門派貢獻。 */
interface JobDef {
roomId: string; name: string; boss: string; wage: [number, number];
desc: string; lines: string[];
skillId?: string; // 打工順帶精進的技能
sectOuter?: SectId;
}
const JOBS: Record<string, JobDef> = {
blacksmith: { roomId: "blacksmith", name: "幫忙打鐵", boss: "鐵匠老周", wage: [10, 16], desc: "拉風箱、掄大錘，幫老周打鐵。", lines: ["你掄起大錘，一錘一錘砸在燒紅的鐵胚上，火星四濺。", "你拉著風箱，爐火呼呼作響，老周點頭稱讚。", "你幫忙淬火磨刃，忙得滿頭大汗。"] },
inn: { roomId: "inn", name: "客棧跑堂", boss: "掌櫃的", wage: [7, 11], desc: "端茶送水、招呼客人。", lines: ["你端著托盤在桌間穿梭，招呼南來北往的客人。", "你擦桌掃地、添茶倒水，聽了一耳朵江湖消息。"] },
pharmacy: { roomId: "pharmacy", name: "藥鋪搗藥", boss: "老郎中", wage: [8, 12], desc: "搗藥、曬藥、包藥，順帶學點醫理。", lines: ["你坐在藥碾前，一下一下碾著草藥。", "你幫老郎中曬藥包藥，記下了幾味藥材的性子。"] },
market: { roomId: "market", name: "市集扛貨", boss: "雜貨掌櫃", wage: [9, 14], desc: "搬箱扛貨，賣力氣賺錢。", lines: ["你扛起一箱雜貨，穩穩送到攤位後頭。", "你來回搬運米糧布匹，汗流浹背。"] },
wuguan: { roomId: "wuguan", name: "武館陪練", boss: "武館教頭", wage: [6, 10], skillId: "basic", desc: "陪學員對練基本拳腳。", lines: ["你陪學員拆招對練，拳來腳往。", "教頭讓你示範基本拳腳，學員們看得認真。"] },
academy: { roomId: "academy", name: "書院抄書", boss: "老夫子", wage: [8, 12], skillId: "literacy", desc: "替書院抄寫書卷（需已啟蒙讀書識字）。", lines: ["你伏案抄書，一筆一畫工工整整。", "你抄了一下午書，字也認得更熟了。"] },
shaolin_outer: { roomId: "shaolin_outer", name: "外院挑水劈柴", boss: "管事僧慧真", wage: [6, 10], sectOuter: "shaolin", desc: "少林外院雜役：挑水、劈柴、掃地。", lines: ["你挑著兩桶水上山，步步扎實。", "你劈了一堆柴，又把外院掃得乾乾淨淨。"] },
wudang_outer: { roomId: "wudang_outer", name: "外院掃階挑水", boss: "外院管事清源", wage: [6, 10], sectOuter: "wudang", desc: "武當外院雜役：掃石階、挑水、看藥圃。", lines: ["你掃淨長長的石階，松針落了一地又掃。", "你挑水澆灌藥圃，忙了一上午。"] },
huashan_outer: { roomId: "huashan_outer", name: "外院劈柴挑水", boss: "外院管事施青山", wage: [6, 10], sectOuter: "huashan", desc: "華山外院雜役：劈柴、挑水、打理劍坪。", lines: ["你在半山腰劈柴，山風吹得衣衫獵獵。", "你挑水上山，腳下雲海翻騰。"] },
emei_outer: { roomId: "emei_outer", name: "外院採藥挑水", boss: "外院管事靜安", wage: [6, 10], sectOuter: "emei", desc: "峨嵋外院雜役：採藥、挑水、照料藥圃。", lines: ["你跟著師姐採藥，認了幾味草藥。", "你挑水澆花，把外院打理得井井有條。"] },
gaibang_outer: { roomId: "gaibang_outer", name: "外院跑腿探消息", boss: "外院管事小六子", wage: [6, 10], sectOuter: "gaibang", desc: "丐幫外院雜役：跑腿、探聽消息、熬粥。", lines: ["你跑遍鎮子打聽消息，腿都快跑斷了。", "你守著大鍋熬粥，分給來往的幫眾。"] },
xueshan_outer: { roomId: "xueshan_outer", name: "外院劈柴挑水", boss: "外院管事白小樓", wage: [8, 13], sectOuter: "xueshan", desc: "雪山外院雜役：劈柴、挑水、掃雪。", lines: ["你在風雪中劈柴，寒氣逼人。", "你掃淨外院積雪，又挑了兩擔水。"] },
gumu_outer: { roomId: "gumu_outer", name: "外院養蜂採藥", boss: "外院管事程英", wage: [8, 13], sectOuter: "gumu", desc: "古墓外院雜役：養蜂、採藥、照料藥圃。", lines: ["你小心翼翼地照料玉蜂，採了些玉蜂蜜。", "你跟著師姐採藥，認了幾味草藥。"] },
tangmen_outer: { roomId: "tangmen_outer", name: "外院分揀藥材", boss: "外院管事唐靈", wage: [8, 13], sectOuter: "tangmen", desc: "唐門外院雜役：分揀藥材、打磨暗器。", lines: ["你戴著手套分揀毒草，不敢大意。", "你打磨了一上午暗器，指尖發麻。"] },
mingjiao_outer: { roomId: "mingjiao_outer", name: "外院挑水劈柴", boss: "外院管事楊不悔", wage: [8, 13], sectOuter: "mingjiao", desc: "明教外院雜役：挑水、劈柴、看守聖火。", lines: ["你挑著兩桶水上光明頂，步步扎實。", "你劈柴生火，聖火熊熊燃燒。"] },
xiaoyao_outer: { roomId: "xiaoyao_outer", name: "外院煎茶抄譜", boss: "外院管事苟讀", wage: [8, 13], sectOuter: "xiaoyao", desc: "逍遙外院雜役：種花、煎茶、抄棋譜。", lines: ["你煎了一壺清茶，琴聲悠揚。", "你抄了一下午棋譜，悟性大有精進。"] },
hansong_yi: { roomId: "hansong_yi", name: "驛站餵馬搬貨", boss: "驛丞", wage: [10, 16], desc: "幫驛站餵馬、搬運貨物。", lines: ["你餵飽了驛馬，又搬了幾箱貨物。", "你幫商隊卸貨，忙得滿頭大汗。"] },
huangsha_yi: { roomId: "huangsha_yi", name: "商隊搬貨護送", boss: "商隊管事", wage: [11, 18], desc: "幫商隊搬貨、看守貨物。", lines: ["你扛起貨箱，穩穩送到驛站裡。", "你守著商隊貨物，警惕馬賊來襲。"] },
zhongnan_town: { roomId: "zhongnan_town", name: "藥鋪分揀藥材", boss: "採藥女", wage: [9, 15], desc: "幫藥鋪分揀、曬製藥材。", lines: ["你分揀了一上午藥材，藥香撲鼻。", "你幫忙曬藥包藥，記下了幾味藥材。"] },
qinglu_town: { roomId: "qinglu_town", name: "漁市幫工", boss: "漁婦", wage: [10, 16], desc: "在漁市幫忙搬魚、補網。", lines: ["你搬了一筐筐鮮魚，忙得不亦樂乎。", "你幫漁婦補網，手藝漸漸熟練。"] },
luoshui_ferry: { roomId: "luoshui_ferry", name: "渡口擺渡搬貨", boss: "擺渡人", wage: [10, 16], desc: "幫渡口擺渡、搬運貨物。", lines: ["你撐船渡人過河，洛水波光粼粼。", "你搬運貨物上船，汗流浹背。"] },
tang_town: { roomId: "tang_town", name: "藥材分揀", boss: "藥商", wage: [10, 16], desc: "幫藥商分揀蜀地藥材。", lines: ["你戴著手套分揀藥材，不敢大意。", "你包了一上午藥包，手腳麻利。"] },
};

/* ================= 隨機洞穴 / 地道 =================
   野外地圖：進入時或擊殺怪物時以機率觸發發現洞穴／地道，
   先以描述告知玩家，等待玩家選擇是否進入；離開地圖再回來重新判定。
   觸發機率越低（越稀有），洞內怪物與獎勵越好，但怪物強度以該地圖
   原本的歷練值為基礎加成，不會跳級秒殺玩家。 */
type CaveRarity = "common" | "uncommon" | "rare" | "legendary";
const CAVE_RARITY: Record<CaveRarity, { label: string; chance: number; foeMult: number; foeCount: number; lockChance: number; rewardMult: number }> = {
common: { label: "尋常", chance: 0.04, foeMult: 1.0, foeCount: 1, lockChance: 0.2, rewardMult: 1 },
uncommon: { label: "難得", chance: 0.018, foeMult: 1.15, foeCount: 2, lockChance: 0.35, rewardMult: 1.8 },
rare: { label: "稀有", chance: 0.009, foeMult: 1.3, foeCount: 2, lockChance: 0.5, rewardMult: 3 },
legendary: { label: "傳說", chance: 0.003, foeMult: 1.5, foeCount: 3, lockChance: 0.65, rewardMult: 5 },
};
type CaveTheme = "獸穴" | "廢棄礦坑" | "地下水洞" | "山賊藏寶洞" | "古墓地道" | "前輩洞府";
const CAVE_THEMES: Record<CaveTheme, string> = {
"獸穴": "洞口散落著啃剩的骨頭與獸毛，腥氣撲鼻。深處傳來低低的喘息聲，顯然有野獸把這裡當成了巢穴。",
"廢棄礦坑": "朽壞的木架撐著坑道，牆上留著鎬痕，地上散著碎礦石。礦工早已離去，只剩風聲在坑道裡嗚咽。",
"地下水洞": "洞內水聲潺潺，石壁上凝著水珠，腳下是淺淺的地下溪流，寒氣順著水面漫上來。",
"山賊藏寶洞": "洞口被人為地用藤蔓遮掩，地上有拖拽木箱的痕跡——這像是山賊藏匿贓物的地方。",
"古墓地道": "地道兩側是斑駁的磚牆，牆上刻著褪色的紋飾，空氣裡有一股陳年墓土的氣味，令人背脊發涼。",
"前輩洞府": "洞內石桌石凳俱全，牆上留著劍痕與幾行模糊的字跡，像是某位江湖前輩曾在此閉關修行。",
};
function rollCaveTheme(rarity: CaveRarity): CaveTheme {
if (rarity === "legendary") return Math.random() < 0.5 ? "前輩洞府" : "古墓地道";
if (rarity === "rare") return pick(["古墓地道", "山賊藏寶洞", "地下水洞"] as CaveTheme[]);
if (rarity === "uncommon") return pick(["廢棄礦坑", "地下水洞", "山賊藏寶洞"] as CaveTheme[]);
return pick(["獸穴", "廢棄礦坑", "地下水洞"] as CaveTheme[]);
}
interface Discovery {
roomId: string; kind: "洞穴" | "地道"; rarity: CaveRarity; baseLilian: number; theme: CaveTheme;
}
interface CaveState {
originRoomId: string; kind: "洞穴" | "地道"; rarity: CaveRarity; baseLilian: number; theme: CaveTheme;
foesLeft: number; chestLocked: boolean; chestOpened: boolean;
}
function caveName(c: { kind: string; rarity: CaveRarity }): string {
return `${CAVE_RARITY[c.rarity].label}${c.kind}`;
}
/* 在野外地圖判定是否發現洞穴／地道（進入地圖或擊殺怪物時呼叫）。 */
function rollDiscovery(roomId: string): Discovery | null {
if (!WILD_ROOMS.has(roomId)) return null;
const roll = Math.random();
let acc = 0;
for (const rarity of ["legendary", "rare", "uncommon", "common"] as CaveRarity[]) {
acc += CAVE_RARITY[rarity].chance;
if (roll < acc) {
return {
roomId,
kind: Math.random() < 0.6 ? "洞穴" : "地道",
rarity,
baseLilian: roomDangerLilian(roomId),
theme: rollCaveTheme(rarity),
};
}
}
return null;
}
const DISCOVERY_LINES: Record<CaveRarity, string[]> = {
common: [
"你眼角餘光瞥見草叢後有一處黑黝黝的洞口，撥開藤蔓，竟是一處{kind}。",
"腳下泥土忽然鬆動，你俯身查看，發現一處隱蔽的{kind}入口。",
],
uncommon: [
"山壁間一道裂縫透出涼風，你湊近一看，裂縫後竟藏著一處{kind}，看來少有人知。",
"你追蹤獸跡時，意外發現一處被巨石半掩的{kind}，洞口有陳舊的腳印。",
],
rare: [
"崖壁上垂著的藤蔓後，隱隱透出幽光——你撥開藤蔓，發現一處從未有人踏足的{kind}，洞內隱約有金屬反光！",
"你聽見地下傳來潺潺水聲，循聲挖掘，竟挖開一處深邃的{kind}，寒氣撲面而來！",
],
legendary: [
"天光乍現，你猛然看見絕壁間有一處{kind}，洞口刻著模糊的古字，隱隱有寶光透出——這怕是江湖傳說中前輩高人藏寶之所！",
"一陣異香隨風而來，你循香而去，發現一處被奇花異草掩蓋的{kind}，洞內似有異寶，連空氣都帶著靈氣！",
],
};

/* 出招裝備欄位：劍法／刀法／棍棒法／拳掌／暗器各一欄（依手上武器種類出招），
   身法、內功心法、招架各一欄。每格用下拉選單裝一門已學會且符合武器種類的武功。
   attack／ult 為舊存檔遺留欄位，載入時遷移至對應武器欄位（絕招欄位已取消）。 */
interface EquippedSlots {
sword: string | null;
blade: string | null;
staff: string | null;
fist: string;
dart: string | null;
dodge: string;
inner: string;
parry: string | null;
attack?: string;
ult?: string | null;
}

interface GameState {
name: string;
gender?: Gender | null; // 性別（舊存檔無此資料時載入補選，不損失進度）
sectHistory?: SectId[]; // 曾拜入的門派（退出後可再加入原門派，貢獻從零）
killMoves?: Record<string, { level: number; exp: number }>; // 已領悟殺招（skillId -> 等級/熟練度）
mapMarker?: string | null; // 世界地圖標示目標 roomId
visitedRooms?: string[]; // 已探索房間（世界地圖霧化：未探索只顯示大概）
story?: { activeId: string | null; stage: number; progress: number; done: string[]; flags: Record<string, boolean> }; // 劇情任務進度
attrAllocDone?: boolean; // 創角配點是否完成（舊存檔補分配 20 點）
sect: SectId | null; // 開局無門無派，自行到門派申請入門
sectContribution: number; // 可用門派貢獻（兌換功法/裝備）
sectContributionTotal: number; // 累計門派貢獻（決定階級）
sectMission: { id: string; progress: number } | null; // 目前門派任務
equipment?: string[]; // 舊存檔遺留：已擁有的裝備 id（載入時轉換為裝備實例）
gearBag: GearInstance[]; // 背包裡的裝備實例（品質／附加能力各不相同）
equippedGear: Record<EquipSlot, string | null>; // 各部位目前穿戴的裝備實例 uid（武器/衣服/褲子/鞋子/頭盔/手套/項鍊/戒指x2）
statuses: StatusEffect[]; // 異常狀態（同時最多兩種）
autoAntidote: boolean; // 中毒時自動服解毒丹
blueprints: string[]; // 已學會的製作圖紙 id
blueprintItems: Record<string, number>; // 背包裡未研讀的圖紙（recipeId -> 張數）
craftStage: Record<string, number>; // 各製作技能師父階段（0 拜師 1 進階 2 宗師），決定熟練度上限
gearBonusModel?: number; // 裝備屬性模型版本（1=只算已裝備，舊存檔載入時轉換一次）
innerLearned: boolean; // 是否已兌換修習門派內功
innerCapBonus: number; // 打坐運轉週天突破的內力上限累計加成（有總上限，見 mpCapBonusMax）
zhoutianProgress: number; // 目前週天進度，累積滿一週天突破內力上限 +1
level?: number; // 舊存檔遺留欄位（已移除人物等級制度，不再使用）
exp?: number;
legacyHpBonus: number; // 舊等級氣血加成等值轉換保留，不削弱既有角色
legacyMpBonus: number; // 舊等級內力加成等值轉換保留
hp: number;
mp: number;
silver: number;
potential?: number; // 舊存檔遺留：載入時等值換成銀兩後清除
potentialConverted?: number; // 本次載入換得的銀兩（提示後清除）
potions: number;
potionReadyAt: number; // 金創藥冷卻結束時間（epoch ms），手動與自動服藥共用
autoPotionThreshold: number; // 氣血% 低於此自動服金創藥，0=關閉
caveCooldown: number; // 洞穴冷卻剩餘步數（離開/拒絕後一段路不再觸發）
outerJobContribution: number; // 外院打工累計得的貢獻（有上限，貢獻主要靠門派任務）
pendingChoice: { id: string; title: string; text: string; options: { id: string; label: string }[] } | null; // 任務劇情抉擇
roomId: string;
attrs: { str: number; agi: number; con: number; wit: number};
learned: string[];
skillLevels: Record<string, number>; // 各招式等級，上限 300
skillExp: Record<string, number>; // 各招式目前等級的熟練度進度
manuals: Record<string, number>; // 持有的秘笈（skillId -> 本數）
literacyEnrolled: boolean; // 是否已花銀兩向書院夫子啟蒙學讀書識字（啟蒙後才能自主練習）
equipped: EquippedSlots; // 出招裝備欄位：劍法/刀法/棍棒法/拳掌/暗器、身法、內功心法、招架各裝一門
weaponMode: "weapon" | "fist"; // 目前出招模式：兵器欄位（劍法等）或拳法欄位，可隨時切換
disarmedRounds: number; // 兵器被拆卸的剩餘回合（>0 時強制拳腳出招，歸零拾回兵器）
preset?: string[]; // 舊版連招順序（僅供舊存檔遷移至裝備欄位）
ultThreshold?: number; // 舊存檔遺留（絕招欄位已取消，改殺招系統）
healThreshold?: number; // 舊存檔遺留：遷移為 autoPotionThreshold
autoChain: boolean;
kills: number;
satiety: number; // 飽食 0~100，太低以描述提醒，手動到背包吃東西
thirst: number; // 口渴 0~100（100=不渴），太低以描述提醒，手動到背包喝水
inventory: Record<string, number>; // 背包物品（饅頭、水囊、撬鎖鐵絲…）
pendingDiscovery: Discovery | null; // 已發現、等待玩家選擇是否進入的洞穴／地道
activeCave: CaveState | null; // 目前身處的隨機洞穴／地道
questStage: number; // 0 未接 1 進行中 2 可交付
questProgress: number;
questRound: number;
}

/* 江湖中人不看人物等級——強弱看技能熟練與內力深淺。
   「歷練值」是對照兇險程度的依據：技能每升一級、內力上限每突破一點，
   歷練值便隨之上升。地圖只標兇險程度，不寫怪物等級，保留神秘感。 */
function lilianOf(g: GameState): number {
let total = 25 + (g.innerCapBonus ?? 0) * 2;
for (const [id, lv] of Object.entries(g.skillLevels)) {
if (!g.learned.includes(id)) continue;
const w = skillCategory(id) === "life" ? 1 : 2;
total += Math.max(0, lv - 1) * w;
}
return total;
}
/* 一張地圖的兇險基準（歷練值）：以該地圖最強怪物為準，安全區為 0。 */
function roomDangerLilian(roomId: string): number {
const room = ROOMS[roomId];
if (!room || room.foes.length === 0) return 0;
return Math.max(...room.foes.map((fid) => FOES[fid]?.lilian ?? 0));
}
function dangerLabel(baseLilian: number): string {
if (baseLilian <= 0) return "平安";
if (baseLilian <= 12) return "微險";
if (baseLilian <= 35) return "小險";
if (baseLilian <= 60) return "兇險";
if (baseLilian <= 100) return "大兇";
return "絕險";
}
/* 以玩家歷練值對照地圖兇險，只給模糊的江湖判斷，不說破。 */
function relativeDangerText(playerLilian: number, baseLilian: number): string {
if (baseLilian <= 0) return "此地平安無事。";
const ratio = playerLilian / baseLilian;
if (ratio >= 1.6) return "以你如今的歷練，在此應是遊刃有餘。";
if (ratio >= 1) return "以你如今的歷練，在此應付得來，但不可大意。";
if (ratio >= 0.65) return "以你如今的歷練，在此怕是勢均力敵，須步步小心。";
if (ratio >= 0.4) return "以你如今的歷練，此地兇險異常，貿然深入恐有性命之憂。";
return "以你如今的歷練，此地對你而言近乎九死一生，還是先練好武功再來吧。";
}
function maxHpOf(g: GameState): number {
const rootLv = Math.max(g.skillLevels.foundation ?? 1, g.skillLevels.basic ?? 1);
return 80 + g.attrs.con * 9 + (g.innerCapBonus ?? 0) + (g.legacyHpBonus ?? 0) + Math.floor(Math.max(0, rootLv - 1) / 3) + gearStats(g).hpBonus + (innerEffectsOf(g, currentSect(g)).hpBonus ?? 0);
}
function maxMpOf(g: GameState): number {
const effects = innerEffectsOf(g, currentSect(g));
const innerLv = g.skillLevels[g.equipped.inner] ?? 1;
const innerBonus = (effects.mpBonus ?? 0) + (effects.mpBonus ? Math.min(25, Math.floor(Math.max(0, innerLv - 1) / 10)) : 0);
return 40 + g.attrs.wit * 6 + innerBonus + (g.innerCapBonus ?? 0) + (g.legacyMpBonus ?? 0);
}
/* 內力回復：任何時候都緩慢恢復（含戰鬥中），運轉週天（打坐）更快；
   心法特色影響回復速度，但不快到讓殺招的內力消耗失去意義。 */
function mpRegenPerCombatTick(g: GameState): number {
const effects = innerEffectsOf(g, currentSect(g));
let regen = 1 + (effects.regen ?? 0) + gearStats(g).mpRegen + (g.sect === "xiaoyao" ? 1 : 0); // 逍遙特長：內力生生不息
if (g.thirst <= 12) regen = Math.floor(regen / 2);
if (hasStatus(g.statuses, "internal")) regen = Math.floor(regen / 2);
return Math.max(0, regen);
}
/* 招式越熟練威力越強，耗用的內力也越多，需深厚內力支撐。 */
function effectiveMpCost(skill: Skill, skillLv: number): number {
if (skill.mp <= 0) return 0;
return Math.ceil(skill.mp * (1 + Math.max(0, skillLv - 1) * 0.01));
}
/* 打坐運轉週天突破內力上限：
   持續打坐累積週天進度，滿一週天內力上限永久 +1（突破最大值）；
   突破越多，下一週天所需進度越多（遞減），且累計突破有總上限
   （隨歷練值提高），不會無上限成長。 */
function mpCapBonusMax(g: GameState): number {
return Math.min(360, 60 + Math.floor(lilianOf(g) / 3));
}
function zhoutianNeed(capBonus: number): number {
return 15 + capBonus * 2;
}
/* 每息（打坐一跳）累積的週天進度：悟性越高越快，內功心法欄位裝備的心法等級越高越快，
   門派內功又快於一般吐納。 */
function zhoutianGainPerTick(g: GameState): number {
const innerLv = g.skillLevels[g.equipped.inner] ?? 1;
const innerFactor =
g.equipped.inner !== "basic_inner"
? 1 + Math.min(1, (innerLv - 1) / 100)
: 0.7 + Math.min(0.5, (innerLv - 1) / 200);
return Math.round(proficiencyFactor(g.attrs.wit) * innerFactor * (g.sect === "xiaoyao" ? 1.2 : 1) * 100) / 100; // 逍遙特長：運轉週天更快
}
/* 熟練度制度：每個招式、武功與技能（劍法、身法、內功、讀書識字…）都靠熟練度升級。
   每次使用只增加些微熟練度，不直接升級；熟練度累積達到該等級所需門檻，才升一級（上限 300 級）。
   等級越高，升級所需熟練度越多。每次增加的熟練度依人物悟性換算：悟性越高，每次取得越多。 */
const SKILL_MAX_LEVEL = 300;
/* 自己修煉上限：掛著慢慢練只能練到 60 級，超過必須實戰／實際使用才能再提升，
   不能掛網練到頂。修煉速度慢於實戰，低等級較快、高等級慢下來。 */
const SELF_TRAIN_CAP = 60;
/* 目前等級升到下一級所需的熟練度門檻（等級越高所需越多）。 */
function skillExpNeed(lv: number): number {
return 3 + Math.floor(lv / 5);
}
/* 悟性換算倍率：悟性 10 時為 x1.00，悟性每 +1，倍率 +0.06。 */
function proficiencyFactor(wit: number): number {
return Math.round((0.4 + wit * 0.06) * 100) / 100;
}
/* 一次使用實際取得的熟練度 = 基礎值 x 倍率（悟性為主、對應屬性輔助，約七三比）。 */
function proficiencyGain(g: GameState, baseAmount: number, skill?: Skill): number {
const factor = skill ? learnFactor(g, skill) : proficiencyFactor(g.attrs.wit);
return Math.round(baseAmount * factor * 100) / 100;
}
/* 熟練度顯示格式（去掉多餘小數）。 */
function fmtProf(n: number): string {
return String(Math.round(n * 100) / 100);
}
/* 增加熟練度（直接改 g）：amount 為基礎值，實際增量依悟性換算；
   熟練度累積達到門檻才升級，回傳升級等要顯示的訊息。 */
/* 製作技能熟練度上限依師父階段：拜師 30、進階師父 80、宗師 300。卡瓶頸時提示去找誰。 */
function craftCapOf(g: GameState, skillId: string): number {
if (!CRAFT_SKILLS.some((sk) => sk.id === skillId)) return SKILL_MAX_LEVEL;
const stage = g.craftStage?.[skillId] ?? 0;
return CRAFT_CAPS[Math.min(stage, CRAFT_CAPS.length - 1)] ?? 30;
}
function addSkillExp(g: GameState, sect: Sect | null, skillId: string, amount: number, opts?: { selfTrain?: boolean }): string[] {
const logs: string[] = [];
const lilianBefore = lilianOf(g);
let lv = g.skillLevels[skillId] ?? 1;
const cap = Math.min(craftCapOf(g, skillId), opts?.selfTrain ? SELF_TRAIN_CAP : SKILL_MAX_LEVEL);
if (opts?.selfTrain && lv >= cap) return logs;
if (cap < SKILL_MAX_LEVEL && lv >= cap) {
const stage = g.craftStage?.[skillId] ?? 0;
const master = CRAFT_MASTERS[skillId as CraftSkillId]?.[stage + 1];
const skillName = skillOf(sect, skillId)?.name ?? skillId;
if (master)
logs.push(`你的「${skillName}」已達 ${cap} 級瓶頸，再練也難精進——聽說${roomNameOf(master.roomId)}的${master.name}技藝更高，去請他指點（銀兩 ${master.cost}），才能突破上限。`);
g.skillLevels[skillId] = cap;
g.skillExp[skillId] = 0;
return logs;
}
if (lv >= SKILL_MAX_LEVEL) {
g.skillLevels[skillId] = SKILL_MAX_LEVEL;
g.skillExp[skillId] = 0;
return logs;
}
let exp = Math.round(((g.skillExp[skillId] ?? 0) + proficiencyGain(g, amount, skillOf(sect, skillId))) * 100) / 100;
while (lv < cap && exp >= skillExpNeed(lv)) {
exp = Math.round((exp - skillExpNeed(lv)) * 100) / 100;
lv += 1;
logs.push(
lv >= SKILL_MAX_LEVEL
? `「${skillOf(sect, skillId)?.name ?? skillId}」熟練度累積達門檻，精進至 ${lv} 級！`
: `「${skillOf(sect, skillId)?.name ?? skillId}」熟練度累積達門檻，精進至 ${lv} 級！（下一級需熟練度 ${skillExpNeed(lv)}，目前 ${fmtProf(exp)}）`,
);
if (sect && skillId === "foundation") {
const next = sect.skills.find((sk) => !g.learned.includes(sk.id) && sk.foundationReq === lv);
if (next)
logs.push(`你的${foundationSkill(sect).name}已達 ${lv} 級，達到學習「${next.name}」的門檻！回師門請師長教導，或研讀秘笈（另需階級與貢獻）。`);
}
if (sect && skillId === "footwork") {
const next = qinggongOf(sect).find((sk) => !g.learned.includes(sk.id) && sk.foundationReq === lv);
if (next)
logs.push(`你的基礎身法已達 ${lv} 級，達到學習門派輕功「${next.name}」的門檻！回師門請師長教導，或研讀秘笈（另需階級與貢獻）。`);
}
if (sect && skillId === "literacy") {
const readable = [...sect.skills, ...qinggongOf(sect)].find(
(sk) => !g.learned.includes(sk.id) && (g.manuals[sk.id] ?? 0) > 0 && sk.literacyReq === lv,
);
if (readable)
logs.push(`你的讀書識字已達 ${lv} 級，現在看得懂「${readable.name}秘笈」了！到背包裡研讀吧。`);
}
}
if (lv >= SKILL_MAX_LEVEL) {
exp = 0;
logs.push(`「${skillOf(sect, skillId)?.name ?? skillId}」已臻化境，達到上限 300 級！`);
}
g.skillLevels[skillId] = lv;
g.skillExp[skillId] = exp;
const lilianAfter = lilianOf(g);
if (lilianAfter > lilianBefore)
logs.push(`你的歷練值提升至 ${lilianAfter}（+${lilianAfter - lilianBefore}）。`);
return logs;
}

/* 舊存檔相容：補上門派貢獻/階級/任務/裝備欄位。
   舊版開局選門派的存檔視為已拜入該派，依已學武功給予對應階級。 */
function normalizeSave(raw: GameState): GameState {
const sectId = raw.sect ?? null;
const legacyPotential = Math.max(0, Math.floor(raw.potential ?? 0));
const g: GameState = {
...raw,
potential: undefined,
potentialConverted: legacyPotential > 0 ? legacyPotential * 2 : 0,
silver: (raw.silver ?? 30) + legacyPotential * 2,
potionReadyAt: raw.potionReadyAt ?? 0,
autoPotionThreshold: raw.autoPotionThreshold ?? raw.healThreshold ?? 30,
healThreshold: undefined,
caveCooldown: Math.max(0, Math.floor(raw.caveCooldown ?? 0)),
outerJobContribution: Math.max(0, Math.floor(raw.outerJobContribution ?? 0)),
pendingChoice: raw.pendingChoice ?? null,
sect: sectId,
learned: [...(raw.learned ?? [])],
skillLevels: { ...(raw.skillLevels ?? {}) },
skillExp: { ...(raw.skillExp ?? {}) },
manuals: { ...(raw.manuals ?? {}) },
equipped: { sword: null, blade: null, staff: null, fist: "basic", dart: null, dodge: "footwork", inner: "basic_inner", parry: "basic" },
gender: raw.gender === "male" || raw.gender === "female" ? raw.gender : null,
sectHistory: [...(raw.sectHistory ?? (sectId ? [sectId] : []))],
killMoves: { ...(raw.killMoves ?? {}) },
mapMarker: raw.mapMarker && ROOMS[raw.mapMarker] ? raw.mapMarker : null,
visitedRooms: [...new Set([...(raw.visitedRooms ?? ["inn","street","wuguan","pharmacy","academy","gate","road","bamboo","camp","shaolin_road","shaolin_hall","wudang_road","wudang_hall","huashan_road","huashan_hall","emei_road","emei_hall","westlane","gaibang_path","huashan_cliff","siguoya","deep_valley","gaibang_hall","market","blacksmith","abandoned_station","songshan_foot","songshan_back","wudang_back","forest","riverbank","shaolin_outer","wudang_outer","huashan_outer","emei_outer","gaibang_outer"]), raw.roomId].filter((id) => ROOMS[id]))],
story: raw.story && typeof raw.story === "object"
? { activeId: storyOf(raw.story.activeId) ? raw.story.activeId : null, stage: Math.max(0, Math.floor(raw.story.stage ?? 0)), progress: Math.max(0, Math.floor(raw.story.progress ?? 0)), done: [...(raw.story.done ?? [])].filter((id) => storyOf(id)), flags: { ...(raw.story.flags ?? {}) } }
: { activeId: null, stage: 0, progress: 0, done: [], flags: {} },
attrAllocDone: raw.attrAllocDone ?? false,
weaponMode: raw.weaponMode === "fist" ? "fist" : "weapon",
disarmedRounds: 0, // 載入時不在戰鬥中：戰鬥結束即解除拆卸狀態
satiety: Math.min(100, Math.max(0, raw.satiety ?? 80)),
thirst: Math.min(100, Math.max(0, raw.thirst ?? 80)),
inventory: { ...(raw.inventory ?? { bun: 2, water: 2 }) },
pendingDiscovery: raw.pendingDiscovery ?? null,
activeCave: raw.activeCave ?? null,
legacyHpBonus: raw.legacyHpBonus ?? Math.max(0, ((raw.level ?? 1) - 1) * 14),
legacyMpBonus: raw.legacyMpBonus ?? Math.max(0, ((raw.level ?? 1) - 1) * 7),
preset: undefined,
sectContribution: raw.sectContribution ?? 0,
sectContributionTotal: raw.sectContributionTotal ?? 0,
sectMission: raw.sectMission ?? null,
equipment: undefined,
gearBag: (raw.gearBag ?? []).map((x) => ({ ...x, bonus: { ...x.bonus }, resist: { ...(x.resist ?? {}) } })),
equippedGear: {
weapon: raw.equippedGear?.weapon ?? null,
clothes: raw.equippedGear?.clothes ?? null,
pants: raw.equippedGear?.pants ?? null,
shoes: raw.equippedGear?.shoes ?? null,
helmet: raw.equippedGear?.helmet ?? null,
gloves: raw.equippedGear?.gloves ?? null,
necklace: raw.equippedGear?.necklace ?? null,
ring1: raw.equippedGear?.ring1 ?? null,
ring2: raw.equippedGear?.ring2 ?? null,
},
statuses: (raw.statuses ?? []).slice(0, 2),
autoAntidote: raw.autoAntidote ?? true,
blueprints: [...(raw.blueprints ?? [])],
blueprintItems: { ...(raw.blueprintItems ?? {}) },
craftStage: { ...(raw.craftStage ?? {}) },
gearBonusModel: raw.gearBonusModel ?? 0,
innerLearned: raw.innerLearned ?? false,
innerCapBonus: Math.max(0, Math.floor(raw.innerCapBonus ?? 0)),
zhoutianProgress: Math.max(0, raw.zhoutianProgress ?? 0),
};
g.learned = g.learned.filter((id) => id !== "heal" && id !== "recover");
for (const id of ["basic", "basic_inner", "literacy", "footwork"])
if (!g.learned.includes(id)) g.learned.push(id);
/* 舊單一門派內功遷移至該派入門心法（等級保留）；無門派者保留舊內功，不削弱 */
if ((g.innerLearned || g.learned.includes("inner")) && sectId) {
const innerId = `inner_${sectId}_1`;
if (!g.learned.includes(innerId)) g.learned.push(innerId);
g.skillLevels[innerId] = Math.max(g.skillLevels[innerId] ?? 1, g.skillLevels.inner ?? 1);
g.skillExp[innerId] = Math.max(g.skillExp[innerId] ?? 0, g.skillExp.inner ?? 0);
g.learned = g.learned.filter((id) => id !== "inner");
}
if (sectId) {
const sect = sectOf(sectId);
if (raw.sectContributionTotal === undefined) {
let total = 0;
for (const sk of sect.skills)
if (g.learned.includes(sk.id))
total = Math.max(total, RANKS[SKILL_RANK_REQ[sk.tier - 1] ?? 0]?.need ?? 0);
g.sectContributionTotal = total;
g.sectContribution = Math.max(g.sectContribution, 60);
if (!g.learned.includes("foundation")) g.learned.push("foundation");
}
let foundationFloor = 1;
for (const sk of sect.skills)
if (g.learned.includes(sk.id)) foundationFloor = Math.max(foundationFloor, sk.foundationReq);
g.skillLevels.foundation = Math.min(
SKILL_MAX_LEVEL,
Math.max(g.skillLevels.foundation ?? 1, foundationFloor),
);
} /* 無門派也保留已學武功（退出門派後所學保留，可再投他派或回原派） */
for (const id of g.learned) {
g.skillLevels[id] = Math.min(SKILL_MAX_LEVEL, Math.max(1, g.skillLevels[id] ?? 1));
if (g.skillExp[id] === undefined) g.skillExp[id] = 0;
}
g.literacyEnrolled = raw.literacyEnrolled ?? (g.skillLevels.literacy ?? 1) > 1;
const sect = currentSect(g);
/* 裝備欄位遷移：舊 attack／ult 欄位依武器種類放入對應欄位；
   每欄只接受已學會且符合武器種類的武功。 */
const rawEq = raw.equipped as (EquippedSlots & { attack?: string; ult?: string | null }) | undefined;
const presetAttack = (raw.preset ?? []).find(
(id) => g.learned.includes(id) && ["attack", "ult"].includes(skillOf(sect, id)?.kind ?? ""),
);
const slotAccepts = (slot: WeaponSlotKey, id: string | null | undefined): id is string => {
if (!id || !g.learned.includes(id)) return false;
const sk = skillOf(sect, id);
if (!sk || (sk.kind !== "attack" && sk.kind !== "ult")) return false;
if (id === "foundation") return true; // 基礎武功依目前門派武器種類裝入對應欄位（刀法／暗器亦可）
return skillWeaponType(sect, sk) === slot;
};
for (const slot of ["sword", "blade", "staff", "dart"] as WeaponSlotKey[]) {
const cur = rawEq?.[slot];
g.equipped[slot as "sword" | "blade" | "staff" | "dart"] = slotAccepts(slot, cur) ? (cur as string) : null;
}
g.equipped.fist = slotAccepts("fist", rawEq?.fist) ? (rawEq?.fist as string) : "basic";
/* 舊 attack / ult / preset 遷移 */
for (const legacyId of [rawEq?.attack, rawEq?.ult, presetAttack]) {
if (!legacyId || !g.learned.includes(legacyId)) continue;
const sk = skillOf(sect, legacyId);
if (!sk) continue;
const slot = weaponSlotKeyOf(sect, sk);
if (slot === "fist") { if (g.equipped.fist === "basic" && legacyId !== "basic") g.equipped.fist = legacyId; }
else if (!g.equipped[slot] && slotAccepts(slot, legacyId)) g.equipped[slot] = legacyId;
}
if (g.learned.includes("foundation")) {
const fSlot = weaponSlotKeyOf(sect, foundationSkill(sect));
if (fSlot !== "fist" && !g.equipped[fSlot]) g.equipped[fSlot] = "foundation";
}
const dodgeCandidates = new Set(["footwork", ...ALL_QINGGONG.map((sk) => sk.id)]);
const highestQg = ALL_QINGGONG.filter((sk) => g.learned.includes(sk.id)).sort((a, b) => b.tier - a.tier)[0];
g.equipped.dodge =
rawEq && dodgeCandidates.has(rawEq.dodge) && g.learned.includes(rawEq.dodge)
? rawEq.dodge
: highestQg?.id ?? "footwork";
const innerCandidates = new Set(["basic_inner", "inner", "jiuyin", "jiuyang", ...ALL_INNERS.map((sk) => sk.id)]);
const legacyInnerEquipped = rawEq?.inner === "inner" && sectId ? `inner_${sectId}_1` : rawEq?.inner;
g.equipped.inner =
legacyInnerEquipped && innerCandidates.has(legacyInnerEquipped) && g.learned.includes(legacyInnerEquipped)
? legacyInnerEquipped
: ALL_INNERS.filter((sk) => g.learned.includes(sk.id)).sort((a, b) => b.tier - a.tier)[0]?.id
?? (g.learned.includes("inner") ? "inner" : "basic_inner");
g.innerLearned = ALL_INNERS.some((sk) => g.learned.includes(sk.id)) || g.learned.includes("inner");
/* 殺招資料清洗 */
for (const [id, km] of Object.entries(g.killMoves ?? {})) {
if (!km || typeof km.level !== "number") { delete (g.killMoves as Record<string, unknown>)[id]; continue; }
km.level = Math.min(KILL_MOVE_MAX_LEVEL, Math.max(1, Math.floor(km.level)));
km.exp = Math.max(0, km.exp ?? 0);
}
if (g.activeCave && !ROOMS[g.activeCave.originRoomId]) g.activeCave = null;
if (g.pendingDiscovery && !ROOMS[g.pendingDiscovery.roomId]) g.pendingDiscovery = null;
if (g.activeCave && !g.activeCave.theme) g.activeCave = { ...g.activeCave, theme: rollCaveTheme(g.activeCave.rarity) };
if (g.pendingDiscovery && !g.pendingDiscovery.theme) g.pendingDiscovery = { ...g.pendingDiscovery, theme: rollCaveTheme(g.pendingDiscovery.rarity) };
const parryCandidates = new Set(
allSkills(sect).filter((sk) => sk.kind === "attack" || sk.kind === "ult").map((sk) => sk.id),
);
g.equipped.parry =
rawEq?.parry && parryCandidates.has(rawEq.parry) && g.learned.includes(rawEq.parry)
? rawEq.parry
: "basic";
/* 舊存檔裝備轉換：舊版 equipment id 清單轉為普通品質裝備實例，
   原本穿戴的武器／防具裝回對應部位，屬性不重複計算（舊屬性已烘焙在 attrs）。 */
if (raw.equipment && raw.equipment.length && g.gearBag.length === 0) {
const legacyEquipped = raw.equippedGear as unknown as { weapon?: string | null; armor?: string | null } | undefined;
for (const id of raw.equipment) {
const base = gearOf(id);
if (!base) continue;
const inst = makeGearInstance(base, "common");
g.gearBag.push(inst);
if (legacyEquipped?.weapon === id && base.slot === "weapon") g.equippedGear.weapon = inst.uid;
else if (legacyEquipped?.armor === id && base.slot !== "weapon" && base.slot !== "ring" && base.slot !== "necklace")
g.equippedGear[base.slot as EquipSlot] = inst.uid;
else if (base.slot === "necklace") g.equippedGear.necklace = inst.uid;
}
g.gearBonusModel = 2;
}
/* 驗證穿戴欄位指向存在的實例 */
for (const slot of EQUIP_SLOTS) {
const uid = g.equippedGear[slot];
if (uid && !g.gearBag.some((x) => x.uid === uid)) g.equippedGear[slot] = null;
}
g.innerCapBonus = Math.min(g.innerCapBonus, mpCapBonusMax(g));
g.zhoutianProgress = Math.min(g.zhoutianProgress, zhoutianNeed(g.innerCapBonus));
g.hp = Math.min(g.hp, maxHpOf(g));
g.mp = Math.min(g.mp, maxMpOf(g));
return g;
}
function rand(min: number, max: number): number {
return min + Math.random() * (max - min);
}
function pick<T>(arr: T[]): T {
return arr[Math.floor(Math.random() * arr.length)] as T;
}
/* 隨機挑一句，但不與同類上一句重複，讓戰鬥敘述更有變化。 */
const lastPicked = new Map<string, string>();
function pickVaried(key: string, arr: string[]): string {
if (arr.length <= 1) return arr[0] ?? "";
let v = pick(arr);
for (let i = 0; i < 6 && v === lastPicked.get(key); i++) v = pick(arr);
lastPicked.set(key, v);
return v;
}
function skillLines(sect: Sect | null, skill: Skill): string[] {
const extraLines =
EXTRA_SKILL_LINES[skill.id === "foundation" && sect ? `foundation:${sect.id}` : skill.id] ?? [];
return [...skill.lines, ...extraLines];
}

let foeUid = 1;
function makeFoe(t: FoeTemplate, tier: FoeTier, mult = 1, namePrefix = ""): Foe {
const tm = FOE_TIER_MULT[tier];
const hp = Math.round(t.hp * tm.hp * mult * rand(0.92, 1.1));
return {
...t,
uid: foeUid++,
name: namePrefix + foeTierName(t, tier),
tier,
statuses: [],
hp,
atk: Math.round(t.atk * tm.atk * mult),
def: t.def + tm.def + (mult > 1.2 ? 1 : 0),
exp: Math.round(t.exp * tm.reward * mult),
silver: [Math.round(t.silver[0] * tm.reward * mult), Math.round(t.silver[1] * tm.reward * mult)] as [number, number],
curHp: hp,
maxHp: hp,
};
}
function spawnFoes(roomId: string): Foe[] {
const room = ROOMS[roomId];
if (!room) return [];
return room.foes.map((fid) => {
const t = FOES[fid] as FoeTemplate;
return makeFoe(t, rollFoeTier(t));
});
}

/* 洞穴怪物：以原地圖怪物為基礎，依稀有程度加成（不跳級秒殺），精英機率略高。 */
function spawnCaveFoes(cave: CaveState): Foe[] {
const room = ROOMS[cave.originRoomId];
const pool = [...new Set(room?.foes ?? [])];
const templates = (pool.length ? pool : ["wolf"]).map((fid) => FOES[fid] as FoeTemplate);
const mult = CAVE_RARITY[cave.rarity].foeMult;
if (cave.foesLeft <= 0) return []; const count = Math.min(cave.foesLeft, CAVE_RARITY[cave.rarity].foeCount);
return Array.from({ length: count }, (_, i) => {
const t = templates[i % templates.length] as FoeTemplate;
const tier: FoeTier = t.kind === "dummy" ? "normal" : Math.random() < 0.02 ? "boss" : Math.random() < 0.2 ? "elite" : "normal";
return makeFoe(t, tier, mult, `${cave.kind}中的`);
});
}

/* 敘述顏色：你的出招、敵人出招、暴擊、絕招、閃避、招架、拆卸、療傷、動作敘述各有顏色，
   一眼分得出來，不再整片白色。 */
type LogKind =
| "room" | "sys" | "hit" | "hurt" | "reward" | "ult" | "talk" | "note"
| "crit" | "dodge" | "parry" | "disarm" | "heal" | "action";
interface LogLine {
id: number;
text: string;
kind: LogKind;
segments?: { text: string; kind: LogKind }[]; // 戰鬥回合：一段正文內逐句上色
}
const LOG_COLOR: Record<LogKind, string> = {
room: "text-[var(--cyan)]",
sys: "text-[var(--dim)]",
hit: "text-[#b7e4c7]",
hurt: "text-[var(--red)]",
reward: "text-[var(--amber)]",
ult: "text-[#d2a8ff] font-bold",
talk: "text-[var(--accent)]",
note: "text-[var(--dim)]",
crit: "text-[#ffa657] font-bold",
dodge: "text-[var(--cyan)]",
parry: "text-[#79c0ff]",
disarm: "text-[#ff7b72] font-bold",
heal: "text-[#3fb950]",
action: "text-[#f0c674]",
};

/* ================= 主畫面 ================= */

type Tab = "jianghu" | "action" | "skills" | "craft" | "bag" | "status";

/* 下載整個專案的原始碼與素材 ZIP（不含存檔與 node_modules） */
function DownloadSourceButton({ short = false, className = "" }: { short?: boolean; className?: string }) {
const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
const download = async () => {
if (state === "busy") return;
setState("busy");
try {
const res = await fetch(sourceZipUrl);
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const blob = await res.blob();
const url = URL.createObjectURL(blob);
const a = document.createElement("a");
a.href = url;
a.download = "wu-xia-wen-zi-mud-source.zip";
document.body.appendChild(a);
a.click();
a.remove();
window.setTimeout(() => URL.revokeObjectURL(url), 4000);
setState("done");
} catch {
setState("error");
}
};
const label = state === "busy" ? "下載中…"
: state === "done" ? (short ? "⬇ 已下載" : "⬇ 已下載原始碼 ZIP")
: state === "error" ? "下載失敗，再按一次"
: short ? "⬇ 原始碼" : "⬇ 下載原始碼與素材 ZIP";
return (
<button
type="button"
onClick={download}
aria-label="下載專案原始碼與素材 ZIP"
className={`shrink-0 rounded-[var(--radius)] border border-[var(--cyan)] font-bold text-[var(--cyan)] ${className}`}
>
{label}
</button>
);
}

export function App() {
const queryClient = useQueryClient();
const saveQuery = useQuery({ queryKey: ["save"], queryFn: () => api.getSave({})});
const [game, setGame] = useState<GameState | null>(null);
const [loaded, setLoaded] = useState(false);
const [log, setLog] = useState<LogLine[]>([]);
const [foes, setFoes] = useState<Foe[]>([]);
const [fightUid, setFightUid] = useState<number | null>(null);
const [tab, setTab] = useState<Tab>("jianghu");
const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
const [meditating, setMeditating] = useState(false);
const [studying, setStudying] = useState(false);
const [training, setTraining] = useState<{ id: string; name: string } | null>(null);
const [busy, setBusy] = useState<{ id: number; label: string; endsAt: number } | null>(null);
const [autoPath, setAutoPath] = useState<{ dirs: Dir[]; destName: string } | null>(null);
const [showWorldMap, setShowWorldMap] = useState(false);
const [showManual, setShowManual] = useState(false);
const [showCmd, setShowCmd] = useState(false);
const [confirmLeave, setConfirmLeave] = useState(false);
const [setupDismissed, setSetupDismissed] = useState(false);
const [shopMode, setShopMode] = useState<"buy" | "sell" | null>(null);
const [logPinned, setLogPinned] = useState(true);
const [nowMs, setNowMs] = useState(() => Date.now());

const logId = useRef(1);
const gameRef = useRef<GameState | null>(null);
const foesRef = useRef<Foe[]>([]);
const fightRef = useRef<number | null>(null);
const logBoxRef = useRef<HTMLDivElement | null>(null);
const busyDoneRef = useRef<(() => void) | null>(null);
const busyIdRef = useRef(1);
const autoPotionWarnedRef = useRef(false);
const counterReadyRef = useRef(false); // 招架／閃躲成功後，下一招反擊（殺招觸發率大增）

gameRef.current = game;
foesRef.current = foes;
fightRef.current = fightUid;

const pushLog = useCallback((text: string, kind: LogKind = "sys") => {
/* 系統訊息（升級、歷練、進度、貢獻）改淡色小字，不搶小說正文 */
const isNote = /歷練值提升|熟練度累積達門檻|精進至 \d+ 級|門派貢獻 \+|任務「.*」進度|剿匪任務進度|週天進度/.test(text);
setLog((prev) => [...prev.slice(-260), { id: logId.current++, text, kind: isNote ? "note" : kind }]);
}, []);

const pushLogSegments = useCallback((segments: { text: string; kind: LogKind }[]) => {
setLog((prev) => [
...prev.slice(-260),
{ id: logId.current++, text: segments.map((x) => x.text).join(" "), kind: "hit" as LogKind, segments },
]);
}, []);

const describeRoom = useCallback(
(g: GameState) => {
if (g.activeCave) {
const c = g.activeCave;
pushLog(`== ${caveName(c)} · ${c.theme}（${ROOMS[c.originRoomId]?.name ?? ""}附近）==`, "room");
pushLog(CAVE_THEMES[c.theme], "sys");
pushLog(`兇險程度：${dangerLabel(Math.round(c.baseLilian * CAVE_RARITY[c.rarity].foeMult))}。${relativeDangerText(lilianOf(g), Math.round(c.baseLilian * CAVE_RARITY[c.rarity].foeMult))}`, "sys");
if (c.foesLeft > 0) pushLog(`洞內尚有 ${c.foesLeft} 隻怪物盤踞，擊敗牠們才能搜尋寶藏。`, "hurt");
else if (!c.chestOpened) pushLog(c.chestLocked ? "怪物已清，洞深處有一口上鎖的寶箱。" : "怪物已清，洞深處有一口寶箱。", "reward");
return;
}
const room = ROOMS[g.roomId];
if (!room) return;
pushLog("== " + room.name + " ==", "room");
pushLog(room.desc, "sys");
const exits = (Object.keys(room.exits) as Dir[]).map((d) => DIR_LABEL[d]).join("、");
pushLog(`出口：${exits}`, "sys");
if (room.npcs.length) pushLog(`這裡有：${room.npcs.join("、")}`, "talk");
const baseDanger = roomDangerLilian(room.id);
if (baseDanger > 0)
pushLog(`此地兇險程度：${dangerLabel(baseDanger)}。${relativeDangerText(lilianOf(g), baseDanger)}（你的歷練值 ${lilianOf(g)}）`, "sys");
const jobHere = JOBS[room.id];
if (jobHere) pushLog(`這裡可打工「${jobHere.name}」向${jobHere.boss}領工錢，賺取銀兩。`, "talk");
if (SHOPS[room.id]) pushLog(`這裡有商人（${MERCHANT_NAME[room.id] ?? "商人"}）：按「買東西」看商品、「賣東西」賣材料與裝備，不會把全部商品攤開來。`, "talk");
if (room.rest) pushLog("這裡可住店休息（5 兩），回復氣血內力並解除異常。", "talk");
if (room.librarySect) pushLog(`這裡是${sectOf(room.librarySect).name}藏經閣，依門派階級分層閱覽功法與高階生活典籍——下方藏經閣面板會標明每層需要什麼階級、還差多少。`, "talk");
{
const storyHere = STORIES.find((d) => d.giverRoom === room.id && !(g.story?.done ?? []).includes(d.id) && g.story?.activeId !== d.id);
if (storyHere && !g.story?.activeId) pushLog(`📖 ${storyHere.giver}似乎有事相託——劇情「${storyHere.title}」可在下方江湖劇情面板接取。`, "talk");
const cur = activeStory(g);
if (cur && storyTargetRoom(g) === room.id) pushLog(`📖 劇情「${cur.def.title}」目標在此：${cur.stage.objective}。`, "talk");
}
if (room.sectId) {
const hs = sectOf(room.sectId);
if (!g.sect)
pushLog(`這裡是${hs.name}山門。你可向${hs.npcs.guide}申請拜入${hs.name}，從外門弟子做起（點下方按鈕申請）。${sectGenderLockText(hs.id)}${hs.id === "xiaoyao" && !(g.sectHistory ?? []).includes("xiaoyao") ? `逍遙派另需悟性 16（你目前 ${g.attrs.wit}）並解開珍瓏棋局奇遇（${g.story?.flags.xiaoyao_clue ? "已解開" : "尚未解開，先到洛水渡口找擺棋老人接劇情「珍瓏棋局」"}）。` : ""}${(g.sectHistory ?? []).includes(hs.id) ? "你曾是本派弟子，重新加入貢獻從零開始。" : ""}`, "talk");
else if (g.sect === hs.id)
pushLog(`回到師門。找${hs.npcs.steward}接／回報門派任務賺貢獻，找師長學藝，找${hs.npcs.librarian}以貢獻兌換秘笈與裝備——人都在下方，直接與他們互動。`, "talk");
else
pushLog(`這裡是${hs.name}山門。你是${sectOf(g.sect).name}弟子，${hs.name}的師長不會傳你武功；想改投${hs.name}，先回師門辭行退出${sectOf(g.sect).name}（貢獻歸零、武功保留，日後也可重新加入原門派）。`, "talk");
}
},
[pushLog],
);

/* 載入存檔 */
useEffect(() => {
if (loaded || saveQuery.isPending) return;
setLoaded(true);
const raw = saveQuery.data?.data;
if (raw) {
try {
const parsed = JSON.parse(raw) as GameState;
const convertedLegacy = (parsed.level ?? 1) > 1 && parsed.legacyHpBonus === undefined;
const g = normalizeSave(parsed);
if (g && g.name && ROOMS[g.roomId]) {
const convertedSilver = g.potentialConverted ?? 0;
g.potentialConverted = 0;
setGame(g);
setFoes(g.activeCave ? spawnCaveFoes(g.activeCave) : spawnFoes(g.roomId));
pushLog("你回到江湖。風還是那陣風，路還是那條路。", "talk");
if (convertedSilver > 0)
pushLog(`江湖規矩改了：潛能已取消，武功靠慢慢練熟練度精進。你原有的潛能已等值換成銀兩 +${convertedSilver}，不吃虧。`, "reward");
if (convertedLegacy)
pushLog(`江湖已不再看人物等級——你原有的等級加成已等值轉換保留（氣血上限 +${g.legacyHpBonus}、內力上限 +${g.legacyMpBonus}），不會削弱。往後強弱看技能熟練與內力深淺，歷練值目前 ${lilianOf(g)}。`, "reward");
describeRoom(g);
return;
}
} catch {
/* 存檔損壞則重新創角 */
}
}
}, [loaded, saveQuery.isPending, saveQuery.data, pushLog, describeRoom]);

/* 自動存檔 */
const putSave = useMutation({
mutationFn: (data: string) => api.putSave({ data}),
onSuccess: () => setSaveState("saved"),
onError: () => setSaveState("idle"),
});
const putSaveRef = useRef(putSave.mutate);
putSaveRef.current = putSave.mutate;
useEffect(() => {
if (!game) return;
setSaveState("saving");
const t = setTimeout(() => putSaveRef.current(JSON.stringify(game)), 700);
return () => clearTimeout(t);
}, [game]);

/* log 自動捲到底：玩家往上捲看前文時暫停，出現回到底部按鈕 */
useEffect(() => {
if (!logPinned) return;
const box = logBoxRef.current;
if (box) box.scrollTop = box.scrollHeight;
}, [log, logPinned]);
const onLogScroll = () => {
const box = logBoxRef.current;
if (!box) return;
setLogPinned(box.scrollHeight - box.scrollTop - box.clientHeight < 48);
};
const scrollLogToBottom = () => {
const box = logBoxRef.current;
if (box) box.scrollTop = box.scrollHeight;
setLogPinned(true);
};
/* 冷卻/忙碌倒數顯示用時鐘 */
useEffect(() => {
const needClock = busy !== null || (game?.potionReadyAt ?? 0) > Date.now();
if (!needClock) return;
const t = setInterval(() => setNowMs(Date.now()), 400);
return () => clearInterval(t);
}, [busy, game?.potionReadyAt]);
/* 忙碌動作（打工/採藥/勤務）時間到才結算，防連點刷 */
useEffect(() => {
if (!busy) return;
const t = setTimeout(() => {
const done = busyDoneRef.current;
busyDoneRef.current = null;
setBusy(null);
done?.();
}, Math.max(0, busy.endsAt - Date.now()));
return () => clearTimeout(t);
}, [busy]);
const startBusy = (label: string, seconds: number, done: () => void) => {
busyDoneRef.current = done;
setBusy({ id: busyIdRef.current++, label, endsAt: Date.now() + seconds * 1000 });
setNowMs(Date.now());
};

const update = useCallback((fn: (g: GameState) => GameState) => {
setGame((prev) => (prev? fn(prev): prev));
}, []);

/* 飽食／口渴下降與描述提醒（跨越門檻時以文字告知，不自動進食） */
const applyNeeds = useCallback((g: GameState, satietyDelta: number, thirstDelta: number): string[] => {
const logs: string[] = [];
const beforeS = g.satiety;
const beforeT = g.thirst;
g.satiety = Math.min(100, Math.max(0, g.satiety + satietyDelta));
g.thirst = Math.min(100, Math.max(0, g.thirst + thirstDelta));
const cross = (before: number, after: number, threshold: number) => before > threshold && after <= threshold;
if (cross(beforeT, g.thirst, 50)) logs.push("你覺得有些口渴，喉嚨微微發乾。背包裡若有水囊，不妨喝一口。");
if (cross(beforeT, g.thirst, 30)) logs.push("你口乾舌燥，嘴唇都有些乾裂了，快到背包裡喝點水吧。");
if (cross(beforeT, g.thirst, 12)) logs.push("你渴得頭昏眼花，喉嚨像要冒煙——再不喝水，怕是要撐不住了！");
if (cross(beforeS, g.satiety, 50)) logs.push("你的肚子咕咕叫了幾聲，有些餓了。背包裡若有乾糧，可以拿出來吃。");
if (cross(beforeS, g.satiety, 30)) logs.push("你腹中空空，餓得發慌，手腳都有些發軟，快到背包裡吃點東西吧。");
if (cross(beforeS, g.satiety, 12)) logs.push("你餓得前胸貼後背，眼冒金星——再不吃東西，怕是要餓暈過去！");
return logs;
}, []);

/* 飽食口渴只依行動下降，不隨現實時間衰減——看手冊、讀前文不會餓。 */

/* ---------- 移動 ---------- */
const move = useCallback(
(dir: Dir, fromAuto = false) => {
const g = gameRef.current;
if (!g) return false;
if (fightRef.current!== null) {
pushLog("你正與人交手，無法離開！先擊敗對手或逃跑。", "hurt");
return false;
}
if (g.activeCave) {
pushLog("你身在洞穴之中，先離開洞穴再趕路吧（點「離開洞穴」）。", "sys");
return false;
}
if (busy) {
pushLog(`你正忙著${busy.label}，先把手邊的事做完再趕路。`, "sys");
return false;
}
if (!fromAuto) setAutoPath(null);
const room = ROOMS[g.roomId];
const next = room?.exits[dir];
if (!next) {
pushLog(`往${DIR_LABEL[dir]}沒有路。`, "sys");
return false;
}
const gate = ROOM_GATES[next];
if (gate) {
const sect = currentSect(g);
const fwLv = g.skillLevels.footwork ?? 1;
const qgTier = equippedQinggongTier(g, sect);
const currentGate = ROOM_GATES[g.roomId];
const returning = currentGate !== undefined && currentGate.footwork >= gate.footwork;
if (!returning && !gatePassable(g, next)) {
pushLog(
`前方是「${ROOMS[next]?.name}」，${gate.desc}需基礎身法 ${gate.footwork} 級（你目前 ${fwLv} 級，還差 ${gate.footwork - fwLv} 級），或在身法欄位裝備${gate.qinggongTier === 1 ? "門派入門輕功" : gate.qinggongTier === 2 ? "門派進階輕功" : "門派絕招輕功"}（你目前身法欄位${qgTier === 0 ? "裝備基礎身法" : `裝備輕功階級 ${qgTier}`}），才能攀登通過。練基礎身法熟練度（移動、閃避、苦練），或到「武功」頁把已學輕功裝備上身法欄位再來吧。`,
"hurt",
);
return false;
}
}
setMeditating(false);
setStudying(false);
setTraining(null);
const arrivedMarker = g.mapMarker === next;
const ng: GameState = {...g, roomId: next, mapMarker: arrivedMarker ? null : g.mapMarker ?? null, caveCooldown: Math.max(0, g.caveCooldown - 1), sectMission: g.sectMission ? {...g.sectMission} : null, skillLevels: {...g.skillLevels}, skillExp: {...g.skillExp}, visitedRooms: [...new Set([...(g.visitedRooms ?? []), next])], story: g.story ? { ...g.story, done: [...g.story.done], flags: { ...g.story.flags } } : { activeId: null, stage: 0, progress: 0, done: [], flags: {} }, inventory: {...g.inventory}, manuals: {...g.manuals}, blueprintItems: {...g.blueprintItems}};
const moveSect = currentSect(ng);
const footworkLogs = addSkillExp(ng, moveSect, "footwork", 1);
if (moveSect && ng.equipped.dodge !== "footwork")
footworkLogs.push(...addSkillExp(ng, moveSect, ng.equipped.dodge, 0.5));
let missionDoneText = "";
if (ng.sectMission) {
const m = missionOf(ng.sectMission.id);
if (m && (m.kind === "patrol" || m.kind === "deliver") && m.target === next && ng.sectMission.progress < m.need) {
ng.sectMission.progress = m.need;
missionDoneText = `門派任務「${m.name}」目標達成！回師門向執事弟子回報，領取貢獻 ${m.contribution}。`;
}
}
const needsLogs = applyNeeds(ng, -0.4, -0.4);
/* 劇情 goto 段：抵達目標自動推進 */
const storyLogs: string[] = [];
{
const cur = activeStory(ng);
if (cur && cur.stage.kind === "goto" && cur.stage.room === next) storyLogs.push(...advanceStory(ng));
}
/* 進入野外地圖時，低機率發現洞穴／地道（冷卻期間不觸發） */
let discovery: Discovery | null = null;
if (!ng.pendingDiscovery && ng.caveCooldown <= 0) {
discovery = rollDiscovery(next);
if (discovery) ng.pendingDiscovery = discovery;
}
const nf = spawnFoes(next);
setGame(ng);
setFoes(nf);
pushLog(`你往${DIR_LABEL[dir]}走去……`, "sys");
if (arrivedMarker) pushLog(`📍 你抵達了地圖上標示的地點「${roomNameOf(next)}」，標示已清除。`, "reward");
describeRoom(ng);
if (nf.length) pushLog(`這裡有：${nf.map((f) => f.name).join("、")}（兇險程度：${dangerLabel(roomDangerLilian(next))}）`, "hurt");
for (const f of nf) { const line = foeSpawnLine(f); if (line) pushLog(line, "hurt"); }
if (missionDoneText) {
pushLog(missionDoneText, "reward");
const m2 = ng.sectMission ? missionOf(ng.sectMission.id) : undefined;
if (m2 && !ng.pendingChoice) {
ng.pendingChoice = m2.kind === "deliver"
? { id: "deliver-arrival", title: "書信送到了，卻不見收信人", text: `你到了${roomNameOf(next)}，收信人卻不在。桌上壓著一張字條，說是出門辦事，傍晚才回。`, options: [{ id: "wait", label: "在原地等他回來（耗些體力，多得謝禮）" }, { id: "leave-note", label: "留字條託人轉交，先回師門" }] }
: { id: "patrol-arrival", title: "巡視時發現可疑腳印", text: "你在巡視處發現一串新鮮的腳印，往林子深處延伸，像是有人剛離開不久。", options: [{ id: "track", label: "循著腳印追蹤（可能有收穫，也可能耗體力）" }, { id: "report-first", label: "先回師門回報，不節外生枝" }] };
setGame({ ...ng });
}
}
for (const line of storyLogs) pushLog(line, "talk");
for (const line of footworkLogs) pushLog(line, "reward");
for (const line of needsLogs) pushLog(line, "hurt");
/* 自動尋路途中遇到精英／Boss 就停下來提示，不要硬走到底 */
if (fromAuto && nf.some((f) => f.tier !== "normal")) {
pushLog("🧭 自動尋路停下：前方有精英級以上的對手，是否交手由你決定（點攻擊或繞路）。", "hurt");
if (discovery) {
pushLog(pick(DISCOVERY_LINES[discovery.rarity]).replaceAll("{kind}", discovery.kind), "reward");
}
return "stop" as unknown as boolean;
}
if (discovery) {
pushLog(pick(DISCOVERY_LINES[discovery.rarity]).replaceAll("{kind}", discovery.kind), "reward");
pushLog(`你發現了一處${caveName(discovery)}，看來像是「${discovery.theme}」。洞內兇險程度約為「${dangerLabel(Math.round(discovery.baseLilian * CAVE_RARITY[discovery.rarity].foeMult))}」，${relativeDangerText(lilianOf(ng), Math.round(discovery.baseLilian * CAVE_RARITY[discovery.rarity].foeMult))}要進去探一探嗎？（點下方「進入${discovery.kind}」或「不理會」）`, "talk");
}
return true;
},
[pushLog, describeRoom, applyNeeds, busy],
);

/* ---------- 隨機洞穴：進入 / 不理會 / 離開 / 開寶箱 ---------- */
const declineDiscovery = () => {
const g = gameRef.current;
if (!g?.pendingDiscovery) return;
update((p) => ({...p, pendingDiscovery: null, caveCooldown: 30}));
pushLog("你搖搖頭，決定不冒這個險，繼續趕路。洞口很快被草木掩住，再也找不著了。（接下來一段路不會再發現洞穴）", "sys");
};

const enterCave = () => {
const g = gameRef.current;
if (!g?.pendingDiscovery) return;
if (fightRef.current !== null) return pushLog("交手之中，無法分心探洞！先擊敗對手或逃跑。", "hurt");
const d = g.pendingDiscovery;
const cave: CaveState = {
originRoomId: d.roomId,
kind: d.kind,
rarity: d.rarity,
baseLilian: d.baseLilian,
theme: d.theme,
foesLeft: CAVE_RARITY[d.rarity].foeCount,
chestLocked: Math.random() < CAVE_RARITY[d.rarity].lockChance,
chestOpened: false,
};
const ng = cloneGame(g);
ng.pendingDiscovery = null;
ng.activeCave = cave;
const needsLogs = applyNeeds(ng, -0.4, -0.4);
setGame(ng);
setFoes(spawnCaveFoes(cave));
setMeditating(false);
setStudying(false);
pushLog(`你深吸一口氣，彎腰鑽進${caveName(cave)}……`, "talk");
describeRoom(ng);
for (const line of needsLogs) pushLog(line, "hurt");
};

const leaveCave = () => {
const g = gameRef.current;
if (!g?.activeCave) return;
if (fightRef.current !== null) return pushLog("交手之中，無法脫身離開洞穴！先擊敗對手或逃跑。", "hurt");
const cave = g.activeCave;
const ng = cloneGame(g);
ng.activeCave = null;
ng.caveCooldown = 30;
ng.roomId = cave.originRoomId;
setGame(ng);
setFoes(spawnFoes(cave.originRoomId));
pushLog(
cave.chestOpened
? `你滿載而歸，鑽出${cave.kind}，回到${ROOMS[cave.originRoomId]?.name}。身後的洞口悄然崩塌，再也找不著了。`
: `你離開${cave.kind}，回到${ROOMS[cave.originRoomId]?.name}。身後的洞口悄然崩塌——${cave.foesLeft > 0 ? "洞內的怪物與寶藏" : "那口未開的寶箱"}，怕是再也找不回來了。`,
"sys",
);
describeRoom(ng);
};

/* 開寶箱獎勵結算（直接改 ng），回傳訊息 */
const chestRewards = (ng: GameState, cave: CaveState): string[] => {
const mult = CAVE_RARITY[cave.rarity].rewardMult;
const logs: string[] = [];
const silver = Math.round(rand(20, 45) * mult + cave.baseLilian * 0.4 + rand(8, 16) * mult * 2);
ng.silver += silver;
logs.push(`寶箱開啟！你獲得銀兩 ${silver}。${cave.theme === "前輩洞府" ? "箱底還壓著前輩的一句話：「武功無捷徑，唯勤練爾。」" : cave.theme === "古墓地道" ? "陪葬的金銀在火光下閃著幽光。" : ""}`);
if (Math.random() < 0.7) {
ng.potions += 1;
logs.push("箱中還有一包金創藥。");
}
if (Math.random() < 0.5) {
ng.inventory.bun = (ng.inventory.bun ?? 0) + 2;
ng.inventory.water = (ng.inventory.water ?? 0) + 2;
logs.push("箱底壓著乾糧與水囊（饅頭 x2、水囊 x2，已放入背包）。");
}
const sect = currentSect(ng);
if (sect && Math.random() < 0.25 + mult * 0.08) {
const unlearned = [...sect.skills, ...qinggongOf(sect)].filter((sk) => !ng.learned.includes(sk.id));
if (unlearned.length) {
const drop = pick(unlearned);
ng.manuals[drop.id] = (ng.manuals[drop.id] ?? 0) + 1;
logs.push(`★ 箱中竟藏著一本「${drop.name}秘笈」！需讀書識字 ${drop.literacyReq} 級才能研讀，到背包裡查看。`);
}
}
/* 寶箱裝備：品質依洞穴稀有程度，傳說洞穴可能開出極品 */
if (Math.random() < 0.35 + mult * 0.08) {
const bases = [...SHOP_GEAR, ...DROP_GEAR].filter((e) => e.id !== "xuantie_sword");
const base = pick(bases);
const quality = rollChestQuality(cave.rarity);
const inst = makeGearInstance(base, quality);
ng.gearBag.push(inst);
logs.push(`★ 箱中還有一件【${QUALITY_LABEL[quality]}】「${inst.name}」（${GEAR_SLOT_LABEL[inst.slot]}，${gearInstanceText(inst)}），已放入背包。`);
}
if (Math.random() < 0.4) {
const mat = pick(["fine_iron", "leather", "silk", "jade", "lingherb", "gem_shard", "gold_thread"]);
ng.inventory[mat] = (ng.inventory[mat] ?? 0) + 1;
logs.push(`箱中還有製作材料「${ITEMS[mat]?.name}」x1。`);
}
/* 特殊圖紙：稀有以上洞穴有機會 */
if ((cave.rarity === "rare" || cave.rarity === "legendary") && Math.random() < 0.35) {
const specials = RECIPES.filter((r) => r.stage === 3 && !ng.blueprints.includes(r.id));
if (specials.length) {
const recipe = pick(specials);
ng.blueprintItems[recipe.id] = (ng.blueprintItems[recipe.id] ?? 0) + 1;
logs.push(`★ 箱底壓著一張特殊圖紙「${recipe.name}」！需${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name} ${recipe.levelReq} 級、讀書識字 40 級才能研讀，到「製作」頁查看。`);
}
}
/* 特殊內功秘笈：傳說洞穴極低機率 */
if (cave.rarity === "legendary" && Math.random() < 0.08) {
const unlearned = SPECIAL_INNERS.filter((sk) => !ng.learned.includes(sk.id) && (ng.manuals[sk.id] ?? 0) === 0);
if (unlearned.length) {
const drop = pick(unlearned);
ng.manuals[drop.id] = (ng.manuals[drop.id] ?? 0) + 1;
logs.push(`★★ 箱底暗格藏著一本「${drop.name}秘笈」！研讀需讀書識字 ${drop.literacyReq} 級，到背包裡查看。`);
}
}
return logs;
};

const openChest = (method: "inner" | "lockpick") => {
const g = gameRef.current;
if (!g?.activeCave) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇開寶箱！", "hurt");
const cave = g.activeCave;
if (cave.foesLeft > 0) return pushLog(`洞內還有 ${cave.foesLeft} 隻怪物盤踞，先擊敗牠們才能安心開寶箱。`, "hurt");
if (cave.chestOpened) return pushLog("寶箱已經開過了，空空如也。", "sys");
const ng = cloneGame(g);
if (!cave.chestLocked) {
ng.activeCave = {...cave, chestOpened: true};
const logs = chestRewards(ng, cave);
setGame(ng);
pushLog("你掀開寶箱蓋子——", "reward");
for (const line of logs) pushLog(line, "reward");
return;
}
if (method === "inner") {
const rarityIdx = ["common", "uncommon", "rare", "legendary"].indexOf(cave.rarity);
const needMaxMp = 50 + cave.baseLilian + rarityIdx * 25;
const cost = 30 + rarityIdx * 15;
if (maxMpOf(g) < needMaxMp)
return pushLog(`你運起內力一震，寶箱的鐵鎖紋絲不動——這把鎖需內力上限達 ${needMaxMp} 才能震開，你目前內力上限 ${maxMpOf(g)}。打坐運轉週天突破內力上限，或改用開鎖技能撬開吧。`, "hurt");
if (g.mp < cost)
return pushLog(`以內力震開寶箱需耗內力 ${cost}，你目前內力 ${g.mp}，先打坐回復內力再試。`, "sys");
ng.mp -= cost;
ng.activeCave = {...cave, chestOpened: true, chestLocked: false};
const logs = chestRewards(ng, cave);
setGame(ng);
pushLog(`你掌心抵住鐵鎖，內力如潮水般湧出——「喀嚓」一聲，鐵鎖應聲而斷！（內力 -${cost}）`, "reward");
for (const line of logs) pushLog(line, "reward");
return;
}
/* 開鎖撬箱 */
if (!g.learned.includes("lockpick"))
return pushLog("你對著鐵鎖束手無策——你還沒學開鎖技能。去鎮西巷口向老乞丐拜師學習，或以深厚內力震開它。", "sys");
const lv = g.skillLevels.lockpick ?? 1;
const rarityIdx = ["common", "uncommon", "rare", "legendary"].indexOf(cave.rarity);
const chance = Math.min(0.95, 0.45 + lv * 0.005 + ((g.inventory.lockpick_tool ?? 0) > 0 ? 0.1 : 0) - rarityIdx * 0.1);
const logs = addSkillExp(ng, currentSect(g), "lockpick", 2);
if (Math.random() < chance) {
ng.activeCave = {...cave, chestOpened: true, chestLocked: false};
logs.push(...chestRewards(ng, cave));
setGame(ng);
pushLog(`你取出鐵絲探入鎖孔，凝神撥弄片刻——「喀」的一聲，鎖開了！（開鎖 ${lv} 級）`, "reward");
} else {
const trap = Math.random() < 0.3 ? Math.max(1, Math.round(maxHpOf(g) * 0.04)) : 0;
if (trap > 0) ng.hp = Math.max(1, ng.hp - trap);
setGame(ng);
pushLog(`你撬了半天，鐵鎖紋絲不動${trap > 0 ? `，還觸動了箱上的暗針，氣血 -${trap}` : ""}。開鎖 ${lv} 級，成功率約 ${Math.round(chance * 100)}%，可以再試，或改以內力震開。`, "hurt");
}
for (const line of logs) pushLog(line, "reward");
};

/* ---------- 戰鬥 ---------- */
const startFight = useCallback(
(uid: number) => {
const foe = foesRef.current.find((f) => f.uid === uid);
if (!foe || fightRef.current!== null) return;
if (busy) return pushLog(`你正忙著${busy.label}，先把手邊的事做完再動手。`, "sys");
setMeditating(false);
setStudying(false);
setTraining(null);
setAutoPath(null);
autoPotionWarnedRef.current = false;
counterReadyRef.current = false;
setFightUid(uid);
pushLog(pickVaried("fight-start", FIGHT_START_LINES).replaceAll("{foe}", foe.name), "talk");
},
[pushLog, busy],
);

const flee = useCallback(() => {
const g = gameRef.current;
if (!g || fightRef.current === null) return;
const sect = currentSect(g);
const fleeFoe = foesRef.current.find((f) => f.uid === fightRef.current);
const fleeChance =
0.45 + g.attrs.agi * 0.02 + Math.min(0.15, (g.skillLevels.footwork ?? 1) * 0.0005) +
equippedQinggongTier(g, sect) * 0.05 -
(fleeFoe?.tier === "boss" ? 0.15 : fleeFoe?.tier === "elite" ? 0.07 : 0) -
(hasStatus(g.statuses, "paralyze") ? 0.15 : 0);
if (Math.random() < fleeChance) {
setFightUid(null);
if (g.disarmedRounds > 0) pushLog(`你逃跑時順手撈回了${g.equippedGear.weapon ? `「${gearOf(g.equippedGear.weapon)?.name}」` : "自己的兵器"}，戰鬥結束，拆卸狀態解除。`, "action");
pushLog(pickVaried("flee-ok", FLEE_OK_LINES), "sys");
const ng: GameState = {...g, disarmedRounds: 0, skillLevels: {...g.skillLevels}, skillExp: {...g.skillExp}};
const logs = addSkillExp(ng, sect, "footwork", 2);
if (sect && ng.equipped.dodge !== "footwork") logs.push(...addSkillExp(ng, sect, ng.equipped.dodge, 1));
setGame(ng);
for (const line of logs) pushLog(line, "reward");
} else {
pushLog(pickVaried("flee-fail", FLEE_FAIL_LINES), "hurt");
}
}, [pushLog]);

const combatTick = useCallback(() => {
const g0 = gameRef.current;
const uid = fightRef.current;
if (!g0 || uid === null) return;
const foe0 = foesRef.current.find((f) => f.uid === uid);
if (!foe0) {
setFightUid(null);
return;
}
const sect = currentSect(g0);
const g: GameState = {...g0, skillLevels: {...g0.skillLevels}, skillExp: {...g0.skillExp}, manuals: {...g0.manuals}, inventory: {...g0.inventory}, gearBag: [...g0.gearBag], statuses: g0.statuses.map((x) => ({ ...x })), blueprintItems: {...g0.blueprintItems}, sectMission: g0.sectMission ? {...g0.sectMission} : null, killMoves: Object.fromEntries(Object.entries(g0.killMoves ?? {}).map(([k, v]) => [k, { ...v }])), story: g0.story ? { ...g0.story, done: [...g0.story.done], flags: { ...g0.story.flags } } : { activeId: null, stage: 0, progress: 0, done: [], flags: {} }};
let foe: Foe = {...foe0, statuses: foe0.statuses.map((x) => ({ ...x }))};
const maxHp = maxHpOf(g);
const maxMp = maxMpOf(g);
/* 本回合所有訊息先收集，回合結束合併成一段小說正文；系統訊息另成淡色小字 */
const roundLines: { text: string; kind: LogKind }[] = [];
const clog = (text: string, kind: LogKind = "sys") => { roundLines.push({ text, kind }); };
const flushRound = () => {
const notes = roundLines.filter((l) => /歷練值提升|熟練度累積達門檻|精進至 \d+ 級|門派貢獻 \+|任務「.*」進度|剿匪任務進度/.test(l.text));
const body = roundLines.filter((l) => !notes.includes(l));
if (body.length) pushLogSegments(body);
for (const n of notes) pushLog(n.text, "note");
};
/* 戰鬥消耗體力：飽食口渴同速、緩慢下降 */
g.satiety = Math.max(0, g.satiety - 0.15);
g.thirst = Math.max(0, g.thirst - 0.15);
/* 自動解毒：中毒時自動服解毒丹（可在武功頁開關） */
if (g.autoAntidote && hasStatus(g.statuses, "poison") && (g.inventory.antidote ?? 0) > 0) {
g.inventory.antidote = (g.inventory.antidote ?? 1) - 1;
g.statuses = g.statuses.filter((x) => x.type !== "poison");
clog("你摸出解毒丹服下，毒氣漸漸化去。（自動解毒）", "heal");
}
/* 自動吃藥：氣血低於設定值自動服金創藥，藥有 10 秒冷卻，不能連嗑；金創藥同時止血 */
if (g.autoPotionThreshold > 0 && (g.hp / maxHp) * 100 <= g.autoPotionThreshold) {
if (g.potions > 0 && Date.now() >= g.potionReadyAt) {
const amt = Math.round(maxHp * 0.45 * (g.sect === "emei" ? 1.5 : 1) * (1 + (innerEffectsOf(g, sect).healPct ?? 0)));
g.potions -= 1;
g.hp = Math.min(maxHp, g.hp + amt);
if (hasStatus(g.statuses, "bleed")) { g.statuses = g.statuses.filter((x) => x.type !== "bleed"); clog("金創藥敷上傷口，血止住了。", "heal"); }
g.potionReadyAt = Date.now() + 10000;
clog(`${potionLine({ name: g.name, isSelf: true })}氣血回復 ${amt}。（剩 ${g.potions} 包，冷卻 10 秒）`, "heal");
} else if (!autoPotionWarnedRef.current) {
autoPotionWarnedRef.current = true;
clog(g.potions <= 0 ? "氣血已低於自動吃藥門檻，但你身上沒有金創藥了！" : "氣血已低，但金創藥還在冷卻中，撐住！", "hurt");
}
}

/* 決定本回合出招：依手上武器種類用對應欄位（劍法／刀法／棍棒法／拳掌／暗器）；
   兵器被拆卸或切換拳腳時改用拳掌欄位。絕招欄位已取消，改殺招系統。 */
const weaponSlot = currentWeaponSlot(g);
const wasDisarmed = g.disarmedRounds > 0;
const fallbackSkill = skillOf(sect, "basic") ?? (COMMON_SKILLS[0] as Skill);
let skill: Skill = skillOf(sect, g.equipped[weaponSlot] ?? "basic") ?? fallbackSkill;
if ((skill.kind !== "attack" && skill.kind !== "ult") || !g.learned.includes(skill.id)) skill = fallbackSkill;
if (skill.id !== "foundation" && skillWeaponType(sect, skill) !== weaponSlot) skill = fallbackSkill;
const slotCost = effectiveMpCost(skill, g.skillLevels[skill.id] ?? 1);
if (slotCost > g.mp && skill.id !== "basic") {
clog(`你內力不足（需 ${slotCost}，招式越熟練耗內力越多），使不出${WEAPON_SLOT_LABEL[weaponSlot]}裝備的「${skill.name}」，改以基本拳腳應敵。`, "sys");
skill = fallbackSkill;
}
const sLv = g.skillLevels[skill.id] ?? 1;
const innerFx = innerEffectsOf(g, sect);
const counterReady = counterReadyRef.current;
counterReadyRef.current = false;

const playerParalyzed = hasStatus(g.statuses, "paralyze");
if (playerParalyzed && Math.random() < 0.25) {
clog("你穴道被封，手腳麻痺，這一招慢了半拍，沒能出手！", "hurt");
counterReadyRef.current = counterReady; // 沒出手，反擊機會保留
} else {
g.mp -= effectiveMpCost(skill, sLv);
const foundationLv = g.skillLevels.foundation ?? 1;
const isSectSkill = SECTS.some((x) => x.skills.some((sk) => sk.id === skill.id));
const hungerFactor = g.satiety <= 12 ? 0.8 : g.satiety <= 30 ? 0.9 : 1;
const killDef = killMoveOf(skill);
const km = g.killMoves?.[skill.id];
let killTriggered = false;
let killMult = 1;
if (killDef && km && Math.random() < killTriggerChance(km.level, counterReady)) {
const kmCost = killMoveMpCost(km.level);
if (g.mp >= kmCost) {
g.mp -= kmCost;
killTriggered = true;
killMult = killMoveDamageMult(km.level);
} else {
clog(`你「${skill.name}」殺招將發未發，內力不繼（需額外內力 ${kmCost}），只得收招改以常式應敵。`, "sys");
}
}
const doStrike = (extra: boolean): number => {
const base =
(4 + g.attrs.str * 0.55) *
(1 + (sLv - 1) * 0.006) *
(isSectSkill ? 1 + foundationLv * 0.0015 : 1) *
hungerFactor *
(1 + (innerFx.atkPct ?? 0)) *
(g.sect === "mingjiao" ? 1 + Math.max(0, 1 - g.hp / maxHp) * 0.25 : 1); // 明教特長：氣血越低攻擊越猛（最高 +25%）
let dmg = base * skill.power * rand(0.85, 1.15) + gearStats(g).atk;
let crit = false;
const critChance = 0.06 + g.attrs.agi * 0.008 + (g.sect === "huashan" ? 0.12 : 0) + (skill.critBonus ?? 0) + (innerFx.crit ?? 0) + gearStats(g).crit + (hasStatus(foe.statuses, "paralyze") ? 0.1 : 0);
if (Math.random() < critChance) { crit = true; dmg *= 1.7; }
if (!extra && killTriggered) dmg *= killMult;
if (!extra && counterReady && !killTriggered) dmg *= 1.15;
if (extra) dmg *= 0.55;
dmg = Math.max(1, Math.round(dmg - foe.def));
foe = { ...foe, curHp: foe.curHp - dmg };
const line = (!extra && killTriggered && killDef
? killDef.line
: pickVaried(skill.id, skillLines(sect, skill))).replaceAll("{foe}", foe.name);
const dmgRatio = dmg / foe.maxHp;
const foeLeftRatio = Math.max(0, foe.curHp) / foe.maxHp;
const reactionPool = crit ? HIT_REACTIONS.crit
: foe.curHp > 0 && foeLeftRatio <= 0.25 ? HIT_REACTIONS.desperate
: dmgRatio >= 0.22 ? HIT_REACTIONS.heavy
: dmgRatio <= 0.06 ? HIT_REACTIONS.light
: HIT_REACTIONS.normal;
const reaction = pickVaried("hit-reaction", reactionPool).replaceAll("{foe}", foe.name);
const prefix = extra ? "你身法迅捷，連出第二招——"
: killTriggered ? `殺招「${killDef?.name}」${counterReady ? "（反擊）" : ""}！`
: counterReady ? "你趁勢反擊——" : "";
clog(
`${prefix}${line}，造成 ${dmg} 點傷害${crit ? "（暴擊！）" : ""}${!extra && killTriggered ? `（殺招額外耗內力 ${killMoveMpCost(km?.level ?? 1)}）` : ""}。${reaction}${foe.curHp > 0 ? foeConditionText(foe) + "。" : ""}`,
killTriggered && !extra ? "ult" : crit ? "crit" : "hit",
);
return dmg;
};
doStrike(false);
/* 殺招熟練度：只有觸發時才增加 */
if (killTriggered && km && killDef) {
km.exp = Math.round((km.exp + 2 * (learnFactor(g, skill) / 1.3)) * 100) / 100;
while (km.level < KILL_MOVE_MAX_LEVEL && km.exp >= killMoveExpNeed(km.level)) {
km.exp = Math.round((km.exp - killMoveExpNeed(km.level)) * 100) / 100;
km.level += 1;
clog(`★ 殺招「${killDef.name}」精進至 ${km.level} 級！觸發機率與傷害都提高了。`, "ult");
}
}
/* 殺招領悟：武功達門檻後，使用中純機率領悟，不加保底 */
if (killDef && !km && sLv >= killDef.threshold) {
const comprehendChance = Math.min(0.03, 0.012 * (learnFactor(g, skill) / 1.3));
if (Math.random() < comprehendChance) {
if (!g.killMoves) g.killMoves = {};
g.killMoves[skill.id] = { level: 1, exp: 0 };
clog(`★★ ${killDef.learnLine}（殺招「${killDef.name}」1 級，之後使用「${skill.name}」時有機率觸發，額外耗內力；招架／閃躲後的反擊更容易觸發）`, "ult");
}
}
/* 身法攻速：身法越高，越有機會連出第二招（武功與心法攻速加成一併計算） */
const speedChance = Math.max(0, Math.min(0.35,
Math.max(0, (g.attrs.agi - 12) * 0.012) + (skill.speedBonus ?? 0) + (innerFx.speed ?? 0),
)) * (playerParalyzed ? 0.5 : 1);
if (foe.curHp > 0 && Math.random() < speedChance) doStrike(true);
/* 異常狀態融入武功：刀法易流血、暗器淬毒、拳掌震內傷、指法點穴 */
if (foe.curHp > 0 && skill.status) {
const tangBonus = g.sect === "tangmen" && skill.status.type === "poison" && skillWeaponType(sect, skill) === "dart" ? 0.12 : 0; // 唐門特長：暗器更易中毒
const statusLine = tryApplyStatusToFoe(foe, skill.status.type, skill.status.chance + Math.min(0.1, sLv * 0.0005) + tangBonus);
if (statusLine) clog(statusLine, "crit");
}
/* 雪山特長：寒勁——刀法命中額外機率使對手手腳麻痺 */
if (foe.curHp > 0 && g.sect === "xueshan" && skillWeaponType(sect, skill) === "blade" && !hasStatus(foe.statuses, "paralyze")) {
const coldLine = tryApplyStatusToFoe(foe, "paralyze", 0.1);
if (coldLine) clog(`寒勁透體——${coldLine}`, "crit");
}
/* 拆卸兵器招式 */
if (
foe.curHp > 0 &&
skill.disarmChance &&
foe.weapon &&
!foe.disarmed &&
Math.random() < Math.min(0.35, skill.disarmChance + sLv * 0.0005)
) {
foe = { ...foe, disarmed: true };
clog(`★「${skill.name}」正中${foe.name}持兵器的手腕——「噹啷」一聲，${foe.weapon}脫手飛出！${foe.name}沒了兵器，只能改以拳腳應敵，攻勢大減。`, "disarm");
}
if (foe.curHp > 0 && Math.random() < 0.1)
clog(pickVaried("combat-ambient", COMBAT_AMBIENT), "sys");
}

/* 敵人異常狀態持續傷害（中毒／流血） */
if (foe.curHp > 0) {
for (const st of foe.statuses) {
if (st.type === "poison" || st.type === "bleed") {
const dot = Math.max(2, Math.round(foe.maxHp * (st.type === "poison" ? 0.03 : 0.025)));
foe = {...foe, curHp: foe.curHp - dot};
clog(st.type === "poison" ? `毒氣攻心，${foe.name}氣血又損了 ${dot}。` : `${foe.name}傷口血流不止，氣血又損了 ${dot}。`, "crit");
}
}
}
/* 熟練度：每次使用只增加些微熟練度（增量依悟性），累積達門檻才升級（上限 300 級）。
   門派招式同時精進基礎根基；運轉裝備的內功心法也增加其熟練度。 */
for (const line of addSkillExp(g, sect, skill.id, 1)) clog(line, "reward");
if (sect && sect.skills.some((sk) => sk.id === skill.id))
for (const line of addSkillExp(g, sect, "foundation", 0.5)) clog(line, "reward");
for (const line of addSkillExp(g, sect, g.equipped.inner, 0.3)) clog(line, "reward");

/* 敵人死亡結算：掉落與銀兩都不是必掉，什麼都沒掉時以敘述帶過 */
if (foe.curHp <= 0) {
counterReadyRef.current = false;
const silverChance = foe.kind === "dummy" ? 0
: foe.tier === "boss" ? 0.95
: foe.tier === "elite" ? 0.85
: foe.kind === "human" ? 0.65
: 0.25;
let silver = Math.random() < silverChance ? Math.round(rand(foe.silver[0], foe.silver[1])) : 0;
if (g.sect === "gaibang" && silver > 0) silver = Math.round(silver * 1.3);
g.silver += silver;
g.kills += 1;
const dropLogs = rollFoeDrops(g, foe);
const unlearnedSkills = sect
? [...sect.skills, ...qinggongOf(sect)].filter((sk) => !g.learned.includes(sk.id) && (g.manuals[sk.id] ?? 0) === 0)
: [];
const manualDrop = sect && unlearnedSkills.length > 0 &&
((foe.id === "chief" && Math.random() < 0.25) || (foe.id === "bandit" && Math.random() < 0.06))
? pick(unlearnedSkills) : null;
clog(
`${pickVaried("kill", KILL_LINES).replaceAll("{foe}", foe.name)}${silver > 0 ? `搜得銀兩 ${silver}。` : ""}`,
"reward",
);
for (const line of dropLogs) clog(line, "reward");
if (manualDrop && sect) {
g.manuals[manualDrop.id] = (g.manuals[manualDrop.id] ?? 0) + 1;
clog(
`你從${foe.name}身上搜出一本「${manualDrop.name}秘笈」！需${manualDrop.id.startsWith("qg") ? "基礎身法" : foundationSkill(sect).name} ${manualDrop.foundationReq} 級、階級達「${RANKS[SKILL_RANK_REQ[manualDrop.tier - 1] ?? 0]?.name}」、讀書識字 ${manualDrop.literacyReq} 級（目前 ${g.skillLevels.literacy ?? 1} 級）才能研讀，到背包裡查看。${prereqText(g, sect, enrichSkill(manualDrop)) ?? ""}`,
"reward",
);
}
if (silver <= 0 && dropLogs.length === 0 && !manualDrop && foe.kind !== "dummy")
clog(emptyDropLine(foe), "sys");
if (g.activeCave && g.activeCave.foesLeft > 0) {
g.activeCave = {...g.activeCave, foesLeft: g.activeCave.foesLeft - 1};
if (g.activeCave.foesLeft <= 0)
clog(`洞內怪物已清！深處有一口${g.activeCave.chestLocked ? "上鎖的" : ""}寶箱${g.activeCave.chestLocked ? "——可以學開鎖技能撬開，或以深厚內力震開" : ""}，點下方按鈕開啟。`, "reward");
else
clog(`洞內尚有 ${g.activeCave.foesLeft} 隻怪物盤踞。`, "sys");
} else if (!g.pendingDiscovery && g.caveCooldown <= 0) {
/* 在野外擊殺怪物時，也有低機率發現洞穴／地道（冷卻期間不觸發） */
const found = rollDiscovery(g.roomId);
if (found) {
g.pendingDiscovery = found;
clog(pick(DISCOVERY_LINES[found.rarity]).replaceAll("{kind}", found.kind), "reward");
clog(`你發現了一處${caveName(found)}，看來像是「${found.theme}」！要進去探一探嗎？（點下方「進入${found.kind}」或「不理會」）`, "talk");
}
}
if (g.questStage === 1 && foe.id === "bandit") {
g.questProgress += 1;
const need = 4 + g.questRound;
clog(`剿匪任務進度：${g.questProgress}/${need}`, "reward");
if (g.questProgress >= need) {
g.questStage = 2;
clog("任務完成！回悅來客棧向掌櫃的領賞。", "reward");
}
}
if (g.sectMission) {
const m = missionOf(g.sectMission.id);
if (m && m.kind === "hunt" && m.target === foe.id && g.sectMission.progress < m.need) {
g.sectMission.progress += 1;
clog(`門派任務「${m.name}」進度：${g.sectMission.progress}/${m.need}${g.sectMission.progress >= m.need ? "，目標達成！回師門向執事弟子回報領貢獻。" : ""}`, "reward");
if (g.sectMission.progress >= m.need && !g.pendingChoice) {
g.pendingChoice = { id: "hunt-done", title: "戰場上還留著東西", text: `最後一名${FOES[m.target]?.name ?? "敵人"}倒下後，你注意到地上散落著一些東西，像是對方遺落的包袱。`, options: [{ id: "search", label: "仔細搜查戰場（可能搜到銀兩或乾糧）" }, { id: "return-first", label: "不貪小利，先回師門回報" }] };
}
}
}
/* 劇情 hunt 段進度 */
{
const cur = activeStory(g);
if (cur && cur.stage.kind === "hunt" && cur.stage.foe === foe.id) {
const st = storyStateOf(g);
st.progress += 1;
const need = cur.stage.need ?? 1;
if (st.progress >= need) for (const line of advanceStory(g)) clog(line, "reward");
else clog(`📖 劇情「${cur.def.title}」進度：${st.progress}/${need}（${cur.stage.objective}）`, "reward");
}
}
/* 戰鬥結束，立即解除拆卸狀態：俯身拾回兵器，不用等回合數走完 */
if (g.disarmedRounds > 0) {
g.disarmedRounds = 0;
const myWeapon = g.equippedGear.weapon ? gearOf(g.equippedGear.weapon)?.name : null;
clog(`戰鬥結束，你俯身拾回${myWeapon ? `「${myWeapon}」` : "自己的兵器"}，重新拿在手中。`, "action");
}
const rest = foesRef.current.filter((f) => f.uid!== uid);
const room = ROOMS[g.roomId];
/* 洞穴內：怪物未清完就再冒出一隻；野外：隨機再出現一隻 */
const respawn = g.activeCave
? g.activeCave.foesLeft > rest.length
? spawnCaveFoes(g.activeCave).slice(0, 1)
: []
: room &&!room.safe && Math.random() < 0.7? spawnFoes(g.roomId).slice(0, 1): [];
const nextFoes = [...rest,...respawn];
setFoes(nextFoes);
setGame(g);
const needsLow = g.satiety <= 20 || g.thirst <= 20;
const hpLow = g.hp / maxHp <= 0.25;
const nextIsDangerous = nextFoes.length > 0 && (nextFoes[0] as Foe).tier !== "normal";
if (g.autoChain && nextFoes.length > 0 && !needsLow && !hpLow && !nextIsDangerous) {
const nxt = nextFoes[0] as Foe;
setFightUid(nxt.uid);
autoPotionWarnedRef.current = false;
clog(pickVaried("chain", CHAIN_LINES).replaceAll("{foe}", nxt.name), "talk");
} else {
setFightUid(null);
if (g.autoChain && nextFoes.length > 0 && (needsLow || hpLow || nextIsDangerous))
clog(nextIsDangerous ? `自動連戰已停下——前方是「${(nextFoes[0] as Foe).name}」，${(nextFoes[0] as Foe).tier === "boss" ? "Boss 級的對手" : "精英級的對手"}，打不打由你決定。` : needsLow ? "你又餓又渴，自動連戰已停下——先吃點東西、喝點水再戰吧（主畫面有吃喝快捷鈕）。" : "你氣血偏低，自動連戰已停下——先服藥或打坐療傷再戰吧。", "hurt");
else if (respawn.length) {
clog(`遠處又出現了${(respawn[0] as Foe).name}的身影……`, "sys");
const spawnLine = foeSpawnLine(respawn[0] as Foe);
if (spawnLine) clog(spawnLine, "hurt");
}
}
flushRound();
return;
}

/* 敵人反擊：閃避受基礎身法與門派輕功影響，成功閃避精進身法；
   被點穴麻痺時閃躲與招架都下降；敵人被點穴時可能出招遲滯。 */
const paralyzeFactor = hasStatus(g.statuses, "paralyze") ? 0.5 : 1;
const dodgeChance = (0.04 + g.attrs.agi * 0.01 + footworkDodgeBonus(g, sect) + gearStats(g).dodge + (innerEffectsOf(g, sect).dodge ?? 0) + (g.sect === "gumu" ? 0.05 : 0)) * paralyzeFactor; // 古墓特長：身法靈動，閃避 +5%
/* 招架：依招架欄位所裝武功暗定的招架數值判定（隨該武功等級微增，武當特長再加成）。
   兵器被拆卸或切換拳腳時，劍術／棒法招架使不出來，改以拳法欄位武功招架。 */
const parrySkillRaw = g.equipped.parry ? skillOf(sect, g.equipped.parry) : undefined;
const parrySkill =
parrySkillRaw && g.learned.includes(parrySkillRaw.id) &&
(parrySkillRaw.id === "foundation" || skillWeaponType(sect, parrySkillRaw) === weaponSlot)
? parrySkillRaw
: skillOf(sect, g.equipped[weaponSlot] ?? "basic") ?? skillOf(sect, g.equipped.fist);
const parryLv = parrySkill ? (g.skillLevels[parrySkill.id] ?? 1) : 1;
const parryChance = Math.min(
0.45,
((parrySkill ? parryValueOf(parrySkill) * (1 + Math.min(0.5, (parryLv - 1) * 0.002)) : 0.02) +
(innerEffectsOf(g, sect).parry ?? 0)) *
(g.sect === "wudang" ? 1.15 : 1),
) * paralyzeFactor;
if (hasStatus(foe.statuses, "paralyze") && Math.random() < 0.3) {
clog(`${foe.name}穴道被封，身形僵硬，這一招沒能出手！`, "dodge");
} else if (Math.random() < dodgeChance) {
counterReadyRef.current = true;
clog(pickVaried("dodge", DODGE_LINES).replaceAll("{foe}", foe.name) + "你身形一轉，已覓得反擊之機！", "dodge");
/* 閃躲成功增加身法武功熟練度 */
for (const line of addSkillExp(g, sect, "footwork", 2.5)) clog(line, "reward");
if (sect && g.equipped.dodge !== "footwork")
for (const line of addSkillExp(g, sect, g.equipped.dodge, 1.5)) clog(line, "reward");
} else if (Math.random() < parryChance) {
counterReadyRef.current = true;
clog(
pickVaried("parry", [
...PARRY_LINES,
`你以「{skill}」招架住了{foe}的攻勢，卸去大半力道。`,
`「當」的一聲，你以「{skill}」格開{foe}這一招，手臂微微發麻。`,
`你「{skill}」守勢一圈，化去{foe}的勁力，毫髮無傷。`,
`{foe}攻勢凌厲，你「{skill}」後發先至，恰恰封住其來路。`,
]).replaceAll("{foe}", foe.name).replaceAll("{skill}", parrySkill?.name ?? "基本拳腳"),
"parry",
);
clog("你招架得手，下一招正是反擊之時！", "parry");
/* 招架成功增加招架武功熟練度 */
if (parrySkill) for (const line of addSkillExp(g, sect, parrySkill.id, 1.5)) clog(line, "reward");
} else {
let dmg = foe.atk * (foe.disarmed ? 0.55 : 1) * (hasStatus(foe.statuses, "internal") ? 0.85 : 1) * rand(0.85, 1.15) - g.attrs.con * 0.25 - gearStats(g).def * 0.8;
if (g.sect === "shaolin") dmg *= 0.8;
dmg *= 1 - (innerEffectsOf(g, sect).defPct ?? 0);
dmg = Math.max(1, Math.round(dmg));
g.hp -= dmg;
const foeMove = foe.disarmed
? pickVaried(`foe-fist:${foe.id}`, foeFistMoves(foe))
: pickVaried(`foe:${foe.id}`, [...foe.moves, ...(EXTRA_FOE_MOVES[foe.id] ?? [])]);
const hurtReaction =
g.hp > 0 && g.hp / maxHp <= 0.25
? pickVaried("low-hp", LOW_HP_WARNINGS)
: pickVaried("hurt-reaction", HURT_REACTIONS);
clog(`${foeMove}，你受到 ${dmg} 點傷害。${hurtReaction}`, "hurt");
/* 敵人攻擊附加異常：毒蛇毒蜘蛛中毒、刀傷流血、野豬衝撞震內傷 */
if (g.hp > 0 && foe.statusOnHit && !foe.disarmed) {
const statusLine = tryApplyStatusToPlayer(g, sect, foe.statusOnHit.type, foe.statusOnHit.chance);
if (statusLine) clog(statusLine, "hurt");
}
/* 對手也可能拆卸你的兵器：本來用劍，就被迫切換到拳法欄位應戰 */
if (
g.hp > 0 &&
!foe.disarmed &&
foe.disarmPlayerChance &&
g.weaponMode === "weapon" &&
g.disarmedRounds === 0 &&
currentWeaponType(g) !== "fist" &&
Math.random() < foe.disarmPlayerChance
) {
g.disarmedRounds = 3;
clog(`★ ${foe.name}一招扣住你的手腕，你的${g.equippedGear.weapon ? `「${gearOf(g.equippedGear.weapon)?.name}」` : "兵器"}脫手飛出！你被迫改以拳腳應戰（自動切換${FIST_SLOT_NAME}：「${skillOf(sect, g.equipped.fist)?.name ?? "基本拳腳"}」）；戰鬥結束便能立即拾回。`, "disarm");
}
}
g.mp = Math.min(maxMp, g.mp + mpRegenPerCombatTick(g));
/* 玩家異常持續傷害與回合遞減（中毒／流血戰後仍會繼續，見戰外計時） */
for (const st of [...g.statuses]) {
if (st.type === "poison" || st.type === "bleed") {
const dot = Math.max(2, Math.round(maxHp * (st.type === "poison" ? 0.02 : 0.025)));
g.hp -= dot;
clog(st.type === "poison" ? `毒氣上竄，你氣血又損了 ${dot}——快服解毒丹！` : `傷口血流不止，你氣血又損了 ${dot}——快止血！`, "hurt");
}
}
g.statuses = g.statuses
.map((st) => (st.type === "internal" ? st : { ...st, rounds: st.rounds - 1 }))
.filter((st) => {
if (st.rounds > 0) return true;
clog(st.type === "paralyze" ? "你穴道自解，手腳恢復靈活。" : st.type === "poison" ? "毒氣漸漸散去，你不再中毒。" : "傷口凝血，不再流血。", "heal");
return false;
});
foe = { ...foe, statuses: foe.statuses
.map((st) => (st.type === "internal" ? st : { ...st, rounds: st.rounds - 1 }))
.filter((st) => st.rounds > 0) };
if (wasDisarmed && g.hp > 0) {
g.disarmedRounds = Math.max(0, g.disarmedRounds - 1);
if (g.disarmedRounds === 0)
clog(`你瞅準空檔，一個翻滾拾回了${g.equippedGear.weapon ? `「${gearOf(g.equippedGear.weapon)?.name}」` : "自己的兵器"}，重新以兵器欄位出招。`, "action");
}
if ((g.satiety <= 0 || g.thirst <= 0) && g.hp > 1) {
g.hp -= 1;
if (Math.random() < 0.3)
clog(g.thirst <= 0 ? "你渴得頭昏眼花，氣血正在流失——快喝水！" : "你餓得手腳發軟，氣血正在流失——快吃東西！", "hurt");
}

if (g.hp <= 0) {
const lost = Math.floor(g.silver * 0.1);
g.silver -= lost;
g.hp = Math.round(maxHpOf(g) * 0.5);
g.mp = Math.round(maxMpOf(g) * 0.5);
g.roomId = "inn";
g.statuses = [];
g.activeCave = null;
g.pendingDiscovery = null;
g.disarmedRounds = 0;
setFightUid(null);
setFoes([]);
setGame(g);
clog(`你眼前一黑，倒了下去……醒來時已躺在悅來客棧，掌櫃的說是路人把你抬回來的。${lost > 0? `銀兩遺失 ${lost}。`: ""}`, "hurt");
flushRound();
describeRoom(g);
return;
}

setFoes(foesRef.current.map((f) => (f.uid === uid? foe: f)));
setGame(g);
flushRound();
}, [pushLog, describeRoom]);

useEffect(() => {
if (fightUid === null) return;
const t = setInterval(combatTick, 1400);
return () => clearInterval(t);
}, [fightUid, combatTick]);

/* 中毒／流血戰鬥結束後繼續掉氣血（掉得慢，逼玩家吃藥或回鎮上），最低留 1 點氣血 */
useEffect(() => {
if (!game || fightUid !== null) return;
if (!game.statuses.some((x) => x.type === "poison" || x.type === "bleed")) return;
const t = setInterval(() => {
const g = gameRef.current;
if (!g || fightRef.current !== null) return;
const ng = cloneGame(g);
const logs: string[] = [];
for (const st of ng.statuses) {
if (st.type === "poison" || st.type === "bleed") {
const dot = Math.max(1, Math.round(maxHpOf(ng) * 0.01));
ng.hp = Math.max(1, ng.hp - dot);
logs.push(st.type === "poison"
? `毒氣仍在體內流竄，你氣血 -${dot}——快服解毒丹或回客棧休息！`
: `傷口還在流血，你氣血 -${dot}——快服金創藥或用止血散！`);
}
}
ng.statuses = ng.statuses
.map((st) => (st.type === "internal" ? st : { ...st, rounds: st.rounds - 1 }))
.filter((st) => {
if (st.rounds > 0) return true;
logs.push(st.type === "poison" ? "毒氣漸漸散去，你不再中毒。" : st.type === "bleed" ? "傷口凝血，不再流血。" : "你穴道自解，手腳恢復靈活。");
return false;
});
setGame(ng);
for (const line of logs) pushLog(line, "hurt");
}, 4000);
return () => clearInterval(t);
}, [game?.statuses, fightUid, pushLog]);

/* 內力平時緩慢恢復（戰鬥中亦然，見 combatTick）；打坐運轉週天更快 */
useEffect(() => {
if (!game || meditating) return;
if (game.mp >= maxMpOf(game)) return;
const t = setInterval(() => {
const g = gameRef.current;
if (!g) return;
const maxMp = maxMpOf(g);
if (g.mp >= maxMp) return;
const effects = innerEffectsOf(g, currentSect(g));
let amount = 1 + ((effects.regen ?? 0) >= 3 ? 1 : 0);
if (hasStatus(g.statuses, "internal") && Math.random() < 0.5) amount = 0;
if (amount <= 0) return;
update((p) => ({ ...p, mp: Math.min(maxMpOf(p), p.mp + amount) }));
}, 1600);
return () => clearInterval(t);
}, [game?.mp, meditating, update]);

/* ---------- 打坐 ---------- */
useEffect(() => {
if (!meditating) return;
const t = setInterval(() => {
const g = gameRef.current;
if (!g) return;
const maxHp = maxHpOf(g);
const capMax = mpCapBonusMax(g);
if (g.hp >= maxHp && g.mp >= maxMpOf(g) && g.innerCapBonus >= capMax) {
setMeditating(false);
pushLog(`你氣血內力俱已充盈，週天突破已達目前上限（內力上限累計突破 +${g.innerCapBonus}／${capMax}，歷練更深後可再突破），緩緩收功起身。`, "talk");
return;
}
const ng: GameState = {
...g,
hp: Math.min(maxHp, g.hp + Math.round((4 + g.attrs.con) * (g.sect === "emei" ? 1.5 : 1) * (1 + (innerEffectsOf(g, currentSect(g)).healPct ?? 0)))),
skillLevels: {...g.skillLevels},
skillExp: {...g.skillExp},
statuses: g.statuses.map((x) => ({ ...x })),
};
/* 運轉週天：累積進度，滿一週天突破內力上限 +1（所需進度隨突破量遞增，有總上限） */
const logs: string[] = [];
if (ng.innerCapBonus < capMax) {
ng.zhoutianProgress = Math.round((ng.zhoutianProgress + zhoutianGainPerTick(g)) * 100) / 100;
while (ng.innerCapBonus < capMax && ng.zhoutianProgress >= zhoutianNeed(ng.innerCapBonus)) {
ng.zhoutianProgress = Math.round((ng.zhoutianProgress - zhoutianNeed(ng.innerCapBonus)) * 100) / 100;
ng.innerCapBonus += 1;
logs.push(
`★ 你運轉完一個週天，內力衝破舊有最大值——內力上限突破 +1！目前內力上限 ${maxMpOf(ng)}（週天累計突破 +${ng.innerCapBonus}／${capMax}${ng.innerCapBonus >= capMax ? "，已達目前上限，歷練更深後可再突破" : `，下一週天需進度 ${zhoutianNeed(ng.innerCapBonus)}`}）。歷練值提升至 ${lilianOf(ng)}。`,
);
}
if (ng.innerCapBonus >= capMax) ng.zhoutianProgress = 0;
}
ng.mp = Math.min(
maxMpOf(ng),
g.mp + Math.round(6 + g.attrs.wit + (g.equipped.inner !== "basic_inner" ? 4 : 0) + (innerEffectsOf(g, currentSect(g)).regen ?? 0)),
);
logs.push(...addSkillExp(ng, currentSect(g), g.equipped.inner, 0.5));
/* 打坐運轉週天慢慢養好內傷 */
if (hasStatus(ng.statuses, "internal")) {
ng.statuses = ng.statuses
.map((st) => (st.type === "internal" ? { ...st, rounds: st.rounds - 1 } : st))
.filter((st) => st.rounds > 0);
if (!hasStatus(ng.statuses, "internal")) logs.push("你運轉週天，經脈漸漸通暢，內傷養好了。");
}
setGame(ng);
for (const line of logs) pushLog(line, "reward");
}, 900);
return () => clearInterval(t);
}, [meditating, pushLog]);

const toggleMeditate = () => {
if (fightRef.current!== null) {
pushLog("交手之中，哪有餘暇打坐！", "hurt");
return;
}
if (!meditating) {
setTraining(null);
const g = gameRef.current;
pushLog(
g
? `你盤膝坐下，運轉${skillOf(currentSect(g), g.equipped.inner)?.name ?? "內功"}，調息療傷並運轉週天……持續打坐累積週天進度（目前 ${fmtProf(g.zhoutianProgress)}／${zhoutianNeed(g.innerCapBonus)}，每息約 +${fmtProf(zhoutianGainPerTick(g))}，悟性與心法等級越高越快），滿一週天突破內力上限 +1（累計 +${g.innerCapBonus}／${mpCapBonusMax(g)}）。氣血內力回滿後仍可繼續運轉週天。（再按一次起身）`
: "你盤膝坐下，運轉內功，調息療傷並運轉週天……（再按一次起身）",
"talk",
);
}
else pushLog("你收功起身。", "sys");
setMeditating((m) =>!m);
};

/* ---------- 讀書識字：啟蒙後才能自主練習 ---------- */
useEffect(() => {
if (!studying) return;
const t = setInterval(() => {
const g = gameRef.current;
if (!g) return;
if ((g.skillLevels.literacy ?? 1) >= SKILL_MAX_LEVEL) {
setStudying(false);
pushLog("你的讀書識字已達上限 300 級，天下秘笈無不通曉。", "reward");
return;
}
const ng: GameState = {
...g,
skillLevels: {...g.skillLevels},
skillExp: {...g.skillExp},
manuals: {...g.manuals},
};
const logs = addSkillExp(ng, currentSect(g), "literacy", 2);
setGame(ng);
for (const line of logs) pushLog(line, "reward");
}, 900);
return () => clearInterval(t);
}, [studying, pushLog]);

/* 自己修煉：持續練功慢慢漲熟練度，速度慢於實戰，低等級較快、高等級慢下來；
   自己修煉上限 60 級，超過必須實戰／實際使用才能再提升，不能掛網練到頂。 */
useEffect(() => {
if (!training) return;
const t = setInterval(() => {
const g = gameRef.current;
if (!g || fightRef.current !== null) { setTraining(null); return; }
if (g.satiety <= 15 || g.thirst <= 15) {
setTraining(null);
pushLog("你又餓又渴，修煉不下去了——先吃點東西、喝點水吧。", "hurt");
return;
}
const lv = g.skillLevels[training.id] ?? 1;
const cap = Math.min(craftCapOf(g, training.id), SELF_TRAIN_CAP);
if (lv >= cap) {
setTraining(null);
pushLog(lv >= SELF_TRAIN_CAP && craftCapOf(g, training.id) > SELF_TRAIN_CAP
? `「${training.name}」已達自己修煉上限 ${SELF_TRAIN_CAP} 級，再往上必須靠實戰／實際使用精進，閉門苦練已無進益。`
: `「${training.name}」已達目前上限 ${cap} 級，收功停練。`, "sys");
return;
}
const ng: GameState = { ...g, skillLevels: { ...g.skillLevels }, skillExp: { ...g.skillExp }, satiety: Math.max(0, g.satiety - 0.08), thirst: Math.max(0, g.thirst - 0.08) };
/* 修煉速度：基礎值隨等級遞減，整體慢於實戰（實戰每回合約 1 點基礎值） */
const trainAmount = Math.round(0.7 * (1 - lv / 120) * 100) / 100;
const logs = addSkillExp(ng, currentSect(g), training.id, trainAmount, { selfTrain: true });
if ((ng.skillLevels[training.id] ?? 1) >= cap) {
setTraining(null);
logs.push(`「${training.name}」已達自己修煉上限 ${cap} 級，超過須靠實戰／實際使用精進。`);
}
setGame(ng);
for (const line of logs) pushLog(line, "note");
}, 1200);
return () => clearInterval(t);
}, [training, pushLog]);

const toggleStudy = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇讀書！", "hurt");
if (!studying) {
if (g.roomId !== "academy")
return pushLog("讀書練習要到青石書院（武館東邊、藥鋪北邊）。", "sys");
if (!g.literacyEnrolled)
return pushLog(
"夫子搖頭：「未曾啟蒙，怎能自修？先花 20 兩銀子拜師啟蒙，學了讀書識字，之後才能自主練習。」",
"talk",
);
setTraining(null);
pushLog("你攤開書卷，搖頭晃腦地讀起書來……（再按一次放下書卷）", "talk");
} else {
pushLog("你放下書卷，揉了揉眼睛。", "sys");
}
setStudying((v) => !v);
};

/* ---------- 房間動作 ---------- */
const roomAction = (action: string) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null && action !== "talk") return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
if (busy) return pushLog(`你正忙著${busy.label}，先把手邊的事做完。`, "sys");
if (action === "rest") {
if (g.silver < 5) return pushLog("掌櫃的搖頭：「客官，住店要 5 兩銀子。」你的銀兩不足。", "talk");
update((p) => ({...p, silver: p.silver - 5, hp: maxHpOf(p), mp: maxMpOf(p), satiety: Math.max(p.satiety, 65), thirst: Math.max(p.thirst, 65), statuses: []}));
pushLog("你在客棧睡了一覺，吃了碗熱湯麵，醒來神清氣爽，氣血內力全滿，異常狀態也都解除了。（銀兩 -5）", "reward");
} else if (action === "quest") {
const need = 4 + g.questRound;
if (g.questStage === 0) {
update((p) => ({...p, questStage: 1, questProgress: 0}));
pushLog(`掌櫃的嘆道：「山賊寨那夥人又劫了商隊。少俠若能剿滅 ${need} 名山賊，老朽自有重謝。」（任務：擊敗山賊 ${need} 名）`, "talk");
} else if (g.questStage === 1) {
pushLog(`掌櫃的問：「山賊剿得如何了？」目前進度 ${g.questProgress}/${need}。山賊在南邊山道與山賊寨。`, "talk");
} else {
const reward = 70 + g.questRound * 25;
update((p) => ({
...p, questStage: 0, questProgress: 0, questRound: p.questRound + 1,
silver: p.silver + reward + 40,
}));
pushLog(`掌櫃的眉開眼笑：「少俠好身手！」你獲得銀兩 ${reward + 40}。告示又貼了新的，隨時可再接。`, "reward");
}
} else if (action === "buyPotion") {
if (g.silver < 12) return pushLog("老郎中說：「金創藥一包 12 兩。」你的銀兩不足。", "talk");
update((p) => ({...p, silver: p.silver - 12, potions: p.potions + 1}));
pushLog("你買了一包金創藥。（銀兩 -12，戰鬥中可在狀態頁服用，回復氣血）", "reward");
} else if (action === "herb") {
pushLog("你彎腰在草叢間仔細尋找草藥……（採藥需要一點時間）", "sys");
startBusy("採藥", 2.5, () => {
const gg = gameRef.current;
if (!gg) return;
const ng = cloneGame(gg);
const needsLogs = applyNeeds(ng, -2, -2);
if (Math.random() < 0.55) {
const m = gg.sectMission ? missionOf(gg.sectMission.id) : undefined;
const herbProgress = m && m.kind === "herb" && gg.sectMission && gg.sectMission.progress < m.need
? gg.sectMission.progress + 1 : null;
ng.potions += 1;
ng.inventory.herb = (ng.inventory.herb ?? 0) + 1;
if (Math.random() < 0.12) ng.inventory.lingherb = (ng.inventory.lingherb ?? 0) + 1;
const regionMat: Record<string, string> = { xueshan_foot: "snow_lotus", snow_edge: "snow_lotus", oasis: "desert_herb", tang_bamboo: "tang_poison", yaotian: "tang_poison", gumu_pine: "jade_honey", lakeshore: "lake_pearl" };
const matId = regionMat[gg.roomId];
let matNote = "";
if (matId && Math.random() < 0.45) { ng.inventory[matId] = (ng.inventory[matId] ?? 0) + 1; matNote = `，還採到${ITEMS[matId]?.name ?? matId} x1`; }
if (herbProgress !== null && ng.sectMission) ng.sectMission = { ...ng.sectMission, progress: herbProgress };
if (m && herbProgress !== null && herbProgress >= m.need && !ng.pendingChoice) {
ng.pendingChoice = { id: "herb-done", title: "多採到一株靈藥", text: "你採夠了師門要的草藥，旁邊竟還有一株品相極佳的靈藥，藥香撲鼻。", options: [{ id: "keep-herb", label: "自己留著，製成金創藥備用" }, { id: "give-herb", label: "一併上交師門（多得貢獻）" }] };
}
setGame(ng);
pushLog(`你在${roomNameOf(gg.roomId)}採到療傷草藥，製成了金創藥，剩下的草藥收進背包當煉藥材料${matNote}。（金創藥 +1、草藥 +1）`, "reward");
if (m && herbProgress !== null)
pushLog(`門派任務「${m.name}」進度：${herbProgress}/${m.need}${herbProgress >= m.need ? "，目標達成！回師門向執事弟子回報領貢獻。" : ""}`, "note");
} else {
setGame(ng);
pushLog("你找了半天，只驚起幾隻飛鳥，沒找到草藥。", "sys");
}
for (const line of needsLogs) pushLog(line, "hurt");
});
} else if (action === "talk") {
const room = ROOMS[g.roomId];
const npc = room && room.npcs.length? pick(room.npcs): "路人";
const sectNow = currentSect(g);
const contextual: string[] = [];
if (!g.sect) contextual.push(`${npc}打量你一眼：「看你還沒拜入門派。十大門派——少林在西、武當在北、華山在東、峨嵋在東南、丐幫在西南，雪山、明教、古墓、唐門、逍遙更遠。少林男、峨嵋女、古墓女，逍遙還要悟性與奇遇，挑一家合眼緣的去申請吧。」`);
else if (rankIndexOf(g.sectContributionTotal) === 0) contextual.push(`${npc}說：「你是${sectNow?.name}的外門弟子吧？外院打工只能攢一點貢獻，想晉升內門，還是得靠門派任務。」`);
else if (rankIndexOf(g.sectContributionTotal) >= 3) contextual.push(`${npc}拱手道：「原來是${sectNow?.name}的${rankNameOf(g.sectContributionTotal)}，失敬失敬。近來江湖上都在傳你的名號。」`);
if (g.sectMission) { const mm = missionOf(g.sectMission.id); if (mm) contextual.push(`${npc}說：「聽說你接了師門的『${mm.name}』，${objectiveText(mm)}，可別耽擱了。」`); }
if (g.questStage === 1) contextual.push(`${npc}壓低聲音：「客棧掌櫃的剿匪告示還沒撕呢，你剿了 ${g.questProgress} 名山賊了吧？」`);
if (g.kills >= 50) contextual.push(`${npc}說：「你擊敗過 ${g.kills} 名敵人，這份歷練，尋常江湖人比不了。」`);
if (!g.literacyEnrolled) contextual.push(`${npc}說：「秘笈看不懂？先去書院花 20 兩向夫子啟蒙學讀書識字。」`);
else if ((g.skillLevels.literacy ?? 1) >= 40) contextual.push(`${npc}說：「你讀書識字 ${g.skillLevels.literacy} 級，進階秘笈也看得懂了，了不起。」`);
if (g.satiety <= 30 || g.thirst <= 30) contextual.push(`${npc}皺眉道：「你臉色不太好，又餓又渴的吧？背包裡有乾糧水囊就趕緊吃喝，別硬撐。」`);
if (g.caveCooldown > 0) contextual.push(`${npc}說：「野外洞穴可遇不可求，剛探過一處，短時間內怕是再難遇上，安心趕路吧。」`);
const lines = [
...contextual,
`${npc}說：「山賊寨那一帶兇險得很，歷練不夠深，千萬別去招惹頭目。」`,
`${npc}說：「江湖人不看什麼等級，強弱全看武功熟練與內力深淺——歷練值深了，自然走得遠。」`,
`${npc}說：「野外有時能發現洞穴地道，裡頭有寶箱也有怪物。越難發現的，寶貝越好，怪物也越兇，不過總跟那一帶的兇險程度相稱。」`,
`${npc}說：「上鎖的寶箱，內力深的可以直接震開；內力不夠，就去鎮西巷口找老乞丐學開鎖，他年輕時可是開鎖好手。」`,
`${npc}說：「新手缺銀兩，就去打工：鐵匠鋪打鐵、客棧跑堂、藥鋪搗藥、市集扛貨，門派外院也有活計。記得買乾糧水囊，餓了渴了自己到背包吃。」`,
`${npc}說：「擒拿手、空手入白刃這類功夫能打落對方兵器，武館教頭有教。自己兵器被打落時靠拳法欄位撐場面，戰鬥一結束就能立即拾回兵器。」`,
`${npc}說：「出招欄位在『武功』頁裡，用下拉選單選已學會的招式，劍法、拳法、招架、身法、內功各裝一門。招架欄位尤其要挑擅長招架的功夫，攻守搭配才走得遠。」`,
`${npc}說：「武功靠熟練度升級：每次使用增加一點，悟性高的人領悟快，累積夠了才升一級。」`,
`${npc}說：「開局無門無派，想學門派武功得自己走到門派山門申請入門，先從外門弟子做起。」`,
`${npc}說：「十大門派路途有遠有近：雪山派要走西行官道過寒松驛，明教在荒漠光明頂，古墓派在終南山，唐門在蜀地，逍遙派在擂鼓山——出門記得備乾糧水囊，沿途驛站城鎮可住店補給。」`,
`${npc}說：「各城鎮都有江湖劇情：寒松驛老鏢師、終南採藥女、唐家堡外鎮藥商、黃沙驛老兵、洛水渡口擺棋老人、青蘆鎮漁婦……多跟人打聽，故事自然找上門。」`,
`${npc}說：「每家門派都有藏經閣，依階級分層開放：地位越高，能閱覽的功法與高階生活典籍越強。未達階級會標明還差多少。」`,
`${npc}說：「門派貢獻靠做門派任務賺：巡山、送信、剿匪、採藥、雜役，完成回師門回報。貢獻夠了才能晉升階級、學功法換裝備。」`,
`${npc}說：「學高階武功要先把基礎劍術練到門檻，階級與貢獻也要夠，再請師長教或研讀秘笈。」`,
`${npc}說：「秘笈看不懂？先花銀兩去書院找夫子啟蒙學讀書識字，之後才能自己讀書練習。」`,
`${npc}說：「武館的木人樁最適合練基礎武功，打它不怕受傷，每次使用增加熟練度，悟性越高領悟越快，累積達門檻自然升級。」`,
`${npc}說：「竹林裡有草藥，採到了能做金創藥。竹林南邊幽谷與華山思過崖的草藥更好，只是身法不夠下不去、攀不上。」`,
];
pushLog(pick(lines), "talk");
}
};

const POTION_COOLDOWN_MS = 10000;
const usePotion = () => {
const g = gameRef.current;
if (!g || g.potions <= 0) return pushLog("你身上沒有金創藥了。去藥鋪或門派外院買，或到竹林採藥。", "sys");
const remain = Math.ceil((g.potionReadyAt - Date.now()) / 1000);
if (remain > 0) return pushLog(`金創藥還在冷卻中，還需 ${remain} 秒才能再服——藥力未化，急不得。`, "hurt");
if (g.hp >= maxHpOf(g)) return pushLog("你氣血充盈，不必浪費金創藥。", "sys");
const amt = Math.round(maxHpOf(g) * 0.45 * (g.sect === "emei" ? 1.5 : 1) * (1 + (innerEffectsOf(g, currentSect(g)).healPct ?? 0)));
const wasBleeding = hasStatus(g.statuses, "bleed");
update((p) => ({...p, potions: p.potions - 1, hp: Math.min(maxHpOf(p), p.hp + amt), potionReadyAt: Date.now() + POTION_COOLDOWN_MS, statuses: p.statuses.filter((x) => x.type !== "bleed")}));
setNowMs(Date.now());
pushLog(`${potionLine({ name: g.name, isSelf: true })}氣血回復 ${amt}。${wasBleeding ? "傷口止血了。" : ""}（冷卻 10 秒）`, "heal");
};

/* ---------- 打工 / 商店 / 背包 / 拳法與開鎖學習 ---------- */
const OUTER_JOB_CONTRIBUTION_CAP = 40;
const doJob = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇打工！", "hurt");
if (busy) return pushLog(`你正忙著${busy.label}，先把手邊的事做完。`, "sys");
const job = JOBS[g.roomId];
if (!job) return pushLog("這裡沒有打工的活計。鐵匠鋪、客棧、藥鋪、市集、武館、書院與各門派外院都有活計。", "sys");
if (job.skillId === "literacy" && !g.literacyEnrolled)
return pushLog("老夫子搖頭：「未曾啟蒙，怎能抄書？先花 20 兩拜師學讀書識字吧。」", "talk");
setTraining(null); setMeditating(false); setStudying(false);
pushLog(`你捲起袖子，開始${job.name}……（打工需要一點時間）`, "sys");
startBusy(job.name, 3, () => {
const gg = gameRef.current;
if (!gg) return;
const ng = cloneGame(gg);
const tired = gg.satiety <= 20 || gg.thirst <= 20;
let wage = Math.round(rand(job.wage[0], job.wage[1]));
if (tired) wage = Math.max(1, Math.floor(wage / 2));
ng.silver += wage;
const logs: string[] = [];
if (job.skillId && ng.learned.includes(job.skillId))
logs.push(...addSkillExp(ng, currentSect(gg), job.skillId, 1));
let capNote = "";
if (job.sectOuter && gg.sect === job.sectOuter) {
const roomLeft = OUTER_JOB_CONTRIBUTION_CAP - ng.outerJobContribution;
if (roomLeft > 0) {
const gain = Math.min(2, roomLeft);
ng.outerJobContribution += gain;
logs.push(...applyContribution(ng, gain));
if (ng.outerJobContribution >= OUTER_JOB_CONTRIBUTION_CAP) capNote = "（外院打工的貢獻已達上限，往後貢獻主要靠門派任務）";
} else {
capNote = "（外院打工的貢獻已達上限，往後貢獻主要靠門派任務）";
}
}
const needsLogs = applyNeeds(ng, -4, -4);
setGame(ng);
pushLog(`${pickVaried(`job:${job.roomId}`, job.lines)}${job.boss}付你工錢 ${wage} 兩銀子。${tired ? "（你又餓又渴，幹活沒力氣，工錢減半——先吃點東西、喝點水吧）" : ""}${job.sectOuter && gg.sect !== job.sectOuter ? "（外人打工只給工錢，門派貢獻是本門弟子才有的）" : ""}${capNote}`, "reward");
for (const line of logs) pushLog(line, "note");
for (const line of needsLogs) pushLog(line, "hurt");
});
};

const buyItem = (id: string) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，掌櫃的早就躲到櫃台後頭了——先擊敗對手或逃跑再買東西。", "hurt");
if (busy) return pushLog(`你正忙著${busy.label}，先把手邊的事做完。`, "sys");
const shop = SHOPS[g.roomId] ?? [];
if (!shop.includes(id)) return pushLog("這裡沒有賣這個。", "sys");
if (id === "potion") {
if (g.silver < POTION_PRICE) return pushLog(`金創藥一包 ${POTION_PRICE} 兩，你目前 ${g.silver} 兩，還差 ${POTION_PRICE - g.silver} 兩。去打工或打怪賺銀兩吧。`, "talk");
update((p) => ({...p, silver: p.silver - POTION_PRICE, potions: p.potions + 1}));
pushLog(`你買了一包金創藥。（銀兩 -${POTION_PRICE}，在背包或狀態頁服用）`, "reward");
return;
}
const gear = SHOP_GEAR.find((e) => e.id === id);
if (gear) {
if (g.silver < gear.cost) return pushLog(`「${gear.name}」要 ${gear.cost} 兩，你目前 ${g.silver} 兩，還差 ${gear.cost - g.silver} 兩。`, "talk");
const ng = cloneGame(g);
ng.silver -= gear.cost;
const inst = makeGearInstance(gear, "common");
ng.gearBag.push(inst);
equipGearInPlace(ng, inst);
setGame(ng);
pushLog(`你買下了【普通】「${gear.name}」（${GEAR_SLOT_LABEL[gear.slot]}，${gearInstanceText(inst)}）。${equipGearLine({ name: g.name, isSelf: true }, inst)}（銀兩 -${gear.cost}，可在背包換用其他${GEAR_SLOT_LABEL[gear.slot]}）`, "action");
return;
}
const item = ITEMS[id];
if (!item) return;
if (id === "lockpick_tool" && (g.inventory.lockpick_tool ?? 0) > 0)
return pushLog("你已經有撬鎖鐵絲了。", "talk");
if (g.silver < item.price) return pushLog(`「${item.name}」要 ${item.price} 兩，你目前 ${g.silver} 兩，還差 ${item.price - g.silver} 兩。`, "talk");
update((p) => ({
...p,
silver: p.silver - item.price,
inventory: {...p.inventory, [id]: (p.inventory[id] ?? 0) + 1},
}));
pushLog(`你買了「${item.name}」，放進背包。（銀兩 -${item.price}）${item.satiety || item.thirst ? "餓了渴了可用主畫面快捷鈕或到「背包」頁取用。" : ""}`, "reward");
};

/* 手動到背包吃東西、喝水 */
const useItem = (id: string) => {
const g = gameRef.current;
if (!g) return;
const item = ITEMS[id];
if (!item || (g.inventory[id] ?? 0) <= 0) return pushLog(`背包裡沒有「${item?.name ?? id}」。去客棧、市集或門派外院購買吧。`, "sys");
if (item.cure) {
const has = item.cure === "all" ? g.statuses.length > 0 : hasStatus(g.statuses, item.cure);
if (!has && item.id !== "dahuan") return pushLog(`你目前沒有${STATUS_LABEL[item.cure as StatusType]}，不必浪費「${item.name}」。`, "sys");
const ng2 = cloneGame(g);
ng2.inventory[id] = (ng2.inventory[id] ?? 1) - 1;
ng2.statuses = item.cure === "all" ? [] : ng2.statuses.filter((x) => x.type !== item.cure);
if (item.hp) ng2.hp = Math.min(maxHpOf(ng2), ng2.hp + item.hp);
setGame(ng2);
pushLog(item.id === "antidote" ? "你服下解毒丹，毒氣漸漸化去，不再中毒。"
: item.id === "hemostat" ? "你把止血散敷在傷口上，血止住了。"
: item.id === "yangqi" ? "你服下養氣丹，經脈溫養，內傷好了。"
: "你服下大還丹，藥力如潮，異常全解、氣血大回復！", "heal");
return;
}
if (!item.satiety && !item.thirst) return pushLog(`「${item.name}」不是吃的喝的。${item.desc}`, "sys");
const ng = cloneGame(g);
ng.inventory[id] = (ng.inventory[id] ?? 1) - 1;
const logs = applyNeeds(ng, item.satiety ?? 0, item.thirst ?? 0);
if (item.hp) ng.hp = Math.min(maxHpOf(ng), ng.hp + item.hp);
if (item.mp) ng.mp = Math.min(maxMpOf(ng), ng.mp + item.mp);
setGame(ng);
pushLog(
`${useItemLine({ name: g.name, isSelf: true }, item)}${item.satiety ? `腹中漸漸充實。（飽食 ${Math.round(ng.satiety)}／100${item.hp ? `，氣血 +${item.hp}` : ""}）` : `（口渴值 ${Math.round(ng.thirst)}／100${item.mp ? `，內力 +${item.mp}` : ""}）`}`,
"action",
);
for (const line of logs) pushLog(line, "hurt");
};

/* 向武館教頭學通用拳法（擒拿手、空手入白刃） */
const learnFistSkill = (skill: Skill) => {
const g = gameRef.current;
if (!g || g.learned.includes(skill.id)) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇學藝！", "hurt");
if (g.roomId !== "wuguan")
return pushLog(`學「${skill.name}」要到鎮上武館找武館教頭。`, "sys");
const basicLv = g.skillLevels.basic ?? 1;
if (basicLv < skill.foundationReq)
return pushLog(`教頭打量你一番：「『${skill.name}』需基本拳腳達 ${skill.foundationReq} 級才能學，你目前 ${basicLv} 級，還差 ${skill.foundationReq - basicLv} 級。先把基本拳腳練熟——切換拳腳模式多打，或在武館陪練打工。」`, "talk");
const prereqMsg = prereqGateMsg(g, currentSect(g), enrichSkill(skill));
if (prereqMsg) return pushLog(prereqMsg, "talk");
const cost = FIST_LEARN_COST[skill.id] ?? { silver: 40 };
if (g.silver < cost.silver)
return pushLog(`學「${skill.name}」需銀兩 ${cost.silver}，你目前銀兩 ${g.silver}，還差 ${cost.silver - g.silver}。去打工或打怪賺銀兩吧。`, "talk");
const ng = cloneGame(g);
ng.silver -= cost.silver;
ng.learned.push(skill.id);
ng.skillLevels[skill.id] = 1;
ng.skillExp[skill.id] = 0;
ng.equipped.fist = skill.id;
setGame(ng);
pushLog(`武館教頭親自拆招示範，你學會了「${skill.name}」，已自動裝備到${FIST_SLOT_NAME}！切換拳腳模式、或兵器被拆卸時，就以此招應敵；命中持兵器的對手有機率拆卸其兵器。（銀兩 -${cost.silver}）`, "reward");
};

/* 向鎮西巷口老乞丐學開鎖（生活技能） */
const learnLockpick = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇拜師學藝！", "hurt");
if (g.learned.includes("lockpick"))
return pushLog(`你已學會開鎖（${g.skillLevels.lockpick ?? 1} 級），撬寶箱時每次嘗試都會增加熟練度。`, "talk");
if (g.roomId !== "westlane")
return pushLog("學開鎖要到鎮西巷口，找曬太陽的老乞丐拜師。", "sys");
if (g.silver < LOCKPICK_LEARN_COST.silver)
return pushLog(`老乞丐嘿嘿一笑：「拜師學開鎖，銀兩 ${LOCKPICK_LEARN_COST.silver}，少一分都不教。」你目前銀兩 ${g.silver}，還差 ${LOCKPICK_LEARN_COST.silver - g.silver}。去打工賺銀兩吧。`, "talk");
const ng = cloneGame(g);
ng.silver -= LOCKPICK_LEARN_COST.silver;
ng.learned.push("lockpick");
ng.skillLevels.lockpick = 1;
ng.skillExp.lockpick = 0;
setGame(ng);
pushLog(`老乞丐收下銀兩，摸出一把鐵絲：「看好了，鎖芯就這麼撥……」你學會了生活技能「開鎖」！之後遇到上鎖寶箱可以撬開（市集買撬鎖鐵絲成功率更高），也可以選擇以內力震開。（銀兩 -${LOCKPICK_LEARN_COST.silver}）`, "reward");
};

/* 切換兵器／拳腳出招模式 */
const toggleWeaponMode = () => {
const g = gameRef.current;
if (!g) return;
if (g.disarmedRounds > 0)
return pushLog(`你的兵器已被拆卸，還要約 ${g.disarmedRounds} 回合才能拾回，現在只能以拳腳應戰。`, "hurt");
const sect = currentSect(g);
const next = g.weaponMode === "fist" ? "weapon" : "fist";
update((p) => ({...p, weaponMode: next}));
const myWeaponName = g.equippedGear.weapon ? gearOf(g.equippedGear.weapon)?.name : null;
pushLog(
next === "fist"
? `你收起${myWeaponName ? `「${myWeaponName}」` : "兵器"}，改以拳腳應戰——出招改用${FIST_SLOT_NAME}的「${skillOf(sect, g.equipped.fist)?.name ?? "基本拳腳"}」，招架也改以拳法應對。`
: `你重新拿起了${myWeaponName ? `「${myWeaponName}」` : "兵器"}，出招改用${WEAPON_SLOT_LABEL[currentWeaponType(g)]}的「${skillOf(sect, g.equipped[currentWeaponType(g)] ?? "basic")?.name ?? "基本拳腳"}」。`,
"action",
);
};

/* 在背包選擇穿戴哪件裝備（各部位獨立）：屬性隨之換算，對話框以小說式敘述呈現 */
const equipGear = (inst: GearInstance) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇換裝備！先擊敗對手或逃跑。", "hurt");
if (!g.gearBag.some((x) => x.uid === inst.uid)) return;
if (isEquipped(g, inst)) return pushLog(`你身上穿戴的正是這件【${QUALITY_LABEL[inst.quality]}】「${inst.name}」。`, "sys");
const ng = cloneGame(g);
const fresh = ng.gearBag.find((x) => x.uid === inst.uid);
if (!fresh) return;
equipGearInPlace(ng, fresh);
setGame(ng);
pushLog(equipGearLine({ name: g.name, isSelf: true }, fresh), "action");
};
const unequipGear = (inst: GearInstance) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇換裝備！先擊敗對手或逃跑。", "hurt");
if (!isEquipped(g, inst)) return;
const ng = cloneGame(g);
const fresh = ng.gearBag.find((x) => x.uid === inst.uid);
if (!fresh) return;
unequipGearInPlace(ng, fresh);
setGame(ng);
pushLog(unequipGearLine({ name: g.name, isSelf: true }, fresh), "action");
};

/* ---------- 商人買賣：賣出物品／材料／裝備 ---------- */
const sellItem = (id: string) => {
const g = gameRef.current;
if (!g || !SHOPS[g.roomId]) return pushLog("這裡沒有商人，沒法賣東西。去客棧、市集、鐵匠鋪或藥鋪吧。", "sys");
if (fightRef.current !== null) return pushLog("交手之中，商人早就躲起來了——先擊敗對手或逃跑。", "hurt");
const price = sellPriceOfItem(id);
if (price <= 0 || (g.inventory[id] ?? 0) <= 0) return;
update((p) => ({...p, silver: p.silver + price, inventory: {...p.inventory, [id]: (p.inventory[id] ?? 1) - 1}}));
pushLog(`你把「${ITEMS[id]?.name}」賣給${MERCHANT_NAME[g.roomId] ?? "商人"}，得銀兩 ${price}。`, "reward");
};
const sellAllMaterials = () => {
const g = gameRef.current;
if (!g || !SHOPS[g.roomId]) return pushLog("這裡沒有商人，沒法賣東西。", "sys");
if (fightRef.current !== null) return pushLog("交手之中，商人早就躲起來了。", "hurt");
let total = 0;
const ng = cloneGame(g);
for (const [id, n] of Object.entries(ng.inventory)) {
if (ITEMS[id]?.material && n > 0) { total += sellPriceOfItem(id) * n; ng.inventory[id] = 0; }
}
if (total <= 0) return pushLog("背包裡沒有可賣的材料。", "sys");
ng.silver += total;
setGame(ng);
pushLog(`你把背包裡的材料一股腦賣給${MERCHANT_NAME[g.roomId] ?? "商人"}，共得銀兩 ${total}。`, "reward");
};
const sellGear = (inst: GearInstance) => {
const g = gameRef.current;
if (!g || !SHOPS[g.roomId]) return pushLog("這裡沒有商人，沒法賣裝備。去客棧、市集、鐵匠鋪或藥鋪吧。", "sys");
if (fightRef.current !== null) return pushLog("交手之中，商人早就躲起來了。", "hurt");
if (isEquipped(g, inst)) return pushLog("這件裝備正穿戴在身上，先脫下再賣。", "sys");
const ng = cloneGame(g);
ng.gearBag = ng.gearBag.filter((x) => x.uid !== inst.uid);
ng.silver += inst.sellPrice;
setGame(ng);
pushLog(`你把【${QUALITY_LABEL[inst.quality]}】「${inst.name}」賣給${MERCHANT_NAME[g.roomId] ?? "商人"}，得銀兩 ${inst.sellPrice}。`, "reward");
};

/* ---------- 江湖通用武功學習（刀法／暗器／點穴） ---------- */
const learnCommonExtra = (skill: Skill) => {
const g = gameRef.current;
if (!g || g.learned.includes(skill.id)) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇學藝！", "hurt");
const info = COMMON_EXTRA_LEARN[skill.id];
if (!info) return;
if (g.roomId !== info.roomId)
return pushLog(`學「${skill.name}」要到${roomNameOf(info.roomId)}找${info.teacher}。`, "sys");
const basicLv = g.skillLevels.basic ?? 1;
if (basicLv < skill.foundationReq)
return pushLog(`${info.teacher}打量你一番：「『${skill.name}』需基本拳腳達 ${skill.foundationReq} 級，你目前 ${basicLv} 級，還差 ${skill.foundationReq - basicLv} 級。」`, "talk");
const prereqMsg2 = prereqGateMsg(g, currentSect(g), enrichSkill(skill));
if (prereqMsg2) return pushLog(prereqMsg2, "talk");
if (g.silver < info.silver)
return pushLog(`學「${skill.name}」需銀兩 ${info.silver}，你目前 ${g.silver} 兩，還差 ${info.silver - g.silver}。`, "talk");
const ng = cloneGame(g);
ng.silver -= info.silver;
ng.learned.push(skill.id);
ng.skillLevels[skill.id] = 1;
ng.skillExp[skill.id] = 0;
ng.equipped[weaponSlotKeyOf(currentSect(g), skill)] = skill.id;
setGame(ng);
pushLog(`${info.teacher}親自拆招示範，你學會了「${skill.name}」，已自動裝備！${skill.desc}（銀兩 -${info.silver}）`, "reward");
};

/* ---------- 生活技能製作：拜師／進階指點／圖紙／製作 ---------- */
const learnCraft = (skillId: CraftSkillId) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇拜師學藝！", "hurt");
const skill = CRAFT_SKILLS.find((sk) => sk.id === skillId);
if (!skill) return;
const stage = g.craftStage[skillId] ?? 0;
const learned = g.learned.includes(skillId);
const nextStage = learned ? stage + 1 : 0;
const master = CRAFT_MASTERS[skillId][nextStage];
if (!master) return pushLog(`你的「${skill.name}」已得宗師真傳，熟練度上限 300 級。`, "talk");
if (g.roomId !== master.roomId)
return pushLog(learned
? `「${skill.name}」進階指點要到${roomNameOf(master.roomId)}找${master.name}（銀兩 ${master.cost}）。`
: `學「${skill.name}」要到${roomNameOf(master.roomId)}向${master.name}拜師（銀兩 ${master.cost}）。`, "sys");
const lv = g.skillLevels[skillId] ?? 1;
const stageCap = CRAFT_CAPS[stage] ?? 30;
if (learned && lv < stageCap)
return pushLog(`${master.name}說：「你的${skill.name}才 ${lv} 級，先練到 ${stageCap} 級瓶頸再來找我指點。」`, "talk");
if (g.silver < master.cost)
return pushLog(`${master.name}說：「${learned ? "指點" : "拜師"}需銀兩 ${master.cost}。」你目前 ${g.silver} 兩，還差 ${master.cost - g.silver}。`, "talk");
const ng = cloneGame(g);
ng.silver -= master.cost;
if (!learned) {
ng.learned.push(skillId);
ng.skillLevels[skillId] = 1;
ng.skillExp[skillId] = 0;
ng.craftStage[skillId] = 0;
const initial = RECIPES.filter((r) => r.skill === skillId && r.stage === 0 && r.blueprintPrice === 0);
for (const r of initial) if (!ng.blueprints.includes(r.id)) ng.blueprints.push(r.id);
setGame(ng);
pushLog(`你向${master.name}拜師學習「${skill.name}」，師父傳授初階圖紙：${initial.map((r) => `「${r.name}」`).join("、")}。到「製作」頁即可開工；熟練度到 30 級會有瓶頸，屆時要找更厲害的師父指點。（銀兩 -${master.cost}）`, "reward");
} else {
ng.craftStage[skillId] = nextStage;
setGame(ng);
pushLog(`${master.name}細細指點你的「${skill.name}」，你茅塞頓開——熟練度上限提升至 ${CRAFT_CAPS[nextStage]} 級！也可以向師父購買進階圖紙了。（銀兩 -${master.cost}）`, "reward");
}
};
const buyBlueprint = (recipe: Recipe) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！", "hurt");
if (!g.learned.includes(recipe.skill))
return pushLog(`你還沒學「${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name}」，先拜師學藝吧。`, "sys");
if (g.blueprints.includes(recipe.id)) return pushLog(`你已經學會圖紙「${recipe.name}」了。`, "talk");
const stage = g.craftStage[recipe.skill] ?? 0;
const master = CRAFT_MASTERS[recipe.skill][stage];
if (!master || g.roomId !== master.roomId)
return pushLog(`購買「${recipe.name}」圖紙要找你的師父${master?.name ?? ""}（${master ? roomNameOf(master.roomId) : ""}）。`, "sys");
if (recipe.stage > stage + 1)
return pushLog(`${master.name}搖頭：「這張圖紙太深奧，等你${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name}更精進、拜了更厲害的師父再來。」`, "talk");
if (g.silver < recipe.blueprintPrice)
return pushLog(`「${recipe.name}」圖紙要 ${recipe.blueprintPrice} 兩，你目前 ${g.silver} 兩，還差 ${recipe.blueprintPrice - g.silver}。`, "talk");
update((p) => ({...p, silver: p.silver - recipe.blueprintPrice, blueprints: [...p.blueprints, recipe.id]}));
pushLog(`你向${master.name}買下圖紙「${recipe.name}」並學會了。需${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name} ${recipe.levelReq} 級才能製作，到「製作」頁查看材料。（銀兩 -${recipe.blueprintPrice}）`, "reward");
};
const studyBlueprint = (recipe: Recipe) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇研讀圖紙！", "hurt");
if (g.blueprints.includes(recipe.id)) return pushLog(`圖紙「${recipe.name}」你已經學會了——圖紙學一次永久學會、非消耗品，有材料可一直製作，這張圖紙留著也無妨。`, "talk");
if ((g.blueprintItems[recipe.id] ?? 0) <= 0) return pushLog(`你沒有「${recipe.name}」圖紙。`, "sys");
if (!g.learned.includes(recipe.skill))
return pushLog(`研讀「${recipe.name}」需先學會生活技能「${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name}」並拜師。`, "sys");
const lv = g.skillLevels[recipe.skill] ?? 1;
if (lv < recipe.levelReq)
return pushLog(`「${recipe.name}」是特殊圖紙，需${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name}達 ${recipe.levelReq} 級才能研讀，你目前 ${lv} 級，還差 ${recipe.levelReq - lv} 級。`, "sys");
const litLv = g.skillLevels.literacy ?? 1;
if (litLv < 40)
return pushLog(`特殊圖紙畫滿密密麻麻的註記，需讀書識字 40 級才看得懂，你目前 ${litLv} 級。去書院讀書練習吧。`, "sys");
const ng = cloneGame(g);
ng.blueprintItems[recipe.id] = (ng.blueprintItems[recipe.id] ?? 1) - 1;
if (!ng.blueprints.includes(recipe.id)) ng.blueprints.push(recipe.id);
setGame(ng);
pushLog(`你逐字研讀特殊圖紙「${recipe.name}」，豁然開朗，學會了！圖紙學一次永久學會、非消耗品，有材料可一直製作；記得到${CRAFT_PLACE_LABEL[recipe.skill]}開工。`, "reward");
};
const doCraft = (recipe: Recipe) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇製作！", "hurt");
if (!CRAFT_PLACES[recipe.skill].includes(g.roomId))
return pushLog(`「${recipe.name}」必須到${CRAFT_PLACE_LABEL[recipe.skill]}才能製作，不能隨身開工。你目前在${roomNameOf(g.roomId)}，先趕過去吧（圖紙學一次永久學會，有材料可一直製作）。`, "sys");
if (busy) return pushLog(`你正忙著${busy.label}，先把手邊的事做完。`, "sys");
if (!g.blueprints.includes(recipe.id)) return pushLog(`你還沒學會圖紙「${recipe.name}」。`, "sys");
const lv = g.skillLevels[recipe.skill] ?? 1;
if (lv < recipe.levelReq)
return pushLog(`「${recipe.name}」需${CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name} ${recipe.levelReq} 級，你目前 ${lv} 級，還差 ${recipe.levelReq - lv} 級。先做低階圖紙練熟練度吧。`, "sys");
const missing = Object.entries(recipe.materials)
.filter(([id, qty]) => (g.inventory[id] ?? 0) < qty)
.map(([id, qty]) => `${ITEMS[id]?.name ?? id} ${g.inventory[id] ?? 0}/${qty}`);
if (missing.length)
return pushLog(`材料不足：${missing.join("、")}。材料可打怪掉落，也可向商人購買。`, "sys");
const skillName = CRAFT_SKILLS.find((sk) => sk.id === recipe.skill)?.name ?? recipe.skill;
pushLog(`你備齊材料，開始${recipe.name}……（製作需要一點時間）`, "sys");
startBusy(recipe.name, 2.5, () => {
const gg = gameRef.current;
if (!gg) return;
const ng = cloneGame(gg);
const lvNow = ng.skillLevels[recipe.skill] ?? 1;
for (const [id, qty] of Object.entries(recipe.materials))
ng.inventory[id] = (ng.inventory[id] ?? 0) - qty;
const successChance = Math.min(0.97, 0.68 + (lvNow - recipe.levelReq) * 0.012);
const logs: string[] = [];
if (Math.random() < successChance) {
if (recipe.outputGear) {
const base = gearOf(recipe.outputGear);
if (base) {
const quality = rollCraftQuality(lvNow);
const inst = makeGearInstance(base, quality);
ng.gearBag.push(inst);
logs.push(`★ ${recipe.name}成功！做出一件【${QUALITY_LABEL[quality]}】「${inst.name}」（${GEAR_SLOT_LABEL[inst.slot]}，${gearInstanceText(inst)}），已放入背包。`);
}
} else if (recipe.outputItem) {
if (recipe.outputItem.id === "potion") ng.potions += recipe.outputItem.qty;
else ng.inventory[recipe.outputItem.id] = (ng.inventory[recipe.outputItem.id] ?? 0) + recipe.outputItem.qty;
logs.push(`★ ${recipe.name}成功！獲得「${recipe.outputItem.id === "potion" ? "金創藥" : ITEMS[recipe.outputItem.id]?.name}」x${recipe.outputItem.qty}。`);
}
logs.push(...addSkillExp(ng, currentSect(gg), recipe.skill, 3));
} else {
/* 失敗損耗一部分材料：退還一半 */
for (const [id, qty] of Object.entries(recipe.materials))
ng.inventory[id] = (ng.inventory[id] ?? 0) + Math.floor(qty / 2);
logs.push(`${recipe.name}失敗了，材料損耗了一部分（退還一半）。${skillName}越熟練，成功率與品質越好。`);
logs.push(...addSkillExp(ng, currentSect(gg), recipe.skill, 1.5));
}
const needsLogs = applyNeeds(ng, -1.5, -1.5);
setGame(ng);
for (const line of logs) pushLog(line, "reward");
for (const line of needsLogs) pushLog(line, "hurt");
});
};
/* 開啟野外掉落的上鎖寶箱 */
const openTreasureChest = () => {
const g = gameRef.current;
if (!g || (g.inventory.treasure_chest ?? 0) <= 0) return pushLog("背包裡沒有上鎖的寶箱。", "sys");
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇開寶箱！", "hurt");
const canLockpick = g.learned.includes("lockpick");
const canInner = maxMpOf(g) >= 70 && g.mp >= 20;
if (!canLockpick && !canInner)
return pushLog("寶箱上了鎖，你束手無策——去鎮西巷口向老乞丐學開鎖，或把內力上限練到 70 以上以內力震開。", "sys");
const ng = cloneGame(g);
ng.inventory.treasure_chest = (ng.inventory.treasure_chest ?? 1) - 1;
const logs: string[] = [];
if (canLockpick) {
logs.push(...addSkillExp(ng, currentSect(g), "lockpick", 2));
logs.push("你取出鐵絲探入鎖孔，凝神撥弄片刻——「喀」的一聲，寶箱開了！");
} else {
ng.mp -= 20;
logs.push("你掌心抵住鐵鎖，內力一震——「喀嚓」一聲，寶箱開了！（內力 -20）");
}
const silver = Math.round(rand(30, 90));
ng.silver += silver;
logs.push(`箱中有銀兩 ${silver}。`);
if (Math.random() < 0.5) {
const bases = [...SHOP_GEAR, ...DROP_GEAR];
const base = pick(bases);
const quality: Quality = Math.random() < 0.12 ? "epic" : Math.random() < 0.45 ? "rare" : "good";
const inst = makeGearInstance(base, quality);
ng.gearBag.push(inst);
logs.push(`★ 箱中還有一件【${QUALITY_LABEL[quality]}】「${inst.name}」（${GEAR_SLOT_LABEL[inst.slot]}，${gearInstanceText(inst)}）！`);
}
if (Math.random() < 0.3) {
const specials = RECIPES.filter((r) => r.stage === 3 && !ng.blueprints.includes(r.id));
if (specials.length) {
const recipe = pick(specials);
ng.blueprintItems[recipe.id] = (ng.blueprintItems[recipe.id] ?? 0) + 1;
logs.push(`★ 箱底壓著一張特殊圖紙「${recipe.name}」！到「製作」頁研讀（有學習門檻）。`);
}
}
setGame(ng);
for (const line of logs) pushLog(line, "reward");
};

/* ---------- 學藝：師父教導 / 研讀秘笈 / 練功 / 讀書識字 ---------- */
const LITERACY_ENROLL_COST = 20; // 向夫子啟蒙學讀書識字的束脩
const LITERACY_LECTURE_COST = 20; // 請夫子授課一次

const cloneGame = (g: GameState): GameState => ({
...g,
killMoves: Object.fromEntries(Object.entries(g.killMoves ?? {}).map(([k, v]) => [k, { ...v }])),
sectHistory: [...(g.sectHistory ?? [])],
visitedRooms: [...(g.visitedRooms ?? [])],
story: g.story ? { ...g.story, done: [...g.story.done], flags: { ...g.story.flags } } : { activeId: null, stage: 0, progress: 0, done: [], flags: {} },
equipped: {...g.equipped},
equippedGear: {...g.equippedGear},
gearBag: g.gearBag.map((x) => ({ ...x, bonus: { ...x.bonus }, resist: { ...x.resist } })),
statuses: g.statuses.map((x) => ({ ...x })),
blueprints: [...g.blueprints],
blueprintItems: { ...g.blueprintItems },
craftStage: { ...g.craftStage },
inventory: {...g.inventory},
pendingDiscovery: g.pendingDiscovery ? {...g.pendingDiscovery} : null,
activeCave: g.activeCave ? {...g.activeCave} : null,
learned: [...g.learned],
sectMission: g.sectMission ? {...g.sectMission} : null,
skillLevels: {...g.skillLevels},
skillExp: {...g.skillExp},
manuals: {...g.manuals},
});

/* 檢查基礎武功門檻，未達回傳提示文字 */
const foundationGateMsg = (g: GameState, skill: Skill): string | null => {
const sect = currentSect(g);
if (!sect) return `你尚未拜入門派。先到門派山門申請入門，從外門弟子做起，才能學門派武功。`;
const isQg = skill.id.startsWith("qg");
const gateName = isQg ? "基礎身法" : foundationSkill(sect).name;
const lv = isQg ? (g.skillLevels.footwork ?? 1) : (g.skillLevels.foundation ?? 1);
if (lv >= skill.foundationReq) return null;
return isQg
? `「${skill.name}」需基礎身法達 ${skill.foundationReq} 級才能學，你目前 ${lv} 級，還差 ${skill.foundationReq - lv} 級。移動、戰鬥閃避、逃跑與苦練都能提升基礎身法（上限 300 級）。`
: `「${skill.name}」需${gateName}達 ${skill.foundationReq} 級才能學，你目前 ${lv} 級，還差 ${skill.foundationReq - lv} 級。把${gateName}裝備在${attackSlotName(sect)}多使用，每次使用增加熟練度（依悟性），累積達門檻逐步升級（上限 300 級）。`;
};

const rankGateMsg = (g: GameState, skill: Skill): string | null => {
const sect = currentSect(g);
if (!sect) return "你尚未拜入門派。先到門派山門申請入門，從外門弟子做起。";
const needRank = SKILL_RANK_REQ[skill.tier - 1] ?? 0;
const myRank = rankIndexOf(g.sectContributionTotal);
if (myRank >= needRank) return null;
return `「${skill.name}」需階級達「${RANKS[needRank]?.name}」才能學，你目前是「${RANKS[myRank]?.name}」（累計貢獻 ${g.sectContributionTotal}／${RANKS[needRank]?.need}）。做門派任務賺貢獻晉升吧（回師門找執事弟子接任務）。`;
};

const learnFromMaster = (skill: Skill) => {
const g = gameRef.current;
if (!g || g.learned.includes(skill.id)) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇學藝！", "hurt");
const sect = currentSect(g);
if (!sect) return pushLog("你尚未拜入門派。先到十大門派山門申請入門，從外門弟子做起，才能找師長學門派武功（江湖手冊有各派位置）。", "sys");
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`學「${skill.name}」要回師門${sect.hallName}找${skill.tier === 1 ? sect.npcs.elder : sect.master}親自教導。`, "sys");
const gate = foundationGateMsg(g, skill) ?? rankGateMsg(g, skill) ?? prereqGateMsg(g, sect, enrichSkill(skill));
if (gate) return pushLog(gate, "sys");
const contributionCost = MASTER_CONTRIBUTION[skill.tier - 1] ?? 0;
if (g.sectContribution < contributionCost)
return pushLog(
`請師長教導「${skill.name}」需門派貢獻 ${contributionCost}，你可用貢獻 ${g.sectContribution}，還差 ${contributionCost - g.sectContribution}。向${sect.npcs.steward}接門派任務賺貢獻吧。`,
"sys",
);
if (g.silver < skill.learnCost)
return pushLog(
`請師長教導「${skill.name}」需銀兩 ${skill.learnCost}（束脩），你目前 ${g.silver} 兩，還差 ${skill.learnCost - g.silver}。去打工、做任務賺銀兩，或改走秘笈：以貢獻向${sect.npcs.librarian}兌換秘笈研讀。`,
"sys",
);
update((p) => ({
...p,
silver: p.silver - skill.learnCost,
sectContribution: p.sectContribution - contributionCost,
learned: [...p.learned, skill.id],
skillLevels: {...p.skillLevels, [skill.id]: 1},
skillExp: {...p.skillExp, [skill.id]: 0},
equipped: {...p.equipped, [equipSlotForSkill(sect, skill)]: skill.id},
}));
const teacher = skill.tier === 1 ? sect.npcs.elder : sect.master;
pushLog(`${teacher}親自示範拆解，你學會了「${skill.name}」，已自動裝備到${equipSlotName(sect, skill)}！每次使用增加熟練度（依悟性 ${g.attrs.wit} 換算），累積達門檻才升級；想換招式或搭配招架，到「武功」頁下拉選單更換。（銀兩 -${skill.learnCost}，門派貢獻 -${contributionCost}）`, "reward");
};

/* 以門派貢獻向藏經閣／庫房兌換秘笈（不再於書院販售）。 */
const exchangeManual = (skill: Skill) => {
const g = gameRef.current;
if (!g || g.learned.includes(skill.id)) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
if (!sect) return pushLog("你尚未拜入門派，藏經閣不會對外人開放。先到門派山門申請入門吧。", "sys");
if (ROOMS[g.roomId]?.sectId !== sect.id && ROOMS[g.roomId]?.librarySect !== sect.id)
return pushLog(`兌換「${skill.name}秘笈」要回師門${sect.hallName}或本派藏經閣找${sect.npcs.librarian}。`, "sys");
const rankGate = rankGateMsg(g, skill);
if (rankGate) return pushLog(rankGate, "sys");
const cost = MANUAL_CONTRIBUTION[skill.tier - 1] ?? 0;
if (g.sectContribution < cost)
return pushLog(
`「${skill.name}秘笈」需門派貢獻 ${cost} 兌換，你可用貢獻 ${g.sectContribution}，還差 ${cost - g.sectContribution}。做門派任務賺貢獻吧。`,
"sys",
);
update((p) => ({
...p,
sectContribution: p.sectContribution - cost,
manuals: {...p.manuals, [skill.id]: (p.manuals[skill.id] ?? 0) + 1},
}));
const litLv = g.skillLevels.literacy ?? 1;
pushLog(
`你以門派貢獻 ${cost} 向${sect.npcs.librarian}兌換了「${skill.name}秘笈」。研讀需讀書識字 ${skill.literacyReq} 級（目前 ${litLv} 級${litLv >= skill.literacyReq ? "，已達門檻" : `，還差 ${skill.literacyReq - litLv} 級`}），到背包裡研讀。`,
"reward",
);
};

const studyManual = (skill: Skill) => {
const g = gameRef.current;
if (!g || g.learned.includes(skill.id)) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
const isSpecialInner = SPECIAL_INNERS.some((sk) => sk.id === skill.id);
if (!isSpecialInner && (!sect || !skillOf(sect, skill.id)))
return pushLog(`「${skill.name}」是門派武功，須先拜入該門派、成為弟子，才能研讀其秘笈。`, "sys");
if ((g.manuals[skill.id] ?? 0) <= 0)
return pushLog(`你沒有「${skill.name}秘笈」。${sect ? `以門派貢獻向${sect.npcs.librarian}兌換，或` : ""}打山賊、探洞穴有機會掉落。`, "sys");
if (!isSpecialInner) {
const gate = foundationGateMsg(g, skill) ?? rankGateMsg(g, skill) ?? prereqGateMsg(g, sect, enrichSkill(skill));
if (gate) return pushLog(gate, "sys");
}
const litLv = g.skillLevels.literacy ?? 1;
if (litLv < skill.literacyReq) {
if (!g.literacyEnrolled)
return pushLog(
`你翻開「${skill.name}秘笈」，滿紙文字卻看不懂——研讀需讀書識字 ${skill.literacyReq} 級，你目前 ${litLv} 級，還差 ${skill.literacyReq - litLv} 級。先到青石書院花 ${LITERACY_ENROLL_COST} 兩向夫子啟蒙學讀書識字，之後才能自主讀書練習提升。`,
"sys",
);
return pushLog(
`「${skill.name}秘笈」需讀書識字 ${skill.literacyReq} 級才看得懂，你目前 ${litLv} 級，還差 ${skill.literacyReq - litLv} 級。去書院讀書練習或請夫子授課提升吧。`,
"sys",
);
}
const ng = cloneGame(g);
ng.manuals[skill.id] = (ng.manuals[skill.id] ?? 1) - 1;
ng.learned.push(skill.id);
ng.skillLevels[skill.id] = 1;
ng.skillExp[skill.id] = 0;
if (isSpecialInner) ng.equipped.inner = skill.id;
else if (sect) ng.equipped[equipSlotForSkill(sect, skill)] = skill.id;
const logs = addSkillExp(ng, currentSect(g), "literacy", 5);
setGame(ng);
pushLog(`你逐字研讀「${skill.name}秘笈」，豁然開朗，學會了「${skill.name}」，已自動裝備到${isSpecialInner ? "內功心法欄位" : equipSlotName(sect, skill)}！${isSpecialInner ? skill.desc : ""}`, "reward");
for (const line of logs) pushLog(line, "reward");
};

const trainSkill = (skill: Skill) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇練功！", "hurt");
if (training?.id === skill.id) {
setTraining(null);
pushLog(`你收勢停練「${skill.name}」，擦了擦汗。熟練度靠日積月累，急不得。`, "sys");
return;
}
const lv = g.skillLevels[skill.id] ?? 1;
if (lv >= SKILL_MAX_LEVEL)
return pushLog(`「${skill.name}」已達上限 300 級，無需再練。`, "sys");
if (lv >= SELF_TRAIN_CAP)
return pushLog(`「${skill.name}」已達自己修煉上限 ${SELF_TRAIN_CAP} 級（目前 ${lv} 級），再往上必須靠實戰／實際使用精進，閉門苦練已無進益。`, "sys");
if (g.satiety <= 15 || g.thirst <= 15)
return pushLog("你又餓又渴，先吃點東西、喝點水再練功吧。", "hurt");
setMeditating(false); setStudying(false);
setTraining({ id: skill.id, name: skill.name });
pushLog(`你找了處空地，開始自行修煉「${skill.name}」——一招一式反覆演練，熟練度慢慢累積（悟性為主、${skillAttrsText(skill)}輔助；修煉慢於實戰，等級越高越慢，自己修煉上限 ${SELF_TRAIN_CAP} 級，超過須實戰精進）。修煉會消耗飽食與口渴，再按一次或移動即可停練。`, "talk");
};

/* 讀書識字：必須先花銀兩向書院夫子啟蒙，之後才能自主練習 */
const enrollLiteracy = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
if (g.literacyEnrolled) return pushLog("你已向夫子啟蒙學過讀書識字，可以在書院自主讀書練習。", "talk");
if (g.roomId !== "academy")
return pushLog("學讀書識字要到青石書院（武館東邊、藥鋪北邊）找老夫子。", "sys");
if (g.silver < LITERACY_ENROLL_COST)
return pushLog(
`夫子說：「啟蒙束脩 ${LITERACY_ENROLL_COST} 兩。」你目前 ${g.silver} 兩，還差 ${LITERACY_ENROLL_COST - g.silver} 兩，先去打怪或做任務賺銀兩吧。`,
"talk",
);
update((p) => ({...p, silver: p.silver - LITERACY_ENROLL_COST, literacyEnrolled: true}));
pushLog(
`你奉上束脩 ${LITERACY_ENROLL_COST} 兩，老夫子從千字文教起，你學會了讀書識字！之後可在書院自主讀書練習提升（上限 300 級），識字夠了就能研讀秘笈。`,
"reward",
);
};

const lectureLiteracy = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
if (g.roomId !== "academy") return pushLog("請夫子授課要到青石書院。", "sys");
if (!g.literacyEnrolled)
return pushLog(`夫子說：「先花 ${LITERACY_ENROLL_COST} 兩啟蒙學讀書識字，才能聽我講課、自主練習。」`, "talk");
if (g.silver < LITERACY_LECTURE_COST)
return pushLog(
`夫子授課一次 ${LITERACY_LECTURE_COST} 兩，你目前 ${g.silver} 兩，還差 ${LITERACY_LECTURE_COST - g.silver} 兩。也可以自己讀書練習，不花錢。`,
"talk",
);
const ng = cloneGame(g);
ng.silver -= LITERACY_LECTURE_COST;
const logs = addSkillExp(ng, currentSect(g), "literacy", 20);
setGame(ng);
pushLog(`老夫子講經解義，你聽得津津有味，讀書識字大有精進。（銀兩 -${LITERACY_LECTURE_COST}，目前 ${ng.skillLevels.literacy ?? 1} 級）`, "reward");
for (const line of logs) pushLog(line, "reward");
};

/* ---------- 門派：申請入門 / 學基礎武功 / 任務 / 兌換 ---------- */
const joinSect = (sect: Sect) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
if (g.sect) return pushLog(`你已是${sectOf(g.sect).name}弟子。想改投他派，先回師門向掌門辭行退出${sectOf(g.sect).name}（貢獻歸零、所學武功保留，日後也可重新加入原門派）。`, "sys");
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`申請拜入${sect.name}要親自到${sect.hallName}（${sect.locationHint}）。`, "sys");
const lock = SECT_GENDER_LOCK[sect.id];
const wasMember = (g.sectHistory ?? []).includes(sect.id);
if (lock && g.gender && g.gender !== lock && !wasMember)
return pushLog(
`${sect.npcs.guide}搖頭道：「${sect.name}${lock === "male" ? "只收男弟子" : "只收女弟子"}，${heroTitle(g)}請回吧。十大門派之中，少林只收男弟子、峨嵋與古墓只收女弟子，其餘七派男女都收。」`,
"talk",
);
if (sect.id === "xiaoyao" && !wasMember) {
const witOk = g.attrs.wit >= 16;
const clueOk = Boolean(g.story?.flags.xiaoyao_clue);
if (!witOk || !clueOk)
return pushLog(
`${sect.npcs.guide}含笑道：「逍遙派收徒重悟性與緣分，不是走過去就能拜的。需悟性達 16（你目前 ${g.attrs.wit}${witOk ? "，已達標" : `，還差 ${16 - g.attrs.wit}`}），並解開擂鼓山珍瓏棋局取得奇遇線索（${clueOk ? "你已解開棋局" : "你尚未解開——先到洛水渡口找擺棋老人，接劇情「珍瓏棋局」"}）。兩者齊備，再來申請吧。」`,
"talk",
);
}
const ng = cloneGame(g);
ng.sect = sect.id;
ng.sectHistory = [...new Set([...(ng.sectHistory ?? []), sect.id])];
ng.sectContribution = 0;
ng.sectContributionTotal = 0;
ng.sectMission = null;
ng.outerJobContribution = 0;
ng.attrs = {
str: g.attrs.str + sect.bonus.str,
agi: g.attrs.agi + sect.bonus.agi,
con: g.attrs.con + sect.bonus.con,
wit: g.attrs.wit + sect.bonus.wit,
};
ng.hp = Math.min(maxHpOf(ng), ng.hp + sect.bonus.con * 9);
ng.mp = Math.min(maxMpOf(ng), ng.mp + sect.bonus.wit * 6);
setGame(ng);
pushLog(wasMember
? `你重回${sect.hallName}，向${sect.master}行禮請罪。${sect.master}嘆道：「回來就好。門派貢獻從零開始，階級重頭做起——先從外門弟子做起吧。」你重新成為${sect.name}「外門弟子」，門派特長「${sect.trait}」生效。先前所學武功都還在。`
: `你向${sect.npcs.guide}表明來意，行拜師禮——${sect.master}點頭收你入門！你成為${sect.name}「外門弟子」，門派特長「${sect.trait}」生效，屬性提升（臂力+${sect.bonus.str} 身法+${sect.bonus.agi} 根骨+${sect.bonus.con} 悟性+${sect.bonus.wit}）。${sect.id === "emei" ? "金頂之上師姐妹們紛紛向你點頭致意。" : sect.id === "shaolin" ? "演武場上師兄弟們齊聲喝采，聲震嵩山。" : ""}`,
"reward");
pushLog(`下一步：找${sect.npcs.teacher}學「${foundationSkill(sect).name}」與基礎身法精進，再找${sect.npcs.steward}接門派任務賺貢獻——貢獻累計 ${RANKS[1]?.need} 晉升內門弟子，才能學入門武功。`, "talk");
};

/* 退出門派：貢獻與累計歸零、階級重置、所學武功保留；
   日後可重新加入原門派（貢獻從零），也可改投其他門派。 */
const leaveSect = () => {
const g = gameRef.current;
if (!g || !g.sect) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇辭行！", "hurt");
const sect = sectOf(g.sect);
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`退出${sect.name}要回師門${sect.hallName}，向${sect.master}辭行。`, "sys");
const ng = cloneGame(g);
ng.sect = null;
ng.sectContribution = 0;
ng.sectContributionTotal = 0;
ng.sectMission = null;
ng.outerJobContribution = 0;
ng.attrs = {
str: g.attrs.str - sect.bonus.str,
agi: g.attrs.agi - sect.bonus.agi,
con: g.attrs.con - sect.bonus.con,
wit: g.attrs.wit - sect.bonus.wit,
};
ng.hp = Math.min(ng.hp, maxHpOf(ng));
ng.mp = Math.min(ng.mp, maxMpOf(ng));
setGame(ng);
pushLog(`你向${sect.master}行大禮辭行。${sect.master}沉默良久，道：「江湖路遠，好自為之。所學武功是你自己的本事，帶著走吧；他日想回來，${sect.name}的門還開著，只是貢獻得從零開始。」你退出${sect.name}，成為無門無派的江湖散人（門派貢獻與階級歸零，所學武功保留）。`, "talk");
};

const learnFoundation = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
if (!sect) return pushLog("你尚未拜入門派。先到門派山門申請入門。", "sys");
if (g.learned.includes("foundation"))
return pushLog(`你已學會「${foundationSkill(sect).name}」（${g.skillLevels.foundation ?? 1} 級），多在戰鬥中使用或苦練精進吧。`, "talk");
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`學「${foundationSkill(sect).name}」要回師門${sect.hallName}找${sect.npcs.teacher}。`, "sys");
const ng = cloneGame(g);
ng.learned.push("foundation");
ng.skillLevels.foundation = 1;
ng.skillExp.foundation = 0;
ng.equipped[weaponSlotKeyOf(sect, foundationSkill(sect))] = "foundation";
setGame(ng);
pushLog(`${sect.npcs.teacher}從最基本的步法與招式教起，你學會了「${foundationSkill(sect).name}」，已自動裝備到${attackSlotName(sect)}。每次使用增加熟練度（依悟性換算），累積達門檻升級；練到 10／30／60 級並晉升階級後，可找師長學更高階武功；基礎身法練到 10／30／60 級則可學門派輕功。`, "reward");
};

const acceptMission = (m: Mission) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
if (!sect) return pushLog("門派任務只有門派弟子能接。先到門派山門申請入門吧。", "sys");
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`接門派任務要回師門${sect.hallName}找${sect.npcs.steward}。`, "sys");
if (g.sectMission) {
const cur = missionOf(g.sectMission.id);
return pushLog(`你已有進行中的門派任務「${cur?.name}」（${g.sectMission.progress}/${cur?.need}），先完成回報或放棄，才能再接。`, "sys");
}
if (rankIndexOf(g.sectContributionTotal) < m.rank)
return pushLog(`「${m.name}」需階級達「${RANKS[m.rank]?.name}」才能接，你目前是「${rankNameOf(g.sectContributionTotal)}」。先做低階任務累積貢獻晉升吧。`, "sys");
update((p) => ({...p, sectMission: { id: m.id, progress: 0 }}));
pushLog(`你向${sect.npcs.steward}接下門派任務「${m.name}」：${objectiveText(m)}。完成回報可得門派貢獻 ${m.contribution}、銀兩 ${m.silver + Math.round(m.exp / 5)}。`, "reward");
};

const abandonMission = () => {
const g = gameRef.current;
if (!g || !g.sectMission) return;
const m = missionOf(g.sectMission.id);
update((p) => ({...p, sectMission: null}));
pushLog(`你放棄了門派任務「${m?.name}」。回師門可再向執事弟子接其他任務。`, "sys");
};

const reportMission = () => {
const g = gameRef.current;
if (!g || !g.sectMission) return pushLog("你目前沒有進行中的門派任務。回師門向執事弟子接任務吧。", "sys");
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
if (!sect) return;
const m = missionOf(g.sectMission.id);
if (!m) return;
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`回報任務要回師門${sect.hallName}找${sect.npcs.steward}。`, "sys");
if (g.sectMission.progress < m.need)
return pushLog(`任務「${m.name}」尚未完成（${g.sectMission.progress}/${m.need}）：${objectiveText(m)}。`, "sys");
const ng = cloneGame(g);
ng.sectMission = null;
const missionSilver = m.silver + Math.round(m.exp / 5);
ng.silver += missionSilver;
const logs = [
`${sect.npcs.steward}查驗無誤：「辛苦了。」門派任務「${m.name}」完成！獲得銀兩 ${missionSilver}。`,
...applyContribution(ng, m.contribution),
];
setGame(ng);
for (const line of logs) pushLog(line, "reward");
};

const doDuty = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇執行勤務！", "hurt");
if (busy) return pushLog(`你正忙著${busy.label}，先把手邊的事做完。`, "sys");
const sect = currentSect(g);
if (!sect || !g.sectMission) return pushLog("你目前沒有雜役／守門類的門派任務。", "sys");
const m = missionOf(g.sectMission.id);
if (!m || m.kind !== "duty") return pushLog("目前的門派任務不是雜役／守門類。", "sys");
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`執行師門勤務要在師門${sect.hallName}。`, "sys");
if (g.sectMission.progress >= m.need)
return pushLog(`勤務已完成，向${sect.npcs.steward}回報領貢獻吧。`, "talk");
pushLog("你捲起袖子，開始執行師門勤務……（勤務需要一點時間）", "sys");
startBusy("師門勤務", 2, () => {
const gg = gameRef.current;
if (!gg?.sectMission) return;
const progress = gg.sectMission.progress + 1;
const ng = cloneGame(gg);
ng.sectMission = { ...gg.sectMission, progress };
const needsLogs = applyNeeds(ng, -2, -2);
if (progress >= m.need && !ng.pendingChoice) {
ng.pendingChoice = { id: "duty-done", title: "勤務做完了，師兄有事相求", text: "你剛做完勤務，一位師兄匆匆跑來：「能不能再幫我搬一趟柴？」", options: [{ id: "help-more", label: "二話不說幫忙（多得貢獻，耗體力）" }, { id: "rest-first", label: "先休息回報，改天再幫" }] };
}
setGame(ng);
pushLog(`${pickVaried("duty", ["你掃淨演武場的落葉，又挑了兩擔水。", "你劈柴、生火、擦拭兵器架，忙得滿頭大汗。", "你在山門守值，盤查往來訪客，不敢怠慢。", "你巡視藏經閣門窗，確認無人窺伺，靜坐守夜。"])}門派任務「${m.name}」進度：${progress}/${m.need}${progress >= m.need ? `，完成！向${sect.npcs.steward}回報領貢獻。` : ""}`, "note");
for (const line of needsLogs) pushLog(line, "hurt");
});
};

const exchangeEquipment = (eq: Equipment) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
if (!sect) return pushLog("門派裝備只有門派弟子能兌換。先申請入門吧。", "sys");
if (g.gearBag.some((x) => x.baseId === eq.id)) return pushLog(`你已兌換「${eq.name}」。`, "talk");
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`兌換裝備要回師門${sect.hallName}找${sect.npcs.librarian}。`, "sys");
if (rankIndexOf(g.sectContributionTotal) < eq.rank)
return pushLog(`「${eq.name}」需階級達「${RANKS[eq.rank]?.name}」才能兌換，你目前是「${rankNameOf(g.sectContributionTotal)}」。`, "sys");
if (g.sectContribution < eq.cost)
return pushLog(`「${eq.name}」需門派貢獻 ${eq.cost}，你可用貢獻 ${g.sectContribution}，還差 ${eq.cost - g.sectContribution}。做門派任務賺貢獻吧。`, "sys");
const ng = cloneGame(g);
ng.sectContribution -= eq.cost;
const sectWeaponType = sect.foundationType ?? (sect.weapon === "長劍" ? "sword" : sect.weapon === "竹棒" ? "staff" : "fist");
const inst = makeGearInstance(eq, Math.random() < 0.3 ? "good" : "common", eq.slot === "weapon" ? sectWeaponType : undefined);
ng.gearBag.push(inst);
equipGearInPlace(ng, inst);
setGame(ng);
pushLog(`你以門派貢獻 ${eq.cost} 向${sect.npcs.librarian}兌換了【${QUALITY_LABEL[inst.quality]}】「${eq.name}」（${GEAR_SLOT_LABEL[eq.slot]}，${gearInstanceText(inst)}）。${equipGearLine({ name: g.name, isSelf: true }, inst)}`, "action");
};

const exchangeConsumable = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
if (!sect) return pushLog("只有門派弟子能以貢獻兌換丹藥。先申請入門吧。", "sys");
if (ROOMS[g.roomId]?.sectId !== sect.id)
return pushLog(`兌換丹藥要回師門${sect.hallName}找${sect.npcs.librarian}。`, "sys");
const cost = 10;
if (g.sectContribution < cost)
return pushLog(`兌換需門派貢獻 ${cost}，你可用貢獻 ${g.sectContribution}，還差 ${cost - g.sectContribution}。`, "sys");
update((p) => ({...p, sectContribution: p.sectContribution - cost, potions: p.potions + 1}));
pushLog(`你以門派貢獻 ${cost} 兌換了一包金創藥。`, "reward");
};

const learnInner = (inner: Skill) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
if (!sect) return pushLog("內功心法只有門派弟子能修習。先申請入門吧。", "sys");
if (g.learned.includes(inner.id)) return pushLog(`你已修習「${inner.name}」（${g.skillLevels[inner.id] ?? 1} 級），在「武功」頁內功心法欄位下拉選單可換裝其他心法。`, "talk");
if (ROOMS[g.roomId]?.sectId !== sect.id && ROOMS[g.roomId]?.librarySect !== sect.id)
return pushLog(`修習內功要回師門${sect.hallName}或本派藏經閣，由${sect.master}傳授心法。`, "sys");
const rankReq = INNER_RANK_REQS[inner.tier - 1] ?? 2;
if (rankIndexOf(g.sectContributionTotal) < rankReq)
return pushLog(`「${inner.name}」需階級達「${RANKS[rankReq]?.name}」才能修習，你目前是「${rankNameOf(g.sectContributionTotal)}」。高階心法卡的是藏經閣／師父地位與前置心法，貢獻需求不高。`, "sys");
const prereqMsg = prereqGateMsg(g, sect, enrichSkill(inner));
if (prereqMsg) return pushLog(prereqMsg, "sys");
const cost = INNER_COSTS[inner.tier - 1] ?? 120;
if (g.sectContribution < cost)
return pushLog(`修習「${inner.name}」需門派貢獻 ${cost}，你可用貢獻 ${g.sectContribution}，還差 ${cost - g.sectContribution}。`, "sys");
update((p) => {
const np: GameState = {
...p,
sectContribution: p.sectContribution - cost,
innerLearned: true,
learned: p.learned.includes(inner.id) ? p.learned : [...p.learned, inner.id],
skillLevels: { ...p.skillLevels, [inner.id]: p.skillLevels[inner.id] ?? 1 },
skillExp: { ...p.skillExp, [inner.id]: p.skillExp[inner.id] ?? 0 },
equipped: { ...p.equipped, inner: inner.id },
};
return { ...np, mp: maxMpOf(np) };
});
pushLog(`${sect.master}傳授你「${inner.name}」心法口訣，已自動裝備到內功心法欄位：${inner.desc}戰鬥運轉、打坐都會增加其熟練度（悟性為主、${skillAttrsText(inner)}輔助），累積達門檻升級，上限 300 級。（門派貢獻 -${cost}）`, "reward");
};


/* ---------- 劇情任務：接取 / 推進（talk/collect/choice） ---------- */
const acceptStory = (def: StoryDef) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇接劇情！先擊敗對手或逃跑。", "hurt");
if (g.story?.activeId) {
const cur = storyOf(g.story.activeId);
return pushLog(`你已有進行中的劇情「${cur?.title}」，先完成它再接新的江湖故事吧。`, "sys");
}
if ((g.story?.done ?? []).includes(def.id)) return pushLog(`劇情「${def.title}」你已經歷過了，江湖故事不重演。`, "sys");
if (g.roomId !== def.giverRoom) return pushLog(`劇情「${def.title}」要到${roomNameOf(def.giverRoom)}找${def.giver}接取。`, "sys");
const ng = cloneGame(g);
const st = storyStateOf(ng);
st.activeId = def.id;
st.stage = 0;
st.progress = 0;
setGame(ng);
pushLog(`📖 你接下劇情「${def.title}」（${def.region}）。`, "reward");
for (const line of def.intro) pushLog(line, "talk");
const first = def.stages[0];
if (first) pushLog(`📖 目標：${first.objective}（目標地點：${roomNameOf(storyTargetRoom(ng) ?? def.giverRoom)}，主畫面目標列可按「前往」自動趕路，小地圖與世界地圖有🎯標記）。`, "sys");
};
const actStory = () => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇推進劇情！先擊敗對手或逃跑。", "hurt");
const cur = activeStory(g);
if (!cur) return pushLog("你目前沒有進行中的劇情。到各城鎮找人打聽，江湖處處有故事。", "sys");
const { def, stage } = cur;
if (stage.kind === "hunt") return pushLog(`劇情「${def.title}」目前目標：${stage.objective}（進度 ${g.story?.progress ?? 0}/${stage.need ?? 1}，目標在${roomNameOf(storyTargetRoom(g) ?? def.giverRoom)}）。`, "sys");
if (stage.room && g.roomId !== stage.room)
return pushLog(`劇情「${def.title}」目前目標：${stage.objective}——先前往${roomNameOf(stage.room)}（主畫面目標列可按「前往」）。`, "sys");
if (stage.kind === "choice" && stage.choice) {
if (g.pendingChoice) return pushLog("你正要做出抉擇，先選一個吧。", "sys");
const ng = cloneGame(g);
ng.pendingChoice = {
id: `story:${def.id}:${cur.index}`,
title: `📖 ${def.title}——抉擇`,
text: [...stage.lines, stage.choice.prompt].join(" "),
options: stage.choice.options.map((o, i) => ({ id: `story:${def.id}:${cur.index}:${i}`, label: o.label })),
};
setGame(ng);
for (const line of stage.lines) pushLog(line, "talk");
pushLog(stage.choice.prompt, "talk");
return;
}
if (stage.kind === "collect" && stage.item) {
const need = stage.need ?? 1;
const have = g.inventory[stage.item] ?? 0;
if (have < need)
return pushLog(`劇情「${def.title}」需交付${ITEMS[stage.item]?.name ?? stage.item} x${need}，你目前有 ${have}，還差 ${need - have}。採藥、打怪掉落或向商人購買都能取得。`, "sys");
const ng = cloneGame(g);
ng.inventory[stage.item] = have - need;
const logs = advanceStory(ng);
setGame(ng);
for (const line of logs) pushLog(line, "talk");
return;
}
/* talk / goto 已在目標地點 */
const ng = cloneGame(g);
const logs = advanceStory(ng);
setGame(ng);
for (const line of logs) pushLog(line, "talk");
};
const abandonStory = () => {
const g = gameRef.current;
if (!g?.story?.activeId) return;
const def = storyOf(g.story.activeId);
const ng = cloneGame(g);
const st = storyStateOf(ng);
st.activeId = null;
st.stage = 0;
st.progress = 0;
setGame(ng);
pushLog(`你放下劇情「${def?.title}」，日後可回${def ? roomNameOf(def.giverRoom) : ""}找${def?.giver ?? ""}重新接取（奇遇線索保留）。`, "sys");
};
/* 藏經閣高階生活典籍：依階級分層，以貢獻兌換圖紙（研讀後永久學會） */
const exchangeLibraryBlueprint = (recipe: Recipe) => {
const g = gameRef.current;
if (!g) return;
if (fightRef.current !== null) return pushLog("交手之中，哪有餘暇做這些！先擊敗對手或逃跑。", "hurt");
const sect = currentSect(g);
const room = ROOMS[g.roomId];
if (!sect || room?.librarySect !== sect.id)
return pushLog("藏經閣典籍只對本門弟子開放。先拜入該派，再到本派藏經閣兌換。", "sys");
if (g.blueprints.includes(recipe.id)) return pushLog(`「${recipe.name}」圖紙你已學會（永久有效，非消耗品），到特定場合製作即可。`, "talk");
const rankReq = recipe.stage >= 3 ? 3 : 2;
const cost = recipe.stage >= 3 ? 160 : 80;
if (rankIndexOf(g.sectContributionTotal) < rankReq)
return pushLog(`「${recipe.name}」典籍在藏經閣${recipe.stage >= 3 ? "三" : "二"}層，需階級達「${RANKS[rankReq]?.name}」才能閱覽兌換，你目前是「${rankNameOf(g.sectContributionTotal)}」（累計貢獻 ${g.sectContributionTotal}／${RANKS[rankReq]?.need}，還差 ${(RANKS[rankReq]?.need ?? 0) - g.sectContributionTotal}）。做門派任務晉升吧。`, "sys");
if (g.sectContribution < cost)
return pushLog(`兌換「${recipe.name}」典籍需門派貢獻 ${cost}，你可用貢獻 ${g.sectContribution}，還差 ${cost - g.sectContribution}。`, "sys");
const ng = cloneGame(g);
ng.sectContribution -= cost;
ng.blueprintItems[recipe.id] = (ng.blueprintItems[recipe.id] ?? 0) + 1;
setGame(ng);
pushLog(`你以門派貢獻 ${cost} 向${sect.npcs.librarian}兌換了藏經閣典籍「${recipe.name}」圖紙。到背包研讀後永久學會（非消耗品），製作須到特定場合（${CRAFT_PLACE_LABEL[recipe.skill]}）。`, "reward");
};

/* 任務劇情抉擇結算 */
const resolveChoice = (optionId: string) => {
const g = gameRef.current;
if (!g?.pendingChoice) return;
const ng = cloneGame(g);
ng.pendingChoice = null;
const logs: string[] = [];
if (optionId.startsWith("story:")) {
const parts = optionId.split(":");
const def = storyOf(parts[1]);
const stageIdx = Number(parts[2]);
const optIdx = Number(parts[3]);
const cur = activeStory(ng);
if (!def || !cur || cur.def.id !== def.id || cur.index !== stageIdx || cur.stage.kind !== "choice" || !cur.stage.choice) {
setGame(ng);
pushLog("這個抉擇已經過了，江湖故事繼續前行。", "sys");
return;
}
const opt = cur.stage.choice.options[optIdx];
if (!opt) { setGame(ng); return; }
if (opt.retry) {
for (const line of opt.lines) pushLog(line, "talk");
setGame(ng);
return;
}
if (opt.requireWit && ng.attrs.wit < opt.requireWit) {
for (const line of opt.failLines ?? [`你的悟性 ${ng.attrs.wit}，還差 ${opt.requireWit - ng.attrs.wit}，一時參不透。`]) pushLog(line, "talk");
setGame(ng);
return;
}
logs.push(...opt.lines);
logs.push(...applyStoryReward(ng, opt.reward));
logs.push(...advanceStory(ng));
setGame(ng);
for (const line of logs) pushLog(line, "talk");
return;
}
switch (optionId) {
case "wait": {
const needsLogs = applyNeeds(ng, -3, -3);
ng.silver += 25;
logs.push("你耐心等到傍晚，收信人匆匆趕回，連聲道謝，塞給你 25 兩謝禮。", ...needsLogs);
break;
}
case "leave-note":
logs.push("你留了字條託鄰人轉交，收信人回來自然會看到。任務照常回報即可。");
break;
case "track": {
const needsLogs = applyNeeds(ng, -3, -3);
if (Math.random() < 0.6) { ng.silver += 30; logs.push("你循腳印追到一處臨時營地，人已走遠，地上遺落一袋銀兩（+30）。", ...needsLogs); }
else logs.push("你追了半天，腳印在溪邊消失，只好無功而返，累出一身汗。", ...needsLogs);
break;
}
case "report-first":
logs.push("你記下腳印的位置，決定先回師門回報，請師長定奪。");
break;
case "search": {
if (Math.random() < 0.7) { const gain = Math.round(rand(15, 40)); ng.silver += gain; logs.push(`你仔細搜查戰場，在包袱裡搜得銀兩 ${gain}。`); }
else { ng.inventory.bun = (ng.inventory.bun ?? 0) + 2; ng.inventory.water = (ng.inventory.water ?? 0) + 1; logs.push("包袱裡只有乾糧水囊（饅頭 x2、水囊 x1，已放入背包）。"); }
break;
}
case "return-first":
logs.push("你看也不看地上的包袱，轉身回師門回報。執事弟子聽了，讚你心志堅定。");
if (ng.sect) logs.push(...applyContribution(ng, 5));
break;
case "keep-herb":
ng.potions += 1;
logs.push("你把靈藥自己留著，製成金創藥備用。（金創藥 +1）");
break;
case "give-herb":
logs.push("你把靈藥一併上交，藥房師兄眼睛一亮，連聲稱讚。");
if (ng.sect) logs.push(...applyContribution(ng, 12));
break;
case "help-more": {
const needsLogs = applyNeeds(ng, -3, -3);
logs.push("你二話不說幫師兄搬完柴，師兄拍拍你的肩：「夠義氣！」", ...needsLogs);
if (ng.sect) logs.push(...applyContribution(ng, 8));
break;
}
case "rest-first":
logs.push("你婉拒了師兄，先去回報勤務。師兄也不惱，說改天請你喝茶。");
break;
default:
logs.push("你做出了抉擇，繼續前行。");
}
setGame(ng);
for (const line of logs) pushLog(line, "reward");
};

/* 自動尋路：世界地圖點遠處後，一步一步走過去；遇戰鬥/忙碌/洞穴自動停 */
const startAutoPath = (destId: string) => {
const g = gameRef.current;
if (!g) return;
if (g.activeCave) return pushLog("你身在洞穴之中，先離開洞穴再趕路。", "sys");
if (fightRef.current !== null) return pushLog("交手之中，無法趕路！先擊敗對手或逃跑。", "hurt");
const dirs = pathDirs(g.roomId, destId);
if (!dirs || dirs.length === 0) return pushLog(dirs ? "你已經在這裡了。" : "找不到通往那裡的路。", "sys");
setAutoPath({ dirs, destName: roomNameOf(destId) });
pushLog(`你認準方向，朝「${roomNameOf(destId)}」趕路（共 ${dirs.length} 步，可隨時取消）。`, "talk");
};
useEffect(() => {
if (!autoPath || autoPath.dirs.length === 0) return;
const t = setTimeout(() => {
const g = gameRef.current;
if (!g || fightRef.current !== null || g.activeCave || busy) { setAutoPath(null); return; }
const [dir, ...rest] = autoPath.dirs;
if (!dir) { setAutoPath(null); return; }
const ok = move(dir, true);
if (ok !== true) { setAutoPath(null); return; }
if (rest.length === 0) {
setAutoPath(null);
pushLog(`你抵達了「${autoPath.destName}」。`, "talk");
} else {
setAutoPath({ dirs: rest, destName: autoPath.destName });
}
}, 550);
return () => clearTimeout(t);
}, [autoPath, busy, move, pushLog]);

/* ---------- 指令輸入（zMUD 風） ---------- */
const [cmd, setCmd] = useState("");
const runCmd = () => {
const raw = cmd.trim().toLowerCase();
setCmd("");
if (!raw ||!gameRef.current) return;
pushLog(`> ${raw}`, "sys");
const dirMap: Record<string, Dir> = {
n: "north", north: "north", "北": "north",
e: "east", east: "east", "東": "east",
s: "south", south: "south", "南": "south",
w: "west", west: "west", "西": "west",
};
const d = dirMap[raw];
if (d) return move(d);
if (raw === "look" || raw === "l" || raw === "看") {
describeRoom(gameRef.current);
if (foesRef.current.length)
pushLog(`這裡有：${foesRef.current.map((f) => `${f.name}（${foeConditionText(f)}${f.disarmed ? "，兵器已被拆卸" : ""}）`).join("、")}`, "hurt");
return;
}
if (raw === "kill" || raw === "打" || raw === "攻擊") {
const first = foesRef.current[0];
if (first) startFight(first.uid);
else pushLog("這裡沒有可攻擊的對象。", "sys");
return;
}
if (raw === "flee" || raw === "逃" || raw === "逃跑") return flee();
if (raw === "dazuo" || raw === "打坐") return toggleMeditate();
if (raw === "study" || raw === "讀書" || raw === "讀書練習") return toggleStudy();
if (raw === "map" || raw === "地圖" || raw === "世界地圖") {
setShowWorldMap(true);
return;
}
if (raw === "heal" || raw === "療傷" || raw === "吃藥") return usePotion();
if (raw === "fist" || raw === "拳腳" || raw === "weapon" || raw === "兵器" || raw === "切換") return toggleWeaponMode();
if (raw === "bag" || raw === "背包") { setTab("bag"); return; }
if (raw === "eat" || raw === "吃" || raw === "吃東西") {
const g = gameRef.current;
const food = ["meat", "bun"].find((id) => (g?.inventory[id] ?? 0) > 0);
if (food) return useItem(food);
pushLog("背包裡沒有吃的。去客棧、市集或門派外院買乾糧吧。", "sys");
return;
}
if (raw === "drink" || raw === "喝" || raw === "喝水") {
const g = gameRef.current;
const drink = ["tea", "water"].find((id) => (g?.inventory[id] ?? 0) > 0);
if (drink) return useItem(drink);
pushLog("背包裡沒有水。去客棧、市集或門派外院買水囊吧。", "sys");
return;
}
if (raw === "enter" || raw === "進入" || raw === "進洞") return enterCave();
if (raw === "leave" || raw === "離開" || raw === "出洞") return leaveCave();
if (raw === "work" || raw === "打工") return doJob();
if (raw === "help" || raw === "幫助") {
pushLog("指令：n/e/s/w 或 北/東/南/西 移動；look 看四周；map 世界地圖；manual 手冊；action 動作頁；bag 背包；kill 攻擊；flee 逃跑；拳腳/兵器 切換出招模式；eat 吃東西；drink 喝水；work 打工；enter 進洞；leave 出洞；dazuo 打坐；study 讀書練習（需先向書院夫子啟蒙）；heal 服金創藥。也可以直接點按鈕。", "talk");
return;
}
if (raw === "manual" || raw === "手冊" || raw === "教學手冊" || raw === "江湖手冊") {
setShowManual(true);
return;
}
if (raw === "sect" || raw === "門派") {
setTab("jianghu");
pushLog("門派的事都在師門裡找人辦：執事弟子接任務、師長學藝、藏經閣兌換。回到師門，江湖頁下方就能與他們互動。", "talk");
return;
}
if (raw === "action" || raw === "動作") { setTab("action"); return; }
pushLog("聽不懂這個指令。輸入 help 看說明。", "sys");
};

const resetMutation = useMutation({
mutationFn: () => api.resetSave({}),
onSuccess: () => {
setGame(null);
setLog([]);
setFoes([]);
setFightUid(null);
queryClient.invalidateQueries({ queryKey: ["save"]});
},
onError: () => pushLog("刪除存檔失敗，請再試一次。", "hurt"),
});

if (saveQuery.isPending ||!loaded) {
return (
<div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] text-[var(--accent)]">
<p>連線江湖中<span className="caret-blink">▌</span></p>
</div>
);
}

if (!game) {
return (
<CreateCharacter
onCreate={(g) => {
setGame(g);
setFoes(spawnFoes(g.roomId));
pushLog(`你${g.name}初入江湖，無門無派，只會基本拳腳與基礎身法。想學門派武功，得親自走到門派山門申請入門，從外門弟子做起。`, "talk");
pushLog("十大門派方位：少林在西、武當在北、華山在東、峨嵋在東南、丐幫分舵在西南；更遠處雪山派在西北雪山、明教在極西荒漠、古墓派在南邊終南山、唐門在東南蜀地、逍遙派在東北擂鼓山。少林只收男弟子、峨嵋與古墓只收女弟子，逍遙派需悟性與奇遇。江湖手冊有各派介紹，世界地圖分區顯示、未探索之地霧化。", "sys");
pushLog("江湖人不看人物等級，強弱看武功熟練與內力深淺——技能升級、內力上限突破都會提升歷練值，地圖上的兇險程度就以歷練值對照。先在「武功」頁用下拉選單把已學會的招式裝備到劍法、拳法、招架、身法、內功心法等欄位；缺銀兩可去鐵匠鋪打鐵、客棧跑堂打工，餓了渴了到背包吃饅頭喝水。", "sys");
describeRoom(g);
}}
/>
);
}

const sect = currentSect(game);
const room = ROOMS[game.roomId] as Room;
const rankIdx = rankIndexOf(game.sectContributionTotal);
const curMission = game.sectMission ? missionOf(game.sectMission.id) : undefined;
const hallSect = room.sectId ? sectOf(room.sectId) : null;
const atOwnHall = Boolean(sect && room.sectId === sect.id);
const librarySect = room.librarySect ? sectOf(room.librarySect) : null;
const atOwnLibrary = Boolean(sect && room.librarySect === sect.id);
const curStory = activeStory(game);
const availableStories = STORIES.filter((d) => d.giverRoom === room.id && !(game.story?.done ?? []).includes(d.id) && game.story?.activeId !== d.id);
const maxHp = maxHpOf(game);
const maxMp = maxMpOf(game);
const fighting = fightUid!== null;
const fightFoe = foes.find((f) => f.uid === fightUid);
const targetRoomId = missionTargetRoom(game);
const objectiveLine = game.pendingChoice
? `🎯 目前目標：做出抉擇——${game.pendingChoice.title}`
: curMission && game.sectMission
? `🎯 目前目標：門派任務「${curMission.name}」${game.sectMission.progress}/${curMission.need}，${objectiveText(curMission)}${targetRoomId ? `（${curMission.kind === "hunt" && game.sectMission.progress < curMission.need ? `${FOES[curMission.target]?.name}在` : "目標："}${roomNameOf(targetRoomId)}，按右邊按鈕直接前往）` : ""}`
: curStory
? `🎯 目前目標：劇情「${curStory.def.title}」${curStory.stage.kind === "hunt" ? ` ${game.story?.progress ?? 0}/${curStory.stage.need ?? 1}` : ""}，${curStory.stage.objective}${targetRoomId ? `（目標：${roomNameOf(targetRoomId)}，按右邊按鈕直接前往）` : ""}`
: game.questStage === 2
? "🎯 目前目標：回悅來客棧向掌櫃的交付剿匪任務領賞"
: game.questStage === 1
? `🎯 目前目標：剿匪任務 ${game.questProgress}/${4 + game.questRound}，山賊在南邊山道與山賊寨`
: !sect
? "🎯 目前目標：走到十大門派山門申請入門，從外門弟子做起（江湖手冊有方位；少林男、峨嵋女、古墓女，逍遙需悟性與奇遇）"
: !game.learned.includes("foundation")
? `🎯 目前目標：回師門找${sect.npcs.teacher}學${foundationSkill(sect).name}`
: `🎯 目前目標：回師門接門派任務賺貢獻，或練功精進武學（${sect.name}「${RANKS[rankIdx]?.name}」）`;
const potionRemainSec = Math.max(0, Math.ceil((game.potionReadyAt - nowMs) / 1000));
const busyRemainSec = busy ? Math.max(0, Math.ceil((busy.endsAt - nowMs) / 1000)) : 0;
const quickFood = ["meat", "bun"].find((id) => (game.inventory[id] ?? 0) > 0);
const quickDrink = ["tea", "water"].find((id) => (game.inventory[id] ?? 0) > 0);

return (
<OneScreen maxWidth="48rem" className="bg-[var(--bg)] text-[var(--text)]">
{/* 狀態列：只留氣血與內力，把版面讓給對話框 */}
<header className="border-b border-[var(--border)] px-3 pb-2 pt-2.5">
<div className="flex items-center gap-x-3">
<span className="min-w-0 truncate text-base font-bold text-[var(--accent)]">{game.name}</span>
<span className="hidden truncate text-xs text-[var(--dim)] sm:inline">{sect ? `${sect.name}「${RANKS[rankIdx]?.name}」` : "無門無派"}</span>
<span className="shrink-0 text-[11px] text-[var(--dim)]">{saveState === "saving" ? "存檔中…" : saveState === "saved" ? "已存檔" : ""}</span>
<button type="button" onClick={() => setShowCmd((v) => !v)} aria-expanded={showCmd} className="ml-auto shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]">
⌨ 指令{showCmd ? " ▲" : " ▼"}
</button>
<button type="button" onClick={() => setShowManual(true)} className="shrink-0 rounded-[var(--radius)] border border-[var(--amber)] px-2 py-1 text-xs font-bold text-[var(--amber)]">
📖 江湖手冊
</button>
<DownloadSourceButton short className="px-2 py-1 text-xs" />
</div>
<div className="mt-1.5 grid grid-cols-2 gap-3 text-xs">
<Bar label={`氣血 ${game.hp}/${maxHp}`} pct={(game.hp / maxHp) * 100} color="var(--red)" />
<Bar label={`內力 ${game.mp}/${maxMp}`} pct={(game.mp / maxMp) * 100} color="var(--cyan)" />
</div>
<div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
<p className="min-w-[170px] flex-1 text-xs leading-5 text-[var(--cyan)]">{objectiveLine}</p>
{targetRoomId && targetRoomId !== game.roomId && !game.activeCave && !fighting && (
<button type="button" onClick={() => startAutoPath(targetRoomId)} className="shrink-0 rounded border border-[var(--cyan)] px-2 py-0.5 text-xs font-bold text-[var(--cyan)]">
🧭 前往{roomNameOf(targetRoomId)}
</button>
)}
{game.statuses.map((st) => (
<span key={st.type} className="shrink-0 rounded border border-[var(--red)] px-2 py-0.5 text-xs font-bold text-[var(--red)]">
{st.type === "poison" ? "☠ 中毒" : st.type === "bleed" ? "🩸 流血" : st.type === "internal" ? "💔 內傷" : "🧊 麻痺點穴"}
</span>
))}
{hasStatus(game.statuses, "poison") && (game.inventory.antidote ?? 0) > 0 && (
<button type="button" onClick={() => useItem("antidote")} className="shrink-0 rounded border border-[#3fb950] px-2 py-0.5 text-xs font-bold text-[#3fb950]">服解毒丹（{game.inventory.antidote}）</button>
)}
{hasStatus(game.statuses, "bleed") && (game.inventory.hemostat ?? 0) > 0 && (
<button type="button" onClick={() => useItem("hemostat")} className="shrink-0 rounded border border-[#3fb950] px-2 py-0.5 text-xs font-bold text-[#3fb950]">用止血散（{game.inventory.hemostat}）</button>
)}
{game.satiety <= 35 && (quickFood ? (
<button type="button" onClick={() => useItem(quickFood)} className="shrink-0 rounded border border-[var(--amber)] px-2 py-0.5 text-xs font-bold text-[var(--amber)]">🍞 吃{ITEMS[quickFood]?.name}（飽食{Math.round(game.satiety)}）</button>
) : (
<span className="shrink-0 text-xs text-[var(--amber)]">餓了（飽食{Math.round(game.satiety)}），背包沒吃的</span>
))}
{game.thirst <= 35 && (quickDrink ? (
<button type="button" onClick={() => useItem(quickDrink)} className="shrink-0 rounded border border-[#58a6ff] px-2 py-0.5 text-xs font-bold text-[#58a6ff]">💧 喝{ITEMS[quickDrink]?.name}（口渴{Math.round(game.thirst)}）</button>
) : (
<span className="shrink-0 text-xs text-[#58a6ff]">渴了（口渴{Math.round(game.thirst)}），背包沒水</span>
))}
{autoPath && (
<button type="button" onClick={() => { setAutoPath(null); pushLog("你停下腳步，取消趕路。", "sys"); }} className="shrink-0 rounded border border-[var(--cyan)] px-2 py-0.5 text-xs font-bold text-[var(--cyan)]">🧭 趕路中→{autoPath.destName}（剩{autoPath.dirs.length}步）取消</button>
)}
{training && (
<button type="button" onClick={() => { setTraining(null); pushLog(`你收勢停練「${training.name}」。`, "sys"); }} className="shrink-0 rounded border border-[var(--accent)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">🥋 自行修煉{training.name}中…停練</button>
)}
{busy && <span className="shrink-0 text-xs text-[var(--dim)]">⏳ {busy.label}中…約{busyRemainSec}秒</span>}
{fightFoe && <span className="shrink-0 text-xs font-bold text-[var(--red)]">⚔ {foeConditionText(fightFoe)}{fightFoe.statuses.length ? `（${fightFoe.statuses.map((st) => STATUS_LABEL[st.type]).join("、")}）` : ""}{fightFoe.disarmed ? "（已拆兵器）" : ""}</span>}
</div>
</header>

{/* 江湖文字捲軸：放大如小說，往上捲暫停自動捲動 */}
<OneScreen.Fill className="relative px-3 py-2">
<div
ref={logBoxRef}
onScroll={onLogScroll}
className="log-scroll h-full overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-black/50 px-3.5 py-2.5"
aria-live="polite"
aria-label="江湖訊息"
>
{log.map((l) => (
<p key={l.id} className={`whitespace-pre-wrap ${l.kind === "note" ? "text-xs leading-5" : l.kind === "room" ? "mt-2 text-base font-bold leading-7" : "text-base leading-7"} ${l.segments ? "" : LOG_COLOR[l.kind]}`}>
{l.segments
? l.segments.map((seg, i) => (
<span key={i} className={LOG_COLOR[seg.kind]}>{i > 0 ? " " : ""}{seg.text}</span>
))
: l.text}
</p>
))}
<p className="text-[var(--accent)]">&gt; <span className="caret-blink">▌</span></p>
</div>
{!logPinned && (
<button type="button" onClick={scrollLogToBottom} className="absolute bottom-4 right-5 rounded-full border border-[var(--accent)] bg-[var(--surface)] px-3 py-1.5 text-xs font-bold text-[var(--accent)] shadow">
↓ 回到底部
</button>
)}
</OneScreen.Fill>

{/* 指令列（可收合） */}
{showCmd && (
<form className="flex gap-2 px-3 pb-2" onSubmit={(e) => { e.preventDefault(); runCmd(); }}>
<input aria-label="輸入指令" value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="輸入指令：n 北 / kill 攻擊 / dazuo 打坐 / help" className="min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 text-sm text-[var(--text)] placeholder:text-[var(--dim)]" />
<button type="submit" className="shrink-0 rounded-[var(--radius)] border border-[var(--accent)] px-4 text-sm font-bold text-[var(--accent)]">送出</button>
</form>
)}

{/* 下方操作面板 */}
<section className="max-h-[36dvh] overflow-y-auto border-t border-[var(--border)] px-3 pb-3 pt-2">
{tab === "jianghu" && (
<div>
<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
<h2 className="text-base font-bold text-[var(--cyan)]">{game.activeCave ? `${caveName(game.activeCave)} · ${game.activeCave.theme}（${room.name}附近）` : room.name}</h2>
<span className="text-xs text-[var(--dim)]">
{game.activeCave
? `兇險程度：${dangerLabel(Math.round(game.activeCave.baseLilian * CAVE_RARITY[game.activeCave.rarity].foeMult))}`
: `出口：${(Object.keys(room.exits) as Dir[]).map((d) => DIR_LABEL[d]).join(" ")}${roomDangerLilian(room.id) > 0 ? ` · 兇險程度：${dangerLabel(roomDangerLilian(room.id))}` : " · 平安"}`}
</span>
{!game.activeCave && (
<button type="button" onClick={() => setShowWorldMap(true)} className="ml-auto rounded-[var(--radius)] border border-[var(--cyan)] px-3 py-1.5 text-sm font-bold text-[var(--cyan)]">
🗺 世界地圖
</button>
)}
</div>

{game.pendingDiscovery && !game.activeCave && (
<div className="mt-2 rounded-[var(--radius)] border border-[var(--amber)] bg-[var(--surface)] px-3 py-2">
<p className="text-sm font-bold text-[var(--amber)]">發現{caveName(game.pendingDiscovery)} · {game.pendingDiscovery.theme}！</p>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
洞內兇險程度約為「{dangerLabel(Math.round(game.pendingDiscovery.baseLilian * CAVE_RARITY[game.pendingDiscovery.rarity].foeMult))}」，{relativeDangerText(lilianOf(game), Math.round(game.pendingDiscovery.baseLilian * CAVE_RARITY[game.pendingDiscovery.rarity].foeMult))}裡頭可能有寶箱，也可能盤踞著怪物。要進去探一探嗎？
</p>
<div className="mt-1.5 flex flex-wrap gap-2">
<button type="button" onClick={enterCave} disabled={fighting} className="rounded border border-[var(--amber)] px-3 py-1.5 text-sm font-bold text-[var(--amber)] disabled:opacity-40">
進入{game.pendingDiscovery.kind} →
</button>
<button type="button" onClick={declineDiscovery} className="rounded border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">
不理會，繼續趕路
</button>
</div>
</div>
)}
{game.pendingChoice && (
<div className="mt-2 rounded-[var(--radius)] border border-[var(--cyan)] bg-[var(--surface)] px-3 py-2">
<p className="text-sm font-bold text-[var(--cyan)]">{game.pendingChoice.title}</p>
<p className="mt-0.5 text-sm leading-6 text-[var(--dim)]">{game.pendingChoice.text}</p>
<div className="mt-1.5 flex flex-wrap gap-2">
{game.pendingChoice.options.map((o) => (
<button key={o.id} type="button" onClick={() => resolveChoice(o.id)} className="rounded border border-[var(--cyan)] px-3 py-1.5 text-sm font-bold text-[var(--cyan)]">{o.label}</button>
))}
</div>
</div>
)}
{(curStory || availableStories.length > 0 || (game.story?.done ?? []).length > 0) && !game.activeCave && (
<div className="mt-2 rounded-[var(--radius)] border border-[var(--amber)] bg-[var(--surface)] px-3 py-2">
<h3 className="text-sm font-bold text-[var(--amber)]">📖 江湖劇情</h3>
{curStory ? (
<>
<p className="mt-0.5 text-sm leading-6">
進行中：「{curStory.def.title}」（{curStory.def.region}）第 {curStory.index + 1}/{curStory.def.stages.length} 段——{curStory.stage.objective}
{curStory.stage.kind === "hunt" ? `（進度 ${game.story?.progress ?? 0}/${curStory.stage.need ?? 1}）` : ""}
{curStory.stage.kind === "collect" && curStory.stage.item ? `（${ITEMS[curStory.stage.item]?.name} ${game.inventory[curStory.stage.item] ?? 0}/${curStory.stage.need ?? 1}）` : ""}
</p>
<p className="text-xs leading-5 text-[var(--dim)]">目標地點：{roomNameOf(storyTargetRoom(game) ?? curStory.def.giverRoom)}（小地圖與世界地圖有🎯標記，主畫面目標列可按「前往」）。</p>
<div className="mt-1.5 flex flex-wrap gap-2">
{curStory.stage.kind !== "hunt" && curStory.stage.kind !== "goto" && (
<button type="button" onClick={actStory} disabled={fighting} className="rounded border border-[var(--amber)] px-3 py-1.5 text-sm font-bold text-[var(--amber)] disabled:opacity-40">
{curStory.stage.kind === "choice" ? "面對抉擇" : curStory.stage.kind === "collect" ? "交付物品推進劇情" : "交談推進劇情"}
</button>
)}
{storyTargetRoom(game) && storyTargetRoom(game) !== room.id && (
<button type="button" onClick={() => startAutoPath(storyTargetRoom(game) as string)} disabled={fighting} className="rounded border border-[var(--cyan)] px-3 py-1.5 text-sm font-bold text-[var(--cyan)] disabled:opacity-40">
🧭 前往{roomNameOf(storyTargetRoom(game) ?? "")}
</button>
)}
<button type="button" onClick={abandonStory} className="rounded border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">暫放此劇情</button>
</div>
</>
) : availableStories.map((d) => (
<div key={d.id} className="mt-1 flex flex-wrap items-center gap-2">
<span className="text-sm">「{d.title}」（{d.region}）——{d.giver}似乎有事相託。</span>
<button type="button" aria-label={`接劇情${d.title}`} onClick={() => acceptStory(d)} disabled={fighting} className="rounded border border-[var(--amber)] px-3 py-1.5 text-sm font-bold text-[var(--amber)] disabled:opacity-40">接劇情「{d.title}」</button>
</div>
))}
{(game.story?.done ?? []).length > 0 && (
<p className="mt-1 text-xs text-[var(--dim)]">已完成劇情：{(game.story?.done ?? []).map((id) => storyOf(id)?.title ?? id).join("、")}（{game.story?.done.length}/{STORIES.length}）</p>
)}
</div>
)}
{game.activeCave && (
<div className="mt-2 flex flex-wrap gap-2">
{game.activeCave.foesLeft <= 0 && !game.activeCave.chestOpened && (
game.activeCave.chestLocked ? (
<>
<button type="button" onClick={() => openChest("lockpick")} className="rounded border border-[var(--amber)] px-3 py-1.5 text-sm font-bold text-[var(--amber)]">
🔓 以開鎖技能撬開寶箱{game.learned.includes("lockpick") ? `（開鎖 ${game.skillLevels.lockpick ?? 1} 級）` : "（尚未學開鎖）"}
</button>
<button type="button" onClick={() => openChest("inner")} className="rounded border border-[var(--cyan)] px-3 py-1.5 text-sm font-bold text-[var(--cyan)]">
💥 以內力震開寶箱（內力上限 {maxMp}）
</button>
</>
) : (
<button type="button" onClick={() => openChest("inner")} className="rounded border border-[var(--amber)] px-3 py-1.5 text-sm font-bold text-[var(--amber)]">
🎁 開啟寶箱
</button>
)
)}
<button type="button" onClick={leaveCave} disabled={fighting} className="rounded border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-40">
離開{game.activeCave.kind}
</button>
</div>
)}

{foes.length > 0 && (
<div className="mt-2 flex flex-wrap gap-2">
{foes.map((f) => (
<button
key={f.uid}
type="button"
disabled={fighting}
onClick={() => startFight(f.uid)}
className="rounded-[var(--radius)] border border-[var(--red)] px-3 py-1.5 text-sm text-[var(--red)] disabled:opacity-40"
>
⚔ 攻擊{f.name}{f.tier === "boss" ? "【Boss】" : f.tier === "elite" ? "【精英】" : ""}（{foeConditionText(f)}{f.statuses.length ? ` · ${f.statuses.map((st) => STATUS_LABEL[st.type]).join("、")}` : ""}{f.disarmed ? " · 已被拆卸兵器" : f.weapon ? ` · 持${f.weapon}` : ""}）
</button>
))}
{fighting && (
<button
type="button"
onClick={flee}
className="rounded-[var(--radius)] border border-[var(--amber)] px-3 py-1.5 text-sm font-bold text-[var(--amber)]"
>
逃跑
</button>
)}
</div>
)}
{fighting && foes.length === 0 && (
<button type="button" onClick={flee} className="mt-2 rounded-[var(--radius)] border border-[var(--amber)] px-3 py-1.5 text-sm text-[var(--amber)]">
逃跑
</button>
)}

{!game.activeCave && (
<MiniMap
game={game}
room={room}
targetRoomId={targetRoomId}
onMove={move}
onClearMarker={() => { update((p) => ({ ...p, mapMarker: null })); pushLog("你抹去了地圖上的標示。", "sys"); }}
onOpenWorldMap={() => setShowWorldMap(true)}
/>
)}
<div className="mt-3 flex items-start gap-3">
{/* 房間動作（左） */}
<div className="flex min-w-0 flex-1 flex-wrap content-start gap-2">
{!game.activeCave && JOBS[room.id] && (
<ActionBtn disabled={fighting || busy !== null} label={busy ? `${busy.label}中…約${busyRemainSec}秒` : `打工：${JOBS[room.id]?.name}（工錢 ${JOBS[room.id]?.wage[0]}~${JOBS[room.id]?.wage[1]} 兩，約3秒）`} onClick={doJob} />
)}
{!game.activeCave && SHOPS[room.id] && (
<>
<button type="button" aria-expanded={shopMode === "buy"} onClick={() => setShopMode(shopMode === "buy" ? null : "buy")} className="rounded-[var(--radius)] border border-[var(--amber)] px-3 py-1.5 text-sm font-bold text-[var(--amber)]">
🛒 向{MERCHANT_NAME[room.id] ?? "商人"}買東西{shopMode === "buy" ? " ▲" : " ▼"}
</button>
<button type="button" aria-expanded={shopMode === "sell"} onClick={() => setShopMode(shopMode === "sell" ? null : "sell")} className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1.5 text-sm font-bold text-[var(--accent)]">
💰 賣東西給商人{shopMode === "sell" ? " ▲" : " ▼"}
</button>
{shopMode === "buy" && (SHOPS[room.id] ?? []).map((id) => {
if (id === "potion")
return <ActionBtn key={id} disabled={fighting || busy !== null} label={`買金創藥（${POTION_PRICE}兩）`} onClick={() => buyItem(id)} />;
const gear = SHOP_GEAR.find((e) => e.id === id);
if (gear)
return (
<ActionBtn
key={id}
disabled={fighting || busy !== null}
label={`買${gear.name}（${GEAR_SLOT_LABEL[gear.slot]} ${gear.atk > 0 ? `攻擊+${gear.atk}` : gear.def > 0 ? `防禦+${gear.def}` : gearBonusText(gear.bonus)} · ${gear.cost}兩）`}
onClick={() => buyItem(id)}
/>
);
const item = ITEMS[id];
if (!item) return null;
return (
<ActionBtn
key={id}
disabled={fighting || busy !== null}
label={`買${item.name}（${item.price}兩${(game.inventory[id] ?? 0) > 0 ? ` · 背包有 ${game.inventory[id]}` : ""}）`}
onClick={() => buyItem(id)}
/>
);
})}
{shopMode === "sell" && (
<>
<ActionBtn disabled={fighting} label="賣出全部材料" onClick={sellAllMaterials} />
{Object.entries(game.inventory).filter(([id, n]) => n > 0 && sellPriceOfItem(id) > 0).map(([id, n]) => (
<ActionBtn key={id} disabled={fighting} label={`賣${ITEMS[id]?.name} x${n}（每件 ${sellPriceOfItem(id)} 兩）`} onClick={() => sellItem(id)} />
))}
{game.gearBag.filter((inst) => !isEquipped(game, inst)).map((inst) => (
<ActionBtn key={inst.uid} disabled={fighting} label={`賣【${QUALITY_LABEL[inst.quality]}】${inst.name}（${inst.sellPrice}兩）`} onClick={() => sellGear(inst)} />
))}
{Object.entries(game.inventory).every(([id, n]) => n <= 0 || sellPriceOfItem(id) <= 0) && game.gearBag.every((inst) => isEquipped(game, inst)) && (
<span className="self-center text-xs text-[var(--dim)]">背包裡沒有可賣的東西（穿戴中的裝備先脫下）。</span>
)}
</>
)}
</>
)}
{room.id === "wuguan" && !game.activeCave && FIST_SKILLS.filter((sk) => !game.learned.includes(sk.id)).map((sk) => (
<ActionBtn
key={sk.id}
disabled={fighting} label={`向教頭學${sk.name}（銀兩${FIST_LEARN_COST[sk.id]?.silver}，基本拳腳需${sk.foundationReq}級）`}
onClick={() => learnFistSkill(sk)}
/>
))}
{room.id === "westlane" && !game.activeCave && !game.learned.includes("lockpick") && (
<ActionBtn disabled={fighting} label={`向老乞丐學開鎖（銀兩${LOCKPICK_LEARN_COST.silver}）`} onClick={learnLockpick} />
)}
{!game.activeCave && COMMON_EXTRA_SKILLS.filter((sk) => !game.learned.includes(sk.id) && COMMON_EXTRA_LEARN[sk.id]?.roomId === room.id).map((sk) => (
<ActionBtn
key={sk.id}
disabled={fighting}
label={`向${COMMON_EXTRA_LEARN[sk.id]?.teacher}學${sk.name}（銀兩${COMMON_EXTRA_LEARN[sk.id]?.silver}，基本拳腳需${sk.foundationReq}級）`}
onClick={() => learnCommonExtra(sk)}
/>
))}
{!game.activeCave && CRAFT_SKILLS.map((sk) => {
const skillId = sk.id as CraftSkillId;
const learned = game.learned.includes(skillId);
const stage = game.craftStage[skillId] ?? 0;
const nextStage = learned ? stage + 1 : 0;
const master = CRAFT_MASTERS[skillId][nextStage];
if (!master || master.roomId !== room.id) return null;
const lv = game.skillLevels[skillId] ?? 1;
return (
<ActionBtn
key={sk.id}
disabled={fighting}
label={learned
? `請${master.name}指點${sk.name}（${lv}級瓶頸 ${CRAFT_CAPS[stage]}，銀兩${master.cost}）`
: `向${master.name}拜師學${sk.name}（銀兩${master.cost}）`}
onClick={() => learnCraft(skillId)}
/>
);
})}
{room.rest && !game.activeCave && (
<ActionBtn label="住店休息（5兩）" onClick={() => roomAction("rest")} />
)}
{room.id === "inn" && !game.activeCave && (
<>
<ActionBtn
label={game.questStage === 2? "交付剿匪任務領賞": game.questStage === 1? `剿匪任務 ${game.questProgress}/${4 + game.questRound}`: "接剿匪任務"}
onClick={() => roomAction("quest")}
/>
</>
)}
{!game.activeCave && ["bamboo", "deep_valley", "siguoya", "riverbank", "forest", "xueshan_foot", "snow_edge", "oasis", "tang_bamboo", "yaotian", "gumu_pine", "emei_back", "lakeshore", "zhongnan_forest"].includes(room.id) && (
<ActionBtn disabled={fighting || busy !== null} label={busy ? `${busy.label}中…約${busyRemainSec}秒` : room.id === "siguoya" ? "採崖上靈藥（約2.5秒）" : room.id === "xueshan_foot" || room.id === "snow_edge" ? "採雪蓮與草藥（約2.5秒）" : room.id === "oasis" ? "採沙棘與草藥（約2.5秒）" : room.id === "gumu_pine" ? "採玉蜂蜜與草藥（約2.5秒）" : "採草藥（約2.5秒）"} onClick={() => roomAction("herb")} />
)}
{room.npcs.length > 0 && !game.activeCave && <ActionBtn label="打聽消息" onClick={() => roomAction("talk")} />}
{room.id === "academy" && !game.activeCave && (
<>
{!game.literacyEnrolled && (
<ActionBtn label="花20兩向夫子啟蒙學讀書識字" onClick={enrollLiteracy} />
)}
<ActionBtn
label={studying ? "放下書卷" : `讀書練習（讀書識字${game.skillLevels.literacy ?? 1}級）`}
onClick={toggleStudy}
/>
<ActionBtn label="請夫子授課（20兩）" onClick={lectureLiteracy} />
<button
type="button"
onClick={() => setTab("bag")}
className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1.5 text-sm text-[var(--accent)]"
>
到背包研讀秘笈 →
</button>
</>
)}
{room.id === "wuguan" && !game.activeCave && (
<button
type="button"
onClick={() => pushLog("教頭指著牆上的方位圖：「十大門派——少林在西、武當在北、華山在東、峨嵋在東南、丐幫分舵在西南；雪山派在西北雪山、明教在極西荒漠、古墓派在南邊終南山、唐門在東南蜀地、逍遙派在東北擂鼓山。少林只收男弟子、峨嵋與古墓只收女弟子，逍遙派還要悟性與奇遇。想拜師學藝，自己走到門派山門找接引弟子申請。」", "talk")}
className="rounded-[var(--radius)] border border-[var(--accent)] px-3 py-1.5 text-sm text-[var(--accent)]"
>
打聽十大門派方位
</button>
)}
{hallSect && !game.sect && (
<>
<ActionBtn label={`申請拜入${hallSect.name}（外門弟子）`} onClick={() => joinSect(hallSect)} />
<span className="self-center text-xs text-[var(--dim)]">
{sectGenderLockText(hallSect.id)}
{hallSect.id === "xiaoyao" && !(game.sectHistory ?? []).includes("xiaoyao") ? `逍遙派入門需悟性 16（你目前 ${game.attrs.wit}${game.attrs.wit >= 16 ? "，已達標" : `，還差 ${16 - game.attrs.wit}`}）並解開珍瓏棋局奇遇（${game.story?.flags.xiaoyao_clue ? "已解開" : "尚未解開，先到洛水渡口找擺棋老人接劇情「珍瓏棋局」"}）。` : ""}
{(game.sectHistory ?? []).includes(hallSect.id) ? "你曾是本派弟子，重新加入貢獻從零開始，所學武功都還在。" : ""}
</span>
</>
)}
{hallSect && game.sect && game.sect !== hallSect.id && (
<span className="self-center text-xs text-[var(--dim)]">
你是{sect?.name}弟子；想改投{hallSect.name}，先回師門辭行退出（貢獻歸零、武功保留，可再加入原門派）。
</span>
)}
</div>
{/* 移動羅盤（右手邊，洞穴內隱藏） */}
{!game.activeCave && (
<div className="grid shrink-0 grid-cols-3 gap-1" aria-label="移動方向">
<span />
<DirBtn dir="north" room={room} onMove={move} />
<span />
<DirBtn dir="west" room={room} onMove={move} />
<span className="flex items-center justify-center text-xs text-[var(--dim)]">移動</span>
<DirBtn dir="east" room={room} onMove={move} />
<span />
<DirBtn dir="south" room={room} onMove={move} />
<span />
</div>
)}
</div>
{atOwnHall && sect && (
<div className="mt-3 border-t border-[var(--border)] pt-3">
<h3 className="text-base font-bold text-[var(--accent)]">
{sect.name}師門 · {RANKS[rankIdx]?.name}
<span className="ml-2 text-xs font-normal text-[var(--dim)]">
可用貢獻 {game.sectContribution} · 累計 {game.sectContributionTotal}
{rankIdx < RANKS.length - 1 ? ` · 距「${RANKS[rankIdx + 1]?.name}」還差 ${(RANKS[rankIdx + 1]?.need ?? 0) - game.sectContributionTotal}` : ""}
</span>
</h3>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
師門眾人都在這裡：找{sect.npcs.steward}接任務、找師長學藝、找{sect.npcs.librarian}兌換。任務與功法依你的階級提供。
</p>

<h4 className="mt-3 text-sm font-bold text-[var(--cyan)]">找{sect.npcs.steward}接門派任務</h4>
{curMission && game.sectMission ? (
<div className="mt-1.5 rounded-[var(--radius)] border border-[var(--cyan)] bg-[var(--surface)] px-3 py-2">
<p className="text-sm font-bold">
進行中：「{curMission.name}」 {game.sectMission.progress}/{curMission.need}
{game.sectMission.progress >= curMission.need ? "（目標達成，向執事回報）" : ""}
</p>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
目標：{objectiveText(curMission)}。獎勵：貢獻 {curMission.contribution}、銀兩 {curMission.silver + Math.round(curMission.exp / 5)}。
</p>
<div className="mt-1.5 flex flex-wrap gap-2">
{curMission.kind === "duty" && game.sectMission.progress < curMission.need && (
<button type="button" disabled={fighting || busy !== null} onClick={doDuty} className="rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)] disabled:opacity-40">
{busy ? `${busy.label}中…約${busyRemainSec}秒` : "執行門派勤務"}
</button>
)}
<button type="button" onClick={reportMission} className="rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]">
向{sect.npcs.steward}回報領貢獻
</button>
<button type="button" onClick={abandonMission} className="rounded border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--dim)]">
放棄任務
</button>
</div>
</div>
) : (
<ul className="mt-1.5 space-y-1.5">
{MISSIONS.filter((m) => m.rank === rankIdx).map((m) => (
<li key={m.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<div className="flex flex-wrap items-baseline gap-x-2">
<span className="text-sm font-bold">{m.name}</span>
<span className="text-xs text-[var(--amber)]">貢獻 +{m.contribution}</span>
<span className="text-xs text-[var(--dim)]">銀兩 {m.silver + Math.round(m.exp / 5)}</span>
</div>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{m.desc}目標：{objectiveText(m)}。</p>
<button
type="button"
aria-label={`接門派任務${m.name}`}
onClick={() => acceptMission(m)}
className="mt-1 rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]"
>
向{sect.npcs.steward}接任務
</button>
</li>
))}
</ul>
)}

<h4 className="mt-4 text-sm font-bold text-[var(--cyan)]">找師長學藝</h4>
<ul className="mt-1.5 space-y-1.5">
{!game.learned.includes("foundation") && (
<li className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<span className="text-sm font-bold">{foundationSkill(sect).name}（基礎武功）</span>
<span className="ml-2 text-xs text-[var(--dim)]">找{sect.npcs.teacher}免費學習，學更高階武功的根基</span>
<button type="button" onClick={learnFoundation} className="ml-2 rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]">
向{sect.npcs.teacher}學習
</button>
</li>
)}
{[...sect.skills, ...qinggongOf(sect)]
.filter((sk) => !game.learned.includes(sk.id))
.map((sk) => {
const isQg = sk.id.startsWith("qg");
const gateLv = isQg ? (game.skillLevels.footwork ?? 1) : (game.skillLevels.foundation ?? 1);
const teacher = sk.tier === 1 ? sect.npcs.elder : sect.master;
return (
<li key={sk.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<div className="flex flex-wrap items-baseline gap-x-2">
<span className={`text-sm font-bold ${sk.kind === "ult" ? "text-[var(--amber)]" : ""}`}>
{sk.name}（{isQg ? (sk.tier === 3 ? "絕頂輕功" : sk.tier === 1 ? "入門輕功" : "進階輕功") : sk.tier === 1 ? "入門" : sk.tier === 2 ? "進階" : "鎮派武功"}）
</span>
<span className="text-xs text-[var(--dim)]">
{sk.kind === "attack" || sk.kind === "ult" ? `威力 x${sk.power} · ${parryLabel(sk)} · ${WEAPON_TYPE_LABEL[skillWeaponType(sect, sk)]}類（須裝備${WEAPON_TYPE_LABEL[skillWeaponType(sect, sk)]}） · ` : ""}
需{isQg ? "基礎身法" : foundationSkill(sect).name} {sk.foundationReq} 級（目前 {gateLv} 級）· 貢獻 {MASTER_CONTRIBUTION[sk.tier - 1]}＋銀兩 {sk.learnCost} · {skillAttrsText(sk)}
</span>
</div>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{sk.desc}</p>
{(SKILL_RANK_REQ[sk.tier - 1] ?? 0) > rankIdx && (
<p className="mt-0.5 text-xs leading-5 text-[var(--amber)]">🔒 需階級達「{RANKS[SKILL_RANK_REQ[sk.tier - 1] ?? 0]?.name}」才能學，你目前是「{RANKS[rankIdx]?.name}」（累計貢獻 {game.sectContributionTotal}／{RANKS[SKILL_RANK_REQ[sk.tier - 1] ?? 0]?.need}，還差 {(RANKS[SKILL_RANK_REQ[sk.tier - 1] ?? 0]?.need ?? 0) - game.sectContributionTotal}）。藏經閣亦依此分層開放。</p>
)}
{prereqText(game, sect, enrichSkill(sk)) && (
<p className="mt-0.5 text-xs leading-5 text-[var(--cyan)]">{prereqText(game, sect, enrichSkill(sk))}</p>
)}
<div className="mt-1 flex flex-wrap gap-2">
<button
type="button"
aria-label={`向${teacher}學${sk.name}`}
onClick={() => learnFromMaster(sk)}
className="rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]"
>
向{teacher}學習
</button>
{(game.manuals[sk.id] ?? 0) > 0 ? (
<button
type="button"
aria-label={`研讀${sk.name}秘笈`}
onClick={() => studyManual(sk)}
className="rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]"
>
研讀秘笈（持有 {game.manuals[sk.id]} 本）
</button>
) : (
<button
type="button"
aria-label={`兌換${sk.name}秘笈`}
onClick={() => exchangeManual(sk)}
className="rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]"
>
向{sect.npcs.librarian}兌換秘笈（貢獻 {MANUAL_CONTRIBUTION[sk.tier - 1]}）
</button>
)}
</div>
</li>
);
})}
{game.learned.includes("foundation") &&
[...sect.skills, ...qinggongOf(sect)].every((sk) => game.learned.includes(sk.id)) && (
<li className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-3 py-2 text-sm text-[var(--dim)]">
本派功法你已全數學會，師長無新功法可教——去藏經閣看看高階典籍，或退出門派學遍各家。
</li>
)}
</ul>

<h4 className="mt-4 text-sm font-bold text-[var(--cyan)]">找{sect.npcs.librarian}兌換（可用貢獻 {game.sectContribution}）</h4>
<ul className="mt-1.5 space-y-1.5">
{innersOf(sect).map((inner) => {
const learnedInner = game.learned.includes(inner.id);
const rankReq = INNER_RANK_REQS[inner.tier - 1] ?? 2;
return (
<li key={inner.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<div className="flex flex-wrap items-baseline gap-x-2">
<span className="text-sm font-bold">{inner.name}（內功心法）</span>
<span className="text-xs text-[var(--dim)]">
{learnedInner ? `已修習 ${game.skillLevels[inner.id] ?? 1} 級` : `需階級「${RANKS[rankReq]?.name}」· 貢獻 ${INNER_COSTS[inner.tier - 1]} · 由${sect.master}傳授`} · {skillAttrsText(inner)}
</span>
</div>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{inner.desc}特色：{innerEffectsText(inner.innerEffects)}。</p>
{!learnedInner && prereqText(game, sect, enrichSkill(inner)) && (
<p className="mt-0.5 text-xs leading-5 text-[var(--cyan)]">{prereqText(game, sect, enrichSkill(inner))}</p>
)}
{!learnedInner && (
<button type="button" aria-label={`修習${inner.name}`} onClick={() => learnInner(inner)} className="mt-1 rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]">
修習{inner.name}
</button>
)}
</li>
);
})}
{EQUIPMENT.filter((eq) => !game.gearBag.some((x) => x.baseId === eq.id) && eq.rank <= rankIdx).map((eq) => (
<li key={eq.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<span className="text-sm font-bold">{eq.name}</span>
<span className="ml-2 text-xs text-[var(--dim)]">
{GEAR_SLOT_LABEL[eq.slot]} · {eq.atk > 0 ? `攻擊+${eq.atk} ` : ""}{eq.def > 0 ? `防禦+${eq.def} ` : ""}{gearBonusText(eq.bonus)} · {eq.desc} 貢獻 {eq.cost}
</span>
<button
type="button"
aria-label={`兌換${eq.name}`}
onClick={() => exchangeEquipment(eq)}
className="ml-2 rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]"
>
兌換
</button>
</li>
))}
<li className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<span className="text-sm font-bold">金創藥</span>
<span className="ml-2 text-xs text-[var(--dim)]">貢獻 10，可重複兌換</span>
<button type="button" disabled={fighting} onClick={() => exchangeConsumable()} className="ml-2 rounded border border-[var(--border)] px-2.5 py-1 text-xs disabled:opacity-40">
兌換金創藥
</button>
</li>
</ul>

<h4 className="mt-4 text-sm font-bold text-[var(--red)]">向{sect.master}辭行（退出{sect.name}）</h4>
{confirmLeave ? (
<div className="mt-1.5 rounded-[var(--radius)] border border-[var(--red)] bg-[var(--surface)] px-3 py-2.5 text-sm leading-6">
<p>
確定要退出{sect.name}嗎？後果：門派貢獻與累計貢獻<b>清除歸零</b>、階級重置為無門無派，門派特長與屬性加成消失；<b>所學武功、殺招、秘笈與裝備全部保留</b>。日後可以重新加入{sect.name}（貢獻從零開始，隱藏功法不會回不來），也可以改投其他門派。
</p>
<div className="mt-2 flex flex-wrap gap-2">
<button type="button" onClick={() => { setConfirmLeave(false); leaveSect(); }} className="rounded border border-[var(--red)] px-3 py-1.5 text-sm font-bold text-[var(--red)]">
確定退出{sect.name}
</button>
<button type="button" onClick={() => setConfirmLeave(false)} className="rounded border border-[var(--border)] px-3 py-1.5 text-sm">
再想想
</button>
</div>
</div>
) : (
<button type="button" onClick={() => setConfirmLeave(true)} className="mt-1.5 rounded border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--dim)]">
退出{sect.name}（貢獻歸零、武功保留，可再加入）
</button>
)}
</div>
)}
{librarySect && !game.activeCave && (
<div className="mt-3 border-t border-[var(--border)] pt-3">
<h3 className="text-base font-bold text-[var(--accent)]">{librarySect.name}藏經閣</h3>
{!atOwnLibrary || !sect ? (
<p className="mt-1 text-sm leading-6 text-[var(--dim)]">
{librarySect.npcs.librarian}攔住你：「藏經閣只對{librarySect.name}弟子開放，依階級分層閱覽：入門功法需內門弟子、進階需精英弟子、鎮派與高階典籍需核心弟子。{game.sect ? `你目前是${sect?.name}弟子` : "你尚未拜入門派"}，想閱覽本閣典籍，先到{librarySect.hallName}申請拜入{librarySect.name}（{sectGenderLockText(librarySect.id)}{librarySect.id === "xiaoyao" ? "，另需悟性 16 與珍瓏棋局奇遇" : ""}），從外門弟子做起，晉升階級後再來。」
</p>
) : (
<>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
{sect.npcs.librarian}在此守閣。你目前是「{RANKS[rankIdx]?.name}」（累計貢獻 {game.sectContributionTotal}，可用 {game.sectContribution}）。閣分三層：階級越高，能閱覽的功法與生活典籍越強；未達階級的條目會標明還差多少，不會空白。
</p>
<h4 className="mt-3 text-sm font-bold text-[var(--cyan)]">功法秘笈（依階級分層）</h4>
<ul className="mt-1.5 space-y-1.5">
{[...sect.skills, ...qinggongOf(sect)].map((sk) => {
const needRank = SKILL_RANK_REQ[sk.tier - 1] ?? 0;
const locked = rankIdx < needRank;
const learnedSk = game.learned.includes(sk.id);
return (
<li key={sk.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<span className="text-sm font-bold">{sk.name}</span>
<span className="ml-2 text-xs text-[var(--dim)]">
{sk.tier === 1 ? "一層·入門" : sk.tier === 2 ? "二層·進階" : "三層·鎮派"} · 需階級「{RANKS[needRank]?.name}」
{locked ? `（你目前「${RANKS[rankIdx]?.name}」，累計貢獻 ${game.sectContributionTotal}／${RANKS[needRank]?.need}，還差 ${(RANKS[needRank]?.need ?? 0) - game.sectContributionTotal}）` : "（已開放）"}
{learnedSk ? ` · 已學會 ${game.skillLevels[sk.id] ?? 1} 級` : ` · 兌換秘笈貢獻 ${MANUAL_CONTRIBUTION[sk.tier - 1]}`}
</span>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{sk.desc}</p>
{!learnedSk && prereqText(game, sect, enrichSkill(sk)) && <p className="mt-0.5 text-xs leading-5 text-[var(--cyan)]">{prereqText(game, sect, enrichSkill(sk))}</p>}
{!learnedSk && (
<button type="button" aria-label={`在藏經閣兌換${sk.name}秘笈`} onClick={() => exchangeManual(sk)} className="mt-1 rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]">
{locked ? `尚未開放（需${RANKS[needRank]?.name}）` : `兌換秘笈（貢獻 ${MANUAL_CONTRIBUTION[sk.tier - 1]}）`}
</button>
)}
</li>
);
})}
</ul>
<h4 className="mt-4 text-sm font-bold text-[var(--cyan)]">內功心法（依階級分層）</h4>
<ul className="mt-1.5 space-y-1.5">
{innersOf(sect).map((inner) => {
const needRank = INNER_RANK_REQS[inner.tier - 1] ?? 2;
const locked = rankIdx < needRank;
const learnedInner = game.learned.includes(inner.id);
return (
<li key={inner.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<span className="text-sm font-bold">{inner.name}</span>
<span className="ml-2 text-xs text-[var(--dim)]">
需階級「{RANKS[needRank]?.name}」{locked ? `（你目前「${RANKS[rankIdx]?.name}」，還差 ${(RANKS[needRank]?.need ?? 0) - game.sectContributionTotal} 累計貢獻）` : "（已開放）"}
{learnedInner ? ` · 已修習 ${game.skillLevels[inner.id] ?? 1} 級` : ` · 修習貢獻 ${INNER_COSTS[inner.tier - 1]}`}
</span>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{inner.desc}特色：{innerEffectsText(inner.innerEffects)}。</p>
{!learnedInner && prereqText(game, sect, enrichSkill(inner)) && <p className="mt-0.5 text-xs leading-5 text-[var(--cyan)]">{prereqText(game, sect, enrichSkill(inner))}</p>}
{!learnedInner && (
<button type="button" aria-label={`在藏經閣修習${inner.name}`} onClick={() => learnInner(inner)} className="mt-1 rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]">
{locked ? `尚未開放（需${RANKS[needRank]?.name}）` : `修習${inner.name}`}
</button>
)}
</li>
);
})}
</ul>
<h4 className="mt-4 text-sm font-bold text-[var(--cyan)]">高階生活典籍（圖紙學一次永久，製作須到特定場合）</h4>
<ul className="mt-1.5 space-y-1.5">
{RECIPES.filter((r) => r.stage >= 2 && r.blueprintPrice > 0).map((r) => {
const needRank = r.stage >= 3 ? 3 : 2;
const locked = rankIdx < needRank;
const learnedBp = game.blueprints.includes(r.id);
const cost = r.stage >= 3 ? 160 : 80;
return (
<li key={r.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<span className="text-sm font-bold">{r.name}</span>
<span className="ml-2 text-xs text-[var(--dim)]">
{r.stage >= 3 ? "三層" : "二層"}典籍 · 需階級「{RANKS[needRank]?.name}」
{locked ? `（你目前「${RANKS[rankIdx]?.name}」，還差 ${(RANKS[needRank]?.need ?? 0) - game.sectContributionTotal} 累計貢獻）` : "（已開放）"}
{learnedBp ? " · 已學會（永久）" : ` · 兌換貢獻 ${cost}`} · 製作場合：{CRAFT_PLACE_LABEL[r.skill]}
</span>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{r.desc}</p>
{!learnedBp && (
<button type="button" aria-label={`在藏經閣兌換${r.name}典籍`} onClick={() => exchangeLibraryBlueprint(r)} className="mt-1 rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]">
{locked ? `尚未開放（需${RANKS[needRank]?.name}）` : `兌換典籍圖紙（貢獻 ${cost}）`}
</button>
)}
</li>
);
})}
</ul>
</>
)}
</div>
)}
<p className="mt-2 text-xs leading-5 text-[var(--dim)]">
{game.activeCave ? "身在洞穴之中，先擊敗怪物、開啟寶箱，再離開洞穴。" : "右邊羅盤移動；世界地圖可點遠處自動尋路，任務目標有🎯標記，主畫面上方目標列旁有「前往」按鈕可直接自動移動（途中遇到精英／Boss 會停下提示）。餓了渴了主畫面會出現吃喝快捷鈕。"}
</p>
</div>
)}

{tab === "action" && (
<div>
<h2 className="text-base font-bold text-[var(--accent)]">動作</h2>
<p className="mt-1 text-xs leading-5 text-[var(--dim)]">
自身動作都在這裡；與地圖上的人物互動（交談、買賣、接任務、攻擊敵人）請到「江湖」頁。
</p>
<div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
<h3 className="text-sm font-bold text-[var(--cyan)]">打坐運功（運轉週天）</h3>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
週天進度 {fmtProf(game.zhoutianProgress)}／{zhoutianNeed(game.innerCapBonus)}（每息約 +{fmtProf(zhoutianGainPerTick(game))}）·
內力上限突破 +{game.innerCapBonus}／{mpCapBonusMax(game)} · 目前心法「{skillOf(sect, game.equipped.inner)?.name ?? "一般吐納"}」
</p>
<div className="mt-1.5 h-2 overflow-hidden rounded bg-[var(--surface2)]" aria-label="週天進度">
<div
className="h-full bg-[var(--cyan)]"
style={{ width: `${Math.min(100, (game.zhoutianProgress / zhoutianNeed(game.innerCapBonus)) * 100)}%` }}
/>
</div>
<button
type="button"
onClick={toggleMeditate}
className="mt-2 rounded-[var(--radius)] border border-[var(--cyan)] px-3 py-1.5 text-sm font-bold text-[var(--cyan)]"
>
{meditating ? "收功起身" : "盤膝打坐，運轉週天"}
</button>
</div>
<div className="mt-3 flex flex-wrap gap-2">
<ActionBtn
label={game.disarmedRounds > 0 ? "兵器被拆卸，拳腳應戰中（戰鬥結束立即拾回）" : game.weaponMode === "fist" ? `拿起兵器出招（目前拳腳：${skillOf(sect, game.equipped.fist)?.name ?? "基本拳腳"}）` : `收起兵器，改用拳腳（目前${WEAPON_SLOT_LABEL[currentWeaponType(game)]}：${skillOf(sect, game.equipped[currentWeaponType(game)] ?? "basic")?.name ?? "基本拳腳"}）`}
onClick={toggleWeaponMode}
/>
{game.potions > 0 && (
<ActionBtn
disabled={potionRemainSec > 0}
label={potionRemainSec > 0 ? `金創藥冷卻中（${potionRemainSec}秒）` : `服金創藥（${game.potions}）`}
onClick={usePotion}
/>
)}
{quickFood && <ActionBtn label={`吃${ITEMS[quickFood]?.name}（飽食${Math.round(game.satiety)}）`} onClick={() => useItem(quickFood)} />}
{quickDrink && <ActionBtn label={`喝${ITEMS[quickDrink]?.name}（口渴${Math.round(game.thirst)}）`} onClick={() => useItem(quickDrink)} />}
{training && (
<ActionBtn
label={`停練「${training.name}」`}
onClick={() => { setTraining(null); pushLog(`你收勢停練「${training.name}」，擦了擦汗。`, "action"); }}
/>
)}
{studying && <ActionBtn label="放下書卷" onClick={toggleStudy} />}
{fighting && <ActionBtn label="逃跑" onClick={flee} />}
</div>
<p className="mt-2 text-xs leading-5 text-[var(--dim)]">
飽食 {Math.round(game.satiety)}／100 · 口渴值 {Math.round(game.thirst)}／100 · 穿戴：{EQUIP_SLOTS.map((slot) => `${EQUIP_SLOT_LABEL[slot]} ${equippedInstance(game, slot)?.name ?? "無"}`).join(" · ")}（在背包換用）
</p>
</div>
)}

{tab === "skills" && (
<div>
<PresetPanel game={game} sect={sect} update={update} pushLog={pushLog} />
<h2 className="mt-5 border-t border-[var(--border)] pt-3 text-base font-bold text-[var(--cyan)]">
已學武功
<span className="ml-2 text-xs font-normal text-[var(--dim)]">
{sect ? `${sect.name}「${RANKS[rankIdx]?.name}」· 可用貢獻 ${game.sectContribution}` : "無門無派"} · 銀兩 {game.silver}
</span>
</h2>
<p className="mt-1 text-xs leading-5 text-[var(--dim)]">
這裡只列已經學會的武功。想學新武功，親自去找人：門派武功回師門找師長，拳法找武館教頭，讀書識字找書院夫子，開鎖找鎮西巷口老乞丐；秘笈在背包裡研讀。
</p>
{sect && !game.learned.includes("foundation") && (
<p className="mt-1 text-xs leading-5 text-[var(--amber)]">
你還沒學本門基礎武功——回師門{sect.hallName}找{sect.npcs.teacher}學習，那是學更高階武功的根基。
</p>
)}
<ul className="mt-2 space-y-2">
{allSkills(sect)
.filter((sk) => game.learned.includes(sk.id) && (sk.id !== "literacy" || game.literacyEnrolled))
.map((sk) => {
const lv = game.skillLevels[sk.id] ?? 1;
const equippedSlot =
game.equipped.sword === sk.id ? "劍法欄位"
: game.equipped.blade === sk.id ? "刀法欄位"
: game.equipped.staff === sk.id ? "棍棒法欄位"
: game.equipped.dart === sk.id ? "暗器欄位"
: game.equipped.fist === sk.id ? FIST_SLOT_NAME
: game.equipped.dodge === sk.id ? "身法欄位"
: game.equipped.inner === sk.id ? "內功心法欄位"
: game.equipped.parry === sk.id ? "招架欄位"
: null;
const killDef = killMoveOf(sk);
const km = game.killMoves?.[sk.id];
const prereqLine = prereqText(game, sect, sk);
return (
<li key={sk.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<div className="flex flex-wrap items-baseline gap-x-2">
<span className={`font-bold ${sk.kind === "ult" ? "text-[var(--amber)]" : "text-[var(--text)]"}`}>{sk.name}</span>
<span className="text-xs text-[var(--dim)]">
{lv}／{craftCapOf(game, sk.id)} 級
{equippedSlot ? ` · 已裝備【${equippedSlot}】` : ""}
{skillCategory(sk.id) === "life" ? " · 生活技能" : ""}
{sk.kind === "attack" || sk.kind === "ult" ? ` · 威力 x${sk.power} · ${parryLabel(sk)} · ${WEAPON_TYPE_LABEL[skillWeaponType(sect, sk)]}類` : ""}
{sk.mp > 0 ? ` · 耗內力 ${effectiveMpCost(sk, lv)}` : ""}
{` · ${skillAttrsText(sk)}`}
{sk.innerEffects ? ` · ${innerEffectsText(sk.innerEffects)}` : ""}
</span>
</div>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{sk.desc}</p>
{prereqLine && <p className="mt-0.5 text-xs leading-5 text-[var(--cyan)]">{prereqLine}</p>}
{killDef && (
<p className="mt-0.5 text-xs leading-5 text-[#d2a8ff]">
{km
? `殺招「${killDef.name}」${km.level} 級 · 熟練度 ${fmtProf(km.exp)}／${killMoveExpNeed(km.level)} · 觸發率約 ${Math.round(killTriggerChance(km.level, false) * 100)}%（反擊約 ${Math.round(killTriggerChance(km.level, true) * 100)}%）· 額外耗內力 ${killMoveMpCost(km.level)}，內力不足不觸發`
: lv >= killDef.threshold
? "殺招尚未領悟——這套武功似已摸到某種變化的邊緣，繼續在實戰中使用，機率領悟（不保底，運氣也是實力）。"
: `殺招尚未領悟——練到 ${killDef.threshold} 級後，在實戰中使用機率領悟。`}
</p>
)}
<ProfBar game={game} skillId={sk.id} />
{sk.id !== "literacy" && lv < SKILL_MAX_LEVEL && (
<button
type="button"
aria-label={training?.id === sk.id ? `停止苦練${sk.name}` : `苦練${sk.name}`}
aria-pressed={training?.id === sk.id}
disabled={fighting}
onClick={() => trainSkill(sk)}
className={`mt-1.5 rounded border px-2.5 py-1 text-xs disabled:opacity-40 ${training?.id === sk.id ? "border-[var(--accent)] font-bold text-[var(--accent)]" : "border-[var(--border)] text-[var(--text)]"}`}
>
{training?.id === sk.id ? `🥋 自行修煉${sk.name}中…按此停練` : lv >= SELF_TRAIN_CAP ? `已達自行修煉上限 ${SELF_TRAIN_CAP} 級（須實戰精進）` : `自行修煉（慢於實戰，上限 ${SELF_TRAIN_CAP} 級）`}
</button>
)}
{sk.id === "literacy" && (
<p className="mt-1 text-xs text-[var(--dim)]">到青石書院讀書練習或請夫子授課提升。</p>
)}
</li>
);
})}
</ul>
</div>
)}

{tab === "craft" && (
<CraftPanel game={game} roomId={game.roomId} busy={busy !== null} onCraft={doCraft} onBuyBlueprint={buyBlueprint} onStudyBlueprint={studyBlueprint} onLearnCraft={learnCraft} />
)}

{tab === "bag" && (
<BagPanel game={game} sect={sect} onUseItem={useItem} onUsePotion={usePotion} onEquipGear={equipGear} onUnequipGear={unequipGear} onStudyManual={studyManual} onOpenChest={openTreasureChest} />
)}

{tab === "status" && (
<StatusPanel
game={game}
sect={sect}
onUsePotion={usePotion}
onReset={() => resetMutation.mutate()}
resetting={resetMutation.isPending}
/>
)}
</section>

{/* 分頁列 */}
<nav className="flex border-t border-[var(--border)]" aria-label="遊戲分頁">
{(
[
["jianghu", "江湖"],
["action", "動作"],
["skills", "武功"],
["craft", "製作"],
["bag", "背包"],
["status", "狀態"],
] as [Tab, string][]
).map(([id, label]) => (
<button
key={id}
type="button"
aria-pressed={tab === id}
onClick={() => setTab(id)}
className={`flex-1 py-3 text-sm font-bold ${
tab === id? "bg-[var(--surface2)] text-[var(--accent)]": "text-[var(--dim)]"
}`}
>
{label}
</button>
))}
</nav>

{(!game.gender || !game.attrAllocDone) && !setupDismissed && (
<LegacySetupModal
game={game}
onLater={() => setSetupDismissed(true)}
onDone={(gender, alloc) => {
update((p) => {
const np: GameState = {
...p,
gender: p.gender ?? gender,
attrAllocDone: true,
attrs: {
str: p.attrs.str + alloc.str,
agi: p.attrs.agi + alloc.agi,
con: p.attrs.con + alloc.con,
wit: p.attrs.wit + alloc.wit,
},
};
return {
...np,
hp: Math.min(maxHpOf(np), np.hp + alloc.con * 9),
mp: Math.min(maxMpOf(np), np.mp + alloc.wit * 6),
};
});
setSetupDismissed(true);
pushLog("江湖規矩更新：性別與屬性底子已補齊，進度與所學武功全數保留，沒有任何損失。", "reward");
}}
/>
)}
{showManual && <ManualModal onClose={() => setShowManual(false)} />}
{showWorldMap && (
<WorldMap
currentId={room.id}
lilian={lilianOf(game)}
footworkLv={game.skillLevels.footwork ?? 1}
qinggongTier={equippedQinggongTier(game, sect)}
targetRoomId={targetRoomId}
markerId={game.mapMarker ?? null}
sectId={game.sect}
visitedRooms={game.visitedRooms ?? []}
onMark={(id) => { update((p) => ({ ...p, mapMarker: id })); pushLog(`你在地圖上標記了「${roomNameOf(id)}」——小地圖會顯示方位與距離，照著方向自己走過去即可，到達後標示自動清除。`, "sys"); }}
onClearMarker={() => { update((p) => ({ ...p, mapMarker: null })); pushLog("你抹去了地圖上的標示。", "sys"); }}
onClose={() => setShowWorldMap(false)}
onAutoTravel={(destId) => {
setShowWorldMap(false);
startAutoPath(destId);
}}
/>
)}
</OneScreen>
);
}

function Bar({ label, pct, color}: { label: string; pct: number; color: string}) {
return (
<div>
<div className="mb-0.5 text-[var(--dim)]">{label}</div>
<div className="h-2 overflow-hidden rounded bg-[var(--surface2)]">
<div
className="h-full transition-[width] duration-300"
style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: color}}
/>
</div>
</div>
);
}

function DirBtn({ dir, room, onMove}: { dir: Dir; room: Room; onMove: (d: Dir) => void}) {
const has = Boolean(room.exits[dir]);
const dest = room.exits[dir]? ROOMS[room.exits[dir] as string]?.name: "";
return (
<button
type="button"
disabled={!has}
aria-label={has? `往${DIR_LABEL[dir]}到${dest}`: `往${DIR_LABEL[dir]}沒有路`}
onClick={() => onMove(dir)}
className={`h-11 w-11 rounded-[var(--radius)] border text-base font-bold ${
has
? "border-[var(--accent)] text-[var(--accent)]"
: "border-[var(--border)] text-[var(--dim)] opacity-30"
}`}
>
{DIR_LABEL[dir]}
</button>
);
}

/* ================= 地圖 =================
   江湖介面小地圖常駐：5x5 鄰近地點、目前位置、任務🎯、標記📍，
   標記方位箭頭與距離；點相鄰格可直接移動。 */

function MiniMap({
game, room, targetRoomId, onMove, onClearMarker, onOpenWorldMap,
}: {
game: GameState;
room: Room;
targetRoomId: string | null;
onMove: (d: Dir) => void;
onClearMarker: () => void;
onOpenWorldMap: () => void;
}) {
const center = ROOM_POS[room.id] ?? { x: 0, y: 0, short: room.name };
const byPos = new Map<string, string>();
for (const [id, p] of Object.entries(ROOM_POS)) byPos.set(`${p.x},${p.y}`, id);
const markerId = game.mapMarker ?? null;
const markerPos = markerId ? ROOM_POS[markerId] : undefined;
const markerSteps = markerId ? stepsTo(room.id, markerId) : null;
const nextDir = markerId ? (pathDirs(room.id, markerId)?.[0] ?? null) : null;
const bearing = markerPos
? (() => {
const dx = markerPos.x - center.x;
const dy = markerPos.y - center.y;
if (dx === 0 && dy === 0) return "●";
const ns = dy > 0 ? "北" : dy < 0 ? "南" : "";
const ew = dx > 0 ? "東" : dx < 0 ? "西" : "";
const arrow = dy > 0 && dx > 0 ? "↗" : dy > 0 && dx < 0 ? "↖" : dy < 0 && dx > 0 ? "↘" : dy < 0 && dx < 0 ? "↙" : dy > 0 ? "↑" : dy < 0 ? "↓" : dx > 0 ? "→" : "←";
return `${arrow} ${ns}${ew}方`;
})()
: null;
const adjacentDir = (id: string): Dir | null => {
for (const d of ["north", "east", "south", "west"] as Dir[])
if (room.exits[d] === id) return d;
return null;
};
const cells: React.ReactNode[] = [];
for (let dy = 2; dy >= -2; dy--) {
for (let dx = -2; dx <= 2; dx++) {
const id = byPos.get(`${center.x + dx},${center.y + dy}`);
if (!id) {
cells.push(<span key={`${dx},${dy}`} className="flex h-9 items-center justify-center rounded border border-transparent text-[10px] text-[var(--dim)] opacity-30">·</span>);
continue;
}
const r = ROOMS[id] as Room;
const p = ROOM_POS[id] as { x: number; y: number; short: string };
const isCurrent = id === room.id;
const dir = adjacentDir(id);
const visited = new Set(game.visitedRooms ?? []);
const fogged = !visited.has(id) && !isCurrent && !dir && id !== targetRoomId && id !== markerId;
const danger = !fogged && !r.safe && r.foes.length > 0;
const label = fogged ? "未探之地（探索過才會亮起）" : `${r.name}${isCurrent ? "（你在此）" : ""}${id === targetRoomId ? "（任務目標）" : ""}${id === markerId ? "（你標記的地點）" : ""}${dir ? `，點此往${DIR_LABEL[dir]}移動` : ""}`;
const inner = (
<>
<span className="block truncate text-[10px] font-bold leading-tight">
{fogged ? "？" : <>{id === targetRoomId ? "🎯" : ""}{id === markerId ? "📍" : ""}{p.short}</>}
</span>
<span className="block text-[9px] leading-tight text-[var(--dim)]">
{fogged ? "未探" : isCurrent ? "▲ 你在此" : danger ? `⚔${dangerLabel(roomDangerLilian(id))}` : r.sectId ? "門派" : "平安"}
</span>
</>
);
const cls = `flex h-9 min-w-0 flex-col items-center justify-center rounded border px-0.5 text-center ${
isCurrent
? "border-[var(--accent)] bg-[var(--surface2)] text-[var(--accent)]"
: id === markerId
? "border-[var(--amber)] bg-[var(--bg)] text-[var(--text)]"
: danger
? "border-[var(--red)] bg-[var(--bg)] text-[var(--text)]"
: "border-[var(--border)] bg-[var(--bg)] text-[var(--text)]"
}`;
cells.push(
dir ? (
<button key={id} type="button" aria-label={label} onClick={() => onMove(dir)} className={cls}>{inner}</button>
) : (
<span key={id} role="img" aria-label={label} className={cls}>{inner}</span>
),
);
}
}
return (
<div className="mt-2.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2" aria-label="小地圖">
<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
<span className="text-xs font-bold text-[var(--cyan)]">🧭 小地圖（北 ↑）</span>
{markerId && markerId !== room.id ? (
<span className="text-xs text-[var(--amber)]">
📍 {roomNameOf(markerId)}：{bearing}
{markerSteps !== null ? ` · 約 ${markerSteps} 步` : ""}
{nextDir ? ` · 下一步往${DIR_LABEL[nextDir]}` : ""}
</span>
) : (
<span className="text-xs text-[var(--dim)]">在世界地圖點選地點可標記目標</span>
)}
{markerId && (
<button type="button" onClick={onClearMarker} className="rounded border border-[var(--amber)] px-2 py-0.5 text-xs text-[var(--amber)]">
清除標示
</button>
)}
<button type="button" onClick={onOpenWorldMap} className="ml-auto rounded border border-[var(--cyan)] px-2 py-0.5 text-xs font-bold text-[var(--cyan)]">
🗺 世界地圖
</button>
</div>
<div className="mt-1.5 grid grid-cols-5 gap-1">{cells}</div>
</div>
);
}

function WorldMap({
currentId,
lilian,
footworkLv,
qinggongTier,
targetRoomId,
markerId,
sectId,
visitedRooms,
onMark,
onClearMarker,
onClose,
onAutoTravel,
}: {
currentId: string;
lilian: number;
footworkLv: number;
qinggongTier: number;
targetRoomId: string | null;
markerId: string | null;
sectId: SectId | null;
visitedRooms: string[];
onMark: (id: string) => void;
onClearMarker: () => void;
onClose: () => void;
onAutoTravel: (destId: string) => void;
}) {
const [selectedId, setSelectedId] = useState(currentId);
useEffect(() => {
const onKey = (e: globalThis.KeyboardEvent) => {
if (e.key === "Escape") onClose();
};
window.addEventListener("keydown", onKey);
return () => window.removeEventListener("keydown", onKey);
}, [onClose]);

const selected = ROOMS[selectedId] ?? (ROOMS[currentId] as Room);
const steps = stepsTo(currentId, selected.id);
const travelDir = dirBetween(currentId, selected.id);
const selectedGate = ROOM_GATES[selected.id];
const selectedFogged = !visitedRooms.includes(selected.id) && selected.id !== currentId && selected.id !== targetRoomId && selected.id !== markerId;
const gateOk = selectedGate
? (selectedGate.sectPass !== undefined && sectId === selectedGate.sectPass) ||
footworkLv >= selectedGate.footwork || qinggongTier >= selectedGate.qinggongTier
: true;

const visited = new Set(visitedRooms);
const isFogged = (id: string) => !visited.has(id) && id !== currentId && id !== targetRoomId && id !== markerId;
const currentRoom = ROOMS[currentId] as Room;
const [region, setRegion] = useState(roomRegion(currentRoom));
const regionsPresent = REGION_ORDER.filter((r) => Object.values(ROOMS).some((room) => roomRegion(room) === r));
const regionRooms = Object.values(ROOMS).filter((room) => roomRegion(room) === region);
const regionRoomIds = new Set(regionRooms.map((r) => r.id));
const positions = regionRooms.map((r) => ROOM_POS[r.id]).filter((x): x is { x: number; y: number; short: string } => Boolean(x));
const minX = Math.min(...positions.map((p) => p.x));
const maxX = Math.max(...positions.map((p) => p.x));
const minY = Math.min(...positions.map((p) => p.y));
const maxY = Math.max(...positions.map((p) => p.y));
const cols = maxX - minX + 1;
const rows = maxY - minY + 1;
const nodeX = (x: number) => (x - minX) * 100 + 50;
const nodeY = (y: number) => (maxY - y) * 88 + 44;

const lines: { key: string; x1: number; y1: number; x2: number; y2: number }[] = [];
const seenPair = new Set<string>();
for (const room of regionRooms) {
const a = ROOM_POS[room.id];
if (!a) continue;
for (const destId of Object.values(room.exits)) {
if (!destId || !regionRoomIds.has(destId)) continue;
const pair = [room.id, destId].sort().join("-");
if (seenPair.has(pair)) continue;
seenPair.add(pair);
const b = ROOM_POS[destId];
if (!b) continue;
lines.push({ key: pair, x1: nodeX(a.x), y1: nodeY(a.y), x2: nodeX(b.x), y2: nodeY(b.y) });
}
}

return (
<div
className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-3 pb-safe sm:items-center"
role="dialog"
aria-modal="true"
aria-label="世界地圖"
onClick={onClose}
>
<div
className="max-h-[94dvh] w-full max-w-2xl overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)]"
onClick={(e) => e.stopPropagation()}
>
<div className="flex items-center gap-3">
<h2 className="shrink-0 whitespace-nowrap text-lg font-bold text-[var(--cyan)]">🗺 世界地圖</h2>
<span className="min-w-0 text-xs text-[var(--dim)]">十大門派與各區域（北 ↑）· 未探索之地霧化顯示「？」，探索過才亮 · 你的歷練值 {lilian} · 基礎身法 {footworkLv} 級</span>
<button
type="button"
onClick={onClose}
aria-label="關閉世界地圖"
className="ml-auto w-[76px] shrink-0 whitespace-nowrap rounded-[var(--radius)] border border-[var(--border)] px-2 py-1.5 text-sm font-bold"
>
✕ 關閉
</button>
</div>

<div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-3" role="group" aria-label="選擇區域">
{regionsPresent.map((r) => {
const rooms = Object.values(ROOMS).filter((room) => roomRegion(room) === r);
const maxDanger = Math.max(0, ...rooms.map((room) => roomDangerLilian(room.id)));
const sectNames = rooms.filter((room) => room.sectId).map((room) => sectOf(room.sectId as SectId).name);
const explored = rooms.filter((room) => visited.has(room.id)).length;
return (
<button key={r} type="button" aria-pressed={region === r} onClick={() => setRegion(r)} className={`rounded border px-2 py-1.5 text-left text-[11px] leading-4 font-bold ${region === r ? "border-[var(--cyan)] bg-[var(--surface2)] text-[var(--cyan)]" : "border-[var(--border)] text-[var(--dim)]"}`}>
{r}{sectNames.length ? `（${sectNames.join("、")}）` : ""} · {dangerLabel(maxDanger)} · 探索 {explored}/{rooms.length}
</button>
);
})}
</div>
<p className="mt-1.5 text-xs text-[var(--dim)]">目前顯示「{region}」區域。🎯 任務目標與 📍 標記即使未探索也會顯示，照著前往不會迷路；未探索地點只顯示兇險程度。</p>
<div className="relative mt-3" style={{ height: `${rows * 64}px` }}>
<svg
className="absolute inset-0 h-full w-full"
viewBox={`0 0 ${cols * 100} ${rows * 88}`}
preserveAspectRatio="none"
aria-hidden="true"
>
{lines.map((l) => (
<line
key={l.key}
x1={l.x1}
y1={l.y1}
x2={l.x2}
y2={l.y2}
stroke="var(--dim)"
strokeWidth={2}
strokeDasharray="5 4"
opacity={0.55}
/>
))}
</svg>
{regionRooms.map((r) => {
const p = ROOM_POS[r.id] ?? { x: 0, y: 0, short: r.name };
const isCurrent = r.id === currentId;
const isTarget = r.id === targetRoomId;
const isSelected = r.id === selected.id;
const fogged = isFogged(r.id);
const danger = !fogged && !r.safe && r.foes.length > 0;
const gate = ROOM_GATES[r.id];
const baseDanger = roomDangerLilian(r.id);
const canEnter = gate
? (gate.sectPass !== undefined && sectId === gate.sectPass) ||
footworkLv >= gate.footwork || qinggongTier >= gate.qinggongTier
: true;
return (
<button
key={r.id}
type="button"
aria-label={fogged ? `未探之地，兇險程度${dangerLabel(baseDanger)}` : `${r.name}${isCurrent ? "（你在此）" : ""}${isTarget ? "（目前任務目標）" : ""}，兇險程度${dangerLabel(baseDanger)}${gate ? `，險地，需基礎身法 ${gate.footwork} 級或門派輕功${canEnter ? "，你可通行" : "，你尚不能通行"}` : ""}`}
aria-pressed={isSelected}
onClick={() => { setSelectedId(r.id); window.setTimeout(() => document.getElementById("map-detail")?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60); }}
style={{
left: `${(nodeX(p.x) / (cols * 100)) * 100}%`,
top: `${(nodeY(p.y) / (rows * 88)) * 100}%`,
}}
className={`absolute flex h-12 w-[46px] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-[var(--radius)] border-2 px-0.5 text-center leading-tight sm:w-[84px] ${
isCurrent
? "border-[var(--accent)] bg-[var(--surface2)] text-[var(--accent)]"
: isSelected
? "border-[var(--cyan)] bg-[var(--surface2)] text-[var(--text)]"
: gate && !canEnter
? "border-[var(--amber)] bg-[var(--bg)] text-[var(--amber)]"
: danger
? "border-[var(--red)] bg-[var(--bg)] text-[var(--text)]"
: "border-[var(--border)] bg-[var(--bg)] text-[var(--text)]"
}`}
>
<span className="text-[10px] font-bold sm:text-xs">{fogged ? "？" : <>{isTarget ? "🎯" : ""}{r.id === markerId ? "📍" : ""}{p.short}</>}</span>
<span className="text-[9px] text-[var(--dim)]">
{fogged ? `未探 · ${dangerLabel(baseDanger)}` : isCurrent ? "▲ 你在此" : gate ? `🧗${gate.footwork} ${dangerLabel(baseDanger)}` : danger ? `⚔ ${dangerLabel(baseDanger)}` : dangerLabel(baseDanger)}
</span>
</button>
);
})}
</div>

<div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
<span><span className="text-[var(--accent)]">■</span> 你所在位置</span>
<span>🎯 目前任務目標</span>
<span>📍 你標記的地點</span>
<span><span className="text-[var(--red)]">■</span> 有敵人（標示兇險程度：微險→小險→兇險→大兇→絕險）</span>
<span><span className="text-[var(--amber)]">■</span> 險地（身法門檻）</span>
<span>虛線為可通行的路</span>
</div>

<div id="map-detail" className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
<div className="flex flex-wrap items-baseline gap-x-3">
<h3 className="font-bold text-[var(--cyan)]">{selectedFogged ? "未探之地" : selected.name}</h3>
<span className="text-xs text-[var(--dim)]">
{steps === 0
? "你正在這裡"
: steps !== null
? `距你 ${steps} 步${travelDir ? `（往${DIR_LABEL[travelDir]}）` : ""}`
: ""}
</span>
</div>
<p className="mt-1 text-sm leading-6 text-[var(--dim)]">{selectedFogged ? `這裡屬於「${roomRegion(selected)}」區域，你尚未探索過，只知大概方位與兇險程度。親自走一趟，探索過後地圖便會亮起；任務目標與標記不受霧化影響，仍可前往。` : selected.desc}</p>
<p className="mt-1 text-xs leading-5 text-[var(--amber)]">
兇險程度：{dangerLabel(roomDangerLilian(selected.id))}。{relativeDangerText(lilian, roomDangerLilian(selected.id))}（你的歷練值 {lilian}；技能升級與內力上限突破都能提升歷練值）
</p>
{selectedGate && (
<p className={`mt-1 text-xs leading-5 ${gateOk ? "text-[var(--accent)]" : "text-[var(--amber)]"}`}>
🧗 險地門檻：需基礎身法 {selectedGate.footwork} 級（你目前 {footworkLv} 級
{footworkLv >= selectedGate.footwork ? "，已達標" : `，還差 ${selectedGate.footwork - footworkLv} 級`}）
或學會{selectedGate.qinggongTier === 1 ? "門派入門輕功" : selectedGate.qinggongTier === 2 ? "門派進階輕功" : "門派進階輕功"}{selectedGate.sectPass ? `；${sectOf(selectedGate.sectPass).name}弟子進出自家後山不受此限` : ""}
（你目前身法欄位{qinggongTier === 0 ? "裝備基礎身法" : `裝備輕功階級 ${qinggongTier}`}）。
{gateOk ? "你可以通行，回程不受阻。" : "未達門檻會被擋下，先練身法熟練度，或到「武功」頁把已學輕功裝備上身法欄位再來。"}
</p>
)}
{!selectedFogged && (
<p className="mt-1 text-xs text-[var(--dim)]">
出口：
{(Object.entries(selected.exits) as [Dir, string][])
.map(([d, id]) => `${DIR_LABEL[d]}→${ROOMS[id]?.name ?? id}`)
.join("、")}
{selected.npcs.length > 0 && `｜這裡有：${selected.npcs.join("、")}`}
{selected.foes.length > 0 &&
`｜敵人：${[...new Set(selected.foes)].map((f) => FOES[f]?.name ?? f).join("、")}`}
</p>
)}
<div className="mt-2.5 flex flex-wrap gap-2">
{markerId === selected.id ? (
<button type="button" onClick={onClearMarker} className="rounded-[var(--radius)] border border-[var(--amber)] px-3 py-2 text-sm font-bold text-[var(--amber)]">
📍 已標記此地（按此清除標示）
</button>
) : (
<button type="button" onClick={() => onMark(selected.id)} className="rounded-[var(--radius)] border border-[var(--amber)] px-3 py-2 text-sm font-bold text-[var(--amber)]">
📍 標記此地（小地圖顯示方向，自己走過去）
</button>
)}
</div>
{steps !== null && steps > 0 && (
<button
type="button"
onClick={() => onAutoTravel(selected.id)}
className="mt-2.5 w-full rounded-[var(--radius)] bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--on-accent)]"
>
🧭 自動尋路前往{selectedFogged ? "未探之地" : selected.name}（{steps} 步）→
</button>
)}
</div>
<p className="mt-2 text-xs text-[var(--dim)]">點地圖上的地點看詳情：可「標記此地」，小地圖會顯示方位箭頭與距離，照方向自己走過去（到達自動清除）；也可按「自動尋路」一步步走過去（遇戰鬥或險地門檻會停下）。🎯 為目前任務目標，📍 為你標記的地點。地圖只標兇險程度，不寫怪物強弱——以你的歷練值對照判斷。🧗 為需身法／輕功門檻的懸崖險地（本門弟子進出自家後山不受阻）。</p>
</div>
</div>
);
}

function ActionBtn({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
return (
<button
type="button"
disabled={disabled}
onClick={onClick}
className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-40"
>
{label}
</button>
);
}

/* ================= 出招欄位（併入武功頁） =================
   劍法（拳掌/棒法）、拳法、招架、身法、內功心法、絕招各一格，
   每格用下拉選單選擇一門已經學會的武功；沒學過的不列出來。
   戰鬥即時自動進行，依各欄位裝備的武功出招與招架。 */

function ProfBar({ game, skillId }: { game: GameState; skillId: string }) {
const lv = game.skillLevels[skillId] ?? 1;
const exp = game.skillExp[skillId] ?? 0;
const need = skillExpNeed(lv);
return (
<div className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--dim)]">
<span className="shrink-0">
{lv >= SKILL_MAX_LEVEL
? `${lv}／300 級 · 已達上限`
: `${lv}／300 級 · 熟練度 ${fmtProf(exp)}／${need}（達 ${need} 升 ${lv + 1} 級）`}
</span>
<span className="h-1.5 min-w-10 flex-1 overflow-hidden rounded bg-[var(--surface2)]">
<span
className="block h-full bg-[var(--accent)]"
style={{ width: `${lv >= SKILL_MAX_LEVEL ? 100 : Math.min(100, (exp / need) * 100)}%` }}
/>
</span>
</div>
);
}

function PresetPanel({
game, sect, update, pushLog,
}: {
game: GameState;
sect: Sect | null;
update: (fn: (g: GameState) => GameState) => void;
pushLog: (t: string, k?: LogKind) => void;
}) {
const equip = (slot: keyof EquippedSlots, id: string | null, slotName: string) => {
if (id!== null &&!game.learned.includes(id)) return;
update((p) => {
const np: GameState = {...p, equipped: {...p.equipped, [slot]: id}};
return {...np, hp: Math.min(np.hp, maxHpOf(np)), mp: Math.min(np.mp, maxMpOf(np))};
});
if (id === null) {
pushLog(`你把${slotName}空了下來，不再裝備任何武功。`, "action");
return;
}
const sk = skillOf(sect, id);
pushLog(
slot === "parry"
? `你凝神定式，把「${sk?.name?? id}」定為招架之勢——被攻擊時便以此招格擋化解（${sk? parryLabel(sk): ""}）。`
: `你擺開架勢，把「${sk?.name?? id}」裝備到${slotName}，之後戰鬥依此出招。`,
"action",
);
};

/* 各欄位候選：下拉選單只列已學會且符合該欄位武器種類的武功 */
const learnedAttack = allSkills(sect).filter(
(sk) => game.learned.includes(sk.id) && (sk.kind === "attack" || sk.kind === "ult"),
);
const weaponCandidates = (wt: WeaponSlotKey): Skill[] =>
learnedAttack.filter((sk) =>
sk.id === "foundation"
? wt === "sword" || wt === "staff" || wt === "fist"
: skillWeaponType(sect, sk) === wt,
);
const dodgeCandidates: Skill[] = [FOOTWORK_SKILL,...ALL_QINGGONG].filter((sk) => game.learned.includes(sk.id));
const innerCandidates: Skill[] = [
skillOf(sect, "basic_inner") as Skill,
...ALL_INNERS.filter((sk) => game.learned.includes(sk.id)),
...(game.learned.includes("inner")? [LEGACY_INNER]: []),
...SPECIAL_INNERS.filter((sk) => game.learned.includes(sk.id)),
];
const curSlot = currentWeaponSlot(game);
const curWeaponInst = equippedInstance(game, "weapon");

const slots: {
key: keyof EquippedSlots;
name: string;
desc: string;
candidates: Skill[];
allowEmpty?: boolean;
emptyLabel?: string;
}[] = [
{ key: "sword", name: "劍法欄位", desc: "裝備劍時依此出招。劍法必須裝備劍。", candidates: weaponCandidates("sword"), allowEmpty: true, emptyLabel: "未裝備劍法"},
{ key: "blade", name: "刀法欄位", desc: "裝備刀時依此出招。刀法必須裝備刀。", candidates: weaponCandidates("blade"), allowEmpty: true, emptyLabel: "未裝備刀法"},
{ key: "staff", name: "棍棒法欄位", desc: "裝備棍棒時依此出招。棍棒法必須裝備棍棒。", candidates: weaponCandidates("staff"), allowEmpty: true, emptyLabel: "未裝備棍棒法"},
{ key: "fist", name: "拳掌欄位", desc: "空手出招；切換拳腳、或兵器被拆卸時改用此欄位。拳掌空手使用。", candidates: weaponCandidates("fist")},
{ key: "dart", name: "暗器欄位", desc: "裝備暗器時依此出招。暗器武功必須裝備暗器。", candidates: weaponCandidates("dart"), allowEmpty: true, emptyLabel: "未裝備暗器武功"},
{
key: "parry", name: "招架欄位",
desc: "被攻擊時以此招格擋化解（須與手上武器種類相符）。每種武功招架本事不同，與攻擊欄位自由搭配；招架／閃躲成功後下一招反擊，殺招更容易觸發。",
candidates: learnedAttack, allowEmpty: true, emptyLabel: "不設招架",
},
{ key: "dodge", name: "身法欄位", desc: "影響閃避、逃跑與懸崖險地通行。", candidates: dodgeCandidates},
{ key: "inner", name: "內功心法欄位", desc: "影響內力上限、回復與心法複合特色；打坐運轉週天在「動作」頁。", candidates: innerCandidates},
];

return (
<div>
<h2 className="text-base font-bold text-[var(--accent)]">出招欄位</h2>
<p className="mt-1 text-xs leading-5 text-[var(--dim)]">
武功綁定武器種類：劍法裝劍、刀法裝刀、棍棒法裝棍棒、拳掌空手、暗器裝暗器，每種招式欄位分開、各自磨練；換武器就用對應欄位的武功。下拉選單只列已學會且符合武器種類的武功。目前手上武器：
{curWeaponInst? `「${curWeaponInst.name}」（${WEAPON_TYPE_LABEL[currentWeaponType(game)]}類）`: "無（空手）"}
，出招模式：{game.disarmedRounds > 0? "兵器被拆卸，拳掌應戰中（戰鬥結束立即拾回）": game.weaponMode === "fist"? "拳腳（用拳掌欄位）": `兵器（用${WEAPON_SLOT_LABEL[curSlot]}）`}
，可在「動作」頁切換。熟練度與殺招領悟以悟性為主、武功對應屬性輔助（約七三比）。絕招欄位已取消，改殺招系統：攻擊武功練到門檻後，使用中機率領悟殺招。
</p>

<div className="mt-3 grid gap-2.5 sm:grid-cols-2">
{slots.map((slot) => {
const equippedId = game.equipped[slot.key] as string | null;
const learnedCandidates = slot.candidates;
const equippedSkill = equippedId? skillOf(sect, equippedId): undefined;
const km = equippedId? game.killMoves?.[equippedId]: undefined;
const killDef = equippedSkill? killMoveOf(equippedSkill): null;
return (
<section
key={slot.key}
aria-label={slot.name}
className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5"
>
<label htmlFor={`slot-${slot.key}`} className="text-sm font-bold text-[var(--cyan)]">
{curSlot === slot.key? <span className="ml-1 text-xs text-[var(--amber)]">● 目前出招</span>: null}
</label>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{slot.desc}</p>
<select
id={`slot-${slot.key}`}
aria-label={`選擇${slot.name}裝備的武功`}
value={equippedId?? ""}
disabled={learnedCandidates.length === 0}
onChange={(e) => equip(slot.key, e.target.value === ""? null: e.target.value, slot.name)}
className="mt-1.5 w-full rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--bg)] px-2.5 py-2 text-sm font-bold text-[var(--accent)] disabled:border-[var(--border)] disabled:text-[var(--dim)]"
>
{learnedCandidates.length === 0 && <option value="">尚未學會此類武功</option>}
{slot.allowEmpty && learnedCandidates.length > 0 && <option value="">{slot.emptyLabel}</option>}
{learnedCandidates.map((sk) => (
<option key={sk.id} value={sk.id}>
{sk.name}（{game.skillLevels[sk.id]?? 1}級
{sk.kind === "attack" || sk.kind === "ult"? ` · 威力x${sk.power} · ${parryLabel(sk)}`: ""}）
</option>
))}
</select>
{equippedId && equippedSkill? (
<>
<div className="mt-1 text-xs text-[var(--dim)]">
{equippedSkill.mp > 0? `耗內力 ${effectiveMpCost(equippedSkill, game.skillLevels[equippedId]?? 1)}`: "不耗內力"}
{equippedSkill.kind === "attack" || equippedSkill.kind === "ult"
? ` · 威力 x${equippedSkill.power} · ${parryLabel(equippedSkill)} · ${skillAttrsText(equippedSkill)}`
: ` · ${skillAttrsText(equippedSkill)}`}
{equippedSkill.disarmChance
? ` · 拆卸兵器約 ${Math.round(Math.min(0.35, equippedSkill.disarmChance + (game.skillLevels[equippedId]?? 1) * 0.0005) * 100)}%`
: ""}
{equippedSkill.status
? ` · 命中約 ${Math.round(equippedSkill.status.chance * 100)}% 使對手${STATUS_LABEL[equippedSkill.status.type]}`
: ""}
{equippedSkill.innerEffects? ` · ${innerEffectsText(equippedSkill.innerEffects)}`: ""}
</div>
{killDef && (
<p className="mt-1 text-xs leading-5 text-[#d2a8ff]">
{km
? `殺招「${killDef.name}」${km.level} 級（熟練度 ${fmtProf(km.exp)}／${killMoveExpNeed(km.level)}，觸發率約 ${Math.round(killTriggerChance(km.level, false) * 100)}%，額外耗內力 ${killMoveMpCost(km.level)}）`
: (game.skillLevels[equippedId]?? 1) >= killDef.threshold
? "這套武功似已摸到某種變化的邊緣，繼續在實戰中使用，或許能領悟殺招……"
: `練到 ${killDef.threshold} 級後，在實戰中使用或能領悟殺招。`}
</p>
)}
<ProfBar game={game} skillId={equippedId} />
</>
): (
<p className="mt-1.5 text-xs text-[var(--dim)]">
{learnedCandidates.length === 0? "學會後才能在此選擇裝備。": "目前未裝備。"}
</p>
)}
</section>
);
})}
</div>

<div className="mt-4 space-y-3 text-sm">
<div>
<label htmlFor="auto-potion-threshold" className="text-[var(--accent)]">
自動吃藥：{game.autoPotionThreshold === 0? "關閉": `戰鬥中氣血 ≤ ${game.autoPotionThreshold}% 時自動服金創藥（目前 ${game.potions} 包）`}
</label>
<input
id="auto-potion-threshold"
type="range"
min={0}
max={80}
step={10}
value={game.autoPotionThreshold}
onChange={(e) => update((p) => ({...p, autoPotionThreshold: Number(e.target.value)}))}
className="w-full accent-[var(--accent)]"
/>
<p className="text-xs text-[var(--dim)]">金創藥回復氣血約 45%{game.sect === "emei"? "（峨嵋醫理加成 +50%）": ""}，服藥後冷卻 10 秒。設 0% 關閉。</p>
</div>
<label className="flex items-center gap-2">
<input
type="checkbox"
checked={game.autoAntidote}
onChange={(e) => update((p) => ({...p, autoAntidote: e.target.checked}))}
className="h-5 w-5 accent-[#3fb950]"
/>
<span>自動解毒（中毒時自動服解毒丹，目前 {game.inventory.antidote?? 0} 顆）</span>
</label>
<label className="flex items-center gap-2">
<input
type="checkbox"
checked={game.autoChain}
onChange={(e) => update((p) => ({...p, autoChain: e.target.checked}))}
className="h-5 w-5 accent-[var(--accent)]"
/>
<span>自動連戰（擊敗後自動攻擊下一個敵人；氣血偏低或又餓又渴時自動停戰）</span>
</label>
</div>
</div>
);
}

/* ================= 製作 =================
   生活技能四門：鍛造／裁縫／煉藥／巧匠。圖紙制：初階向師父拜師學，
   進階向師父買，特殊圖紙野外掉落且有學習門檻。熟練度 30／80 級瓶頸，
   須找更厲害的師父指點。製成品有品質，熟練度越高品質越好、成功率越高。 */
function CraftPanel({
game, roomId, busy, onCraft, onBuyBlueprint, onStudyBlueprint, onLearnCraft,
}: {
game: GameState;
roomId: string;
busy: boolean;
onCraft: (r: Recipe) => void;
onBuyBlueprint: (r: Recipe) => void;
onStudyBlueprint: (r: Recipe) => void;
onLearnCraft: (id: CraftSkillId) => void;
}) {
const sectionTitle = "mt-4 text-sm font-bold text-[var(--cyan)]";
const rowClass = "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2";
return (
<div>
<h2 className="text-base font-bold text-[var(--accent)]">生活技能製作</h2>
<p className="mt-1 text-xs leading-5 text-[var(--dim)]">
鍛造、裁縫、煉藥、巧匠四門，採圖紙制：初階圖紙向師父拜師學藝時傳授，進階圖紙向師父購買，特殊圖紙只在野外 Boss 與寶箱掉落（研讀有門檻）。
熟練度到 30／80 級會有瓶頸，須找更厲害的師父指點才能再提升。製成品有品質（普通／精良／稀有／極品），熟練度越高成功率與品質越好；失敗損耗一部分材料。材料可打怪掉落，也可向商人買賣。
圖紙學一次永久學會、非消耗品，有材料可一直製作；但武俠階段製作必須到特定場合：鍛造到鐵匠鋪、煉藥到藥鋪、裁縫到市集裁縫攤、巧匠到鎮西巷口，不能隨身開工。你目前在{roomNameOf(roomId)}。
</p>
{CRAFT_SKILLS.map((sk) => {
const skillId = sk.id as CraftSkillId;
const learned = game.learned.includes(skillId);
const lv = game.skillLevels[skillId] ?? 1;
const stage = game.craftStage[skillId] ?? 0;
const cap = CRAFT_CAPS[stage] ?? 30;
const master = CRAFT_MASTERS[skillId][stage];
const nextMaster = CRAFT_MASTERS[skillId][stage + 1];
const myRecipes = RECIPES.filter((r) => r.skill === skillId && game.blueprints.includes(r.id));
const buyable = RECIPES.filter((r) => r.skill === skillId && !game.blueprints.includes(r.id) && r.stage > 0 && r.stage < 3);
const heldBlueprints = RECIPES.filter((r) => r.skill === skillId && (game.blueprintItems[r.id] ?? 0) > 0);
return (
<div key={sk.id}>
<h3 className={sectionTitle}>
{sk.name}
{learned
? <span className="ml-2 text-xs font-normal text-[var(--dim)]">{lv}／{cap} 級{lv >= cap && nextMaster ? `（瓶頸！去${roomNameOf(nextMaster.roomId)}找${nextMaster.name}指點）` : ""} · 師父：{master?.name}（{master ? roomNameOf(master.roomId) : ""}）</span>
: <span className="ml-2 text-xs font-normal text-[var(--amber)]">尚未學習——去{roomNameOf(CRAFT_MASTERS[skillId][0]?.roomId ?? "")}向{CRAFT_MASTERS[skillId][0]?.name}拜師</span>}
</h3>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{sk.desc}</p>
{!learned && (
<button type="button" onClick={() => onLearnCraft(skillId)} className="mt-1.5 rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]">
向{CRAFT_MASTERS[skillId][0]?.name}拜師學{sk.name}（銀兩{CRAFT_MASTERS[skillId][0]?.cost}，在{roomNameOf(CRAFT_MASTERS[skillId][0]?.roomId ?? "")}）
</button>
)}
{learned && lv >= cap && nextMaster && (
<button type="button" onClick={() => onLearnCraft(skillId)} className="mt-1.5 rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]">
請{nextMaster.name}指點突破瓶頸（銀兩{nextMaster.cost}，在{roomNameOf(nextMaster.roomId)}）
</button>
)}
{learned && <ProfBar game={game} skillId={skillId} />}
<ul className="mt-1.5 space-y-1.5">
{myRecipes.map((r) => {
const mats = Object.entries(r.materials);
const enough = mats.every(([id, qty]) => (game.inventory[id] ?? 0) >= qty);
const lvOk = lv >= r.levelReq;
const placeOk = CRAFT_PLACES[skillId].includes(roomId);
return (
<li key={r.id} className={rowClass}>
<div className="flex flex-wrap items-baseline gap-x-2">
<span className="font-bold">{r.name}</span>
<span className="text-xs text-[var(--dim)]">需{sk.name} {r.levelReq} 級（目前 {lv} 級）</span>
</div>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
材料：{mats.map(([id, qty]) => `${ITEMS[id]?.name ?? id} ${game.inventory[id] ?? 0}/${qty}`).join("、")}。{r.desc}
</p>
<button
type="button"
aria-label={`製作${r.name}`}
disabled={busy || !enough || !lvOk || !placeOk}
onClick={() => onCraft(r)}
className="mt-1 rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)] disabled:opacity-40"
>
{busy ? "製作中…" : !placeOk ? `須到${CRAFT_PLACE_LABEL[skillId]}製作` : !lvOk ? `${sk.name}不足 ${r.levelReq} 級` : !enough ? "材料不足" : "開始製作"}
</button>
</li>
);
})}
{heldBlueprints.map((r) => (
<li key={`bp-${r.id}`} className={rowClass}>
<span className="font-bold text-[var(--amber)]">特殊圖紙「{r.name}」</span>
<span className="ml-2 text-xs text-[var(--dim)]">x{game.blueprintItems[r.id]} · 研讀需{sk.name} {r.levelReq} 級（目前 {lv} 級）、讀書識字 40 級（目前 {game.skillLevels.literacy ?? 1} 級）</span>
<button type="button" aria-label={`研讀圖紙${r.name}`} onClick={() => onStudyBlueprint(r)} className="ml-2 rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]">
研讀圖紙
</button>
</li>
))}
{learned && buyable.map((r) => (
<li key={`buy-${r.id}`} className={rowClass}>
<span className="font-bold">{r.name}圖紙</span>
<span className="ml-2 text-xs text-[var(--dim)]">需{sk.name} {r.levelReq} 級 · 向師父{master?.name}購買（{master ? roomNameOf(master.roomId) : ""}）</span>
<button type="button" aria-label={`購買圖紙${r.name}`} onClick={() => onBuyBlueprint(r)} className="ml-2 rounded border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--text)]">
買圖紙（{r.blueprintPrice}兩）
</button>
</li>
))}
</ul>
</div>
);
})}
</div>
);
}

/* ================= 背包 =================
   分類列示：各部位裝備（品質與能力）／藥品／食物飲水／秘笈圖紙／材料雜物。
   裝備可選擇穿戴哪一件（敘述呈現）；食物飲水手動取用，不自動進食。 */
function BagPanel({
game, sect, onUseItem, onUsePotion, onEquipGear, onUnequipGear, onStudyManual, onOpenChest,
}: {
game: GameState;
sect: Sect | null;
onUseItem: (id: string) => void;
onUsePotion: () => void;
onEquipGear: (inst: GearInstance) => void;
onUnequipGear: (inst: GearInstance) => void;
onStudyManual: (skill: Skill) => void;
onOpenChest: () => void;
}) {
const entries = Object.entries(game.inventory).filter(([, n]) => n > 0);
const foodDrink = entries.filter(([id]) => ITEMS[id]?.satiety || ITEMS[id]?.thirst);
const cureItems = entries.filter(([id]) => ITEMS[id]?.cure);
const materials = entries.filter(([id]) => ITEMS[id]?.material);
const miscItems = entries.filter(([id]) => ITEMS[id] && !ITEMS[id]?.satiety && !ITEMS[id]?.thirst && !ITEMS[id]?.cure && !ITEMS[id]?.material);
const manuals = [...(sect ? [...sect.skills, ...qinggongOf(sect)] : []), ...SPECIAL_INNERS]
.filter((sk) => (game.manuals[sk.id] ?? 0) > 0);
const blueprintHeld = RECIPES.filter((r) => (game.blueprintItems[r.id] ?? 0) > 0);

const sectionTitle = "mt-4 text-sm font-bold text-[var(--cyan)]";
const rowClass =
"flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2";
const emptyRow = (text: string) => (
<li className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-3 py-2 text-sm text-[var(--dim)]">
{text}
</li>
);
const gearRow = (inst: GearInstance) => {
const equipped = isEquipped(game, inst);
return (
<li key={inst.uid} className={rowClass}>
<span className={`font-bold ${QUALITY_COLOR[inst.quality]}`}>【{QUALITY_LABEL[inst.quality]}】{inst.name}</span>
<span className="text-xs text-[var(--dim)]">{GEAR_SLOT_LABEL[inst.slot]} · {gearInstanceText(inst)} · 賣價 {inst.sellPrice} 兩</span>
{equipped && <span className="text-xs font-bold text-[var(--accent)]">● 穿戴中</span>}
{equipped ? (
<button
type="button"
aria-label={`脫下${inst.name}`}
onClick={() => onUnequipGear(inst)}
className="ml-auto rounded border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--text)]"
>
脫下
</button>
) : (
<button
type="button"
aria-label={`穿戴${inst.name}`}
onClick={() => onEquipGear(inst)}
className="ml-auto rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]"
>
{inst.slot === "weapon" ? "拿起" : inst.slot === "necklace" || inst.slot === "ring" ? "戴上" : "穿上"}
</button>
)}
</li>
);
};
const slotSections: { slot: GearSlot; icon: string; empty: string }[] = [
{ slot: "weapon", icon: "🗡", empty: "背包裡沒有武器。去鐵匠鋪買、回師門兌換、打人型怪掉落，或學鍛造自己打。" },
{ slot: "clothes", icon: "👕", empty: "背包裡沒有衣服。去鐵匠鋪買、學裁縫縫製，或打人型怪掉落。" },
{ slot: "pants", icon: "👖", empty: "背包裡沒有褲子。去市集買或學裁縫縫製。" },
{ slot: "shoes", icon: "👟", empty: "背包裡沒有鞋子。去市集買快靴。" },
{ slot: "helmet", icon: "⛑", empty: "背包裡沒有頭盔。去鐵匠鋪買皮盔。" },
{ slot: "gloves", icon: "🧤", empty: "背包裡沒有手套。去市集買布手套。" },
{ slot: "necklace", icon: "📿", empty: "背包裡沒有項鍊。打野獸掉落獸牙項鍊，或學巧匠製作（飾品加屬性不加防禦）。" },
{ slot: "ring", icon: "💍", empty: "背包裡沒有戒指。戒指可同時戴兩個，學巧匠製作或向商人買。" },
];

return (
<div>
<h2 className="text-base font-bold text-[var(--accent)]">背包</h2>
<p className="mt-1 text-xs leading-5 text-[var(--dim)]">
飽食 {Math.round(game.satiety)}／100{game.satiety <= 30 ? "——腹中空空，快吃點東西" : ""}；口渴值 {Math.round(game.thirst)}／100（越高越不渴）{game.thirst <= 30 ? "——口乾舌燥，快喝點水" : ""}；銀兩 {game.silver}。
裝備分武器、衣服、褲子、鞋子、頭盔、手套、項鍊、戒指（可戴兩個）八個部位，每件有品質與能力，穿戴才生效。賣東西去找商人按「賣東西」。
</p>
{game.statuses.length > 0 && (
<p className="mt-1 text-xs font-bold text-[var(--red)]">
異常狀態：{game.statuses.map((st) => STATUS_LABEL[st.type]).join("、")}
{hasStatus(game.statuses, "poison") ? "（服解毒丹解毒）" : ""}
{hasStatus(game.statuses, "bleed") ? "（金創藥／止血散止血）" : ""}
{hasStatus(game.statuses, "internal") ? "（打坐運轉週天或養氣丹）" : ""}
{hasStatus(game.statuses, "paralyze") ? "（過一會兒自解）" : ""}
</p>
)}

{slotSections.map(({ slot, icon, empty }) => {
const items = game.gearBag.filter((inst) => inst.slot === slot);
return (
<div key={slot}>
<h3 className={sectionTitle}>{icon} {GEAR_SLOT_LABEL[slot]}{slot === "ring" ? "（可戴兩個）" : ""}</h3>
<ul className="mt-1.5 space-y-1.5">
{items.map(gearRow)}
{items.length === 0 && emptyRow(empty)}
</ul>
</div>
);
})}

<h3 className={sectionTitle}>💊 藥品</h3>
<ul className="mt-1.5 space-y-1.5">
<li className={rowClass}>
<span className="font-bold">金創藥</span>
<span className="text-xs text-[var(--dim)]">x{game.potions} · 回復氣血約 45%，同時止血</span>
{game.potions > 0 && (
<button type="button" onClick={onUsePotion} className="ml-auto rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]">
服用
</button>
)}
</li>
{cureItems.map(([id, n]) => {
const item = ITEMS[id];
if (!item) return null;
return (
<li key={id} className={rowClass}>
<span className="font-bold">{item.name}</span>
<span className="text-xs text-[var(--dim)]">x{n} · {item.desc}</span>
<button type="button" aria-label={`使用${item.name}`} onClick={() => onUseItem(id)} className="ml-auto rounded border border-[#3fb950] px-2.5 py-1 text-xs font-bold text-[#3fb950]">
使用
</button>
</li>
);
})}
</ul>

<h3 className={sectionTitle}>🍞 食物飲水</h3>
<ul className="mt-1.5 space-y-1.5">
{foodDrink.map(([id, n]) => {
const item = ITEMS[id];
if (!item) return null;
return (
<li key={id} className={rowClass}>
<span className="font-bold">{item.name}</span>
<span className="text-xs text-[var(--dim)]">x{n} · {item.desc}</span>
<button
type="button"
aria-label={`${item.satiety ? "吃" : "喝"}${item.name}`}
onClick={() => onUseItem(id)}
className="ml-auto rounded border border-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]"
>
{item.satiety ? "吃" : "喝"}
</button>
</li>
);
})}
{foodDrink.length === 0 && emptyRow("背包裡沒有食物飲水。去客棧或市集買饅頭、水囊吧。")}
</ul>

<h3 className={sectionTitle}>📜 秘笈與圖紙</h3>
<ul className="mt-1.5 space-y-1.5">
{manuals.map((sk) => (
<li key={sk.id} className={rowClass}>
<span className="font-bold">{sk.name}秘笈</span>
<span className="text-xs text-[var(--dim)]">
x{game.manuals[sk.id]} · 研讀需讀書識字 {sk.literacyReq} 級（目前 {game.skillLevels.literacy ?? 1} 級）
</span>
<button
type="button"
aria-label={`研讀${sk.name}秘笈`}
onClick={() => onStudyManual(sk)}
className="ml-auto rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]"
>
研讀
</button>
</li>
))}
{blueprintHeld.map((r) => (
<li key={r.id} className={rowClass}>
<span className="font-bold text-[var(--amber)]">特殊圖紙「{r.name}」</span>
<span className="text-xs text-[var(--dim)]">x{game.blueprintItems[r.id]} · 到「製作」頁研讀（有學習門檻）</span>
</li>
))}
{manuals.length === 0 && blueprintHeld.length === 0 && emptyRow("背包裡沒有秘笈或圖紙。回師門以貢獻兌換秘笈，或打怪、探洞穴碰運氣。")}
</ul>

<h3 className={sectionTitle}>🧰 材料雜物</h3>
<ul className="mt-1.5 space-y-1.5">
{(game.inventory.treasure_chest ?? 0) > 0 && (
<li className={rowClass}>
<span className="font-bold text-[var(--amber)]">上鎖的寶箱</span>
<span className="text-xs text-[var(--dim)]">x{game.inventory.treasure_chest} · {ITEMS.treasure_chest?.desc}</span>
<button type="button" onClick={onOpenChest} className="ml-auto rounded border border-[var(--amber)] px-2.5 py-1 text-xs font-bold text-[var(--amber)]">
開啟寶箱
</button>
</li>
)}
{materials.map(([id, n]) => {
const item = ITEMS[id];
if (!item) return null;
return (
<li key={id} className={rowClass}>
<span className="font-bold">{item.name}</span>
<span className="text-xs text-[var(--dim)]">x{n} · {item.desc} 賣價 {sellPriceOfItem(id)} 兩。</span>
</li>
);
})}
{miscItems.map(([id, n]) => {
const item = ITEMS[id];
if (!item) return null;
return (
<li key={id} className={rowClass}>
<span className="font-bold">{item.name}</span>
<span className="text-xs text-[var(--dim)]">x{n} · {item.desc}</span>
</li>
);
})}
{materials.length === 0 && miscItems.length === 0 && (game.inventory.treasure_chest ?? 0) <= 0 && emptyRow("沒有材料雜物。打野外怪物會掉落材料，依怪物種類分配。")}
</ul>
</div>
);
}

/* ================= 狀態 ================= */

function StatusPanel({
game, sect, onUsePotion, onReset, resetting,
}: {
game: GameState;
sect: Sect | null;
onUsePotion: () => void;
onReset: () => void;
resetting: boolean;
}) {
const [confirmReset, setConfirmReset] = useState(false);
const slotText = (id: string | null) => {
if (!id) return "未裝備";
const sk = skillOf(sect, id);
return `${sk?.name ?? id} ${game.skillLevels[id] ?? 1}級`;
};
const curMission = game.sectMission ? missionOf(game.sectMission.id) : undefined;
const gearSlotText = (slot: EquipSlot) => {
const inst = equippedInstance(game, slot);
return inst ? `【${QUALITY_LABEL[inst.quality]}】${inst.name}` : "無";
};
/* 狀態欄只留數值，一目了然；各數值的說明寫在江湖手冊「狀態欄怎麼看」。 */
const rows: [string, string][] = [
["姓名", game.name],
["性別", game.gender === "female" ? "女" : game.gender === "male" ? "男" : "未選"],
["門派", sect ? sect.name : "無門無派"],
...(sect
? ([
["階級", rankNameOf(game.sectContributionTotal)],
["可用貢獻", String(game.sectContribution)],
["累計貢獻", String(game.sectContributionTotal)],
["門派任務", curMission && game.sectMission ? `${curMission.name} ${game.sectMission.progress}/${curMission.need}` : "無"],
] as [string, string][])
: []),
["歷練值", String(lilianOf(game))],
["氣血", `${game.hp}／${maxHpOf(game)}`],
["內力", `${game.mp}／${maxMpOf(game)}`],
["飽食", `${Math.round(game.satiety)}／100`],
["口渴值", `${Math.round(game.thirst)}／100`],
["臂力", String(game.attrs.str)],
["身法", String(game.attrs.agi)],
["根骨", String(game.attrs.con)],
["悟性", String(game.attrs.wit)],
["銀兩", String(game.silver)],
["金創藥", `${game.potions} 包`],
["解毒丹", `${game.inventory.antidote ?? 0} 顆`],
...EQUIP_SLOTS.map((slot) => [EQUIP_SLOT_LABEL[slot], gearSlotText(slot)] as [string, string]),
["異常狀態", game.statuses.length ? game.statuses.map((st) => STATUS_LABEL[st.type]).join("、") : "無"],
["裝備總攻防", `攻擊+${gearStats(game).atk} 防禦+${gearStats(game).def}`],
["出招模式", game.disarmedRounds > 0 ? "兵器被拆卸（拳腳應戰）" : game.weaponMode === "fist" ? "拳腳" : "兵器"],
["劍法欄位", slotText(game.equipped.sword)],
["刀法欄位", slotText(game.equipped.blade)],
["棍棒法欄位", slotText(game.equipped.staff)],
[FIST_SLOT_NAME, slotText(game.equipped.fist)],
["暗器欄位", slotText(game.equipped.dart)],
["招架欄位", slotText(game.equipped.parry)],
["身法欄位", slotText(game.equipped.dodge)],
["內功心法欄位", slotText(game.equipped.inner)],
["已領悟殺招", `${Object.keys(game.killMoves ?? {}).length} 門`],
["地圖標示", game.mapMarker ? roomNameOf(game.mapMarker) : "無"],
["週天進度", `${fmtProf(game.zhoutianProgress)}／${zhoutianNeed(game.innerCapBonus)}`],
["內力上限突破", `+${game.innerCapBonus}／${mpCapBonusMax(game)}`],
["自動吃藥", game.autoPotionThreshold === 0 ? "關閉" : `氣血 ≤ ${game.autoPotionThreshold}%`],
["擊敗敵人", `${game.kills} 名`],
["剿匪任務", game.questStage === 0 ? "未接" : game.questStage === 1 ? `${game.questProgress}/${4 + game.questRound}` : "待交付"],
];
return (
<div>
<h2 className="text-base font-bold text-[var(--accent)]">人物狀態</h2>
<dl className="mt-2 grid grid-cols-2 gap-x-6 text-sm">
{rows.map(([k, v]) => (
<div key={k} className="flex justify-between gap-3 border-b border-[var(--border)] py-1.5">
<dt className="shrink-0 text-[var(--dim)]">{k}</dt>
<dd className="text-right font-bold">{v}</dd>
</div>
))}
</dl>
<div className="mt-3 flex flex-wrap gap-2">
{game.potions > 0 && <ActionBtn label={`服金創藥（剩 ${game.potions}）`} onClick={onUsePotion} />}
{!confirmReset ? (
<button
type="button"
onClick={() => setConfirmReset(true)}
className="rounded-[var(--radius)] border border-[var(--red)] px-3 py-1.5 text-sm text-[var(--red)]"
>
刪角重練
</button>
) : (
<>
<span className="self-center text-sm text-[var(--red)]">確定刪除「{game.name}」重新創角？進度將消失。</span>
<button
type="button"
disabled={resetting}
onClick={onReset}
className="rounded-[var(--radius)] bg-[var(--red)] px-3 py-1.5 text-sm font-bold text-white disabled:opacity-50"
>
確定刪除
</button>
<ActionBtn label="取消" onClick={() => setConfirmReset(false)} />
</>
)}
</div>
</div>
);
}

/* ================= 創角 ================= */


/* ================= 江湖手冊（教學手冊） =================
   記載新手教學與各門派基本武學/介紹/入門方式；
   高級武學只以傳聞帶過，保留探索神秘感。 */
function ManualModal({ onClose }: { onClose: () => void }) {
useEffect(() => {
const onKey = (e: globalThis.KeyboardEvent) => {
if (e.key === "Escape") onClose();
};
window.addEventListener("keydown", onKey);
return () => window.removeEventListener("keydown", onKey);
}, [onClose]);
const h = "mt-4 text-base font-bold text-[var(--accent)]";
const p = "mt-1 text-sm leading-6 text-[var(--dim)]";
return (
<div
className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-3 pb-safe sm:items-center"
role="dialog"
aria-modal="true"
aria-label="江湖手冊"
onClick={onClose}
>
<div
className="max-h-[94dvh] w-full max-w-2xl overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)]"
onClick={(e) => e.stopPropagation()}
>
<div className="flex items-center gap-3">
<h2 className="shrink-0 whitespace-nowrap text-lg font-bold text-[var(--amber)]">📖 江湖手冊</h2>
<span className="hidden text-xs text-[var(--dim)] sm:inline">新手教學 · 十大門派基本武學</span>
<button
type="button"
onClick={onClose}
aria-label="關閉江湖手冊"
className="ml-auto w-[76px] shrink-0 whitespace-nowrap rounded-[var(--radius)] border border-[var(--border)] px-2 py-1.5 text-sm font-bold"
>
✕ 關閉
</button>
</div>

<h3 className={h}>一、初入江湖：無門無派</h3>
<p className={p}>
創角先選性別（男／女，影響稱呼與門派收徒，不影響數值強弱：少林只收男弟子、峨嵋與古墓只收女弟子，其餘七派男女都收；逍遙派另需悟性 16 與珍瓏棋局奇遇，不是走過去就能拜），再把 20 點自由點分配到臂力、身法、根骨、悟性（底子各 10，單項上限 20）：臂力影響攻擊，身法影響閃躲與攻擊速度，根骨影響氣血與內力成長，悟性影響熟練度與領悟。你開局是無門無派的江湖散人，只會基本拳腳與基礎身法。想學門派武功，必須親自走到門派山門，向接引弟子申請拜入，先成為「外門弟子」——沒有人會在你出生時替你選門派。入門後找外門教頭學基礎武功，找傳功長老與掌門學更高階功法與輕功，找執事弟子接門派任務，找藏經閣／庫房執事兌換秘笈與裝備。
</p>

<h3 className={h}>二、移動與地圖</h3>
<p className={p}>
用主畫面右邊的羅盤按鈕（右手操作）或指令 n／e／s／w（北／東／南／西）移動；指令列可收合，把版面讓給對話框。「江湖」頁小地圖常駐顯示鄰近地點、你的位置、🎯 任務目標與 📍 你標記的地點，點相鄰格可直接移動。「世界地圖」依區域分頁（青石鎮、嵩山、雪山、荒漠、終南山、青蘆湖、蜀地、洛水、擂鼓山等），可看你的位置與各處兇險程度；沒去過的地方霧化顯示「？」，只知區域與兇險，探索過才亮起（任務🎯與標記📍不受霧化影響，不會迷路）：點地點可「標記此地」，小地圖會顯示方位箭頭、距離與下一步方向，照著自己走過去（到達自動清除），不強迫自動尋路；也可點遠處地點自動尋路前往。🎯 標記目前任務目標，主畫面上方也有一行目前目標。對話往上捲看前文時會暫停自動捲動，按「回到底部」再跟上最新訊息。江湖人不看人物等級——地圖只標兇險程度（平安、微險、小險、兇險、大兇、絕險），不寫怪物強弱，保留一點神秘；判斷標準是你的「歷練值」：技能每升一級、內力上限每突破一點，歷練值便上升。點地圖地點會以你的歷練值給出模糊判斷（遊刃有餘、勢均力敵、九死一生……），練功前先掂量自己幾斤幾兩。🧗 為需身法／輕功門檻的懸崖險地。
</p>

<h3 className={h}>三、戰鬥與出招欄位（即時自動）</h3>
<p className={p}>
戰鬥即時自動進行，每回合訊息合併成一段，像看小說一樣慢慢讀，敘述逐句上色：你的出招、敵人出招、暴擊、絕招、閃避、招架、拆卸、療傷各有顏色，一眼分得出來。事先在「武功」頁出招欄位用下拉選單選擇已經學會的武功——劍法、刀法、棍棒法、拳掌、暗器、招架、身法、內功心法各一格。武功綁定武器種類：劍法必須裝備劍、刀法裝刀、棍棒法裝棍棒、拳掌空手、暗器裝暗器；換武器就用對應欄位的武功，各自磨練。下拉選單只列已學會且符合該欄位武器種類的武功。單一門派不限一種武器：武當有太極拳也有太極劍法，少林有拳掌也有棍法，丐幫有棒法也有掌法。鐵匠鋪、市集有刀劍棍棒暗器可買，野外也會掉落。招架欄位裝一門戰鬥武功，被攻擊時以該招格擋化解：每種武功招架本事不同，有的擅長招架、攻擊平平，有的重攻輕守（下拉選單會標示傾向），與攻擊欄位自由搭配，走攻守取捨。敵人的傷勢不顯示氣血數字，改以敘述呈現——「看起來腳步虛浮」「氣息奄奄」，讀起來更像小說。戰鬥中不會有人運功療傷：療傷靠自動吃藥（氣血低於設定值自動服金創藥，藥有 10 秒冷卻，不能連嗑）與戰後到「動作」頁打坐運轉週天。你可以隨時在「動作」頁切換兵器／拳腳出招模式；有些招式能拆卸對方兵器，被拆卸者被迫改以拳腳應戰，所以拳法欄位務必先設定好——不過戰鬥一結束，拆卸狀態立即解除，兵器馬上拾回。絕招欄位已取消，改殺招系統：每套攻擊武功練到一定等級門檻後，不會立刻學會殺招，而是在後續實戰使用中機率領悟（不保底，運氣也是實力的一部分），領悟時有小說式敘述。殺招有自己的熟練度與等級，只有觸發時才增加；等級越高觸發機率與傷害越高，發動額外消耗內力（內力不足不觸發）。招架或閃躲成功後下一招反擊，殺招更容易觸發；未領悟只是普通反擊。武功頁會顯示已領悟殺招的等級與熟練度，未領悟只給神秘提示。內力在任何時候都緩慢恢復（包括戰鬥中），打坐運轉週天恢復更快，內功心法也會影響回復。自動吃藥與自動連戰在武功頁調整；自動連戰在氣血偏低或又餓又渴時會自動停戰提示。戰鬥中不能買賣、學藝或打工。
</p>

<h3 className={h}>四、武功進階與前置武學樹：基礎 → 入門 → 進階 → 鎮派</h3>
<p className={p}>
全部招式、武功與技能都採熟練度制度，沒有捷徑：每次使用只增加些微熟練度，累積達到門檻才升一級，上限 300 級。想專心練一門武功，可在武功頁按「自行修煉」進入持續練功模式（動作頁也會顯示修煉中狀態與停練）：修煉慢於實戰，等級低時較快、等級高慢下來，且自己修煉上限 60 級，超過必須靠實戰／實際使用精進，不能掛網練到頂（會消耗飽食與口渴）。每套武功標一到兩個對應屬性（少林重臂力根骨、華山劍法重身法等）：熟練度取得與殺招領悟機率都以悟性為主、對應屬性輔助，約七三比。高階武功有前置武學樹：先學會前置一至兩套武功並練到指定等級，才能學下一套（師父、藏經閣與武功說明都標明前置條件與還差多少）；每套攻擊武功可複合攻擊、招架、異常狀態、攻速等效果。各武功進度可在「武功」頁查看，升級與歷練值等系統訊息以淡色小字顯示。門派武功需基礎武功達 10／30／60 級、輕功需基礎身法達 10／30／60 級，並達階級、貢獻與前置武功門檻，才能找師長教導（耗貢獻＋銀兩束脩），或以貢獻兌換秘笈研讀；學會後自動裝備到對應武器欄位。
</p>

<h3 className={h}>五、基礎身法與輕功</h3>
<p className={p}>
基礎身法是人人可練的步法根基：移動、戰鬥中成功閃避、逃跑、苦練都會增加其熟練度（依悟性換算），累積達門檻升級。等級越高，閃避率與逃跑成功率越高。拜入門派後，基礎身法達門檻即可學各派專屬輕功（入門輕功見下方各派介紹；更高深的輕功，江湖上只有傳聞）。輕功要裝備在身法欄位才生效，學會後才會出現在下拉選單裡。內功心法同理：一般吐納人人會；每一家門派有多種自己的內功心法（少林有易筋經、洗髓經等），各有複合特色、不是單一取向（防禦／療傷／回復／攻擊／氣血／招架／抗異常等組合），較高階心法需先學會前置一至兩種心法並練到等級。修習後裝備到內功心法欄位，戰鬥運轉與打坐增加其熟練度。江湖傳聞，內力修到極致或能臻至先天境界、以武入道——那是後話，先把武俠練好。打坐不只是回復：持續打坐會運轉週天、累積週天進度，滿一週天便突破內力最大值，內力上限永久 +1，突破時江湖訊息會提示；悟性越高、裝備的心法等級越高（門派內功快於一般吐納），週天累積越快。突破越多，下一週天所需進度越多，且累計突破有上限（隨歷練值提高），不會無上限成長。週天進度與上限成長可在「狀態」頁查看，氣血內力回滿後仍可繼續打坐運轉週天。
</p>

<h3 className={h}>六、懸崖險地</h3>
<p className={p}>
輕功／身法門檻只用於更高級地圖與險地，永遠不會擋住進出自己門派、學基本武功、接任務、找 NPC：竹林南邊的幽谷需基礎身法 15 級或門派入門輕功；華山絕壁需基礎身法 30 級或入門輕功（華山弟子進出自家絕壁不受阻）；思過崖需基礎身法 60 級或門派進階輕功；嵩山、武當、峨嵋、丐幫、雪山、明教、古墓、唐門、逍遙各派後山同理，本門弟子進出自家後山不受阻；荒漠古墓口需基礎身法 40 級或入門輕功，青蘆湖心小島需基礎身法 45 級或進階輕功踏水登島。門派主線（山門、外院、正堂、演武場、藏經閣、學基本武功、接任務）永遠不受門檻阻擋。未達門檻會被擋下並提示還差多少；回程不受阻，不會卡死。險地裡有更好的草藥與更強的敵人。
</p>

<h3 className={h}>七、讀書識字與秘笈</h3>
<p className={p}>
秘笈看不懂等於廢紙。讀書識字必須先花 20 兩銀子到青石書院找老夫子啟蒙，之後才能自主讀書練習（也可花銀兩請夫子授課加速）。研讀入門／進階／鎮派秘笈需讀書識字達 10／40／90 級，並須滿足該武功的前置條件。秘笈以門派貢獻向藏經閣兌換，山賊、山賊頭目與洞穴寶箱也可能搜出。讀書識字與開鎖同屬「生活技能」，與戰鬥技能分開列在「武功」頁；開鎖須到鎮西巷口向老乞丐拜師學習，不能天生就會。
</p>

<h3 className={h}>八、門派階級與貢獻</h3>
<p className={p}>
階級由累計門派貢獻決定：外門弟子（0）→ 內門弟子（60）→ 精英弟子（180）→ 核心弟子（420）→ 親傳弟子（900）。入門武功與入門輕功需內門弟子，進階需精英弟子，鎮派武功需核心弟子；內功心法與高級裝備同樣有階級門檻。貢獻需求不高，高階武功主要卡前置武功等級與藏經閣／師父地位，學遍各家是探索、不是刷貢獻苦工。想退出門派，回師門向掌門辭行即可：貢獻與累計貢獻清除歸零、階級重置，所學武功保留；日後可以重新加入原門派（貢獻從零開始，隱藏功法不會回不來），也可以改投其他門派，盡情體會各家優缺點。
</p>
<p className={p}>
門派貢獻的主要來源是門派任務：回到師門，在「江湖」頁下方直接找執事弟子接取——任務依你的階級身份提供，不會把全部任務列出來（外門弟子做雜役、送信、巡山、驅趕野狗，階級越高任務越重）。完成後回師門向執事弟子回報，獲得貢獻並附帶銀兩，任務可重複接取；任務途中偶爾會遇到小抉擇，不同選擇有不同結果。學藝與兌換也一樣在師門找人：找外門教頭學基礎武功、找傳功長老與掌門學更高階功法（依階級提供）、找藏經閣／庫房執事兌換秘笈、裝備與金創藥。外院打工也能得一點貢獻，但有上限，想晉升還是得靠任務。花掉貢獻不會降低階級（階級看累計）。
</p>

<h3 className={h}>九、打工、商店與吃喝</h3>
<p className={p}>
新手缺銀兩，就去打工：鐵匠鋪幫忙打鐵、客棧跑堂、藥鋪搗藥、市集扛貨、武館陪練、書院抄書；拜入門派後，各派外院也有活計，本門弟子另得門派貢獻（有上限）。打工、採藥與師門勤務都需要一點時間，不能連點刷；也會消耗飽食與口渴。這些地方同時能跟老闆買用品：鐵匠鋪買兵器護具、藥鋪買金創藥、市集買乾糧水囊與撬鎖鐵絲、客棧與門派外院買食物飲水。
</p>
<p className={p}>
飽食與口渴同速、只依行動緩慢下降（移動、戰鬥、打工、練功才扣），不隨現實時間衰減——看手冊、讀前文不會餓。降到一定程度會以文字提醒，主畫面也會出現吃喝快捷按鈕；太餓招式無力，太渴內力回復變慢，餓渴到極點流失氣血。食物飲水手動取用，不自動進食——乾糧水囊記得帶夠。背包依武器、衣服、褲子、鞋子、頭盔、手套、項鍊、戒指、藥品、食物飲水、秘笈圖紙、材料雜物分類列示，每件裝備看得到品質與能力；各部位可以在背包選擇穿戴哪一件（屬性只計算穿戴中的那一件），拿起武器、穿上衣物、戴上飾品、吃東西喝水服藥，對話框都會有小說式敘述——你看到的是「你拿起了精鋼長劍」，將來同地圖的其他玩家看到的則是「某某某拿起了精鋼長劍」。
</p>

<h3 className={h}>十、野外奇遇：洞穴、地道與寶箱</h3>
<p className={p}>
在野外移動或擊殺怪物時，有低機率（約 7%）發現洞穴或地道——先以描述告知你，等你選擇是否進入；剛離開或拒絕洞穴後，接下來一段路不會再觸發，奇遇貴在稀有。洞穴有不同主題：獸穴、廢棄礦坑、地下水洞、山賊藏寶洞、古墓地道、前輩洞府。越難觸發的洞穴（尋常、難得、稀有、傳說），獎勵越好、怪物也越強；但怪物強度以該地圖原本的兇險程度為基礎加成，不會跳級把你秒殺。洞穴內會隱藏原地圖的移動羅盤與世界地圖。
</p>
<p className={p}>
洞內深處有寶箱，擊敗盤踞的怪物才能開啟。寶箱可能上鎖：內力深厚者可以直接以內力震開，學過開鎖技能（生活技能，向鎮西巷口老乞丐拜師）的人可以慢慢撬開，兩種方式並存。離開洞穴後洞口便會崩塌，未開的寶箱就找不回來了——進洞前先想清楚。
</p>

<h3 className={h}>十之一、江湖劇情與藏經閣</h3>
<p className={p}>
江湖處處有故事：寒松驛「雪夜尋刀」、終南山「寒玉之約」與「松林劍痕」、唐家堡外鎮「蜀道毒霧」、黃沙驛「光明頂烽火」與「瀚海商隊」、洛水渡口「珍瓏棋局」與「洛水鏢局」、青蘆鎮「青蘆湖水匪」與「湖心奇遇」，共十條劇情線。每條多段推進、含抉擇分支，NPC 對話隨進度變化；接取後主畫面目標列、小地圖與世界地圖都有🎯標記與「前往」按鈕，獎勵有銀兩、材料、秘笈線索、圖紙與奇遇。逍遙派入門的奇遇線索，正是解開珍瓏棋局（另需悟性 16）。傳聞武道極致可臻先天、以武入道，特殊內功與古煉丹爐都帶著那個影子——現在先把武俠練好，修仙是後話。
</p>
<p className={p}>
十大門派各有藏經閣（山門附近，門派內多個地圖：山門／外院／正堂／演武場／藏經閣／後山），依門派地位分層開放：一層入門功法需內門弟子、二層進階需精英弟子、三層鎮派與高階生活典籍需核心弟子。未達階級會明確標示需要什麼階級、還差多少累計貢獻，不會只顯示空白。高階生活圖紙學一次永久、非消耗品，製作仍須到特定場合（鍛造、煉藥、裁縫、巧匠各有場合，新城鎮與各派外院也有製作點、打工點與商店，刀劍棍棒暗器與食物飲水藥品都買得到）。
</p>

<h3 className={h}>十一、十大門派介紹與基本武學</h3>
<p className={p}>
以下只記載各派基本武學與入門方式。更高階的武功與輕功，江湖上只有傳聞——入門之後，親自探索吧。
</p>
<ul className="mt-2 space-y-2">
{SECTS.map((s) => (
<li key={s.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2">
<p className="font-bold text-[var(--accent)]">
{s.name}
<span className="ml-2 text-xs font-normal text-[var(--dim)]">
{s.hallName} · 掌門 {s.master} · 兵器 {s.weapon} · 特長 {s.trait}
</span>
</p>
<p className={p}>{s.desc}</p>
<p className={p}>
基本武學：{foundationSkill(s).name}（基礎根基，找{s.npcs.teacher}學）、
{s.skills[0]?.name}（入門武功，{s.skills[0]?.desc}）、
{qinggongOf(s)[0]?.name}（入門輕功，{qinggongOf(s)[0]?.desc}）
內功入門為「{s.inner}」，精英弟子後可修習。
</p>
<p className={p}>高級武學傳聞：{s.rumor}</p>
<p className="mt-1 text-sm leading-6 text-[var(--cyan)]">
入門方式：前往{s.hallName}（{s.locationHint}），向{s.npcs.guide}申請拜入，從外門弟子做起。{sectGenderLockText(s.id)}{s.id === "xiaoyao" ? "逍遙派另需悟性達 16 並解開珍瓏棋局奇遇（洛水渡口擺棋老人劇情），不是走過去就能拜。" : ""}
</p>
</li>
))}
</ul>

<h3 className={h}>十二、裝備部位、品質與怪物分級掉落</h3>
<p className={p}>
裝備分八個部位獨立穿戴：衣服、褲子、鞋子、頭盔、手套、項鍊、戒指（可同時戴兩個），加上武器。每件防具只加一點防禦，飾品不加防禦、改加臂力身法等屬性，穿滿有感但不會變成打不動。背包裡每件裝備都看得到品質（普通、精良、稀有、極品）與能力，稀有以上還可能帶附加能力（暴擊、閃避、氣血上限、異常防護等）。
</p>
<p className={p}>
野外怪物強度隨機分三檔：普通、精英（約一成）、低機率遇到 Boss（像野狼、精英野狼、狼王）。精英與 Boss 出現時名字與敘述明顯不同，自動連戰與自動尋路遇到牠們會停下來提示，打不打、要不要跑由你決定。掉落不是每次必掉，銀兩也不是必掉；什麼都沒掉時會以小說式敘述帶過（例如「這山賊窮得可憐，翻遍全身也沒留下什麼」）。掉落依怪物種類合理分配：人型怪掉武器衣物與銀兩，野獸掉皮毛獠牙，小型野獸掉犬牙與小飾品，毒物掉毒牙、蛇膽、蛛絲、毒囊——不會從狼身上搜出長劍。裝備掉率壓得很低，撿到才有價值；品質依分級：普通怪只掉普通／精良，精英掉精良／稀有，極品裝備只在 Boss 身上掉落。野外還可能掉落上鎖的寶箱與特殊圖紙。戰鬥平衡上，同程度的普通怪認真打要交手十來回合、打完掉一截氣血；精英明顯吃力，準備不足最好跑；Boss 前期基本打不贏，看到就繞路。
</p>

<h3 className={h}>十三、生活技能製作（圖紙制）</h3>
<p className={p}>
生活技能有讀書識字、開鎖，加上製作四門：鍛造（鐵匠鋪老周）、裁縫（市集裁縫娘）、煉藥（藥鋪老郎中）、巧匠（鎮西巷口老乞丐）。製作採圖紙制：初階圖紙拜師時傳授，進階圖紙向師父購買，特殊圖紙只在野外 Boss 與寶箱掉落，且有學習門檻（技能等級＋讀書識字 40 級）。圖紙學一次永久學會、非消耗品，有材料可一直製作。武俠階段製作必須到特定場合：鍛造到鐵匠鋪、煉藥到藥鋪、裁縫到市集裁縫攤、巧匠到鎮西巷口，不能隨身開表單製作（傳聞修仙之人有煉丹爐等法器可隨地煉製，那是後話）。熟練度到 30 級會有瓶頸，必須找更厲害的師父指點才能再提升，80 級再找宗師——各階段師父在哪，「製作」頁與各技能說明都寫明了。製成品有品質，技能越高成功率越高、品質越好，極品靠製作也做得出來；做失敗材料損耗一部分。材料可打怪掉落，也可向商人買賣：商人處按「買東西」才展開商品、「賣東西」賣材料與裝備，不會把全部商品攤開來。
</p>

<h3 className={h}>十四、異常狀態與防護</h3>
<p className={p}>
四種異常狀態：中毒（毒蛇、毒蜘蛛咬傷，持續掉氣血，服解毒丹解除；戰鬥結束後仍會慢慢掉，逼你吃藥或回鎮上）、流血（被利器重創，持續掉血，金創藥或止血散止血）、內傷（被內力震傷，內力回復變慢，打坐運轉週天慢慢養好或服養氣丹）、麻痺點穴（出招變慢、閃躲招架下降，過一段時間自動解）。同一時間最多中兩種，不會疊太兇；狀態以敘述提醒，主畫面上方也有標示，自動吃藥設定另有「自動解毒」選項。
</p>
<p className={p}>
異常狀態融入武功，依性質合理分配：刀法比較容易造成流血、暗器淬毒附加中毒、拳掌內功容易震出內傷、指法點穴容易麻痺，敵人的武功也一樣，玩家和怪物都能中招。也有異常防護：峨嵋九陽功抗毒、易筋經護脈、純陽無極功定穴；傳說中的九陰真經殘卷免疫點穴、九陽神功殘卷免疫內傷——但這類特殊武功極難取得，只在傳說洞穴與 Boss 身上有極低機率出現秘笈，研讀門檻也高。招架與閃躲成功都會增加對應武功的熟練度；拆卸兵器的機率已經下調，不再動不動就打落兵器。
</p>

<h3 className={h}>十五、狀態欄怎麼看</h3>
<p className={p}>
「狀態」頁只留數值，說明都在這裡。歷練值：江湖人不看人物等級，技能每升一級、內力上限每突破一點，歷練值便上升；地圖兇險程度以歷練值對照判斷。階級與貢獻：累計貢獻決定階級（外門 0、內門 60、精英 180、核心 420、親傳 900），可用貢獻拿來學功法、兌換秘笈與裝備，花掉不降階級；退出門派貢獻歸零，可再加入原門派或改投他派。氣血歸零會被抬回客棧並遺失部分銀兩；內力是出招的本錢，招式越熟練耗內力越多。飽食與口渴值（越高越不渴）只依行動緩慢下降，太餓招式無力、太渴內力回復變慢，餓渴到極點流失氣血。
</p>
<p className={p}>
四維屬性：臂力影響招式傷害；身法影響閃避、暴擊、逃跑與攻擊速度（身法越高，戰鬥中越有機會連出第二招）；根骨影響氣血上限、受傷減免與內力成長；悟性影響熟練度取得與殺招領悟（以悟性為主、武功對應屬性輔助，約七三比）與內力上限。創角底子各 10、自由點 20、單項上限 20。拜入門派、拿起武器、穿戴各部位裝備都會提升屬性——裝備屬性只計算目前穿戴中的各部位（衣服、褲子、鞋子、頭盔、手套、項鍊、戒指兩個），在背包換用即可；飾品不加防禦、改加屬性。出招模式分兵器與拳腳，在「動作」頁切換；兵器被拆卸時被迫拳腳應戰，戰鬥結束立即拾回。各欄位顯示目前裝備的武功與等級：劍法／刀法／棍棒法／拳掌／暗器欄位依手上武器決定出招，招架欄位決定被攻擊時的格擋本事（擅長招架的功夫守勢上乘、重攻輕守的功夫攻擊凌厲），身法欄位影響閃避與險地通行，內功心法欄位影響內力上限、回復與心法特色。絕招欄位已取消，改殺招系統（見第三節）。戰鬥敘述只顯示你這一下被扣多少血，不重複顯示氣血比例（上方介面已有）。
</p>
<p className={p}>
週天進度與內力上限突破：在「動作」頁打坐運轉週天，累積週天進度，滿一週天內力上限永久 +1；突破越多下一週天所需進度越多，累計突破有上限（隨歷練值提高）。悟性越高、裝備的心法等級越高（門派內功快於一般吐納），週天累積越快。自動吃藥在「武功」頁設定，氣血低於門檻自動服金創藥，冷卻 10 秒。
</p>

<h3 className={h}>十六、指令一覽</h3>
<p className={p}>
n／e／s／w 或 北／東／南／西：移動。look／看：看四周。map／地圖：世界地圖。manual／手冊：本手冊。action／動作：動作頁（打坐運轉週天等自身動作）。bag／背包：背包。kill／攻擊：攻擊敵人。flee／逃跑：逃離戰鬥。拳腳／兵器：切換出招模式。eat／吃：吃背包裡的食物。drink／喝：喝水。work／打工：在打工點幹活賺銀兩。enter／進洞：進入發現的洞穴。leave／出洞：離開洞穴。dazuo／打坐：打坐運功。study／讀書：讀書練習（需先啟蒙）。heal／吃藥：服金創藥。help／幫助：指令說明。也可以直接點按鈕。
</p>
<p className={p}>進度自動存檔。「狀態」頁可刪角重練，重新體驗無門無派闖江湖。</p>
</div>
</div>
);
}

/* 舊存檔一次性補選：性別與 20 點自由點補分配，進度不損失 */
function LegacySetupModal({
game, onDone, onLater,
}: {
game: GameState;
onDone: (gender: Gender, alloc: Record<AttrKey, number>) => void;
onLater: () => void;
}) {
const [gender, setGender] = useState<Gender | null>(game.gender ?? null);
const [alloc, setAlloc] = useState<Record<AttrKey, number>>({ str: 0, agi: 0, con: 0, wit: 0 });
const [error, setError] = useState("");
const needAlloc = !game.attrAllocDone;
/* 公平補點：目前屬性含門派加成，先扣除門派加成看底子總量，
   只補到與新角色相同總量（底子 40 + 自由點 20 = 60），單項底子不超過 20。 */
const sectBonus = game.sect ? sectOf(game.sect).bonus : { str: 0, agi: 0, con: 0, wit: 0 };
const baseSum = (Object.keys(ATTR_LABEL) as AttrKey[]).reduce((acc, k) => acc + game.attrs[k] - sectBonus[k], 0);
const supplementTotal = Math.max(0, Math.min(20, 60 - baseSum));
const capOf = (k: AttrKey) => Math.max(0, 20 + sectBonus[k] - game.attrs[k]);
const used = alloc.str + alloc.agi + alloc.con + alloc.wit;
const left = supplementTotal - used;
const bump = (k: AttrKey, d: number) => {
setAlloc((a) => {
const next = Math.max(0, Math.min(capOf(k), a[k] + d));
if (d > 0 && left <= 0) return a;
return { ...a, [k]: next };
});
setError("");
};
return (
<div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-3 pb-safe sm:items-center" role="dialog" aria-modal="true" aria-label="補齊性別與屬性">
<div className="max-h-[94dvh] w-full max-w-xl overflow-y-auto rounded-[var(--radius)] border border-[var(--amber)] bg-[var(--surface)] p-4 text-[var(--text)]">
<h2 className="text-lg font-bold text-[var(--amber)]">江湖新規矩：補齊性別與屬性底子</h2>
<p className="mt-1 text-sm leading-6 text-[var(--dim)]">
新版創角多了性別選擇與 20 點自由分配。你的角色進度、武功與裝備全數保留，這裡只是把缺的補上：{game.gender ? "" : "選性別（少林只收男弟子、峨嵋與古墓只收女弟子；你若已是該派弟子，不受影響）"}{needAlloc ? "，並補分配自由點到四屬性（扣除門派加成後，補到與新角色相同底子總量，單項底子不超過 20，不削弱）" : ""}。
</p>
{!game.gender && (
<>
<h3 className="mt-3 text-sm font-bold">性別</h3>
<div className="mt-1.5 flex gap-2" role="group" aria-label="選擇性別">
{(["male", "female"] as Gender[]).map((gd) => (
<button key={gd} type="button" aria-pressed={gender === gd} onClick={() => { setGender(gd); setError(""); }}
className={`flex-1 rounded-[var(--radius)] border px-3 py-2.5 text-base font-bold ${gender === gd ? "border-[var(--accent)] bg-[var(--surface2)] text-[var(--accent)]" : "border-[var(--border)]"}`}>
{gd === "male" ? "男（少俠）" : "女（女俠）"}
</button>
))}
</div>
</>
)}
{needAlloc && (
<>
<h3 className="mt-3 text-sm font-bold">補分配自由點（還剩 {left} 點）</h3>
<div className="mt-1.5 space-y-2">
{(Object.keys(ATTR_LABEL) as AttrKey[]).map((k) => (
<div key={k} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2">
<div className="flex items-center gap-2">
<span className="text-sm font-bold">{ATTR_LABEL[k]}</span>
<span className="text-lg font-bold text-[var(--accent)]">{game.attrs[k] + alloc[k]}</span>
<span className="text-xs text-[var(--dim)]">（目前 {game.attrs[k]} + {alloc[k]}）</span>
<span className="ml-auto flex gap-1.5">
<button type="button" aria-label={`${ATTR_LABEL[k]}減一點`} disabled={alloc[k] <= 0} onClick={() => bump(k, -1)} className="h-9 w-9 rounded border border-[var(--border)] text-base font-bold disabled:opacity-30">−</button>
<button type="button" aria-label={`${ATTR_LABEL[k]}加一點`} disabled={alloc[k] >= capOf(k) || left <= 0} onClick={() => bump(k, 1)} className="h-9 w-9 rounded border border-[var(--accent)] text-base font-bold text-[var(--accent)] disabled:opacity-30">＋</button>
</span>
</div>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{ATTR_DESC[k]}</p>
</div>
))}
</div>
<button type="button" onClick={() => {
const keys = Object.keys(ATTR_LABEL) as AttrKey[];
const next: Record<AttrKey, number> = { str: 0, agi: 0, con: 0, wit: 0 };
let remain = supplementTotal;
while (remain > 0) {
let progressed = false;
for (const k of keys) {
if (remain <= 0) break;
if (next[k] < capOf(k)) { next[k] += 1; remain -= 1; progressed = true; }
}
if (!progressed) break;
}
setAlloc(next); setError("");
}} className="mt-2 rounded border border-[var(--border)] px-3 py-1.5 text-sm">
平均分配
</button>
</>
)}
{error && <p className="mt-2 text-sm text-[var(--red)]">{error}</p>}
<div className="mt-3 flex flex-wrap gap-2">
<button
type="button"
onClick={() => {
if (!gender) { setError("先選擇性別。"); return; }
if (needAlloc && left !== 0) { setError(`自由點還有 ${left} 點沒分配，請分完。`); return; }
onDone(gender, needAlloc ? alloc : { str: 0, agi: 0, con: 0, wit: 0 });
}}
className="flex-1 rounded-[var(--radius)] bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--on-accent)]"
>
補齊，繼續江湖
</button>
<button type="button" onClick={onLater} className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-2.5 text-sm text-[var(--dim)]">
稍後再說
</button>
</div>
</div>
</div>
);
}

/* ================= 創角（無門無派） ================= */

const RANDOM_NAMES = ["沈孤鴻", "葉清寒", "江聽雨", "陸行舟", "花弄影", "楚天舒", "蕭長風", "傅青山", "白小樓", "蘇幕遮", "顧長安", "林晚舟", "秦無衣", "謝驚鴻", "柳如是", "慕容雪", "歐陽鋒芒", "唐小刀"];

function CreateCharacter({ onCreate}: { onCreate: (g: GameState) => void}) {
const [name, setName] = useState("");
const [error, setError] = useState("");
const [showManual, setShowManual] = useState(false);
const [gender, setGender] = useState<Gender | null>(null);
const [alloc, setAlloc] = useState<Record<AttrKey, number>>({ str: 0, agi: 0, con: 0, wit: 0 });
const allocUsed = alloc.str + alloc.agi + alloc.con + alloc.wit;
const allocLeft = 20 - allocUsed;
const bump = (k: AttrKey, d: number) => {
setAlloc((a) => {
const next = Math.max(0, Math.min(10, a[k] + d));
if (d > 0 && allocLeft <= 0) return a;
return { ...a, [k]: next };
});
setError("");
};

const start = () => {
const trimmed = name.trim();
if (!trimmed) {
setError("先取個江湖名號吧（或按隨機名號）。");
return;
}
if (!gender) {
setError("先選擇性別（男／女）——少林只收男弟子、峨嵋與古墓只收女弟子，先看清楚免得白跑。");
return;
}
if (allocLeft !== 0) {
setError(`自由點還有 ${allocLeft} 點沒分配，請把 20 點全部分完（單項上限 20）。`);
return;
}
const g: GameState = {
name: trimmed.slice(0, 8),
sect: null,
sectContribution: 0,
sectContributionTotal: 0,
sectMission: null,
gearBag: [],
equippedGear: { weapon: null, clothes: null, pants: null, shoes: null, helmet: null, gloves: null, necklace: null, ring1: null, ring2: null },
statuses: [],
autoAntidote: true,
blueprints: [],
blueprintItems: {},
craftStage: {},
gearBonusModel: 2,
innerLearned: false,
innerCapBonus: 0,
zhoutianProgress: 0,
hp: 0,
mp: 0,
silver: 50,
potions: 2,
potionReadyAt: 0,
autoPotionThreshold: 30,
caveCooldown: 0,
outerJobContribution: 0,
pendingChoice: null,
roomId: "inn",
attrs: { str: 10 + alloc.str, agi: 10 + alloc.agi, con: 10 + alloc.con, wit: 10 + alloc.wit },
gender,
sectHistory: [],
killMoves: {},
mapMarker: null,
visitedRooms: ["inn"],
story: { activeId: null, stage: 0, progress: 0, done: [], flags: {} },
attrAllocDone: true,
learned: ["basic", "basic_inner", "literacy", "footwork"],
skillLevels: { basic: 1, basic_inner: 1, literacy: 1, footwork: 1 },
skillExp: {},
manuals: {},
literacyEnrolled: false,
equipped: { sword: null, blade: null, staff: null, fist: "basic", dart: null, dodge: "footwork", inner: "basic_inner", parry: "basic" },
weaponMode: "weapon",
disarmedRounds: 0,
satiety: 85,
thirst: 85,
inventory: { bun: 2, water: 2 },
pendingDiscovery: null,
activeCave: null,
legacyHpBonus: 0,
legacyMpBonus: 0,
autoChain: false,
kills: 0,
questStage: 0,
questProgress: 0,
questRound: 0,
};
g.hp = maxHpOf(g);
g.mp = maxMpOf(g);
onCreate(g);
};

return (
<OneScreen maxWidth="48rem" className="bg-[var(--bg)] text-[var(--text)]">
<OneScreen.Fill scroll className="px-4 py-5">
<p className="text-sm text-[var(--dim)]">
&gt; 連線成功。歡迎來到江湖<span className="caret-blink text-[var(--accent)]">▌</span>
</p>
<h1 className="mt-2 text-3xl font-bold leading-tight text-[var(--accent)]">
武俠文字 MUD
</h1>
<p className="mt-2 text-sm leading-6 text-[var(--dim)]">
經典門派、即時自動戰鬥。出招欄位在「武功」頁：劍法、刀法、棍棒法、拳掌、暗器、招架、身法、內功心法各一欄（武功綁定武器種類），下拉選單只列已學會且符合武器種類的武功，開打後依欄位自動出招、招架；攻擊武功練到門檻後，實戰中使用機率領悟殺招——就像當年 zMUD 的 trigger，只是用點的。對話框放大如小說，慢慢讀。江湖人不看人物等級，強弱看技能熟練與內力深淺，以歷練值對照各地兇險程度。
</p>
<p className="mt-2 text-sm leading-6 text-[var(--dim)]">
你開局<span className="font-bold text-[var(--amber)]">無門無派</span>，只會基本拳腳與基礎身法。親自走到十大門派山門申請入門，從外門弟子做起：找師長學基礎武功與輕功、接門派任務賺貢獻晉升階級（外門 → 內門 → 精英 → 核心 → 親傳），以貢獻取得功法、秘笈與裝備。先練基礎武功／基礎身法到門檻，再學更高階招式與輕功；秘笈要先去書院花銀兩啟蒙讀書識字才看得懂。全部招式與技能採熟練度制度：每次使用增加些微熟練度（依悟性，悟性越高取得越多），累積達門檻才升級，上限 300 級；沒學過的武功不會列出來，學會後才出現在下拉選單裡。
</p>
<div className="mt-3 flex flex-wrap gap-2">
<button
type="button"
onClick={() => setShowManual(true)}
className="rounded-[var(--radius)] border border-[var(--amber)] px-3 py-2 text-sm font-bold text-[var(--amber)]"
>
📖 先看江湖手冊（教學與十大門派介紹）
</button>
<DownloadSourceButton className="px-3 py-2 text-sm" />
</div>

<label htmlFor="char-name" className="mt-5 block text-sm font-bold">
江湖名號
</label>
<div className="mt-1.5 flex gap-2">
<input
id="char-name"
value={name}
maxLength={8}
onChange={(e) => {
setName(e.target.value);
setError("");
}}
placeholder="輸入你的名字"
className="min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)] placeholder:text-[var(--dim)]"
/>
<button
type="button"
onClick={() => {
setName(pick(RANDOM_NAMES));
setError("");
}}
className="shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm text-[var(--text)]"
>
隨機名號
</button>
</div>
{error && <p className="mt-1 text-sm text-[var(--red)]">{error}</p>}

<h2 className="mt-5 text-sm font-bold">性別（影響稱呼與門派收徒，不影響數值強弱）</h2>
<div className="mt-1.5 flex gap-2" role="group" aria-label="選擇性別">
{(["male", "female"] as Gender[]).map((gd) => (
<button
key={gd}
type="button"
aria-pressed={gender === gd}
onClick={() => { setGender(gd); setError(""); }}
className={`flex-1 rounded-[var(--radius)] border px-3 py-2.5 text-base font-bold ${gender === gd ? "border-[var(--accent)] bg-[var(--surface2)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--text)]"}`}
>
{gd === "male" ? "男（少俠）" : "女（女俠）"}
</button>
))}
</div>
<p className="mt-1 text-xs leading-5 text-[var(--amber)]">
門派收徒限制：少林寺只收男弟子、峨嵋派與古墓派只收女弟子；其餘七派男女都收，逍遙派另需悟性 16 與珍瓏棋局奇遇。先選好，免得白跑一趟。
</p>

<h2 className="mt-5 text-sm font-bold">
四屬性自由分配（底子各 10，自由點 20，單項上限 20；還剩 {allocLeft} 點）
</h2>
<div className="mt-1.5 space-y-2">
{(Object.keys(ATTR_LABEL) as AttrKey[]).map((k) => (
<div key={k} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<div className="flex items-center gap-2">
<span className="text-sm font-bold">{ATTR_LABEL[k]}</span>
<span className="text-lg font-bold text-[var(--accent)]">{10 + alloc[k]}</span>
<span className="text-xs text-[var(--dim)]">（底子 10 + {alloc[k]}）</span>
<span className="ml-auto flex gap-1.5">
<button type="button" aria-label={`${ATTR_LABEL[k]}減一點`} disabled={alloc[k] <= 0} onClick={() => bump(k, -1)} className="h-9 w-9 rounded border border-[var(--border)] text-base font-bold disabled:opacity-30">−</button>
<button type="button" aria-label={`${ATTR_LABEL[k]}加一點`} disabled={alloc[k] >= 10 || allocLeft <= 0} onClick={() => bump(k, 1)} className="h-9 w-9 rounded border border-[var(--accent)] text-base font-bold text-[var(--accent)] disabled:opacity-30">＋</button>
</span>
</div>
<p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{ATTR_DESC[k]}</p>
</div>
))}
</div>
<div className="mt-2 flex gap-2">
<button type="button" onClick={() => { setAlloc({ str: 5, agi: 5, con: 5, wit: 5 }); setError(""); }} className="rounded border border-[var(--border)] px-3 py-1.5 text-sm">
平均分配（各 +5）
</button>
<button type="button" onClick={() => { setAlloc({ str: 0, agi: 0, con: 0, wit: 0 }); setError(""); }} className="rounded border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">
重置配點
</button>
</div>
<p className="mt-1 text-xs leading-5 text-[var(--dim)]">
配點有取捨：悟性高學武快，但打架吃虧；臂力根骨高能打能扛，領悟慢些。各門派武功另有對應屬性（少林重臂力根骨、華山劍法重身法），熟練度與殺招領悟以悟性為主、對應屬性輔助。
</p>

<h2 className="mt-5 text-sm font-bold">十大門派（入門後自行申請，這裡不用選）</h2>
<div className="mt-2 space-y-2">
{SECTS.map((s) => (
<div
key={s.id}
className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5"
>
<span className="text-base font-bold">{s.name}</span>
<span className="ml-2 text-xs text-[var(--dim)]">
{s.hallName} · 掌門 {s.master} · {s.weapon} · {s.trait}
</span>
<span className="mt-1 block text-sm leading-5 text-[var(--dim)]">{s.desc}</span>
<span className="mt-1 block text-xs leading-5 text-[var(--dim)]">
基本武學：{foundationSkill(s).name}、{s.skills[0]?.name}、{qinggongOf(s)[0]?.name}（入門輕功）。高階武學只有傳聞，入門後自行探索。
</span>
<span className="mt-1 block text-xs text-[var(--cyan)]">
入門地點：{s.locationHint}，向{s.npcs.guide}申請。{sectGenderLockText(s.id)}{s.id === "xiaoyao" ? "逍遙派另需悟性 16 與珍瓏棋局奇遇。" : ""}
</span>
</div>
))}
</div>
<p className="mt-3 text-xs text-[var(--dim)]">
初始屬性：臂力／身法／根骨／悟性底子各 10，加上你分配的 20 點自由點（單項上限 20），拜入門派後再依門派特長提升。銀兩 50、金創藥 2 包，背包裡有饅頭與水囊各 2。武功靠慢慢練熟練度精進，沒有捷徑。
</p>
</OneScreen.Fill>
<div className="px-4 pb-4 pt-2">
<button
type="button"
onClick={start}
className="w-full rounded-[var(--radius)] bg-[var(--accent)] py-3.5 text-base font-bold text-[var(--on-accent)]"
>
無門無派，踏入江湖
</button>
</div>
{showManual && <ManualModal onClose={() => setShowManual(false)} />}
</OneScreen>
);
}
