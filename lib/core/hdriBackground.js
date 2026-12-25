/**
 * HDRI 全景背景层（把 .exr / .hdr 环境贴图当素人的周围环境）。
 *
 * 为什么参考图面板收不了 EXR、这里却收得：参考图走 `new Image()` 解码，
 * 浏览器原生解码器不含 OpenEXR（Chrome / Firefox / Edge 都不含）；
 * three 的 EXRLoader / RGBELoader 是**纯 JS 解析字节流**，浏览器不参与，
 * 所以这条通路能直接吃 polyhaven 那类 4K HDRI。
 *
 * 设计要点：
 *  · 贴图 = 等距柱状全景（equirectangular，2:1）→ scene.background 渲染成环境球，
 *    转视角可环视；同时 PMREMGenerator 出 PMREM 贴图喂 scene.environment（环境光照）。
 *  · HDRI 激活期间雾（scene.fog）摘掉：棚雾色会把远处地面染成灰块糊在全景前；
 *    棚地面换成**影子承接板**（ShadowMaterial 透明、只显素人脚底软影，全景从
 *    板面透视出来——archviz 把主体"钉"在无限远环境地板上的标准合成手法），
 *    承接板高度跟随角色走位；网格整组隐掉；切回纯色时雾与地面材质/网格原样装回。
 *  · 投影：借棚主光（keyLight）临时 castShadow（intensity 压低，主照明靠 HDRI
 *    环境光），renderer.shadowMap 随之开关（切换时全场景材质 needsUpdate 重编译）。
 *  · 与 applyLook 的分工靠 bgGuard（见 core/scene.js）：全景在位时外观切换
 *    只动灯光 / 地面 / 网格，不碰 background / fog。
 *  · 贴图常驻（载入一份后 useColor/useHdri 来回切不重复解码），
 *    dispose() 才真正释放 GPU 纹理与 PMREM 资源。
 *  · EXRLoader 支持 未压缩 / RLE / ZIP / ZIPS / PIZ / PXR24 / DWA(A|B) 压缩 与单 tile 文件；
 *    不支持 B44 / B44A 压缩与 deep / multi-part 文件（报错信息里点名）。
 *  · HDRI 是「渲染外观」不是场景主体：4K half RGB 纹理 ≈ 50MB 显存，
 *    远超场景文件 4MB 内嵌上限 → 不进场景文件，刷新即失，要重选文件。
 *  · **两轨**（照 polyhaven 自己的发布口径：32bit 母版给渲染、Tonemapped JPG 给预览；
 *    链路与实测数字写在 core/hdriDisplay.js 顶部）：
 *    照明轨 = 原始解码贴图 → PMREM → scene.environment（像素一字不动，反射/光照不吃锐化）；
 *    显示轨 = 中间调测光 + 亮度域 ACES 压肩（保色度）+ 亮度域锐化后的 DataTexture → scene.background。
 *    渲染器全程保持 NoToneMapping —— 压肩只作用在全景背景，角色与 6 张导出图的像素不受影响
 *    （走 ACES 的导出基线要整批改，那是另一件事，这里不动）。
 *  · 全景档视角可调（setViewFov）：屏幕 px/度 = 窗口高 / 视角，见 HDRI_VIEW_FOVS 的密度账；
 *    进全景记下进入前的相机视角，切回纯色原样装回。
 */
import * as THREE from 'three';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { buildDisplayTexture, disposeDisplayTexture } from './hdriDisplay.js';

/** 文件框 accept 白名单（与 index.html 的 fileInputHdri 对齐） */
export const HDRI_ACCEPT = '.exr,.hdr';
/** 单文件字节上限：EXRLoader 在内存里展开整张图，82MB 的 8K 级文件是显存/内存双炸点 */
export const MAX_HDRI_BYTES = 128 * 1024 * 1024;

/**
 * 全景档可选视角（度）——「转大视角背景更锐」这条物理账：
 * 屏幕 px/度 = 窗口高 / 视角（dpr 1）；源图等距柱状是 2048/180 = 11.4 texel/度。
 *  45° @ 820px → 18.2 px/度 = 1.6 倍**放大**（bilinear 插值放大 → 必糊）
 *  60° → 13.7 px/度 = 1.2 倍放大
 *  75° → 10.9 px/度 ≈ 1.0 倍（1:1 采样）
 *  90° → 9.1 px/度 = 0.8 倍缩小采样（开始显锐）
 * 110° → 7.5 px/度 = 0.65 倍缩小采样
 * 放大段靠 core/hdriDisplay.js 的亮度锐化补；缩小段是免费的真锐。
 */
