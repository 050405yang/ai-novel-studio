# 应用结构

Electron 主进程负责窗口、更新和本机服务的启动与退出。前端用 React 和 CodeMirror 显示书架、编辑器和资料。服务使用 Express，持久化数据保存在 SQLite。共享类型位于 shared 目录。

章节生成时会根据当前任务组装上下文。选入的正文、人物、设定、历史摘要和提示词可能随请求发往模型供应商。请先用合成样稿确认设置。保存和切章时先核对状态，出现冲突时保留草稿副本再继续。

[接口约定](development/api-contracts.md) · [数据模型](development/data-model.md) · [作者操作](author-workflow.md)
