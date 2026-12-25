/**
 * 动画播放器 —— 把纯数据 clip 落到具体角色的骨骼上。
 *
 * ## 职责边界
 *
 * · clip.js        纯数据（轨道 / 关键帧 / 采样），无 three 依赖
 * · animImport.js  GLB 动画 → 纯数据 clip（导入期一次性）
 * · player.js      纯数据 clip → 角色骨骼（运行期，逐帧）
 *
 * ## 为什么不用 three 的 AnimationMixer
 *
 * 1. **绑定不可靠**：AnimationMixer 靠轨道名的字符串解析找目标节点。本项目
 *    三套命名（GLB 的 "mixamorig:Hips"、three 的 "mixamorigHips"、项目内部的
 *    "mixamorigHips"）并不一致，重名节点还会被 three 加 "_1" 后缀，
 *    字符串绑定会静默失配 —— 表现为「动画在播，但某些骨头不动」。
 * 2. **单位**：three 的 mixer 走 PropertyBinding，会自动处理节点缩放；
 *    我们自己采样时必须复刻这套语义（局部值直接写进 bone.position，
 *    由父节点的 0.01 缩放换算到世界）—— 这一点两者一致，所以不是理由，
 *    但意味着自行采样是安全的。
 * 3. **共享播放头**：本项目一个时间轴驱动所有角色，需要**每个角色独立的
 *    播放头实例**，但共享同一条 clip 数据。AnimationMixer 每个 root 一个，
 *    要共享数据就得自己管 clip 的引用关系。
 *
 * 综上：数据自己管，采样自己写，绑定显式做。
 *
 * ## 单位说明（重要）
 *
 * GLB 动画的 position 轨道是**骨骼局部空间**的值，坐标系单位与该骨骼的
 * 父节点缩放一致（ybot 的 Armature 节点 scale = 0.01，模型按厘米建模）。
 * 因此轨道里的 y ≈ 101.7 表示「离原点 101.7 个厘米」。
 * 把这个值直接写进 bone.position，three 会经父节点缩放换算成 1.017 米 ——
 * 与 three 自己的 AnimationMixer 行为完全一致。**不要**在这里乘 unitComp。
 */

import { poseAt, sampleTrack, stripPrefix } from './clip.js';

/**
 * 把角色骨架解析成「短名 → 关节节点」的表。
 *
 * 短名规则与 boneCodec.shortBoneName / clip.stripPrefix 一致：
 * 去掉 mixamorig 前缀。重名关节加 "#序号" 后缀（与 boneCodec.uniqueBoneKeys 同规则），
 * 保证同一遍历序得到同一份映射。
 *
 * ## 为什么不能只收 isBone
 *
 * Soldier 的骨架里有 3 根手指末端是**普通 Object3D**（不是 Bone），
 * 但 GLB 动画里同样有它们的 position / quaternion 轨道。只收 Bone 会让
 * 这些轨道绑不上（表现为「手指不动」）。所以这里收「骨骼 + 参与动画的
 * 关节节点」：即所有位于骨架层级内、且被蒙皮骨架引用的节点。
 *
 * @param {import('three').Object3D} root 角色根节点
 * @returns {{ map: Record<string, object>, order: string[] }}
 */
export function buildBoneIndex(root) {
  const map = {};
  const order = [];

  /* 参与动画的节点集合：Bone ∪ 蒙皮骨架引用的所有关节 */
  const targets = new Set();
  root?.traverse?.((o) => {
    if (o.isBone) targets.add(o);
  });
  root?.traverse?.((o) => {
    if (!o.isSkinnedMesh) return;
    for (const b of o.skeleton?.bones ?? []) targets.add(b);
  });

  /* 按场景遍历序建立索引（traverse 顺序 = 稳定的父子顺序） */
  const boneLike = [];
  const others = [];
  root?.traverse?.((o) => {
    if (targets.has(o)) boneLike.push(o);
    else others.push(o);
  });

  const seen = new Map();
  const assign = (o) => {
    if (o === root) return; /* 场景根本身不纳入骨骼索引 */
    const short = stripPrefix(o.name);
    if (!short) return;
    const count = seen.get(short) ?? 0;
    seen.set(short, count + 1);
    const key = count === 0 ? short : `${short}#${count}`;
    map[key] = o;
    order.push(key);
  };

  /* 第一遍：真正的骨骼优先占用短名（与 boneCodec.uniqueBoneKeys 同规则） */
  for (const o of boneLike) assign(o);
  /* 第二遍：非骨骼节点（手指末端等）只在短名未被占用时补位，
     避免抢占骨骼名导致骨骼绑定错位。 */
  for (const o of others) {
    const short = stripPrefix(o.name);
    if (!short || seen.has(short)) continue;
    assign(o);
  }
  return { map, order };
}

/**
 * 一个角色的动画播放实例。
 *
 * 实例持有：clip 绑定（骨骼对象）、播放头、播放状态。
 * 多个实例共享同一份 clip 数据（纯数据，不可变）。
 */
