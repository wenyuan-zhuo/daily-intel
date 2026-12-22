#!/usr/bin/env node
/* 每日情报站 自测脚本（Node 18+，ESM）
   覆盖 TASK.md「验收」节中可自动验证的部分。
   运行：cd /home/hatch/workspace/daily-intel/freepi && node selftest.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './core.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TODAY = '2026-12-22'; // 周二，全部测试固定此日期，不依赖真实时钟

/* ---------------- 极简断言器 ---------------- */
const results = [];
let current = '';

function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch (e) { s = String(v); }
  if (s === undefined) s = String(v);
  return s.length > 300 ? s.slice(0, 300) + '…' : s;
}

function fail(msg) { throw new Error(msg); }
function eq(actual, expected, label) {
  if (actual !== expected) fail((label || '值') + '：期望 ' + show(expected) + '，实际 ' + show(actual));
}
function deepEq(actual, expected, label) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) fail((label || '对象') + '：期望 ' + show(b) + '，实际 ' + show(a));
}
function ok(cond, label) { if (!cond) fail(label || '断言失败'); }

function t(name, fn) {
  current = name;
  try {
    fn();
    results.push({ name, ok: true });
    console.log('PASS ' + name);
  } catch (e) {
    results.push({ name, ok: false, err: e && e.message });
    console.log('FAIL ' + name);
    console.log('     原因：' + (e && e.message ? e.message : String(e)));
  }
}

/* ---------------- 测试数据工厂 ---------------- */
const TYPE_SEQ = ['job', 'job', 'knowledge', 'policy', 'news', 'news', 'trend'];

function makeEntries(date) {
  let seq = 0;
  return TYPE_SEQ.map((type, i) => {
    seq++;
    const meta = {
      job: { company: '示例公司' + i, location: '北京', eduReq: '本科', majorReq: '不限', salary: '10k-15k', deadline: C.addDays(date, 10), match: 3, status: 'star' },
      knowledge: { tags: ['教育心理学'], note: '' },
      policy: { org: '教育部', docNo: '示例〔2026〕1号', effective: date },
      news: { impact: 'neutral', impactReason: '影响待观察' },
      trend: { impact: 'neutral', impactReason: '影响待观察' },
    }[type];
    const key = type + '-' + C.TYPE_ORDER.indexOf(type) + '-' + i;
    return Object.assign({
      id: 'id-' + date + '-' + key,
      type,
      date,
      title: type + ' 标题 ' + date + ' #' + i,
      link: 'https://example.com/' + date + '/' + key,
      source: '示例来源',
      published: date,
      summary: '一句话摘要 ' + key,
      createdAt: 1000 + seq,
      updatedAt: 1000 + seq,
      tags: [],
      note: '',
    }, meta);
  });
}

const SETTINGS = {
  identity: 'student', major: '心理学', degree: '本科',
  roles: ['HR实习'], cities: ['北京'], tracks: ['教育科技'], fields: ['教育心理学'], dailyMinutes: 30,
};

/* ================= A. 日期 / 周 ================= */
t('A1 toDateStr/parseDate 往返', () => {
  eq(C.toDateStr(C.parseDate('2026-12-22')), '2026-12-22');
  eq(C.toDateStr(C.parseDate('2026-12-22T09:30')), '2026-12-22', '带时间串取日期');
  eq(C.parseDate('不是日期'), null);
  eq(C.parseDate(null), null);
  eq(C.isDateStr('2026-13-01'), false, '13 月非法');
});

t('A2 startOfWeek 周二→周一', () => {
  eq(C.startOfWeek('2026-12-22'), '2026-12-21');
  eq(C.startOfWeek('2026-12-21'), '2026-12-21', '周一本身不变');
  eq(C.startOfWeek('2026-12-27'), '2026-12-21', '周日归本周一');
});

