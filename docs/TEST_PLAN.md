# 测试与验收

## 自动化及原生构建

- Tauri Dev 冒烟测试通过。Vite 返回 Margin 页面，临时数据库完成版本 1 迁移，并持久化两个项目和十四条示例任务。
- 15 个 Vitest 与 React Testing Library 用例通过，覆盖选择锚点、范围和非连续选择、平台快捷键、文本快捷键隔离、组合输入保护、重新展开、切换编辑和命令合并。Zustand 测试覆盖乐观更新、失败回滚和跨窗口版本乱序。
- 8 个 Cargo 用例通过，使用 rusqlite 真实数据库，验证迁移、CRUD、查询、批次移动、间隔重排、事务回滚、历史和重新打开数据库。
- `scripts/acceptance.py` 在真实 Tauri WKWebView 中分发 DOM 鼠标与键盘事件，使用临时资料目录。拖拽由相同的 dnd-kit 入口消费事件，SQLite 持久化和 Quick Entry 使用真实 IPC。与 macOS 实机输入分开记录。
- macOS Release 包通过 `codesign --verify --deep --strict`。Windows x64 通过 `cargo xwin check --target x86_64-pc-windows-msvc`，Windows WebView2 的运行、原生快捷键和安装包仍需实机验收。

## 场景记录

每个场景可以单独按下表复现。标注「WKWebView」的场景由脚本在真实桌面应用中执行。「实机」指通过 macOS 原生应用界面操作。

| ID | 状态 | 操作与证据 |
|---|---|---|
| TVS-01 | PASS | 在 Today 连续按新建键、填写标题并 Enter，共 20 次。在最后一条加两行备注。WKWebView 验证数据库记录。 |
| TVS-02 | PASS | 轮流双击第一至第三条、快速切换并 Escape。WKWebView 四轮通过，重新打开同一任务的回归测试验证标题重新获焦且草稿清理。 |
| TVS-03 | PASS | 用方向键、Enter、Escape、全选键和新建键操作。WKWebView 校验文本选择与文本撤销未被拦截，实机确认方向键、展开和新建。 |
| TVS-04 | PASS | 先单击第一条，再 Shift 点第三条，随后用 Cmd/Ctrl 切换其他条目。实机验证 Shift 扩展，WKWebView 验证非连续选择和锚点。 |
| TVS-05 | PASS | 把第一条拖到第三条下半部。WKWebView 校验持久化排序与第三条之前的相对次序。 |
| TVS-06 | PASS | 在 Today 选择前两条并拖到 Field Notes。实机打开项目确认两条任务相邻且顺序正确，随后撤销。WKWebView 也覆盖大列表的两任务跨组移动。 |
| TVS-07 | PASS | 拖住第一条靠近滚动区底缘。WKWebView 在 100 和 1,000 条数据中均观察到滚动后可取消。 |
| TVS-08 | PASS | 拖动中按 Escape。WKWebView 校验预览清除，数据库版本和原顺序保持。 |
| TVS-09 | PASS | 批量完成两条任务，沿 Undo、Redo、Undo 顺序操作。WKWebView 检查 SQLite 状态，实机确认跨组动作能撤销。 |
| TVS-10 | PASS | 2026-11-28 用户确认中文输入法不会误提交任务。输入法事件模拟也已通过。复测时在标题输入拼音，确认候选后检查编辑器仍展开，再明确提交任务。 |
| TVS-11 | PASS | 2026-11-28 用户确认可在其他应用中使用 Quick Entry。全局快捷键注册、独立窗口获焦和主窗隐藏时录入也已通过。回归时从另一应用按 ⌃⇧Space，并连续触发两次检查窗口是否复用。 |
| TVS-12 | PASS | 2026-11-28 用户确认跨应用使用 Quick Entry 时，编辑 Notes 后关闭窗口也能恢复原应用的原输入控件焦点。回归时分别从标题和 Notes 编辑后保存或取消，并直接在原控件继续打字。 |
| TVS-13 | PASS | 创建 20 条测试记录后结束进程，用同一 SQLite 文件启动新进程。脚本复核数量与备注，Cargo 额外验证日期、检查项和完成状态。 |
| TVS-14 | PASS | 1,000 条数据上运行真实 WKWebView 验收及 Release 性能测试。覆盖选择、编辑、拖拽、取消和双窗更新。 |
| TVS-15 | PASS | 10,000 条数据上运行 Release 启动、选择、编辑、滚动及写入基准，详见性能报告。 |
| TVS-16 | PASS | WKWebView 应用内切换 Dark、Light 并恢复 Follow system。计算后的 color-scheme 与选择一致。 |
| TVS-17 | PARTIAL | 默认大小的可用布局、标题栏和交通灯已通过实机观察。缩至 760×540、扩大、移动窗口、退出并复查恢复尺寸与坐标仍需完整执行。 |
| TVS-18 | NOT_TESTED | 系统设置 → 辅助功能 → 显示 → 减少动态效果。打开后重复展开、完成和拖拽，对照选择及落点仍可见。完成后恢复原设置。 |
| TVS-19 | NOT_TESTED | macOS Accessibility 树可看到 Grid、选中行、标签与输入焦点。需在 VoiceOver 下完成导航、选中、编辑、完成与 Quick Entry，确认读序与提示。 |
| TVS-20 | PASS | 诊断 SQLite 触发器拒绝指定标题，观察乐观更新回滚和错误。使用 Edit draft 修改标题后保存。Cargo 另触发批次第二次写入失败，验证全批回滚。 |
| TVS-21 | PASS | 工具栏打开原生 Quick Entry 并实机保存，Inbox 计数更新。WKWebView 隐藏主窗后在独立窗口保存，重新显示主窗观察新增行。 |
| TVS-22 | NOT_TESTED | 在两个 Spaces 与一个全屏第三方应用中唤出。检查 Quick Entry 所在 Space、置顶、键盘焦点和关闭后的返回路径。 |

执行记录包含 Release 脚本、实机观察和表中标明的用户确认。跨 Spaces、全屏和 Windows 实机运行仍待验收。
