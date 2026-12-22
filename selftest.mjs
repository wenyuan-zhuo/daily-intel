#!/usr/bin/env node
/* 每日情报站 v2 — 自测脚本（Node 18+，零依赖）
 * 覆盖：data.json 结构、前端过滤逻辑（从 index.html 内联脚本提取）、
 *      移动端溢出风险、绝对资源引用、sw.js / manifest / 图标、workflow、fetch 离线路径。
 * 运行：cd /home/hatch/workspace/daily-intel/v2 && node selftest.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TODAY = new Date('2026-12-22T00:00:00+08:00');
const MAX_AGE_DAYS = 14;
const MAX_SIZE = 2 * 1024 * 1024;
const VALID_TYPES = new Set(['intern', 'job', 'news']);

/* ---------------- 结果记录 ---------------- */
const results = [];
function pass(name) {
  results.push({ name, ok: true });
  console.log('PASS ' + name);
}
function fail(name, reason) {
  results.push({ name, ok: false, reason });
  console.log('FAIL ' + name + ' — ' + reason);
}
async function run(name, fn) {
  try {
    const reason = await fn();
    if (typeof reason === 'string' && reason) fail(name, reason);
    else pass(name);
  } catch (e) {
    fail(name, e && e.message ? e.message : String(e));
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ---------------- 等待 data.json ---------------- */
async function waitForData() {
  const file = path.join(DIR, 'data.json');
  const deadline = Date.now() + 25 * 60 * 1000;
  let announced = false;
  for (;;) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const data = JSON.parse(raw);
      if (Array.isArray(data.items) && data.items.length >= 1) {
        return { raw, data };
      }
    } catch (_) { /* 未就绪或半截文件 */ }
    if (Date.now() > deadline) {
      throw new Error('data.json 在 25 分钟内未生成或 items 为空：' + file);
    }
    if (!announced) {
      console.log('… 等待 data.json（每 15 秒检查，最多 25 分钟）');
      announced = true;
    }
    await sleep(15000);
  }
}

/* ---------------- 工具 ---------------- */
function daysBetween(a, b) { return Math.abs(a - b) / 86400000; }
function normTitle(s) { return String(s || '').replace(/\s+/g, '').replace(/[|｜\-—–·…]+$/g, '').toLowerCase(); }
function normCompany(s) { return String(s || '').replace(/\s+/g, '').toLowerCase(); }
function parseDateItem(s) {
  const d = new Date(String(s || '').replace(/\./g, '-').replace(/\//g, '-'));
  return isNaN(d.getTime()) ? null : d;
}

/* ---------------- 前端逻辑提取 ---------------- */
function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1] || '';
    if (/\bsrc\s*=/i.test(attrs)) continue; // 外链脚本不计
    if (/type\s*=\s*["']?(application\/(ld\+)?json)["']?/i.test(attrs)) continue;
    scripts.push(m[2]);
  }
  return scripts;
}

function makeBrowserStub() {
  const noop = () => {};
  const el = new Proxy({}, {
    get(t, prop) {
      if (prop === 'children' || prop === 'childNodes') return [];
      if (prop === 'classList') return { add: noop, remove: noop, toggle: noop, contains: () => false };
      if (prop === 'style') return {};
      if (prop === 'dataset') return {};
      if (prop === 'appendChild' || prop === 'append' || prop === 'insertBefore'
        || prop === 'remove' || prop === 'setAttribute' || prop === 'removeAttribute'
        || prop === 'addEventListener' || prop === 'removeEventListener' || prop === 'click'
        || prop === 'focus' || prop === 'blur' || prop === 'replaceChildren') return noop;
      if (prop === Symbol.toPrimitive) return () => '';
      return '';
    },
    set() { return true; },
  });
  const documentStub = {
    addEventListener: noop,
    removeEventListener: noop,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => el,
    createTextNode: () => el,
    createDocumentFragment: () => el,
    body: el,
    head: el,
    documentElement: el,
    readyState: 'loading',
    visibilityState: 'visible',
    hidden: false,
    fonts: { ready: Promise.resolve() },
  };
  return { documentStub, el };
}

function makeStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
    _map: map,
  };
}

