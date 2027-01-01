/**
 * 3d-pose-art.d.ts — 3d-pose-art 库（git 依赖）的 ambient 类型声明。
 *
 * 3d-pose-art 是纯 ESM JS（无 .d.ts），TS strict 下 import 会报 TS7016。
 *
 * ⚠ 两条写法上的坎，别再踩：
 * 1. **故意不带** `[key: string]: any` 兜底索引。v0.1.1 那份带了，于是 `stage.members()` /
 *    `stage.camera` 这类「库出口上根本没有的键」照样过 typecheck，运行时才是 undefined ——
 *    导演台的计数 / fov / 重置视角就这么静默失效了一整轮（构建全绿，页面是死的）。
 *    键写全、写错就报错，是这份声明存在的意义。
 * 2. **全部关在 `declare module` 里**，顶层不留 export。顶层一有 export，这份 .d.ts 就成了
 *    模块，里面的 ambient 模块声明不再绑定到全局，import 照样 TS7016。
 *
 * 面照 v0.1.2 的 createStage 出口列：hostRuntime（stage.js:849）+ stageApi（stage.js:3610）
 * + ready / destroy / isDisposed。库侧补 JSDoc / .d.ts 后撤掉这份 ambient。
 */
declare module "3d-pose-art" {
  /** three 的 Vector3 最小子集（库走 peerDependency，这里不引 three 的类型）。 */
  export interface StageVector3 {
    fromArray(value: number[]): StageVector3;
    toArray(): number[];
    x: number;
    y: number;
    z: number;
  }

  export interface StageCamera {
    fov: number;
    position: StageVector3;
    updateProjectionMatrix(): void;
  }

  export interface StageOrbit {
    target: StageVector3;
    /** OrbitControls 原开关：拖物件时交给拖拽逻辑、松手恢复（库内道具拖拽同走这个开关）。 */
    enabled: boolean;
    update(): void;
    dispose?(): void;
  }

  /** hostCommands.dispatch 的回复契约：成功 {ok:true, data}，失败 {ok:false, error}（中文原因）。 */
  export interface HostCommandResult<T = Record<string, any>> {
    ok: boolean;
    data?: T;
    error?: string;
  }

  export interface HostCommands {
    /** 动作清单（pose:call 的 action 取值） */
    actions(): string[];
    /** 分发一个动作；动作层自己把失败收成 {ok:false, error}，不抛给调用处 */
    dispatch(action: string, args?: Record<string, any>): Promise<HostCommandResult>;
  }

  /** meta/list 的一行（素体 / 外观 / 视角 / 导出格式 / 道具项共用这张形状）。 */
  export interface StageMetaRow {
    key: string;
    label: string;
    hint?: string;
    group?: string;
    suffix?: string;
    def?: boolean;
    source?: string;
    preview?: string;
    cloud?: boolean;
    path?: string;
  }

  export interface StagePlaybackState {
    time: number;
    isPlaying: boolean;
    loop: boolean;
    speed: number;
    duration: number;
  }

  export interface StageMember {
    id: string;
    key: string;
    x: number;
  }

  export interface RigProfile {
    selectable: boolean;
    canonical: { compatible: boolean; warn: boolean; note: string };
    idleClips: boolean;
    presetAxisFix: 'apose' | null;
    bindFlip: boolean;
  }

/** 某素体的骨架行为数据（lib/core/rigProfiles.js；新素体接入加一条配置，不碰调用点） */
export function rigProfile(key: string): RigProfile;

export interface StageController {
    /* ---- 生命周期 ---- */
    /** 素体装载门禁：mount 完成 resolve（失败回落程序化骨架也 resolve true）。 */
    ready: Promise<boolean>;
    /** 销毁：停渲染循环 + 释放 renderer。离页必须调，否则 rAF 泄漏。 */
    destroy(): void;
    isDisposed(): boolean;

    /* ---- 宿主命令通道：面板动作的唯一入口 ---- */
    hostCommands: HostCommands;
    /** 画布状态快照（素体 / 人数 / 道具数 / 姿势模式 …） */
    hostState(): Record<string, unknown>;

