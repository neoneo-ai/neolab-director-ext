/**
 * camera.ts — 镜头语言与输出规格（导演台阶段 2）。
 *
 * 机位预设分两类：
 *   - **景别 / 角度**：沿当前视线推近拉远、抬压视角，不存名字 —— 是「取景动作」；
 *   - **命名机位**：把当前 position/target/fov 存成一个名字，随时召回 —— 是「机位表」。
 *
 * 输出规格（画幅比 / 分辨率倍率）在离屏画布上裁切 / 缩放截图，**不动 live renderer** ——
 * 改 renderer 尺寸会闪一下画布且要复位，离屏裁切没有副作用。
 */
import type { StageController } from "3d-pose-art";

export interface CamPose {
  position: number[];
  target: number[];
  fov: number;
}

/** 命名机位存 localStorage：机位表是浏览器偏好，不进宿主存档（镜头存档里另有 meta）。 */
const NAMED_KEY = "neo_studio_director_cameras";

export interface NamedCamera {
  name: string;
  pose: CamPose;
}

export function readNamedCameras(): NamedCamera[] {
  try {
    const raw = localStorage.getItem(NAMED_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? (list as NamedCamera[]) : [];
  } catch {
    return [];
  }
}

export function writeNamedCameras(list: NamedCamera[]): void {
  try { localStorage.setItem(NAMED_KEY, JSON.stringify(list)); } catch { /* 隐私模式写不进 */ }
}

export function readPose(stage: StageController): CamPose | null {
  const cam = stage.camera as unknown as { position?: { toArray(): number[] }; fov?: number } | undefined;
  const orbit = stage.orbit as unknown as { target?: { toArray(): number[] } } | undefined;
  if (!cam?.position || !orbit?.target) return null;
  return { position: cam.position.toArray(), target: orbit.target.toArray(), fov: cam.fov ?? 50 };
}

export function applyPose(stage: StageController, pose: CamPose): void {
  const cam = stage.camera as unknown as {
    position?: { fromArray(a: number[]): void }; fov?: number; updateProjectionMatrix?(): void;
  } | undefined;
  const orbit = stage.orbit as unknown as { target?: { fromArray(a: number[]): void }; update?(): void } | undefined;
  if (!cam?.position || !orbit?.target) return;
  cam.position.fromArray(pose.position);
  orbit.target.fromArray(pose.target);
  if (typeof cam.fov === "number") cam.fov = pose.fov;
  cam.updateProjectionMatrix?.();
  orbit.update?.();
}

/**
 * 沿当前视线推近（factor<1）/ 拉远（factor>1）；elev 非零时把视线抬到目标上方（俯）
 * 或压到下方（仰）。目标点不动 —— 推近是「靠近被摄体」，不是「换目标」。
 */
export function frameShot(stage: StageController, factor: number, elev = 0): void {
  const cam = stage.camera as unknown as {
    position?: any; updateProjectionMatrix?(): void;
  } | undefined;
  const orbit = stage.orbit as unknown as { target?: any; update?(): void } | undefined;
  if (!cam?.position || !orbit?.target) return;
  const target = orbit.target;
  const dir = cam.position.clone().sub(target);
  const dist = (dir.length() as number) * factor;
  if (!(dist > 0)) return;
  dir.normalize();
  if (elev) {
    dir.y += elev;
    dir.normalize();
  }
  cam.position.copy(target).addScaledVector(dir, dist);
  cam.updateProjectionMatrix?.();
  orbit.update?.();
}

/** 画幅比档位：null = 原样（画布什么比例就什么比例）。 */
export const ASPECT_OPTIONS: { key: string; label: string; value: number | null }[] = [
  { key: "orig", label: "原样", value: null },
  { key: "16:9", label: "16:9", value: 16 / 9 },
  { key: "9:16", label: "9:16", value: 9 / 16 },
  { key: "2.35:1", label: "2.35:1", value: 2.35 },
  { key: "1:1", label: "1:1", value: 1 },
];

/** 分辨率倍率档位。 */
export const SCALE_OPTIONS = [1, 2] as const;

/**
 * 截图离屏裁切 / 缩放：cover 裁到目标画幅比再乘倍率。返回新的 dataURL；
 * 图读不到就原样返回（宁可给原图，不给空）。
 */
export function recropShot(dataUrl: string, aspect: number | null, scale: number): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const srcW = img.naturalWidth;
      const srcH = img.naturalHeight;
      if (!srcW || !srcH) { resolve(dataUrl); return; }
      let cw = srcW;
      let ch = srcH;
      if (aspect) {
        if (srcW / srcH > aspect) cw = srcH * aspect;
        else ch = srcW / aspect;
      }
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(cw * scale);
      canvas.height = Math.round(ch * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) { resolve(dataUrl); return; }
      ctx.drawImage(img, (srcW - cw) / 2, (srcH - ch) / 2, cw, ch, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/**
 * 均匀采样到 ≤k（含首尾）：下标 = round(i·(n-1)/(k-1))，与宿主 /director/anim/export
 * 的采样同口径 —— 页面先采一遍，出窗的只有要落盘的那几枚（宿主侧仍留同款闸兜别家调用）。
 */
export function sampleEvenly<T>(items: T[], k: number): T[] {
  const n = items.length;
  if (n <= k || k < 2) return items;
  const picked: T[] = [];
  for (let i = 0; i < k; i++) {
    const item = items[Math.round((i * (n - 1)) / (k - 1))];
    if (!picked.includes(item)) picked.push(item);
  }
  return picked;
}

/** dataURL 缩到最长边 ≤maxEdge（离屏 canvas，与 recropShot 同一套；读不到原样返回）。 */
export function shrinkDataUrl(dataUrl: string, maxEdge: number): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!w || !h) { resolve(dataUrl); return; }
      const scale = Math.min(1, maxEdge / Math.max(w, h));
      if (scale >= 1) { resolve(dataUrl); return; }
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) { resolve(dataUrl); return; }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/** 参考帧出窗预处理（动画 → 参考帧闭环专用）：均匀采样到 ≤9（含首尾）+ 每张缩到
 *  最长边 ≤1024。全幅帧过不了宿主 64MB 的请求体上限（一帧全幅 dataURL ~2MB，
 *  49 帧就超），采样 + 缩边后 9 枚 ~4MB 稳过；1024 与 HOST_EXPORT_MAX_SIZE 同纪律。 */
export async function prepRefFrames(
  shots: Array<{ time: number; data: string }>,
  max = 9,
  maxEdge = 1024,
): Promise<Array<{ time: number; data: string }>> {
  const picked = sampleEvenly(shots, max);
  return Promise.all(
    picked.map(async (s) => ({ time: s.time, data: await shrinkDataUrl(s.data, maxEdge) })),
  );
}