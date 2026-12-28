# 来源与许可

## 原项目

本项目由 [050405yang](https://github.com/050405yang) 个人二次开发，保留 [AI-Novel-Studio](https://github.com/507513730/ai-novel-studio) 的版权声明、图标和应用实现。基线为 [21f27d1f2f2c9e4dfeab1671ba038c1b5ec8419e](https://github.com/507513730/ai-novel-studio/tree/21f27d1f2f2c9e4dfeab1671ba038c1b5ec8419e)。[原许可证](https://github.com/507513730/ai-novel-studio/blob/21f27d1f2f2c9e4dfeab1671ba038c1b5ec8419e/LICENSE) 与本仓 [LICENSE](LICENSE) 一致。感谢原作者及所有贡献者。

## 移植与设计参考

[NOTICE](NOTICE) 列出了从 DSH 写作台 `dsh-novel-suite` v0.9.0 移植的一致性分析、时间线、伏笔和素材处理等模块，附有 MIT 许可文本。移植时按该插件的 `package.json` 记录为 MIT，当时未见单独的许可证文件。现有记录无法确认具体权利人，故保留插件名和版本署名。未随仓提供原插件、账号配置或用户书稿。

平台写作建议、上下文预算和改稿流程等模块的源码注释标出了设计参考。AI-Novel-Writing-Assistant 和 Pagekin 等项目各有自己的许可，本仓仅参考方法和结构。方案市场在线读取上游索引。第三方方案、文章与用户导入的材料各自受对应授权约束。

内置写作技法参考 DSH 的 «novel-suite-craft» 和 [chinese-novelist-skill](https://github.com/PenglongHuang/chinese-novelist-skill/tree/2d37dee8d548c1ccc34e16eed3aa26ffe531e5ef)（Copyright (c) 2026 PenglongHuang，[MIT 许可](licenses/chinese-novelist-skill-MIT.txt)）。其他设计参考包括 [oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode) 与 [dialogue-attribution](https://github.com/rubenwalther/dialogue-attribution)。

## 随附字体

下列文件位于 `client/src/assets/fonts/`，来自 Fontsource 5.3.0，按 SIL Open Font License 1.1 分发。许可文件列出了原字体声明。打包配置会带上 `licenses/` 目录。

| 文件 | 字体包 | 许可 |
| --- | --- | --- |
| `lxgw-wenkai-500.woff2` | [@fontsource/lxgw-wenkai](https://www.npmjs.com/package/@fontsource/lxgw-wenkai/v/5.3.0) | [LXGW 与 Klee](licenses/lxgw-wenkai-OFL.txt) |
| `noto-sans-sc-400.woff2` | [@fontsource/noto-sans-sc](https://www.npmjs.com/package/@fontsource/noto-sans-sc/v/5.3.0) | [Noto Sans SC](licenses/noto-sans-sc-OFL.txt) |
| `noto-serif-sc-400.woff2` | [@fontsource/noto-serif-sc](https://www.npmjs.com/package/@fontsource/noto-serif-sc/v/5.3.0) | [Noto Serif SC](licenses/noto-serif-sc-OFL.txt) |

## 依赖及再分发

安装时按 [锁文件](pnpm-lock.yaml) 获取依赖，各包沿用自己的许可证。再分发二进制文件前，按平台复核实际随包组件，保留 Electron、Chromium、字体和其他第三方的声明与许可。开发工具也有独立条款，例如 Windows 版 sharp 的预构建组件涉及 Apache-2.0 和 LGPL-3.0-or-later。请按实际分发内容履行义务。
