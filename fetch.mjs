#!/usr/bin/env node
/* 每日情报站 v2 — 抓取脚本（Node 20+，零第三方依赖，仅用内置 fetch）
 *
 * 用法：
 *   node fetch.mjs [--verbose]                 在线抓取，写入同目录 data.json
 *   node fetch.mjs --offline --out <file>      用 samples/ 离线验证解析，写入 <file>
 *   node fetch.mjs --samples <dir>             指定离线样本目录（默认 ./samples）
 *
 * 规则（见 ../TASK2.md）：
 *   - 每个源独立容错，失败/解析 0 条只记入 meta.sources，不拖垮整体
 *   - 合并旧 data.json 中仍在 14 天窗口内的条目；过期条目丢弃
 *   - 按关键词打分（标题权重高），同分按日期新→旧；链接/标题去重
 *   - 单文件 < 2MB，超出时按分数截断低分新闻，岗位/实习不截断
 *   - 若全部源失败或最终 0 条：不写文件（保留旧 data.json），退出码 1
 *   - 礼貌抓取：同一进程内任意两次请求间隔 ≥ 1.1 秒，浏览器 UA，不绕过任何登录/验证码
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ARGS = process.argv.slice(2);
const OFFLINE = ARGS.includes('--offline');
const VERBOSE = ARGS.includes('--verbose');
function argValue(flag) {
  const i = ARGS.indexOf(flag);
  return i >= 0 && ARGS[i + 1] && !ARGS[i + 1].startsWith('--') ? ARGS[i + 1] : null;
}
const OUT_FILE = argValue('--out')
  ? path.resolve(process.cwd(), argValue('--out'))
  : path.join(SCRIPT_DIR, 'data.json');
const SAMPLES_DIR = argValue('--samples')
  ? path.resolve(process.cwd(), argValue('--samples'))
  : path.join(SCRIPT_DIR, 'samples');

const MAX_AGE_DAYS = 14;
const MAX_BYTES = 2 * 1024 * 1024; // 硬上限 2MB
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQUEST_GAP_MS = 1100;
const REQUEST_TIMEOUT_MS = 20000;
const VALID_TYPES = new Set(['intern', 'job', 'news']);

/* ---------------- 时间工具（按北京时间日期） ---------------- */
function beijingDateStr(d = new Date()) {
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
function shiftYmd(ymd, deltaDays) {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}
function normalizeDate(input) {
  const s = String(input || '').trim();
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function isValidYmd(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !!normalizeDate(s);
}

/* ---------------- 文本工具 ---------------- */
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ensp;/gi, ' ')
    .replace(/&emsp;/gi, ' ')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}
function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}
function cleanTitle(s) {
  return stripTags(s).replace(/\s+/g, ' ').trim();
}
function cleanSummary(s) {
  return stripTags(s).replace(/\s+/g, ' ').trim().slice(0, 240);
}
function normTitle(s) {
  return String(s || '')
    .replace(/\s+/g, '')
    .replace(/[|｜\-—–·…:：,，。.!！?？]+$/g, '')
    .toLowerCase();
}
function normUrlKey(u) {
  try {
    const x = new URL(u);
    const host = x.hostname.replace(/^www\./i, '').toLowerCase();
    const p = x.pathname.replace(/\/+$/, '');
    return (host + p + x.search).toLowerCase();
  } catch {
    return String(u || '').trim().toLowerCase();
  }
}
function hashId(url) {
  return crypto.createHash('sha256').update(String(url)).digest('hex').slice(0, 16);
}

/* ---------------- 抓取（礼貌限速 + 超时 + 重试） ---------------- */
let lastRequestAt = 0;
async function politeFetch(url, opts = {}) {
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': UA,
        'Accept': opts.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
        ...(opts.headers || {}),
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('请求超时 ' + Math.round((opts.timeoutMs || REQUEST_TIMEOUT_MS) / 1000) + 's');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
async function politeFetchRetry(url, opts = {}, tries = 2) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await politeFetch(url, opts);
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep(1200);
    }
  }
  throw lastErr;
}
function readSample(name) {
  const p = path.join(SAMPLES_DIR, name);
  if (!fs.existsSync(p)) throw new Error('离线样本缺失: ' + name);
  return fs.readFileSync(p, 'utf8');
}

