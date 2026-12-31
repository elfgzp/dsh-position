# 岗位 · dsh-position

一人公司的岗位查询应用。通过 Cordis 提供 positions v1，无独立岗位库。执行岗位和复核岗位分别查询。

- `assignment(card)` 按原单返回 [project, role, owner]。负责人缺失时最后一项为 null。缺少项目或执行岗位返回 null。
- `await resolve(project, role)` 查询 companyRoles v1 的唯一复核候选并现场核验。岗位服务未加载、候选冲突或核验不通过时返回 null。结果仅供宿主复核，不能用作执行授权。

宿主按需加载原有 companyResources 与 companyRoles。仅使用个人任务筛选时可省略这两个服务。岗位名册、工作区、会话恢复和交接继续由原系统管理。这里不改模型、权限或提示词。

在独立 DSH 配置中加载此 bundle 后再加载 dsh-position-tasks。运行 `node --test` 检查岗位隔离与候选复核。停用时先移除依赖它的应用。
