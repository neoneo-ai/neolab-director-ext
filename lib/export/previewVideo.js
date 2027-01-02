/**
 * 验收 / 参考视频导出 —— 把导演台当前场景沿时间轴逐帧渲成多通道视频，
 * 交给下游生成视频引擎做运动参考（也供肉眼验收素体 / clip）。
 *
 * 为什么逐帧离屏渲而不是实时录屏：参考视频要**帧精确、不丢帧、机位稳定**。
 * captureStream + MediaRecorder 实时录会随性能丢帧、时序抖动；这里用
 * seekGlobalTime(t) 确定性步进 + renderToBytes 离屏逐帧取像素（与 poseImage
 * 静帧同一套渲染口径），再交给 WebCodecs 编成 h264 mp4（浏览器不支持时退
 * MediaRecorder webm）。
 *
 * 通道复用 poseImage 的档位实现（shaded=黏土 RGB / depth / silhouette / skeleton），
 * 只是把「6 张静帧 → PNG」换成「N 帧 → 原始 RGBA 字节 → 视频」。
 *
 * 相机固定：先沿时间轴采样求骨骼（+道具）包围盒的并集定一台相机，全程复用 ——
 * boundsOfHips 逐帧重算会随肢体摆动 / 根位移重新取景，画面会抖；并集既盖住整段
 * 位移（主体不出框）又保证机位恒定（生成引擎的 conditioning 要稳机位）。
 */
import * as THREE from 'three';
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import {
  EDITOR_ONLY,
  makeExportCamera,
  projectToPixels,
  drawSkeleton,
  renderToBytes,
  createDepthMaterial,
  viewDepthRange,
  fillOpaque,
} from './poseImage.js';
import { collectBody25 } from '../pose/openpose.js';

/** 默认输出档位（导演台验收口径：768×768 · 30fps · ~3Mbps） */
export const PREVIEW_DEFAULTS = { fps: 30, size: 768, bitrate: 3_000_000, view: 'front' };

/** 通道 key → 输出文件名后缀（与 poseImage EXPORT_FORMATS 的 suffix 同口径） */
export const PASS_SUFFIX = {
  shaded: 'clay',
  depth: 'depth',
  silhouette: 'silhouette',
  skeleton: 'openpose',
  normal: 'normal',
  lineart: 'lineart',
};

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * 渲一帧的选定通道，返回原始 RGBA 字节（不编 PNG，直接喂 VideoFrame）。
 * 与 renderPoseImages 共用底层 helper（renderToBytes / createDepthMaterial /
 * viewDepthRange / fillOpaque），差别只在：相机由调用方固定传入、通道可裁剪、
 * 输出是字节不是 dataURL。
 * @param {object} p
 * @param {THREE.WebGLRenderer} p.renderer
 * @param {THREE.Scene} p.scene
 * @param {THREE.Camera} p.cam 固定导出相机（computeStableCamera 产出，全程复用）
 * @param {THREE.Bone[]} p.hipsList 场上每个角色的髋骨
 * @param {THREE.Object3D[]} [p.extras] 道具：进深度色阶与取景
 * @param {THREE.Object3D[]} [p.hide] 编辑器辅助物（与 renderPoseImages 共用清单）
 * @param {number} p.size 输出边长（正方形）
 * @param {string[]} [p.passes] 要渲的通道子集
 * @param {{min:number,max:number}} [p.depthRange] 深度色阶端点（给死值=逐帧稳定；缺省每帧自适应）
 * @returns {{[pass:string]: Uint8ClampedArray}}
 */
