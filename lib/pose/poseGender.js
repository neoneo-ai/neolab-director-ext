/**
 * 姿态的性别判定 —— 标准库「基座分配」的唯一口径（浏览器与 Node 共用，纯数据，不碰 DOM / fs）。
 *
 * 为什么需要这一层：标准库的条目是 posemy.art 抓来的分类 + 中文名，库里没有任何「性别」字段；
 * 而基座（bodyMale / bodyFemale）必须按人形分派，否则女性姿态挂在男性素体上，胸型与盆宽全歪。
 * 判据只有文字（label + categories + tags），命中不了就落默认基座（标准男）——
 * 宁缺勿滥：把「性感坐姿」这类无性别线索的姿态挂标准男是安全的，反过来会把男性姿态做成女体。
 *
 * 顺序要紧：先判「双人/伴侣」类线索（情侣、拥抱、接吻、男女），再判女、再判男。
 * 英文线索必须带词边界（\bman\b 不能把 romance / mannequin 里的 man 也算进来），
 * 中文线索用子串（'女' 在 '女性 / 女子 / 少女 / 美女' 里都是真线索）。
 */

/** 标准基座键名（与 src/core/character.js 的内置条目同源：表首项就是默认基座） */
export const GENDER_BASE = { female: 'bodyFemale', male: 'bodyMale' };
/** UI / CLI 文案（索引条目里的 gender 字段就是这一列的键） */
export const GENDER_LABEL = { female: '女', male: '男', mixed: '混合' };

const FEMALE_ZH = ['女', '女装', '女伴', '美女', '少妇', '妇女', '闺'];
const FEMALE_EN = /\b(woman|women|female|girl|lady|maid|miss|princess|queen|she|her|feminine)\b/g;

const MALE_ZH = ['男', '帅哥', '汉子', '老汉', '汉'];
const MALE_EN = /\b(man|men|male|boy|guy|king|prince|boyfriend|husband|he|him|his|masculine|gentleman)\b/g;

/* 双人 / 伴侣线索：命中即「这一场里两种基座都要」，与女/男各自命中并存时也算混合 */
const MIXED_ZH = ['情侣', '夫妻', '夫妇', '恋人', '对象', '约会', '相亲', '婚礼', '新婚', '男女', '男女友', '拥抱', '接吻', '亲吻', '相拥', '双人', '两人', '成对', '比心'];
const MIXED_EN = /\b(couple|couples|kiss|kissing|hug|hugging|embrace|wedding|marriage|pair|duo)\b/g;

const countZh = (text, list) => list.reduce((n, m) => n + (text.split(m).length - 1), 0);
const countEn = (text, re) => (text.match(new RegExp(re.source, 'gi')) ?? []).length;

/**
 * 从一段文字判这场的人形性别。
 * @param {string} text label / 分类 / 标签拼起来的一段文字
 * @returns {'female'|'male'|'mixed'|null} null = 没有性别线索（用默认基座）
 */
export function detectGender(text) {
  const s = String(text ?? '');
  if (!s) return null;
  const f = countZh(s, FEMALE_ZH) + countEn(s, FEMALE_EN);
  const m = countZh(s, MALE_ZH) + countEn(s, MALE_EN);
  const mixed = countZh(s, MIXED_ZH) + countEn(s, MIXED_EN);
  if (mixed > 0) return 'mixed';
  if (f > 0 && m > 0) return 'mixed';
  if (f > 0) return 'female';
  if (m > 0) return 'male';
  return null;
}

/** 把条目字段拼成判定用的文本（label + 分类 + 标签 + id） */
export function genderTextOf(parts) {
  return (Array.isArray(parts) ? parts : [parts]).flat().map((v) => String(v ?? '')).join(' ');
}

/**
 * 一场里各具骨架该挂哪个基座。
 * @param {number} rigCount 场里的骨架数（scene 的 rig subjects）
 * @param {string} text 判定文本
 * @param {string} [defaultKey] 没线索时的基座（缺省 = 标准男）
 * @returns {string[]} 长度 = rigCount，顺序与 rig subjects 一致
 *
 * 多人场次里「女在前」是约定不是事实（场景文件只记人序，不记性别）：
 * 伴侣类姿态的构图惯例是女左男右，卡片套用时人是按画面左→右排的，
 * 所以这一约定对绝大多数情侣条目成立；真套反了就在页面上切一次素体，索引不需要改。
 */
export function assignBaseKeys(rigCount, text, defaultKey = GENDER_BASE.male) {
  const n = Math.max(1, Math.round(Number(rigCount) || 1));
  const d = detectGender(text);
  if (d === 'mixed') return Array.from({ length: n }, (_, i) => (i % 2 === 0 ? GENDER_BASE.female : GENDER_BASE.male));
  if (d === 'female') return Array(n).fill(GENDER_BASE.female);
  if (d === 'male') return Array(n).fill(GENDER_BASE.male);
  return Array(n).fill(defaultKey);
}

/** 基座键名反推性别（bodyFemale → female；其它基座（ybot / soldier / ch38…）算男） */
export function genderOfBaseKey(key) {
  const k = String(key ?? '');
  if (k === GENDER_BASE.female) return 'female';
  if (k === GENDER_BASE.male) return 'male';
  return null;
}

/**
 * 索引条目的性别：先看基座（事实），再看文字（线索），最后 null（未知）。
 * 多人场次里基座混用（女 + 男）→ mixed。
 */
export function genderOfEntry({ charKeys = [], text = '' } = {}) {
  const keys = charKeys.filter(Boolean);
  if (keys.length) {
    const set = new Set(keys.map((k) => genderOfBaseKey(k)).filter(Boolean));
    if (set.has('female') && set.has('male')) return 'mixed';
    if (set.size === 1) return [...set][0];
  }
  return detectGender(text);
}

/** CLI / UI 的性别参数归一（`--gender 女` / `--gender female` 都认；认不出返回 null） */
export function normalizeGender(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s === '女' || s === '女性' || s === 'female' || s === 'f') return 'female';
  if (s === '男' || s === '男性' || s === 'male' || s === 'm') return 'male';
  if (s === '混合' || s === '双人' || s === 'mixed' || s === 'x') return 'mixed';
  return null;
}
