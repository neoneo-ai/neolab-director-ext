# 姿势库素材来源与授权

`pose-lib/` 里随仓库分发的是 **MakeHuman Community 姿势包 poses01–poses05**（共 100 条），
由 BVH 转换工具从各包的 BVH 直转成场景文件（转换脚本未随本仓库分发，产物已入库）；
`inbox/mh/*.png` 是各包自带的
MakeHuman 渲染缩略图（原 `.thumb`）。逐条的作者、授权与原始帖子地址都写在场景文件的
`meta.author` / `meta.source.license` / `meta.source.url` 里。

原始包下载：<https://static.makehumancommunity.org/poses/poses01_cc0.zip> … `poses05_cc0.zip`
（MakeHuman Community 官方 CC0 姿势包页面）。

## 作者与授权汇总

| 作者 | 条数 | 授权 | 说明 |
| --- | ---: | --- | --- |
| callharvey3d | 18 | CC-BY | 每条都需署名；原帖链接见场景文件 |
| punkduck | 13 | CC0 | |
| culturalibre | 13 | CC0 | 清单标 CC0 / 部分 `.meta` 写 CC-0 |
| Elvaerwyn (elvs) | 11 | CC0 | |
| sohh | 9 | CC0 | |
| Anrico | 7 | CC0 | |
| Henny | 6 | CC0 | |
| gpedroso | 6 | CC0 | |
| Mindfront (Sweden) | 3 | CC0 | |
| spreadcore | 2 | CC0 | |
| J_Jones | 2 | CC0 | |
| milkman | 2 | CC0 | |
| DredNicolson | 2 | CC0 | |
| joachip | 1 | CC0 | |
| gschabau | 1 | CC0 | |
| xhado (xhado84) | 1 | CC0 | |
| sweetan008 | 1 | CC0 | |
| wolgade | 1 | CC0 | |
| blindsaypatten | 1 | CC0 | |

> 注：姿势包清单（`packs/poses0X.json`）整体标注 CC0，个别 `.meta` 写的是 CC-BY；
> 本库按**更严格的一方**记录（CC-BY），署名信息一律保留。

## 转换说明

- BVH → 场景文件由 `scripts/lib/mhBvh.mjs` 完成（骨架差异、通道口径见 README「MakeHuman BVH 姿势包」一节）。
- 入库时按标签/名字判性别，女姿挂 `bodyFemale`、其余挂 `bodyMale`；可在面板里随时换基座。
- 预览图（`preview/<id>.clay.png` 等）是本项目渲染管线的产物，不是原始素材。
