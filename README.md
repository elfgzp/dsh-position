# 岗位 · dsh-position

一人公司的岗位查询应用。通过 Cordis 提供 positions v1，无独立岗位库。执行岗位和复核岗位分别查询。

- `assignment(card)` 按原单返回 [project, role, owner]。负责人缺失时最后一项为 null。缺少项目或执行岗位返回 null。
- `await resolve(project, role)` 查询 companyRoles v1 的唯一复核候选并现场核验。岗位服务未加载、候选冲突或核验不通过时返回 null。结果仅供宿主复核，不能用作执行授权。

宿主按需加载原有 companyResources 与 companyRoles。仅使用个人任务筛选时可省略这两个服务。岗位名册、工作区、会话恢复和交接继续由原系统管理。这里不改模型、权限或提示词。

在独立 DSH 配置中加载此 bundle 后再加载 dsh-position-tasks。运行 `node --test` 检查岗位隔离与候选复核。停用时先移除依赖它的应用。

## 岗位目录

在私有 DSH_HOME/state/dsh-position/positions.json 配置目录。目录只用于描述岗位，不授予设备权限，不创建或改绑会话。不要把实际名册提交到源码仓库。

```json
{"schema":1,"positions":[{"role":"Reviewer","scope":"Check evidence","host":"Review desk","kind":"local"}]}
```

调用 positions.directory() 可获取当前目录副本。同一目录中的岗位名需要唯一。host 只表示原登记环境，实际执行位置由当前会话绑定决定。

## 原会话列表的岗位视图

加载 DSH 的 webServer、connection 和 connection.authentication 后，插件可选注册两个仅限 owner 的同源接口。未加载 Web 服务时，原有 positions v1 接口仍可使用。

`GET /plugins/dsh-position/sessions` 每次读取当前绑定。只返回岗位、任务和会话导航字段，不返回设备名册、岗位记忆、权限、工作区路径或聊天内容。岗位视图只负责定位会话，打开时仍需由原会话列表核对权限、设备实例、工作区和会话。此接口不派工、不创建会话，也不修改看板。

默认只读 `DSH_HOME/state/company-roles/` 下的 roster.json、slots.pin 与 slots.sqlite。需要 companyResources v1 提供本机登记信息，并通过 workspaceRegistry 核对唯一归属。只列出匹配本机和版本、已 ready、未归档、仍在登记工作区中的会话。自动登记还需工作区回执和发布凭据。沿用旧版本登记时同时核验名册和数据库摘要。默认岗位 ID 来自项目与岗位名，切换会话不改变 ID。同名岗位以「项目 · 岗位」区分，名称唯一时只显示岗位。仅有目录或同名会话时不会自动绑定。

跨设备或独立部署时，可在 `DSH_HOME/state/dsh-position/sessions.json` 明确配置完整视图。文件格式与 GET 返回值相同。以下为虚构数据。

```json
{
  "schema": 1,
  "positions": [{
    "id": "product-review",
    "label": "产品复核",
    "primary": {"deviceId":"local","workspaceId":"w1","sessionId":"s1"},
    "tasks": [{
      "id": "T-42",
      "label": "核对移动端",
      "status": "running",
      "primary": {"deviceId":"desk","instance":"1234567890abcdef1234567890abcdef","workspaceId":"w2","sessionId":"s2"},
      "others": [{"deviceId":"local","workspaceId":"w3","sessionId":"s3"}]
    }]
  }]
}
```

- 显式配置优先，移除后恢复本机登记源。文件最大 1 MiB，最多 128 个岗位。POSIX 下 `dsh-position` 目录须为 0700，文件须为 0600，由当前账号独占。禁止符号链接和文件硬链接。Windows 由当前账号的 DSH_HOME 权限保护。
- 本机保留值为 `local`，省略 instance。远端使用串门的设备 ID 和当前连接的 32 位小写十六进制 instance。每台设备只能声明一个实例，每个会话在同一设备上只绑定一次。远端重连或迁移后需更新精确绑定。不要复用已分配给其他岗位的 ID。
- 可选的 positionTasks v1 服务可通过 `navigation(view)` 补充当前任务。插件会再次校验返回值。无法核验任务来源时，保留原视图。本机自动登记有岗位且未取得任何可信任务时，响应根字段为 `tasksLinked: false`，界面应提示尚未接入任务。显式配置可指定同样的字段，区分还没有任务来源与已经确认没有任务。任务状态只作显示，不会修改公司工作流。
- 无绑定源返回空列表。登记信息不可用时，有本机记忆则只列出本机目录并标注 unavailable，否则返回 503。

## 岗位记忆

`POST /plugins/dsh-position/memory` 要求 `Content-Type: application/json` 和 `x-dsh-position: memory`，可使用 DSH 桌面传输或同源 Web 请求。

| 用途 | 请求体 | 成功返回示例 |
| --- | --- | --- |
| 读取 | `{"id":"product-review"}` | `{"id":"product-review","revision":0,"text":""}` |
| 条件保存 | `{"id":"product-review","revision":0,"text":"移动端只显示设备图标"}` | `{"id":"product-review","revision":1,"text":"移动端只显示设备图标"}` |

只有当前绑定岗位可编辑。首次读取为版本 0，保存时携带已读版本。版本冲突返回 409，重新读取并核对后再保存。保存空文本可清空内容，版本继续递增。未知岗位返回 404。每条最多 4000 个 Unicode 字符，请求体最大 64 KiB。

内容由 owner 维护，以纯文本保存在本机私有的 `DSH_HOME/state/dsh-position/memory.sqlite` 内。记忆按稳定岗位 ID 隔离。变更设备、工作区和会话时保持相同 ID。改名或跨公司迁移需要显式保持或重新分配 ID，避免把旧记录交给新岗位。记忆不自动加入模型提示词、任务或会话。

### 离线与多设备

在已配对的完整设备上启用 dsh-settings-sync 的 positionMemory。两端使用同一私有仓库和相同的完整配对组。插件只同步岗位 ID、显示名和本人已保存的正文。数据库、设备、会话路由和聊天记录留在原机。首次同步前已存在的旧版无标签记忆需要再次保存才会纳入。

未绑定某岗位的设备可以从 `GET /plugins/dsh-position/sessions` 的 `cached` 看到已落地的非空岗位名，再以 `{"id":"product-review","cached":true}` 单独读取。仅限本机 owner。离线副本不授予开会话或写入的权限。移除绑定会保留本机记忆。要清空正文，请在已绑定设备保存空文本并确认其他设备已同步。

各端的 revision 是本机并发控制版本。跨端并发编辑同一条时，同步插件保留两边的内容并标记冲突。主机在上传前断线时，其他设备只能看到上次成功接收的内容。

### 验证

使用 Node 24 运行 `node --test`。18 项通过，覆盖名册、跨机路由、动态任务、空任务源、读取权限、离线目录、并发保存和清空。跨机同步需另外运行设置插件的岗位存储和双端 Git 测试。
