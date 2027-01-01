# magpie-qwenwork-intl-pro

Magpie 的 **QwenWork 国际版（qwenwork.ai）** 全模型 Provider 插件：官方浏览器设备码授权 / PAT 登录，动态拉取 chat-modes-v2 模型目录，MaaS 直连对话与积分显示。

## 功能

- **登录方式**：官方浏览器设备码授权登录、Personal Access Token (PAT)、手动导入 Access / Refresh Token
- **模型目录**：实时拉取 chat-modes-v2 的命名模型与档位，当前账号下 10 个模型
- **对话**：MaaS 直连，支持 `openai/chat-completions` 与 `anthropic/messages` 两种格式
- **凭据维护**：登录凭据自动刷新，并发刷新只消费一次 refresh token；目录拉取失败时回退到上次成功缓存
- **积分 / 额度**：读取 account-context 与钱包信息并显示余额与套餐

## 安装

```powershell
magpie plugin add github:librarian-a/magpie-qwenwork-intl-pro
magpie plugin login qwenwork-intl-pro
```

安装后 Magpie 会自行管理插件的同步副本，无需在本地保留插件文件；更新用 `magpie plugin update`。

## 登录

`magpie plugin login qwenwork-intl-pro` 后按提示选择：

1. **浏览器授权登录**：打开 QwenWork 官方设备授权页，完成后自动回填凭据；
2. **Personal Access Token (PAT)**：在千问办公客户端「设置 → 个人访问令牌」创建后粘贴；
3. **导入 Access / Refresh Token**：直接粘贴国际站 Token。

登录凭据保存在 Magpie 自己的配置目录（`plugin-auth.json`），不会写入本仓库。

## 文件结构

| 文件 | 说明 |
| --- | --- |
| `index.mjs` | 插件入口：provider、auth、loader、usage、chat.headers |
| `lib.mjs` | 常量、请求头、PKCE、模型目录转换、Token 编解码等纯函数 |
| `icon.svg` | 插件图标 |
| `package.json` | 包信息与 `magpie` 元数据（名称、摘要、图标、engines） |
| `test/plugin.test.mjs` | 单元测试（11 项） |

## 开发

```powershell
node --check index.mjs
node --check lib.mjs
node --test test/*.test.mjs
```

## 许可证

[MIT](./LICENSE)
