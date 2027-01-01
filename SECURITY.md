# 安全策略 / Security Policy

> **中文**（主档）· **English**: 见下方英文段（同一文件，GitHub 安全标签页会直接渲染本档）。

## 上报漏洞 / Reporting a vulnerability

请通过 GitHub 的 **Security → Advisories → New draft security advisory** 提交（私有披露，修复后再公开），
或开一个 issue 注明「安全上报」并附最小复现。请勿在公开 issue 里直接贴敏感细节（如令牌、本地路径中的用户名）。

Report via GitHub's **Security → Advisories → New draft security advisory** (private disclosure, made
public after the fix), or open an issue tagged as a security report with a minimal reproduction. Avoid
pasting sensitive details (tokens, usernames in local paths) directly in public issues.

## 支持版本 / Supported versions

| 版本 / Version | 支持 / Supported |
| --- | --- |
| 0.1.x | ✅ 当前 / current |
| < 0.1 | ❌ |

本项目处于早期（v0.1.0），安全修复随最新公开发布交付；不做跨大版本的回溯维护。

This project is early-stage (v0.1.0); security fixes ship with the latest public release, with no
backport maintenance across major versions.

## 范围 / Scope

- **宿主（`host/`，Node/TS）**：studio 宿主路由与壳命令；侧车读写（座位 / 随场人物 / 姿势库索引 /
  动作库索引 / 本地溯源账本）。
- **Web（`web/`、`lib/`）**：导演台页面与画布节点，供给 studio 的 vite 产物。
- **脚本（`scripts/`）**：Blender 调用（spawn 本机可执行文件）、动作烘焙链路。
- **不在范围**：第三方上游（m2mr / GVHMR / HaMeR / NatuPy / Blender / three.js）的可信度、
  模型权重本身、Mixamo 素材（授权 = 个人使用，不随仓库分发）。

- **Host (`host/`, Node/TS)**: studio host routes and shell commands; sidecar reads/writes
  (seats / cast / pose-lib index / motion index / local provenance ledger).
- **Web (`web/`, `lib/`)**: director stage page and canvas nodes; vite bundles served to studio.
- **Scripts (`scripts/`)**: Blender invocation (spawning local executables), motion baking pipeline.
- **Out of scope**: trustworthiness of third-party upstreams (m2mr / GVHMR / HaMeR / NatuPy / Blender /
  three.js), model weights themselves, Mixamo assets (personal-use license, not shipped in the repo).

## 披露口径 / Disclosure

修复落地后随发布公开 advisory；致谢报告者（如愿意）。厚报不厚酬——本项目是个人向扩展插件，
按最佳努力交付。

Once the fix lands, the advisory is published with the release; the reporter is credited (if willing).
Best-effort, no paid bounty — this is a side-project plugin, delivered on a best-effort basis.