/**
 * 姿态图形导出 —— 把当前骨架输出成 AI 姿态控制常用的六张图：
 *   骨架 / 剪影 / 深度 / 法线 / 线稿 / 着色
 *   （档位对齐 posemy.art 的 Open Pose / Depth / Canny / Normals / Regular）
 *
 *   skeleton    OpenPose 风格彩色骨架图（BODY_25 连线 + 关节点，黑底）
 *   silhouette  白色剪影图（segmentation / 形状参考）
 *   depth       灰度深度图（近亮远暗，ControlNet depth 的输入格式）
 *
 * 为什么导图而不是只导 JSON：灰度图 / 骨架图是姿态控制类模型
 * （ControlNet openpose / depth、图像参考图）的标准输入，一张图同时
 * 锁住姿态、体型与机位；纯角度数值只有本编辑器认得。
 * 支持多人：场上每个角色都会画进同一张图（OpenPose 本身就是多人格式）。
 *
 * 三种图共用一台「导出相机」：骨架图的关节投影与剪影 / 深度图的轮廓
 * 必须来自同一视点，否则线稿会和形状错位。
 */

import * as THREE from 'three';
import { collectBody25 } from '../pose/openpose.js';

/**
 * 编辑器专属对象名：导出参考图时整批隐藏（AI 输入要的是素人，不是编辑器的辅助层）。
 * 名字是唯一的挂钩方式 —— 装填 / gizmo / 面板各自 export 自己那一份，这里按名字收口。
 *  · __poseSplat__ / __poseSplatBox__：场地装填出来的点云与包围盒线框
 *    （core/locationStage.js，只可见于视口；导出的 6 张图里一律不含房间）
 *  · __poseHdriSky__ **不在表内**：背景球进导出是锁测行为（tests/e2eHdri.mjs
 *    「HDRI 档 vs 纯色档着色导出指纹不同」）—— 全景是这张照片的环境与打光，
 *    不是编辑器辅助层。docs/location-pipeline.md §7-3 曾提议把它一起隐藏，
 *    与锁测口径冲突，按锁测走（要改就是改产品口径，得整批重跑 e2eHdri）。
 */
export const EDITOR_ONLY = new Set([
  '__outline__',
  '__poseGround__',
  '__poseGrid__',
  '__FKHelperSphere__',
  '__refPlanes__',
  '__propSelect__',
  '__propGizmo__',
  '__poseSplat__',
  '__poseSplatBox__',
]);


/** BODY_25 骨骼连线（与 OpenPose 官方 BODY_25 模板同序） */
export const BODY_25_PAIRS = [
  [1, 2], [2, 3], [3, 4], [1, 5], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10], [10, 11],
  [8, 12], [12, 13], [13, 14], [1, 15], [15, 17], [1, 16], [16, 18], [3, 19],
  [19, 20], [20, 21], [2, 22], [22, 23], [23, 24], [11, 24], [21, 22],
];

/** 连线配色（OpenPose 模板是 BGR，这里已转成 RGB） */
export const PAIR_COLORS = [
  [85, 0, 255], [0, 0, 255], [255, 0, 170], [0, 85, 255], [255, 85, 85],
  [255, 85, 0], [255, 85, 0], [255, 170, 0], [0, 0, 255], [255, 85, 0],
  [255, 0, 0], [85, 255, 0], [85, 85, 85], [0, 170, 0], [255, 0, 85],
  [0, 85, 0], [0, 0, 85], [0, 0, 0], [0, 0, 0], [255, 255, 255],
  [0, 0, 0], [255, 255, 170], [170, 0, 255], [0, 255, 255], [255, 255, 255],
];

/** 关节点配色（同上，BGR → RGB） */
export const POINT_COLORS = [
  [141, 46, 125], [64, 198, 123], [241, 47, 122], [97, 105, 255], [244, 196, 0],
  [121, 51, 155], [214, 86, 83], [0, 203, 200], [18, 18, 18], [0, 155, 0],
  [255, 0, 0], [0, 255, 0], [85, 85, 85], [0, 128, 0], [128, 0, 0],
  [0, 0, 150], [255, 255, 170], [170, 0, 255], [128, 85, 128], [255, 170, 170],
  [0, 85, 0], [85, 0, 85], [85, 0, 0], [85, 85, 0], [85, 255, 0],
];

/** 可选导出视角：视线方向（世界坐标，指向相机） */
export const EXPORT_VIEWS = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  front34: [0.55, 0.12, 1],
  current: null,
};

const _v = new THREE.Vector3();
const _box = new THREE.Box3();
const _extraBox = new THREE.Box3();

/**
 * 所有角色骨骼的世界包围盒（导出相机取景用）。
 * @param {Array} hipsList 每副骨架的髋骨
 * @param {Array} [extras] 额外要算进取景的物体（道具）：长武器 / 椅子只在骨骼包围盒外，
 *   不算进来导出图会把它们裁掉
 */
