# 森茂科技体系文件存档

## 结构

- `index.html` 展示公开档案和目录的实际数量。
- `browse.html` 提供全库搜索、目录直达链接、排序、在线预览和下载。
- `admin/` 提供上传、新建文件夹、重命名、删除和重建目录索引。管理员可自行收藏后台地址。
- `files/` 保存公开档案。空文件夹用 `.gitkeep` 保留。
- `catalog.json` 提供静态目录。通过 Git 直接改档案后，可在后台重建索引。
- `tools/archive-api.mjs` 提供 AI 客户端使用的本机 HTTP 接口。见 [AI 接口说明](docs/archive-api.md)。

## 权限设计

| 操作 | 是否需要登录 |
|---|---|
| 浏览、下载文件 | 否（公开） |
| 上传和管理文件、重建索引 | 是（GitHub 令牌 + 仓库写权限） |

管理员请在 GitHub 上为 `wangzhen110/tixi-files` 创建有过期时间的细粒度令牌，仓库权限选择 `Contents: Read and write`。刷新或关闭后台页面时，需要重新输入令牌。旧版后台内置的令牌应由签发人在 GitHub 设置里撤销，历史提交仍可能保存旧版页面。[GitHub 令牌设置](https://github.com/settings/personal-access-tokens) · [管理个人访问令牌](https://docs.github.com/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)

档案库和 Git 历史均对外公开。上传前确认文件允许公开分发。删除操作会从当前索引和站点移除该文件。敏感内容误发应按 GitHub 的历史清理流程处理。

单文件上限为 25 MiB。每批最多上传 50 个文件且合计不超过 100 MiB。后台文件操作在同一次 Git 提交中更新索引。

## 部署

推送到 `wangzhen110/tixi-files` 的 `main` 分支，在仓库 Settings → Pages 选 "Deploy from a branch" → main / root 即可。

运行 `node --test tests/archive.test.mjs tests/archive-api.test.mjs` 检查目录、提交和 API。详见[优化交接](docs/optimization.md)。
