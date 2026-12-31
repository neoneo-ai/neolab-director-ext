import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { createRig, attachBodyMesh } from './rig.js';
import { measureSurfaceRadii } from '../pose/bodyRadii.js';
import { assetUrl } from './appBase.js';
import { rigProfile } from './rigProfiles.js';
import {
  addCustomBody,
  mergeCharacterRegistry,
  normalizeCustomBody,
  readCustomBodies,
  registryOptions,
  removeCustomBody,
} from './characterStore.js';



/**
 * 角色资源层（对应 ArtCraft 的 CharacterAssetManager + CharacterVisualManager）：
 * 把「外部 rigged 模型」变成可摆姿势的素体，并屏蔽它与程序化骨架的差异。
 *
 * 仓库内的 GLB 素体（Y Bot / Soldier）与本地导入素体（ch38 / ch07）都遵循 Mixamo 骨架
 * 规范（65 骨骼 + 手指 + 眼），因此必须处理三件事：
 *
 * 1. 骨骼命名：GLB 内是 "mixamorig:Hips"，而本项目全链路（预设 / 序列化 / IK 链路 /
 *    测试）都用 "mixamorigHips"。加载时统一去掉命名空间前缀，之后所有模块零改动。
 *
 * 2. 单位缩放：GLB 根节点 scale = 0.01（作者用厘米建模）。关节球是骨骼的子节点，
 *    半径会连乘这个 0.01 → 世界半径 0.18mm，射线拾取必然失效；故对外统一暴露
 *    unitComp = 1 / 根缩放，用于换算所有「像素级」尺寸。
 *    （注意：几何体本身是米制，描边厚度不需要 unitComp，见 createOutlineMaterial。）
 *
 * 3. 视觉风格：参考图是「白色黏土素体 + 黑色轮廓 + 灰色摄影棚」。
 *    轮廓用 inverted hull（复制蒙皮网格 + BackSide + 沿法线外扩）实现；
 *    模型表面的肌肉刻线属于原资产贴图，无法程序化生成。
 */
