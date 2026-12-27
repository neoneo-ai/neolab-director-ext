/**
 * three-addons.d.ts — 页面侧 import three / three/addons 的最小白名单声明。
 *
 * three 不带 .d.ts、也没装 @types/three：TS strict 下裸 import 报 TS7016。
 * 只声明这里真用到的面；运行时由 vite 从 node_modules/three 解析（与 3d-pose-art 库同一份实例）。
 */
declare module "three" {
  export class Vector2 {
    x: number;
    y: number;
    set(x: number, y: number): this;
  }
  export class Vector3 {
    constructor(x?: number, y?: number, z?: number);
    x: number;
    y: number;
    z: number;
    copy(v: any): this;
    clone(): this;
    sub(v: any): this;
    length(): number;
    normalize(): this;
  }
  export class Plane {
    normal: { set(x: number, y: number, z: number): any };
    constant: number;
  }
  export class Box3 {
    min: Vector3;
    max: Vector3;
    setFromObject(obj: any): this;
    expandByScalar(s: number): this;
    union(b: Box3): this;
  }
  export class Raycaster {
    ray: any;
    near: number;
    far: number;
    set(origin: any, direction: any): this;
    setFromCamera(coords: any, camera: any): this;
    intersectObjects(objects: any[], recursive?: boolean): any[];
  }
  /** 色调映射常量（renderer.toneMapping 用；值与 three src/constants.js 同源）。 */
  export const NoToneMapping: number;
  export const ACESFilmicToneMapping: number;
  export const AgXToneMapping: number;
}

declare module "three/addons/loaders/GLTFLoader.js" {
  export interface GltfParseResult {
    scene: any;
    scenes?: any[];
    cameras?: any[];
    animations?: any[];
    parser?: any;
  }
  export class GLTFLoader {
    parse(data: ArrayBuffer | string, path: string,
          onLoad: (gltf: GltfParseResult) => void,
          onError?: ((e: unknown) => void) | null): void;
    load(url: string, onLoad: (gltf: GltfParseResult) => void,
         onProgress?: ((e: unknown) => void) | null,
         onError?: ((e: unknown) => void) | null): void;
  }
}