export const HDRI_VIEW_FOVS = [45, 60, 75, 90, 110];
/** 背景球对象名（场景里唯一，e2e 与调试钩子按名字找） */
export const HDRI_SKY_NAME = '__poseHdriSky__';
/** 背景球 UV 的 u 轴是否镜像（实测标定：必须镜像，见 ensureSky 注释） */
export const HDRI_SKY_MIRROR_U = true;
export const HDRI_VIEW_FOV_DEFAULT = 45;

/** 'studio.exr' → 'exr'（小写，无扩展名给空串） */
export function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name).split('?')[0]);
  return m ? m[1].toLowerCase() : '';
}

/**
 * @param {object} env
 * @param {THREE.Scene} env.scene
 * @param {THREE.WebGLRenderer} env.renderer
 * @param {() => number} env.lookBg 当前外观的纯色背景色（hex）—— 切回纯色时用
 * @param {(renderer) => object} [env.makePmrem] PMREMGenerator 工厂（node 单测注入桩，浏览器默认用真件）
 * @param {THREE.DirectionalLight} [env.keyLight] 棚主光——HDRI 档借它临时投影（intensity 压低，退出还原）
 * @param {() => THREE.Object3D} [env.getRoot] 当前角色根节点（进入 HDRI 时给全身网格开 castShadow）
 * @param {(mode: string) => void} [env.onStateChange] 档位变化回调（main.js 借它调走位地板 / 相机视线高度）
 * @param {import('three').PerspectiveCamera} [env.camera] 透视相机：全景档视角滑杆改它的 fov（进档记下、退档还原）
 * @returns {object} HDRI 背景层 API（见文件末尾 return）
 */
