# 系统架构

```mermaid
flowchart LR
    Main["主窗口 · React 与 Zustand"]
    Quick["Quick Entry · React"]
    IPC["Tauri 异步任务命令"]
    Engine["Rust 命令与撤销引擎"]
    Store[("SQLite · WAL")]
    Platform["原生菜单、窗口与全局快捷键"]
    Main -->|"快照、业务操作"| IPC
    Quick -->|"创建任务"| IPC
    IPC -->|"串行事务"| Engine
    Engine --> Store
    Engine -->|"提交后的版本和差量"| Main
    Platform --> Main
    Platform --> Quick
```

| 模块 | 职责 |
|---|---|
| `src/app` | 主窗口、导航、编辑会话、主题、Quick Entry |
| `src/interaction` | 在当前列表顺序中维护选择和锚点，分发上下文快捷键 |
| `src/features/tasks` | 列表与行内编辑、dnd-kit、虚拟列表、乐观写队列 |
| `src/model.ts` | IPC 数据形状、日历日期与视图投影 |
| `src-tauri/src/domain.rs` | 任务与位置约束、参数校验、顺序键 |
| `src-tauri/src/task_history.rs` | 当前任务写入与重放事务、会话内撤销重做 |
| `src-tauri/src/engine.rs` | 规划中的通用业务命令引擎 |
| `src-tauri/src/persistence.rs` | rusqlite 查询、写入和迁移 |
| `src-tauri/src/platform.rs` | 菜单、原生窗口、系统快捷键、macOS 应用激活 |
| `src-tauri/src/seed.rs` | 首次启动样例和开发数据生成 |

## IPC 与事务

`snapshot` 提供任务、项目、分组、版本以及撤销重做可用性。`execute` 接受一个带类型的业务操作及请求 ID。Quick Entry 的写入入口限于创建任务。

IPC 将 SQLite 工作交给阻塞线程池。一个 Rust 引擎与连接管理两个窗口的请求，写操作在 `BEGIN IMMEDIATE` 事务中一次提交。Rust 在事务成功后递增版本并发送包含新增、修改和移除项的结果。撤销与重做按同样的事务规则处理，失败保持历史、版本与持久化数据。

主窗口的 Zustand 保存确认状态和待提交队列。用户操作先更新投影，主窗口串行提交本地操作。事件和 IPC 回应按版本合并、按请求 ID 去重。版本有缺口时读取快照，再重放尚未确认的操作。写入失败会回滚该操作的前端投影并保留可重试的错误，创建与内容更新可恢复草稿。Quick Entry 等待数据库确认后清空并隐藏窗口。

当前 M1 的单行及批量状态操作共用 `change_tasks`。命令按任务 ID 去重，在同一个 SQLite `BEGIN IMMEDIATE` 事务中应用操作，成功后返回更新结果。主窗口收到确认后再更新列表和选择。永久删除沿用要求先确认所选 ID 与移入废纸篓时间的 `purge_trashed_tasks`。

`task_history.rs` 记录本次会话每次可逆写入受影响任务的前后状态。重放在同一事务恢复稳定 ID、原顺序和时间戳，提交后再推进历史游标。重复提交同一版本的重放请求会读取已提交的结果。主窗口使用同次响应中的列表及原选择恢复当前视图。Checklist 维护独立历史，撤销捕获时保存 Checklist 供重做。永久删除清理依赖相关任务状态的业务历史。

## 数据约束

- 任务所在位置由个人分组或有效的项目与分组组合决定。SQLite 外键进一步约束项目与分组的对应关系。
- `completedAt` 为空代表未完成。完成与恢复保持独立于任务位置。创建、更新和完成时间戳为 UTC。
- Schedule 与 Deadline 使用本地日历含义的 `YYYY-MM-DD`。排序和筛选直接比较 ISO 日期，渲染用本地日期。
- 检查项作为任务的有序 JSON 数组保存，与标题、备注和日期一起提交。检查项拥有 UUID，数组顺序表达当前顺序。
- 同一位置按整数顺序键和 ID 稳定排序。移动批次使用剩余行之间的整数间隔，间隔耗尽时在同一事务内重排目标位置。
- 撤销历史保存操作影响的数据差量，保留最近 100 条可逆业务操作。历史重启后从空状态开始。

## 诊断边界

Cargo 的 `diagnostics` 开关用于加载测量脚本和切换数据库路径。测量在临时资料目录中运行。普通构建包含业务命令、窗口命令和主窗口所需的事件权限。