    /* ---- 多人调度 ---- */
    members(): StageMember[];
    memberHips(): unknown[];
    setMembers(count: number, keys?: (string | null)[] | null): Promise<StageMember[]>;
    switchCharacter(key: string): Promise<unknown>;
    addMember(key?: string): Promise<unknown>;
    removeMember(): boolean;
    selectMember(id: string | number): boolean;
    addMotionClip(args: Record<string, any>): Promise<Record<string, any>>;

    /* ---- 相机与渲染句柄：机位（fov / 重置视角）与自取截图都要这几个 ---- */
    camera: StageCamera;
    orbit: StageOrbit;
    renderer: any;
    scene: any;
    group: any;
    bounds(): { min: number[]; max: number[]; center: number[]; size: number[] } | null;

    /* ---- 场景文件 v2：整场导出 / 套用 / 解析 ---- */
    exportSceneFile(opts?: {
      meta?: Record<string, any>;
      view?: unknown;
      withOpenPose?: boolean;
    }): Record<string, any>;
    /** 整场 → binary glb（Blender 交换口径：相机 + 角色蒙皮）。 */
    exportSceneGLB(): Promise<ArrayBuffer>;
    applySceneFile(file: Record<string, any>, opts?: Record<string, any>): Promise<Record<string, any>>;
    parseSceneText(text: string): Record<string, any>;
    sceneFileToText(file: Record<string, any>): string;
    summarizeSceneFile(file: Record<string, any>): Record<string, any>;

    /* ---- 物体层（道具） ---- */
    props: any;
    listProps(): Array<Record<string, any>>;
    propOptions(): StageMetaRow[];

    /* ---- 元数据（面板下拉与勾选组都从这份来，宿主不复刻定义） ---- */
    characterOptions(): StageMetaRow[];
    characterFootprints(): Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>;
    presets(): StageMetaRow[];
    formats: StageMetaRow[];
    sizes: number[];
    views: StageMetaRow[];
    looks: StageMetaRow[];
    motions(): StageMetaRow[];

    /* ---- 外观 ---- */
    applyLook(key: string): string | null;
    getLook(): string;
    switchLook(): string;
    setLook(key: string): string | null;
    setOutline(on: boolean): boolean;
    setSubjects(on: boolean): boolean;
    /** 素人显隐状态（全景档默认关人物；按钮文案读它）。 */
    readonly subjectsVisible: boolean;
    setSubjectsVisible(on: boolean): boolean;
    /** 材质档：clay 黏土（previz）/ source 源材质（出片级 PBR，保留 GLB 贴图）。 */
    readonly materialMode: string;
    setMaterialMode(mode: string): string;

    /* ---- 素体注册表（自定义基座） ---- */
    customCharacterKeys(): string[];
    registerCharacter(entry: Record<string, any>, opts?: Record<string, any>): unknown;
    unregisterCharacter(key: string, opts?: Record<string, any>): boolean;

    /* ---- 资源地址：assetBase 覆盖后的取数口径 ---- */
    assetUrl(path: string): string;
    deployBase: string;