export const CHARACTERS = {
  /* ── 标准基座（MPFB2 造的人体，MPFB2 / MakeHuman 资产是 CC0）─────────────────
     标准库（预设 / 姿势库 / 文档图）都以这两具为基座：默认基座 = 标准男
     （本表首项就是默认，见 loadCharacter 与 main.js 的 mount），
     女性姿态条目挂标准女（判据见 src/pose/poseGender.js）。
     体型参数与 src/core/bodyShapePresets.js 的 male-standard / female-standard 同值 ——
     改那边的预设数字，这里的 importHint 要同步。
     绑定姿态：MPFB2 的 mixamo 骨架 rest 是 A-pose，它自带的 t-pose.json 只带 10 根骨的
     FK 修角（腿 / 脊柱 / 颈全空）→ 直接烘出来是「弯 A-pose」（臂下垂 26°、前臂弯 35°、
     脊柱后倾 22°），预设角度作用在上面会整体偏移。现在（2026-11-04 起）生成走官方路径
     `--rest official`：先给网格穿 MakeHuman 官方 default 骨架、摆官方 `default_fk/t-pose.json`、
     烘成 rest —— 网格就是**官方 T-pose 的形状**；再把 mixamo 骨架拟合到这具网格上（实测臂
     与 +X 夹角 1.2°，天然水平）。**不做逐链旋正**，胸 / 肩保留 MakeHuman 自己权重的结果。
     旧法 `--rest chain`（逐链瞄准官方关节再烘）会在锁骨下留横折、把胸上缘顶前约 1.5cm、
     胸肌顶点抬高约 2cm，两版对比见 docs/body-rest-official-ab.png。
     实际链方向随产物写成 public/models/<key>.dirs.json，`node scripts/ybotBoneDirs.mjs --check`
     与 tests/boneDirs.node.test.mjs 照它逐骨复核（同名同骨，不需要骨架映射）。
     GLB 随仓库分发（MPFB2 基网格 CC0；.gitignore 用 !public/models/bodyMale.glb 等三行从
     body*.glb 通配里放出来，三张目标表同样从 body*.json 通配里放出来，见 public/models/ATTRIBUTION.md），
     缺文件按 importHint 重新生成。机位由闸门按包围盒算出（公式同 main.js fitInstances）。 */
  bodyMale: {
    key: 'bodyMale',
    label: '标准男性素体（CC0）',
    url: '/models/bodyMale.glb',
    localImport: true,
    /* 2026-11-05：标准男体换成面板「中性标准 · 1.72m」那副（gender 0.5 / age 0.5 / muscle 0.5 /
       weight 0.5 / proportions 0.5 / cupsize 0.5，身高 1.72）—— 用户按面板效果拍板：
       1.78m 的性别到底档（gender 1.0）无论 0.5/0.5 还是 0.62/0.32 都偏「壮/软」，
       中性档的轮廓最自然。⚠️ 身高从 1.78 改成 1.72：髋高、接地、机位、100 张卡的 root
       全部按新身高重烘过（rebases + sync-default + preview）。
       另加 --straighten 0.85：官方 T-pose 在这副网格上烘出 6.64% 弓度（塌腰挺胸），校直到 0.99%。 */
    importHint: '重新生成：npm run body:mpfb -- --key bodyMale --label "标准男性素体（CC0）"'
      + ' --gender 0.5 --age 0.5 --muscle 0.5 --weight 0.5 --proportions 0.5 --cupsize 0.5 --height 1.72 --straighten 0.85'
      + '（需 Blender + MPFB 扩展；注册成内置后闸门要 --allow-builtin）',
    view: { camera: [1.51, 1.22, 2.6], target: [0, 0.86, 0] },
  },
  bodyFemale: {
    key: 'bodyFemale',
    label: '标准女性素体（CC0）',
    url: '/models/bodyFemale.glb',
    localImport: true,
    /* 女性特征三个一起给才明显（gender 到底 + cupsize 抬起 + 臀腿比例）：
       只调 gender 出来的胸型偏中性，这是 bodyShapePresets.js 里同一条实测结论。
       2026-11-04 起与 bodyMale 同走 --rest official（网格直取官方 T-pose，不逐链旋正）；
       参数暂时保持 0.35 这一档（age 偏少年，要成年女性再抬到 0.5，属于体型的独立决定）。 */
    importHint: '重新生成：npm run body:mpfb -- --key bodyFemale --label "标准女性素体（CC0）"'
      + ' --gender 0 --age 0.35 --muscle 0.4 --weight 0.55 --proportions 0.55 --cupsize 0.8 --height 1.66'
      + '（--rest official 为默认；需 Blender + MPFB 扩展；注册成内置后闸门要 --allow-builtin）',
    view: { camera: [1.46, 1.18, 2.53], target: [0, 0.83, 0] },
  },
  /* 成年女性素体：MPFB「丰腴（soft）」预设在面板里生成过的产物
     （gender 0.1 / age 0.5 / muscle 0.3 / weight 0.85 / proportions 0.5 / cupsize 0.85 / height 1.62）。
     bodyFemale 的 age 0.35 偏少年、也不满足 NatuPy 的成年门禁；这具是体型更成熟、胸部更丰满的
     成年基座，侧车 params gender 0.1 / age 0.5 → 挂上就自动启用胸部惯性，方便直接测试。 */
  bodyFemaleAdult: {
    key: 'bodyFemaleAdult',
    label: '成年女性素体（CC0）',
    url: '/models/bodyFemaleAdult.glb',
    localImport: true,
    shape: 'female',
    importHint: '重新生成：npm run body:mpfb -- --key bodyFemaleAdult --label "成年女性素体（CC0）"'
      + ' --gender 0.1 --age 0.5 --muscle 0.3 --weight 0.85 --proportions 0.5 --cupsize 0.85 --height 1.62'
      + '（soft 预设同值；需 Blender + MPFB 扩展；注册成内置后闸门要 --allow-builtin）',
    view: { camera: [1.52, 1.22, 2.58], target: [0, 0.86, 0] },
  },
  /* 实验：bodyFemale + 肘/膝/腕/踝矫正 shape key（corr_test.py --export 产出）。
     折缝实验通过与否看它在库姿势下的 off/on；通过后再并回 bodyFemale 本体。 */
  bodyFemaleCorr: {
    key: 'bodyFemaleCorr',
    label: '浓女性素体（CC0）',
    url: '/models/bodyFemaleCorr.glb',
    shape: 'female',
    view: { camera: [1.75, 1.48, 2.45], target: [0, 0.96, 0] },
  },
  ybot: {
    key: 'ybot',
    label: '素体 Y Bot',
    url: '/models/ybot.glb',
    /* Y Bot 的眼睛是独立网格，素体需要空白头部 */
    hideMeshes: ['Mesh.001'],
    view: { camera: [1.55, 1.35, 2.55], target: [0, 0.92, 0] },
  },
  soldier: {
    key: 'soldier',
    label: '士兵素体 Soldier',
    url: '/models/soldier.glb',
    /* 面罩是独立蒙皮网格，素体风格下隐藏 */
    hideMeshes: ['vanguard_visor'],
    /* 根旋转 -90°X 使素体朝向 -Z → 机位必须在另一侧，否则只能看到背影 */
    view: { camera: [1.25, 1.3, -2.45], target: [0, 0.9, 0] },
  },
  rig: {
    key: 'rig',
    label: '程序化骨架',
    procedural: true,
    view: { camera: [1.8, 1.5, 2.4], target: [0, 1.05, 0] },
  },
  /* 程序化男性素体：宽肩窄盆，身高 ~1.87m */
  man: {
    key: 'man',
    label: '男性素体（程序化）',
    procedural: true,
    shape: 'male',
    view: { camera: [1.85, 1.6, 2.6], target: [0, 1.02, 0] },
  },
  /* 程序化女性素体：窄肩宽盆，身高 ~1.73m */
  woman: {
    key: 'woman',
    label: '女性素体（程序化）',
    procedural: true,
    shape: 'female',
    view: { camera: [1.75, 1.48, 2.45], target: [0, 0.96, 0] },
  },
  /* ── 本地导入区（scripts/importMixamo.mjs 的产物）──────────────────────
     这两个 GLB 在 .gitignore 里（Mixamo 授权仅限个人使用，禁止随仓库分发），
     克隆仓库的人请自行去 Mixamo 下载同名 FBX 跑一遍导入脚本。
     机位由脚本按包围盒算出（公式同 main.js fitInstances）。 */
  ch38: {
    key: 'ch38',
    label: '男性素体 Ch38（本地导入）',
    url: '/models/ch38.glb',
    /* 该 GLB 由 scripts/importMixamo.mjs 生成、在 .gitignore 里：文件缺失时
       loadCharacter 会给出「怎么拿到文件」的提示，而不是丢一句 fetch 失败 */
    localImport: true,
    /* 睫毛是独立蒙皮网格，素体风格下隐藏（头发/衣服保留，是剪影的一部分） */
    hideMeshes: ['Ch38_Eyelashes'],
    view: { camera: [1.57, 1.27, 2.71], target: [0, 0.89, 0] },
  },
  ch07: {
    key: 'ch07',
    label: '女性素体 Ch07（本地导入）',
    url: '/models/ch07.glb',
    localImport: true,
    hideMeshes: ['Ch07_Eyelashes'],
    view: { camera: [1.54, 1.24, 2.65], target: [0, 0.87, 0] },
  },
  /* ── 照片 → 生成的素体（scripts/smplRigGlb.py）──────────────────────
     身材来自照片（HMR2.0 估的 SMPL betas），骨骼是 SMPL 关节 + Mixamo 命名，
     蒙皮是 SMPL 自带权重（top-4）。绑定旋转 = 单位四元数 → 预设 / 限位 / IK 直接可用。
     GLB 含 SMPL 派生几何，授权与 SMPL 模型同级 → 不入库，缺文件按 importHint 重新生成。
     机位由 scripts/importBodyGlb.mjs 按包围盒算出（公式同 main.js fitInstances）。 */
  body1391: {
    key: 'body1391',
    label: '女性素体 1391（照片生成）',
    url: '/models/body1391.glb',
    localImport: true,
    importHint: '照片重新生成：npm run body:rig -- "<照片.png>" --key body1391 --force'
      + '，再跑 npm run body:import -- "public/models/body1391.glb" --key body1391',
    sourceImage: 'F:/Work/素材库/姿势/逼真的女性姿势 _ PoseMy.Art/1391_thumbnail.png',
    view: { camera: [1.57, 1.27, 2.69], target: [0, 0.89, 0] },
  },
  /* ── MPFB2 造的人体（npm run body:mpfb）─────────────────────────────
     MakeHuman 的 base mesh + MPFB2 自带的 mixamo 骨架（52 骨、五指各 3 节）：
     体型走表型滑块（性别 / 年龄 / 肌肉 / 体重 / 比例 / 身高），肤色与衣服在 Blender 侧再加。
     绑定姿态由 scripts/mpfbBody.py 烘成 T-pose，骨旋转再经 rebakeRig 烘成单位四元数 →
     预设 / 限位 / IK / 手势直接可用。GLB 随仓库分发（MPFB2 基网格是 CC0 资产，.gitignore 里
     单独放行），缺文件时按 importHint 重新生成；网页面板调体型产出的一次性变体
     （bodyMPFB-<时间戳>.glb，scripts/mpfbBody.mjs）仍按本地产物处理，不入库。 */
  bodyMPFB: {
    key: 'bodyMPFB',
    label: 'MPFB 素体（CC0 · 体型可调）',
    url: '/models/bodyMPFB.glb',
    localImport: true,
    importHint: '重新生成：npm run body:mpfb -- --key bodyMPFB --label "MPFB 素体"'
      + ' --height 1.75 --gender 0.5 --muscle 0.5 --weight 0.5（需 Blender + MPFB 扩展）',
    view: { camera: [1.45, 1.18, 2.67], target: [0, 0.84, 0] },
  },
};