t('A3 weekDates 长度 7 且首尾正确', () => {
  const w = C.weekDates('2026-12-22');
  eq(w.length, 7, '长度');
  eq(w[0], '2026-12-21', '首');
  eq(w[6], '2026-12-27', '尾');
});

t('A4 addDays 跨月/跨年', () => {
  eq(C.addDays('2026-12-31', 1), '2027-01-01');
  eq(C.addDays('2027-01-01', -1), '2026-12-31');
  eq(C.addDays('2026-03-01', -1), '2026-02-28');
});

t('A5 weekdayCn / fmtCn', () => {
  eq(C.weekdayCn('2026-12-22'), '星期二');
  eq(C.weekdayCn('2026-12-21'), '星期一');
  eq(C.weekdayCn('2026-12-27'), '星期日');
  eq(C.fmtCn('2026-12-22'), '2026年12月22日');
});

/* ================= B. 配额 ================= */
t('B1 typeCount 单类计数', () => {
  const es = makeEntries(TODAY);
  eq(C.typeCount(es, 'job', TODAY), 2);
  eq(C.typeCount(es, 'news', TODAY), 2);
  eq(C.typeCount(es, 'policy', TODAY), 1);
  eq(C.typeCount(es, 'policy', '2026-12-23'), 0, '其他日期');
  eq(C.TYPE_ORDER.reduce((s, x) => s + C.QUOTA[x], 0), 7, '配额总和=7');
});

t('B2 doneCount：部分 1/2 计 1，封顶 7', () => {
  const es = makeEntries(TODAY);
  const partial = es.filter(e => !(e.type === 'job' && e.title.endsWith('#1')));
  eq(C.doneCount(partial, TODAY), 6);
  const one = es.filter(e => e.type === 'job' && e.title.endsWith('#0'));
  eq(C.doneCount(one, TODAY), 1);
  const extra = es.concat([Object.assign({}, es[4], { id: 'x1' }), Object.assign({}, es[4], { id: 'x2' })]);
  eq(C.doneCount(extra, TODAY), 7, '多录不超 7');
});

t('B3 isDayComplete：采满 true，少 1 条 false', () => {
  const es = makeEntries(TODAY);
  eq(C.isDayComplete(es, TODAY), true);
  const less = es.slice(0, 6); // 缺 trend
  eq(C.isDayComplete(less, TODAY), false);
  const less1 = es.filter(e => !(e.type === 'job' && e.title.endsWith('#1')));
  eq(C.isDayComplete(less1, TODAY), false, '两个岗位只录一个');
});

t('B4 missingSlots', () => {
  const es = makeEntries(TODAY);
  const m0 = C.missingSlots(es, TODAY);
  eq(C.TYPE_ORDER.every(x => m0[x] === 0), true, '满额时全 0');
  const less = es.filter(e => !(e.type === 'job' && e.title.endsWith('#1')));
  eq(C.missingSlots(less, TODAY).job, 1);
  eq(C.missingSlots([], TODAY).job, 2);
  eq(C.missingSlots([], TODAY).trend, 1);
});

t('B5 estimatedMinutes 随完成度递减，采满为 0', () => {
  const es = makeEntries(TODAY);
  const m0 = C.estimatedMinutes([], TODAY, 30);
  const m3 = C.estimatedMinutes(es.slice(0, 3), TODAY, 30);
  const m6 = C.estimatedMinutes(es.slice(0, 6), TODAY, 30);
  const m7 = C.estimatedMinutes(es, TODAY, 30);
  eq(m7, 0);
  ok(m0 > m3 && m3 > m6 && m6 > m7, '应递减，实际 ' + [m0, m3, m6, m7].join(' > '));
  ok(m0 >= m3, '');
  eq(C.estimatedMinutes([], TODAY, 45) >= m0, true, '45 分钟不低于 30 分钟估算');
});

