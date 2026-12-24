/**
 * context.ts — 导演台页的上下文与状态形状（v1 骨架）。
 */

export const DIRECTOR_STATUS_POLL_MS = 4000;
export const DIRECTOR_BRIDGE_WATCHDOG_MS = 15000;

export interface DirectorCtx {
  state: DirectorState;
  stageGate: GateEl[];
  panelGate: GateEl[];
  locked: boolean;
}

export interface DirectorState {
  installed: boolean;
  sceneName: string;
  shotCount: number;
}

export interface GateEl {
  el: HTMLElement;
  gate(): boolean;
}

export interface DirectorDom {
  host: HTMLElement;
  stage: HTMLIFrameElement;
  toolbar: HTMLElement;
  status: HTMLElement;
}
