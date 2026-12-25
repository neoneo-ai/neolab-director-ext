/**
 * 姿势库的索引层 —— 纯数据逻辑，浏览器与 Node 共用。
 *
 * 目录约定（两库两根，写入只发生在 pose-lab/，见 .gitignore 的「姿势库」段）：
 *
 *   pose-lib/ 出厂库（只读，随仓库分发）    pose-lab/ 本地库（可写，本机个人数据，同结构）
 *   ├── categories.json   分类登记（scripts/fetchPoseCategories.mjs 产出，对齐 posemy.art）
 *   ├── index.json        索引（出厂侧 npm run lib:shipped；本地侧 npm run lib -- reindex）
 *   ├── poses/<分类>/<id>.scene.json  场景文件（1 文件 = 1 张卡片 = 1 张照片，单人也按场存）
 *   ├── preview/<id>.{clay,skeleton,silhouette,depth}.png  自渲染预览（不抓站方图）
 *   ├── inbox/            投递区：参考图 + 估点 keypoints.json 都放这里
 *   ├── locations/        场地资产投递区：MoGe 全景产物（meta.json / points.ply / depth.exr / depth_vis.png）
 *   └── ATTRIBUTION.md    来源与授权登记（同 public/models/ATTRIBUTION.md 的处理思路）

 *
 * 这里不碰 fs：浏览器 fetch 合并索引（/pose-index.json，出厂 + 本地，条目带 origin），
 * Node 脚本自己读文件后调用同一套函数，
 * 保证「UI 里的库」和「脚本里的库」是同一份规则。
 */

import { SCENE_FILE_EXT, rigSubjectsOf, propSubjectsOf, locationSubjectsOf } from './sceneFile.js';
import { genderOfEntry, genderTextOf } from './poseGender.js';

/**
 * 库的浏览器侧地址（dev 由 vite 中间件挂载，见 vite.config.js）：
 *   · /pose-lib/**   出厂库（只读，pose-lib/）
 *   · /pose-lab/**   本地库（可写，pose-lab/）
 *   · /pose-index.json  合并索引（中间件现场算：出厂 + 本地，同 id 本地胜出）
 */
export const LIB_ROOT = '/pose-lib';
export const LIB_LAB_URL = '/pose-lab';
export const LIB_MERGED_INDEX = '/pose-index.json';

/** 条目来源标签：`lib` = 预设库（只读），`lab` = 本地库（可写） */
export const LIB_ORIGIN_LABEL = { lib: '预设', lab: '本地' };
/** 条目 → 所在库的 URL 前缀（无 origin 的条目按本地库处理） */
export const entryUrlBase = (entry) => (entry?.origin === 'lib' ? LIB_ROOT : LIB_LAB_URL);
/** 条目内相对路径 → 浏览器 URL */
export const entryUrl = (entry, rel) => `${entryUrlBase(entry)}/${String(rel ?? '').replace(/^\/+/, '')}`;
/** 条目场景文件 URL */
export const entrySceneUrl = (entry) => entryUrl(entry, entry?.path);
/** 条目预览图 URL（kind 例 clay / skeleton；无预览返回 null） */
export const entryPreviewUrl = (entry, kind = 'clay') =>
  entry?.preview?.[kind] ? entryUrl(entry, entry.preview[kind]) : null;
/** 条目可写吗：出厂条目只读（UI 据此收删除按钮，写端点同样硬拒） */
export const entryWritable = (entry) => entry?.origin !== 'lib';

export const LIB_INDEX_FORMAT = '3dpose.index/1';
export const LIB_CATEGORIES_FORMAT = '3dpose.categories/1';

export const LIB_FILES = {
  index: 'index.json',
  categories: 'categories.json',
  poses: 'poses',
  preview: 'preview',
  inbox: 'inbox',
  locations: 'locations',
};

/**
 * 场地资产目录的扩展名白名单（locations/ 里只收这些）：
 *  · 场地主体进索引时只带标定与引用，点云 / 深度图是**引用目标**，靠库分发；
 *  · 白名单挡掉「把整个 MoGe 输出目录拖进库里」—— 训练权重、缓存、临时文件不该出现在姿势库。
 * 口径与 core/panoramaKit.js 的 PANORAMA_FILES 同源（产物文件名），扩展名从它推。
 */
export const LOCATION_ASSET_EXT = ['.json', '.ply', '.exr', '.png', '.jpg'];

/** 路径是否是场地资产（locations/ 前缀 + 白名单扩展名，两者缺一不可） */
export function isLocationAsset(path) {
  const p = String(path ?? '').replace(/\\/g, '/');
  if (!p.startsWith(`${LIB_FILES.locations}/`)) return false;
  const m = /\.([a-z0-9]+)$/i.exec(p.split('?')[0]);
  return !!m && LOCATION_ASSET_EXT.includes(`.${m[1].toLowerCase()}`);
}