export function boundsOfHips(hipsList, extras = []) {
  _box.makeEmpty();
  for (const hips of hipsList) {
    hips.updateMatrixWorld(true);
    hips.traverse((b) => {
      if (!b.isBone) return;
      b.getWorldPosition(_v);
      _box.expandByPoint(_v);
    });
  }
  for (const obj of extras ?? []) {
    if (!obj || typeof obj.traverse !== 'function') continue;
    obj.updateMatrixWorld(true);
    _box.expandByObject(obj);
  }
  if (_box.isEmpty()) return { center: new THREE.Vector3(), radius: 1 };
  return { center: _box.getCenter(new THREE.Vector3()), radius: _box.getSize(_v).length() / 2 };
}

/**
 * 构造导出相机。fov 取小（30°）以接近正交，减少透视畸变 ——
 * 姿态参考图要的是关节位置准确，不是画面有冲击力。
 */
export function makeExportCamera({ camera, view = 'front', center, radius }) {
  const dir = EXPORT_VIEWS[view];
  if (!dir) {
    // current：沿用现场相机，只把宽高比换成 1:1
    const cam = camera.clone();
    cam.aspect = 1;
    cam.updateProjectionMatrix();
    return cam;
  }
  const fov = 30;
  const dist = (radius / Math.tan((fov * Math.PI) / 360)) * 1.12;
  const cam = new THREE.PerspectiveCamera(fov, 1, Math.max(0.05, dist - radius * 1.6), dist + radius * 2.4);
  _v.set(dir[0], dir[1], dir[2]).normalize();
  cam.position.copy(center).addScaledVector(_v, dist);
  cam.up.set(0, 1, 0);
  cam.lookAt(center);
  cam.updateMatrixWorld(true);
  return cam;
}

/** BODY_25 世界坐标 → 像素坐标（y 已翻转为图像坐标，与 OpenPose 一致） */
export function projectToPixels(joints, camera, width, height) {
  return joints.map((p) => {
    if (!p) return null;
    _v.set(p.x, p.y, p.z).project(camera);
    if (_v.z > 1) return null; // 相机背后
    return { x: (_v.x * 0.5 + 0.5) * width, y: (-_v.y * 0.5 + 0.5) * height };
  });
}

/**
 * 画 OpenPose 风格骨架图（不需要 WebGL，纯 2D 投影）。
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<Array<{x,y}|null>>} persons 每个角色的 BODY_25 像素关节
 */