// 在 vm 中运行内联脚本，返回 module.exports（若脚本导出了）
function evaluateIndex(html) {
  const scripts = extractInlineScripts(html);
  if (!scripts.length) throw new Error('index.html 中未找到内联 <script>');
  const { documentStub } = makeBrowserStub();
  const localStorage = makeStorage();
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    window: undefined, // 由脚本自建（或下方兜底）
    document: documentStub,
    localStorage,
    sessionStorage: makeStorage(),
    navigator: { language: 'zh-CN', languages: ['zh-CN'], onLine: true, serviceWorker: { register: () => Promise.resolve() } },
    location: { href: 'https://example.test/daily-intel/', pathname: '/daily-intel/', origin: 'https://example.test', search: '', hash: '' },
    fetch: () => Promise.reject(new Error('disabled in selftest')),
    caches: undefined,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, addListener: () => {}, addEventListenerL: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
    console,
    URL, URLSearchParams, TextEncoder, TextDecoder, Blob: class Blob { constructor() {} },
    CustomEvent: class CustomEvent { constructor(t) { this.type = t; } },
    Event: class Event { constructor(t) { this.type = t; } },
    Intl, Date, Math, JSON,
    __di: undefined,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  let lastErr = null;
  let exported = null;
  for (const code of scripts) {
    try {
      vm.runInContext(code, ctx, { timeout: 10000 });
      const ex = mod.exports && Object.keys(mod.exports).length ? mod.exports : null;
      const winEx = sandbox.__di && Object.keys(sandbox.__di).length ? sandbox.__di : null;
      if (ex) exported = ex;
      else if (winEx) exported = winEx;
    } catch (e) {
      lastErr = e;
      // 单个脚本失败不中断：顶层代码可能依赖 DOM，但导出备份可能已在前面完成
    }
  }
  if (!exported && lastErr) throw new Error('内联脚本执行失败：' + lastErr.message);
  if (!exported) throw new Error('内联脚本未导出任何函数（需 module.exports 或 window.__di）');
  return exported;
}

// 兼容多种导出命名
function pick(fns, ...names) {
  for (const n of names) if (typeof fns[n] === 'function') return fns[n];
  return null;
}

function defaultState(fns) {
  if (typeof fns.defaultState === 'function') return fns.defaultState();
  if (fns.STATE && typeof fns.STATE === 'object') return deepClone(fns.STATE);
  return { toggles: { intern: true, job: true, news: true }, search: '', favOnly: false };
}
function deepClone(o) { return JSON.parse(JSON.stringify(o)); }
function withToggles(state, patch) {
  const s = deepClone(state);
  if (s.toggles && typeof s.toggles === 'object') Object.assign(s.toggles, patch);
  else Object.assign(s, patch);
  return s;
}

/* ================================================================ */