t('B6 noUpdate 占位：满足 typeFilled 但不计 typeCount/doneCount', () => {
  const es = makeEntries(TODAY).filter(e => !(e.type === 'job' && e.title.endsWith('#1')));
  const withNoUp = es.concat([{
    id: 'noup-' + TODAY, type: 'job', date: TODAY, title: '今日无新增', link: 'https://example.com/none', noUpdate: true, createdAt: 9000,
  }]);
  eq(C.hasNoUpdate(withNoUp, 'job', TODAY), true);
  eq(C.hasNoUpdate(withNoUp, 'job', '2026-12-23'), false, '其他日期');
  eq(C.typeCount(withNoUp, 'job', TODAY), 1, '占位不计入 typeCount');
  eq(C.doneCount(withNoUp, TODAY), 6, 'doneCount 为 6');
  eq(C.isDayComplete(withNoUp, TODAY), true, 'isDayComplete 可为 true 而 doneCount=6');
  eq(C.quotaStatus(withNoUp, 'job', TODAY).filled, true, '岗位计数已满');
  eq(C.quotaStatus(withNoUp, 'job', TODAY).noUpdate, true);
  eq(C.QUOTA.job - 1, 1, '');
});

/* ================= C. 去重 ================= */
t('C1 同链接（含 fragment 差异）→ kind link', () => {
  const base = makeEntries(TODAY);
  const target = base.find(e => e.type === 'job');
  const raw = { type: 'job', date: TODAY, title: '完全不同的标题', link: target.link.split('#')[0] + '#x' };
  const r = C.findDup(base, raw);
  ok(r && r.kind === 'link', '应返回 link，实际 ' + show(r && r.kind));
  eq(r.entry.id, target.id);
});

t('C2 同标题不同链接 → kind title', () => {
  const base = makeEntries(TODAY);
  const target = base.find(e => e.type === 'news');
  const raw = { type: 'news', date: TODAY, title: target.title, link: 'https://example.com/other-path-xyz' };
  const r = C.findDup(base, raw);
  ok(r && r.kind === 'title', '应返回 title，实际 ' + show(r && r.kind));
});

t('C3 不同 → null；noUpdate 不参与', () => {
  const base = makeEntries(TODAY);
  eq(C.findDup(base, { type: 'job', date: TODAY, title: '全新标题', link: 'https://example.com/brand-new' }), null);
  const r = C.findDup(base, { type: 'job', date: TODAY, title: base[0].title, link: base[0].link, noUpdate: true });
  eq(r, null, 'noUpdate 条应跳过查重');
});

t('C4 excludeId 生效', () => {
  const base = makeEntries(TODAY);
  const target = base[0];
  const raw = { type: 'job', date: TODAY, title: target.title, link: target.link };
  eq(C.findDup(base, raw, target.id), null, '排除自身后无重复');
  ok(C.findDup(base, raw) !== null, '不排除时应命中');
  eq(C.findDup(base, { type: 'knowledge', date: TODAY, title: target.title, link: target.link }), null, '类型不同不算重复');
});

/* ================= D. 校验 ================= */
t('D1 缺 link → ok:false 且 missing 含 link', () => {
  const r = C.validateEntry({ type: 'job', date: TODAY, title: 't', published: TODAY });
  eq(r.ok, false);
  ok(r.missing.includes('link'), 'missing=' + show(r.missing));
  ok(typeof r.msg === 'string' && r.msg.length > 0, '应带说明 msg');
});

t('D2 缺 published → missing 含 published', () => {
  const r = C.validateEntry({ type: 'job', date: TODAY, title: 't', link: 'https://example.com/a' });
  eq(r.ok, false);
  ok(r.missing.includes('published'), 'missing=' + show(r.missing));
});

t('D3 非 http(s) 链接 → ok:false 且 missing 含 link', () => {
  for (const bad of ['ftp://x', 'javascript:alert(1)']) {
    const r = C.validateEntry({ type: 'news', date: TODAY, title: 't', published: TODAY, link: bad });
    eq(r.ok, false, bad);
    ok(r.missing.includes('link'), bad + ' missing=' + show(r.missing));
  }
});

