# Pacery 系统架构

## 当前实现

Tauri 2 承载原生窗口与菜单，React、TypeScript 和 Vite 构成主窗口，Rust 负责 SQLite 业务写入。本地数据与视图无需网络。依赖解析版本以 `yarn.lock` 和 `src-tauri/Cargo.lock` 为准。

| 入口 | 职责 |
|---|---|
| [App.tsx](../src/App.tsx) | 工作区导航和任务操作，保留草稿、选择和焦点，按 IPC 确认结果更新界面。 |
| [dateViews.ts](../src/dateViews.ts) | 从本地日、可用性和保存的日期推导 Today、Upcoming、Anytime、Someday 与日志分组。 |
| [selection.ts](../src/selection.ts)、[Checklist.tsx](../src/Checklist.tsx) | 列表锚点与选区、检查项编辑及独立撤销。 |
| [lib.rs](../src-tauri/src/lib.rs)、[inbox.rs](../src-tauri/src/inbox.rs) | 注册 Tauri 命令。把储存操作交给阻塞线程池，串行访问连接。 |
| [desktop.rs](../src-tauri/src/desktop.rs)、[macos_quick_entry.m](../src-tauri/src/macos_quick_entry.m) | 管理 macOS 菜单、当前窗口的内容缩放、主窗框架恢复和启动故障提示。 |
| [appearance.tsx](../src/appearance.tsx)、[locale.ts](../src/locale.ts) | 同步窗口外观偏好，按系统首选语言加载简中或英文界面，日期仍使用系统地区格式。 |
| [persistence.rs](../src-tauri/src/persistence.rs) | 随应用构建的 SQLite、WAL、外键、事务迁移及库标识与版本检查。 |
| [areas.rs](../src-tauri/src/areas.rs) | Area 创建、改名、稳定顺序和侧栏读取。 |
| [projects.rs](../src-tauri/src/projects.rs) | Project 创建、编辑、组内顺序和跨 Area 移动。 |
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
- JSON 导出格式标识为 `pacery-export`，当前 `formatVersion` 为 10，独立于 SQLite 库版本。确认保存位置后，在同一读取事务导出有序 `areas`、`projects`、`headings` 和全部任务。项目包含生命周期、结束时间、归档和暂缓状态。任务包含容器和 Heading 的稳定 ID、显式顺序、标题、Notes、状态、UTC 时间及按原顺序嵌套的 Checklist。项目和任务都导出三个日历日期，未设置时为 `null`。同时导出独立归属、任务暂缓状态和按日期排列的 `todayOrder`。标签及关联以顶层 `tags` 与 `memberships` 输出。完整写入缩进 UTF-8 JSON 临时文件后原子替换目标。
- `.pacery-backup` 是以独立标识封存的单文件 SQLite 快照。SQLite Backup API 在串行储存连接上复制当前已提交的数据，包括 WAL 中尚未合并的记录、行号和永久删除 ID。备份统一切换到 DELETE 日志模式，校验成功后才原子发布到所选目标位置。恢复支持库版本 6 至 16。旧备份按其版本恢复项目状态、分组和顺序，缺少的日期恢复为空。Rust 将只读选取的备份复制到私有临时数据库，校验版本、完整性和记录，并生成分组预览和一次性恢复 ID。
- 恢复在现有数据库使用单一事务按依赖顺序导入预览对应的 Area、Project、Heading、任务、Checklist 和永久删除 ID。导入保留原行号及时间，沿用当前数据库的表与约束。恢复回执与数据共同提交，重复请求在重启后仍返回成功且跳过写入。恢复回执留在当前库。失败时事务回滚并保留预览供重试，成功后清空本次会话的撤销与重做。

## 后续实现约束