export const CHARACTER_KEYS = Object.keys(CHARACTERS);
/** 内置键名（注册表合并时它们是权威的一方，网页导入永不得覆盖） */
export const BUILTIN_CHARACTER_KEYS = [...CHARACTER_KEYS];

/* ── 运行时注册表 = 内置 CHARACTERS（权威） + localStorage 登记簿里的自定义素体 ──────
 *
 * 为什么要这一层：「照片 → 素体」的产物含 SMPL 派生几何，GLB 在 .gitignore 里（见
 * public/models/ATTRIBUTION.md），配置也就不该写进源码。于是导入通路把产物留在本机
 * public/models/、条目留在 localStorage（键见 src/core/characterStore.js），
 * 启动时灌进这张表 —— 内置条目始终优先：同键的自定义条目只会被丢弃（shadowed），
 * 不会出现「网页导入把 Y Bot 换成别的模型」这种事。
 *
 * 注册表只影响「下拉里有什么 / 某个 key 读哪份配置」，不改 CHARACTERS 本身，
 * 所以预设 / 限位 / 姿势库 / 场景文件那套按 key 取配置的逻辑零改动。
 */
const customEntries = new Map();
let registry = { ...CHARACTERS };
let registryKeys = [...CHARACTER_KEYS];

/** 重算合并结果（注册/注销后调用） */
function rebuildRegistry() {
  const merged = mergeCharacterRegistry(CHARACTERS, [...customEntries.values()]);
  registry = merged.registry;
  registryKeys = merged.keys;
  return merged;
}

