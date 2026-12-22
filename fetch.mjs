#!/usr/bin/env node
/* 每日情报站 v2 — 抓取脚本（Node 20+，零第三方依赖，仅用内置 fetch）
 *
 * 用法：
 *   node fetch.mjs [--verbose]                 在线抓取，写入同目录 data.json
 *   node fetch.mjs --offline --out <file>      用 samples/ 离线验证解析，写入 <file>
 *   node fetch.mjs --samples <dir>             指定离线样本目录（默认 ./samples）
 *
 * 规则（见 ../TASK2.md + v3 口径）：
 *   - 每个源独立容错，失败/解析 0 条只记入 meta.sources，不拖垮整体
 *   - 合并旧 data.json 中仍在 14 天窗口内的条目；过期条目丢弃
 *   - 新闻严选：仅中国政府网政策（最新政策 JSON + /zhengce/ 政策解读页）/
 *     新华网教育频道（education.news.cn）/ 教育部新闻发布三源；
 *     必须命中就业/政策/教育相关关键词，零命中直接丢弃（不设数量下限）
 *   - 实习/正式工以人力资源类关键词为最高权重；教育类岗位占比上限 30%
 *     （实习与正式分别计算，超限按分数截断低分教育类）
 *   - 按关键词打分（标题权重高），同分按日期新→旧；
 *     去重：同链接或同标题+同公司算重复（同名不同公司保留；新闻公司视为空，按标题去重）
 *   - 单文件 < 2MB，超出时按分数截断低分新闻，岗位/实习不截断
 *   - 若全部源失败或最终 0 条：不写文件（保留旧 data.json），退出码 1
 *   - 礼貌抓取：同一进程内任意两次请求间隔 ≥ 1.1 秒，浏览器 UA，不绕过任何登录/验证码
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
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
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; }
    })
    .replace(/&#(\d+);?/g, (_, d) => {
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
function stripPua(s) {
  return String(s || '').replace(/[-​-‍﻿]/g, '');
}
function mapPuaChars(s, puaMap) {
  if (!puaMap || !puaMap.size) return s;
  let out = '';
  for (const ch of String(s || '')) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xE000 && cp <= 0xF8FF) {
      const rep = puaMap.get(cp);
      if (rep) out += rep;
    } else {
      out += ch;
    }
  }
  return out;
}
function cleanTitle(s, puaMap) {
  let t = stripTags(s);
  if (puaMap) t = mapPuaChars(t, puaMap);
  return stripPua(t).replace(/\s+/g, ' ').trim();
}
function cleanSummary(s) {
  return stripPua(stripTags(s)).replace(/\s+/g, ' ').trim().slice(0, 240);
}
function normTitle(s) {
  return String(s || '')
    .replace(/\s+/g, '')
    .replace(/[|｜\-—–·…:：,，。.!！?？]+$/g, '')
    .toLowerCase();
}
function normCompany(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase();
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

/* ---------------- 实习僧字体反爬解码（纯 Node 解析 WOFF 的 cmap + post 表）
 * 搜索页把部分汉字/字母替换成私用区字符（U+E000–U+F8FF），由页面内 @font-face
 * 字体（/interns/iconfonts/file?rand=...）映射回真实字符；glyph 名形如 uni4EBA。
 */