/* ---------------- 打分 ---------------- */
const KEYWORDS = [
  ['北京', 6], ['人力资源', 5], ['教研', 5], ['就业', 5], ['实习', 5],
  ['心理', 4], ['校招', 4], ['政策', 4], ['hr', 4],
  ['教育', 3], ['应届', 3], ['招聘', 3], ['事业单位', 3], ['公务员', 3],
  ['国企', 2], ['央企', 2], ['教师', 2], ['校园', 2], ['岗位', 1], ['公告', 1],
];
function scoreItem(it) {
  const title = String(it.title || '').toLowerCase();
  const extra = String(it.summary || '').toLowerCase();
  let score = 0;
  for (const [kw, w] of KEYWORDS) {
    if (title.includes(kw)) score += w * 2;
    if (extra.includes(kw)) score += w;
  }
  if (it.type === 'intern') score += 1;
  return score;
}

/* ---------------- 各源解析 ---------------- */
const TODAY = beijingDateStr();
const CUTOFF = shiftYmd(TODAY, -MAX_AGE_DAYS);

function makeItem(fields) {
  const it = {
    type: fields.type,
    title: cleanTitle(fields.title),
    source: fields.source,
    date: fields.date,
    summary: cleanSummary(fields.summary || ''),
    url: fields.url,
  };
  if (fields.dateApprox) it.dateApprox = true;
  return it;
}

