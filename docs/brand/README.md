# Pacery 品牌标识

![Pacery 应用图标、横版标识及浅深背景的小尺寸预览](preview.png)

图形以 Pacery 的首字母 **P** 为骨架。字腔和下端的两处斜切取自翻起的纸页，呼应从整理任务到确定下一步。深绿 `#213530` 和暖白 `#FAF8F2` 延续应用的侧栏与纸面，横版字标沿用界面标题的 Georgia，并已转为矢量路径。

| 场景 | 源文件 |
| --- | --- |
| macOS 应用图标 | [SVG 母版](app-icon.svg) · [1024 × 1024 透明 PNG](app-icon.png) |
| 文档、官网等浅色底 | [深绿横版 SVG](logo.svg) |
| 深色背景 | [暖白横版 SVG](logo-reversed.svg) |

空间只够容纳图形时使用应用图标。打包资源由 SVG 母版生成，保留透明留边。 [Tauri 打包图标](../../src-tauri/icons/)

更新母版后，可从仓库根目录运行 `yarn tauri icon docs/brand/app-icon.svg --output /tmp/pacery-app-icons`，再替换打包目录中已有的对应文件。