- **容器与排序**。任务归属为个人容器或有效的项目与可选 Heading。持久层约束 Heading 与父项目一致。手工位置按独立整数顺序键与 ID 排序。间隔耗尽时在同一事务中重排。
- **日期与投影**。开始与截止为本地日历日 `YYYY-MM-DD`。完成、取消和修改事件有确定时间点。窗口聚焦、可见性变化和定时检查会刷新本地日和时区。视图从保存的记录重新计算，同一对象的多个节点共用 ID。
- **跨窗口**。Quick Entry 和主窗共享串行储存连接。主窗在有效标题首次出现时保存草稿的目标与请求 UUID，导航不改写目标。Quick Entry 由稳定请求 UUID 去重，任务、日期和标签一起提交，成功后才清空并隐藏窗口。快捷键注册与持久化由 macOS 原生命令完成，工作区设置托管配置对话框。录入窗口从冲突提示打开设置时暂时隐藏并保留捕获会话，关闭设置后重新显示。新捕获推进录入版本并通知主窗。主窗也在回焦时检查版本，遗漏通知时读取同一版本的任务、项目、标签和撤销状态快照。主窗正在编辑、写入或显示模态窗口时延后接收，版本过期时重读。
- **原生录入**。macOS 的全局快捷键独占注册。更换时先注册新键并持久化，再释放旧键。File 菜单和工作区侧栏可直接打开同一窗口。AppKit 将录入窗口放到活动 Space，主窗隐藏时仍可录入。窗口保存或取消后尝试重新激活唤出前的应用，由其恢复原编辑控件。
- **长任务列表**。Inbox、Area 直属任务及长项目分组只挂载视口附近、当前焦点、编辑行和待定位行。动态尺寸按任务 ID 记录，完整逻辑顺序仍用于选区、拖放和业务撤销。
- **搜索**。名称范围包括活跃任务、项目、领域、Heading、标签与内置视图。全量范围加入 Notes、Checklist 与 Logbook。已删除及不能导航的归档内容不进入搜索。库中候选按 Unicode 规范化后的名称匹配，匹配优先级依次为完全、开头、连续片段和内容。搜索每次读取当前数据，无独立索引需要迁移或同步。首批最多显示 40 条。打开结果前按稳定 ID 重新解析位置，可显示对应 Notes 或 Checklist 并保存返回视图的上下文。
- **性能与诊断**。以真实发行配置测量后再选大列表和搜索方案。虚拟化需要保留活动行、编辑行及拖拽源。诊断测量使用临时资料目录，与发布的用户路径隔离。迁移、备份及性能门槛见[产品需求](PRODUCT_REQUIREMENTS.md#5-技术与发布验收)。

## 发布候选与回滚

macOS Release 从项目根目录运行以下命令。对外发行使用 Developer ID Application，并通过 Tauri 的 Apple 公证配置提供认证。内部验收可用 `APPLE_SIGNING_IDENTITY=-` 构建临时签名包。挂载磁盘映像前用 `hdiutil verify` 检查，并在复制 App 后运行 `codesign --verify --deep --strict`。正式发行还要验证公证票据和 Gatekeeper。

```sh
./node_modules/.bin/tauri build --bundles app,dmg --ci -- --locked
shasum -a 256 /path/to/Pacery_0.1.0_aarch64.dmg
```

升级演练使用隔离资料目录。回滚前退出所有 Pacery 窗口，整体保留当前资料目录（包括 SQLite 的 WAL 和 SHM），在另一个空目录中用升级前副本作为 `pacery.sqlite3` 启动原版本。核对稳定 ID、内容和版本号后再切换使用。用户可通过应用内「预览备份」恢复独立的 `.pacery-backup` 快照。升级快照和应用内备份有各自的文件标识和恢复入口。

`python3 tests/macos/release-benchmark.py` 使用独立应用标识、构建目录和临时资料库。脚本生成三档 Inbox 夹具，并记录前台进程的 RSS 和样本期间新出现的 WebKit 服务进程 RSS 估算。基准与故障注入代码留在测试环境。

旧版原型和当前验证缺项见[项目台账](PROJECT_LEDGER.md#m0-需求与基线)。
