/**
 * HDRI 显示轨（本模块）—— 把「照明用的原始全景」与「上屏给人看的全景」拆成两轨。
 *
 * 为什么需要这条轨（数字是 2026-10 在本 app 里用 CDP 实测的，不是资料抄的）：
 *  · 背景在 GPU 上的真身：three 的 WebGLCubeMaps 把 4096×2048 等距柱状贴图转成 6×2048² 立方体
 *    渲染目标，背景着色器按「视线方向」在立方体上取一个值。面中心角密度 2048/90 = 22.8 texel/度，
 *    面角只有 2048/(90√3) = 7.6 texel/度；源图自己是 2048/180 = 11.4 texel/度。
 *  · 屏幕需求：dpr 1、窗口高 820px、视角 45° → 820/45 = 18.2 px/度，比源密度高 1.6 倍 ——
 *    背景是被「放大 1.6 倍」画出来的（浏览器 bilinear 插值）。视角开到 90° 只要 9.1 px/度，
 *    变成缩小采样 → 立刻显锐。这就是「转大视角更清楚」的物理原因，也是 fov 滑杆的依据。
 *  · 传递函数实测（1644 点对数斜坡 1e-4→1e2）：屏幕字节 = 255·srgb(clamp(v,0,1))，
 *    平均误差 0.29/255，**纯 clamp 无肩**；立方体面是 float（v=1.3e-4 也能出屏幕 1，不做 8-bit 线性量化）。
 *    → 任何 >1 的亮度直接塌成纯白：golden_bay_4k 在 45° 画面里 4.65% 像素死白，原图 7.5%–19.3%
 *    的局部梯度能量在 clamp 里丢掉 —— 「糊」的主因是高光削顶，不是位深。
 *  · Poly Haven 自己就是两轨：网页预览发的是「Tonemapped JPG」+ 1K/2K 缩放图，32bit 母版只给渲染。
 *    本模块就是那条预览轨在本 app 里的对等物（照明轨 PMREM 吃原图，一字不动）。
 *
 * 三件事，全在 JS 侧解码后做（不碰 GPU、不碰照明）：
 *  1) 自动曝光：按亮度 p95 把画面钉到 exposureTarget（默认 0.8），把 1e4 量级的太阳拉回可看；
 *  2) ACES 压肩（Narkowicz 拟合）：>1 的高光不再是死白，云 / 水波 / 砖纹在亮部重新有层次；
 *  3) 亮度域 unsharp（全景横向按周期环绕、两极 clamp）：补 1.6× 放大吃掉的边缘。
 * 最后按实测传递函数写值：贴图上存的就是压肩后的显示值 d，渲染器（NoToneMapping）原样送
 * sRGB 编码 → 屏幕 = 255·srgb(d)，与「把 tone-map 结果存成 sRGB JPEG」逐位同义 —— Poly Haven 预览图的口径。
 *
 * 显示贴图位型可选 half / byte（HDRI_DISPLAY.bits）：byte 省一半显存（4096×2048 = 33MB），
 * 但显示值要过 8-bit 量化；half 不量化、显存翻倍。默认取实测「看不出带状」的那档，见 tests/ 与 README。
 */
import {
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  UnsignedByteType,
  UVMapping,
} from 'three';

const { fromHalfFloat } = DataUtils; // three r170 的 half 解码入口（没有 halfToFloat 这个名字）