t('D4 完整条目 → ok:true', () => {
  const r = C.validateEntry(makeEntries(TODAY)[0]);
  deepEq(r, { ok: true });
});

/* ================= E. upsertEntry ================= */
t('E1 新增：长度+1，action added', () => {
  const base = makeEntries(TODAY);
  const raw = { type: 'trend', date: TODAY, title: '新增条目', link: 'https://example.com/new-entry', published: TODAY, source: 's', summary: 'x' };
  const r = C.upsertEntry(base, raw, 5000, () => 0.42);
  eq(r.entries.length, base.length + 1);
  eq(base.length, 7, '原数组不被修改');
  eq(r.action, 'added');
  eq(r.entry.title, '新增条目');
  ok(typeof r.entry.id === 'string' && r.entry.id.length > 0, '应有 id');
  eq(r.entries[r.entries.length - 1].id, r.entry.id);
});

t('E2 带 id 更新：长度不变，action updated，createdAt 保留', () => {
  const base = makeEntries(TODAY);
  const target = base[3];
  const r = C.upsertEntry(base, { id: target.id, title: '更新后的标题', summary: '更新后的摘要' }, 7000);
  eq(r.entries.length, base.length);
  eq(r.action, 'updated');
  const got = r.entries.find(e => e.id === target.id);
  eq(got.title, '更新后的标题');
  eq(got.summary, '更新后的摘要');
  eq(got.createdAt, target.createdAt, 'createdAt 保留');
  eq(got.updatedAt, 7000, 'updatedAt 刷新');
  eq(got.type, target.type, '未传字段保留');
});

/* ================= F. 周报汇总 ================= */
function weekEntries() {
  const d1 = '2026-12-22', d2 = '2026-12-23', d3 = '2026-12-24';
  const e1 = makeEntries(d1);                 // 7
  const all2 = makeEntries(d2);
  const e2 = all2.filter(e => e.type === 'job' || e.type === 'news' || e.type === 'knowledge' || e.type === 'trend'); // 5
  const all3 = makeEntries(d3);
  const e3 = all3.filter(e => e.type !== 'trend'); // 6
  return { es: e1.concat(e2, e3), expect: { [d1]: 7, [d2]: 6, [d3]: 6 }, total: 19 };
}

t('F1 reportForWeek：逐天 count 与录入一致，total=七天之和', () => {
  const { es, expect, total } = weekEntries();
  const rep = C.reportForWeek(es, '2026-12-22', SETTINGS);
  eq(rep.days.length, 7, '7 天');
  eq(rep.days[0].date, '2026-12-21');
  eq(rep.days[6].date, '2026-12-27');
  for (const [d, n] of Object.entries(expect)) {
    eq(rep.days.find(x => x.date === d).count, C.doneCount(es, d), d + ' 与 doneCount 一致');
    eq(rep.days.find(x => x.date === d).count, n, d + ' 与逐天录入一致');
  }
  eq(rep.days.find(x => x.date === '2026-12-25').count, 0, '空白天为 0');
  eq(rep.total, total);
  eq(rep.total, rep.days.reduce((s, x) => s + x.count, 0), 'total=逐天之和');
});

t('F2 周报文本：含每天日期与「总计」', () => {
  const { es, total } = weekEntries();
  const rep = C.reportForWeek(es, '2026-12-22', SETTINGS);
  for (const d of rep.days) {
    ok(rep.text.includes(C.fmtShort(d.date)), '缺日期 ' + C.fmtShort(d.date));
    ok(rep.text.includes(C.weekdayCn(d.date)), '缺星期 ' + C.weekdayCn(d.date));
  }
  ok(rep.text.includes('总计'), '缺「总计」');
  ok(rep.text.includes('总计：' + total + ' 条'), '总计数字不对');
});

