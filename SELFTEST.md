# 每日情报站 v2 — SELFTEST 验收记录

日期：2026-12-22（北京时间）
环境：Node v24.22.1（脚本只用 Node 20 内置 API：`fetch`、`AbortController`、`node:crypto` 等，零第三方依赖）
目录：`/home/hatch/workspace/daily-intel/v2`

## 0. 已有文件核对与最小修正

逐项对照 `../TASK2.md`：

| 交付物 | 状态 | 核对结论 |
|---|---|---|
| index.html | 已有，最小修正 1 处 | 三开关/搜索/收藏/已读/时间与计数/错误与离线提示/深色/375px 均符合；SW 注册条件补 `location.protocol &&` 判空（见下） |
| selftest.mjs | 已有 | 与规格一致，未改 |
| sw.js | 已有 | 外壳 cache-first + 后台再验证，data.json network-first（`cache:'no-store'`），离线回退缓存，未改 |
| manifest.webmanifest | 已有 | 相对路径、standalone、any+maskable 图标，未改 |
| icon-192.png / icon-512.png | 已有 | 与 `assets/` 原件逐字节一致（`cmp` 通过） |
| .github/workflows/fetch.yml | 已有 | cron `0 23,11 * * *`、workflow_dispatch、contents: write、bot 身份提交、fetch.mjs --verbose、artifact，未改 |
| fetch.mjs | 本次新建 | Node 无依赖；6 源独立容错；合并旧数据 14 天窗口；打分/去重/2MB 新闻截断；全失败不覆盖旧 data.json |
| data.json | 本次实跑生成 | 114 条（intern 25 / job 23 / news 66），40,195 字节 |
| SELFTEST.md | 本次新建 | 本文 |

最小修正：首轮 `node selftest.mjs` 的 `b0` 失败——`selftest.mjs` 的 vm 沙箱里 `location` 对象没有 `protocol` 字段，`index.html` 末尾 `location.protocol.indexOf('http')` 抛错，导致导出捕获中断。在 `index.html` 中改为 `location.protocol && location.protocol.indexOf('http') === 0`（一行判空）后 `b0` 通过，真实浏览器行为不变。

另：为离线验证 ncss 的 JSONP 接口解析，把 2026-12-22 实时抓到的两份真实接口响应保存为 `samples/ncss_uptodatejobs.json`、`samples/ncss_internships.json`（各 10 条）。

## 1. 本地实跑 `node fetch.mjs --verbose`（真实网络，生成 data.json）

说明：本地网络 2026-12-22 实测 5 个可用源均可达（实习僧/国家大学生就业服务平台/北京市人社局/中国政府网/新华网）；国聘仅为 1.5KB SPA 壳，探测 `/api/jobs/v3/list` 返回 403（需鉴权），按 TASK2「找不到公开 JSON API 就放弃，不要硬爬」记为失败源，不硬爬。各源每天请求：实习僧 1 页、ncss 首页+2 个列表接口共 3 次、人社局 2 页、中国政府网 2 次（列表页+JSON）、新华网 1 页、国聘 1 页，请求间隔 ≥1.1s、浏览器 UA。

真实输出：

```text
$ node fetch.mjs --verbose
[fetch] 模式=online 文件=/home/hatch/workspace/daily-intel/v2/data.json 今天(北京)=2026-12-22 窗口>=2026-12-08
[1/6] 实习僧: OK 15 条 (2450ms)
        示例: 视频审核实习生(A102882) | 2026-12-22 | https://www.shixiseng.com/intern/inn_iq2sfdc5j9ga
[2/6] 国家大学生就业服务平台: OK 20 条 (3237ms)
        示例: 中央纪委国家监委机关直属单位2027年度公开招聘工作人员公告 | 2026-12-22 | https://www.ncss.cn/student/jobs/GFZLhC5aMdjn2KbSEUJjTX/detail.html
[3/6] 北京市人社局: OK 22 条 (2864ms)
        示例: 首都医科大学附属北京妇产医院面向2027年应届毕业生（含社会人员）公开招聘公告 | 2026-12-22 | https://rsj.beijing.gov.cn/xxgk/gkzp/202612/t20261222_5010316.html
[4/6] 中国政府网: OK 1121 条 (2219ms)
        示例: 国务院关于《国家重要江河（太湖）流域防洪规划》的批复 | 2026-12-15 | https://www.gov.cn/zhengce/content/202612/content_7089018.htm
[5/6] 新华网: OK 80 条 (966ms)
        示例: 今日主角 | “敬二舅”刷屏：平凡之光，大有力量 | 2022-07-28 | http://www.news.cn/comments/20220728/b8859a78ad1743aeba8fdeadff3651bb/c.html
[6/6] 国聘: FAIL 仅 SPA 壳（1203 字节），公开 JSON API 需鉴权（403），按规格放弃
[合并] 旧数据 114 条参与合并（14 天窗口内保留）
[汇总] 抓取源: 5/6 成功；合并前 1372 条；窗口内去重后 114 条
[写入] /home/hatch/workspace/daily-intel/v2/data.json: 114 条 (intern=25 job=23 news=66) 39.3 KB
[完成] 用时 13.6s updatedAt=2026-12-22T10:22:44.862Z
```

