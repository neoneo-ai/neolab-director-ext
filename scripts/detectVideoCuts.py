"""detectVideoCuts.py — 检测视频硬切（镜头切换），判断素材是不是 montage 拼贴。

背景：GVHMR 逐帧估单人骨架；素材里的硬切（不同舞者 / 机位 / 服装）会让骨架在切点
「瞬移」，重定向后就是肉眼可见的身体跳变——这种跳变不是管线 bug，是源素材结构。
抽动作前先跑本脚本看镜头结构：montage 素材只取最长连续镜头（或按镜头切段分别烘），
别把整段喂 m2mr。

原理：灰度降采样逐帧差；阈值 = max(thr-mult × 中位数, 中位数+12)；相邻切点合并成段。
转场溶解（dissolve）帧差中等、不会过阈值，属镜头内抖动，交给 smoothSkeleton.py 处理。

用法：
  python detectVideoCuts.py --in <video> [--thr-mult 3] [--out cuts.json]
"""
import argparse
import json

import cv2
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('--in', dest='src', required=True)
ap.add_argument('--thr-mult', type=float, default=3.0, help='阈值倍数（×帧差中位数）')
ap.add_argument('--out', help='镜头段列表写 JSON（可选）')
args = ap.parse_args()

cap = cv2.VideoCapture(args.src)
fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
prev = None
diffs = []
while True:
    ok, frame = cap.read()
    if not ok:
        break
    g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    g = cv2.resize(g, (160, 90))
    if prev is not None:
        diffs.append(float(np.mean(cv2.absdiff(g, prev))))
    prev = g
cap.release()
if not diffs:
    raise SystemExit('视频读不出帧：' + args.src)

d = np.array(diffs)
med = float(np.median(d))
thr = max(args.thr_mult * med, med + 12.0)
cut_frames = [i + 1 for i in range(len(d)) if d[i] > thr]
merged = []
for c in cut_frames:
    if merged and c - merged[-1][-1] <= 2:
        merged[-1].append(c)
    else:
        merged.append([c])

segments = []
start = 0
for group in merged:
    segments.append((start, group[0] - 1))
    start = group[-1] + 1
segments.append((start, len(d)))
segments = [(a, b) for a, b in segments if b >= a]
segments.sort(key=lambda ab: ab[1] - ab[0], reverse=True)

print('帧差中位数 %.2f，阈值 %.2f，切点 %d 个，镜头段 %d 个' % (med, thr, len(merged), len(segments)))
for a, b in segments:
    print('  帧 %4d-%4d  %6.2fs - %6.2fs  长 %4.1fs' % (a, b, a / fps, (b + 1) / fps, (b - a + 1) / fps))
if args.out:
    with open(args.out, 'w', encoding='utf-8') as fh:
        json.dump({'fps': fps, 'cuts': [g[0] for g in merged],
                   'segments': [{'start': a, 'end': b} for a, b in segments]}, fh, ensure_ascii=False)
    print('written', args.out)