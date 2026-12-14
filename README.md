# DSH 系统通知

任务完成、执行出错、等待确认或向你提问时，弹一条 Windows 系统通知并显示回复正文，风格类似 Codex 的完成通知。插件版本 `1.2.2`。

> 仅支持 **Windows**：依赖 Windows 通知（WinRT Toast）与 PowerShell。点击通知会把 DSH 窗口带到前台；受 DSH 深链限制，暂不能直接跳到具体会话。

## 会通知什么

- **任务完成**：任意普通会话的 `turn/end` 原因为 `completed`；通知正文显示这条回复的文字（合并空白、截断到约 280 字，取不到时回退成「任务已完成」）。
- **任务出错**：`turn/end` 原因为 `error`，或达到输出上限 `max-tokens`。
- **等待确认**：Host 收到 `approval/request`，例如某条命令等待你点允许。
- **等待你回答**：Host 收到 `user-questions/request`，即模型用 `ask_user_question` 向你提问时（与审批策略无关，`danger-full-access` 下也会触发）。
- **授权类提示**：如「允许操控系统键盘/鼠标」这类授权提问，也会通知，且**不受前台开关影响**（始终提醒）。

子代理会话不会单独弹通知，避免一个主任务产生一串噪音。

## 前台通知开关

打开 **设置 → 通用设置 → 通知**，可以找到：

- **DSH 在前台时也通知**
- **系统通知权限**
- **发送测试通知**

开关默认开启。具体行为：

- **开启**：即使你正看着当前会话，任务完成或等待确认时也通知。
- **关闭**：只有当 DSH 页面可见、窗口聚焦且正看着该会话时才不通知；DSH 在后台、最小化、或当前看的是另一个会话时，仍然通知。

设置保存在浏览器 `localStorage`，不需要重启就能改。

## 工作方式

通知由 Host 端触发，不依赖聊天页面猜测任务状态：

1. Host 监听 `session/event` 的 `turn/end`，以及 `approval/request` 与 `user-questions/request`。
2. Host 通过 `toast.ps1` 调用 Windows Toast，并使用 DeepSeek Harness 的 AppUserModelID：`electron.app.DeepSeek Harness`。
3. 浏览器端只负责上报 presence：页面是否可见、窗口是否聚焦、当前主视图的会话 ID，以及上面的开关值；默认每 15 秒心跳一次。
4. 手动测试优先走 `POST /dsh-notify/api/toast`；Host 路由不可用时，才回退到浏览器 Notification API。

Host 路由要求同源请求和普通 DSH 连接信任检查，并额外要求 `x-dsh-notify: 1` 请求头。

## 手动测试

1. 打开 **设置 → 通用设置 → 通知**。
2. 点击 **发送测试通知**。
3. 成功时会显示 `测试通知已发送（Windows）` 或 `（Web）`。

开发调试时也可以在页面控制台执行：

```js
__dshNotifyDemo('测试通知')
```

Windows 已接受投递不等于一定看见横幅：专注助手、勿扰模式或单应用通知关闭仍可能把它静默掉。可查看事件日志 `Microsoft-Windows-PushNotification-Platform/Operational` 中的事件 `3153` 确认投递。

## 生效与限制

- 修改 Host 代码后必须重启 DeepSeek Harness；已经在运行的进程不会热加载插件。
- 通知只在 DSH 运行且 Host 连接正常时产生，不会补发离线期间的通知。
- PowerShell Toast 点击后只能聚焦窗口，不能精确跳转到某个会话。
- 插件不发起模型请求，不注册工具，也不写会话事件。
- 要停用通知，在插件页关闭 `dsh-codex-notify`，或移除 profile 中的对应 bundle。

## 许可证

MIT，见 [LICENSE](LICENSE)。