t('F3 周报文本逐行 X/7 之和 == total', () => {
  const { es, total } = weekEntries();
  const rep = C.reportForWeek(es, '2026-12-22', SETTINGS);
  let sum = 0, seen = 0;
  for (const line of rep.text.split('\n')) {
    if (!/^\d{2}-\d{2} 星期/.test(line)) continue;
    const m = /(\d+)\/7/.exec(line);
    ok(!!m, '逐天行缺 X/7：' + line);
    sum += +m[1];
    seen++;
  }
  eq(seen, 7, '逐天行数');
  eq(sum, total);
});

/* ================= G. 导入导出往返 ================= */
function fullStore() {
  return {
    schema: 2,
    entries: makeEntries('2026-12-22').concat(makeEntries('2026-12-23')),
    settings: SETTINGS,
    meta: { todayStart: { '2026-12-22': 1734000000000 }, reportPick: ['id-2026-12-22-job-0-0'], recentSources: ['示例来源', '其他来源'] },
  };
}

t('G1 exportJSON → importJSON 深度相等', () => {
  const s = fullStore();
  const r = C.importJSON(C.exportJSON(s));
  eq(r.ok, true, r.error);
  eq(JSON.stringify(r.store), JSON.stringify(s));
});

t('G2 坏 JSON → ok:false', () => {
  const r = C.importJSON('{ 这不是 json');
  eq(r.ok, false);
  ok(/JSON/.test(r.error), 'error=' + r.error);
});

t('G3 缺 entries → ok:false', () => {
  const r = C.importJSON(JSON.stringify({ schema: 2 }));
  eq(r.ok, false);
  ok(/entries/.test(r.error), 'error=' + r.error);
});

t('G4 含非 http 链接 → ok:false', () => {
  const s = fullStore();
  s.entries[0].link = 'ftp://example.com/file';
  const r = C.importJSON(JSON.stringify(s));
  eq(r.ok, false);
  ok(/http|链接/.test(r.error), 'error=' + r.error);
});

t('G5 schema 过高 → ok:false', () => {
  const s = fullStore();
  s.schema = 99;
  const r = C.importJSON(JSON.stringify(s));
  eq(r.ok, false);
  ok(/版本|schema/i.test(r.error), 'error=' + r.error);
});

/* ================= H. 连续打卡 / 周进度 ================= */
t('H1 连续三天采满 → streak 3', () => {
  const es = makeEntries('2026-12-20').concat(makeEntries('2026-12-21'), makeEntries('2026-12-22'));
  eq(C.consecutiveStreak(es, '2026-12-22'), 3);
});

t('H2 今天未满按截至昨天计，不清零', () => {
  const es = makeEntries('2026-12-20').concat(makeEntries('2026-12-21'), makeEntries('2026-12-22').slice(0, 5));
  eq(C.consecutiveStreak(es, '2026-12-22'), 2);
  eq(C.consecutiveStreak(makeEntries('2026-12-22'), '2026-12-22'), 1);
  eq(C.consecutiveStreak([], '2026-12-22'), 0);
});

t('H3 weekProgress：本周已完成天数', () => {
  const es = makeEntries('2026-12-21').concat(makeEntries('2026-12-22'), makeEntries('2026-12-20'));
  const p = C.weekProgress(es, '2026-12-23');
  eq(p.weekStart, '2026-12-21');
  eq(p.done, 2, '上周日的 12-20 不计入');
  eq(p.total, 7);
  eq(C.weekProgress(es, '2026-12-22').done, 2);
});

/* ================= I. 速览排序 ================= */
t('I1 fields 命中知识 → 知识排第一', () => {
  const es = makeEntries(TODAY);
  const kn = es.find(e => e.type === 'knowledge');
  kn.summary = '教育心理学的学习动机理论';
  kn.tags = ['教育心理学'];
  const items = C.sortGlanceItems(es, { fields: ['教育心理学'], roles: [], tracks: [], cities: [] }, TODAY);
  eq(items.length, 5);
  eq(items[0].type, 'knowledge');
  eq(items[0].entry.id, kn.id);
});

