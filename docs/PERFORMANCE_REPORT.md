# 性能报告

测量于 2026-11-28 在 MacBook Air（Mac14,2、Apple M2、16 GB、arm64）运行，系统为 macOS 26.6（25G72）。主窗口的 WKWebView 为 1100×761 CSS px、DPR 2，空闲帧间隔中位数约 17 ms。UA 返回 `AppleWebKit/605.1.15`，该兼容字符串不能用来确定独立的 WebKit 构建号。测量采用 Tauri Release 和生产 Vite 产物，编译时额外启用诊断 feature。

## Release 结果

每个规模重启进程三次。时间列为中位数，括号是样本最小值与最大值。初始可见任务数为 Today 视图的完整查询结果，挂载行数是初次测量时的任务 DOM 数。

| 数据库行数 | Today 任务 / 初始挂载 | 进程启动至列表可用 | 单选至下一帧 | 展开至标题聚焦帧 | 新建并输入至下一帧 | 创建任务 IPC |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 90 / 90 | 594 ms（592–627） | 17 ms（14–18） | 32 ms（23–38） | 22 ms（16–22） | 7 ms（4–17） |
| 1,000 | 895 / 20 | 606 ms（559–608） | 17 ms（13–19） | 29 ms（12–36） | 22 ms（21–23） | 4 ms（3–12） |
| 10,000 | 8,943 / 20 | 667 ms（551–800） | 17 ms（13–19） | 28 ms（25–33） | 24 ms（19–25） | 9 ms（6–20） |

| 数据库行数 | 滚动帧率中位数 | 最长观察帧间隔 | Quick Entry 首次显示 | Quick Entry 再显示 | App 进程空闲 RSS |
|---:|---:|---:|---:|---:|---:|
| 100 | 60.0 fps | 22 ms | 45 ms（32–57） | 49 ms（42–57） | 107.4 MiB |
| 1,000 | 60.0 fps | 54 ms | 70 ms（67–75） | 43 ms（39–60） | 109.5 MiB |
| 10,000 | 60.3 fps | 20 ms | 70 ms（57–97） | 50.5 ms（39–62） | 122.9 MiB |

所有组的 App 进程空闲 CPU 样本中位数为 0.0%。1,000 条的一次滚动出现 54 ms 帧间隔。表内 RSS 和 CPU 为 Rust 应用主进程，WKWebView 的独立内容、GPU 与网络辅助进程资源未归因。

## 对照与决策

虚拟化前每组做了一次 Release 测量。

| 数据库行数 | 全量 DOM 元素 | 展开时间中位数 | 选择时间中位数 | 滚动帧率 | 改用虚拟列表后的 DOM 元素 |
|---:|---:|---:|---:|---:|---:|
| 100 | 1,205 | 38 ms | 17 ms | 60.0 fps | 1,205 |
| 1,000 | 10,183 | 159 ms | 42 ms | 57.0 fps | 363 |
| 10,000 | 99,919 | 1,688 ms | 465 ms | 27.8 fps | 363 |

在 1,000 条的常规规模，最慢一次基线选择 78 ms，展开为 151–201 ms。10,000 条基线的瓶颈更突出，8,943 行参与 DOM 布局与 Motion 位置测量。超过 300 个可见任务后启用 TanStack Virtual，视口之外保持选择与顺序数据，只固定活动行、正在编辑的行与拖拽源。通过相同 WKWebView 测量复核渲染与响应，再用真实 Rust 数据命令复核跨组、自动滚动、取消与事务。

## 方法与边界

- 启动使用脚本启动新进程到列表渲染后两帧为止。每次测量使用临时数据库或同一临时数据库的下一次进程启动。系统文件缓存和 WebKit 共享服务未清除，系统重启后的冷启动未测。
- 响应时间从 WKWebView 内分发输入事件到相应状态可检查后的下一帧。展开时间截止于标题得到焦点的首帧，动画结束时间单独由视觉验收判断。
- rAF 驱动滚动约 1.2 秒、约 2,400 CSS px。帧数是 WebView 回调节律，LCD 的实际呈现由系统合成器决定。
- Quick Entry 从主窗口工具栏动作到真实独立窗口的标题握有焦点。WebView 已在主应用启动时预建。系统全局快捷键的额外派发延迟未计入。
- 写入数据为真实 SQLite 事务的 Tauri IPC 往返，包含前端事件派发和调度耗时。
- CPU 与 RSS 由 `ps` 在操作完成后采五次，每次间隔 0.4 秒。可见列表以外的其他视图、不同刷新率与 Windows 环境未纳入。滚动基准不能衡量触控板和持续拖动的主观质感。

## Debug 与系统冷启动

Debug 构建成功。1,000 条的脚本观察到启动至列表 519 ms、选择样本 15–18 ms，随后无法获得编辑器标题焦点。检查时 macOS 会话已锁定，故本次 Debug 样本剔除，也不用于与 Release 比较。完整版 Debug 测量须在解锁后的前台会话复测。

## 复现

```sh
npm ci
cargo build --release --manifest-path src-tauri/Cargo.toml --example seed --locked
npm run tauri build -- --features diagnostics --no-bundle
python3 scripts/measure.py --runs 3 --output /tmp/margin-release-results.json
python3 scripts/acceptance.py --size 1000 --output /tmp/margin-webview-acceptance.json
```

Debug 对照使用生产 Vite 资源与未优化 Rust。在 macOS 桌面解锁且其他测试实例已退出时运行。使用独立的 Debug 二进制路径。

```sh
npm run tauri build -- --debug --features diagnostics --no-bundle
python3 scripts/measure.py --binary src-tauri/target/debug/margin --sizes 1000 --runs 1 --output /tmp/margin-debug-results.json
```
