# Apple 风格 UI 约束（apps/flutter · JF小药箱 Android App）

依据：《苹果风UI团队会诊与执行方案》（2026-11-06）+ Apple HIG（developer.apple.com/design）。
产品类型：家庭药箱记录与照护工具——**内容清晰、UI 服务内容、克制**。
本文件是常驻上下文约束；任何屏幕改动前先读本文件，改动后按「验收循环」自查。

## 三原则

Clarity（内容清晰）· Deference（UI 不抢戏）· Depth（层级与动效表达结构）。

## 字体（HIG Dynamic Type 阶梯，默认档；只许用阶梯字号）

**中文紧凑档（本项目实测调整）**：HIG 标准 17pt 是按西文 SF Pro 定的；中文思源/苹方在同样 pt 数下字面更大、行高更紧，直接套 17pt 会被用户评价为"字体偏大"。下表为实测收敛后的值，整体比 HIG 默认档低一档：

| 级别 | 字号 | 字重 | 用途 |
| --- | --- | --- | --- |
| largeTitle | 28 | 700 | 药箱、关注、我的和药品名 |
| title1 | 24 | 400 | 特大区块标题（少用） |
| title2 | 20 | 400 | 区块标题 |
| title3 | 18 | 400 | 次级区块标题 |
| headline | 16 | 600 | 列表行主文本/重点 |
| body | 15 | 400 | 正文 |
| callout | 14 | 400 | 次级正文 |
| subhead | 13 | 400 | 辅助行、输入框 |
| footnote | 12 | 400 | 脚注、次要说明 |
| caption1 | 11 | 400 | 时间戳、标签 |
| caption2 | 11 | 400 | 最小注记 |

用户可在「我的 → 字体大小」按 小 0.90 / 标准 1.00 / 大 1.20 覆盖，用于适老场景。

档位作用于系统缩放结果：标准档完整保留系统 TextScaler，小／大档通过
`SystemAndAppTextScaler` 组合系统的完整缩放函数，不能覆盖或线性化系统字号。
例如系统 200% 时，标准档仍为 200%，大档为 240%；系统采用非线性规则时按每个字号分别计算。

- 禁止发明阶梯外字号；层级靠字号+字重，不靠颜色。
- 中文栈：PingFang SC / Noto Sans SC（现有 `sans` 字体资产），**禁止 Inter/Roboto**。
- 所有文本随系统字号缩放（textScaler），不写死溢出。

## 颜色（语义 token，不写死散装 hex）

- 代码一律用 `AppSemanticColors`（app_colors.dart）：label / secondaryLabel / tertiaryLabel /
  systemBackground / secondarySystemBackground / tertiarySystemBackground / separator /
  systemRed|Orange|Yellow|Green|Teal|Blue|Indigo|Purple / systemGray–Gray6。
- **强调色全 App 只一个**：品牌绿 `accent`（#087F5B，药箱品牌延续），仅用于主按钮、选中态、链接。
- 浅色/深色两套值都已定义，必须都实现（Stage D 全屏过深色）。
- 危险=systemRed，警告=systemOrange，成功=systemGreen；禁止自造高饱和 hex、禁止大面积色块。
- 小号状态文字使用 `dangerLabel`／`warningLabel` 前景令牌；系统红／橙仍可用于图标和色调，不直接拿浅橙作为小号正文颜色。

## 药箱与关注

- 页面使用浅灰分组底和白色内容区，深色模式使用黑底和深灰内容区。药箱名称、当前位置、数量与管理期限要能脱离图标单独读懂。
- 绿用于操作、当前选中状态与焦点。过期、临期、低库存、待核对分别用红、橙、靛蓝和蓝色符号，保留状态文字。大字模式可将四列改为两列。
- 药名进入详情。多位置展开、切换家庭、录入、筛选和关注入口各有独立触控与朗读范围。进度只统计服务端已保存的盘点行。
- 余量按单位显示，未填与零分开。编辑前选批次，键盘出现后仍能核对原值与新值。保留并发修改提示及家庭切换保护。

## 间距与布局

- 8pt 网格、4pt 细分；页面左右边距 16–20；卡片内边距 16；列表行距 8–12。
- **所有可点元素命中区 ≥ 44×44**；对齐 safe area；分组列表用 iOS inset grouped 样式。
- 本轮新增／改造的筛选和设置操作按至少 48×48 实现。含长说明的分组行用 `AppleListRow`，允许标题、说明和长动作标签随系统字号换行。

## 圆角与材质

- 控件用系统连续圆角；卡片 10–16；禁止"万物大圆角"。
- 玻璃/模糊只允许出现在导航栏与控件层（如滚动时导航栏毛玻璃）；**内容层禁止假玻璃**。

## 图标

- 图标风格对齐 SF Symbols：线性、可变字重；用 Flutter 内置线性图标或自绘 SF 风格路径。
- 不用 emoji 当图标；不混用两套图标风格。

## 动效（core/motion/app_motion.dart 统一管）

- 只动 transform 与 opacity；时长 200–350ms；优先系统转场（页面 push 用 CupertinoPage 右滑入）。
- 弹簧曲线用于交互反馈；无目的不加动效；滚动性能优先。

## 组件策略（系统组件优先，自绘是负分）

- 导航栏：CupertinoNavigationBar（大标题滚动收缩用 CupertinoSliverNavigationBar）。
- 列表：CupertinoListSection.insetGrouped + CupertinoListTile。
- 开关/滑杆/日期：CupertinoSwitch / CupertinoSlider / CupertinoDatePicker。
- 确认与选项：CupertinoAlertDialog / CupertinoActionSheet；加载：CupertinoActivityIndicator。
- 输入：CupertinoTextField；Tab：CupertinoTabBar。
- 底层仍保留少量 Material 依赖时，视觉参数必须与本文件一致（无波纹：NoSplash）。

## 反面清单（出现任一条即打回）

Inter/Roboto 字体｜紫色渐变 hero｜三张等宽白卡片+药丸徽章｜装饰性渐变按钮｜全屏发光｜
假玻璃滥用｜Lorem ipsum｜阶梯外字号｜波纹点击效果｜彩色大底色块。

## 验收循环（每屏必走）

1. 构建并运行到 Android 模拟器，截图；
2. 与 iOS 系统设置/App Store 参照并排对比，列差异；
3. 修复后重截图，直至达标（每屏 2–3 张，画面无变化不重拍）；
4. 深浅色各过一遍；真机核对 44pt 命中区与滚动；
5. 过一遍反面清单，任何一条命中即打回。

## 参照

- 系统设置页 = 分组设置/详情类屏幕参照；App Store 首页 = 内容流参照。
- 品牌与既有资产：保留 `assets/fonts` 与品牌绿 accent；其余旧 Material 绿色系（paper/mist/line 等）在新屏中废弃。