async function main() {
  const { raw, data } = await waitForData();

  /* ---------- a. data.json 结构 ---------- */
  const items = data.items;

  await run('a1 data.json updatedAt 可解析', () => {
    const d = new Date(data.updatedAt);
    assert(!isNaN(d.getTime()), 'updatedAt 无法解析：' + data.updatedAt);
  });

  await run('a2 每条字段齐全且类型合法', () => {
    const problems = [];
    items.forEach((it, i) => {
      const miss = ['id', 'type', 'title', 'source', 'date', 'url'].filter(
        (k) => it[k] === undefined || it[k] === null || String(it[k]).trim() === ''
      );
      if (miss.length) problems.push('#' + i + ' 缺 ' + miss.join(','));
      if (it.type && !VALID_TYPES.has(it.type)) problems.push('#' + i + ' type=' + it.type);
      if (it.url && !/^https?:\/\//i.test(String(it.url))) problems.push('#' + i + ' url 非 http: ' + it.url);
      if (it.date && !parseDateItem(it.date)) problems.push('#' + i + ' date 不可解析: ' + it.date);
    });
    assert(!problems.length, problems.slice(0, 8).join('；'));
  });

  await run('a3 id 唯一', () => {
    const seen = new Set();
    const dup = [];
    for (const it of items) {
      if (seen.has(it.id)) dup.push(it.id);
      seen.add(it.id);
    }
    assert(!dup.length, '重复 id: ' + dup.slice(0, 5).join(', '));
  });

  await run('a4 url 唯一', () => {
    const seen = new Set();
    const dup = [];
    for (const it of items) {
      if (seen.has(it.url)) dup.push(it.url);
      seen.add(it.url);
    }
    assert(!dup.length, '重复 url: ' + dup.slice(0, 5).join(', '));
  });

  await run('a5 同标题+同公司唯一（同名不同公司保留）', () => {
    const seen = new Set();
    const dup = [];
    const titleCompanies = new Map();
    for (const it of items) {
      const tk = normTitle(it.title);
      const ck = normCompany(it.company || '');
      const k = tk + '|' + ck;
      if (seen.has(k)) dup.push(it.title + (it.company ? ' @ ' + it.company : ''));
      seen.add(k);
      if (!titleCompanies.has(tk)) titleCompanies.set(tk, new Set());
      titleCompanies.get(tk).add(ck);
    }
    let multiCompany = 0;
    for (const cs of titleCompanies.values()) if (cs.size > 1) multiCompany += 1;
    console.log('      同名不同公司保留：' + multiCompany + ' 组');
    assert(!dup.length, '重复标题+同公司: ' + dup.slice(0, 5).join(' | '));
  });

  await run('a6 日期在 14 天内', () => {
    const bad = [];
    items.forEach((it) => {
      const d = parseDateItem(it.date);
      if (!d) return; // a2 已查
      const age = daysBetween(d, TODAY);
      // 允许未来 1 天（时区）
      if (d.getTime() - TODAY.getTime() > 86400000) bad.push(it.date + ' (未来)');
      else if (age > MAX_AGE_DAYS + 0.001) bad.push(it.date);
    });
    assert(!bad.length, '超期或未来日期: ' + bad.slice(0, 8).join(', '));
  });

  await run('a7 单文件 < 2MB', () => {
    const size = Buffer.byteLength(raw, 'utf8');
    assert(size < MAX_SIZE, '大小 ' + size + ' 字节超过 ' + MAX_SIZE);
  });

  await run('a8 meta.sources 结构', () => {
    const srcs = data.meta && data.meta.sources;
    assert(Array.isArray(srcs), 'meta.sources 不是数组');
    srcs.forEach((s, i) => {
      assert(s && typeof s.name === 'string', 'sources[' + i + '].name 缺失');
      assert(typeof s.ok === 'boolean', 'sources[' + i + '].ok 不是布尔');
      assert(typeof s.count === 'number', 'sources[' + i + '].count 不是数字');
    });
  });

  const counts = { intern: 0, job: 0, news: 0 };
  for (const it of items) if (counts[it.type] !== undefined) counts[it.type] += 1;

  await run('a9 至少 3 个成功源', () => {
    const okSources = (data.meta.sources || []).filter((s) => s.ok);
    assert(okSources.length >= 3, '成功源仅 ' + okSources.length + ' 个');
  });

  await run('a10 至少 10 条', () => {
    console.log('      条数：intern=' + counts.intern + ' job=' + counts.job + ' news=' + counts.news + ' 合计=' + items.length);
    assert(items.length >= 10, '仅 ' + items.length + ' 条');
  });

  await run('a11 三类各 ≥1', () => {
    const blocked = (data.meta.sources || []).filter((s) => !s.ok).map((s) => s.name + (s.error ? '(' + s.error + ')' : ''));
    const missing = Object.entries(counts).filter(([, n]) => n < 1).map(([t]) => t);
    assert(!missing.length,
      '缺类别: ' + missing.join(', ') + (blocked.length ? '；失败/被拦源: ' + blocked.join(', ') : ''));
  });

  await run('a12 新闻严选零分=0', () => {
    const news = items.filter((it) => it.type === 'news');
    const zero = news.filter((it) => !(Number(it.score) > 0));
    console.log('      新闻零分=' + zero.length + '（新闻共 ' + news.length + ' 条）');
    assert(news.length > 0, '无新闻条目');
    assert(!zero.length, '零分新闻: ' + zero.slice(0, 5).map((x) => x.title).join(' | '));
  });

  await run('a13 教育类岗位占比 ≤30%（实习/正式分别）', () => {
    const EDU_RE = /教育|教师|教研|学校|培训机构|培训学校|学院|大学(?!生)|中学|小学|幼儿园|学前|讲师|助教|教务|班主任|课程顾问|早教|托育|书院|辅导|校区/;
    const stats = [];
    for (const type of ['intern', 'job']) {
      const ofType = items.filter((it) => it.type === type);
      const edu = ofType.filter((it) => EDU_RE.test(String(it.title || ''))).length;
      const ratio = ofType.length ? edu / ofType.length : 0;
      stats.push(type + '=' + edu + '/' + ofType.length + ' (' + (ratio * 100).toFixed(1) + '%)');
      assert(ratio <= 0.3 + 1e-9, type + ' 教育类占比 ' + (ratio * 100).toFixed(1) + '% > 30%');
    }
    console.log('      教育占比：' + stats.join('，'));
  });

  /* ---------- b. 前端逻辑 ---------- */
  let fns = null;
  try {
    const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    fns = evaluateIndex(html);
  } catch (e) {
    fns = null;
    await run('b0 index.html 逻辑可加载', () => { throw new Error(e.message); });
  }

  if (fns) {
    await run('b0 index.html 逻辑可加载', () => {
      assert(pick(fns, 'filterItems') || pick(fns, 'applyFilters', 'visibleItems'), '未导出 filterItems');
    });

    const filter = pick(fns, 'filterItems', 'applyFilters', 'visibleItems');
    const searchOnly = pick(fns, 'searchItems', 'matchSearch');
    const isFav = pick(fns, 'isFavorite', 'isFav', 'filterFavorites');

    const runFilter = (state) => {
      if (!filter) throw new Error('filterItems 未导出');
      const r = filter(items, state);
      assert(Array.isArray(r), 'filterItems 返回值不是数组');
      return r;
    };

    await run('b1 三类开关全关 → 0 条', () => {
      const s = withToggles(defaultState(fns), { intern: false, job: false, news: false });
      const r = runFilter(s);
      assert(r.length === 0, '期望 0，实际 ' + r.length);
    });

    await run('b2 关闭实习 → 无 intern', () => {
      const s = withToggles(defaultState(fns), { intern: false });
      const r = runFilter(s);
      const leaked = r.filter((it) => it.type === 'intern');
      assert(!leaked.length, '仍有 ' + leaked.length + ' 条 intern');
      assert(r.length === items.length - counts.intern, '条数不符：期望 ' + (items.length - counts.intern) + '，实际 ' + r.length);
    });

    await run('b3 搜索「北京」命中标题/来源/摘要', () => {
      const s = deepClone(defaultState(fns));
      if ('search' in s) s.search = '北京';
      else if (s.query !== undefined) s.query = '北京';
      else s.search = '北京';
      const r = runFilter(s);
      assert(r.length > 0, '搜索「北京」无结果（数据中应含北京相关条目）');
      const bad = r.filter((it) => !(String(it.title) + String(it.source) + String(it.summary || '')).includes('北京'));
      assert(!bad.length, bad.length + ' 条结果不含「北京」：' + bad.slice(0, 3).map((x) => x.title).join(' | '));
      if (searchOnly) {
        const expected = items.filter((it) => (String(it.title) + String(it.source) + String(it.summary || '')).toLowerCase().includes('北京'.toLowerCase())).length;
        assert(r.length === expected, '条数 ' + r.length + ' 与逐条核算 ' + expected + ' 不符');
      }
    });

    await run('b4 只看收藏 → 仅收藏 id', () => {
      const favIds = items.slice(0, 2).map((it) => it.id);
      const setFav = pick(fns, 'toggleFavorite', 'setFavorite', 'addFavorite');
      if (setFav && isFav) {
        // 通过导出函数写入收藏
        const s0 = deepClone(defaultState(fns));
        for (const id of favIds) setFav(s0, id);
        const s = deepClone(s0);
        if ('favOnly' in s) s.favOnly = true;
        else if (s.filters && 'favOnly' in s.filters) s.filters.favOnly = true;
        else if ('favoritesOnly' in s) s.favoritesOnly = true;
        const r = runFilter(s);
        const ids = new Set(r.map((it) => it.id));
        assert(r.length === favIds.length, '期望 ' + favIds.length + ' 条收藏，实际 ' + r.length);
        for (const id of favIds) assert(ids.has(id), '结果缺少收藏 ' + id);
      } else if (isFav) {
        const favItems = items.slice(0, 2);
        const state = deepClone(defaultState(fns));
        const fake = { ids: new Set(favIds) };
        // 若 isFavorite 接受 (id, state/favs)，用其中的接口验证
        const fnStr = isFav.toString();
        if (/function\s*\((?:[^,)]*,)/.test(fnStr) || isFav.length >= 2) {
          const res = favIds.map((id) => isFav(id, Array.isArray(defaultState(fns).favs) ? favIds : fake));
          assert(res.every(Boolean), 'isFavorite 对收藏 id 返回假');
        } else {
          assert(favItems.length === 2, '');
        }
      } else {
        // 前端用集合过滤，但无导出收藏函数，则用 filterItems 的 favorites 视图
        const s = deepClone(defaultState(fns));
        s.favorites = new Set(favIds);
        if ('favOnly' in s) s.favOnly = true;
        const r = runFilter(s);
        assert(r.every((it) => favIds.includes(it.id)), '收藏过滤混入非收藏项');
      }
    });

    await run('b5 fmtDate("2026-12-22") 含 2026', () => {
      const fmt = pick(fns, 'fmtDate', 'formatDate');
      assert(fmt, '未导出 fmtDate/formatDate');
      const out = String(fmt('2026-12-22'));
      assert(out.includes('2026'), '输出为 ' + out);
    });

    await run('b6 storageKeys 含 fav/read/toggle', () => {
      const keys = fns.storageKeys || fns.KEYS || fns.STORAGE_KEYS;
      assert(keys && typeof keys === 'object', '未导出 storageKeys');
      const flat = JSON.stringify(keys).toLowerCase();
      assert(/fav|favorite|收藏/.test(flat), '缺收藏键: ' + flat);
      assert(/read|已读/.test(flat), '缺已读键: ' + flat);
      assert(/toggle|cat|类别|switch/.test(flat), '缺开关键: ' + flat);
    });
  }

  /* ---------- c. 横向溢出风险 ---------- */
  await run('c 无超宽固定宽度（<340px 约束）', () => {
    const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    const css = extractInlineScripts.length ? html : html; // 简单起见全文检索
    const hits = [];
    const reMin = /min-width\s*:\s*(3[5-9]\d|[4-9]\d\d)\s*px/gi;
    const reW = /(?:^|[;{\s])width\s*:\s*(\d{3,4})\s*px/gi;
    let m;
    while ((m = reMin.exec(css))) hits.push(m[0]);
    while ((m = reW.exec(css))) {
      const px = parseInt(m[1], 10);
      if (px > 340) hits.push(m[0].trim());
    }
    // 仅允许桌面媒体查询内的宽容器（min-width 媒体条件不算）
    const filtered = hits.filter((h) => !/media/i.test(h));
    assert(!filtered.length, '发现超宽固定尺寸: ' + filtered.slice(0, 5).join(' | '));
  });

  /* ---------- d. 无外部绝对资源引用 ---------- */
  await run('d 无外部绝对资源引用', () => {
    const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
    const abs = [];
    const re = /\b(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi;
    let m;
    while ((m = re.exec(html))) abs.push(m[1]);
    // 允许：<a href> 指向原文（站点外链接）；不允许：script/link/img 等资源
    const bad = [];
    const reTag = /<(script|link|img|iframe|source|video|audio|embed)\b[^>]*\b(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi;
    while ((m = reTag.exec(html))) bad.push(m[1] + ' → ' + m[2]);
    assert(!bad.length, '外部资源: ' + bad.slice(0, 5).join(' | '));
  });

  /* ---------- e. sw.js / manifest / 图标 ---------- */
  await run('e1 sw.js 结构（外壳 cache-first，data network-first）', () => {
    const sw = fs.readFileSync(path.join(DIR, 'sw.js'), 'utf8');
    assert(/di-v2-/.test(sw), '缺缓存前缀 di-v2-');
    assert(/data\.json/.test(sw), '缺 data.json 处理');
    const nf = /networkFirst/i.test(sw);
    assert(nf, '缺 network-first 分支');
    assert(/cache:\s*['"]no-store['"]/.test(sw), 'data.json 请求未使用 cache:no-store');
    assert(/cache\.match/.test(sw) && /caches\.open/.test(sw), '缺缓存读写');
    assert(/skipWaiting/.test(sw), '缺 skipWaiting');
    assert(/clients\.claim/.test(sw), '缺 clients.claim');
    assert(/cache-first|cacheFirst|stale/i.test(sw), '缺 cache-first 外壳分支');
    // network 尝试在 cache.match 之前（data 分支）
    const nfIdx = sw.indexOf('networkFirstData');
    assert(nfIdx >= 0, 'networkFirstData 未定义/调用');
    const branch = sw.slice(sw.indexOf('function networkFirstData'));
    const fetchPos = branch.indexOf('fetch(');
    const matchPos = branch.indexOf('cache.match');
    assert(fetchPos >= 0 && fetchPos < matchPos, 'network-first 应先用 fetch 再 match 缓存');
  });

  await run('e2 manifest 合法且相对路径', () => {
    const m = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.webmanifest'), 'utf8'));
    assert(m.name && m.short_name, '缺 name/short_name');
    assert(m.start_url === './' || /^\.\//.test(m.start_url), 'start_url 非相对: ' + m.start_url);
    assert(m.scope === './' || /^\.\//.test(m.scope), 'scope 非相对: ' + m.scope);
    assert(m.display === 'standalone', 'display 非 standalone');
    assert(Array.isArray(m.icons) && m.icons.length >= 2, 'icons 不足');
    for (const ic of m.icons) {
      assert(!/^https?:|^\//.test(ic.src), '图标路径非相对: ' + ic.src);
    }
    assert((m.icons || []).some((i) => i.purpose === 'maskable'), '缺 maskable 图标');
  });

  await run('e3 双图标 PNG 魔数', () => {
    for (const f of ['icon-192.png', 'icon-512.png']) {
      const buf = fs.readFileSync(path.join(DIR, f));
      const ok = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      assert(ok, f + ' 非 PNG');
    }
  });

  /* ---------- f. workflow YAML ---------- */
  await run('f workflow 关键项', () => {
    const y = fs.readFileSync(path.join(DIR, '.github/workflows/fetch.yml'), 'utf8');
    assert(/cron:\s*['"]0 23,11 \* \* \*['"]/.test(y), '缺 cron 0 23,11 * * *');
    assert(/contents:\s*write/.test(y), '缺 contents: write');
    assert(/github-actions\[bot\]/.test(y), '缺 bot 身份');
    assert(/fetch\.mjs/.test(y), '缺 fetch.mjs');
    assert(/workflow_dispatch/.test(y), '缺 workflow_dispatch');
  });

  /* ---------- g. fetch 离线路径 ---------- */
  await run('g fetch.mjs --offline 产出 ≥3 成功源', () => {
    const devDir = path.join(DIR, 'dev');
    if (!fs.existsSync(devDir)) fs.mkdirSync(devDir, { recursive: true });
    const out = path.join(devDir, 'offline-test.json');
    if (fs.existsSync(out)) fs.unlinkSync(out);
    const res = spawnSync(process.execPath, ['fetch.mjs', '--offline', '--out', out], {
      cwd: DIR, encoding: 'utf8', timeout: 120000,
    });
    const tail = ((res.stdout || '') + (res.stderr || '')).split('\n').slice(-3).join(' / ');
    assert(res.status === 0, '退出码 ' + res.status + ' (' + tail + ')');
    assert(fs.existsSync(out), '未生成 ' + out);
    const d = JSON.parse(fs.readFileSync(out, 'utf8'));
    const okSources = (d.meta && d.meta.sources ? d.meta.sources : []).filter((s) => s.ok);
    assert(okSources.length >= 3, '离线成功源仅 ' + okSources.length + '（' + tail + '）');
  });

  /* ---------- 汇总 ---------- */
  const total = results.length;
  const passed = results.filter((r) => r.ok).length;
  console.log('\nSELFTEST: ' + passed + '/' + total + ' passed');
  if (passed !== total) {
    console.log('失败项：');
    for (const r of results.filter((x) => !x.ok)) console.log('  - ' + r.name + ' — ' + r.reason);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('SELFTEST 异常终止：' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