function parseCmapPua(buf) {
  const map = new Map();
  if (!buf || buf.length < 4) return map;
  const num = buf.readUInt16BE(2);
  let fmt12 = null;
  let fmt4 = null;
  for (let i = 0; i < num; i++) {
    const rec = 4 + i * 8;
    if (rec + 8 > buf.length) break;
    const platform = buf.readUInt16BE(rec);
    const off = buf.readUInt32BE(rec + 4);
    if (off + 2 > buf.length) continue;
    const format = buf.readUInt16BE(off);
    if (format === 12 && (platform === 3 || fmt12 === null)) fmt12 = off;
    else if (format === 4 && (platform === 3 || fmt4 === null)) fmt4 = off;
  }
  if (fmt12 !== null) {
    if (fmt12 + 16 > buf.length) return map;
    const nGroups = buf.readUInt32BE(fmt12 + 12);
    for (let i = 0; i < nGroups; i++) {
      const g = fmt12 + 16 + i * 12;
      if (g + 12 > buf.length) break;
      const start = buf.readUInt32BE(g);
      const end = buf.readUInt32BE(g + 4);
      const startGid = buf.readUInt32BE(g + 8);
      if (start > 0xF8FF || end < 0xE000) continue;
      for (let c = Math.max(start, 0xE000); c <= Math.min(end, 0xF8FF); c++) {
        map.set(c, startGid + (c - start));
      }
    }
    return map;
  }
  if (fmt4 !== null) {
    if (fmt4 + 14 > buf.length) return map;
    const segCount = buf.readUInt16BE(fmt4 + 6) / 2;
    let p = fmt4 + 14;
    const endCodes = [];
    const startCodes = [];
    const idDeltas = [];
    const idRangeOffsets = [];
    for (let i = 0; i < segCount; i++) { endCodes.push(buf.readUInt16BE(p)); p += 2; }
    p += 2; // reservedPad
    for (let i = 0; i < segCount; i++) { startCodes.push(buf.readUInt16BE(p)); p += 2; }
    for (let i = 0; i < segCount; i++) { idDeltas.push(buf.readInt16BE(p)); p += 2; }
    const roPos = p;
    for (let i = 0; i < segCount; i++) { idRangeOffsets.push(buf.readUInt16BE(p)); p += 2; }
    for (let i = 0; i < segCount; i++) {
      const s = startCodes[i];
      const e = endCodes[i];
      if (s > 0xF8FF || e < 0xE000) continue;
      for (let c = Math.max(s, 0xE000); c <= Math.min(e, 0xF8FF); c++) {
        let gid;
        if (idRangeOffsets[i] === 0) {
          gid = (c + idDeltas[i]) & 0xFFFF;
        } else {
          const pos = roPos + i * 2 + idRangeOffsets[i] + 2 * (c - s);
          if (pos + 2 > buf.length) continue;
          gid = buf.readUInt16BE(pos);
          if (gid !== 0) gid = (gid + idDeltas[i]) & 0xFFFF;
        }
        if (gid) map.set(c, gid);
      }
    }
  }
  return map;
}
function parsePostNames(buf) {
  if (!buf || buf.length < 34) return [];
  if (buf.readUInt32BE(0) !== 0x00020000) return [];
  const numGlyphs = buf.readUInt16BE(32);
  let p = 34;
  const idxs = [];
  for (let i = 0; i < numGlyphs && p + 2 <= buf.length; i++) {
    idxs.push(buf.readUInt16BE(p));
    p += 2;
  }
  const extra = [];
  while (p < buf.length) {
    const len = buf[p];
    p += 1;
    if (p + len > buf.length) break;
    extra.push(buf.toString('latin1', p, p + len));
    p += len;
  }
  return idxs.map((idx) => (idx >= 258 ? extra[idx - 258] || '' : ''));
}
function parseWoffPuaMap(buf) {
  const map = new Map();
  if (!buf || buf.length < 44) return map;
  if (buf.toString('latin1', 0, 4) !== 'wOFF') return map;
  const numTables = buf.readUInt16BE(12);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const off = 44 + i * 20;
    if (off + 20 > buf.length) break;
    const tag = buf.toString('latin1', off, off + 4);
    const tOff = buf.readUInt32BE(off + 4);
    const compLen = buf.readUInt32BE(off + 8);
    const origLen = buf.readUInt32BE(off + 12);
    if (tOff + compLen > buf.length) continue;
    let data = buf.subarray(tOff, tOff + compLen);
    if (compLen < origLen) {
      try { data = zlib.inflateSync(data); } catch { continue; }
    }
    tables[tag] = data;
  }
  if (!tables.cmap || !tables.post) return map;
  const cpToGid = parseCmapPua(tables.cmap);
  if (!cpToGid.size) return map;
  const gidToName = parsePostNames(tables.post);
  for (const [cp, gid] of cpToGid) {
    const name = gidToName[gid];
    if (!name) continue;
    let ch = null;
    const m = /^uni([0-9a-fA-F]{2,6})$/.exec(name);
    if (m) {
      try { ch = String.fromCodePoint(parseInt(m[1], 16)); } catch { ch = null; }
    } else if (name.length === 1) {
      ch = name;
    }
    if (ch && ch.codePointAt(0) >= 0x20) map.set(cp, ch);
  }
  return map;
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
    if (opts.binary) return Buffer.from(await res.arrayBuffer());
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