/** 按 key 取配置（内置优先，其次自定义）；都没有返回 null */
export function resolveCharacterConfig(key) {
  return CHARACTERS[key] ?? registry[key] ?? null;
}

/** 当前注册表里全部 key（内置在前） */
export function characterKeys() {
  return [...registryKeys];
}

/** 素体下拉框条目（custom = 网页导入的条目，UI 据此分组显示） */
export function characterOptions() {
  /* soldier 不进可选列表（2026-12-28 用户拍板）：骨架带 Character 朝向节点 + bind 翻转，
     canonical 片段在它上面朝向错乱（整身趴地）。模型文件与 CHARACTERS 注册保留 ——
     老场景 cast 引用 soldier 仍要能加载；下拉 / 加角色 / hostCommands 校验同走此出口。
     是否可选由 rigProfiles（selectable）数据层决定，不再在这里硬写 key。 */
  return registryOptions(registry, registryKeys, BUILTIN_CHARACTER_KEYS).filter((o) => rigProfile(o.key).selectable);
}

/** 自定义条目键名 */
export function customCharacterKeys() {
  return [...customEntries.keys()];
}

/**
 * 登记一个自定义素体（网页导入成功后调用）。
 * 内置 key 一律拒收；配置先过 characterStore 的归一化（键名 / URL / 机位）。
 * @param {object} entry { key, label, view, importHint?, sourceImage?, meta?, bytes? }
 * @param {object} [opts] { persist }  persist = true 顺带写进 localStorage（默认写）
 * @returns {{ ok: boolean, key: string|null, cfg: object|null, error: string|null, stored: boolean }}
 */
