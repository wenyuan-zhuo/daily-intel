# 每日情报站 自测证据（SELFTEST）

构建：Claude Code + DeepSeek 1214（Freepi 路由），2026-12-22。验收复核：Muse 独立重跑。
自测命令：`node selftest.mjs`（核心纯逻辑 + 静态文件核查），结果 **50 passed, 0 failed**。

## 7 条验收逐条对应

1. **首页日期/星期/已完成 X/共 7**：index.html 速览页渲染（`#glance-list`、"已完成"文案，M2 核查）；日期/星期纯函数 A1/A5、完成计数 B2 通过。首次无基础数据先引导填写，填完进速览；无任何预填编造数据（验收方 grep 核实：无示例岗位/链接）。
2. **五卡带链接、新标签页打开**：卡片运行时 DOM 构造，`setAttribute('target','_blank')` + `setAttribute('rel','noopener noreferrer')`（index.html:1283-1284，验收方核实）；每类取最近真实条 I3、今日无新增标记 I3/B6 通过。
3. **岗位计数 1/2→2/2 自动打勾；重复链接被拦**：B1/B2/B3 计数与采满判定、C1 同链接硬拦（含 fragment 差异）、C2 同标题警告、D1-D4 必填校验通过。
4. **采满"今日已完成"、周视图点亮、刷新不变**：B3/H1-H3（streak、周进度）通过；数据 localStorage + schema 版本（G5 拒绝过高 schema）；导入导出往返 G1 深度相等。
5. **桌面侧边栏固定 / 手机顶部横滑 / 375px 无横向滚动**：CSS 证据——`#sidebar`、`#topnav`、深色模式媒体查询、overflow-x:hidden（M2 核查）；布局为侧边栏 fixed + 内容区独立滚动，移动端媒体查询收成顶部横滑条。375px 实机渲染需人工在浏览器确认。
6. **周报纯文本逐天条数与总计**：F1 逐天 count 与录入一致、total=七天之和；F2/F3 文本含每天日期与总计、逐行 X/7 之和==total，通过。
7. **导出→清空→导入原样恢复；PWA 可安装**：G1 往返深度相等、G2-G4 坏文件拒绝；M3 无绝对路径、M4 manifest 字段（name/short_name=每日情报站、standalone、start_url/scope 相对、192/512+maskable）、M5 sw.js 版本化缓存+install/fetch、M6 两张真实 PNG 尺寸正确，全部通过。

## 自测原始输出

```
PASS A1 toDateStr/parseDate 往返
PASS A2 startOfWeek 周二→周一
PASS A3 weekDates 长度 7 且首尾正确
PASS A4 addDays 跨月/跨年
PASS A5 weekdayCn / fmtCn
PASS B1 typeCount 单类计数
PASS B2 doneCount：部分 1/2 计 1，封顶 7
PASS B3 isDayComplete：采满 true，少 1 条 false
PASS B4 missingSlots
PASS B5 estimatedMinutes 随完成度递减，采满为 0
PASS B6 noUpdate 占位：满足 typeFilled 但不计 typeCount/doneCount
PASS C1 同链接（含 fragment 差异）→ kind link
PASS C2 同标题不同链接 → kind title
PASS C3 不同 → null；noUpdate 不参与
PASS C4 excludeId 生效
PASS D1 缺 link → ok:false 且 missing 含 link
PASS D2 缺 published → missing 含 published
PASS D3 非 http(s) 链接 → ok:false 且 missing 含 link
PASS D4 完整条目 → ok:true
PASS E1 新增：长度+1，action added
PASS E2 带 id 更新：长度不变，action updated，createdAt 保留
PASS F1 reportForWeek：逐天 count 与录入一致，total=七天之和
PASS F2 周报文本：含每天日期与「总计」
PASS F3 周报文本逐行 X/7 之和 == total
PASS G1 exportJSON → importJSON 深度相等
PASS G2 坏 JSON → ok:false
PASS G3 缺 entries → ok:false
PASS G4 含非 http 链接 → ok:false
PASS G5 schema 过高 → ok:false
PASS H1 连续三天采满 → streak 3
PASS H2 今天未满按截至昨天计，不清零
PASS H3 weekProgress：本周已完成天数
PASS I1 fields 命中知识 → 知识排第一
PASS I2 无相关设置 → 按 TYPE_ORDER
PASS I3 每类取最近真实条 + 今日 noUpdate 标记
PASS J1 赛道/岗位词命中 org/summary → true
PASS J2 不命中 → false
PASS K1 sanitizeReport：drop 与过期岗位 → archived，archivedFrom 保留原状态
PASS K2 非岗位不动（即使 status=drop）
PASS K3 restoreArchived 恢复原状态
PASS L1 deadlineState：≤3 天 soon，过期 expired
PASS L2 sortJobs：有效期内按截止升序，过期垫底
PASS M1 index.html 存在且非空
PASS M2 index.html 关键选择器/文本齐全
PASS M3 index.html 无绝对路径引用
PASS M4 manifest.webmanifest 字段
PASS M5 sw.js 含 CACHE 版本常量与 install/fetch
PASS M6 icon-192.png 为真实 PNG 且尺寸 192
PASS M6 icon-512.png 为真实 PNG 且尺寸 512
PASS M7 存在 keys 唯一性（无重复 id）不依赖浏览器

（N 项：需要人工/浏览器的交互验收未纳入自动化，见 SELFTEST.md）

50 passed, 0 failed
```

## 人工验证项（自动化未覆盖）
- 手机浏览器打开部署链接 → 添加到主屏幕 → 全屏打开；断网后重开可读已保存数据。
- 375px 宽度下无横向滚动、文字不重叠（浏览器设备模拟或实机）。
- 录入一条真实岗位后速览卡出现、计数变化、刷新不丢失。