/* ---------------- 打分与筛选口径 ---------------- */
// 人力资源类关键词：岗位打分最高权重
const HR_KEYWORDS = ['人力资源', 'hr', '人事', '招聘', '薪酬', '绩效', '培训', '组织发展', '员工关系'];
const HR_WEIGHT = 12;
const JOB_OTHER_KEYWORDS = [
  ['北京', 5], ['教研', 4], ['就业', 4], ['实习', 4],
  ['心理', 3], ['校招', 3], ['政策', 2], ['教育', 3],
  ['应届', 3], ['事业单位', 3], ['公务员', 3],
  ['国企', 2], ['央企', 2], ['教师', 2], ['校园', 2], ['岗位', 2], ['公告', 1],
];
// 新闻严选关键词：就业/政策/教育相关；零命中直接丢弃
const NEWS_KEYWORDS = [
  ['就业', 6], ['招聘', 6], ['人力资源', 6], ['毕业生', 6],
  ['社保', 5], ['医保', 5], ['养老', 5], ['教育', 5], ['高校', 5], ['政策', 5],
  ['岗位', 4], ['生育', 4], ['实习', 4], ['人才', 4], ['培训', 4], ['工资', 4], ['劳动', 4],
];
// 教育类岗位判定（板块占比上限 30%）
const EDU_TITLE_RE = /教育|教师|教研|学校|培训机构|培训学校|学院|大学(?!生)|中学|小学|幼儿园|学前|讲师|助教|教务|班主任|课程顾问|早教|托育|书院|辅导|校区/;
function isEducationItem(it) {
  return EDU_TITLE_RE.test(String(it.title || ''));
}
function kwHit(text, kw) {
  if (kw === 'hr') return /(^|[^a-z])hr/.test(text);
  return text.includes(kw);
}
function newsHits(it) {
  const hay = (String(it.title || '') + ' ' + String(it.summary || '')).toLowerCase();
  const hits = [];
  for (const [kw] of NEWS_KEYWORDS) {
    if (hay.includes(kw)) hits.push(kw);
  }
  return hits;
}
function scoreJobItem(it) {
  const title = String(it.title || '').toLowerCase();
  const extra = String(it.summary || '').toLowerCase();
  let score = 0;
  for (const kw of HR_KEYWORDS) {
    if (kwHit(title, kw)) score += HR_WEIGHT * 2;
    if (kwHit(extra, kw)) score += HR_WEIGHT;
  }
  for (const [kw, w] of JOB_OTHER_KEYWORDS) {
    if (title.includes(kw)) score += w * 2;
    if (extra.includes(kw)) score += w;
  }
  if (it.type === 'intern') score += 1;
  return score;
}
function scoreNewsItem(it) {
  const title = String(it.title || '').toLowerCase();
  const extra = String(it.summary || '').toLowerCase();
  let score = 0;
  for (const [kw, w] of NEWS_KEYWORDS) {
    if (title.includes(kw)) score += w * 2;
    if (extra.includes(kw)) score += w;
  }
  return score;
}
function scoreItem(it) {
  return it.type === 'news' ? scoreNewsItem(it) : scoreJobItem(it);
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
  if (fields.company) {
    const company = cleanTitle(fields.company);
    if (company) it.company = company;
  }
  if (fields.dateApprox) it.dateApprox = true;
  return it;
}

/* 1. 实习僧 关键词搜索页（keyword=人力资源 / keyword=HR）：
 *    服务端渲染卡片 data-intern-id=inn_xxx，无日期 → 抓取日期近似；
 *    标题/公司/薪资等含字体反爬私用区字符，用页面 @font-face 字体解码
 */
