"""smoothSkeleton.py — 给 GVHMR 的 skeleton_motion.npz 做抗 spike 时间平滑。

背景：m2mr 对身体骨架没有任何平滑（只有手指的 --hand-smooth），GVHMR 的抖动 1:1 进
重定向和烘出的 clip。适用：手/腕逐帧抖、镜头内残抖、以及「腿在画面里不可见」的素材
（半身构图 / 裙摆遮挡）——腿的步态是 SMPL 先验幻觉出来的，会甩出 60-80°/帧的假踢腿。
腿关节用独立的重低通（反正画面里看不见），躯干/手臂轻平滑保动作流畅度；
foot_contact 用 moving average 压触地判定 flicker。

腿被遮挡的素材还应配合 m2mr 的 --no-foot-lock：foot-lock 会把幻觉触地的脚往接触点拽
（实测单帧最大修正 44cm），在腿旋转上制造 snap——关掉比开着平滑得多（脚滑看不见）。

用法：
  python smoothSkeleton.py --in skeleton_motion.npz --out smoothed.npz
      [--frames 212-456] [--leg-sigma 3.0] [--body-sigma 1.5] [--no-spike]

--frames 可选裁帧段（montage 素材先按 detectVideoCuts.py 的镜头段裁，再平滑）。
"""
import argparse

import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('--in', dest='src', required=True)
ap.add_argument('--out', dest='dst', required=True)
ap.add_argument('--frames', help='裁帧段，如 212-456（含两端）')
ap.add_argument('--leg-sigma', type=float, default=3.0, help='腿关节高斯 sigma（帧）')
ap.add_argument('--body-sigma', type=float, default=1.5, help='其余关节高斯 sigma（帧）')
ap.add_argument('--no-spike', action='store_true', help='跳过单帧 spike 替换')
args = ap.parse_args()

d = np.load(args.src, allow_pickle=True)
j = d['joints_3d'].astype(np.float64)
names = [str(x) for x in d['joint_names']]
F = j.shape[0]

if args.frames:
    a, b = (int(v) for v in args.frames.split('-'))
    j = j[a:b + 1]
    F = j.shape[0]
    print('sliced frames %d-%d (%d frames)' % (a, b, F))

if not args.no_spike:
    W = 5
    pad = np.pad(j, ((W // 2, W // 2), (0, 0), (0, 0)), mode='edge')
    med = np.stack([np.median(pad[i:i + W], axis=0) for i in range(F)])
    res = j - med
    sigma = 1.4826 * np.median(np.abs(res - np.median(res, axis=0, keepdims=True)), axis=0, keepdims=True)
    thr = np.maximum(4.0 * sigma, 0.12)
    spiked = np.abs(res) > thr
    j = np.where(spiked, med, j)
    print('spike-replaced samples: %d' % int(spiked.sum()))

LEG = {'left_hip', 'right_hip', 'left_knee', 'right_knee',
       'left_ankle', 'right_ankle', 'left_foot', 'right_foot'}


def gaussian(v, sigma):
    r = int(np.ceil(3 * sigma))
    x = np.arange(-r, r + 1)
    k = np.exp(-0.5 * (x / sigma) ** 2)
    k /= k.sum()
    pad = np.pad(v, ((r, r),) + ((0, 0),) * (v.ndim - 1), mode='reflect')
    out = np.empty_like(v)
    for idx in np.ndindex(v.shape[1:]):
        out[(slice(None),) + idx] = np.convolve(pad[(slice(None),) + idx], k, mode='valid')
    return out


smoothed = np.empty_like(j)
for jj in range(j.shape[1]):
    smoothed[:, jj, :] = gaussian(j[:, jj, :], args.leg_sigma if names[jj] in LEG else args.body_sigma)
j = smoothed

out = {}
for key in d.files:
    v = d[key]
    if key == 'joints_3d':
        out[key] = j.astype(np.float32)
    elif v.ndim >= 1 and v.shape[0] == d['joints_3d'].shape[0]:
        if args.frames:
            a, b = (int(x) for x in args.frames.split('-'))
            out[key] = v[a:b + 1]
        if key in ('root_translation', 'root_orientation'):
            out[key] = gaussian(out[key].astype(np.float64), args.body_sigma).astype(np.float32)
        elif key == 'foot_contact':
            w = 7
            pad = np.pad(out[key], ((w // 2, w // 2), (0, 0)), mode='edge')
            out[key] = np.stack([np.mean(pad[i:i + w], axis=0) for i in range(out[key].shape[0])]).astype(np.float32)
    else:
        out[key] = v
np.savez(args.dst, **out)

vel = np.linalg.norm(np.diff(j, axis=0), axis=2) * float(d['fps'])
ov = np.linalg.norm(vel, axis=1)
print('smoothed skeleton: median %.2f p95 %.2f p99 %.2f max %.2f m/s' % (
    np.median(ov), np.percentile(ov, 95), np.percentile(ov, 99), ov.max()))
print('written', args.dst)