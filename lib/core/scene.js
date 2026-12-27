import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/**
 * 两套渲染外观：
 *  · studio —— 参考图的「灰色摄影棚 + 无缝地面 + 细网格 + 柔光」
 *  · dark   —— 深色工作台风格（原配色）
 */
export const LOOKS = {
  studio: {
    label: '摄影棚',
    /* 深一档的灰棚 + 亮一档的网格：白色黏土与背景拉开层次，
       避免「白模贴白墙」整体发白；网格线比受光后的地面亮，才看得清。 */
    bg: 0x8f8f8f,
    ground: 0x989898,
    grid: [0xb4b4b4, 0xa0a0a0],
    gridOpacity: 0.5,
    gridDivisions: 96,
    fog: [14, 46],
    /* three r155+ 默认 useLegacyLights = false：直接光强度按物理单位计算
       （漫反射 = albedo × intensity / π）。原先 hemi 1.7 + key 3.1 + fill 0.9
       的叠加亮度 > 1，白色黏土的受光面被直接裁成纯白、失去体积感；
       调低到叠加峰值 ≈ 0.95，保留明暗过渡。 */
    hemi: [0xf5f7fa, 0x8c8c8c, 1.05],
    key: [0xffffff, 2.0],
    fill: 0.45,
  },
  dark: {
    label: '暗色',
    /* 网格只做参照，不做画面主体：线是灰色的、不抢人，但必须压得住受光后的地面。
       坑在两种材质不同源 —— 地面是受光材质，亮起来等于「地面色 × 灯光」；GridHelper
       的线是固定色，不受光。线色贴着地面写，画出来就是一片糊；这里把线色抬到地面
       之上约一档半，再靠 opacity 0.85 与雾收掉锐利感。轴向中心线只比普通线亮一点。 */
    bg: 0x1f2024,
    ground: 0x2a2b30,
    grid: [0x5f6570, 0x4e545f],
    gridOpacity: 0.9,
    gridDivisions: 48,   // 0.5m 一格：96 格的 1px 线在 1× 屏上糊成一片灰
    fog: [10, 34],       // 近处清楚、远处化开：地面在视野尽头没有硬边
    hemi: [0x9fb7ff, 0x20242c, 1.5],
    key: [0xfff3e0, 3.0],
    fill: 0.5,
  },
};

/** 素体脚底所在平面（外部模型站立原点即地面） */
export const GROUND_Y = -0.01;

function makeGrid(L) {
  const g = new THREE.GridHelper(24, L.gridDivisions ?? 96, L.grid[0], L.grid[1]);
  /* GridHelper 没有 isGridHelper 标记，靠名字识别（导出参考图时要隐藏） */
  g.name = '__poseGrid__';
  g.material.opacity = L.gridOpacity;
  g.material.transparent = true;
  g.material.depthWrite = false;
  g.position.y = GROUND_Y + 0.002;
  return g;
}

/**
 * 创建基础场景：相机 / 渲染器 / 灯光 / 地面 / 网格 / 轨道控制器 / 角色根节点。
 * 对应 ArtCraft engine/scene.ts 的简化版。
 */