/** 显示轨调参（README「HDRI 背景清晰度」一节同名登记） */
export const HDRI_DISPLAY = {
  /**
   * unsharp 半径基准（4K 图上的 px）。实际半径按资产宽度归一：
   * radius = clamp(round(unsharpRadius × 宽/4096), 3, 14) —— 4K→6、8K→12、2K→3，
   * 保证**同一角尺度**上的锐化（8K 图用 6px 等于只补了一半个角度范围的模糊）。
   * 定档依据（屏幕平均 |拉普拉斯| 实测，dancing_hall 45°）：4K 0.0136 / 8K 0.0264（1.94×）。
   */
  unsharpRadius: 6,
  unsharpRadiusMin: 3,
  unsharpRadiusMax: 14,
  /**
   * unsharp 强度。**默认 0 = 不做锐化**（2026-10 按用户要求关掉）。
   * 依据（都是实测）：
   *  · 清晰度不是锐化能给的 —— dancing_hall 45° 半径 3/6/12 的屏幕锐度 4K = 0.0134/0.0136/0.0135、
   *    8K = 0.0251/0.0264/0.0264（换分辨率 1.94×，换半径 0）；真正的杠杆是「8K 资产 + 90°/110° 视角」。
   *  · HDR 灯管这类「亮小目标嵌在暗背景」的边缘，任何 unsharp 都会留旁瓣：线性域口径直接画出
   *    6–8px 纯黑描边，对数域 + 限幅口径也还剩 3× 变暗的黑环（都上过用户截图）。
   *  · 关掉后画面不再有锐化伪影，色彩/层次只由「中调测光 + 官方反演曲线」决定，A/B 也更干净。
   * 需要时仍可 opt-in：`rebuildDisplay({ unsharpAmount: 0.6 })`（配 unsharpHaloK 1.0 抑制黑环）。
   */
  unsharpAmount: 0,
  /**
   * 锐化增益限幅：对数域比值 k 夹在 [1/unsharpClamp, unsharpClamp]。
   * 3 = 最坏情况只暗一档/亮一档。灯管、窗框这类「亮小目标嵌在暗背景」的 HDR 边缘，
   * 不限幅时 k 会冲到 0 甚至负值 → 灯带外沿出现 6–8px 纯黑描边（用户实测截图里那圈黑框）。
   */
  unsharpClamp: 3,
  /**
   * 强反差边缘的锐化衰减系数（edge-adaptive）：权重 w = 1 / (1 + k·(ln(L/blur))²)。
   * 对数反差 1（≈2.7×）时 w≈0.5、2.3（10×，灯管贴暗天花板）时 w≈0.16 ——
   * 边缘处几乎不锐化，纹理区（反差 <0.3）w≈1 全额锐化。
   * 只限幅不衰减（k=0）时仍会在灯管外沿留下「3 倍变暗」的一圈黑环（用户第二轮反馈就这个）。
   */
  unsharpHaloK: 1.0,
  /** 自动曝光目标：亮度 p95 钉在这个显示位置（仅 'p95' 口径用） */
  exposureTarget: 0.8,
  /**
   * 测光口径：'mid'（默认）= 摄影曝光 —— 中间调钉位 + 高光护栏；'p95' = 亮部钉位（老口径，p95 钉 exposureTarget）。
   * 为什么默认换掉 p95 钉位：p95 钉到 0.8 意味着画面里 5%–20% 的像素落在 0.8–1.0 以上，
   * 而 ACES 肩在这段几乎压平（0.8→0.72、1.0→0.80、1.2→0.84、4→0.97）——
   * 室内亮墙 / 窗光 / 窗帘亮边整片挤在 0.7–0.97，上屏 223–252 = 没有台阶没有色相 = 用户看到的「蒙了层奶白纱」。
   * 'mid' 口径：中间调（p50）钉到 midTarget，正片位；p95 只许顶到 peakCeiling（肩膀入口），
   * 于是 1.0 以上的洪峰被压到肩膀里，中间调留在曲线的线性段 = 亮有亮档、暗有暗档。
   * 实测对照见 README 标定表（同图两口径逐档跑）。
   */
  exposurePolicy: 'mid',
  /** 'mid' 口径：中间调钉位（线性）。0.25 = ACES 中灰；0.27 = 对齐官方 tonemapped 图的曝光（dancing_hall 实测 LUT 拟合曝光 1.516，本策略给 1.50） */
  midTarget: 0.27,
  /** 'mid' 口径：p95 的最高允许值（ACES 入参）。1.2 上屏 0.84 → 237，亮部留层次不整片顶白 */
  peakCeiling: 1.2,
  /** 自动曝光上下限：全黑 / 全白图不许把曝光推到离谱 */
  minExposure: 0.02,
  maxExposure: 4,
  /** 算 p95 的采样步长（texel）：4K 图 8 步一采 = 105 万个样本 */
  exposureStride: 8,
  /**
   * 压肩口径：'ph'（默认）= Poly Haven 官方 tonemapped 图反演出来的曲线（见 PH_CURVE，长肩不顶白）；
   * 'luma' = ACES 只压亮度、色度按比例缩放；'perChannel' = 逐通道各压各的（老口径，A/B 与回归用）。
   * 为什么默认换成 'ph'：对着官方 8K tonemapped JPG 逐桶量（dancing_hall），
   *   ACES 在 x=0.024 处比官方暗 13 字节（暗部压死）、x=0.276 处亮 10 字节（中间调浮高）、
   *   x≥5 就顶到 254–255（官方 247）；clamp 在 x=0.618 就死白 248。
   *   'ph' 逐桶与官方差 ≤6 字节 —— 这就是「不发灰、白墙不顶白」的口径。
   */
  toneMode: 'ph',
  /**
   * 显示贴图像素型：'byte' = 8-bit（省 17MB 显存，显示值要过 8-bit 量化）/ 'half' = 半浮点（不量化）。
   * 默认 half —— 实测（2026-10，浏览器里量屏幕上的同值连续跑长，越大越带状）：
   *   pretville_cinema_4k（暗影院内景）fov45：byte 跑长均值 5.94 / 最长 151px；half 2.54 / 70px；
   *   fov90：byte 10.21 / 179px；half 2.65 / 46px —— 8-bit 在暗部平滑渐变里出肉眼可见的台阶带；
   *   golden_bay_4k / lauter_waterfall_4k（亮外景）两档逐指标基本重合（亮区 8-bit 量化不可见）。
   * 代价：显示贴图 50MB（byte 33MB）+ 立方体渲染目标转 float（100MB vs 50MB）。
   * 内存吃紧的机器可在 UI 层调 rebuildDisplay({bits:'byte'}) 换档。
   */
  bits: 'half',
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Poly Haven 官方 tonemapped JPG 反演出来的显示曲线（log2 v ∈ [-8, 6]，64 节，线性插值）。
 *
 * 标定方法（scripts/hdriRefFit.mjs，可复跑）：官方 tonemapped JPG 与 HDRI 是同一张 2:1 等距柱状，
 * JPG 8K / EXR 4K 逐点对应（先翻转 Y 对齐，误差从 94.7 掉到 14.6 才确认关系），
 * 取 4.3 万个采样点做「线性亮度 → 官方字节」的分桶中位数，单调化后就是这条曲线。
 *
 * 实测形状对照（同一亮度，屏上字节；dancing_hall）：
 *   x=0.024 → 官方 50.7 / 本曲线 53.9 / ACES 37.9（暗部压死） / clamp 53.6
 *   x=0.111 → 118.4 / 124.7 / 121.1 / 114.0
 *   x=0.276 → 174.0 / 180.7 / 184.6（中间调浮高） / 173.1
 *   x=0.618 → 210.4 / 214.0 / 223.2 / 247.8（死白）
 *   x=1.577 → 234.1 / 236.1 / 244.8 / 255
 *   x=2.805 → 242.6 / 244.8 / 250.9 / 255
 *   x=5.320 → 247.4 / 249.3 / 254.6（顶白） / 255
 *   x=28.98 → 253.7 / 255 / 255 / 255
 * 即：官方是「长肩、永不顶白」；ACES 是短肩 + 抬中间调 + 压暗部，两头往中间挤 = 发灰。
 * LUT 与官方逐桶差 ≤7 字节（平坦区 RMSE 11.19，剩下的差是 8K→4K 对齐与 JPEG 噪声）。
 */
export const PH_CURVE = {
  K: 64,
  XMIN: -8,
  XMAX: 6,
  table: [
    0, 0.00135, 0.0027, 0.00405, 0.0054, 0.00675, 0.00811, 0.00934, 0.01051, 0.01284, 0.01588, 0.0185,
    0.02245, 0.02678, 0.03139, 0.03888, 0.04593, 0.05543, 0.06677, 0.0782, 0.09498, 0.11444, 0.13621, 0.15897,
    0.1845, 0.20827, 0.24225, 0.28189, 0.32823, 0.37036, 0.42002, 0.46873, 0.51659, 0.56132, 0.59711, 0.62878,
    0.66784, 0.70299, 0.73826, 0.77017, 0.7774, 0.81189, 0.83238, 0.85607, 0.87656, 0.88545, 0.91055, 0.91844,
    0.93306, 0.9447, 0.95026, 0.95026, 0.96143, 0.98094, 0.99179, 0.99179, 0.99746, 0.99746, 0.9981, 1, 1, 1, 1, 1,
  ],
};

/** 查表：曝光后的线性亮度 v → 显示值 d（0-1，单调不减，v≥2^6 顶到 1） */
export function phTone(v) {
  if (!(v > 0)) return 0;
  const { K, XMIN, XMAX, table } = PH_CURVE;
  const t = ((Math.log2(v) - XMIN) / (XMAX - XMIN)) * K;
  if (t <= 0) return table[0];
  if (t >= K - 1) return table[K - 1];
  const i = t | 0;
  return table[i] + (table[i + 1] - table[i]) * (t - i);
}

/** 线性 → sRGB 传输值（0-1 域）；与渲染器最后那步 sRGB 编码同一条曲线 */
export function srgbEncode(c) {
  const v = clamp01(c);
  if (v >= 1) return 1; // 1.055·1^(1/2.4) − 0.055 在浮点里是 0.9999999999999999，端点要精确
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/**
 * ACES 压肩（Narkowicz 对 ACES RRT+ODT 的拟合，游戏工业通用那一条）。
 * 目的不是「好看」，是把 x>1 的洪峰压进 [0,1] 并保留层次。实测这条曲线：
 *  x=1 → 0.80，x=1.2 → 0.84，x=4 → 0.97，x≥10 才顶到 1。
 * 对照当前渲染器的纯 clamp：x=1.2 的像素原本直接死白（clamp 后 1.0），
 * 现在落在 0.84 → 天空 / 水面渐变在亮部重新有台阶。
 */
export function acesFilm(x) {
  if (!(x > 0)) return 0;
  const a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp01((x * (a * x + b)) / (x * (c * x + d) + e));
}

/**
 * 解码成线性 float RGBA（EXRLoader 交出来的三种像素数组都吃）：
 *  · Uint16Array  = rgbe_half（EXR 的半浮点位型）→ halfToFloat
 *  · Int16Array   = rgbe_int16（.hdr 8bit 路径产物）→ 整型值直接当线性值
 *  · Float32Array = rgbe_float（.hdr 32bit / 已解码桩）
 *  · Uint8Array   = 8-bit 灰/色桩（单元测试用的微型图）
 */
export function decodeLinear(src) {
  const img = src?.image ?? src;
  if (!img?.data || !img.width || !img.height) throw new Error('HDRI 显示轨：拿不到像素数组');
  const { data, width, height } = img;
  const n = width * height * 4;
  const px = new Float32Array(n);
  if (data instanceof Float32Array) {
    px.set(data.subarray(0, Math.min(n, data.length)));
  } else if (data instanceof Uint16Array) {
    for (let i = 0; i < n; i++) px[i] = fromHalfFloat(data[i]);
  } else if (data instanceof Int16Array) {
    for (let i = 0; i < n; i++) px[i] = data[i];
  } else if (data instanceof Uint8Array) {
    for (let i = 0; i < n; i++) px[i] = data[i] / 255;
  } else {
    throw new Error('HDRI 显示轨：不吃该像素数组类型');
  }
  return { px, width, height };
}

/**
 * 自动曝光：取亮度 p95 钉到 exposureTarget。
 * 为什么按 p95 不用均值：HDRI 的动态范围靠少数太阳/灯撑，均值被大面积暗部拽低，
 * 按均值会把整个画面推亮、太阳整片死白；p95 管的是「画面里最亮的那一撮还有台阶」。
 * 实测三张 4K（p95 亮度）：lauter_waterfall 1.47 / golden_bay 1.82 / pretville_cinema 1.82
 * → 曝光 0.54 / 0.44 / 0.44，正片位置落在 0.18 上下（中间调不塌不浮）。
 */
export function autoExposure(src, opts = {}) {
  const policy = opts.exposurePolicy ?? HDRI_DISPLAY.exposurePolicy;
  const target = opts.exposureTarget ?? HDRI_DISPLAY.exposureTarget;
  const midTarget = opts.midTarget ?? HDRI_DISPLAY.midTarget;
  const ceiling = opts.peakCeiling ?? HDRI_DISPLAY.peakCeiling;
  const stride = Math.max(1, opts.exposureStride ?? HDRI_DISPLAY.exposureStride) | 0;
  const min = opts.minExposure ?? HDRI_DISPLAY.minExposure;
  const max = opts.maxExposure ?? HDRI_DISPLAY.maxExposure;
  const { px, width, height } = src?.px ? { px: src.px, width: src.width, height: src.height } : decodeLinear(src);
  const lum = [];
  let sum = 0, peak = 0, over1 = 0;
  /* 逐行错开起点的网格采样（不是整条数组按固定步长走）：
     全景里全是周期性内容（影院座椅、瀑布条纹、砖墙），固定步长一旦与周期撞相位，
     会整列采到同一个值 → p95 被算成 0，曝光直接被推到上限。实测踩到过一次。 */
  for (let y = 0; y < height; y += stride) {
    const start = (y * 7) % width; // 7 与常见列周期互质，逐行平移采样相位
    for (let c = 0; c < width; c += stride) {
      const i = (y * width + ((start + c) % width)) * 4;
      const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      lum.push(l);
      sum += l;
      if (l > peak) peak = l;
      if (l > 1) over1++;
    }
  }
  if (!lum.length) throw new Error('HDRI 显示轨：算曝光时采不到样本');
  lum.sort((a, b) => a - b);
  /* 上尾分位取「第 95% 个样本」（ceil 口径）：floor((n-1)*0.95) 在样本极少时（n=2）
     会落到最小值 → 曝光被算成天文数字 */
  const p95 = lum[Math.min(lum.length - 1, Math.max(0, Math.ceil(lum.length * 0.95) - 1))];
  const p50 = lum[Math.floor((lum.length - 1) * 0.5)];
  let exposure;
  if (policy === 'mid') {
    // 中间调钉正片位，再按 p95 护栏收一道：亮部不许整片顶进 ACES 肩膀
    const cap = ceiling / Math.max(p95, 1e-6);
    exposure = Math.min(midTarget / Math.max(p50, 1e-6), cap);
  } else {
    exposure = target / Math.max(p95, 1e-6);
  }
  exposure = Math.min(max, Math.max(min, exposure));
  return {
    exposure,
    policy,
    p50,
    p95,
    mean: sum / lum.length,
    peak,
    over1Ratio: over1 / lum.length,
    samples: lum.length,
  };
}

/**
 * 亮度域 unsharp mask（经典「减模糊」锐化，只加在亮度上 → 不推色相、不产生彩边）。
 * 横向按全景周期环绕（u=0 与 u=1 是同一列，接缝不许出现暗边）；纵向两极 clamp-to-edge。
 * 两趟可分离高斯（σ = radius/2），4096×2048 全图 ~840 万像素两趟。
 *
 * 就地改 px（调用方持有的必须是**副本**，不许把原始贴图的像素数组传进来 —— 照明轨共用那份）。
 * 三个 n 长亮度缓冲（每个 4K 图 33MB）用完即弃，是这条链路的显存峰顶。
 */
export function applyUnsharp(px, width, height, radius = HDRI_DISPLAY.unsharpRadius, amount = HDRI_DISPLAY.unsharpAmount, unsharpClamp = HDRI_DISPLAY.unsharpClamp, haloK = HDRI_DISPLAY.unsharpHaloK) {
  const n = width * height;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    luma[i] = 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2];
  }
  const taps = Math.max(1, Math.round(radius));
  const sigma = Math.max(0.5, radius / 2);
  const kernel = new Float32Array(2 * taps + 1);
  let ksum = 0;
  for (let k = -taps; k <= taps; k++) {
    const w = Math.exp(-(k * k) / (2 * sigma * sigma));
    kernel[k + taps] = w;
    ksum += w;
  }
  for (let k = 0; k < kernel.length; k++) kernel[k] /= ksum;

  const hblur = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -taps; k <= taps; k++) {
        let xx = x + k;
        if (xx < 0) xx += width;
        else if (xx >= width) xx -= width;
        acc += kernel[k + taps] * luma[row + xx];
      }
      hblur[row + x] = acc;
    }
  }
  const blur = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -taps; k <= taps; k++) {
        let yy = y + k;
        if (yy < 0) yy = 0;
        else if (yy >= height) yy = height - 1;
        acc += kernel[k + taps] * hblur[yy * width + x];
      }
      blur[y * width + x] = acc;
    }
  }
  for (let i = 0; i < n; i++) {
    const L = luma[i];
    const o = i * 4;
    /* 对数域比值增益 k = (L / blur)^amount —— 恒为正，且被 unsharpClamp 限幅：
       灯管/窗框这类「亮小目标嵌在暗背景」的边缘上，线性域口径的 gain = amount·(L−blur) 会是
       极大的负数（blur 被旁边的灯管拉高）→ k=(L+gain)/L 变负 → 通道变负 → clamp 成 0 =
       画面上一圈**纯黑描边**（实测半径 6px 的核在灯带外沿画出 6–8px 黑框）。对数域的 k 只会
       被压到 1/clampMax（默认 1/3），是暗一档，不是黑死。平坦区 L=blur → k=1，零增益。 */
    const kLo = 1 / unsharpClamp, kHi = unsharpClamp;
    let k = 1;
    if (L > 1e-6 && blur[i] > 1e-6) {
      const logR = Math.log(L / blur[i]);
      /* 边缘自适应权重：局部反差越大越不锐化（w→0）。
         灯管贴暗天花板 logR≈−5.9 → w≈0.03 → k≈0.91（只暗 9%，看不出环）；
         窗帘褶皱 / 网格这类纹理 logR≈0.2 → w≈0.96 → 全额锐化。
         只限幅不衰减时同一处 k 会顶到 1/3 = 3 倍变暗，暗背景上一眼就是黑边。 */
      const w = 1 / (1 + haloK * logR * logR);
      k = Math.exp(w * amount * logR);
      if (k < kLo) k = kLo;
      else if (k > kHi) k = kHi;
    } else if (L <= 1e-6 && blur[i] > 1e-6) {
      // 近黑像素原本更黑，抬一点点（比例口径没有 0 可乘）—— 但不许反向压成负值
      k = 1;
    }
    px[o] *= k;
    px[o + 1] *= k;
    px[o + 2] *= k;
  }
}