/* 1. 实习僧 首页：Vue SSR 卡片，point-id=inn_xxx，无日期 → 抓取日期近似 */
function parseShixiseng(html, todayYmd) {
  const out = [];
  const chunks = String(html).split(/(?=<div[^>]+point-id="inn_)/);
  for (const chunk of chunks) {
    const pm = /<div[^>]+point-id="(inn_[A-Za-z0-9]+)"/.exec(chunk);
    if (!pm) continue;
    const pointId = pm[1];
    const card = chunk.slice(0, 8000);
    const tm = /<a[^>]*class="title"[^>]*>([\s\S]*?)<\/a>/.exec(card);
    if (!tm) continue;
    const title = cleanTitle(tm[1]);
    if (!title || title.length < 2) continue;
    const cm = /class="company-name"[^>]*>([\s\S]*?)<\/a>/.exec(card);
    const company = cm ? cleanTitle(cm[1]) : '';
    const spm = /<span[^>]*class="salary"[^>]*>([\s\S]*?)<\/span>/.exec(card);
    const salary = spm ? cleanTitle(spm[1]) : '';
    const dm = /<div[^>]*class="job-detail[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(card);
    const contents = dm
      ? [...dm[1].matchAll(/<span[^>]*class="content"[^>]*>([\s\S]*?)<\/span>/g)].map((x) => cleanTitle(x[1])).filter(Boolean)
      : [];
    const loc = contents[0] || '';
    const extras = contents.slice(1).join(' / ');
    const tags = [...card.matchAll(/class="job-tags-text[^"]*"[^>]*>([\s\S]*?)<\/div>/g)]
      .map((x) => cleanTitle(x[1])).filter(Boolean).join('、');
    const summaryParts = [company, loc, salary, extras, tags].filter(Boolean);
    const url = `https://www.shixiseng.com/intern/${pointId}`;
    out.push(makeItem({
      type: 'intern', title, source: '实习僧', date: todayYmd, dateApprox: true,
      summary: summaryParts.join(' · '), url,
    }));
  }
  return out;
}
async function sourceShixiseng() {
  const html = OFFLINE
    ? readSample('shixiseng.html')
    : await politeFetchRetry('https://www.shixiseng.com/');
  const items = parseShixiseng(html, TODAY);
  if (!items.length) throw new Error('解析 0 条（页面结构可能已改版）');
  return items;
}

/* 2. 国家大学生就业服务平台：首页为壳，职位由公开 JSONP 接口下发
 *    uptodatejobs → 最新职位（按标题含“实习”归实习，其余归正式）
 *    internships → 实习职位
 */
function parseNcssPayload(text) {
  let s = String(text || '').trim();
  const m = /^[A-Za-z_$][\w$]*\(([\s\S]*)\)\s*;?$/.exec(s);
  if (m) s = m[1];
  const data = JSON.parse(s);
  if (!data || data.flag !== true || !data.data || !Array.isArray(data.data.list)) return [];
  return data.data.list;
}
function parseNcssList(list, kind, todayYmd) {
  const out = [];
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const title = cleanTitle(row.jobName || '');
    const jobId = String(row.jobId || '').trim();
    if (!title || !jobId) continue;
    const type = kind === 'intern' ? 'intern' : (/实习/.test(title) ? 'intern' : 'job');
    const summaryParts = [row.corpName, row.areaName, row.degreeName, row.property].filter(Boolean).map((x) => cleanTitle(x)).filter(Boolean);
    const url = `https://www.ncss.cn/student/jobs/${jobId}/detail.html`;
    out.push(makeItem({
      type, title, source: '国家大学生就业服务平台', date: todayYmd, dateApprox: true,
      summary: summaryParts.join(' · '), url,
    }));
  }
  return out;
}
async function sourceNcss() {
  let payloads;
  if (OFFLINE) {
    payloads = [
      ['job', readSample('ncss_uptodatejobs.json')],
      ['intern', readSample('ncss_internships.json')],
    ];
  } else {
    // 列表页 1：首页可达性；接口 2 个（均属列表数据）
    await politeFetch('https://www.ncss.cn/');
    const errors = [];
    payloads = [];
    try {
      payloads.push(['job', await politeFetchRetry('https://www.ncss.cn/student/api/zeyuanhome/uptodatejobs/?callback=cb', { accept: '*/*' })]);
    } catch (e) { errors.push('uptodatejobs: ' + e.message); }
    try {
      payloads.push(['intern', await politeFetchRetry('https://www.ncss.cn/student/api/zeyuanhome/internships/?callback=cb', { accept: '*/*' })]);
    } catch (e) { errors.push('internships: ' + e.message); }
    if (!payloads.length) throw new Error(errors.join('；'));
  }
  const items = [];
  for (const [kind, text] of payloads) {
    items.push(...parseNcssList(parseNcssPayload(text), kind, TODAY));
  }
  if (!items.length) throw new Error('解析 0 条（接口结构可能已改版）');
  return items;
}

/* 3. 北京市人社局：首页 + 事业单位公开招聘列表页，链接形如 /gkzp/YYYYMM/tYYYYMMDD_id.html */
function parseRsj(html, base, opts = {}) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const hm = /href\s*=\s*["']([^"']+)["']/i.exec(m[1]);
    if (!hm) continue;
    let href = decodeEntities(hm[1]).trim();
    if (/^(javascript:|#|mailto:)/i.test(href)) continue;
    let abs;
    try { abs = new URL(href, base).href; } catch { continue; }
    const um = /\/(gkzp|tzgg)\/(\d{6})\/t(\d{4})(\d{2})(\d{2})_\d+\.html(?:[?#]|$)/.exec(abs);
    if (!um) continue;
    const section = um[1];
    const date = normalizeDate(`${um[3]}${um[4]}${um[5]}`);
    if (!date) continue;
    const title = cleanTitle(m[2]);
    if (!title || title.length < 4) continue;
    // gkzp 全是事业单位公开招聘公告；tzgg 仅保留招聘/遴选/录用相关
    if (section === 'tzgg' && !/招聘|遴选|录用|拟聘|事业单位|公务员|招考/.test(title)) continue;
    out.push(makeItem({
      type: 'job', title, source: '北京市人社局', date,
      summary: section === 'gkzp' ? '事业单位公开招聘公告' : '公示公告',
      url: abs,
    }));
  }
  if (opts.dedupe !== false) {
    const seen = new Set();
    return out.filter((it) => {
      const k = normUrlKey(it.url);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  return out;
}
async function sourceRsj() {
  const pages = OFFLINE
    ? [{ html: readSample('rsj.html'), base: 'https://rsj.beijing.gov.cn/' }]
    : [
        { html: await politeFetchRetry('https://rsj.beijing.gov.cn/xxgk/gkzp/'), base: 'https://rsj.beijing.gov.cn/xxgk/gkzp/' },
        { html: await politeFetchRetry('https://rsj.beijing.gov.cn/'), base: 'https://rsj.beijing.gov.cn/' },
      ];
  const items = [];
  for (const pg of pages) items.push(...parseRsj(pg.html, pg.base));
  if (!items.length) throw new Error('解析 0 条（页面结构可能已改版）');
  return items;
}

/* 4. 中国政府网最新政策：列表页由 ZUIXINZHENGCE.json 渲染 */
function parseGov(text, base) {
  let arr;
  try { arr = JSON.parse(text); } catch (e) { throw new Error('JSON 解析失败: ' + e.message); }
  if (!Array.isArray(arr)) throw new Error('JSON 非数组');
  const out = [];
  for (const row of arr) {
    if (!row || typeof row !== 'object') continue;
    const title = cleanTitle(row.TITLE || row.title || '');
    let url = String(row.URL || row.url || '').trim();
    if (!title || !url) continue;
    try { url = new URL(url, base).href; } catch { continue; }
    const date = normalizeDate(row.DOCRELPUBTIME || row.date || '');
    if (!date) continue;
    out.push(makeItem({
      type: 'news', title, source: '中国政府网', date,
      summary: cleanTitle(row.SUB_TITLE || row.subTitle || ''), url,
    }));
  }
  return out;
}
async function sourceGov() {
  const base = 'https://www.gov.cn/zhengce/zuixin/';
  let jsonText;
  if (OFFLINE) {
    jsonText = readSample('gov.json');
  } else {
    await politeFetchRetry(base); // 列表页
    jsonText = await politeFetchRetry(new URL('ZUIXINZHENGCE.json', base).href, { accept: 'application/json,*/*' });
  }
  const items = parseGov(jsonText, base);
  if (!items.length) throw new Error('解析 0 条（页面结构可能已改版）');
  return items;
}

/* 5. 新华网时政：链接形如 /politics/YYYYMMDD/<hash>/c.html，日期取自 URL */
function parseNews(html, base) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const hm = /href\s*=\s*["']([^"']+)["']/i.exec(m[1]);
    if (!hm) continue;
    let href = decodeEntities(hm[1]).trim();
    if (/^(javascript:|#|mailto:)/i.test(href)) continue;
    let abs;
    try { abs = new URL(href, base).href; } catch { continue; }
    if (!/^https?:\/\/(?:[^/]+\.)?(?:news\.cn|xinhuanet\.com)\//i.test(abs)) continue;
    const dm = /\/(\d{4})(\d{2})(\d{2})\/[^/]+\/c\.html/.exec(abs);
    if (!dm) continue;
    const date = normalizeDate(`${dm[1]}${dm[2]}${dm[3]}`);
    if (!date) continue;
    const title = cleanTitle(m[2]);
    if (!title || title.length < 4) continue;
    out.push(makeItem({
      type: 'news', title, source: '新华网', date, summary: '', url: abs,
    }));
  }
  return out;
}
async function sourceNews() {
  const base = 'http://www.news.cn/politics/';
  const html = OFFLINE ? readSample('news.html') : await politeFetchRetry(base);
  const items = parseNews(html, base);
  if (!items.length) throw new Error('解析 0 条（页面结构可能已改版）');
  return items;
}

/* 6. 国聘：只有 1.5KB SPA 壳；其 /api/jobs/v3/list 公开调用返回 403（需鉴权），按规格放弃 */
async function sourceIguopin() {
  const html = OFFLINE ? readSample('iguopin.html') : await politeFetchRetry('https://www.iguopin.com/');
  if (/<div id="root">/i.test(html) && html.length < 20000) {
    throw new Error('仅 SPA 壳（' + html.length + ' 字节），公开 JSON API 需鉴权（403），按规格放弃');
  }
  // 若将来变成服务端渲染，尝试解析普通链接（避免误爬 API）
  const items = [];
  const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const title = cleanTitle(m[2]);
    if (!title || title.length < 6) continue;
    let abs;
    try { abs = new URL(decodeEntities(m[1]), 'https://www.iguopin.com/').href; } catch { continue; }
    if (!/^https?:\/\/(?:[^/]+\.)?iguopin\.com\//i.test(abs)) continue;
    items.push(makeItem({ type: 'job', title, source: '国聘', date: TODAY, dateApprox: true, summary: '', url: abs }));
  }
  if (!items.length) throw new Error('解析 0 条');
  return items;
}

const SOURCES = [
  { name: '实习僧', url: 'https://www.shixiseng.com/', fn: sourceShixiseng },
  { name: '国家大学生就业服务平台', url: 'https://www.ncss.cn/', fn: sourceNcss },
  { name: '北京市人社局', url: 'https://rsj.beijing.gov.cn/', fn: sourceRsj },
  { name: '中国政府网', url: 'https://www.gov.cn/zhengce/zuixin/', fn: sourceGov },
  { name: '新华网', url: 'http://www.news.cn/politics/', fn: sourceNews },
  { name: '国聘', url: 'https://www.iguopin.com/', fn: sourceIguopin },
];

/* ---------------- 合并 / 去重 / 裁剪 ---------------- */
function loadPriorItems(file) {
  if (OFFLINE) return [];
  try {
    if (!fs.existsSync(file)) return [];
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!d || !Array.isArray(d.items)) return [];
    const prior = [];
    for (const it of d.items) {
      if (!it || typeof it !== 'object') continue;
      if (!VALID_TYPES.has(it.type)) continue;
      if (!it.title || !it.url || !/^https?:\/\//i.test(String(it.url))) continue;
      const date = normalizeDate(it.date);
      if (!date) continue;
      const row = {
        type: it.type,
        title: cleanTitle(it.title),
        source: String(it.source || '').trim(),
        date,
        summary: cleanSummary(it.summary || ''),
        url: String(it.url),
      };
      if (it.dateApprox) row.dateApprox = true;
      if (row.title && row.source) prior.push(row);
    }
    return prior;
  } catch (_) {
    return [];
  }
}

function dedupeAndSort(allItems, todayYmd) {
  const minDate = shiftYmd(todayYmd, -MAX_AGE_DAYS);
  const maxDate = shiftYmd(todayYmd, 1); // 容忍时区造成的未来 1 天
  const prepared = [];
  let order = 0;
  for (const raw of allItems) {
    if (!raw || !VALID_TYPES.has(raw.type)) continue;
    const title = cleanTitle(raw.title || '');
    const url = String(raw.url || '').trim();
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const date = normalizeDate(raw.date);
    if (!date) continue;
    if (date < minDate || date > maxDate) continue;
    const it = {
      id: hashId(url),
      type: raw.type,
      title,
      source: cleanTitle(raw.source || ''),
      date,
      summary: cleanSummary(raw.summary || ''),
      url,
      score: typeof raw.score === 'number' ? raw.score : scoreItem(raw),
    };
    if (raw.dateApprox) it.dateApprox = true;
    if (!it.source) continue;
    prepared.push({ it, order: order++ });
  }
  prepared.sort((a, b) => {
    if (b.it.score !== a.it.score) return b.it.score - a.it.score;
    if (b.it.date !== a.it.date) return b.it.date < a.it.date ? -1 : 1;
    return a.order - b.order;
  });
  const seenUrl = new Set();
  const seenTitle = new Set();
  const seenId = new Set();
  const out = [];
  for (const { it } of prepared) {
    const uk = normUrlKey(it.url);
    const tk = normTitle(it.title);
    if (!uk || seenUrl.has(uk) || (tk && seenTitle.has(tk))) continue;
    if (seenId.has(it.id)) {
      // 哈希碰撞（概率极低）：跳过以保证 id 唯一
      continue;
    }
    seenUrl.add(uk);
    if (tk) seenTitle.add(tk);
    seenId.add(it.id);
    out.push(it);
  }
  return out;
}

function buildData(items, sourceMeta, todayYmd) {
  const counts = { intern: 0, job: 0, news: 0 };
  const bySource = new Map();
  for (const it of items) {
    if (counts[it.type] !== undefined) counts[it.type] += 1;
    bySource.set(it.source, (bySource.get(it.source) || 0) + 1);
  }
  const sources = sourceMeta.map((s) => {
    const row = { name: s.name, url: s.url, ok: s.ok, count: s.ok ? (bySource.get(s.name) || 0) : 0 };
    if (s.error) row.error = s.error;
    return row;
  });
  return {
    updatedAt: new Date().toISOString(),
    meta: {
      sources,
      counts,
      total: items.length,
      windowDays: MAX_AGE_DAYS,
    },
    items,
  };
}

function serializeTrimmed(items, sourceMeta, todayYmd) {
  let list = items.slice();
  let data = buildData(list, sourceMeta, todayYmd);
  let raw = JSON.stringify(data, null, 1) + '\n';
  let removed = 0;
  // 列表按分数降序；每次从尾部（最低分）按 10% 批量移除 news，岗位/实习不动
  while (Buffer.byteLength(raw, 'utf8') >= MAX_BYTES) {
    const newsCount = list.reduce((n, it) => n + (it.type === 'news' ? 1 : 0), 0);
    if (!newsCount) break;
    const drop = Math.max(1, Math.ceil(newsCount * 0.1));
    const dropped = new Set();
    for (let i = list.length - 1; i >= 0 && dropped.size < drop; i--) {
      if (list[i].type === 'news') dropped.add(i);
    }
    list = list.filter((_, i) => !dropped.has(i));
    removed += dropped.size;
    data = buildData(list, sourceMeta, todayYmd);
    raw = JSON.stringify(data, null, 1) + '\n';
  }
  return { raw, data, removed };
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const started = Date.now();
  console.log(`[fetch] 模式=${OFFLINE ? 'offline(' + SAMPLES_DIR + ')' : 'online'} 文件=${OUT_FILE} 今天(北京)=${TODAY} 窗口>=${CUTOFF}`);

  const newItems = [];
  const sourceMeta = [];
  let okCount = 0;

  for (let i = 0; i < SOURCES.length; i++) {
    const s = SOURCES[i];
    const t0 = Date.now();
    try {
      const items = await s.fn();
      newItems.push(...items);
      okCount++;
      sourceMeta.push({ name: s.name, url: s.url, ok: true, count: items.length });
      console.log(`[${i + 1}/${SOURCES.length}] ${s.name}: OK ${items.length} 条 (${Date.now() - t0}ms)`);
      if (VERBOSE && items.length) {
        console.log(`        示例: ${items[0].title.slice(0, 48)} | ${items[0].date} | ${items[0].url}`);
      }
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      sourceMeta.push({ name: s.name, url: s.url, ok: false, count: 0, error: msg.slice(0, 200) });
      console.log(`[${i + 1}/${SOURCES.length}] ${s.name}: FAIL ${msg}`);
    }
  }

  const prior = loadPriorItems(OUT_FILE);
  if (prior.length) console.log(`[合并] 旧数据 ${prior.length} 条参与合并（14 天窗口内保留）`);

  const merged = newItems.concat(prior);
  let items = dedupeAndSort(merged, TODAY);
  console.log(`[汇总] 抓取源: ${sourceMeta.filter((s) => s.ok).length}/${SOURCES.length} 成功；合并前 ${merged.length} 条；窗口内去重后 ${items.length} 条`);

  if (!okCount || !items.length) {
    console.error('[fetch] 全部数据源失败或过滤后 0 条，保留旧 data.json，不写入任何文件。');
    process.exit(1);
  }

  const { raw, data, removed } = serializeTrimmed(items, sourceMeta, TODAY);
  if (removed > 0) console.log(`[裁剪] 文件超过 2MB，按分数截断低分新闻 ${removed} 条`);
  if (Buffer.byteLength(raw, 'utf8') >= MAX_BYTES) {
    console.warn('[fetch] 警告：裁剪后仍接近或超过 2MB（岗位/实习按规格不截断）');
  }

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  const tmp = OUT_FILE + '.tmp';
  fs.writeFileSync(tmp, raw, 'utf8');
  fs.renameSync(tmp, OUT_FILE);

  const counts = data.meta.counts;
  const size = Buffer.byteLength(raw, 'utf8');
  console.log(`[写入] ${OUT_FILE}: ${data.items.length} 条 (intern=${counts.intern} job=${counts.job} news=${counts.news}) ${(size / 1024).toFixed(1)} KB`);
  console.log(`[完成] 用时 ${((Date.now() - started) / 1000).toFixed(1)}s updatedAt=${data.updatedAt}`);
}

main().catch((e) => {
  console.error('[fetch] 顶层异常：' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