export class ClipPlayer {
  /**
   * @param {object} opts
   * @param {import('three').Object3D} opts.root 角色根节点
   * @param {object} [opts.boneIndex] 预建的骨骼索引（复用时可传入，避免重复遍历）
   * @param {object|string|null} [opts.ease] 文档默认曲线（关键帧未指定曲线时用它）
   */
  constructor({ root, boneIndex = null, ease = null } = {}) {
    this.root = root ?? null;
    this.boneIndex = boneIndex ?? buildBoneIndex(root);
    /** 文档默认曲线（曲线兜底，见 clip.js 的 Easing 说明） */
    this.ease = ease ?? null;
    /** 当前绑定的 clip（纯数据） */
    this.clip = null;
    /** clip 轨道 → 骨骼对象 的解析结果 */
    this.bindings = [];
    /** 整体姿势关键帧（poseKeys）→ 骨骼对象 */
    this.poseBindings = [];
    /** 已被逐骨骼轨道覆盖的「骨骼#通道」（K 帧不得覆盖它们） */
    this.covered = new Set();
    /** 播放头（秒） */
    this.time = 0;
    /** 是否播放中 */
    this.playing = false;
    /** 循环 */
    this.loop = false;
    /** 速率倍率 */
    this.speed = 1;
    /** 未命中骨骼的轨道（诊断） */
    this.unbound = [];
    /** 采样缓存，避免每帧分配 */
    this._scratch = [];
  }

  /**
   * 绑定一个 clip：解析轨道目标 → 骨骼对象，并解析整体姿势关键帧的骨骼。
   *
   * 显式解析，未命中的轨道记入 this.unbound（不静默丢弃）。
   *
   * @param {object} clip
   * @returns {{ bound: number, unbound: number, poseKeys: number }}
   */
  bind(clip) {
    this.clip = clip ?? null;
    this.bindings = [];
    this.unbound = [];
    this.poseBindings = [];
    this.covered = new Set();
    if (!clip) return { bound: 0, unbound: 0, poseKeys: 0 };

    /* 同一骨骼同一通道只保留一条（clip 里理论上不会重复，这里防御性处理） */
    const seen = new Set();
    for (const track of clip.tracks ?? []) {
      const bone = this.boneIndex.map[track.bone];
      if (!bone) {
        this.unbound.push({ bone: track.bone, channel: track.channel });
        continue;
      }
      const key = `${track.bone}#${track.channel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.covered.add(key);
      this.bindings.push({ track, bone });
    }

    /* 整体姿势关键帧：把出现过的骨骼解析成骨骼对象（K 帧垫底用） */
    const poseBones = new Set();
    for (const k of clip.poseKeys ?? []) {
      for (const bone of Object.keys(k.pose ?? {})) poseBones.add(bone);
    }
    for (const name of poseBones) {
      const bone = this.boneIndex.map[name];
      if (!bone) {
        this.unbound.push({ bone: name, channel: 'pose' });
        continue;
      }
      this.poseBindings.push({ name, bone });
    }
    return { bound: this.bindings.length, unbound: this.unbound.length, poseKeys: clip.poseKeys?.length ?? 0 };
  }

  /** 解绑 */
  unbind() {
    this.clip = null;
    this.bindings = [];
    this.unbound = [];
    this.poseBindings = [];
    this.covered = new Set();
  }

  /** clip 时长（秒） */
  get duration() {
    return this.clip?.duration ?? 0;
  }

  /** 设置文档默认曲线（曲线兜底） */
  setEase(ease) {
    this.ease = ease ?? null;
    return this.ease;
  }

  /**
   * 把当前播放头的采样结果写到骨骼上。
   *
   * 顺序 = 合并规则（与 clip.sampleClip 一致）：**整体姿势垫底，逐骨骼通道覆盖**。
   * K 帧只提供「没有被轨道覆盖」的分量 —— 手部有 quaternion 轨道时，
   * K 帧的旋转不能把手部动画盖掉，否则「在动画上摆一只手」就白摆了。
   *
   * @param {number} [time] 指定时间（缺省用 this.time）
   */
  apply(time = this.time) {
    const t = this.loop && this.duration > 0 ? time % this.duration : time;

    if (this.poseBindings.length) {
      const pose = poseAt(this.clip, t, {
        easing: this.ease,
        bones: this.poseBindings.map((p) => p.name),
      });
      for (const { name, bone } of this.poseBindings) {
        const rec = pose[name];
        if (!rec) continue;
        if (rec.quaternion && !this.covered.has(`${name}#quaternion`)) {
          bone.quaternion.set(rec.quaternion[0], rec.quaternion[1], rec.quaternion[2], rec.quaternion[3]);
        }
        if (rec.position && !this.covered.has(`${name}#position`)) {
          bone.position.set(rec.position[0], rec.position[1], rec.position[2]);
        }
      }
    }

    for (const { track, bone } of this.bindings) {
      const size = track.channel === 'quaternion' ? 4 : 3;
      let buf = this._scratch[track.channel];
      if (!buf) {
        buf = this._scratch[track.channel] = new Array(size).fill(0);
      }
      sampleTrack(track, t, buf, { easing: this.ease });
      if (track.channel === 'quaternion') {
        bone.quaternion.set(buf[0], buf[1], buf[2], buf[3]);
      } else {
        bone.position.set(buf[0], buf[1], buf[2]);
      }
    }
  }

  /**
   * 推进播放头并应用。
   *
   * @param {number} dt 秒
   * @returns {{ time: number, ended: boolean }}
   */
  update(dt) {
    if (!this.playing || !this.clip) return { time: this.time, ended: false };
    this.time += dt * this.speed;
    const d = this.duration;
    if (d > 0 && this.time > d) {
      if (this.loop) {
        this.time %= d;
      } else {
        this.time = d;
        this.playing = false;
        this.apply(this.time);
        return { time: this.time, ended: true };
      }
    }
    this.apply(this.time);
    return { time: this.time, ended: false };
  }

  /** 跳到指定时间并应用 */
  seek(time) {
    this.time = Math.max(0, time);
    this.apply(this.time);
    return this.time;
  }

  play() {
    this.playing = !!this.clip;
    return this.playing;
  }

  pause() {
    this.playing = false;
    return this.playing;
  }

  /** 回到开头 */
  rewind() {
    this.time = 0;
    this.apply(0);
    return this.time;
  }
}