export function registerCharacter(entry, { persist = true, storage = null } = {}) {
  const rawKey = String(entry?.key ?? '');
  if (CHARACTERS[rawKey]) {
    return {
      ok: false, key: rawKey, cfg: null, stored: false,
      error: `「${rawKey}」是内置素体，网页导入不得覆盖内置条目`,
    };
  }
  const { ok, cfg, error } = normalizeCustomBody(entry, BUILTIN_CHARACTER_KEYS);
  if (!ok) return { ok: false, key: rawKey, cfg: null, stored: false, error };

  customEntries.set(cfg.key, cfg);
  rebuildRegistry();

  let stored = true;
  let storedError = null;
  if (persist) {
    const res = addCustomBody(cfg, { storage, reserved: BUILTIN_CHARACTER_KEYS });
    stored = res.ok;
    storedError = res.error;
  }
  return { ok: true, key: cfg.key, cfg, stored, error: storedError };
}

/**
 * 注销一个自定义素体（面板「删除」）。内置 key 一律拒收。
 * @returns {{ ok: boolean, removed: boolean, cfg: object|null, error: string|null }}
 */
export function unregisterCharacter(key, { persist = true, storage = null } = {}) {
  const rawKey = String(key ?? '');
  if (CHARACTERS[rawKey]) {
    return { ok: false, removed: false, cfg: null, error: `「${rawKey}」是内置素体，不能从注册表删除` };
  }
  const cfg = customEntries.get(rawKey) ?? null;
  if (!cfg) {
    return { ok: false, removed: false, cfg: null, error: `注册表里没有「${rawKey}」` };
  }
  customEntries.delete(rawKey);
  rebuildRegistry();
  if (persist) {
    const res = removeCustomBody(rawKey, { storage, reserved: BUILTIN_CHARACTER_KEYS });
    if (!res.ok) return { ok: false, removed: false, cfg, error: res.error };
  }
  return { ok: true, removed: true, cfg, error: null };
}

/**
 * 启动时把 localStorage 里的登记簿灌进注册表（脏条目逐条跳过，原因带回来）。
 * @returns {{ registered: string[], skipped: string[], stored: boolean }}
 */
export function loadCustomBodies(storage = null) {
  const { bodies, errors, stored } = readCustomBodies(storage, BUILTIN_CHARACTER_KEYS);
  for (const cfg of bodies) customEntries.set(cfg.key, cfg);
  rebuildRegistry();
  return { registered: bodies.map((b) => b.key), skipped: errors, stored };
}

const _loader = new GLTFLoader();
const _fbxLoader = new FBXLoader();


/** "mixamorig:Hips" / "mixamorig5:Hips" / "mixamorig_Hips" → "mixamorigHips"（项目内部约定） */
export function normalizeBoneName(name) {
  return String(name).replace(/^mixamorig\d*[:._\-]+/, 'mixamorig');
}

