# Pacery 系统架构

## 当前实现

Tauri 2 承载原生窗口与菜单，React、TypeScript 和 Vite 构成主窗口，Rust 负责 SQLite 业务写入。本地数据与视图无需网络。依赖解析版本以 `yarn.lock` 和 `src-tauri/Cargo.lock` 为准。前端由 `main.tsx` 按窗口标签加载主窗口或 Quick Entry。`workspace/` 放主窗口装配、页面、数据协调与视图投影，业务组件和模型按职责放入 `features/`，本地化、主题和通用控件在 `shared/`。

| 入口 | 职责 |
|---|---|
| [Workspace.tsx](../src/workspace/Workspace.tsx) | 装配主窗口，管理跨视图草稿、选区、焦点、导航和对话框路由。 |
| [dateViews.ts](../src/features/scheduling/dateViews.ts) | 从本地日、可用性和保存的日期推导 Today、Upcoming、Anytime、Someday 与日志分组。 |
| [workspaceProjection.ts](../src/workspace/workspaceProjection.ts)、[catalog.ts](../src/features/tags/catalog.ts) | 按当前视图、日期和标签条件形成任务分组与可见 ID 顺序，供渲染和列表选择使用。 |
| [selection.ts](../src/features/tasks/selection.ts)、[Checklist.tsx](../src/features/tasks/Checklist.tsx) | 列表锚点与选区、检查项编辑及独立撤销。 |
| [lib.rs](../src-tauri/src/lib.rs)、[inbox.rs](../src-tauri/src/inbox.rs) | 注册 Tauri 命令。把储存操作交给阻塞线程池，串行访问连接。 |
| [desktop.rs](../src-tauri/src/desktop.rs)、[macos_quick_entry.m](../src-tauri/src/macos_quick_entry.m) | 管理 macOS 菜单、当前窗口的内容缩放、主窗框架恢复和启动故障提示。 |
| [appearance.tsx](../src/shared/styles/appearance.tsx)、[locale.ts](../src/shared/i18n/locale.ts) | 从设置面板更新外观模式、色彩主题和界面语言。主窗口与 Quick Entry 通过 WebView 本地存储和跨窗口事件同步，日期沿用系统地区格式。 |
| [persistence.rs](../src-tauri/src/persistence.rs) | 随应用构建的 SQLite、WAL、外键、事务迁移及库标识与版本检查。 |
| [areas.rs](../src-tauri/src/areas.rs) | 供旧备份恢复读取历史领域记录。 |
| [projects.rs](../src-tauri/src/projects.rs) | Project 创建、编辑及侧栏排序。 |
| [archive.rs](../src-tauri/src/archive.rs) | 归档范围预览、确认时复核、容器归档和恢复。 |
| [project_lifecycle.rs](../src-tauri/src/project_lifecycle.rs) | 项目结束范围、批量状态写入和 Logbook 投影。 |
| [headings.rs](../src-tauri/src/headings.rs) | 项目 Heading 的创建、改名、排序与删除范围读取。 |
| [schedule.rs](../src-tauri/src/schedule.rs) | 校验任务与项目的本地日历日期，并比对客户端读取的原日期后提交更新。 |
| [task_move.rs](../src-tauri/src/task_move.rs) | 批量移动的来源校验、目标校验与顺序分配。 |
| [tags.rs](../src-tauri/src/tags.rs) | 标签名规范化、任务和项目关联、标签变更回放。 |
| [quick_entry.rs](../src-tauri/src/quick_entry.rs)、[macos_quick_entry.m](../src-tauri/src/macos_quick_entry.m) | 管理 macOS 单例录入窗口、全局快捷键的独占注册和 AppKit 回焦。 |
| [search.rs](../src-tauri/src/search.rs) | Quick Find 从当前库读取候选，按名称相关度排序并返回稳定 ID、现有位置和首批结果。 |
| [task_history.rs](../src-tauri/src/task_history.rs) | 保存变更前后状态，在事务中撤销或重做。 |
| [export.rs](../src-tauri/src/export.rs) | 打开原生保存面板，读取任务快照并写出版本化 JSON。 |
| [backup.rs](../src-tauri/src/backup.rs) | 创建 SQLite 一致快照，校验并暂存预览数据，按表恢复记录。 |

### 写入与恢复

- 旧 Pacery 工作区升级前，在写入保留锁下用另一只读连接制作 SQLite 一致副本，包含已提交到 WAL 的记录。升级前副本 `pacery.v<旧版本>.sqlite3` 位于资料库目录，封存为单文件后同步到磁盘。副本发布失败会终止升级。迁移事务失败会回滚主库的表结构、内容和版本号。