/**
 * 归并分组：posemy.art 有 ~480 个分类（互相重叠、机翻味重），
 * 平铺在 UI 里不可用。这里按「身体姿态学」压到 11 组，
 * 原分类名保留在 categories 字段里做二级筛选。
 */
export const LIB_GROUPS = [
  { key: 'stand', label: '站立', match: ['站', '中性', '休闲', '模特', '人体', '赤膊', '赤壁', '性感', '害羞', '口袋', '手臂上举'] },
  { key: 'sit', label: '坐姿', match: ['坐', '椅', '沙发', '盘腿', '地板', '轮椅', '美人鱼坐'] },
  { key: 'kneel', label: '跪与蹲', match: ['跪', '蹲', '抱膝', '蜷缩', '相扑', '勇士式'] },
  { key: 'lie', label: '卧与睡', match: ['卧', '仰', '俯卧', '躺', '睡', '倒下', '坠落', '悬浮', '悬停', '漂浮', '飞行', '地面', '爬行'] },
  { key: 'move', label: '行走奔跑跳跃', match: ['走', '跑', '跳', '踢', '投掷', '投', '着陆', '滑', '自行车', '骑马', '步行', '逃跑', '携带', '杂技', '动作', '运动', '健身', '动态'] },
  { key: 'fight', label: '格斗与武器', match: ['格斗', '战斗', '拳', '剑', '刀', '匕首', '斧', '矛', '弓', '箭', '枪', '盾', '刺', '武', '功夫', '空手道', '忍者', '武士', '霹雳', '瞄准', '射箭', '攻击'] },
  { key: 'calm', label: '静姿与修行', match: ['瑜伽', '冥想', '祈祷', '太极', '鞠躬', '致敬', '伸展', '拉伸', '体式', '阅读', '看电视', '等待', '优雅'] },
  { key: 'express', label: '情绪与叙事', match: ['悲', '怒', '惊', '恐', '快乐', '思考', '尴尬', '抑郁', '焦虑', '得意', '调情', '妩媚', '浪漫', '情侣', '拥抱', '吻', '哭', '笑', '说话', '歌唱', '吸烟', '饮酒', '进食', '烹饪', '电话', '拍照', '握手', '情绪', '打招呼'] },
  { key: 'dance', label: '舞蹈', match: ['舞蹈', '舞', '华尔兹', '探戈', '芭蕾', '钢管'] },
  { key: 'hand', label: '手与局部', match: ['手', '手指', '臂', '腿', '脚', '头', '颈', '肩', '臀', '脸', '头骨', '骨骼', '肌肉', '解剖', '翅膀', '眼镜', '帽子', '伞', '头发', '体形', '体型'] },
  { key: 'other', label: '其他', match: [] },
];

/** 分类名 → 归并分组（关键词命中；未命中落 other） */
export function assignGroup(name) {
  const n = String(name ?? '');
  for (const g of LIB_GROUPS) {
    if (g.key === 'other') continue;
    if (g.match.some((k) => n.includes(k))) return g.key;
  }
  return 'other';
}

