# Agent 控制

[← 返回 README](../README.md) · [English](../README.en.md)

## 用 Agent 生成

Agent 不直接写骨骼数值 —— 先 `motion/find` 检索、`motion/describe` 看清片段
（原语 / 预烘 / 素体动画 / 视频导入、多人 `_p<i>`、挂载参数），再 `motion/clip`
挂载，最后 `motion/check` 校验接管与时长。流程见
[`.agents/skills/director-motion/SKILL.md`](../.agents/skills/director-motion/SKILL.md)；
多拍意图走 `timeline/script`（beats ≤ 12、总时长 ≤ 6 秒，丢拍明账）。
这套「先发现、再挂载、再校验」借鉴了
[Ajian-Motion](https://github.com/Ajian-Motion/ajian-motion) 的 agent 控制思路，
只借流程、不引入它的动作库 —— 本仓库已有的 74 条片段够用。

## Agent 工具（manifest.tools → host/tools.js）

六枚：`director_scene_list`（只读）/ `director_scene_save` / `director_scene_load` /
`director_screenshot` / `director_stage` / `director_scene_build`（后五枚 `agent_writes` 写闸；
director_stage 的只读动作豁免；director_scene_build 走宿主腿 spawn Blender，导演台页不必打开）。
3D 舞台在浏览器页里、工具在宿主进程里 ——
中间是命令桥：工具 `requestPage` 入队，页（`web/src/agent-bridge.ts`）每 700ms 轮询领取执行、
结果 POST 回来。页未打开 = 显式拒 `director_page_unavailable`；超时 / 执行失败各有显式码
（`director_page_timeout` / `director_page_action_failed`），不静默等。错误码与路由逐字同源；
宿主加载器把扩展抛的错归一成 AgentToolError（code 逐字上账，审计同面）。

`director_stage` 是 live 场面的通用遥控器：action = 页的动作词表 —— 库命令通道
（`hostCommands` 的 HOST_ACTIONS：cast / 姿势预设 / 道具 / 外观 / 脚本动画 / 播放）+
页级动作（page.ts 的 PAGE_ACTIONS：`pose/list` 姿势库检索（q / group / gender；
结果有顶 —— 默认 16 条、limit 顶 100，truncated 明账不静默截；分组词表
withCategories 显式才给）+ `pose/apply` 套库条目、`member/list` / `member/move` 走位、
`camera/frame|pose|fov|read` 机位、`hdri/set`、`materials/set`、`subjects/visible`、
`actions` 全清单自述）。词表由页自述
（`action="actions"` 全清单、`action="meta/list"` 素体 / 姿势 / 道具 / 外观键），
宿主不复刻 —— 与「词表住库、经出口透出」同一条纪律。
流程剧本 = studio 随包技能 `director_craft`（摆场面链：member/add → pose/list + pose/apply →
member/move → prop/add → camera/frame → director_screenshot）。

## 信任模型

扩展代码在宿主进程内执行（in-process），与 ComfyUI 的 custom node 同一档：**装什么就信什么**。
只装你信任的来源；本扩展只读自己的目录、写 `<数据根>/director/`、`<数据根>/pose/` 与 `gallery/Director/`，
不开额外端口。