/** 白色黏土材质：无贴图、高粗糙度，接近参考图的素体质感 */
export function createClayMaterial() {
  return new THREE.MeshStandardMaterial({
    name: '__clay__',
    /* 接近纯白但压一档：配合已调低的灯光，受光面不再顶到 255，
       背光面也能留住层次（纯 0xffffff 会把体积感洗掉）。 */
    color: 0xf0f0f0,
    roughness: 0.86,
    metalness: 0.0,
    /* DoubleSide：正背面都渲染，确保黏土在模型远侧也能遮住轮廓壳的
       黑色背面，避免倒置轮廓在远侧穿透显示。 */
    side: THREE.DoubleSide,
  });
}


/**
 * 黑色轮廓（inverted hull）：BackSide + 顶点沿法线外扩。
 *
 * 厚度单位是「几何体本地空间」。GLB 素体的几何体本身就是米制
 * （身高 1.7~1.8），所以直接给世界厚度即可 —— 不能乘 unitComp：
 * Y Bot 的骨骼带 0.01 缩放（unitComp=100），乘上去会让外扩变成 0.6m，
 * 相当于给 1.8m 的素体套一层 0.6m 厚的黑壳，即截图里的巨大黑影。
 *
 * 外扩放在 begin_vertex 之后、skinning_vertex 之前：此时 transformed 与
 * normal 都在绑定空间，法线是单位向量；随后蒙皮会把顶点与偏移方向一起
 * 变换到当前姿态，姿势时轮廓依然贴合。
 */
export function createOutlineMaterial(worldThickness = 0.006) {
  const mat = new THREE.MeshBasicMaterial({
    name: '__outline__',
    color: 0x000000,
    side: THREE.BackSide,
    toneMapped: false,
    /* depthWrite: false → 轮廓不写入深度缓冲，避免干扰后续物体的深度测试。
       depthTest: false → 轮廓壳先于黏土绘制（renderOrder -1），不受深度缓冲
       限制而整个绘制出来；随后黏土（renderOrder 0，正常深度写入）在壳
       内部覆盖颜色，仅在模型轮廓边缘处（壳超出黏土的部分）露出黑线。
       这样不会在模型后方形成“影子”般的完整黑色剪影。 */
    depthWrite: false,
    depthTest: false,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uOutlineThickness = { value: worldThickness };
    shader.vertexShader = 'uniform float uOutlineThickness;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n\ttransformed += normalize( normal ) * uOutlineThickness;',
    );
  };
  return mat;
}

/** 髖骨定位（与 PoseController.findHipBone 同规则，避免 core 层反向依赖 pose 层） */
function findHips(root) {
  let hips = null;
  root.traverse((o) => {
    if (hips || !o.isBone) return;
    const n = o.name.toLowerCase();
    if (n.includes('mixamorighips') || n === 'hips' || n === 'pelvis' || n === 'bone_00') {
      hips = o;
    }
  });
  if (hips) return hips;
  let bones = 0;
  root.traverse((o) => o.isBone && bones++);
  return bones > 0 ? root : null;
}

/** 为单个网格挂上轮廓壳（蒙皮网格共用 skeleton 与 bindMatrix） */
function attachHull(mesh) {
  const hull = mesh.isSkinnedMesh
    ? new THREE.SkinnedMesh(mesh.geometry, createOutlineMaterial())
    : new THREE.Mesh(mesh.geometry, createOutlineMaterial());
  hull.name = '__outline__';
  hull.frustumCulled = false;
  hull.renderOrder = -1;
  if (mesh.isSkinnedMesh) hull.bind(mesh.skeleton, mesh.bindMatrix);
  mesh.parent.add(hull);
  return hull;
}

/** 程序化骨架：无网络/资源依赖，作为离线回退与测试基线 */
function buildProcedural(cfg) {
  const hips = createRig(cfg.shape);
  const clay = attachBodyMesh(hips, cfg.shape); // 真实 rig.js 返回共享材质
  clay.color.setHex(0xf0f0f0);
  clay.roughness = 0.86;

  /* 穿模胶囊半径 = 这具身体网格的真实表面半径（骨盆盒 / 关节球都比骨骼段粗）*/
  hips.userData.bodyRadii = measureSurfaceRadii(hips, { unitScale: 1 });

  let boneCount = 0;
  hips.traverse((b) => b.isBone && boneCount++);


  return {
    key: cfg.key,
    cfg,
    root: hips,
    hips,
    bones: [],
    skinnedMeshes: [],
    outlines: [],
    clay,
    unitComp: 1,
    boneCount,
    procedural: true,
  };
}