- 捕获由请求 UUID 去重，写失败保留草稿。单行和批量状态操作共用 `change_tasks`，按稳定 ID 去重，以 `BEGIN IMMEDIATE` 提交。任一条失败则整批回滚。
- 任务状态区分待办、完成和取消。结束时间及移入废纸篓时间用 UTC。软删除保留原记录和顺序。永久删除前校验已确认的 ID 及移入废纸篓时间。保留不含任务内容的 ID 防止迟到的捕获重试重新创建已清除任务。
- 业务历史保留最近 100 条可逆操作，应用重启后清空。重放恢复 ID、顺序与时间戳，数据库提交后才移动历史游标并返回界面快照。最近一次相同版本和方向的重试可读回已提交结果。永久删除清除受影响的历史。Checklist 按有序数组存储，单独记历史，撤销捕获时保留它供重做。
- SQLite 版本 8 增加有序 Area 和可空任务外键 `area_id`。旧任务迁移后归于 Inbox。Area 页面只投影该领域的待办任务。任务撤销和重做保留 Area 归属。恢复时原 Area 已归档或移除的待办回到 Inbox。
- SQLite 版本 9 增加可独立存在的 Project 和任务的 `project_id`。数据库约束确保任务只归入 Inbox、直接 Area 或直接 Project 之一。跨 Area 移动项目在单事务中更新该项目记录并排到目标列表末尾，子任务通过稳定 Project ID 保留归属。
- SQLite 版本 10 增加项目 `paused`。Area 归档只写自身标记，项目和任务的工作视图继承可见性。恢复时原容器顺序、任务归属及项目自身的归档和暂缓状态仍可读。Area 归档命令在同一写事务重算预览范围并比较 ID，范围变化时返回新预览。
- SQLite 版本 11 增加项目 `status` 和 `ended_at`，结束状态与暂缓、归档字段独立。写事务复核待办任务 ID 和标题，项目与同批任务共用 UTC 结束时间。一次撤销或重做共同恢复项目和受影响任务的状态及时间。
- SQLite 版本 12 增加有序 Heading 和任务的可空 `heading_id`。外键与触发器约束 Heading 和任务属于同一个 Project。删除命令在写事务中复核受影响的任务 ID，清除分组关联。Undo 先重建 Heading，再还原任务关联。
- SQLite 版本 13 为任务增加可空的 `position`。未显式排序的任务以行号保留原顺序。移动命令按 ID 去重，在同一写事务校验来源与目标，将任务按提交顺序排到目标末尾，并在一条历史记录里保存原归属和位置。
- SQLite 版本 14 为任务和项目新增独立可空的 `start_date`、`deadline` 和 `tonight_date`。旧记录的日期为空。三个字段都是经过校验的本地日历日。`set_schedule` 在写事务内比对原日期，重复保存直接返回成功，过期编辑返回当前日期。排程、批量改开始日和项目暂缓使用同一业务历史。暂缓项目只清除项目自身的开始日和今晚日期，并在提交前复核将清除的字段。
- SQLite 版本 15 保存独立任务归属、任务暂缓状态和按本地日保存的 Today 顺序。项目和任务的日计划顺序记录在 `today_order`，不写容器排序。Today 与 Anytime 的独立任务在捕获事务中写入归属和入口默认日期。批量暂缓在同一事务校验将清除的日期，保留硬截止。
- SQLite 版本 16 增加规范化名称唯一的标签及两张外键关联表。名称键使用 NFKC 和 Unicode 大小写折叠。标签的增删改与混合选择的批量关联同属业务历史，每次写入一个事务。删除标签级联移除关联，撤销恢复原标签 ID 和关联。旧库和旧备份初始化为空标签集。
- SQLite 版本 17 平铺旧领域下的项目，先保留已有独立项目，再按旧领域及组内顺序追加。原领域直属任务按组内顺序追加到 Inbox，保留 ID、状态、日期和标签。原领域的归档时间转给尚未单独归档的项目。旧备份恢复在同一写事务内执行相同转换，升级前 SQLite 副本保留原结构。
- JSON 导出格式标识为 `pacery-export`，当前 `formatVersion` 为 11，独立于 SQLite 库版本。确认保存位置后，在同一读取事务导出有序 `projects`、`headings` 和全部任务。项目包含生命周期、结束时间、归档和暂缓状态。任务包含容器和 Heading 的稳定 ID、显式顺序、标题、Notes、状态、UTC 时间及按原顺序嵌套的 Checklist。项目和任务都导出三个日历日期，未设置时为 `null`。同时导出独立归属、任务暂缓状态和按日期排列的 `todayOrder`。标签及关联以顶层 `tags` 与 `memberships` 输出。完整写入缩进 UTF-8 JSON 临时文件后原子替换目标。
- `.pacery-backup` 是以独立标识封存的单文件 SQLite 快照。SQLite Backup API 在串行储存连接上复制当前已提交的数据，包括 WAL 中尚未合并的记录、行号和永久删除 ID。备份统一切换到 DELETE 日志模式，校验成功后才原子发布到所选目标位置。恢复支持库版本 6 至 16。旧备份按其版本恢复项目状态、分组和顺序，缺少的日期恢复为空。Rust 将只读选取的备份复制到私有临时数据库，校验版本、完整性和记录，并生成分组预览和一次性恢复 ID。
- 恢复在现有数据库使用单一事务按依赖顺序导入预览对应的 Project、Heading、任务、Checklist 和永久删除 ID。导入保留原行号及时间，沿用当前数据库的表与约束。恢复回执与数据共同提交，重复请求在重启后仍返回成功且跳过写入。恢复回执留在当前库。失败时事务回滚并保留预览供重试，成功后清空本次会话的撤销与重做。