function parseShixiseng(html, todayYmd, puaMap) {
  const out = [];
  const chunks = String(html).split(/(?=<div[^>]+data-intern-id="inn_)/);
  for (const chunk of chunks) {
    const pm = /<div[^>]+data-intern-id="(inn_[A-Za-z0-9]+)"/.exec(chunk);
    if (!pm) continue;
    const pointId = pm[1];
    const card = chunk.slice(0, 20000);
    const tm = /<a\b[^>]*href="[^"]*\/intern\/inn_[^"]*"[^>]*class="title ellipsis font"[^>]*>([\s\S]*?)<\/a>/.exec(card);
    let rawTitle = tm ? tm[1] : '';
    if (!rawTitle) {
      const am = /<a\b[^>]*\btitle="([^"]+)"[^>]*class="title ellipsis font"/.exec(card);
      if (am) rawTitle = decodeEntities(decodeEntities(am[1]));
    }
    const title = cleanTitle(rawTitle, puaMap);
    if (!title || title.length < 2) continue;
    const cm = /<a\b[^>]*title="([^"]+)"[^>]*class="title ellipsis"/.exec(card);
    const company = cm ? cleanTitle(decodeEntities(cm[1]), puaMap) : '';
    const cityM = /<span[^>]*class="city ellipsis"[^>]*>([\s\S]*?)<\/span>/.exec(card);
    const loc = cityM ? cleanTitle(cityM[1], puaMap) : '';
    const salM = /<span[^>]*class="day font"[^>]*>([\s\S]*?)<\/span>/.exec(card);
    const salary = salM ? cleanTitle(salM[1], puaMap) : '';
    const tags = [...card.matchAll(/class="intern-label"[^>]*>([\s\S]*?)<\/span>/g)]
      .map((x) => cleanTitle(x[1], puaMap)).filter(Boolean).join('、');
    const summaryParts = [company, loc, salary, tags].filter(Boolean);
    const url = `https://www.shixiseng.com/intern/${pointId}`;
    out.push(makeItem({
      type: 'intern', title, company, source: '实习僧', date: todayYmd, dateApprox: true,
      summary: summaryParts.join(' · '), url,
    }));
  }
  return out;
}
async function sourceShixiseng() {
  const keywordPages = [
    { keyword: '人力资源', url: 'https://www.shixiseng.com/interns?keyword=' + encodeURIComponent('人力资源') },
    { keyword: 'HR', url: 'https://www.shixiseng.com/interns?keyword=HR' },
    { keyword: '人力资源p2', url: 'https://www.shixiseng.com/interns?keyword=' + encodeURIComponent('人力资源') + '&page=2' },
  ];
  const pages = [];
  let puaMap = new Map();
  if (OFFLINE) {
    for (const [file, keyword] of [['shixiseng_hr.html', '人力资源'], ['shixiseng_hr_en.html', 'HR'], ['shixiseng_hr_p2.html', '人力资源p2']]) {
      const p = path.join(SAMPLES_DIR, file);
      if (fs.existsSync(p)) pages.push({ keyword, html: fs.readFileSync(p, 'utf8') });
    }
    if (!pages.length) pages.push({ keyword: '人力资源', html: readSample('shixiseng.html') });
    const fp = path.join(SAMPLES_DIR, 'shixiseng_font.woff');
    if (fs.existsSync(fp)) {
      try { puaMap = parseWoffPuaMap(fs.readFileSync(fp)); } catch (_) { /* 无字体映射时退化为去 PUA 字符 */ }
    }
  } else {
    const html1 = await politeFetchRetry(keywordPages[0].url);
    pages.push({ keyword: '人力资源', html: html1 });
    const fm = /url\(\s*['"]?([^'")]+iconfonts\/file[^'")]*)['"]?\s*\)/.exec(html1);
    if (fm) {
      try {
        const fontUrl = new URL(decodeEntities(fm[1]), 'https://www.shixiseng.com/').href;
        const fontBuf = await politeFetchRetry(fontUrl, { binary: true, accept: '*/*' });
        puaMap = parseWoffPuaMap(fontBuf);
      } catch (_) { /* 字体解码失败时退化为去 PUA 字符 */ }
    }
    const html2 = await politeFetchRetry(keywordPages[1].url);
    pages.push({ keyword: 'HR', html: html2 });
    const html3 = await politeFetchRetry(keywordPages[2].url);
    pages.push({ keyword: '人力资源p2', html: html3 });
  }
  const items = [];
  const seen = new Set();
  for (const pg of pages) {
    for (const it of parseShixiseng(pg.html, TODAY, puaMap)) {
      const key = normUrlKey(it.url);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(it);
    }
  }
  if (!items.length) throw new Error('解析 0 条（搜索页结构可能已改版）');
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
    const company = cleanTitle(row.corpName || '');
    const summaryParts = [row.corpName, row.areaName, row.degreeName, row.property].filter(Boolean).map((x) => cleanTitle(x)).filter(Boolean);
    const url = `https://www.ncss.cn/student/jobs/${jobId}/detail.html`;
    out.push(makeItem({
      type, title, company, source: '国家大学生就业服务平台', date: todayYmd, dateApprox: true,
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

/* 4. 中国政府网政策：
 *    - 最新政策列表由 ZUIXINZHENGCE.json 渲染（数组：TITLE/SUB_TITLE/URL/DOCRELPUBTIME）
 *    - /zhengce/ 频道页另有服务端渲染的“政策解读”条目（li 内含 h5 标题、p 摘要、span 日期）。
 *      最新政策 JSON 更新有滞后（实测 2026-12-15 后未变），仅靠 JSON 窗口内常为 0 命中，
 *      故两处都取，按链接去重。
 */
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
function parseGovPage(html, base) {
  const out = [];
  const seen = new Set();
  const re = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = re.exec(html))) {
    const block = m[1];
    if (!/content_\d+\.htm/.test(block)) continue;
    const hm = /<h5\b[^>]*>[\s\S]*?<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block)
      || /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!hm) continue;
    let abs;
    try { abs = new URL(decodeEntities(hm[1]).trim(), base).href; } catch { continue; }
    if (!/^https?:\/\/(?:[^/]+\.)?gov\.cn\//i.test(abs)) continue;
    const dm = /<span\b[^>]*>\s*(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2})\s*<\/span>/.exec(block)
      || /\b(\d{4}-\d{2}-\d{2})\b/.exec(block);
    if (!dm) continue;
    const date = normalizeDate(dm[1]);
    if (!date) continue;
    const title = cleanTitle(hm[2]);
    if (!title || title.length < 4) continue;
    const pm = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const summary = pm ? cleanSummary(pm[1]) : '';
    const key = normUrlKey(abs);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(makeItem({
      type: 'news', title, source: '中国政府网', date, summary, url: abs,
    }));
  }
  return out;
}
async function sourceGov() {
  const jsonBase = 'https://www.gov.cn/zhengce/zuixin/';
  const jsonUrl = new URL('ZUIXINZHENGCE.json', jsonBase).href;
  const pageUrl = 'https://www.gov.cn/zhengce/';
  let jsonText = '';
  let pageHtml = '';
  const errors = [];
  if (OFFLINE) {
    jsonText = readSample('gov.json');
    const pp = path.join(SAMPLES_DIR, 'gov_zhengce.html');
    if (fs.existsSync(pp)) pageHtml = fs.readFileSync(pp, 'utf8');
  } else {
    try {
      jsonText = await politeFetchRetry(jsonUrl, { accept: 'application/json,*/*' });
    } catch (e) { errors.push('JSON: ' + e.message); }
    try {
      pageHtml = await politeFetchRetry(pageUrl);
    } catch (e) { errors.push('政策页: ' + e.message); }
  }
  if (!jsonText && !pageHtml) throw new Error(errors.join('；') || '请求失败');
  let items = [];
  let jsonErr = null;
  if (jsonText) {
    try { items.push(...parseGov(jsonText, jsonBase)); } catch (e) { jsonErr = e.message; }
  }
  if (pageHtml) {
    try { items.push(...parseGovPage(pageHtml, pageUrl)); } catch (_) { /* 页面结构改版时忽略 */ }
  }
  const seen = new Set();
  items = items.filter((it) => {
    const k = normUrlKey(it.url);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!items.length) throw new Error('解析 0 条（JSON/页面结构可能已改版）' + (jsonErr ? '：' + jsonErr : ''));
  return items;
}

/* 5. 新华网教育频道：链接形如 /YYYYMMDD/<hash>/c.html 或 /YYYY-MM/DD/c_NNN.html，日期取自 URL
 *    注意：www.news.cn/edu/ 的 index.html 是陈旧缓存页（实测停在 2025-07），
 *    教育频道当前列表在 education.news.cn（或 www.news.cn/edu/index.htm）。 */
function parseXinhuaEdu(html, base) {
  const out = [];
  const seen = new Set();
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
    let date = null;
    let dm = /\/(\d{4})(\d{2})(\d{2})\/[^/]+\/c\.html/.exec(abs);
    if (dm) {
      date = normalizeDate(`${dm[1]}${dm[2]}${dm[3]}`);
    } else {
      dm = /\/(\d{4})-(\d{2})\/(\d{2})\/c_\d+\.html/.exec(abs);
      if (dm) date = normalizeDate(`${dm[1]}${dm[2]}${dm[3]}`);
    }
    if (!date) continue;
    const title = cleanTitle(m[2]);
    if (!title || title.length < 4) continue;
    const key = normUrlKey(abs);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(makeItem({
      type: 'news', title, source: '新华网教育', date, summary: '', url: abs,
    }));
  }
  return out;
}
async function sourceXinhuaEdu() {
  const base = 'https://education.news.cn/';
  const html = OFFLINE ? readSample('xinhua_edu.html') : await politeFetchRetry(base);
  const items = parseXinhuaEdu(html, base);
  if (!items.length) throw new Error('解析 0 条（页面结构可能已改版）');
  return items;
}

