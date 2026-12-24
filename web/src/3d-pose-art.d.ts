/**
 * 3d-pose-art.d.ts — 3d-pose-art 库（git 依赖）的 ambient 类型声明。
 *
 * 3d-pose-art 是纯 ESM JS（无 .d.ts），TS strict 下 import 会报 TS7016。
 * 这份声明给导演台用到的面定类型；库侧类型随导演需求稳定再收紧
 * （或库端补 JSDoc / .d.ts 后撤掉这份 ambient）。
 */
declare module "3d-pose-art" {
  export interface StageController {
    /** 素体装载门禁：mount 完成 resolve（失败回落程序化骨架也 resolve true）。 */
    ready: Promise<boolean>;
    /** 销毁：停渲染循环 + 释放 renderer。离页必须调，否则 rAF 泄漏。 */
    destroy(): void;
    isDisposed(): boolean;
    /** 干净截图（UI 通道）；无头（ui:false）下返回 null——导演台自取 canvas.toDataURL。 */
    snapshot(): string | null;
    /** hostRuntime 面（getController/switchCharacter/addMember/playback/scriptApply/…），暂松类型。 */
    [key: string]: any;
  }

  export function createStage(
    container: HTMLElement,
    opts?: { ui?: boolean; debug?: boolean; autoStart?: boolean; assetBase?: string },
  ): StageController;
}