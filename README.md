# 体系文件存档（公开只读 + 授权编辑）

## 结构

- `index.html` — 公开前台。读取本仓库 `files/` 目录，展示文件夹树，PDF/图片在线预览、下载。任何人可访问，无需密码。
- `admin/` — Sveltia CMS 管理后台。需 GitHub 账号登录且有仓库写权限，才能上传文件、建文件夹、删除。
- `files/` — 实际文件存放目录。

## 权限设计

| 操作 | 是否需要登录 |
|---|---|
| 浏览、下载文件 | 否（公开） |
| 上传文件、新建/重命名/删除文件夹 | 是（GitHub 账号 + 仓库写权限） |

这是 GitHub Pages 静态托管的固有限制：写操作必须走 GitHub 仓库提交，无法做到"所有人匿名写入"——否则任何人都能删空仓库。

## 部署

推送到 `wangzhen110/tixi-files` 的 `main` 分支，在仓库 Settings → Pages 选 "Deploy from a branch" → main / root 即可。