export function renderVideoFramePasses({
  renderer,
  scene,
  cam,
  hipsList,
  extras = [],
  hide = [],
  size,
  passes = ['shaded', 'depth', 'silhouette', 'skeleton'],
  depthRange = null,
}) {
  const want = (k) => passes.includes(k);

  /* 导出期间统一隐藏：编辑器辅助物 + 轮廓壳单独管（shaded 要显示）+ 地面 / 网格 */
  const hidden = [];
  const hideOnce = (o) => {
    if (o && o.visible) {
      hidden.push(o);
      o.visible = false;
    }
  };
  hide.forEach(hideOnce);
  scene.traverse((o) => {
    if (EDITOR_ONLY.has(o.name) || o.isGridHelper) hideOnce(o);
  });
  const outlineShells = [];
  scene.traverse((o) => {
    if (o.name === '__outline__') outlineShells.push(o);
  });

  const oldBg = scene.background;
  const oldFog = scene.fog;
  const oldOverride = scene.overrideMaterial;
  scene.fog = null;

  const out = {};
  const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
  let depthMat = null;
  let normalMat = null;
  try {
    /* seek 后骨骼世界矩阵可能是旧的：骨架投影（collectBody25）与深度色阶
       （viewDepthRange）直接读 matrixWorld，渲染前先更新一遍 */
    for (const h of hipsList) {
      if (h) h.updateMatrixWorld(true);
    }
    /* 剪影：整体白色、无光照、黑底 */
    if (want('silhouette')) {
      scene.overrideMaterial = white;
      scene.background = new THREE.Color(0x000000);
      const b = renderToBytes(renderer, scene, cam, size);
      for (let i = 3; i < b.length; i += 4) b[i] = 255;
      out.silhouette = b;
    }
    /* 深度：视空间线性深度（近亮远暗），色阶端点可给死（逐帧稳定）或每帧自适应 */
    if (want('depth')) {
      const dr = depthRange ?? viewDepthRange(hipsList, cam, extras);
      depthMat = createDepthMaterial(dr.min, dr.max);
      scene.overrideMaterial = depthMat;
      scene.background = new THREE.Color(0x000000);
      const b = renderToBytes(renderer, scene, cam, size);
      for (let i = 3; i < b.length; i += 4) b[i] = 255;
      out.depth = b;
    }
    /* 法线：视空间法线 → RGB */
    if (want('normal')) {
      normalMat = new THREE.MeshNormalMaterial();
      scene.overrideMaterial = normalMat;
      scene.background = new THREE.Color(0x000000);
      out.normal = fillOpaque(renderToBytes(renderer, scene, cam, size));
    }
    /* 骨架：关节投影 → 2D 画布（不经 WebGL），取回像素字节 */
    if (want('skeleton')) {
      const persons = hipsList.map((h) => projectToPixels(collectBody25(h), cam, size, size));
      const cv = makeCanvas(size, size);
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      drawSkeleton(ctx, persons, { width: size, height: size, scale: size / 512 });
      out.skeleton = ctx.getImageData(0, 0, size, size).data;
    }
    /* 黏土 RGB：还原材质与光照 + 点亮轮廓壳（白色黏土没有肌肉刻线，轮廓线是形体线）。
       灯光临时 ×3 + fill 光：暗场景（neon）墙面在远机位几乎全黑，
       临时提亮只影响这一帧，渲完即还原。
       fog 也要还原：远墙的灰色主要来自雾色，置 null 后墙变黑（视口是浅灰）——
       深度 / 剪影才需要 fog=null。 */
    if (want('shaded')) {
      scene.overrideMaterial = null;
      scene.background = oldBg;
      scene.fog = oldFog;
      outlineShells.forEach((o) => (o.visible = true));
      const lights = [];
      scene.traverse((o) => { if (o.isLight) lights.push({ o, i: o.intensity }); });
      /* 点光经 SET_PUNCTUAL_SCALE 压到 2-3cd，远机位 ×3 仍不够（墙像素恒 35）；
         点光 / spot ×3、hemisphere ×6、其余 ×3，渲完即还原。
         后墙像素在 ×20 点光下仍不变（是固定深色材质的 backdrop），
         灰色来自视口俯视角度看到的房间墙 —— 故 UI 导出改用 current 相机。 */
      /* 整体亮度标定：×3 / hemi ×6 时导出均值 170、视口 113（过曝）；
         ×1.5 / hemi ×2.5 时均值 126.7 仍比渲染场景亮；再降到灯光 ×1.0（不提）、
         hemisphere ×1.5 —— 墙仍浅灰（136），整体与视口对齐 */
      lights.forEach((l) => (l.o.intensity = l.i * 1.0));
      lights.filter((l) => l.o.isHemisphereLight).forEach((l) => (l.o.intensity = l.i * 1.5));
      try {
        out.shaded = fillOpaque(renderToBytes(renderer, scene, cam, size, { srgb: true }));
      } finally {
        lights.forEach((l) => (l.o.intensity = l.i));
      }
      outlineShells.forEach((o) => (o.visible = false));
    }
  } finally {
    scene.overrideMaterial = oldOverride;
    scene.background = oldBg;
    scene.fog = oldFog;
    hidden.forEach((o) => (o.visible = true));
    white.dispose();
    if (depthMat) depthMat.dispose();
    if (normalMat) normalMat.dispose();
  }
  return out;
}

/**
 * 固定取景相机：沿时间轴采样 seek，累骨骼（+道具）世界包围盒的并集，定一台相机。
 * 全程复用同一台 → 画面不抖；并集覆盖整段位移 → 主体不出框。
 * @param {object} p
 * @param {(t:number)=>void} p.seek 跳到时刻 t（stage 的 seekGlobalTime）
 * @param {number} p.duration 时长（秒）
 * @param {number} p.fps 帧率（决定采样数上限）
 * @param {number} [p.samples=32] 采样数（沿时间轴均匀取点求并集，不必逐帧）
 * @returns {THREE.Camera}
 */
