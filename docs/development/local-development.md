# 本地开发

使用 Node.js 24、Git 和 pnpm 10.34.5。Windows 上请准备一个独立的系统测试账户，避免与已有安装共享用户数据。首次执行前查看 `.npmrc` 的 Electron 镜像配置、依赖和安装脚本。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

只检查源码时无需配置模型。桌面开发模式可能读取已有的应用数据，请先备份。测试请用临时数据库和回环地址上的模拟服务。导入凭证、校准脚本、真实模型走查可能读取本机配置或产生费用。开发验证步骤见 [贡献说明](../../CONTRIBUTING.md)。

可选脚本不属于上述启动步骤。图标生成需要显式提供 `ICON_GENERATOR_API_KEY`，会请求 OpenCode Go。真实模型走查要求同时指定 `LIVE_API_KEY` 和已核实的 HTTPS 服务地址 `LIVE_BASE_URL`。这些脚本会消耗额度。请保护日志、截图和临时用户目录，禁止把它们提交到 Git。