export function createHdriBackground({
  scene,
  renderer,
  lookBg = () => 0x8f8f8f,
  makePmrem = null,
  keyLight = null,
  getRoot = null,
  onStateChange = null,
  camera = null,
}) {
  /** 照明轨：原始解码贴图（PMREM 的源头）；PMREM 环境光贴图；切到 HDRI 前摘下来的雾 */
  let bgTex = null;
  let envTex = null;
  /** 显示轨：曝光 / 压肩后的背景贴图（只上屏，不进 PMREM） */
  let displayTex = null;
  let displayInfo = null;
  /** 背景球（等距柱状直采，懒建；场景里名字恒为 HDRI_SKY_NAME） */
  let sky = null;
  let fogSaved = null;
  /** 进全景前的相机视角（退档装回）与用户选的全景档视角偏好 */
  let fovSaved = null;
  let fovPref = null;
  let label = '';
  let mode = 'color'; // 'color' | 'hdri'
  let pmrem = null;
  /* 影子承接板状态：地面原材质 / 原 receiveShadow / 原 Y（syncCatcher 挪过）/ 投影开关前的现场快照 / 被开 castShadow 的网格 */
  let catcher = null;
  let groundRef = null;
  let groundMatSaved = null;
  let groundRecvSaved = false;
  let groundPosSaved = 0;
  let shadowSaved = null;
  const castSaved = new Map();

  const pmremOf = () => {
    if (!pmrem) pmrem = makePmrem ? makePmrem(renderer) : new THREE.PMREMGenerator(renderer);
    return pmrem;
  };

  /** 按扩展名选解析器（EXR 用 half-float 省一半显存：4096×2048×3×2B ≈ 50MB） */
  function parseByExt(buffer, ext) {
    let info;
    if (ext === 'exr') info = new EXRLoader().setDataType(THREE.HalfFloatType).parse(buffer);
    else if (ext === 'hdr') info = new RGBELoader().setDataType(THREE.HalfFloatType).parse(buffer);
    else throw new Error(`只收 ${HDRI_ACCEPT}（收到 .${ext || '?'}）`);
    /* 两个 loader 的 parse() 都只回原始 {data,width,height,format,type}（DataTextureLoader
       的 parse 惯例），官方 load() 里那圈贴图参数得自己补上。flipY 各家约定不同：
       EXR 的行序由 loader 按 lineOrder 排好 → flipY=false；RGBE 图自下而上 → flipY=true */
    const tex = new THREE.DataTexture(
      info.data,
      info.width,
      info.height,
      info.format ?? THREE.RGBAFormat,
      info.type ?? THREE.HalfFloatType,
    );
    tex.colorSpace = info.colorSpace ?? THREE.LinearSRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.flipY = ext === 'hdr';
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * 背景球：等距柱状贴图**直采**。
   *
   * 为什么不用 `scene.background = tex`：three 的 `WebGLCubeMaps` 会先把它转成
   * `WebGLCubeRenderTarget(image.height)` 的 **6 面 cube**（4096×2048 源 → 2048²/面）——
   * 面中心角密度 2048/90 = 22.8 texel/度，但**面角只有 2048/(90√3) = 7.6 texel/度**，
   * 45° 视角正好大量落在面角上 → 锐度白丢。球面 UV 沿纬度均匀，源图 11.4 texel/度 一格不丢
   * （实测 dancing_hall 4K：cube 0.0091 → 球面 0.0101，+11%；8K 0.0171 → 0.0182）。
   *
   * 画法：背面 + depthTest/depthWrite 关 + renderOrder -1 = 先铺满全屏、不参与深度；
   * 位置每帧跟随相机（syncSky，main.js 的 animate 里调），半径 1 恒在近远平面之间。
   */
  function ensureSky() {
    if (sky) return sky;
    const geo = new THREE.SphereGeometry(1, 96, 48);
    /* UV 对齐（实测标定，不是猜的）：SphereGeometry 的 u 走 φ，而等距柱状（three 的
       equirectUv）u = atan2(z, x)/2π + 0.5 —— 两者方向相反，所以 u 必须镜像；
       v 不动（球顶 uv.y=1 对应贴图末行，正好是全景底行 → 与 cube 路径一致）。
       验证方法（.tmp A/B）：同一帧对比 cube 路径，u 镜像 + v 不翻 = 逐像素差 0.38/255，
       其余 15 组（v 翻转 / 8 种经度零点 / 镜像与否）= 27–34/255（换了一面墙）。 */
    if (HDRI_SKY_MIRROR_U) {
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
      uv.needsUpdate = true;
    }
    const mat = new THREE.MeshBasicMaterial({
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
      toneMapped: false, // 显示值已压肩过，渲染器不许再套一层色调映射
    });
    sky = new THREE.Mesh(geo, mat);
    sky.name = HDRI_SKY_NAME;
    sky.renderOrder = -1; // 先画背景，其它物体照常盖在上面
    sky.frustumCulled = false; // 跟着相机走，别被包围球裁掉
    return sky;
  }

  /** 背景球跟相机（每帧调；纯色档/没建球时什么都不做） */
  function syncSky() {
    if (!sky || mode !== 'hdri') return null;
    if (camera?.position?.isVector3) sky.position.copy(camera.position);
    return sky.position.toArray();
  }

  /** 造并行曝光/压肩/写像素后的显示贴图 → 贴到背景球上（照明轨原图不动） */
  function mountSky() {
    const s = ensureSky();
    s.material.map = displayTex ?? bgTex;
    s.material.needsUpdate = true;
    if (!s.parent) scene.add(s);
    syncSky();
    return s;
  }

  function unmountSky() {
    if (!sky) return;
    if (sky.parent) scene.remove(sky);
    if (sky.material) {
      sky.material.map = null;
      sky.material.needsUpdate = true;
    }
  }

  function disposeTextures() {
    if (sky?.material) {
      sky.material.map = null;
      sky.material.needsUpdate = true;
    }
    if (bgTex) bgTex.dispose();
    if (envTex) envTex.dispose();
    disposeDisplayTexture(displayTex);
    bgTex = null;
    envTex = null;
    displayTex = null;
    displayInfo = null;
  }

  /** 全景档视角：屏幕 px/度 = 窗口高 / 视角，见 HDRI_VIEW_FOVS 顶部的密度账 */
  function applyViewFov() {
    if (!camera?.isPerspectiveCamera) return null;
    camera.fov = fovPref ?? HDRI_VIEW_FOV_DEFAULT;
    camera.updateProjectionMatrix?.();
    return camera.fov;
  }

  /**
   * 棚地面 / 网格接管。
   * HDRI 档：地面换**影子承接板**（ShadowMaterial 透明、只显软影，全景从板面
   * 透视出来——archviz 把主体"钉"在无限远环境地板上的标准合成手法），网格整组
   * 隐掉（白线压全景）。纯色档：地面材质 / receiveShadow / 网格原样装回。
   */
  function setStudioGround(hdri) {
    const ground = scene.getObjectByName('__poseGround__');
    const grid = scene.getObjectByName('__poseGrid__');
    if (hdri) {
      if (ground) {
        groundRef = ground;
        if (!groundMatSaved) {
          groundMatSaved = ground.material;
          groundRecvSaved = ground.receiveShadow;
          groundPosSaved = ground.position.y;
        }
        if (!catcher) catcher = new THREE.ShadowMaterial({ opacity: 0.35 });
        catcher.fog = false; // 透明影不许和棚雾混色（纯色档雾装回时也互不干扰）
        ground.material = catcher;
        ground.receiveShadow = true;
        ground.visible = true;
      }
      if (grid) grid.visible = false;
    } else if (groundMatSaved) {
      if (ground) {
        ground.material = groundMatSaved;
        ground.receiveShadow = groundRecvSaved;
        ground.visible = true;
        ground.position.y = groundPosSaved; // syncCatcher 挪过影板高度：实心地面回原位
      }
      if (grid) grid.visible = true;
    } else if (ground) {
      // 没进过 HDRI 的纯色档：只补一次网格显式可见（正常恒可见，防御性）
      if (grid) grid.visible = true;
    }
  }

  /** 全场景材质重编译（renderer.shadowMap.enabled 开关后，shader 的阴影采样段要跟着进出） */
  function refreshMaterials() {
    scene.traverse((o) => {
      const mats = o.material;
      if (!mats) return;
      for (const m of Array.isArray(mats) ? mats : [mats]) if (m) m.needsUpdate = true;
    });
  }

  /**
   * 投影开关（影子承接板要有影可收才成立）。
   * 借棚主光 keyLight 临时 castShadow：intensity 压到 45%（主照明交给 HDRI 环境光，
   * 强光只会让影子又黑又硬），2048 shadow map 罩住 ±4m 舞台。
   * 角色网格 castShadow 按 getRoot() 现取现开，退出时逐网格还原快照。
   */
  function setShadow(on) {
    const smap = renderer?.shadowMap;
    /** 给当前角色根下全部网格开投影（幂等记原值；换角色 / refresh 补装新根） */
    const castOn = () => {
      const root = getRoot?.() ?? scene;
      root.traverse((o) => {
        if (!o.isMesh) return;
        if (!castSaved.has(o)) castSaved.set(o, o.castShadow);
        o.castShadow = true;
      });
    };
    if (on) {
      if (shadowSaved) {
        /* refresh（外观切换重建灯光后重压）：applyLook 把 keyLight 强度重置回
           满值 → 压暗丢失，导出会比带素人档亮一截。强度高于快照的 50% 就认定
           被重置过，重新压到快照 45%（压暗态自身 0.45 < 0.5 → 连发 refresh 不叠加） */
        if (keyLight && shadowSaved.key?.light === keyLight && keyLight.intensity > shadowSaved.key.intensity * 0.5) {
          keyLight.intensity = shadowSaved.key.intensity * 0.45;
        }
        if (keyLight) {
          keyLight.castShadow = true;
          keyLight.target.position.set(0, 0.6, 0);
          scene.add(keyLight.target); // 重复 add 同一对象 = 原位不动（幂等）
        }
        castOn(); // 换过角色（切素体 / 加成员）时给新根的网格补上投影
        return;
      }
      shadowSaved = { enabled: !!smap?.enabled, type: smap?.type };
      if (smap) {
        smap.enabled = true;
        smap.type = THREE.PCFSoftShadowMap;
      }
      if (keyLight) {
        shadowSaved.key = { light: keyLight, intensity: keyLight.intensity, castShadow: keyLight.castShadow };
        keyLight.castShadow = true;
        keyLight.intensity *= 0.45;
        const s = keyLight.shadow;
        if (s) {
          s.mapSize.set(2048, 2048);
          s.camera.left = -4;
          s.camera.right = 4;
          s.camera.top = 4;
          s.camera.bottom = -4;
          s.camera.near = 0.5;
          s.camera.far = 25;
          s.bias = -0.0006;
          s.normalBias = 0.02;
          s.camera.updateProjectionMatrix?.();
        }
        keyLight.target.position.set(0, 0.6, 0); // 影区罩住全身
        scene.add(keyLight.target);
      }
      castOn();
      refreshMaterials();
    } else if (shadowSaved) {
      if (smap) {
        smap.enabled = shadowSaved.enabled;
        smap.type = shadowSaved.type ?? THREE.PCFShadowMap;
      }
      if (shadowSaved.key) {
        const { light, intensity, castShadow } = shadowSaved.key;
        light.castShadow = castShadow;
        light.intensity = intensity;
        light.target.position.set(0, 0, 0);
      }
      for (const [o, v] of castSaved) o.castShadow = v;
      castSaved.clear();
      shadowSaved = null;
      refreshMaterials();
    }
  }

  /** 把已载入的贴图装进场景（useHdri / refresh 复用，不重复解码，幂等） */
  function applyHdri() {
    if (!bgTex) return null;
    if (mode !== 'hdri') {
      fogSaved = scene.fog; // 首次进 HDRI 记下雾，切回时原样装回
      if (fovSaved === null && camera?.isPerspectiveCamera) fovSaved = camera.fov; // 进档前的视角，切回装回
    }
    /* 两轨：背景球吃显示轨（曝光/压肩过），环境光吃原始贴图出的 PMREM。
       背景走**球面直采**，不走 scene.background 的 6 面 cube 转换（见 ensureSky 的密度账） */
    mountSky();
    scene.background = null;
    scene.environment = envTex;
    scene.fog = null;
    applyViewFov(); // 全景档视角偏好（没调过就是默认 45°，与棚机位同档）
    setStudioGround(true); // 地面换影子承接板 + 网格隐掉
    setShadow(true); // 借主光打 shadow map（承接板有影可收）
    mode = 'hdri';
    onStateChange?.(mode);
    return mode;
  }

  /**
   * 选文件 → JS 解码 → 装进场景。成功后旧贴图即时释放（换一张不攒显存）。
   * @param {File} file
   * @returns {Promise<{ ok: true, label: string, width: number, height: number }>}
   */
  async function loadFromFile(file) {
    if (!file) throw new Error('没选文件');
    const ext = extOf(file.name);
    if (ext !== 'exr' && ext !== 'hdr') throw new Error(`只收 ${HDRI_ACCEPT}（收到 .${ext || '?'}）`);
    if (file.size > MAX_HDRI_BYTES) {
      throw new Error(`「${file.name}」${(file.size / 1048576).toFixed(1)}MB 超过 ${(MAX_HDRI_BYTES / 1048576).toFixed(0)}MB`);
    }
    const buffer = await file.arrayBuffer();
    let tex;
    try {
      tex = parseByExt(buffer, ext);
    } catch (err) {
      throw new Error(
        `${ext === 'hdr' ? 'HDR' : 'EXR'} 解析失败：${err.message}` +
          `（EXR 支持 未压缩 / RLE / ZIP / PIZ / PXR24 / DWA 压缩，不支持 B44 / B44A 与 deep / multi-part 文件）`,
      );
    }
    const w = tex?.image?.width ?? 0;
    const h = tex?.image?.height ?? 0;
    if (!w || !h) throw new Error('解析出 0 尺寸贴图');
    tex.mapping = THREE.EquirectangularReflectionMapping;
    /* 显示轨：解码 → 自动曝光 → ACES 压肩 → 亮度域锐化 → 显示贴图（4K 全图一趟 JS，
       约 1-2 秒，量级同解码本身）。让出一帧把「正在解码」的提示先画出来，别闷着。
       显示轨炸了不许拖垮照明轨：退回原始贴图直接上屏（等于本功能之前的纯 clamp 行为）。 */
    await new Promise((r) => setTimeout(r, 0));
    let disp = null;
    try {
      disp = buildDisplayTexture(tex);
    } catch (err) {
      console?.warn?.('HDRI 显示轨构建失败，退回原始贴图：', err?.message ?? err);
    }
    // 换一张：旧的先释放再装新的
    disposeTextures();
    bgTex = tex;
    envTex = pmremOf().fromEquirectangular(tex).texture;
    displayTex = disp?.texture ?? null;
    displayInfo = disp
      ? {
          bits: disp.bits,
          exposure: disp.exposure,
          policy: disp.policy,
          p50: disp.p50,
          p95: disp.p95,
          toneMode: disp.toneMode,
          over1Ratio: disp.over1Ratio,
          unsharpRadius: disp.unsharpRadius,
          unsharpAmount: disp.unsharpAmount,
          unsharpClamp: disp.unsharpClamp,
          unsharpHaloK: disp.unsharpHaloK,
          ms: disp.ms,
        }
      : null;
    label = file.name;
    applyHdri(); // 选完文件立即上全景（UX：选了就看见；要纯色点「背景：纯色」切回）
    return { ok: true, label, width: w, height: h, display: displayInfo };
  }

  /** 切回纯色外观：背景回到当前外观色、环境光清空、雾原样装回、地面材质/网格装回（贴图留着） */
  function useColor() {
    if (mode !== 'hdri') return mode;
    unmountSky();
    scene.background = new THREE.Color(lookBg());
    scene.environment = null;
    scene.fog = fogSaved ?? new THREE.Fog(lookBg(), 14, 46);
    if (fovSaved !== null && camera?.isPerspectiveCamera) {
      // 全景档改过的视角装回进档前那档（棚机位 45°），别把大视角带回纯色
      camera.fov = fovSaved;
      camera.updateProjectionMatrix?.();
    }
    fovSaved = null;
    setShadow(false); // 先停投影（承接板随即变回实心地面，shadow map 一并撤）
    setStudioGround(false);
    mode = 'color';
    onStateChange?.(mode);
    return mode;
  }
  /**
   * 重建显示轨（标定 / 单测 / A-B 对比用）：照明轨原图一字不动，只重做
   * 「解码 → 曝光 → 压肩 → 锐化 → 写像素」。传 { bits: 'byte'|'half', unsharpRadius,
   * unsharpAmount, exposure, exposureTarget } 覆盖默认档；不传按 HDRI_DISPLAY 当前默认重建。
   * 旧的显示贴图即时释放（连发不攒显存）；炸了返回 null 并保持现状（照明轨不受影响）。
   * @returns {object|null} 新的显示轨参数
   */
  function rebuildDisplay(opts = {}) {
    if (!bgTex) return null;
    let disp = null;
    try {
      disp = buildDisplayTexture(bgTex, opts);
    } catch (err) {
      console?.warn?.('HDRI 显示轨重建失败，保持现状：', err?.message ?? err);
      return null;
    }
    const prev = displayTex;
    displayTex = disp.texture;
    displayInfo = {
      bits: disp.bits,
      exposure: disp.exposure,
      policy: disp.policy,
      p50: disp.p50,
      p95: disp.p95,
      toneMode: disp.toneMode,
      over1Ratio: disp.over1Ratio,
      unsharpRadius: disp.unsharpRadius,
      unsharpAmount: disp.unsharpAmount,
      unsharpClamp: disp.unsharpClamp,
      unsharpHaloK: disp.unsharpHaloK,
      ms: disp.ms,
    };
    if (prev && prev !== displayTex) disposeDisplayTexture(prev);
    if (mode === 'hdri') mountSky();
    return displayInfo;
  }


  /**
   * 全景档视角（度）偏好：只在全景档作用在相机上。
   * 取值落在 HDRI_VIEW_FOVS 的上下限内（UI 下拉只给清单里那几档）。
   * @returns {number|null} 生效的视角；没接相机返回 null
   */
  function setViewFov(deg) {
    const n = Number(deg);
    if (!Number.isFinite(n)) return null;
    const lo = HDRI_VIEW_FOVS[0];
    const hi = HDRI_VIEW_FOVS[HDRI_VIEW_FOVS.length - 1];
    fovPref = Math.min(hi, Math.max(lo, n));
    return mode === 'hdri' ? applyViewFov() : fovPref;
  }

  /** 当前全景档视角偏好（没调过 = 默认档） */
  function getViewFov() {
    return fovPref ?? HDRI_VIEW_FOV_DEFAULT;
  }

  /** 切到全景背景（须已载入） */
  function useHdri() {
    if (!bgTex) return null;
    return applyHdri();
  }

  /** 全景 ↔ 纯色 一键来回（没贴图时原地不动，返回当前档） */
  function toggle() {
    if (mode === 'hdri') return useColor();
    return bgTex ? useHdri() : mode;
  }

  /**
   * 按当前档把接管状态重新压一遍场景。
   * 外观切换（applyLook）会重建网格对象（新 GridHelper visible 默认 true），
   * 全景在位时切完外观必须调这个把新网格再隐掉、承接板材质重新压上，
   * 否则白网格又盖回环境地板上。
   */
  function refresh() {
    if (mode === 'hdri') return applyHdri();
    return mode;
  }

  /**
   * 影子承接板高度跟随角色走位（渲染循环每帧调）：
   * 用户把素人往下拖到全景里的落脚处时，影板跟着脚底走，
   * 影子始终贴在脚下而不是悬在半空。
   * @param {number} footY 角色 holder 的世界 Y
   */
  function syncCatcher(footY = 0) {
    if (mode !== 'hdri' || !groundRef) return;
    groundRef.position.y = footY - 0.02;
  }

  /** 卸载：贴图 / PMREM / 承接板全释放，场景回纯色（刷新页面前手动清场用） */
  function dispose() {
    useColor();
    disposeTextures();
    if (pmrem) pmrem.dispose();
    pmrem = null;
    if (catcher) catcher.dispose();
    catcher = null;
    groundRef = null;
    groundMatSaved = null;
    label = '';
  }

  return {
    get mode() {
      return mode;
    },
    get loaded() {
      return !!bgTex;
    },
    get label() {
      return label;
    },
    /** 纯色档实心地面已换成透明影子承接板？（HDRI 档 true） */
    get groundCatcher() {
      return mode === 'hdri' && !!groundMatSaved;
    },
    /** 投影开关中？（借主光 castShadow + renderer.shadowMap） */
    get shadowOn() {
      return !!shadowSaved;
    },
    /** 全景档生效视角（度） */
    get viewFov() {
      return getViewFov();
    },
    /** 背景贴的是显示轨（压肩/锐化过）还是原始贴图？ */
    get backgroundTrack() {
      return displayTex ? 'display' : 'raw';
    },
    /** 照明轨原图读数（e2e 判「PMREM 的源头仍是原始 half 线性贴图，没被显示轨改过」） */
    get rawInfo() {
      return bgTex
        ? {
            width: bgTex.image.width,
            height: bgTex.image.height,
            type: bgTex.type,
            colorSpace: bgTex.colorSpace,
            array: bgTex.image.data?.constructor?.name ?? '',
          }
        : null;
    },
    /**
     * 显示轨像素（RGBA **字节**，等距柱状原图序，与 background 用的同一份显示轨）。
     * 全景框选面板画缩略图用（ui/panoCropPanel.js）—— half 档在这里统一压成 8bit，
     * 只读不改状态；显示轨没建成（炸过退回原始贴图）时给 null，调用方自己兜底。
     */
    get displayPixels() {
      if (!displayTex) return null;
      const img = displayTex.image;
      const w = img.width;
      const h = img.height;
      if (!w || !h || !img.data) return null;
      const src = img.data;
      const half = displayTex.type === THREE.HalfFloatType;
      const out = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h * 4; i++) {
        // half → 字节：走 three 主出口的 DataUtils（**不是** addons/utils —— 装的 0.170 里那条路径不存在，Node import 会炸）
        const val = half ? THREE.DataUtils.fromHalfFloat(src[i]) : src[i];
        out[i] = Math.round(Math.max(0, Math.min(1, val)) * 255);
      }
      return { width: w, height: h, bits: half ? 'half' : 'byte', data: out, label };
    },
    info: () =>
      bgTex
        ? {
            label,
            width: bgTex.image.width,
            height: bgTex.image.height,
            mb: Math.round((bgTex.image.width * bgTex.image.height * 6) / 1048576),
            /** 显示轨参数（null = 显示轨炸过，背景退回原始贴图直出） */
            display: displayInfo,
            backgroundTrack: displayTex ? 'display' : 'raw',
            /** 背景球：等距柱状直采（不走 scene.background 的 cube 转换） */
            sky: sky
              ? {
                  name: sky.name,
                  inScene: sky.parent === scene,
                  isMesh: sky.isMesh === true,
                  backSide: sky.material?.side === THREE.BackSide,
                  depthTest: sky.material?.depthTest === true,
                  toneMapped: sky.material?.toneMapped === true,
                  segments: [sky.geometry?.parameters?.widthSegments, sky.geometry?.parameters?.heightSegments],
                  mapW: sky.material?.map?.image?.width ?? 0,
                  mapH: sky.material?.map?.image?.height ?? 0,
                  pos: sky.position.toArray(),
                }
              : null,
            viewFov: getViewFov(),
          }
        : null,
    loadFromFile,
    useColor,
    useHdri,
    toggle,
    refresh,
    syncCatcher,
    syncSky,
    get skyMesh() {
      return sky;
    },
    setViewFov,
    getViewFov,
    rebuildDisplay,
    dispose,
  };
}