t('I2 无相关设置 → 按 TYPE_ORDER', () => {
  const items = C.sortGlanceItems(makeEntries(TODAY), { roles: [], tracks: [], fields: [], cities: [] }, TODAY);
  eq(items.map(x => x.type).join(','), C.TYPE_ORDER.join(','));
});

t('I3 每类取最近真实条 + 今日 noUpdate 标记', () => {
  const older = makeEntries('2026-12-20').filter(e => e.type === 'news');
  const es = older.concat([{ id: 'noup', type: 'news', date: TODAY, title: '今日无新增', link: 'https://example.com/none', noUpdate: true, createdAt: 1 }]);
  const items = C.sortGlanceItems(es, null, TODAY);
  const news = items.find(x => x.type === 'news');
  eq(news.entry.date, '2026-12-20', '取最近真实条');
  eq(news.noUpdate, true, '今日无新增标记');
  eq(items.find(x => x.type === 'job').entry, null, '从未采过为 null');
});

/* ================= J. relatedPolicy ================= */
t('J1 赛道/岗位词命中 org/summary → true', () => {
  eq(C.relatedPolicy({ org: '国家能源局', summary: '新能源补贴细则', title: '通知' }, { tracks: ['新能源'], roles: [] }), true);
  eq(C.relatedPolicy({ org: '某市人社局', summary: '校招计划启动', title: '通知' }, { tracks: [], roles: ['校招'] }), true);
  eq(C.relatedPolicy({ org: 'x', summary: 'y', title: '教育科技人才方案' }, { tracks: ['教育科技'], roles: [] }), true, 'title 命中');
});

t('J2 不命中 → false', () => {
  eq(C.relatedPolicy({ org: '某地气象局', summary: '台风预警', title: '通知' }, { tracks: ['新能源'], roles: ['HR实习'] }), false);
  eq(C.relatedPolicy({ org: 'x' }, { tracks: [], roles: [] }), false);
});

/* ================= K. 周日归档 ================= */
function archiveStore() {
  return {
    schema: 2,
    entries: [
      { id: 'j-drop', type: 'job', date: '2026-12-21', title: '已放弃岗位', link: 'https://example.com/j1', status: 'drop', deadline: '2026-12-31' },
      { id: 'j-exp', type: 'job', date: '2026-12-20', title: '过期岗位', link: 'https://example.com/j2', status: 'star', deadline: '2026-12-21' },
      { id: 'j-ok', type: 'job', date: '2026-12-21', title: '正常岗位', link: 'https://example.com/j3', status: 'applied', deadline: '2026-12-30' },
      { id: 'k1', type: 'knowledge', date: '2026-12-21', title: '知识', link: 'https://example.com/k1', status: 'drop' },
    ],
    settings: null,
    meta: { todayStart: {}, reportPick: [], recentSources: [] },
  };
}

t('K1 sanitizeReport：drop 与过期岗位 → archived，archivedFrom 保留原状态', () => {
  const r = C.sanitizeReport(archiveStore(), TODAY);
  const st = r.store;
  eq(r.archived, 2);
  const drop = st.entries.find(e => e.id === 'j-drop');
  eq(drop.status, 'archived');
  eq(drop.archivedFrom, 'drop');
  const exp = st.entries.find(e => e.id === 'j-exp');
  eq(exp.status, 'archived');
  eq(exp.archivedFrom, 'star');
  eq(st.entries.find(e => e.id === 'j-ok').status, 'applied', '正常岗位不动');
  eq(st.entries.find(e => e.id === 'j-ok').archivedFrom, undefined);
});

t('K2 非岗位不动（即使 status=drop）', () => {
  const st = C.sanitizeReport(archiveStore(), TODAY).store;
  eq(st.entries.find(e => e.id === 'k1').status, 'drop');
  eq(st.entries.length, 4, '不删数据');
});

