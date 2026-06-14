# Kiro API Proxy

将 Kiro 的 AI 调用路由到你自己的 API 端点（兼容 Anthropic / OpenAI / Gemini）。

## 功能

- **自定义 API**：侧边栏配置 API Key、类型、Base URL
- **多协议路由**：支持 Anthropic、OpenAI Chat Completions、Gemini
- **自定义模型**：手动添加模型 ID，保存后立即在 Kiro 下拉可用
- **模型列表**：自动从 API 端点 `/v1/models` 获取模型
- **模型去重**：自定义模型与 API 模型重名时，API 返回的优先
- **一键开关**：关闭后所有流量透传回 Kiro 官方服务

## 使用

1. 安装插件并重载窗口
2. 打开侧边栏 **Kiro API Proxy → 模型配置**
3. 配置 API 信息（类型、Key、Base URL）→ 点「测试连接」
4. 自定义模型区域输入模型 ID → 点 `+` 添加
5. 重载窗口 → Kiro 下拉即可选择配置的模型