/**
 * 亮度域压肩 + 色度保形（默认口径）：压亮度 L 得 acesFilm(L)，按 s = acesFilm(L) ÷ L 整体缩放三通道。
 * 再夹 s ≤ 1 ÷ max(通道)：高饱和亮像素（例 1.3 / 1.0 / 0.75 的暖窗光）不许逐通道削顶 ——
 * 色相与饱和度比值优先于亮度。中性灰与中调像素 s 接近 1，几乎不受影响。
 * （单测与 A/B 用这条；热路径在 buildDisplayTexture 里就地展开，省 840 万次数组分配。）
 */
export function toneLumaChroma(r, g, b, exposure) {
  const R = Math.max(0, r * exposure);
  const G = Math.max(0, g * exposure);
  const B = Math.max(0, b * exposure);
  const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const mx = Math.max(R, G, B);
  let s = L > 1e-9 ? acesFilm(L) / L : 1;
  if (mx > 0 && mx * s > 1) s = 1 / mx;
  return [clamp01(R * s), clamp01(G * s), clamp01(B * s)];
}

/**
 * 造显示贴图：解码 → （可选）锐化 → 自动曝光 → 压肩 → 存成 0-1 显示值 d。
 *
 * 存的就是 d 本身（colorSpace 留 NoColorSpace，渲染器按线性原样接走）：
 * 实测传递函数 屏幕 = 255·srgb(v)，于是 屏幕 = 255·srgb(d) ——
 * 与「把 tone-map 结果存成 sRGB JPEG」逐位同义，就是 Poly Haven 预览图的口径。
 *
 * @param {import('three').DataTexture} srcTex 解码后的原始全景贴图（照明轨共用它，本函数只读不改）
 * @param {{unsharpRadius?:number, unsharpAmount?:number, exposure?:number, exposureTarget?:number, bits?:'byte'|'half'}} opts
 *   exposure 给了就跳过自动曝光（单测与「手动曝光」口径用）
 * @returns {{texture: import('three').DataTexture, exposure:number, p95:number, mean:number,
 *            peak:number, over1Ratio:number, width:number, height:number, bits:string, ms:number}}
 */