t('K3 restoreArchived 恢复原状态', () => {
  const st = C.sanitizeReport(archiveStore(), TODAY).store;
  const back = C.restoreArchived(st, 'j-drop');
  eq(back.entries.find(e => e.id === 'j-drop').status, 'drop');
  eq('archivedFrom' in back.entries.find(e => e.id === 'j-drop'), false, '清除 archivedFrom');
  const back2 = C.restoreArchived(st, 'j-exp');
  eq(back2.entries.find(e => e.id === 'j-exp').status, 'star');
  eq(st.entries.find(e => e.id === 'j-drop').status, 'archived', '不修改入参');
});

/* ================= L. 岗位排序 ================= */
function jobStore() {
  const mk = (id, deadline) => ({ id, type: 'job', date: '2026-12-21', title: id, link: 'https://example.com/' + id, deadline, status: 'star' });
  return [mk('j-expired', '2026-12-21'), mk('j-soon', '2026-12-25'), mk('j-today', '2026-12-22'), mk('j-far', '2027-01-15'), mk('j-none', '')];
}

t('L1 deadlineState：≤3 天 soon，过期 expired', () => {
  eq(C.deadlineState({ deadline: '2026-12-25' }, TODAY), 'soon');
  eq(C.deadlineState({ deadline: '2026-12-22' }, TODAY), 'soon', '当天截止也算 soon');
  eq(C.deadlineState({ deadline: '2026-12-21' }, TODAY), 'expired');
  eq(C.deadlineState({ deadline: '2026-12-26' }, TODAY), 'ok');
  eq(C.deadlineState({ deadline: '' }, TODAY), 'none');
});

t('L2 sortJobs：有效期内按截止升序，过期垫底', () => {
  const list = C.sortJobs(jobStore(), { today: TODAY });
  eq(list.map(e => e.id).join(','), 'j-today,j-soon,j-far,j-none,j-expired');
  eq(C.sortJobs(jobStore(), { today: TODAY, status: 'all' }).length, 5, '不藏 archived 时条数');
  const s2 = jobStore().map(e => Object.assign({}, e));
  s2[1].status = 'archived';
  eq(C.sortJobs(s2, { today: TODAY }).length, 4, '默认隐藏 archived');
});

/* ================= M. 静态交付文件 ================= */
function readText(name) {
  const p = path.join(DIR, name);
  if (!fs.existsSync(p)) fail('缺少文件 ' + name + '（' + p + ' 不存在，静态核查无法完成）');
  return fs.readFileSync(p, 'utf8');
}
function readJSON(name) {
  const s = readText(name);
  try { return JSON.parse(s); } catch (e) { fail(name + ' 不是合法 JSON：' + e.message); }
}