注：日志中的「OK N 条」是该源解析到的原始条数（人社局 22、中国政府网 1121、新华网 80），随后按「最近 14 天」窗口过滤并去重；`data.json` 的 `meta.sources[].count` 记录的是最终保留条数（15/20/13/2/64/0，相加 = 114）。

### data.json 条数统计

```text
size_bytes   : 40195  (39.3 KB，< 2MB)
updatedAt    : 2026-12-22T10:22:44.862Z
total        : 114
types        : intern=25  job=23  news=66
sources(kept): 实习僧=15  国家大学生就业服务平台=20  北京市人社局=13  中国政府网=2  新华网=64
sources(meta): 实习僧 ok 15 | 国家大学生就业服务平台 ok 20 | 北京市人社局 ok 13 |
               中国政府网 ok 2 | 新华网 ok 64 | 国聘 fail 0 (SPA 壳，公开 API 403)
date range   : 2026-12-09 ~ 2026-12-22
dateApprox   : 35 条（实习僧 + ncss 列表无发布日期，标 dateApprox:true）
有 summary   : 48 条
id           : 链接 sha256 前 16 位；规范化 URL 与规范化标题均唯一
```

## 2. 离线样本解析验证（samples/）

`node fetch.mjs --offline --out dev/offline-test.json --verbose` 用 `samples/` 中保存的源站样本走同一套解析/打分/去重/窗口逻辑（不发网络请求）：

```text
[fetch] 模式=offline(/home/hatch/workspace/daily-intel/v2/samples) 文件=/home/hatch/workspace/daily-intel/v2/dev/offline-test.json 今天(北京)=2026-12-22 窗口>=2026-12-08
[1/6] 实习僧: OK 15 条 (23ms)
        示例: OGV用户产品实习生 | 2026-12-22 | https://www.shixiseng.com/intern/inn_2bxvg7pglawy
[2/6] 国家大学生就业服务平台: OK 20 条 (1ms)
        示例: 中央纪委国家监委机关直属单位2027年度公开招聘工作人员公告 | 2026-12-22 | https://www.ncss.cn/student/jobs/GFZLhC5aMdjn2KbSEUJjTX/detail.html
[3/6] 北京市人社局: OK 10 条 (7ms)
        示例: 北京市人力资源和社会保障局关于2026年公开遴选公务员拟遴选人... | 2026-12-18 | https://rsj.beijing.gov.cn/xxgk/tzgg/202612/t20261218_5001420.html
[4/6] 中国政府网: OK 1121 条 (16ms)
        示例: 国务院关于《国家重要江河（太湖）流域防洪规划》的批复 | 2026-12-15 | https://www.gov.cn/zhengce/content/202612/content_7089018.htm
[5/6] 新华网: OK 80 条 (3ms)
        示例: 今日主角 | “敬二舅”刷屏：平凡之光，大有力量 | 2022-07-28 | http://www.news.cn/comments/20220728/b8859a78ad1743aeba8fdeadff3651bb/c.html
[6/6] 国聘: FAIL 仅 SPA 壳（1203 字节），公开 JSON API 需鉴权（403），按规格放弃
[汇总] 抓取源: 5/6 成功；合并前 1246 条；窗口内去重后 110 条
[写入] /home/hatch/workspace/daily-intel/v2/dev/offline-test.json: 110 条 (intern=25 job=19 news=66) 37.6 KB
[完成] 用时 0.1s updatedAt=2026-12-22T10:22:44.989Z
```

离线与在线的差异符合预期：离线样本中人社局首页样本只有 10 条招聘相关链接（在线多抓了 `xxgk/gkzp/` 列表页，共 22 条），因此离线 job=19（在线 job=23）。

### 容错：全部源失败时不写文件

