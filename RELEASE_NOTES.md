# v0.9.7 · Windows 重启竞态修复

- 修复 Windows 2.40+ 切号首次重启时旧 Antigravity 进程尚未退出，导致启动凭据写入被误判失败的问题。新进程会等待旧进程退出后再消费一次性切号请求，并保留超时回滚保护。
- 独立版在线更新包继续不含 Obsidian Prism、统一启动器或守护任务。

---

# v0.9.6 · Windows 独立版

- 适配 Antigravity 2.40.0 的 Classic 和 Unified 账号。导入时核对当前身份，切号时等待旧进程退出，在新进程启动时写入并回读对应的登录状态。只有宿主确认目标账号后才显示成功。
- 修复卸载后重新运行 `install.bat` 或 `node cli.js install` 仍缺少账号入口的问题。自动更新继续保留模块开关。
- 独立安装，无需 Obsidian Prism。保留 Context Viewer 的账号管理、额度和用量看板，包内不含 Prism 插件、统一启动器或守护任务。

---

## v0.9.5 · Prism 账号切换与额度显示

- 修复 Windows 上切号重启后仍停留在原账号的问题。Prism 在旧进程退出后写入目标登录凭据，使用 Windows 自带的 PowerShell 读写凭据，并在重启后核对 Antigravity 实际登录的账号。
- 账号卡片按模型池显示彩色剩余额度条。`5h` 和 `7d` 按顺序排列，并显示百分比和可用的重置时间。未提供周期的窗口显示「当前限额」，未知额度用文字提示。

在 Windows 的 Antigravity 2.37.0 上，通过宿主账号核验了两轮往返切号，并检查了账号面板的额度条。已安装 Obsidian Prism 的用户可解压对应平台的发布包，在解压目录运行 `node cli.js check` 和 `node cli.js install --disk-only`，再通过 Prism 配置的快捷方式重开 Antigravity。

This release fixes Windows account switching across restarts and confirms the active account with Antigravity before reporting success. Account cards now show color-coded remaining quota, with 5h before 7d and reset times where available. A window without a known period is labeled “Current limit.”

---

## v0.9.4 · Prism 账号管理

这是 Prism 集成 fork 的首个版本。已在 Windows 上用 Antigravity 2.37.0 和 Obsidian Prism 1.0.9-beta.2 验证。

- 顶栏「账号切换」打开沿用 Prism 配色、字体和圆角的账号面板。可以查看已登记账号、手动切号和编辑自动切号规则。
- Prism 负责显示上下文和用量。Context Viewer 在 Prism 模式下暂停重复采集，按需检查自动切号所需的额度。
- 切号重启后核验当前登录账号，再显示成功或回滚结果。启动时预先使用账号布局，避免 Prism 挂载前短暂显示默认看板。
- GitHub 入口、问题反馈和更新源指向本 fork。

安装 Obsidian Prism 后，解压对应平台的发布包，在解压目录运行 `node cli.js check` 和 `node cli.js install --disk-only`。通过 Prism 配置的快捷方式重开 Antigravity。

This is the first release of the Prism integration fork. It adds a Prism-themed account panel, preserves Context Viewer’s account switching and rules, reports the verified result after restart, and suppresses the default dashboard while Prism attaches. Obsidian Prism is installed separately. Verified on Windows with Antigravity 2.37.0 and Obsidian Prism 1.0.9-beta.2.

Sources and credits are available in [Contributors](CONTRIBUTORS.md) and [Third-party notices](THIRD_PARTY_NOTICES.md).

---

## 上游 v0.9.3 记录

[English](#english)

### 原生设置与界面交互

- 插件设置以同级独立页接入 Antigravity 2.35.1 原生设置侧栏. 支持单击直达. 页签往返切换恢复与键盘操作.
- 统一原生设置页与面板内的下拉菜单和候选账号滑动开关视觉. 修复深色主题下原生下拉菜单白底白字与卡片裁切问题.
- 修复 Windows 桌面端标题栏空白区无法拖动窗口的问题. 补齐顶栏额度圆环左右键分工与输入框底栏隐藏规则.
- 客户端语言切换的重启确认升级为顶层原生弹窗. 解决设置弹窗打开时确认控件不可操作的问题.

### 多账号与体验改进

- 多账号自动切号监控项收敛为 Gemini 与 Claude / GPT 的 5 小时和周额度四项并按池分组.
- 持久化自动切号成功提示的消费记录. 修复历史切号提示在重启后重复弹出的问题.
- 移出自绘模型选择器并复用 Antigravity 原生模型菜单. 新增下一句预测建议. 默认关闭并可在设置中按需开启.
- 同步主分支代码与安装产物到 0.9.3. 修复直接从默认分支安装时的版本错配问题.

感谢 [@Evander-8](https://github.com/Evander-8). [@zhao33079-zhao](https://github.com/zhao33079-zhao). [@IpiggyI](https://github.com/IpiggyI) 和 [@jzPPP3333](https://github.com/jzPPP3333). 贡献来源和采纳范围见 [Contributors](https://github.com/elviscjn-cjn/antigravity-context-viewer/blob/v0.9.3/CONTRIBUTORS.md).

Antigravity 界面汉化基于 Antigravity-Chinese-Localization，感谢 aabbWei 与 antigravity-cn-community 贡献者。

## English

- Integrated Context Meter as a peer page in Antigravity 2.35.1 native Settings with single-click navigation, tab switch recovery and keyboard support.
- Unified custom dropdown menus and candidate toggle switches across native Settings and the panel, fixing white-background native select popups and card clipping in dark mode.
- Fixed Windows titlebar drag regions when the title menu bar is present, and upgraded the language-switch restart prompt to a top-layer native dialog.
- Scoped auto-switch targets to Gemini and Claude / GPT 5-hour and weekly quotas, persisted consumed switch notice IDs across cold restarts, removed the custom model picker in favor of the native menu, and added opt-in next-prompt suggestions.
- Synced the default branch with 0.9.3 so repository-based installations match the latest release.