## 后续实现约束

- **容器与排序**。任务归属为个人容器或有效的项目与可选 Heading。持久层约束 Heading 与父项目一致。手工位置按独立整数顺序键与 ID 排序。间隔耗尽时在同一事务中重排。
- **日期与投影**。开始与截止为本地日历日 `YYYY-MM-DD`。完成、取消和修改事件有确定时间点。窗口聚焦、可见性变化和定时检查会刷新本地日和时区。视图从保存的记录重新计算，同一对象的多个节点共用 ID。
- **跨窗口**。Quick Entry 和主窗共享串行储存连接与标题录入表单。主窗在打开浮层时设定默认去向及请求 UUID。两个入口用同一写入逻辑验证项目和日期，将标题、归属和排程作为一次可撤销写入。Quick Entry 由稳定请求 UUID 去重，新捕获推进录入版本并通知主窗。主窗回焦时补读版本，正在编辑、写入或显示模态窗口时延后接收，版本过期时重读。全局快捷键及回焦由 macOS 原生命令管理，点击窗外的失焦取消将焦点留在所点位置。Quick Entry 的透明 WKWebView 使用 Tauri 的 macOS 私有 API 开关与原生模糊材质，发布目标为 GitHub Releases。
- **原生录入**。macOS 的全局快捷键独占注册。更换时先注册新键并持久化，再释放旧键。File 菜单也可打开同一窗口。录入选项展开时，AppKit 按内容缩放和可用屏幕高度调整窗口。AppKit 将录入窗口放到活动 Space，主窗隐藏时仍可录入。窗口保存或取消后尝试重新激活唤出前的应用，由其恢复原编辑控件。
- **长任务列表**。Inbox 和长项目分组只挂载视口附近、当前焦点、编辑行和待定位行。动态尺寸按任务 ID 记录，完整逻辑顺序仍用于选区、拖放和业务撤销。
- **搜索**。名称范围包括活跃任务、项目、Heading、标签与内置视图。全量范围加入 Notes、Checklist 与 Logbook。已删除及不能导航的归档内容不进入搜索。库中候选按 Unicode 规范化后的名称匹配，匹配优先级依次为完全、开头、连续片段和内容。搜索每次读取当前数据，无独立索引需要迁移或同步。首批最多显示 40 条。打开结果前按稳定 ID 重新解析位置，可显示对应 Notes 或 Checklist 并保存返回视图的上下文。
- **性能与诊断**。以真实发行配置测量后再选大列表和搜索方案。虚拟化需要保留活动行、编辑行及拖拽源。诊断测量使用临时资料目录，与发布的用户路径隔离。迁移、备份及性能门槛见[产品需求](PRODUCT_REQUIREMENTS.md#5-技术与发布验收)。

## 前端重构

### 2026-12-02 重构前评审

`src/` 有 27 个平级源码和样式文件。主窗口 `App.tsx` 共 3,310 行，负责视图投影、选择和回焦、任务写入、历史回放、Quick Entry 同步，以及工作区和各页面的渲染。`main.tsx` 已按 Tauri 窗口标签选择主窗口或 Quick Entry，适合作为两个窗口现有的入口边界。

| 优先级 | 发现 | 对重构的影响 |
|---|---|---|
| 高 | 列表渲染通过标签条件、Today 分组及当天顺序、Upcoming 节点去重和 Deadlines 排序计算 `visibleIds`。`replayHistory` 另算回放后的 ID，未应用相同的标签条件和日期视图顺序，随后把结果交给 `selectionAfterReplay`。 | 静态检查确认两条路径的输入有差异。用带标签筛选的 Today／Upcoming 夹具复现并记录回放后的选区和焦点，再将行为修正单独提交。 |
| 高 | 历史回放和 Quick Entry 经 `applyTaskProjection` 更新任务、项目、Heading 及可选历史数据。容器归档和恢复经 `applyContainerWorkspace` 更新部分相同的状态，并处理各自的读请求序号。Quick Entry 还检查视图、历史版本，以及活动编辑和写入状态。 | 抽取异步流程时保留请求过期判定、回执应用顺序和编辑期间的延后刷新。按完整流程迁移，避免同一份任务快照由不同页面分别持有。 |
| 高 | `renderActiveTask` 联结编辑草稿、Checklist 独立保存、行内排程、选择、回焦和拖放。Upcoming 同一任务可在两个日期显示，虚拟列表另行保留编辑行和待定位行。 | 提取任务行时保留稳定任务 ID、具体日期节点、原有焦点定位及拖放属性。以普通列表、虚拟列表、Upcoming 第二节点各验一次。 |
| 中 | `Area`、`Project`、`Heading` 和 `Schedule` 类型分别由弹窗文件导出。`TaskMove.tsx` 同时负责目标规则、选择器、移动对话框和拖放。主窗口的样式集中在 983 行的 `App.css`，两个窗口共用入口。 | 先整理已有内聚模块，再按消费者移动数据类型和可共享逻辑。拆 CSS 时核对导入顺序、选择器和两个窗口实际加载的样式。 |

Rust 侧的 `inbox.rs` 共 3,311 行，其中 `#[cfg(test)] mod tests` 从第 1,489 行起。生产部分负责串行存储、IPC 和多类事务编排。先将其作为前端重构的契约基线，后续按命令职责单独评估。

### 实施顺序

第 1 批已完成。迁移后前端生产构建的 JS 和 CSS 产物与迁移前一致。6 项日期测试通过。macOS 调试构建用隔离 SQLite 资料库验证 Inbox 录入、Quick Find 查询及取消回焦、设置中的数据工具、行内排程取消回焦、Quick Entry 窗口打开及取消。

第 2 批已完成。工作区列表投影和标签匹配已提取，9 项 Node 测试通过。macOS WKWebView 使用隔离库验证 Today 标签筛选、Upcoming 双日期节点及第二节点退出编辑后回焦。同时复现回放差异。在 Inbox 完成一条未加标签的任务，再到启用了标签筛选的 Today 选中可见任务，执行撤销后，SQLite 恢复了被筛掉的任务，界面清空了原选区，焦点回到 Today 标题。后续修正完成后，使用同一场景复验，数据库恢复与原有选区、焦点均正确。

第 3 批已完成。任务行和行内编辑由任务组件渲染，Today、Upcoming、项目任务分组、Logbook 和 Trash 使用独立页面组件。主题、工作区、Quick Entry 和减少动态效果规则按原层叠顺序加载，生产 CSS 产物与拆分前一致。macOS WKWebView 用隔离库验证 760×540／200%、201 条虚拟列表和行高测量、Upcoming 第二节点、键盘编辑与回焦、独立日期写入以及完成失败、重试和撤销。

第 4 批已完成。主窗口数据读取和回执应用由 [useWorkspaceData](../src/workspace/useWorkspaceData.ts) 协调。[Quick Entry 同步](../src/workspace/useQuickEntrySync.ts) 管理事件、回焦和轮询触发。编辑、Checklist、生命周期、移动和回放分别调用数据协调层。隔离库验证了批量移动的撤销重做、Quick Entry 保存时主窗保留编辑草稿、切换视图后丢弃人为延迟的录入回执，以及用注入的文件面板结果完成备份恢复后的刷新。9 项 Node 测试与 47 项 Rust 测试通过。

收尾归位后，原 3,310 行的主窗口缩为 2,030 行，录入、任务、项目组织和排程模块通过各自入口接入。`src/` 顶层保留窗口入口和 Vite 类型声明。目的地规则、选择器和拖放已分开，任务、容器和排程类型可脱离弹窗使用。最终生产 CSS 产物仍与重构前一致。最终的 macOS WKWebView 复验覆盖紧凑导航回焦、Today 空录入取消、跨视图保留录入草稿及其目的地、虚拟任务行、选区回放、跨窗同步和备份恢复。11 项 Node 测试通过。

| 批次 | 改动 | 验证 |
|---|---|---|
| 1 · 目录归位 | 将已有模块按职责放入 `features/`，首批整理 `quick-entry/`、`search/`、`data-tools/` 与 `scheduling/`。本地化放入 `shared/i18n/`。只更新导入、测试路径和架构链接，保持文件内容和样式顺序。App、主样式及跨多个流程的移动和选择模块暂留原处。 | `yarn build`、6 项 Node 日期测试。macOS 主窗口与 Quick Entry 启动，快速查找、设置中的数据工具、行内日期入口可打开并取消。 |
| 2 · 视图投影 | 沿用 `dateViews.ts` 的日期规则，提取接受快照、当前视图、日期和筛选条件的纯函数，返回各视图行及有序任务 ID。列表渲染和撤销重做共用投影，回放读取当日已保存顺序和最新标签。 | 用同一组任务和项目验证标签交集、搜索临时显示项、Today 的顺序和分组、Upcoming 双日期节点、Deadlines 排序及 Logbook 本地日。选区跟随界面逻辑顺序。 |
| 3 · 任务行与工作区装配 | 先抽任务行和行内编辑外观，再按视图提取页面。工作区继续持有跨视图的草稿、选区和对话框路由，页面接收渲染数据和所需动作。按已稳定的 UI 边界迁移样式。 | 检查 760×540、200% 缩放、长列表、Upcoming 第二节点。验证保存失败保留草稿，Checklist 和日期独立保存，取消回焦，键盘、右键和拖放调用原有业务动作。 |
| 4 · 写入与同步 | 抽取工作区的读写协调和 Quick Entry 订阅，再逐个迁移任务编辑、生命周期、移动及历史回放。一个成功回执由同一协调层应用，具体页面负责展示和焦点。 | 验证写失败及重试、批量回放、切换视图期间的过期回执、Quick Entry 同步与主窗编辑并发，以及备份恢复后的刷新。运行 Rust 测试，使用隔离库复验原生工作流。 |

首批修改前的自动化基线已通过 `yarn build`、`node --test tests/scheduling.test.mjs`（6 项）和 `cargo test --locked --manifest-path src-tauri/Cargo.toml`（47 项）。仓库内的 WebView 脚本主要测量长列表操作和搜索性能。上表涉及的焦点、草稿、撤销和多窗场景需随对应批次在 macOS 复验。功能语义取自 FR-02–14 及 UI-012、UI-016、UI-019、UI-020。

## 发布候选与回滚

macOS Release 从项目根目录运行以下命令。对外发行使用 Developer ID Application，并通过 Tauri 的 Apple 公证配置提供认证。内部验收可用 `APPLE_SIGNING_IDENTITY=-` 构建临时签名包。挂载磁盘映像前用 `hdiutil verify` 检查，并在复制 App 后运行 `codesign --verify --deep --strict`。正式发行还要验证公证票据和 Gatekeeper。

```sh
./node_modules/.bin/tauri build --bundles app,dmg --ci -- --locked
shasum -a 256 /path/to/Pacery_1.0.0_aarch64.dmg
```

[发布工作流](../.github/workflows/release.yml)在推送匹配 `v*.*.*` 的分支时构建 Release 安装包。Windows 产物为 x64 NSIS 安装程序，macOS 产物为包含 Apple Silicon 和 Intel 架构的 Universal DMG。安装包可在该次 GitHub Actions 运行的 Artifacts 区域下载。macOS CI 产物使用临时签名，Windows CI 产物未签名。正式发行另行签名并验收。

升级演练使用隔离资料目录。回滚前退出所有 Pacery 窗口，整体保留当前资料目录（包括 SQLite 的 WAL 和 SHM），在另一个空目录中用升级前副本作为 `pacery.sqlite3` 启动原版本。核对稳定 ID、内容和版本号后再切换使用。用户可通过应用内「预览备份」恢复独立的 `.pacery-backup` 快照。升级快照和应用内备份有各自的文件标识和恢复入口。

`python3 tests/macos/release-benchmark.py` 使用独立应用标识、构建目录和临时资料库。脚本生成三档 Inbox 夹具，并记录前台进程的 RSS 和样本期间新出现的 WebKit 服务进程 RSS 估算。基准与故障注入代码留在测试环境。

旧版原型和当前验证缺项见[项目台账](PROJECT_LEDGER.md#m0-需求与基线)。