export function buildDisplayTexture(srcTex, opts = {}) {
  const t0 = Date.now();
  const bits = opts.bits ?? HDRI_DISPLAY.bits;
  if (bits !== 'byte' && bits !== 'half') throw new Error('HDRI 显示轨：bits 只吃 byte / half');
  const { px, width, height } = decodeLinear(srcTex);
  const stats = autoExposure({ px, width, height }, opts);
  const exposure = opts.exposure ?? stats.exposure;
  const amount = opts.unsharpAmount ?? HDRI_DISPLAY.unsharpAmount;
  /* 半径按资产分辨率归一（同一角尺度）：4K→6、8K→12、2K→3（显式传 unsharpRadius 就是显式口径，不再归一） */
  const radius = opts.unsharpRadius ?? Math.max(
    HDRI_DISPLAY.unsharpRadiusMin,
    Math.min(HDRI_DISPLAY.unsharpRadiusMax, Math.round((HDRI_DISPLAY.unsharpRadius * width) / 4096)),
  );
  const clampK = opts.unsharpClamp ?? HDRI_DISPLAY.unsharpClamp;
  const haloK = opts.unsharpHaloK ?? HDRI_DISPLAY.unsharpHaloK;
  if (amount > 0) applyUnsharp(px, width, height, radius, amount, clampK, haloK); // px 是副本，就地锐化安全（原始贴图那份不动）

  const n = width * height;
  /* 压肩口径：'luma'（默认）只压亮度、色度同比例缩放（保色相保饱和度）；
     'perChannel' 逐通道各压各的（老口径，留作 A/B 与回归对照）。 */
  const toneMode = opts.toneMode ?? HDRI_DISPLAY.toneMode;
  if (toneMode !== 'ph' && toneMode !== 'luma' && toneMode !== 'perChannel') {
    throw new Error('HDRI 显示轨：toneMode 只吃 ph / luma / perChannel');
  }
  const lumaTone = toneMode === 'luma';
  const phMode = toneMode === 'ph';
  /* 就地按像素算 d（0-1 显示值），byte / half 两条路共用同一份算法 —— 差在最后那步写出：
       ph：d = PH_CURVE[L·e]（官方反演曲线），三通道按 d/(L·e) 同比例缩放（色相比值不动）
       luma：s = acesFilm(L) ÷ L 整体缩放三通道（ACES 只压亮度）
       perChannel：三通道各自过 ACES 肩（老口径会把亮部 R/G/B 各自顶向 1 = 色度塌白） */
  const tonePixel = (o, out) => {
    const R = Math.max(0, px[o] * exposure);
    const G = Math.max(0, px[o + 1] * exposure);
    const B = Math.max(0, px[o + 2] * exposure);
    if (!lumaTone && !phMode) {
      out[0] = acesFilm(R);
      out[1] = acesFilm(G);
      out[2] = acesFilm(B);
      return out;
    }
    const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    const mx = Math.max(R, G, B);
    if (phMode) {
      const d = L > 1e-9 ? phTone(L) : 0;
      let s = L > 1e-9 ? d / L : 1;
      if (mx > 0 && mx * s > 1) s = 1 / mx;
      out[0] = clamp01(R * s);
      out[1] = clamp01(G * s);
      out[2] = clamp01(B * s);
      return out;
    }
    let s = L > 1e-9 ? acesFilm(L) / L : 1;
    if (mx > 0 && mx * s > 1) s = 1 / mx;
    out[0] = clamp01(R * s);
    out[1] = clamp01(G * s);
    out[2] = clamp01(B * s);
    return out;
  };
  const d3 = [0, 0, 0];
  let data;
  if (bits === 'byte') {
    data = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      tonePixel(o, d3);
      data[o] = Math.round(d3[0] * 255);
      data[o + 1] = Math.round(d3[1] * 255);
      data[o + 2] = Math.round(d3[2] * 255);
      data[o + 3] = 255;
    }
  } else {
    data = new Uint16Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      tonePixel(o, d3);
      data[o] = DataUtils.toHalfFloat(d3[0]);
      data[o + 1] = DataUtils.toHalfFloat(d3[1]);
      data[o + 2] = DataUtils.toHalfFloat(d3[2]);
      data[o + 3] = DataUtils.toHalfFloat(1);
    }
  }

  const texture = new DataTexture(data, width, height, RGBAFormat, bits === 'byte' ? UnsignedByteType : HalfFloatType);
  texture.colorSpace = NoColorSpace; // 存的是显示值本身，渲染器最后那步 sRGB 编码负责「JPEG 化」
  /* 背景球的 material.map 走 UV 采样（球面等距柱状直采）；cube 反射映射会强制走
     scene.background 的 6 面转换路径，角部密度掉到 7.6 texel/度 */
  texture.mapping = UVMapping;
  texture.flipY = false; // 与源贴图同口径（EXRLoader 的 DataTexture 就是 flipY=false）
  texture.generateMipmaps = false;
  texture.minFilter = LinearFilter; // 等距柱状 → 立方体的重投影是插值过程，Nearest 会把 texel 台阶啃成锯齿
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;

  return {
    texture,
    exposure,
    policy: stats.policy,
    p50: stats.p50,
    p95: stats.p95,
    mean: stats.mean,
    peak: stats.peak,
    over1Ratio: stats.over1Ratio,
    width,
    height,
    bits,
    toneMode,
    unsharpRadius: radius,
    unsharpAmount: amount,
    unsharpClamp: clampK,
    unsharpHaloK: haloK,
    ms: Date.now() - t0,
  };
}

/** 释放显示贴图（与原始贴图分开管，切图 / 退出全景 / dispose 都要走） */
export function disposeDisplayTexture(tex) {
  if (tex?.dispose) tex.dispose();
}
