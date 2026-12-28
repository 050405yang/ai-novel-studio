# 参与开发

先读 [本地开发](docs/development/local-development.md) 和 [安全说明](SECURITY.md)。请用合成数据说明问题、预期结果及复现步骤，使用新分支，提交遵循 Conventional Commits。

请仅提交你有权以 [MIT](LICENSE) 许可的修改。第三方资源要标明来源、版本与许可，并保留必要声明。请自行检查暂存差异，排除稿件、截图原件、本机配置、凭据、缓存、数据库、安装包和运行日志。改动行为时增加相应回归测试。

```sh
pnpm typecheck
pnpm lint
pnpm test
node scripts/verify-docs.mjs
node scripts/check-docs.mjs
```

提交拉取请求后检查 CI 和 CodeQL。请勿在公共工作流中使用个人凭据或调用付费模型。
