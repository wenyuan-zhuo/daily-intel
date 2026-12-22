# 每日情报站 v2（v3 口径）— SELFTEST 验收记录

日期：2026-12-22（北京时间）
环境：Node v24.22.1（脚本只用 Node 20 内置 API，零第三方依赖）
目录：`/home/hatch/workspace/daily-intel/v2`

## 0. 本轮修复内容（v3 续跑）

| 项 | 修改 | 说明 |
|---|---|---|
| 新闻源 1：中国政府网 | `sourceGov` 同时解析 `ZUIXINZHENGCE.json` 与 `/zhengce/` 频道页 | JSON 结构为数组 `{TITLE, SUB_TITLE, URL, DOCRELPUBTIME}`，解析正常（1121 条）；但该 JSON 实测更新停在 2026-12-15，14 天窗口内仅 2 条且均零关键词命中（被严选丢弃）。`/zhengce/` 页为服务端渲染，含 `li`（`h5>a` 标题 + `p` 摘要 + `span` 日期）的政策解读条目，补足窗口内命中项；两处按链接去重（1121 + 6 = 1127 条） |
| 新闻源 2：新华网教育 | 列表 URL 改为 `https://education.news.cn/` | 原 `http://www.news.cn/edu/` 的 index.html 是陈旧缓存页（链接停在 2022–2025 年，窗口内 0 条）；`education.news.cn` 为当前列表（2026-12-12 ~ 2026-12-22），解析 57 条 |
| 新闻源 3：教育部 | 保留 20s 超时 + 重试容错，未改解析 | 本轮在线抓取重试后成功（29.5s，解析 52 条）；超时失败时只记入 `meta.sources`，不拖垮整体 |
| 新闻严选 | 口径不变：必须命中就业/政策/教育等关键词，零命中直接丢弃 | 本轮合并后丢弃零命中新闻 24 条；最终 16 条新闻全部 `score > 0` |
| 去重 | 改为「同链接，或同标题+同公司」才算重复 | `company` 从实习僧公司锚点 / ncss `corpName` 提取并写入条目（旧数据合并时从摘要首段回填）；同名不同公司保留（本轮 3 组：HR实习生 16 家公司、人力资源实习生 29 家、人力资源 2 家），同标题同公司合并（如 Halma HR实习生 成都/广州 只留一条）；新闻无 company，按标题去重 |
| 实习僧列表 | 增加第 3 页（`keyword=人力资源&page=2`） | 去重口径收紧后仍有足量实习条目（本轮 intern 68），仍在规格「每个源每天列表页 1-3 页」内 |
| selftest.mjs | 更新 a5 断言，新增 a12/a13 | a5 改为「同标题+同公司唯一（同名不同公司保留）」；a12 新闻零分=0；a13 教育类岗位占比 ≤30%（实习/正式分别），并输出真实统计 |
| 离线样本 | 更新/新增 `samples/xinhua_edu.html`、`samples/gov_zhengce.html`、`samples/shixiseng_hr_p2.html` | 与线上页面一致，供离线解析复现 |

交付文件：index.html、fetch.mjs、data.json、manifest.webmanifest、sw.js、icon-192.png、icon-512.png、.github/workflows/fetch.yml、SELFTEST.md。

## 1. 本地实跑 `node fetch.mjs --verbose`（真实网络，生成 data.json）

