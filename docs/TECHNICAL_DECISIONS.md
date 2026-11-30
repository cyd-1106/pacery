# 技术决策

| 决策 | 依据 |
|---|---|
| Tauri 2、React 严格 TypeScript、Vite | 验证系统 WebView 与 Rust 的组合。Node 负责开发与构建，应用在本地原生进程运行。 |
| rusqlite bundled SQLite、单连接、WAL | 一个连接即可串行化两个窗口的写入，事务提供批量操作和撤销一致性。内建 SQLite 版本减小平台差异。 |
| SQLite 记录真实位置，React 投影视图 | Rust 返回排序后数据与差量。Today、Upcoming 等是快速本地查询，切换视图不产生 IPC。 |
| Completion timestamp、整数 rank、有序检查项 | 完成时间戳同时表达状态和 Logbook 时间。整数顺序键减少普通移动的写放大。检查项作为任务内数组，编辑操作总是整组提交。 |
| 后端以差量同步，前端乐观队列 | 选择、编辑输入、拖拽与动画运行在 WebView。事务失败可去掉对应预测并重放其余待确认操作。 |
| Motion + dnd-kit MouseSensor | 支持鼠标和触控板的阈值、预览、取消和自动滚动。应用只定制任务批次和命中规则。 |
| TanStack Virtual 在超过 300 个可见任务时启用 | 普通列表在首轮 895 行时展开延迟明显，8,943 行时出现秒级延迟。小列表继续保持完整行布局动画，大列表仅为视口与固定的交互行渲染 DOM。 |
| Radix ContextMenu 按需使用 | 在列表层共用一个菜单，提供键盘导航、焦点返回和点击外部关闭。编辑字段使用 WebKit 系统文本菜单。 |
| 原生标题栏及菜单，macOS 叠加系统窗口控制 | 交通灯、最小化、窗口移动和尺寸保存交由 Tauri。侧边栏与主标题区延伸到原生窗口控制下。 |
| macOS 使用 ⌃⇧Space | 原定 ⌃⌥Space 在测试机与系统输入源快捷键重合。Windows 默认仍为 Ctrl+Alt+Space。 |
| Quick Entry 预建隐藏窗口 | 预热独立 WebView，避免每次唤出重建。Tauri 提供置顶和 Workspace 能力，macOS 补充 AppKit 激活恢复。 |
| 本地字体、主题变量、轻量图标 | 系统无衬线加 Georgia，实际浅色与深色 token，资源随应用打包。Margin 使用独立品牌和配色。 |
| 诊断功能通过 Cargo feature 构建 | 临时数据、测量窗口和双窗口脚本与桌面应用分发构建隔离。 |

主要依赖解析版本为 Tauri Rust 2.12.7、Tauri JS API 2.12.5、React 19.3.1、Vite 8.4.0、TypeScript 6.0.3、Motion 14.14.0、dnd-kit 6.3.1、Zustand 5.1.0、rusqlite 0.40.2。具体版本以 npm 和 Cargo 锁文件为准。

参考实现接口见 [Tauri 全局快捷键](https://v2.tauri.app/plugin/global-shortcut/)、[窗口状态](https://v2.tauri.app/plugin/window-state/) 和 [WebviewWindowBuilder](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html)。