export function prepareGltf(cfg, gltf) {
  const root = gltf.scene;

  /* ① 骨骼命名归一：mixamorig:Hips → mixamorigHips */
  const bones = [];
  root.traverse((o) => {
    if (!o.isBone) return;
    o.name = normalizeBoneName(o.name);
    bones.push(o);
  });

  /* ①b 绑定姿态快照：加载瞬间的骨骼局部四元数（rest pose）。
     挂载后 stage 会 applyPreset('stand') 把角色摆成站姿，骨骼 quats 不再是 rest；
     跨素体动画重定向（motionClips.retargetQuatsWorld）必须用 rest、不能用当前姿势。 */
  const restQuats = new Map();
  for (const b of bones) {
    const short = String(b.name).replace(/^mixamorig\d*[:._\-]*/i, '');
    if (short && !restQuats.has(short)) restQuats.set(short, b.quaternion.clone());
  }

  /* ② 单位换算：0.01 缩放挂在 glTF 的 Armature 子节点上，不在 gltf.scene 上，
      因此以髖骨的世界缩放为准（关节球正是骨骼的子节点，连乘的就是这个值） */
  const hips = findHips(root);
  if (!hips) throw new Error(`模型 ${cfg.key} 中未找到髖骨（Hips）`);
  hips.updateWorldMatrix(true, false);
  const scale = hips.getWorldScale(new THREE.Vector3()).x || 1;
  const unitComp = 1 / scale;

  /* ③ 视觉统一：黏土材质 + 黑色轮廓 + 关闭蒙皮网格视锥剔除 */
  const clay = createClayMaterial();
  const skinnedMeshes = [];
  const outlines = [];
  const hide = new Set(cfg.hideMeshes || []);

  root.traverse((o) => {
    if (!o.isMesh) return;
    if (hide.has(o.name)) {
      o.visible = false;
      return;
    }
    /* 姿势后蒙皮网格的包围盒失真，必须关闭视锥剔除，否则四肢会整块消失 */
    o.frustumCulled = false;
    /* 源材质留档：黏土档覆盖前记下来，「源材质」档（出片级 PBR）再装回去 */
    if (o.material && o.material !== clay) o.userData.__srcMat = o.material;
    o.material = clay;
    if (o.isSkinnedMesh) skinnedMeshes.push(o);
    outlines.push(attachHull(o));
  });

  /* ④ 穿模胶囊半径 = 蒙皮网格的真实表面半径（米）。
     骨骼局部空间里量 → 与姿态无关 → 加载时一次算完缓存进 hips.userData.bodyRadii。
     顶点与骨骼绑定矩阵同处「厘米」空间（根缩放 0.01），故乘 1/unitComp 才是米。
     不量这一层的后果：骨盆网格 ~0.18m 而骨盆胶囊只有 0.07m，手插进骨盆检测不到。 */
  hips.userData.bodyRadii = measureSurfaceRadii(root, { unitScale: 1 / unitComp });

  return {
    key: cfg.key,
    cfg,
    root,
    hips,
    bones,
    restQuats,
    skinnedMeshes,
    outlines,
    clay,
    unitComp,
    boneCount: bones.length,
    procedural: false,
    animations: gltf.animations || [],
    /** 材质档：clay = 黏土（previz 统一质感）；source = 装回源 GLB 自带材质/贴图（出片级 PBR）。
     *  纯几何素体（没留档源材质）在 source 档回落 clay，不会变黑 / 透明。 */
    applyMaterialMode(mode) {
      for (const o of skinnedMeshes) {
        const src = o.userData.__srcMat;
        o.material = mode === 'source' && src ? src : clay;
      }
      return mode;
    },
  };
}