/* 6. 教育部新闻发布：链接形如 ./xxx/tYYYYMMDD_id.html，日期取自 URL */
function parseMoe(html, base) {
  const out = [];
  const seen = new Set();
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const hm = /href\s*=\s*["']([^"']+)["']/i.exec(m[1]);
    if (!hm) continue;
    let href = decodeEntities(hm[1]).trim();
    if (/^(javascript:|#|mailto:)/i.test(href)) continue;
    let abs;
    try { abs = new URL(href, base).href; } catch { continue; }
    if (!/^https?:\/\/(?:[^/]+\.)?moe\.gov\.cn\//i.test(abs)) continue;
    const dm = /\/t(\d{4})(\d{2})(\d{2})_\d+\.html(?:[?#]|$)/.exec(abs);
    if (!dm) continue;
    const date = normalizeDate(`${dm[1]}${dm[2]}${dm[3]}`);
    if (!date) continue;
    const am = /\btitle\s*=\s*["']([^"']+)["']/i.exec(m[1]);
    const title = cleanTitle(am ? decodeEntities(am[1]) : m[2]);
    if (!title || title.length < 4) continue;
    const key = normUrlKey(abs);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(makeItem({
      type: 'news', title, source: '教育部', date, summary: '', url: abs,
    }));
  }
  return out;
}
async function sourceMoe() {
  const base = 'http://www.moe.gov.cn/jyb_xwfb/';
  const html = OFFLINE ? readSample('moe.html') : await politeFetchRetry(base);
  const items = parseMoe(html, base);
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
  { name: '实习僧', url: 'https://www.shixiseng.com/interns?keyword=人力资源', fn: sourceShixiseng },
  { name: '国家大学生就业服务平台', url: 'https://www.ncss.cn/', fn: sourceNcss },
  { name: '北京市人社局', url: 'https://rsj.beijing.gov.cn/', fn: sourceRsj },
  { name: '中国政府网', url: 'https://www.gov.cn/zhengce/zuixin/ZUIXINZHENGCE.json', fn: sourceGov },
  { name: '新华网教育', url: 'https://education.news.cn/', fn: sourceXinhuaEdu },
  { name: '教育部', url: 'http://www.moe.gov.cn/jyb_xwfb/', fn: sourceMoe },
  { name: '国聘', url: 'https://www.iguopin.com/', fn: sourceIguopin },
];
const ALLOWED_SOURCES = new Set(SOURCES.map((s) => s.name));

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
      let company = typeof it.company === 'string' ? cleanTitle(it.company) : '';
      if (!company && (row.source === '实习僧' || row.source === '国家大学生就业服务平台')) {
        // 旧数据没有 company 字段：摘要首段就是公司名（两源 summary 均为 “公司 · 地区 · …”）
        company = cleanTitle(row.summary.split('·')[0] || '');
      }
      if (company) row.company = company;
      if (it.dateApprox) row.dateApprox = true;
      if (!ALLOWED_SOURCES.has(row.source)) continue; // 已下线的旧源（如新华网时政）不再合并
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
  let newsZeroDropped = 0;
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
    };
    if (raw.company) {
      const company = cleanTitle(raw.company);
      if (company) it.company = company;
    }
    if (raw.dateApprox) it.dateApprox = true;
    if (!it.source) continue;
    // 新闻严选：零命中就业/政策/教育关键词直接丢弃（不设数量下限）
    if (it.type === 'news' && newsHits(it).length === 0) {
      newsZeroDropped += 1;
      continue;
    }
    it.score = typeof raw.score === 'number' ? raw.score : scoreItem(it);
    prepared.push({ it, order: order++ });
  }
  prepared.sort((a, b) => {
    if (b.it.score !== a.it.score) return b.it.score - a.it.score;
    if (b.it.date !== a.it.date) return b.it.date < a.it.date ? -1 : 1;
    return a.order - b.order;
  });
  const seenUrl = new Set();
  const seenTitleCompany = new Set();
  const seenId = new Set();
  const out = [];
  for (const { it } of prepared) {
    const uk = normUrlKey(it.url);
    const tk = normTitle(it.title);
    const ck = normCompany(it.company || '');
    // 去重口径：同链接，或同标题+同公司（同名不同公司保留）。
    // 新闻无 company（ck 为空）→ 同标题仍视为重复，避免跨源转载刷屏。
    const tck = tk + '|' + ck;
    if (!uk || seenUrl.has(uk)) continue;
    if (tk && seenTitleCompany.has(tck)) continue;
    if (seenId.has(it.id)) {
      // 哈希碰撞（概率极低）：跳过以保证 id 唯一
      continue;
    }
    seenUrl.add(uk);
    if (tk) seenTitleCompany.add(tck);
    seenId.add(it.id);
    out.push(it);
  }
  return { items: out, newsZeroDropped };
}

/* 教育类岗位占比上限 30%（实习/正式分别计算）：非教育类为 N 时，教育类最多 floor(3N/7) */
function applyEducationCap(items) {
  const stats = {};
  const keepIds = new Set();
  for (const type of ['intern', 'job']) {
    const ofType = items.filter((it) => it.type === type);
    const edu = ofType.filter(isEducationItem);
    const nonEduCount = ofType.length - edu.length;
    const maxEdu = Math.floor((nonEduCount * 3) / 7);
    const allowedEduIds = new Set(edu.slice(0, maxEdu).map((it) => it.id));
    const kept = ofType.filter((it) => !isEducationItem(it) || allowedEduIds.has(it.id));
    for (const it of kept) keepIds.add(it.id);
    const keptEdu = kept.filter(isEducationItem).length;
    stats[type] = {
      before: ofType.length,
      eduBefore: edu.length,
      after: kept.length,
      eduAfter: keptEdu,
      ratioBefore: ofType.length ? edu.length / ofType.length : 0,
      ratioAfter: kept.length ? keptEdu / kept.length : 0,
      dropped: edu.length - keptEdu,
    };
  }
  for (const it of items) {
    if (it.type !== 'intern' && it.type !== 'job') keepIds.add(it.id);
  }
  return { items: items.filter((it) => keepIds.has(it.id)), stats };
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
  const deduped = dedupeAndSort(merged, TODAY);
  let items = deduped.items;
  if (deduped.newsZeroDropped > 0) console.log(`[新闻筛选] 零命中就业/政策/教育关键词丢弃 ${deduped.newsZeroDropped} 条`);
  console.log(`[汇总] 抓取源: ${sourceMeta.filter((s) => s.ok).length}/${SOURCES.length} 成功；合并前 ${merged.length} 条；窗口内去重/筛选后 ${items.length} 条`);

  const capped = applyEducationCap(items);
  items = capped.items;
  for (const t of ['intern', 'job']) {
    const s = capped.stats[t];
    console.log(`[教育上限] ${t}: 教育类 ${s.eduBefore}/${s.before} (${(s.ratioBefore * 100).toFixed(1)}%) -> ${s.eduAfter}/${s.after} (${(s.ratioAfter * 100).toFixed(1)}%)，截断 ${s.dropped} 条`);
  }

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