```text
$ node fetch.mjs --verbose
[fetch] 模式=online 文件=/home/hatch/workspace/daily-intel/v2/data.json 今天(北京)=2026-12-22 窗口>=2026-12-08
[1/7] 实习僧: OK 60 条 (7821ms)
        示例: 人力资源实习生 | 2026-12-22 | https://www.shixiseng.com/intern/inn_uqrkra7mvoua
[2/7] 国家大学生就业服务平台: OK 20 条 (4534ms)
        示例: 中央纪委国家监委机关直属单位2027年度公开招聘工作人员公告 | 2026-12-22 | https://www.ncss.cn/student/jobs/GFZLhC5aMdjn2KbSEUJjTX/detail.html
[3/7] 北京市人社局: OK 22 条 (3420ms)
        示例: 首都医科大学附属北京妇产医院面向2027年应届毕业生（含社会人员）公开招聘公告 | 2026-12-22 | https://rsj.beijing.gov.cn/xxgk/gkzp/202612/t20261222_5010316.html
[4/7] 中国政府网: OK 1127 条 (2517ms)
        示例: 国务院关于《国家重要江河（太湖）流域防洪规划》的批复 | 2026-12-15 | https://www.gov.cn/zhengce/content/202612/content_7089018.htm
[5/7] 新华网教育: OK 57 条 (666ms)
        示例: 2026年“最美教师”先进事迹 | 2026-09-14 | https://education.news.cn/20260914/816040d3bf2d4ef1b76ae856f540d69d/c.html
[6/7] 教育部: OK 52 条 (29500ms)
        示例: 微言教育 | 2013-01-29 | http://www.moe.gov.cn/jyb_sy/sy_wb/201301/t20130129_147290.html
[7/7] 国聘: FAIL 仅 SPA 壳（1203 字节），公开 JSON API 需鉴权（403），按规格放弃
[合并] 旧数据 68 条参与合并（14 天窗口内保留）
[新闻筛选] 零命中就业/政策/教育关键词丢弃 24 条
[汇总] 抓取源: 6/7 成功；合并前 1406 条；窗口内去重/筛选后 107 条
[教育上限] intern: 教育类 0/68 (0.0%) -> 0/68 (0.0%)，截断 0 条
[教育上限] job: 教育类 10/23 (43.5%) -> 5/18 (27.8%)，截断 5 条
[写入] /home/hatch/workspace/daily-intel/v2/data.json: 102 条 (intern=68 job=18 news=16) 40.0 KB
[完成] 用时 49.7s updatedAt=2026-12-22T11:10:07.008Z
```

注：日志「OK N 条」是该源解析到的原始条数，随后按 14 天窗口、严选与去重过滤；`meta.sources[].count` 是最终保留条数。

### data.json 真实统计

```text
size_bytes   : 40911  (40.0 KB，< 2MB)
updatedAt    : 2026-12-22T11:10:07.008Z
total        : 102
三类条数     : intern=68  job=18  news=16
sources(kept): 实习僧=58  国家大学生就业服务平台=18  北京市人社局=10
               中国政府网=2  新华网教育=5  教育部=9  国聘 fail 0
新闻按来源   : 中国政府网=2  新华网教育=5  教育部=9
新闻零分     : 0（16 条新闻 score 全部 >0）
教育占比     : intern=0/68 (0.0%)；job=5/18 (27.8%)（截断前 10/23=43.5%，按分数截断 5 条低分教育类）
去重         : 同名不同公司保留 3 组（HR实习生 16 家、人力资源实习生 29 家、人力资源 2 家）；
               同标题同公司重复已合并（如 Halma HR实习生 成都/广州 留 1 条）
date range   : 2026-12-11 ~ 2026-12-22
dateApprox   : 76 条（实习僧 + ncss 列表无发布日期，标 dateApprox:true）
新闻条目     :
  中国政府网 2026-12-12 score=33 聚焦中央经济工作会议 | 宏观政策取向中首次单独强调“就业优先”
  中国政府网 2026-12-16 score=21 新华时评：宏观政策有为，治理效能向优
  教育部     2026-12-18 score=20 努力培养合格的社会主义建设者和接班人——习近平总书记对高校思想政治工作作出的重要指示激励教育战线广大干部砥砺奋进
  新华网教育 2026-12-22 score=18 全国大中小学劳动教育现场推进会召开
  教育部     2026-12-21 score=18 深耕劳动沃土 培育时代新人——二〇一八年全国教育大会以来大中小学劳动教育发展综述
  新华网教育 2026-12-21 score=10 2026高校科技成果交易会开幕
  教育部     2026-12-21 score=10 以实干实绩把立德树人根本任务落到实处——习近平总书记对高校思想政治工作作出的重要指示鼓舞高校干部师生笃行担当
  教育部     2026-12-21 score=10 固本提能，建强高校思想政治工作队伍
  新华网教育 2026-12-18 score=10 2027研考准备就绪！教育部提醒广大考生诚信考试
  教育部     2026-12-18 score=10 铸魂固本，开创高校立德树人工作新局面
  新华网教育 2026-12-17 score=10 教育部公布2027年全国硕士研究生招生考试违法违规行为举报电话
  教育部     2026-12-17 score=10 任友群会见佛得角教育部长阿纳尔多·布里托
  教育部     2026-12-14 score=10 2026年全国中小学科学教育工作推进会召开
  新华网教育 2026-12-12 score=10 《家庭教育发展“十五五”规划》
  教育部     2026-12-11 score=10 教育部党组学习贯彻中央经济工作会议精神
  教育部     2026-12-11 score=10 中国教育科学论坛（2026）召开
```

