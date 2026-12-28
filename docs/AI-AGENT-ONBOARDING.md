# 协作指南

当前版本：v1.1.5 候选源码。应用使用 Electron、React 和 TypeScript，本地服务使用 Express 和 SQLite。

先读 [开发说明](development/local-development.md)、[作者流程](author-workflow.md) 与 [贡献规则](../CONTRIBUTING.md)。使用 `pnpm install --frozen-lockfile` 安装，使用 `pnpm test` 运行回归。浏览器与桌面走查必须隔离用户目录和网络服务。开发中的写作数据不可进入仓库和持续集成日志。

源码位于 `client/src`、`server/src`、`electron` 与 `shared`。变更数据和接口时同步维护测试与迁移。用 [发布清单](operations/release-checklist.md) 核查候选。