```text
$ node fetch.mjs --offline --samples /tmp/empty-samples --out /tmp/should-not-exist.json
[1/6] 实习僧: FAIL 离线样本缺失: shixiseng.html
[2/6] 国家大学生就业服务平台: FAIL 离线样本缺失: ncss_uptodatejobs.json
[3/6] 北京市人社局: FAIL 离线样本缺失: rsj.html
[4/6] 中国政府网: FAIL 离线样本缺失: gov.json
[5/6] 新华网: FAIL 离线样本缺失: news.html
[6/6] 国聘: FAIL 仅 SPA 壳（1203 字节），公开 JSON API 需鉴权（403），按规格放弃
[汇总] 抓取源: 0/6 成功；合并前 0 条；窗口内去重后 0 条
[fetch] 全部数据源失败或过滤后 0 条，保留旧 data.json，不写入任何文件。
exit=1
$ ls /tmp/should-not-exist.json
ls: cannot access '/tmp/should-not-exist.json': No such file or directory
```

## 3. `node selftest.mjs` 真实输出（25/25 通过）

```text
PASS a1 data.json updatedAt 可解析
PASS a2 每条字段齐全且类型合法
PASS a3 id 唯一
PASS a4 url 唯一
PASS a5 规范化标题唯一
PASS a6 日期在 14 天内
PASS a7 单文件 < 2MB
PASS a8 meta.sources 结构
PASS a9 至少 3 个成功源
      条数：intern=25 job=23 news=66 合计=114
PASS a10 至少 10 条
PASS a11 三类各 ≥1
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

SELFTEST: 25/25 passed
```

## 4. 前端逻辑 Node 自测（`dev/frontend-test.mjs`，63/63 通过）

覆盖三开关、搜索（标题/来源、大小写）、收藏过滤、已读、localStorage 键名、日期格式化、稳定排序，外加对真实 `data.json` 的烟雾断言（d1–d11）：

```text
PASS b1 intern off → 0 intern
PASS b2 only intern → 2
PASS b3 search 北京 matches titles (2)
PASS b4 search by source works
PASS b5 search case-insensitive
PASS b6 favorites filter works
PASS b7 toggle + search combine
PASS b8 no match → empty array
PASS b9 toggleCategory flips intern
PASS b10 toggleCategory defaults others to on
PASS b11 toggleCategory ignores unknown key
PASS b12 toggleFav add then remove
PASS b13 toggleFav does not mutate input
PASS b14 markRead adds id
PASS b15 markRead idempotent (single entry)
PASS b16 markRead caps at 5000
PASS b17 storageKeys names
PASS b18 fmtDate YYYY-MM-DD HH:mm
PASS b19 fmtDate empty → empty
PASS b20 scoreSort desc + stable
PASS d1 data.json parses
PASS d2 data.json has items
PASS d3 filterItems(all on) renders all items
PASS d4 all three types present
PASS d5 intern off on real data → 0 intern
PASS d6 search 北京 on real data
PASS d7 ids unique
PASS d8 favorites on real data
PASS d9 markRead on real id
PASS d10 scoreSort returns same length / same set
PASS d11 updatedAt formatted
FRONTEND-TEST: 63/63 passed
```

DOM 烟雾测试（`node dev/dom-smoke.mjs`，固定夹具）确认开关/搜索/收藏/已读/离线缓存回退行为：

```text
ok-mode rows: 3 | updated: 2026-12-22 17:05 | counts: 1 1 1 | sources rows: 5
row meta: 实习 实习僧  ·  2026-12-21 || 正式 rsj  ·  2026-12-20 约 || 新闻 gov  ·  2026-12-19
intern off → rows: 2 aria-checked: false
search 北京 → rows: 1 empty: "" hidden: true
no match → rows: 0 empty: "没有匹配的条目" hidden: false
all off → rows: 0 empty: "已隐藏全部类别"
star pressed: true ★
favOnly → rows: 1
after open → row is-read: true
fail, no cache → error hidden: false banner hidden: true | msg: 无法获取最新数据（network down）。请
fail, cache hit → rows: 2 banner hidden: false | banner: 离线缓存 · 数据日期 2026-12-21
```

## 5. 说明与限制

- 本地网络与 GitHub Actions 出口不同：本次本地 5 个可用源全部 200 并有数据；Actions 上若某源网络失败，fetch.mjs 会跳过该源并写入 `meta.sources`（ok:false + error），其余源照常产出；若全部失败则退出码 1 且不覆盖旧 `data.json`（workflow 的提交步骤随之跳过）。
- 国聘仅有 SPA 壳，公开 `/api/jobs/v3/list` 探测返回 403（账号/权限），按规格放弃、不硬爬。
- 实习僧与 ncss 接口不返回发布日期，按规格使用抓取日期并标 `dateApprox:true`；其余来源日期取自 URL/页面（人社局 `tYYYYMMDD_*.html`、新华网 `/YYYYMMDD/`、中国政府网 `DOCRELPUBTIME`）。
- 单文件 2MB 上限：超出时按分数从低到高批量截断 `news`，岗位/实习不截断（本次 39.3KB，未触发）。