### 新闻三源逐个验证

- 中国政府网：JSON 数组 1121 条可正常解析（字段 `TITLE/SUB_TITLE/URL/DOCRELPUBTIME`）；其中 14 天窗口内仅 2 条（均为 12-15，标题不含任何严选关键词，按零命中丢弃）。补充解析 `/zhengce/` 频道页 14 个 `li` 条目（其中 8 条与 JSON 重叠，6 条政策解读为新条目），窗口内命中 2 条（12-12「就业优先」、12-16「宏观政策」），最终保留 2 条。
- 新华网教育：`https://education.news.cn/` 列表解析 57 条（相对/绝对链接均可解析为 `https://education.news.cn/YYYYMMDD/<hash>/c.html` 或 `www.news.cn` 同格式）；窗口内命中 5 条，最终保留 5 条。
- 教育部：`http://www.moe.gov.cn/jyb_xwfb/` 本轮在线重试后成功，解析 52 条，窗口内命中 9 条，最终保留 9 条；若本地超时仍按容错跳过并记入 `meta.sources`（不拖垮其余源）。
- 严选口径未改：零命中关键词的新闻一律丢弃（本轮丢弃 24 条，最终新闻零分=0）。

## 2. 离线样本解析验证

`node fetch.mjs --offline --out dev/offline-test.json --verbose`（与线上同一套解析/打分/去重/窗口逻辑，不发网络请求）：

```text
[fetch] 模式=offline(/home/hatch/workspace/daily-intel/v2/samples) 文件=/home/hatch/workspace/daily-intel/v2/dev/offline-test.json 今天(北京)=2026-12-22 窗口>=2026-12-08
[1/7] 实习僧: OK 60 条 (23ms)
        示例: 人力资源实习生 | 2026-12-22 | https://www.shixiseng.com/intern/inn_uqrkra7mvoua
[2/7] 国家大学生就业服务平台: OK 20 条 (2ms)
        示例: 中央纪委国家监委机关直属单位2027年度公开招聘工作人员公告 | 2026-12-22 | https://www.ncss.cn/student/jobs/GFZLhC5aMdjn2KbSEUJjTX/detail.html
[3/7] 北京市人社局: OK 10 条 (7ms)
        示例: 北京市人力资源和社会保障局关于2026年公开遴选公务员拟遴选人... | 2026-12-18 | https://rsj.beijing.gov.cn/xxgk/tzgg/202612/t20261218_5001420.html
[4/7] 中国政府网: OK 1127 条 (28ms)
        示例: 国务院关于《国家重要江河（太湖）流域防洪规划》的批复 | 2026-12-15 | https://www.gov.cn/zhengce/content/202612/content_7089018.htm
[5/7] 新华网教育: OK 57 条 (3ms)
        示例: 2026年“最美教师”先进事迹 | 2026-09-14 | https://education.news.cn/20260914/816040d3bf2d4ef1b76ae856f540d69d/c.html
[6/7] 教育部: OK 52 条 (2ms)
        示例: 微言教育 | 2013-01-29 | http://www.moe.gov.cn/jyb_sy/sy_wb/201301/t20130129_147290.html
[7/7] 国聘: FAIL 仅 SPA 壳（1203 字节），公开 JSON API 需鉴权（403），按规格放弃
[新闻筛选] 零命中就业/政策/教育关键词丢弃 24 条
[汇总] 抓取源: 6/7 成功；合并前 1326 条；窗口内去重/筛选后 103 条
[教育上限] intern: 教育类 0/68 (0.0%) -> 0/68 (0.0%)，截断 0 条
[教育上限] job: 教育类 8/19 (42.1%) -> 4/15 (26.7%)，截断 4 条
[写入] /home/hatch/workspace/daily-intel/v2/dev/offline-test.json: 99 条 (intern=68 job=15 news=16) 38.9 KB
[完成] 用时 0.1s updatedAt=2026-12-22T11:10:22.544Z
```

离线与在线差异：离线人社局样本只有 10 条招聘相关链接（在线多抓了 `xxgk/gkzp/` 列表页，最终 job=18），故离线 job=15。

### 容错：全部源失败时不写文件

