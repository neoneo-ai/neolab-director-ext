/**
 * main.js — 单机 SPA 入口（应用壳）：装载样式 + 装配共享 3D 运行时。
 *
 * 舞台本体已库化为 stage.js（createStage）。壳只负责三件事：
 *   · 引入 demo 样式（CSS 不进库，消费方自带）；
 *   · 开 ui（demo 面板 + 宿主桥）与 debug（window.__poseDebug，单测/e2e 走它）；
 *   · 在 #canvas-host 上起场。
 * 导演台等无头消费方直接 `import { createStage } from '3d-pose-art'`，不经本壳。
 */
import './styles/main.css';
import { createStage } from './stage.js';

const container = document.getElementById('canvas-host');
createStage(container, { ui: true, debug: true });