/** 释放一个角色实例的 GPU 资源（切换模型时调用） */
export function disposeCharacter(char) {
  if (!char) return;
  const geos = new Set();
  char.root?.traverse((o) => {
    if (!o.isMesh) return;
    if (o.geometry) geos.add(o.geometry);
  });
  char.outlines?.forEach((o) => o.material?.dispose());
  char.clay?.dispose();
  geos.forEach((g) => g.dispose());
}

/**
 * 资源缺失时的提示语。
 * 本地导入素体（ch38 / ch07）的 GLB 在 .gitignore 里，克隆仓库的人首次打开
 * 一定缺文件 —— 提示必须给出「怎么拿到文件」，只丢一句 "Failed to fetch" 没人知道下一步做什么。
 */
function loadFailure(err, cfg) {
  const base = err instanceof Error ? err.message : String(err);
  if (cfg.localImport) {
    /* importHint：本地导入区里不止 Mixamo FBX 一条路 —— 照片 → SMPL 生成的素体
       （scripts/smplRigGlb.py）缺文件时该给的是「怎么重新生成」，不是「去哪下载 FBX」 */
    const hint = cfg.importHint
      || 'Mixamo 素体的授权仅限个人使用、不随仓库分发：'
        + `请到 mixamo.com 下载同名 FBX，运行 npm run import -- <文件.fbx> --key ${cfg.key} 生成后刷新`;
    return new Error(`${cfg.url} 读取不到。${hint}`);
  }
  return new Error(`加载 ${cfg.url} 失败：${base}`);
}

/**
 * 加载角色，返回 Promise<{ root, hips, bones, unitComp, ... }>。
 * key 缺省取注册表首项（= 内置首项）；未知 key 同样回退到首项。
 * 自定义条目（网页导入）与内置条目走同一条加载链路 —— 差异只有「配置从哪来」。
 * cfg.fbx = true 时走 FBXLoader（Mixamo 动画包）。
 */
export function loadCharacter(key = CHARACTER_KEYS[0]) {
  const cfg = resolveCharacterConfig(key) ?? CHARACTERS[CHARACTER_KEYS[0]];

  if (cfg.procedural) return Promise.resolve(buildProcedural(cfg));

  /* FBX 路径（Mixamo 动画包） */
  if (cfg.fbx) {
    return new Promise((resolve, reject) => {
      _fbxLoader.load(
        assetUrl(cfg.url),
        (object) => {
          try {
            /* 归一骨骼名 */
            const bones = [];
            object.traverse((o) => {
              if (o.isBone) {
                o.name = normalizeBoneName(o.name);
                bones.push(o);
              }
            });
            
            const hips = findHips(object);
            if (!hips) throw new Error(`FBX ${cfg.key} 中未找到髖骨（Hips）`);
            
            /* 单位换算：FBX 通常也是厘米建模 */
            hips.updateWorldMatrix(true, false);
            const scale = hips.getWorldScale(new THREE.Vector3()).x || 1;
            const unitComp = 1 / scale;

            const restQuats = new Map();
            for (const b of bones) {
              const short = String(b.name).replace(/^mixamorig\d*[:._\-]*/i, '');
              if (short && !restQuats.has(short)) restQuats.set(short, b.quaternion.clone());
            }
            
            resolve({
              key: cfg.key,
              cfg,
              root: object,
              hips,
              bones,
              restQuats,
              skinnedMeshes: [],
              outlines: [],
              clay: createClayMaterial(),
              unitComp,
              boneCount: bones.length,
              procedural: false,
              animations: object.animations || [],
            });
          } catch (err) {
            reject(err);
          }
        },
        undefined,
        (err) => reject(loadFailure(err, cfg)),
      );
    });
  }

  /* GLB 路径（默认） */
  return new Promise((resolve, reject) => {
    _loader.load(
      assetUrl(cfg.url),
      (gltf) => {
        try {
          resolve(prepareGltf(cfg, gltf));
        } catch (err) {
          reject(err);
        }
      },
      undefined,
      (err) => reject(loadFailure(err, cfg)),
    );
  });
}
