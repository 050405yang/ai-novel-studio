# AI 小说创作工作台 · 个人二次开发版

> [!WARNING]
> **本项目为个人二次开发，仍在修改阶段，请谨慎下载。**
> 当前公开 v1.1.4 候选源码，尚未发布本分支的安装包。请先备份作品，用独立的系统账户和虚构样稿试用。直接运行可能打开或升级原版的本地数据。

本仓库由 [050405yang](https://github.com/050405yang) 个人维护，基于 [507513730/ai-novel-studio](https://github.com/507513730/ai-novel-studio) 的 [`21f27d1`](https://github.com/507513730/ai-novel-studio/tree/21f27d1f2f2c9e4dfeab1671ba038c1b5ec8419e) 修改，与上游独立维护。原作者及贡献者保留其版权。应用代码沿用 [MIT](LICENSE)，移植来源及字体许可详见 [NOTICE](NOTICE) 和 [第三方说明](THIRD_PARTY.md)。

[English](README.en.md) · [使用指南](docs/README.md) · [CodeQL](https://github.com/050405yang/ai-novel-studio/actions/workflows/codeql.yml) · [反馈问题](https://github.com/050405yang/ai-novel-studio/issues)

## 可以用它做什么

这是面向长篇创作的桌面应用。你可以先写一章，再让工具帮你检查人名、时间线和伏笔。模型功能需要自行配置供应商。

| 想做的事 | 从这里开始 |
| --- | --- |
| 制定每天的字数目标 | 打开一本书的统计页。目标按书设置，默认关闭 |
| 整理写过的情节 | 从正文提取人物和设定，逐条核对后再采纳 |
| 检查草稿与版本 | 在章节页查看保存状态，发生冲突时先保留副本 |
| 带走作品 | 导出前核对章节和顺序，导出后打开文件抽查正文 |

[按作者流程试用](docs/author-workflow.md) · [备份与恢复](docs/user/backup-restore.md) · [版本变更](docs/CHANGELOG.md)

## 从源码启动

准备 Node.js 24 和 pnpm 10.34.5。建议在单独的测试账户内运行。先阅读 [本地开发说明](docs/development/local-development.md)。

```sh
git clone https://github.com/050405yang/ai-novel-studio.git
cd ai-novel-studio
pnpm install --frozen-lockfile
pnpm dev
```

## 稿件与隐私

- 使用模型时，提示词、选中的正文和相关上下文可能发送给所配置的供应商。请先了解对方的数据留存方式和计费规则。
- 模型凭证导入会读取本机所选配置。方案市场使用上游 GitHub 目录，联网查询和更新检查也可能访问外部服务。请先核对来源和授权。
- 备份、导出文件和截图可能包含作品或个人信息。反馈时请用虚构样稿，去掉密钥、正文、数据库和完整日志。安全问题请走[私密报告渠道](SECURITY.md)。

## 参与开发

`pnpm typecheck`、`pnpm lint` 和 `pnpm test` 用于代码检查。提交前请阅读[贡献说明](CONTRIBUTING.md)。GitHub Actions 的扫描结果仅覆盖对应提交和工具支持的检查范围。