    /* ---- 姿态原语（控制器在素体就绪前是 null，一律给 false / null 不抛） ---- */
    setPoseMode(on: boolean): boolean;
    togglePoseMode(): boolean;
    resolveIKRoute(bone: string): unknown;
    boneByShortName(name: string): unknown;
    groundPose(): unknown;
    /** 删画布上当前选中的一样东西：点中的物体优先，没物体选中时删当前素体（可删到空场：不要人物的纯布景镜头）。
     *  返回 true = 删掉了，调用方该吃掉这个按键（Delete / Backspace 由宿主页面绑）。 */
    deleteSelected(): boolean;
    /** 走位（D8）：读 / 改每个角色的位置与朝向。layout() 会按人数重排 x，故「排完再改」。 */
    memberTransforms(): Array<{ id: number; key: string; x: number; y: number; z: number; rotationY: number; active: boolean; visible: boolean }>;
    /** 单成员显隐：隐藏 = 该角色 holder 不可见且拾取跳过；与全场 setSubjectsVisible 独立。 */
    setMemberVisible(id: string | number, on: boolean): boolean;
    /** 按 id 删成员（多人裁人）：与 removeMember 同清理口径；删非活动实例不动当前角色。 */
    removeMemberById(id: string | number): boolean;
    setMemberTransform(id: string | number, patch: { x?: number; y?: number; z?: number; rotationY?: number }): { id: number; x: number; y: number; z: number; rotationY: number };
    fitMembers(): { x: number; z: number; width: number } | null;
    /** 座位自动落座：给第 id 个（或下标）成员套姿态预设——setMemberTransform 摆到位后套坐姿用。 */
    applyPresetToMember(id: string | number, key: string): boolean;
    /** 参考图平面（D10）：描图板层。导出截图时整层照旧隐藏。 */
    refPlanes: {
      add(subject: Record<string, any>): Promise<{ ok: boolean; id?: string; error?: string }>;
      list(): Array<Record<string, any>>;
      count(): number;
      update(id: string, patch: Record<string, any>): unknown;
      remove(id: string): unknown;
      clear(): unknown;
      select(id: string | null): unknown;
      setVisibleAll(on: boolean): unknown;
    };
    /** HDRI 全景背景：.exr/.hdr 当环境 + 全景/纯色来回。look 管纯色底，HDRI 管环境贴图 + 照明。 */
    hdri: {
      readonly mode: string;
      loadFromFile(f: File): Promise<{ ok: true; label: string; width: number; height: number }>;
      useHdri(): unknown;
      useColor(): unknown;
      toggle(): unknown;
    };

    /* ---- 截图与导出 ---- */
    /** 干净截图（藏掉编辑器辅助物）；素体未就绪时 null。 */
    snapshot(): string | null;
    exportImages(opts?: { view?: string; size?: number }): Record<string, string> | null;
    exportClayImage(opts?: Record<string, any>): Record<string, string> | null;
    /** 验收 / 参考视频：沿时间轴逐帧渲成多通道 mp4（黏土/深度/剪影/骨架）。
        返回 { backend, [pass]: { blob, ext, mime } }。 */
    exportPreviewVideo(opts?: {
      passes?: string[];
      fps?: number;
      size?: number;
      bitrate?: number;
      view?: string;
      duration?: number;
      samples?: number;
      onProgress?: (p: number) => void;
    }): Promise<Record<string, any>>;
    exportSelfSubject(opts?: Record<string, any>): Record<string, any> | null;
    applySubject(subject: Record<string, any>, opts?: Record<string, any>): unknown;
    importOpenPose(input: unknown, opts?: Record<string, any>): unknown;
    exportOpenPose(opts?: Record<string, any>): unknown;

    /* ---- 时间轴 / 播放 / 脚本 ---- */
    sceneView(): { camera: number[]; target: number[]; fov: number };
    playback(): StagePlaybackState;
    setPlayback(opts: { playing?: boolean; loop?: boolean; time?: number }): StagePlaybackState;
    scriptApply(script: unknown, opts?: Record<string, any>): Promise<Record<string, any> | null>;
    applySceneFrame(time: number, view: Record<string, any>): void;
    /** 当前脚本动画（anim/frames 的输入）：播放头绑定的 clip 是脚本展开产物时回
     *  {clipId, beats, seconds}；换了 clip / 换了角色回 null（命令层显式拒）。 */
    scriptAnim(): { clipId: string; beats: Array<Record<string, any>>; seconds: number } | null;

    /* ---- 杂项 ---- */
    getController(): any;
    getHips(): unknown;
    getPropRuntime(): any;
    syncUI(): void;
    toast(msg: string): void;
    state(): Record<string, unknown>;
  }

  export function createStage(
    container: HTMLElement,
    opts?: { ui?: boolean; debug?: boolean; autoStart?: boolean; assetBase?: string },
  ): StageController;
}