export function createScene(container) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(LOOKS.studio.bg);
  scene.fog = new THREE.Fog(LOOKS.studio.bg, ...LOOKS.studio.fog);

  /** 容器尺寸优先（容器化舞台）；未布局（0×0）时回落视口——SPA 的 #canvas-host 是全屏 inset:0，等价视口。 */
  const sizeNow = () => ({
    w: container.clientWidth || innerWidth,
    h: container.clientHeight || innerHeight,
  });

  const camera = new THREE.PerspectiveCamera(45, sizeNow().w / sizeNow().h, 0.05, 100);
  camera.position.set(1.55, 1.35, 2.55);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    // 截图（toDataURL）需要保留绘制缓冲
    preserveDrawingBuffer: true,
  });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  const _s0 = sizeNow();
  renderer.setSize(_s0.w, _s0.h);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.appendChild(renderer.domElement);
  /* 显示尺寸交给 CSS 铺满容器，缓冲尺寸允许滞后（见 resize 的节流）。setSize 默认把
     canvas 的 CSS 尺寸钉成当时那一帧的 px —— 缩放节点时容器每帧在变、缓冲 80ms 才跟一次，
     滞后的那一截就在容器边上留一条底色缝，一缩一放地闪。CSS 铺满之后缓冲滞后只是短暂拉伸，
     80ms 内回到精确分辨率，边上不再露缝。 */
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%';

  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.target.set(0, 0.92, 0);
  orbit.enableDamping = true;

  /* 角色根节点：切换素体时只增删这一层 */
  const group = new THREE.Group();
  group.name = 'characterRoot';
  scene.add(group);

  const hemi = new THREE.HemisphereLight(
    LOOKS.studio.hemi[0],
    LOOKS.studio.hemi[1],
    LOOKS.studio.hemi[2],
  );
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(
    LOOKS.studio.key[0],
    LOOKS.studio.key[1],
  );
  keyLight.position.set(3.2, 4.4, 2.6);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xffffff, LOOKS.studio.fill);
  fillLight.position.set(-3.5, 2.2, -2.8);
  scene.add(fillLight);

  /* 无缝地面：depthWrite 关闭，避免与半透明网格互相遮挡 */
  const groundMat = new THREE.MeshStandardMaterial({
    color: LOOKS.studio.ground,
    roughness: 0.98,
    metalness: 0.0,
    depthWrite: false,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = GROUND_Y;
  /* 命名标记：导出剪影 / 深度图时需要隐藏地面与网格（见 export/poseImage.js） */
  ground.name = '__poseGround__';
  scene.add(ground);

  let grid = makeGrid(LOOKS.studio);
  scene.add(grid);

  let lookKey = 'studio';
  /* 背景接管守卫（HDRI 全景背景用，见 core/hdriBackground.js）：
     外部把 scene.background 换成贴图 / 摘掉雾之后，外观切换只动灯光 / 地面 / 网格，
     不许再对贴图调 setHex（Color 方法，贴图没有）或对 null 雾调 color。 */
  let bgGuard = null;
  function setBgGuard(fn) {
    bgGuard = typeof fn === 'function' ? fn : null;
  }

  /** 切换渲染外观（摄影棚 / 暗色） */
  function applyLook(key) {
    const L = LOOKS[key] || LOOKS.studio;
    lookKey = LOOKS[key] ? key : 'studio';

    if (!bgGuard?.()) {
      scene.background.setHex(L.bg);
      scene.fog.color.setHex(L.bg);
      scene.fog.near = L.fog[0];
      scene.fog.far = L.fog[1];
    }
    groundMat.color.setHex(L.ground);

    scene.remove(grid);
    grid.geometry.dispose();
    grid.material.dispose();
    grid = makeGrid(L);
    scene.add(grid);

    hemi.color.setHex(L.hemi[0]);
    hemi.groundColor.setHex(L.hemi[1]);
    hemi.intensity = L.hemi[2];
    keyLight.color.setHex(L.key[0]);
    keyLight.intensity = L.key[1];
    fillLight.intensity = L.fill ?? 0.6;

    return lookKey;
  }

  /** 按素体调整取景（各模型根节点朝向不同，需要各自的机位） */
  function setView(view) {
    if (!view) return;
    camera.position.fromArray(view.camera);
    orbit.target.fromArray(view.target);
    orbit.update();
  }

  function resize() {
    const { w, h } = sizeNow();
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // bufferScale：拖拽期降分辨率的系数（stage 的 applyDragRes 写它）——RO 在拖拽中
    // 也会被面板 DOM 抖动触发，resize 读系数才不会把低分辨率缓冲冲回全尺寸。
    renderer.setSize(w * bufferScale, h * bufferScale, false);   // false：显示尺寸由 CSS 铺满，别把 canvas 钉回 px
    /* setSize 给 canvas 换尺寸 = 重开绘图缓冲，旧内容全清（preserveDrawingBuffer 保不住这一次）。
       而 ResizeObserver 的回调跑在 rAF 之后、绘制之前 —— 不就地补一帧，这一帧 paint 拿到的就是
       空缓冲：棚是浅灰（LOOKS.studio.bg 0x8f8f8f），容器底是深色，缩放节点时每节流一次闪一帧深底。
       补这一帧把缓冲画回来，闪帧消失；它顶替的正是下一帧那次 render，不额外花 GPU。 */
    renderer.render(scene, camera);
  }
  /* 容器化尺寸：ResizeObserver 盯容器（不只 window）。SPA 的 #canvas-host 全屏 inset:0，
     随窗口缩放等价于旧 window resize；容器化消费方（导演台舞台）容器变尺寸即精确适配。
     observe 首次即触发一次，覆盖「先 0×0 后布局」的异步装载场景。
     但拖拽/缩放节点时容器尺寸每帧都变，setSize 逐帧重建帧缓冲很贵 —— 节流到 ~80ms 一次，
     过程跟手又不逐帧重建，停手补一次到位（settle 收敛会让 3D 整段滞后，看着像不动）。 */
  let resizeTimer = 0;
  let lastResize = 0;
  let bufferScale = 1;
  const doResize = () => { lastResize = performance.now(); resize(); };
  /* 节流而非 settle 收敛：首帧即 resize、拖拽过程中 ~80ms 一次、收尾补一次。
     settle 收敛会让 3D 整段滞后（拖的过程缓冲不更新，看着像不动/卡）；节流让 3D 跟手，
     又不逐帧重建帧缓冲。 */
  const scheduleResize = () => {
    const now = performance.now();
    if (now - lastResize >= 80) { doResize(); return; }
    if (!resizeTimer) {
      resizeTimer = setTimeout(() => { resizeTimer = 0; doResize(); }, 80 - (now - lastResize));
    }
  };
  const ro = new ResizeObserver(() => scheduleResize());
  ro.observe(container);

  return {
    scene,
    camera,
    renderer,
    orbit,
    group,
    /** 缓冲尺寸系数（1 = 全尺寸）：拖拽期 0.66 省 fillrate；写它即重排缓冲 */
    setBufferScale: (k) => { bufferScale = k > 0 ? k : 1; resize(); },
    /** 棚主光（HDRI 档借它当投影光：castShadow 临时打开，见 core/hdriBackground.js） */
    keyLight,
    applyLook,
    getLook: () => lookKey,
    /** 当前外观的纯色背景色（hex）—— HDRI 层切回纯色时对表 */
    getLookBg: () => (LOOKS[lookKey] || LOOKS.studio).bg,
    setBgGuard,
    setView,
    resize,
    /** 清理：断开 ResizeObserver（renderer / orbit 的销毁由调用方 destroy 负责）。 */
    dispose() {
      ro.disconnect();
      if (resizeTimer) clearTimeout(resizeTimer);
    },
  };
}