```text
$ node fetch.mjs --offline --samples /tmp/tmp.jaFjJP2TqM --out /tmp/should-not-exist-v3.json
[1/7] 实习僧: FAIL 离线样本缺失: shixiseng.html
[2/7] 国家大学生就业服务平台: FAIL 离线样本缺失: ncss_uptodatejobs.json
[3/7] 北京市人社局: FAIL 离线样本缺失: rsj.html
[4/7] 中国政府网: FAIL 离线样本缺失: gov.json
[5/7] 新华网教育: FAIL 离线样本缺失: xinhua_edu.html
[6/7] 教育部: FAIL 离线样本缺失: moe.html
[7/7] 国聘: FAIL 离线样本缺失: iguopin.html
[汇总] 抓取源: 0/7 成功；合并前 0 条；窗口内去重/筛选后 0 条
[fetch] 全部数据源失败或过滤后 0 条，保留旧 data.json，不写入任何文件。
exit=1
未生成 /tmp/should-not-exist-v3.json
```

## 3. `node selftest.mjs` 真实输出（27/27 通过）

```text
PASS a1 data.json updatedAt 可解析
PASS a2 每条字段齐全且类型合法
PASS a3 id 唯一
PASS a4 url 唯一
      同名不同公司保留：3 组
PASS a5 同标题+同公司唯一（同名不同公司保留）
PASS a6 日期在 14 天内
PASS a7 单文件 < 2MB
PASS a8 meta.sources 结构
PASS a9 至少 3 个成功源
      条数：intern=68 job=18 news=16 合计=102
PASS a10 至少 10 条
PASS a11 三类各 ≥1
      新闻零分=0（新闻共 16 条）
PASS a12 新闻严选零分=0
      教育占比：intern=0/68 (0.0%)，job=5/18 (27.8%)
PASS a13 教育类岗位占比 ≤30%（实习/正式分别）
PASS b0 index.html 逻辑可加载
PASS b1 三类开关全关 → 0 条
PASS b2 关闭实习 → 无 intern
PASS b3 搜索「北京」命中标题/来源/摘要
PASS b4 只看收藏 → 仅收藏 id
PASS b5 fmtDate("2026-12-22") 含 2026
PASS b6 storageKeys 含 fav/read/toggle
PASS c 无超宽固定宽度（<340px 约束）
PASS d 无外部绝对资源引用
PASS e1 sw.js 结构（外壳 cache-first，data network-first）
PASS e2 manifest 合法且相对路径
PASS e3 双图标 PNG 魔数
PASS f workflow 关键项
PASS g fetch.mjs --offline 产出 ≥3 成功源

SELFTEST: 27/27 passed
```

## 4. 前端与 DOM 自测

- `node dev/frontend-test.mjs`：**63/63 passed**（含真实 data.json 烟雾断言 d1–d11：三类齐全、开关过滤、搜索北京、id 唯一、收藏/已读、排序、updatedAt 格式化）。
- `node dev/dom-smoke.mjs`：开关/搜索/收藏/已读/离线缓存回退行为全部符合预期（固定夹具，`ok-mode rows: 3 | counts: 1 1 1 | sources rows: 5`）。

## 5. 说明与限制

- 本地网络与 GitHub Actions 出口不同：本地 6 个可用源均成功；Actions 上若某源网络失败，fetch.mjs 会跳过该源并写入 `meta.sources`（ok:false + error），其余源照常产出；若全部失败则退出码 1 且不覆盖旧 `data.json`。
- 中国政府网 `ZUIXINZHENGCE.json` 本地实测更新停在 2026-12-15（14 天窗口内仅 2 条且零关键词命中），因此同源补充 `/zhengce/` 频道页服务端渲染列表；两处均按 1-3 页/源限速抓取，不绕过任何登录或反爬。
- 新华网教育使用 `https://education.news.cn/`（`www.news.cn/edu/` 的 index.html 为陈旧缓存页，链接停在 2025 年）。
- 教育部本地本轮重试后成功（29.5s）；超时仍保留容错，不会阻断其余源出数。
- 国聘仅有 SPA 壳，公开 `/api/jobs/v3/list` 返回 403（需鉴权），按规格放弃、不硬爬。
- 实习僧与 ncss 列表不返回发布日期，使用抓取日期并标 `dateApprox:true`；其余来源日期取自 URL/页面/JSON。
- 单文件 2MB 上限：超出时按分数从低到高批量截断 `news`，岗位/实习不截断（本次 40.0KB，未触发）。
