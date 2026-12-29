"""blur_crowd.py — 把画面指定区域重度像素化（默认用于舞台两侧观众席）。

背景：m2mr 的 check_video 单人预检是硬性的——采样帧里任何一帧 ≥2 人直接拒
（"this pipeline maps one body to one Mixamo rig"）。街头舞台素材两侧常坐观众，
舞者居中不受影响：把观众区降采样再放大（块状模糊，比高斯更抗检测器）即可过检，
不改构图、不动中心主体。模糊块偶尔碰到裙摆/飘带边缘无碍（网格不进烘焙，只影响像素）。

用法：
  python blur_crowd.py --in <video> --out <mp4> --regions "0,940,260,1280;500,880,720,1280" [--factor 14]

坐标按源分辨率；region = x0,y0,x1,y1，分号分隔。输出 mp4v（m2mr 只要求可解码的 plain mp4，
30fps 竖屏会跳过 staging 直接 linked）。音频丢弃（管线不用）。
"""
import argparse

import cv2

ap = argparse.ArgumentParser()
ap.add_argument('--in', dest='src', required=True)
ap.add_argument('--out', dest='dst', required=True)
ap.add_argument('--regions', required=True, help='x0,y0,x1,y1 分号分隔（源分辨率）')
ap.add_argument('--factor', type=int, default=14, help='降采样倍率（越大越糊）')
args = ap.parse_args()

boxes = []
for chunk in args.regions.split(';'):
    chunk = chunk.strip()
    if not chunk:
        continue
    x0, y0, x1, y1 = (int(v) for v in chunk.split(','))
    boxes.append((x0, y0, x1, y1))
if not boxes:
    raise SystemExit('--regions 为空')

cap = cv2.VideoCapture(args.src)
if not cap.isOpened():
    raise SystemExit(f'打不开 {args.src}')
fps = cap.get(cv2.CAP_PROP_FPS) or 30
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
vw = cv2.VideoWriter(args.dst, cv2.VideoWriter_fourcc(*'mp4v'), fps, (w, h))
if not vw.isOpened():
    raise SystemExit(f'写不出 {args.dst}')

done = 0
while True:
    ok, frame = cap.read()
    if not ok:
        break
    for x0, y0, x1, y1 in boxes:
        x0, y0 = max(0, x0), max(0, y0)
        x1, y1 = min(w, x1), min(h, y1)
        if x1 - x0 < 8 or y1 - y0 < 8:
            continue
        sub = frame[y0:y1, x0:x1]
        small = cv2.resize(sub, (max(1, (x1 - x0) // args.factor), max(1, (y1 - y0) // args.factor)),
                           interpolation=cv2.INTER_LINEAR)
        frame[y0:y1, x0:x1] = cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_LINEAR)
    vw.write(frame)
    done += 1

cap.release()
vw.release()
print(f'BLUR_CROWD_DONE {done}/{n} frames -> {args.dst}')