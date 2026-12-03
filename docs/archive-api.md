# AI 档案接口

适用于与服务运行在同一台电脑上的 AI 客户端。网站继续由 GitHub Pages 托管。接口由本机 Node.js 运行，通过 GitHub 更新档案仓库。文件与公开目录索引进入同一次提交，网站在 Pages 发布完成后更新。

## 启动

使用 Node.js 22 或更新版本。在仓库根目录运行 `node tools/archive-api.mjs`。默认地址为 `http://127.0.0.1:4319/v1`。启动进程读取以下环境变量。

| 变量 | 用途 |
| --- | --- |
| `TIXI_API_KEY` | 由操作者生成并通过客户端的密钥设置填入。只允许 32 至 128 位字母、数字、短横线或下划线。 |
| `TIXI_GITHUB_TOKEN` | 对此仓库有 Contents 写入权限的 GitHub 细粒度令牌。省略时为只读模式。该令牌由服务持有。 |
| `TIXI_API_PORT` | 可选。默认端口为 4319。 |

PowerShell 可在启动前生成本地 API 密钥，并通过掩码提示输入 GitHub 令牌。直接按回车可启动只读模式。将生成的本地 API 密钥填入客户端的密钥设置。

```powershell
$env:TIXI_API_KEY = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
$env:TIXI_GITHUB_TOKEN = Read-Host 'GitHub token (Enter for read-only mode)' -MaskInput
try { node tools/archive-api.mjs }
finally { Remove-Item Env:TIXI_GITHUB_TOKEN -ErrorAction SilentlyContinue }
```

客户端在每次请求的 `Authorization` 头使用 `Bearer <本地 API 密钥>`。POST 请求使用 `Content-Type: application/json`。服务仅监听 127.0.0.1，并拒绝带浏览器 Origin 的请求。把接口描述导入支持 OpenAPI 的本机客户端，再配置密钥。[OpenAPI 描述](archive-api.openapi.json)

## 查找和修改

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/v1/health` | 检查服务是否启动以及是否配置写入。 |
| GET | `/v1/files` | 查看目录。参数 `folder` 默认为 `files`。填写 `q` 可递归搜索，支持 `limit` 和 `offset`。结果含文件访问地址。 |
| POST | `/v1/preview` | 验证变更并返回预览 ID、源路径、目标路径以及受影响记录。 |
| POST | `/v1/apply` | 提交已确认的预览，返回 Git 提交 ID。 |
| POST | `/v1/discard` | 释放不再需要的预览。 |

预览请求包含 `action` 和完整的仓库内 `path`。新建目录使用 `mkdir`。上传和替换使用 `upload` 或 `replace`，并提供 `contentBase64`，单文件上限为 25 MiB。移动或改名使用 `move` 或 `rename`，并填写 `to`。删除使用 `delete`，目录删除会同时移除该目录的子项。

客户端先向操作者展示预览结果。得到确认后，将 `previewId` 和 `confirm: true` 传给提交接口。每个预览可使用一次，保留 5 分钟。仓库版本已变化时会返回 409，客户端应重新预览并确认。客户端负责征得操作者同意，服务校验确认字段和预览有效性。

示例预览请求体。

```json
{"action":"move","path":"files/旧目录/检查表.pdf","to":"files/归档/检查表.pdf"}
```

接口测试使用模拟 GitHub 验证写入。真实仓库的读操作已通过验证。实际写入由令牌权限和 GitHub 分支规则决定。接口将变更范围限制在 `files/` 和目录索引，GitHub 令牌本身受 GitHub 的仓库级权限约束。
