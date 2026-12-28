# 公开版本的维护决定

个人版以独立的源码快照公开，保留上游 MIT 声明。字体按原包的 OFL 分发。样例、日志、工作记录和本地调试脚本不进入公开仓库。方案市场按原设计读取上游 GitHub 仓库，软件更新地址指向个人项目。

本地设计采用单次遍历计算引语长度，用 [trim](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/trim) 处理首尾空白，保留原文偏移。依据 [express-rate-limit 配置](https://express-rate-limit.mintlify.app/reference/configuration)，导出和预览分别计数，避免互相占用额度。自动化脚本只向回环服务请求数据并禁止重定向，参考 [CodeQL 代码拼接说明](https://codeql.github.com/codeql-query-help/javascript/js-bad-code-sanitization/)。

热点采集使用固定分支和来源白名单。依赖修订依据 GitHub 安全公告 [semver](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)、[qs](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw)、[ip-address](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5) 和 [minimatch](https://github.com/advisories/GHSA-c859-jr93-m5j4)。保留未涉及这些公告的旧版主线，使用 Node.js 24 验证当前构建。

相关依据见 [来源说明](../THIRD_PARTY.md)、[上游修订](https://github.com/507513730/ai-novel-studio/tree/21f27d1f2f2c9e4dfeab1671ba038c1b5ec8419e) 与 [GitHub CodeQL 版本说明](https://github.blog/changelog/2025-10-28-upcoming-deprecation-of-codeql-action-v3/)。