export async function computeStableCamera({
  camera,
  hipsList,
  extras = [],
  view = 'front',
  duration,
  fps,
  seek,
  samples = 32,
}) {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const dur = Math.max(0, Number(duration) || 0);
  const n = Math.max(2, Math.min(samples, Math.max(2, Math.round(dur * fps))));
  for (let s = 0; s < n; s++) {
    seek(dur > 0 ? (s / (n - 1)) * dur : 0);
    for (const hips of hipsList) {
      if (!hips) continue;
      hips.updateMatrixWorld(true);
      hips.traverse((b) => {
        if (b.isBone) box.expandByPoint(b.getWorldPosition(v));
      });
    }
    for (const obj of extras) {
      if (obj && typeof obj.traverse === 'function') {
        obj.updateMatrixWorld(true);
        box.expandByObject(obj);
      }
    }
    if (s % 6 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  if (box.isEmpty()) {
    return makeExportCamera({ camera, view, center: new THREE.Vector3(0, 0.9, 0), radius: 1 });
  }
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  return makeExportCamera({ camera, view, center, radius });
}

/* ── 编码：WebCodecs h264/mp4 为主，MediaRecorder webm 兜底 ───────────────── */

const AVC_CANDIDATES = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.420028'];

async function pickH264Codec(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of AVC_CANDIDATES) {
    try {
      const s = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate, framerate: fps });
      if (s && s.supported) return codec;
    } catch {
      /* 该档不支持，试下一个 */
    }
  }
  return null;
}

function createWebCodecsHandle(pass, { width, height, fps, bitrate, codec }) {
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory',
  });
  const frameDurUs = Math.max(1, Math.round(1e6 / fps));
  const encoder = new VideoEncoder({
    /* 走 addVideoChunkRaw + duration 兜底：编码器对「输入帧没带 duration」会给出
       duration=null 的 EncodedVideoChunk，而 mp4-muxer 严格校验 duration 必须是非负
       实数 —— 直接 addVideoChunk 会逐帧抛。这里自带帧长兜底，不依赖编码器的
       duration 传播行为。 */
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const dur = Number.isFinite(chunk.duration) && chunk.duration >= 0 ? chunk.duration : frameDurUs;
      muxer.addVideoChunkRaw(data, chunk.type, chunk.timestamp, dur, meta);
    },
    error: (e) => console.error('[previewVideo] VideoEncoder error:', e),
  });
  encoder.configure({ codec, width, height, bitrate, framerate: fps });
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  return {
    pass,
    backend: 'webcodecs',
    addFrame(rgba, timestampUs, keyFrame) {
      ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
      const frame = new VideoFrame(canvas, { timestamp: timestampUs, duration: frameDurUs });
      encoder.encode(frame, { keyFrame });
      frame.close();
    },
    /* 编码器跟不上就等一等，别让队列把内存顶爆 */
    async backpressure() {
      let guard = 0;
      while (encoder.encodeQueueSize > 16 && guard++ < 2000) {
        await new Promise((r) => setTimeout(r, 1));
      }
    },
    async finish() {
      await encoder.flush();
      encoder.close();
      muxer.finalize();
      const { buffer } = muxer.target;
      return {
        blob: new Blob([buffer], { type: 'video/mp4' }),
        ext: 'mp4',
        mime: 'video/mp4',
        backend: 'webcodecs',
      };
    },
  };
}

function pickMediaMime() {
  const cands = [
    'video/mp4;codecs=avc1.42001f',
    'video/mp4;codecs=avc1',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const m of cands) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* 忽略 */
    }
  }
  return '';
}

function createMediaRecorderHandle(pass, { width, height, bitrate }) {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0];
  const mime = pickMediaMime();
  const rec = new MediaRecorder(
    stream,
    mime ? { mimeType: mime, videoBitsPerSecond: bitrate } : { videoBitsPerSecond: bitrate },
  );
  const chunks = [];
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  const stopped = new Promise((res) => {
    rec.onstop = res;
  });
  rec.start();
  const outMime = rec.mimeType || mime || 'video/webm';
  return {
    pass,
    backend: 'mediarecorder',
    addFrame(rgba) {
      ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
      track.requestFrame();
    },
    async backpressure() {
      await new Promise((r) => setTimeout(r, 0));
    },
    async finish() {
      rec.stop();
      await stopped;
      stream.getTracks().forEach((t) => t.stop());
      const ext = outMime.includes('mp4') ? 'mp4' : 'webm';
      return { blob: new Blob(chunks, { type: outMime }), ext, mime: outMime, backend: 'mediarecorder' };
    },
  };
}

/**
 * 为每个通道建一个编码器句柄（{ addFrame, backpressure, finish }）。
 * 有 WebCodecs h264 用之（mp4），否则退 MediaRecorder（多为 webm）。
 * @returns {Promise<{[pass:string]:object, backend:string}>}
 */
export async function createPassEncoders(passes, { width, height, fps, bitrate = 3_000_000 } = {}) {
  const codec = await pickH264Codec(width, height, fps, bitrate);
  const handles = {};
  for (const p of passes) {
    handles[p] = codec
      ? createWebCodecsHandle(p, { width, height, fps, bitrate, codec })
      : createMediaRecorderHandle(p, { width, height, fps, bitrate });
  }
  handles.backend = codec ? 'webcodecs' : 'mediarecorder';
  return handles;
}

/** 收尾所有编码器，返回每通道 { blob, ext, mime, backend }。 */
export async function finalizeEncoders(handles) {
  const out = { backend: handles.backend };
  for (const key of Object.keys(handles)) {
    if (key === 'backend') continue;
    out[key] = await handles[key].finish();
  }
  return out;
}