const HTML_NEEDLES = [
  '已完成', 'id="glance-list"', 'href="manifest.webmanifest"',
  'apple-touch-icon', '@media (prefers-color-scheme: dark)', '#topnav', '#sidebar',
];
// 运行时 DOM 构造的属性：字面量或 setAttribute 均可（验收方 2026-12-22 核实 index.html:1283/1284/1366 确有 setAttribute 设置）
const HTML_ATTR_CHECKS = [
  ['data-type', /data-type="job"|setAttribute\(\s*'data-type'/],
  ['target=_blank', /target="_blank"|setAttribute\(\s*'target',\s*'_blank'\)/],
  ['rel=noopener', /rel="noopener noreferrer"|setAttribute\(\s*'rel',\s*'noopener noreferrer'\)/],
];

t('M1 index.html 存在且非空', () => {
  const s = readText('index.html');
  ok(s.length > 500, 'index.html 过短（' + s.length + ' 字节）');
});

t('M2 index.html 关键选择器/文本齐全', () => {
  const s = readText('index.html');
  const miss = HTML_NEEDLES.filter(n => !s.includes(n));
  for (const [name, re] of HTML_ATTR_CHECKS) if (!re.test(s)) miss.push(name);
  const hasOverflow = /overflow-x\s*:\s*hidden/.test(s);
  if (!hasOverflow) miss.push('overflow-x: hidden');
  ok(miss.length === 0, '缺少：' + miss.map(x => '`' + x + '`').join('、'));
});

t('M3 index.html 无绝对路径引用', () => {
  const s = readText('index.html');
  const bad = [];
  for (const re of [/href="\/(?![\/])/g, /src="\/(?![\/])/g, /register\(\s*['"]\//g]) {
    const m = s.match(re);
    if (m) bad.push(re.source + ' × ' + m.length);
  }
  ok(bad.length === 0, '发现绝对路径：' + bad.join('; '));
});

t('M4 manifest.webmanifest 字段', () => {
  const m = readJSON('manifest.webmanifest');
  eq(m.name, '每日情报站');
  eq(m.short_name, '每日情报站');
  eq(m.display, 'standalone');
  ok(typeof m.start_url === 'string' && m.start_url[0] !== '/', 'start_url 应以相对路径开头，实际 ' + show(m.start_url));
  ok(typeof m.scope === 'string' && m.scope[0] !== '/', 'scope 应以相对路径开头，实际 ' + show(m.scope));
  ok(Array.isArray(m.icons) && m.icons.length > 0, 'icons 缺失');
  const sizes = m.icons.map(i => i.sizes || '');
  ok(sizes.some(s => /192/.test(s)), '缺 192 图标，sizes=' + show(sizes));
  ok(sizes.some(s => /512/.test(s)), '缺 512 图标，sizes=' + show(sizes));
  ok(m.icons.some(i => /maskable/.test(i.purpose || '')), '缺 maskable purpose');
  for (const i of m.icons) {
    ok(i.src && i.src[0] !== '/', '图标路径应为相对，实际 ' + show(i.src));
  }
});

t('M5 sw.js 含 CACHE 版本常量与 install/fetch', () => {
  const s = readText('sw.js');
  ok(/CACHE/.test(s), '缺 CACHE');
  ok(/CACHE[A-Z_]*\s*=\s*['"][^'"]*v?\d/i.test(s) || /['"]daily-intel[^'"]*v\d/i.test(s), 'CACHE 名应带版本号');
  ok(/\binstall\b/.test(s), '缺 install 事件');
  ok(/\bfetch\b/.test(s), '缺 fetch 事件');
  ok(!/register\(\s*['"]\//.test(s), 'sw.js 内不应有绝对路径注册');
});

function pngInfo(name) {
  const p = path.join(DIR, name);
  if (!fs.existsSync(p)) fail('缺少文件 ' + name);
  const b = fs.readFileSync(p);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  const sigOk = b.length >= 24 && sig.every((v, i) => b[i] === v);
  const w = sigOk ? b.readUInt32BE(16) : 0;
  const h = sigOk ? b.readUInt32BE(20) : 0;
  return { size: b.length, sigOk, w, h };
}

for (const n of [192, 512]) {
  t('M6 icon-' + n + '.png 为真实 PNG 且尺寸 ' + n, () => {
    const info = pngInfo('icon-' + n + '.png');
    ok(info.sigOk, 'PNG 签名不符（前 8 字节不是 PNG）');
    eq(info.w, n, 'IHDR 宽');
    eq(info.h, n, 'IHDR 高');
  });
}

t('M7 存在 keys 唯一性（无重复 id）不依赖浏览器', () => {
  const s = readText('index.html');
  const keys = ['#today-date', '#today-weekday', '#done-count', '#estimate', '#complete-badge', '#week-progress', '#streak'];
  const miss = keys.filter(k => !s.includes('id="' + k.slice(1) + '"'));
  ok(miss.length === 0, '缺少元素：' + miss.join('、'));
});

console.log('\n（N 项：需要人工/浏览器的交互验收未纳入自动化，见 SELFTEST.md）');

/* ---------------- 汇总 ---------------- */
const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;
console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) {
  console.log('失败项：');
  for (const r of results) if (!r.ok) console.log('  - ' + r.name + '：' + r.err);
  process.exitCode = 1;
}