export function drawSkeleton(ctx, persons, { width, height, scale = 1, background = '#000' } = {}) {
  ctx.save();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, 7 * scale);

  for (const kp of persons) {
    for (let i = 0; i < BODY_25_PAIRS.length; i++) {
      const [a, b] = BODY_25_PAIRS[i];
      const pa = kp[a];
      const pb = kp[b];
      if (!pa || !pb) continue;
      const c = PAIR_COLORS[i] || [255, 255, 255];
      ctx.strokeStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    const r = Math.max(2.5, 8 * scale);
    for (let i = 0; i < kp.length; i++) {
      const p = kp[i];
      if (!p) continue;
      const c = POINT_COLORS[i] || [255, 255, 255];
      ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * 离屏渲染并取回原始像素（RGBA8）。
 *
 * 为什么走 WebGLRenderTarget 而不是读默认帧缓冲：
 *  1. 无 MSAA —— 轮廓处的抗锯齿像素会把深度打包值「混」成中间值，
 *     解出来是乱深度，图上就是椒盐噪点；
 *  2. 无 sRGB 输出编码 —— 默认帧缓冲会走 colorspace_fragment，
 *     把 packDepthToRGBA 的每个字节再套一次传递函数，解码直接错位；
 *  3. 无 alpha 预乘合成 —— 深度图的 alpha 通道装的是最低位（≈0.5），
 *     经 drawImage 合成会被当成半透明像素重新缩放 RGB。
 * GL 原点在左下，这里顺手翻成图像坐标。
 */
export function renderToBytes(renderer, scene, camera, size, { srgb = false } = {}) {
  /* shaded（真实材质 / 光照）要走 sRGB 输出编码：RT 默认线性编码，
     直接读像素会比默认帧缓冲暗一档（视频看着黑）。深度 / 剪影保持线性。
     colorSpace 在构造时才读进 texture，事后赋值无效 —— 必须传构造选项 */
  const rt = new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
    colorSpace: srgb ? THREE.SRGBColorSpace : THREE.LinearSRGB,
  });
  const buf = new Uint8Array(size * size * 4);
  renderer.setRenderTarget(rt);
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(rt, 0, 0, size, size, buf);
  renderer.setRenderTarget(null);
  rt.dispose();

  const out = new Uint8ClampedArray(buf.length);
  const row = size * 4;
  for (let y = 0; y < size; y++) {
    out.set(buf.subarray((size - 1 - y) * row, (size - y) * row), y * row);
  }
  return out;
}

/** RGBA 字节 → PNG data URL */
function bytesToPng(bytes, size) {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.putImageData(new ImageData(bytes, size, size), 0, 0);
  return canvas.toDataURL('image/png');
}

function makeCanvas(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

/**
 * 主体在相机视空间的深度区间（近端 / 远端），用作灰度深度图的色阶端点。
 * 端点必须贴着主体：用相机 near/far 的话，人体只占中间一小段，
 * 出来的图要么全白要么全黑。
 */
export function viewDepthRange(hipsList, cam, extras = []) {
  cam.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(cam.matrixWorld).invert();
  let min = Infinity;
  let max = -Infinity;
  for (const hips of hipsList) {
    hips.traverse((b) => {
      if (!b.isBone) return;
      _v.setFromMatrixPosition(b.matrixWorld).applyMatrix4(inv);
      const z = -_v.z;
      if (z < min) min = z;
      if (z > max) max = z;
    });
  }
  /* 道具也吃这同一段色阶：只按骨骼归一的话，伸到身前的剑会整段贴到最亮 / 最暗端 */
  _extraBox.makeEmpty();
  for (const obj of extras ?? []) {
    if (!obj || typeof obj.traverse !== 'function') continue;
    obj.updateMatrixWorld(true);
    _extraBox.expandByObject(obj);
  }
  if (!_extraBox.isEmpty()) {
    for (const x of [_extraBox.min.x, _extraBox.max.x]) {
      for (const y of [_extraBox.min.y, _extraBox.max.y]) {
        for (const z of [_extraBox.min.z, _extraBox.max.z]) {
          _v.set(x, y, z).applyMatrix4(inv);
          const d = -_v.z;
          if (d < min) min = d;
          if (d > max) max = d;
        }
      }
    }
  }
  if (!isFinite(min) || !isFinite(max)) return { min: 0, max: 1 };
  /* 关节点只是骨架，皮肉还会往前凸：两端各留一点余量 */
  const pad = Math.max(0.12, (max - min) * 0.25);
  return { min: min - pad, max: max + pad };
}

/**
 * 灰度深度图材质：直接在着色器里输出视空间深度。
 *
 * 为什么不用 MeshDepthMaterial(RGBADepthPacking)：实测离屏渲染出来的
 * 打包字节 R 通道恒为 0（packed ≈ 0.001，解出来全部贴到 near 平面），
 * 32 位打包在这条通路上不可靠，CPU 端怎么归一化都是噪点。
 * 这里改成 basic 材质 + onBeforeCompile：project_vertex 之后 mvPosition
 * 已经在视空间（蒙皮也已完成），取 -z 线性归一即可，逐顶点插值天然平滑。
 */
export function createDepthMaterial(dMin, dMax) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDMin = { value: dMin };
    shader.uniforms.uSpan = { value: Math.max(1e-4, dMax - dMin) };
    shader.vertexShader =
      'varying float vDepthGray;\nuniform float uDMin;\nuniform float uSpan;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>
  vDepthGray = clamp(1.0 - (-mvPosition.z - uDMin) / uSpan, 0.0, 1.0);`,
      );
    shader.fragmentShader =
      'varying float vDepthGray;\n' +
      /* 注意：meshbasic_frag 里没有字面量 gl_FragColor 赋值，它在
         <opaque_fragment> 这个 chunk 内部 —— 直接 replace 那行会静默失配，
         材质就退回纯白输出（实测就是这样整张图全白）。改在 chunk 之后覆盖。 */
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        '#include <opaque_fragment>\n  gl_FragColor = vec4( vec3( vDepthGray ), diffuseColor.a );',
      );
  };
  /* 每个深度区间都要重新编译，别复用缓存的程序 */
  mat.customProgramCacheKey = () => `depth_${dMin.toFixed(3)}_${dMax.toFixed(3)}`;
  return mat;
}

/**
 * 生成六张参考图（同一台导出相机，保证线稿 / 骨架 / 深度互相对齐）。
 *
 * 输出档位对齐 posemy.art 的「Open Pose / Depth / Canny / Normals / Regular」：
 *   skeleton    OpenPose 风格彩色骨架图（BODY_25 连线 + 关节点，黑底）
 *   silhouette  白色剪影图（segmentation / 形状参考，等价分割 mask）
 *   depth       灰度深度图（近亮远暗，ControlNet depth 的输入格式）
 *   normal      视空间法线图（MeshNormalMaterial，ControlNet normal 的输入格式）
 *   lineart     白底黑线线稿（轮廓 + 遮挡/褶皱边，Sobel 近似 Canny，ControlNet lineart）
 *   shaded      保留光照与轮廓的着色图（成品观感参考）
 *
 * @param {object} p
 * @param {THREE.WebGLRenderer} p.renderer
 * @param {THREE.Scene} p.scene
 * @param {THREE.Camera} p.camera 现场相机（view = 'current' 时使用）
 * @param {THREE.Bone[]} p.hipsList 场上所有角色的髋骨
 * @param {THREE.Object3D[]} [p.hide] 导出期间需要隐藏的编辑器辅助物
 * @param {string} [p.view] front / back / left / right / front34 / current
 * @param {number} [p.size] 输出边长（像素，正方形，见 EXPORT_SIZES）
 * @returns {{ skeleton: string, silhouette: string, depth: string, normal: string, lineart: string, shaded: string, view: string, size: number, formats: Array<{key:string,label:string,suffix:string,hint:string}> }}
 */
export function renderPoseImages({
  renderer,
  scene,
  camera,
  hipsList,
  extras = [],
  hide = [],
  view = 'front',
  size = 512,
}) {
  const { center, radius } = boundsOfHips(hipsList, extras);
  const cam = makeExportCamera({ camera, view, center, radius });

  /* 导出期间统一隐藏：编辑器辅助物 + 轮廓壳 + 地面 / 网格 */
  const hidden = [];
  const hideOnce = (o) => {
    if (o && o.visible) {
      hidden.push(o);
      o.visible = false;
    }
  };
  hide.forEach(hideOnce);
  /* 隐藏清单取自文件顶部的 EDITOR_ONLY（唯一一份，测试直接断言它的内容） */
  scene.traverse((o) => {
    if (EDITOR_ONLY.has(o.name) || o.isGridHelper) hideOnce(o);
  });


  /* 轮廓壳（倒角）默认在导出期间隐藏；着色图（shaded）这一张要把它显示出来
     —— 白色黏土没有肌肉刻线，轮廓线是 AI 唯一能读到的形体线。
     这里单独收集一份，用完立刻关回去：不能依赖 finally 的 hidden 复原
     （导出前就隐藏的对象不在 hidden 里，复原时不会把它关掉）。 */
  const outlineShells = [];
  scene.traverse((o) => {
    if (o.name === '__outline__') outlineShells.push(o);
  });


  const oldBg = scene.background;
  const oldFog = scene.fog;
  const oldOverride = scene.overrideMaterial;
  scene.fog = null;

  try {
    /* 1) 骨架图：关节投影 → 2D 画布（不经过 WebGL） */
    const persons = hipsList.map((h) => projectToPixels(collectBody25(h), cam, size, size));
    const skCanvas = makeCanvas(size);
    drawSkeleton(skCanvas.getContext('2d'), persons, {
      width: size,
      height: size,
      scale: size / 512,
    });
    const skeleton = skCanvas.toDataURL('image/png');

    /* 2) 剪影图：整体白色、无光照 */
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
    scene.overrideMaterial = white;
    scene.background = new THREE.Color(0x000000);
    const silBytes = renderToBytes(renderer, scene, cam, size);

    /* 3) 深度图：视空间深度线性归一（近亮远暗，黑底）
       —— 同一份字节同时是线稿的深度源（同一台相机同一次渲染 → 线稿与深度天然对齐） */
    const { min: dMin, max: dMax } = viewDepthRange(hipsList, cam, extras);
    const depthMat = createDepthMaterial(dMin, dMax);
    scene.overrideMaterial = depthMat;
    const depBytes = renderToBytes(renderer, scene, cam, size);

    /* 4) 法线图（ControlNet normal 的输入格式）：视空间法线 → RGB。
       MeshNormalMaterial 自带 skinning（normal 顶点着色器含 skinbase / skinning chunk）
       与「normal × 0.5 + 0.5」输出，不用再写 onBeforeCompile。 */
    const normalMat = new THREE.MeshNormalMaterial();
    scene.background = new THREE.Color(0x000000);
    scene.overrideMaterial = normalMat;
    const normal = bytesToPng(fillOpaque(renderToBytes(renderer, scene, cam, size)), size);

    /* 5) 线稿图（PoseMy.Art 的 Canny 档）：轮廓边 = Sobel(mask)，
       褶皱 / 遮挡边 = Sobel(连续深度) 且落在主体内部 —— 两条边缺一不可：
       只有轮廓边的线稿对 AI 等于「只有剪影」，「手臂挡躯干」那条线才是姿态信息。
       mask 用剪影字节、深度用上面那张深度图的字节（只读不改，导出的 PNG 不受影响）。 */
    const lineart = (() => {
      const { bytes } = renderLineArt({ maskBytes: silBytes, depthBytes: depBytes, size });
      return bytesToPng(bytes, size);
    })();

    /* 剪影 / 深度出图：补不透明通道（RGB 已在线稿里用完，这里只补 alpha） */
    const silhouette = (() => {
      for (let i = 3; i < silBytes.length; i += 4) silBytes[i] = 255; // PNG 不带透明
      return bytesToPng(silBytes, size);
    })();
    const depth = (() => {
      for (let i = 3; i < depBytes.length; i += 4) depBytes[i] = 255;
      return bytesToPng(depBytes, size);
    })();

    /* 6) 着色图（PoseMy.Art 的 Regular 档）：还原材质与光照 + 显示轮廓壳。
       轮廓壳用完必须关回去（见上面 outlineShells 的说明）。 */
    const shaded = (() => {
      scene.overrideMaterial = null;
      scene.background = oldBg;
      outlineShells.forEach((o) => (o.visible = true));
      const png = bytesToPng(fillOpaque(renderToBytes(renderer, scene, cam, size, { srgb: true })), size);
      outlineShells.forEach((o) => (o.visible = false));
      return png;
    })();

    white.dispose();
    depthMat.dispose();
    normalMat.dispose();
    return { skeleton, silhouette, depth, normal, lineart, shaded, view, size, formats: EXPORT_FORMATS };
  } finally {
    scene.overrideMaterial = oldOverride;
    scene.background = oldBg;
    scene.fog = oldFog;
    hidden.forEach((o) => (o.visible = true));
  }
}

/**
 * 库预览的透明黏土图（pose-lib/preview/<id>.clay.png 那一张）。
 *
 * 两条硬要求：
 *  · 画面只画这一场里的人与物体。着色图那一张会显式点亮场景里所有 `__outline__`
 *    （白色黏土没有肌肉刻线，轮廓壳是 AI 唯一读得到的形体线），于是**上一个素体留下的
 *    轮廓壳**会在预览里变成第二个人 —— 卡片写「1 人」、图上是两个人就是这么来的。
 *    这里把 subjects / props 子树之外的可见对象整批关掉再渲染。
 *  · 每张预览的角度、机位、人物尺寸一致：固定包围盒取景 +「假骨骼代理」把取景距离
 *    钉成常量（代理只喂取景，从不进场景），人物自身朝向（hips 的 Y 转）临时消掉，
 *    灯光临时提亮后原样恢复。
 *
 * @param {object} p
 * @param {THREE.WebGLRenderer} p.renderer
 * @param {THREE.Scene} p.scene
 * @param {THREE.Camera} p.camera
 * @param {THREE.Object3D} p.group 角色所在的根组：取景要临时缩放、平移它
 * @param {THREE.Object3D[]} p.subjects 场上每个角色的根节点（holder）：画面只留这些子树
 * @param {THREE.Bone[]} p.hipsList 每个角色的髋骨：包围盒只算骨头（蒙皮网格的 bbox 不随姿态变）
 * @param {THREE.Object3D[]} [p.props] 道具：进画框也进画面
 * @param {THREE.Object3D[]} [p.hide] 编辑器辅助物（与 renderPoseImages 共用那份清单）
 * @param {number} [p.size=512] 渲染边长（像素，正方形）
 * @param {number} [p.outSize=512] 输出边长（渲染边长按实体轮廓贴合到这一档）
 * @param {string} [p.view='front34']
 * @param {number} [p.bright=1.8] 灯光临时倍率
 * @param {number} [p.fit=0.85] 固定取景框的填充系数
 * @returns {Promise<string|null>} 透明背景 PNG dataURL；场上没有骨头可画时 null
 */
export async function renderClayPose({
  renderer,
  scene,
  camera,
  group,
  subjects = [],
  hipsList = [],
  props = [],
  hide = [],
  size = 512,
  outSize = 512,
  view = 'front34',
  bright = 1.8,
  fit = 0.85,
} = {}) {
  const hips = hipsList[0];
  if (!hips || !group) return null;

  /* 人物自身朝向消掉：每张预览都按正前方取景，整库角度一致（restore 里转回去） */
  const ry0 = group.rotation.y;
  group.updateMatrixWorld(true);
  const facing = new THREE.Euler().setFromQuaternion(hips.getWorldQuaternion(new THREE.Quaternion()), 'YXZ');
  group.rotation.y = ry0 - facing.y;
  group.updateMatrixWorld(true);

  /* 画框中心钉在脚底上方 0.95m：地面高度读 __poseGround__，站姿图的地面线一致 */
  let gy = 0;
  scene.traverse((o) => {
    if (o.name === '__poseGround__' && gy === 0) gy = o.getWorldPosition(new THREE.Vector3()).y;
  });

  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (const h of hipsList) {
    if (!h) continue;
    h.updateMatrixWorld(true);
    h.traverse((b) => {
      if (b.isBone) box.expandByPoint(b.getWorldPosition(v));
    });
  }
  /* 道具进画框：1.1m 的棍 / 剑横举时会伸到身体包围盒外，只按骨头取景会把它裁在框外 */
  for (const obj of props) {
    if (!obj || typeof obj.traverse !== 'function') continue;
    obj.updateMatrixWorld(true);
    obj.traverse((m) => {
      if (m.isMesh && m.geometry) box.expandByObject(m);
    });
  }
  if (box.isEmpty()) return null;
  const C = box.getCenter(new THREE.Vector3());
  const sz = box.getSize(new THREE.Vector3());
  const H = { x: Math.max(0.05, sz.x), y: Math.max(0.05, sz.y), z: Math.max(0.05, sz.z) };

  /* 固定取景框的半 extents（中心在脚底上方 0.95m）：整库同一张画框 */
  const hx = 0.78;
  const hy = 0.98;
  const hz = 0.78;
  const k = Math.min((2 * hy) / H.y, (2 * hx) / H.x, (2 * hz) / H.z) * fit;
  const D = { x: 0, y: gy + 0.95, z: 0 };
  const tt = { x: D.x - k * C.x, y: D.y - k * C.y, z: D.z - k * C.z };

  const s0 = { x: group.scale.x, y: group.scale.y, z: group.scale.z };
  const p0 = { x: group.position.x, y: group.position.y, z: group.position.z };
  const lights = [];
  scene.traverse((o) => {
    if (o.isLight) lights.push({ o, i: o.intensity });
  });
  const apply = () => {
    group.scale.set(s0.x * k, s0.y * k, s0.z * k);
    group.position.set(p0.x + tt.x, p0.y + tt.y, p0.z + tt.z);
    lights.forEach((l) => (l.o.intensity = l.i * bright));
  };
  const restore = () => {
    group.scale.set(s0.x, s0.y, s0.z);
    group.position.set(p0.x, p0.y, p0.z);
    group.rotation.y = ry0;
    lights.forEach((l) => (l.o.intensity = l.i));
  };

  /* 假骨骼代理：8 个角点＝固定取景框的世界坐标（中心 D，半 extents h）。
     必须直接报**世界坐标**：boundsOfHips 量的是 matrixWorld，若像以前那样把角点写成
     group 的局部坐标，紧凑姿态（k 远大于 1）时相机会瞄在「未缩放前的身体中心」上，
     人就被裁掉上半身。 */
  const fakes = [];
  for (const dx of [-hx, hx]) {
    for (const dy of [-hy, hy]) {
      for (const dz of [-hz, hz]) {
        fakes.push({
          isBone: true,
          name: hips.name,
          /* viewDepthRange 直接读 matrixWorld（不走 getWorldPosition），两个都要给 */
          matrixWorld: new THREE.Matrix4().makeTranslation(D.x + dx, D.y + dy, D.z + dz),
          getWorldPosition: (v) => v.set(D.x + dx, D.y + dy, D.z + dz),
        });
      }
    }
  }
  const proxy = {
    isBone: false,
    updateMatrixWorld: () => {},
    traverse: (fn) => { for (const b of fakes) fn(b); },
  };

  /* 画面只留 subjects 与 props 的子树：祖先（场根、holder）不算外来对象，
     外来的（删掉的素体留下的轮廓壳、点云、参考图平面、gizmo、地面）整批关掉。
     轮廓壳挂在角色子树外时就是「卡片写 1 人、图上是两个人」的那条路。 */
  const roots = new Set([...subjects, ...props].filter(Boolean));
  const owned = (o) => {
    for (let p = o; p; p = p.parent) if (roots.has(p)) return true;
    return false;
  };
  const strays = [];
  scene.traverse((o) => {
    if (o === scene || !o.visible || o.isLight || o.isCamera) return;
    if (owned(o)) return;
    let holdsSubject = false;
    o.traverse((c) => {
      if (roots.has(c)) holdsSubject = true;
    });
    if (holdsSubject) return;
    o.visible = false;
    strays.push(o);
  });

  let im = null;
  try {
    apply();
    im = renderPoseImages({ renderer, scene, camera, hipsList: [proxy], hide, view, size });
  } finally {
    restore();
    strays.forEach((o) => (o.visible = true));
  }
  if (!im) return null;

  /* 剪影当 alpha：主体留下，背景按角落像素填平；轮廓壳外扩一圈里「与背景不同」的
     像素也保留（形体线不能被 mask 切掉） */
  const load = (u) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = u;
  });
  const [shaded, silhouette] = await Promise.all([load(im.shaded), load(im.silhouette)]);
  const c1 = makeCanvas(size);
  const g1 = c1.getContext('2d', { willReadFrequently: true });
  g1.drawImage(silhouette, 0, 0, size, size);
  const mask = g1.getImageData(0, 0, size, size).data;
  const c2 = makeCanvas(size);
  const g2 = c2.getContext('2d', { willReadFrequently: true });
  g2.drawImage(shaded, 0, 0, size, size);
  const px = g2.getImageData(0, 0, size, size);
  let bg = [0, 0, 0];
  for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) {
    const i = (y * size + x) * 4;
    if (mask[i] < 128) {
      bg = [px.data[i], px.data[i + 1], px.data[i + 2]];
      break;
    }
  }
  const nearEdge = (x, y) => {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        if (mask[(ny * size + nx) * 4] > 127) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (mask[i] > 127) {
        px.data[i + 3] = 255;
        continue;
      }
      if (nearEdge(x, y)) {
        const dd = Math.abs(px.data[i] - bg[0]) + Math.abs(px.data[i + 1] - bg[1]) + Math.abs(px.data[i + 2] - bg[2]);
        if (dd > 26) {
          px.data[i + 3] = 255;
          continue;
        }
      }
      px.data[i + 3] = 0;
    }
  }
  g2.putImageData(px, 0, 0);

  /* 收尾：按实体轮廓贴合到统一画框（边距 26px、放大上限 1.45×），整库构图一致且不裁边 */
  const M = 26;
  const dat = px.data;
  let ax0 = size;
  let ay0 = size;
  let ax1 = -1;
  let ay1 = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!dat[(y * size + x) * 4 + 3]) continue;
      if (x < ax0) ax0 = x;
      if (x > ax1) ax1 = x;
      if (y < ay0) ay0 = y;
      if (y > ay1) ay1 = y;
    }
  }
  if (ax1 < 0) return c2.toDataURL('image/png');
  const bw = ax1 - ax0 + 1;
  const bh = ay1 - ay0 + 1;
  const s = Math.min((outSize - 2 * M) / bw, (outSize - 2 * M) / bh, 1.45);
  const c3 = makeCanvas(outSize);
  const g3 = c3.getContext('2d');
  g3.imageSmoothingEnabled = true;
  g3.imageSmoothingQuality = 'high';
  const dw = bw * s;
  const dh = bh * s;
  g3.drawImage(c2, ax0, ay0, bw, bh, (outSize - dw) / 2, (outSize - dh) / 2, dw, dh);
  return c3.toDataURL('image/png');
}

// ════════════════════════════════════════════════════════════
// 导出档位与线稿生成器（纯数组计算，不碰 WebGL / DOM → Node 侧可直接测）
// ════════════════════════════════════════════════════════════

/** 导出尺寸档位（256 给库预览，512/1024 给出图，2048 给成图参考） */
export const EXPORT_SIZES = [256, 512, 1024, 2048];

/** 导出格式清单：与 renderPoseImages 返回值键一一对应，UI 下拉直接遍历这份 */
export const EXPORT_FORMATS = [
  { key: 'skeleton', label: '骨架图', suffix: 'openpose', hint: 'OpenPose BODY_25 彩色骨架（ControlNet openpose 输入）' },
  { key: 'silhouette', label: '剪影图', suffix: 'silhouette', hint: '白主体 / 黑底，等价分割 mask' },
  { key: 'depth', label: '深度图', suffix: 'depth', hint: '视空间线性深度（ControlNet depth 输入）' },
  { key: 'normal', label: '法线图', suffix: 'normal', hint: '视空间法线 → RGB（ControlNet normal 输入）' },
  { key: 'lineart', label: '线稿图', suffix: 'lineart', hint: '轮廓 + 遮挡边（Sobel 近似 Canny，ControlNet lineart 输入）' },
  { key: 'shaded', label: '着色图', suffix: 'shaded', hint: '保留光照与轮廓的成品观感' },
];

/** 格式 key → 清单项（找不到回落到骨架档，绝不让 UI 拿到 undefined） */
export function exportFormatOf(key) {
  return EXPORT_FORMATS.find((f) => f.key === key) ?? EXPORT_FORMATS[0];
}

/** RGBA 字节补不透明通道：readRenderTargetPixels 的 alpha 是垃圾值，PNG 会透出背景 */
export function fillOpaque(bytes) {
  for (let i = 3; i < bytes.length; i += 4) bytes[i] = 255;
  return bytes;
}

/** RGBA → 归一灰度网格（0..1，Rec.601 权重） */
function toGray(bytes, size) {
  const g = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    g[i] = (bytes[o] * 0.299 + bytes[o + 1] * 0.587 + bytes[o + 2] * 0.114) / 255;
  }
  return g;
}

/**
 * 3×3 Sobel 幅度阈值化。
 * 边界一圈不算（越界会绕到上一行末尾，是一条假边），留黑。
 * 二值输入里一个真实台阶的幅度是 4，所以二值图用 threshold 1.0 就够。
 */
function sobelEdges(g, size, threshold) {
  const e = new Uint8Array(size * size);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const tl = g[i - size - 1], tc = g[i - size], tr = g[i - size + 1];
      const ml = g[i - 1], mr = g[i + 1];
      const bl = g[i + size - 1], bc = g[i + size], br = g[i + size + 1];
      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      if (Math.sqrt(gx * gx + gy * gy) > threshold) e[i] = 1;
    }
  }
  return e;
}

/** 3×3 二值膨胀（深度边只认主体内部：外扩一圈 mask 才框得住轮廓） */
function dilateMask(m, size) {
  const o = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (m[y * size + x]) o[y * size + x] = 1;
    }
  }
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      if (o[y * size + x]) continue;
      const nb =
        m[(y - 1) * size + x - 1] || m[(y - 1) * size + x] || m[(y - 1) * size + x + 1] ||
        m[y * size + x - 1] || m[y * size + x + 1] ||
        m[(y + 1) * size + x - 1] || m[(y + 1) * size + x] || m[(y + 1) * size + x + 1];
      if (nb) o[y * size + x] = 1;
    }
  }
  return o;
}

/**
 * 线稿图（posemy.art 的 Canny 档，Sobel 近似，不引 OpenCV）。
 *
 * 两条边来源，缺一不可：
 *   · 轮廓边：Sobel(mask) —— 主体与背景的交界，只有它才有「外轮廓」
 *   · 褶皱 / 遮挡边：Sobel(连续深度) 且落在主体内部 —— 手臂挡躯干、大腿挡腹部这类
 *     深度不连续，光有轮廓边的线稿对 AI 等于「只有剪影」
 * 深度必须来自**黑底**渲染：棚灰背景的灰度会被当成深度值，
 * 整张背景都会 Sobel 出边。
 *
 * @param {object} p
 * @param {Uint8ClampedArray} p.maskBytes  白主体 / 黑底（RGBA，size*size*4）
 * @param {Uint8ClampedArray} p.depthBytes 黑底连续深度（同上）
 * @param {number} p.size
 * @param {number} [p.maskThreshold=128]   mask 二值化阈值（0..255）
 * @param {number} [p.depthThreshold=0.24] 深度边阈值：比的是 **Sobel 幅度**，
 *                一个高度 h 的深度台阶幅度约 4h → 0.24 相当于「6% 跨度的台阶才算边」
 * @param {boolean} [p.dilate=true]        线宽膨胀 1px（1px 线在 512 图上太细，AI 读不稳）
 * @param {number[]} [p.lineColor=[0,0,0]]
 * @param {number[]} [p.bgColor=[255,255,255]]
 * @returns {{ bytes: Uint8ClampedArray, edgeCount: number, contourCount: number, creaseCount: number }}
 */
export function renderLineArt({
  maskBytes,
  depthBytes,
  size,
  maskThreshold = 128,
  depthThreshold = 0.24,
  dilate = true,
  lineColor = [0, 0, 0],
  bgColor = [255, 255, 255],
} = {}) {
  const n = size * size;
  const out = new Uint8ClampedArray(n * 4);
  if (!size || !maskBytes || !depthBytes) {
    for (let i = 0; i < n; i++) {
      out[i * 4] = bgColor[0]; out[i * 4 + 1] = bgColor[1]; out[i * 4 + 2] = bgColor[2]; out[i * 4 + 3] = 255;
    }
    return { bytes: out, edgeCount: 0, contourCount: 0, creaseCount: 0 };
  }

  /* 1) mask 二值化 → 轮廓边 */
  const maskGray = toGray(maskBytes, size);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = maskGray[i] * 255 > maskThreshold ? 1 : 0;
  const contour = sobelEdges(mask, size, 1.0);

  /* 2) 深度边只认主体内部（外扩一圈 mask：轮廓线本身要落在 mask 边上） */
  const depthEdges = sobelEdges(toGray(depthBytes, size), size, depthThreshold);
  const inside = dilateMask(mask, size);

  let edge = new Uint8Array(n);
  let contourCount = 0;
  let creaseCount = 0;
  for (let i = 0; i < n; i++) {
    if (contour[i]) { edge[i] = 1; contourCount++; continue; }
    if (depthEdges[i] && inside[i]) { edge[i] = 1; creaseCount++; }
  }
  if (dilate) edge = dilateMask(edge, size);

  let edgeCount = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const on = edge[i] === 1;
    if (on) edgeCount++;
    out[o] = on ? lineColor[0] : bgColor[0];
    out[o + 1] = on ? lineColor[1] : bgColor[1];
    out[o + 2] = on ? lineColor[2] : bgColor[2];
    out[o + 3] = 255;
  }
  return { bytes: out, edgeCount, contourCount, creaseCount };
}

