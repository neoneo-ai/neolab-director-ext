# AGENTS.md — neolab-director-ext 工作约定

改代码 / 排查「改了没生效」时先读这页。

## 改完怎么生效（reload 坑，2026-12-27 踩过一轮）

- **host/*.js**：`npm run build`（tsc host）后跑 `node scripts/ext-reload.mjs` 即生效——宿主重导
  index.js（`?gen=` 破 ESM 缓存）。不用重启 studio。
- **web/page.js / web/stage.js**：vite 产物。**页面是 SPA，哈希跳转不重导 ESM 模块**：改完 web
  必须真 reload（`location.reload()` / 重开标签），只点页内按钮或切 hash 拿到的还是旧模块。
  「代码明明在 bundle 里却不跑」十有八九是这一步。
- **studio 加载的是副本** `<数据根>/plugins/director/`：ext-reload 会同步副本；副本里
  `web/page.js`、`host/*.js` 是否最新，以 `npm run build` + `ext-reload` 之后为准，别只看仓库目录。
- **宿主 ESM 缓存只破 index.js**：往 `host/src/director.ts` 加新导出后 ext-reload 读不到
  （依赖模块还是旧缓存）。新增路由 / 侧车逻辑尽量落在 `host/src/index.ts` 自给自足
  （fs 直读），或干脆重启 studio。

## 页面里的 stage 门面（sets.ts / 面板拿到的对象）

- **没有 `instances` getter**（那是库内部对象上的）：人数 / 清单用 `members()`；
  裁人 `removeMember()`；摆位 `setMemberTransform(id, {x, z, rotationY})`；
  套姿势 `applyPresetToMember(id, key)`；批量 `setMembers(n)`。
- 换场景清场（sets.ts loadSet）就是走 `members()` / `removeMember()` 裁回 1 人再
  `setMemberTransform` 回原点 + `applyPresetToMember(…, "stand")`；用错 getter 会恒为 0、裁不动。

## 布景侧车（seats / cast）

- 座位锚点 `<stem>.seats.json`、随场人物 `<stem>.cast.json` 由 `host/src/index.ts` 的
  `readSidecar / writeSidecar` 直读直写（数据根 scenes 目录 + 出厂 out 目录两处找）。
- 建景脚本里 `seat(x, z, rotY, pose, label)` 登记锚点、`write_seats(out, NAME)` 落侧车
  （`reset_scene()` 会清 SEATS 注册表）；深座（沙发）锚点要往座前沿偏 ~0.35，否则坐姿小腿插进座箱。