/** 中文 / 英文标题 → 稳定 slug（非拉丁字符走 hash，保证同输入同输出） */
export function slugOf(text) {
  const ascii = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (ascii.length >= 3) return ascii;
  const s = String(text ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `cat-${(h >>> 0).toString(16)}`;
}

/** 分类记录归一：补 id / group，丢弃无标题项 */
export function normalizeCategories(list) {
  return (Array.isArray(list) ? list : [])
    /* 抓取 / 手写的分类表里出现 null 或字符串是常态：先筛掉，不能让索引重建崩掉 */
    .filter((c) => c && typeof c === 'object')
    .map((c) => {
      /* categories.json 允许用 label 写标题：分组必须按归一后的标题算，
         否则「只有 label 的分类」全部落 other，面板分组筛选就废了。 */
      const zh = c.zh ?? c.label ?? '';
      const en = c.en ?? '';
      return {
        id: c.id ?? slugOf(en || zh),
        zh,
        en,
        group: c.group ?? assignGroup(zh || en),
        url: c.url ?? null,
        zhUrl: c.zhUrl ?? null,
      };
    })
    .filter((c) => c.id && (c.zh || c.en));
}

// ════════════════════════════════════════════════════════════
// 索引条目
// ════════════════════════════════════════════════════════════

/**
 * 场景文件（`3dpose.scene/1`）→ 索引条目。**1 个文件 = 1 张卡片 = 1 张照片**：
 * 单人也存成「一副骨架的场」，多人（一次照片 N 个人）与道具在同一份文件里，
 * 所以条目必须带 people / props 两列，UI 才知道这张卡是「一个人」还是「三个人加一把椅子」。
 * @param {object} o.file      场景文件
 * @param {string} o.path      相对 pose-lib/ 的路径，如 poses/sit/stand-01.scene.json
 * @param {object} [o.preview] { clay, skeleton, silhouette, depth }（相对路径）
 */
export function makeEntry({ file, path, preview = null }) {
  const m = file?.meta ?? {};
  const cats = Array.isArray(m.categories) ? m.categories.slice() : m.categories ? [m.categories] : [];
  const rigs = rigSubjectsOf(file);
  const sceneProps = propSubjectsOf(file);
  const sceneLocations = locationSubjectsOf(file);
  /** 各骨架的基座键名（多人场次逐骨架记）：性别判定与「换基座」都读这一列 */
  const charKeys = rigs.map((s) => s.charKey ?? s.rig?.characterKey ?? null).filter(Boolean);
  return {
    id: m.id,
    label: m.label,
    path,
    /** 库里只有场景文件；kind 恒为 scene（UI 徽标与索引读取共用这一列） */
    kind: 'scene',
    people: rigs.length,
    props: sceneProps.length,
    /** 场地数与尺度（索引里就能看出这张卡带不带米制场地；点云在 locations/ 里按引用取） */
    locations: sceneLocations.length,
    locationScale: sceneLocations.length ? sceneLocations[0]?.calibration?.scale ?? null : null,

    categories: cats,
    groups: [...new Set(cats.map((c) => assignGroup(c)))],
    tags: Array.isArray(m.tags) ? m.tags.slice() : [],
    charKey: m.charKey ?? rigs[0]?.charKey ?? null,
    /** 这场的人形性别（基座键名是事实，label / 分类 / 标签是线索；null = 没有线索） */
    gender: genderOfEntry({ charKeys, text: genderTextOf([m.label, cats, m.tags]) }),
    /** 全场真正动了的骨骼总数（多人合计） */
    bones: rigs.reduce((n, s) => n + Object.keys(s.bones ?? {}).length, 0),
    boneCount: rigs.reduce((n, s) => n + (s.rig?.boneCount ?? 0), 0),
    source: m.source?.type ?? 'manual',
    sourceUrl: m.source?.url ?? null,
    sourceImage: m.source?.image ?? null,
    preview,
    updatedAt: m.updatedAt ?? null,
  };
}

export function buildIndex(entries, { categories = null } = {}) {
  const registry = normalizeCategories(categories ?? []);
  /** 登记表按 id / 中文名 / 英文名反查归并组：批量入库的分类字段写的是注册 id
   *  （例 kung-fu-poses），纯关键词匹配认不出来会全部落 other，分组计数与筛选都失真。 */
  const groupOf = new Map();
  for (const c of registry) {
    for (const key of [c.id, c.zh, c.en]) if (key) groupOf.set(String(key), c.group);
  }
  /** 条目归并组：登记表命中的优先，未注册的分类退回关键词匹配，命不中才落 other */
  const resolveGroups = (e) => {
    const computed = (e.categories ?? [])
      .map((v) => { const mapped = groupOf.get(String(v)); return mapped && mapped !== 'other' ? mapped : assignGroup(String(v)); })
      .filter(Boolean);
    const hit = computed.filter((g) => g !== 'other');
    if (hit.length) return [...new Set(hit)];
    /* 没有分类可解析时沿用条目自带分组（手工 / preset 写入的组不能丢） */
    const known = [...new Set((e.groups ?? []).filter((g) => g && g !== 'other'))];
    return known.length ? known : ['other'];
  };
  const list = (Array.isArray(entries) ? entries.slice() : [])
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((e) => ({ ...e, groups: resolveGroups(e) }));
  return {
    format: LIB_INDEX_FORMAT,
    generatedAt: new Date().toISOString(),
    count: list.length,
    groups: LIB_GROUPS.map((g) => ({
      key: g.key,
      label: g.label,
      count: list.filter((e) => (e.groups ?? []).includes(g.key)).length,
    })).filter((g) => g.count > 0),
    categories: registry,
    entries: list,
  };
}

/** 同 id 覆盖，其余追加（脚本 reindex 与 UI 保存共用） */
export function upsertEntry(index, entry) {
  const entries = (index?.entries ?? []).slice();
  const i = entries.findIndex((e) => e.id === entry.id);
  if (i >= 0) entries[i] = { ...entries[i], ...entry };
  else entries.push(entry);
  return buildIndex(entries, { categories: index?.categories });
}

export function removeEntry(index, id) {
  return buildIndex((index?.entries ?? []).filter((e) => e.id !== id), {
    categories: index?.categories,
  });
}

/**
 * 合并两库索引：出厂（origin: "lib"，只读）+ 本地（origin: "lab"，可写），**同 id 本地胜出**。
 * Node 侧（scripts/lib/poseKit.mjs）与浏览器侧共用这一份规则 —— 合并口径分叉是
 * 「UI 里 746 条、脚本里 100 条」这类问题的根因。
 */
export function mergeIndexes(shipIndex, labIndex) {
  const lab = (labIndex?.entries ?? []).map((e) => ({ ...e, origin: 'lab' }));
  const labIds = new Set(lab.map((e) => e.id));
  const ship = (shipIndex?.entries ?? [])
    .filter((e) => !labIds.has(e.id))
    .map((e) => ({ ...e, origin: 'lib' }));
  return buildIndex([...ship, ...lab], {
    categories: labIndex?.categories?.length ? labIndex.categories : shipIndex?.categories,
  });
}

const GROUP_ORDER = LIB_GROUPS.map((g) => g.key);
const groupRank = (e) => {
  const r = (e.groups ?? []).map((g) => GROUP_ORDER.indexOf(g)).filter((n) => n >= 0);
  return r.length ? Math.min(...r) : 99;
};

/**
 * 检索：关键词（名称 / 分类 / 标签 / id / 来源）+ 分类 + 归并组 + 素体 + 性别 + 来源 + 标签。
 * @param {object} f { q, category, group, charKey, gender, source, tag, limit }
 */
export function filterIndex(index, f = {}) {
  const q = String(f.q ?? '').trim().toLowerCase();
  let out = (index?.entries ?? []).filter((e) => {
    if (f.category && !(e.categories ?? []).includes(f.category)) return false;
    if (f.group && !(e.groups ?? []).includes(f.group)) return false;
    if (f.charKey && e.charKey !== f.charKey) return false;
    /* 性别是「这场该用哪具基座」的筛列（标准库里女姿挂标准女，这一列就是分派结果） */
    if (f.gender && e.gender !== f.gender) return false;
    if (f.source && e.source !== f.source) return false;
    if (f.origin && e.origin !== f.origin) return false;
    if (f.tag && !(e.tags ?? []).includes(f.tag)) return false;
    if (q) {
      const hay = [e.label, ...(e.categories ?? []), ...(e.tags ?? []), e.id, e.source]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  out = out.sort(
    (a, b) => groupRank(a) - groupRank(b) || String(a.label).localeCompare(String(b.label)),
  );
  return f.limit ? out.slice(0, f.limit) : out;
}

/**
 * 按归并组分层（UI 分组列表 / CLI 打印共用）。
 * 一条姿态可以命中多个分组（分类多写是常态），但**只出现在它排最前的那个组里**：
 * 每个组内先按 id 去重，UI 就不会出现两张一模一样的卡（卡片 id 也会重复，点击会串）。
 */
export function entriesByGroup(entries) {
  const seen = new Set();
  return LIB_GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    items: (entries ?? []).filter((e) => {
      if (!(e.groups ?? []).includes(g.key)) return false;
      const id = String(e.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }),
  })).filter((g) => g.items.length);
}

/** 条目 → 下载文件名（库里的文件永远带 .scene.json） */
export const entryFileName = (entry) =>
  `${String(entry.id).replace(/[^\w.\-]/g, '_')}${SCENE_FILE_EXT}`;

// ════════════════════════════════════════════════════════════
// 浏览器侧读取（Node 脚本自带 fs，不走这里）
// ════════════════════════════════════════════════════════════

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  return r.json();
}

/** 合并索引（出厂 + 本地，带 origin）：UI 只读这一份 */
export const fetchLibIndex = (url = LIB_MERGED_INDEX) => getJSON(url);
export const fetchLibCategories = (base = LIB_ROOT) => getJSON(`${base}/${LIB_FILES.categories}`);
export const fetchLibSceneFile = (path, base = LIB_ROOT) => getJSON(`${base}/${path}`);
/** 按条目取场景文件：origin 决定落在出厂库还是本地库 */
export const fetchLibScene = (entry) => getJSON(entrySceneUrl(entry));

/** 空态提示：必须给出「怎么生成」，不能只说「没有数据」（同 character.js 的 loadFailure 思路） */
export const LIB_EMPTY_HINT =
  '姿势库还没有数据：先跑 npm run lib:cats 抓分类，再跑 npm run lib -- save/preview/reindex 生成条目（出厂库 pose-lib/ 随仓库分发，本机新存的姿态在 pose-lab/）';

