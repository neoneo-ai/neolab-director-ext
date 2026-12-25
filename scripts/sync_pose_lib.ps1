<#
sync_pose_lib.ps1 — 把出厂姿势库（本仓库 pose-lib/）同步进数据根的合并姿势库目录（<数据根>/pose/lib）。

3d-pose-art 仓库退役后，姿势库同步源移到本仓库。导演台姿势面板与画布姿势节点读 /pose-lib/
（由 director 宿主从数据根伺服，见 host/src/poselib.ts）。改过出厂库后跑一遍。

姿势库运行时只读：「存为姿势」写的是 <数据根>/pose/scenes/，不写库。
#>
param(
  [Parameter(Mandatory = $true)][string]$DataRoot
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$ship = Join-Path $repo 'pose-lib'
if (-not (Test-Path $ship)) { throw "出厂姿势库不存在：$ship" }
$dest = Join-Path $DataRoot 'pose\lib'
Write-Host "同步 $ship -> $dest"
robocopy $ship $dest /E /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -gt 7) { throw "robocopy 失败（exit $LASTEXITCODE）" }
Write-Host "完成。姿势库只读；个人姿势存 pose/scenes/，不进库。"