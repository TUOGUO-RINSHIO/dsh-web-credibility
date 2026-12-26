/**
 * Pure text analysis behind the web credibility check: source typing, similarity
 * clustering, first-hand-source evidence, and the verdict. Everything here is a
 * pure function over plain data (no Cordis service, no network, no timers), so
 * the engine can be tested and reused outside a running Harness.
 * @module web-credibility/core
 */

import { safeText } from './display.js'

/** Host suffixes that usually republish or aggregate someone else's reporting. */
export const DERIVATIVE_HOSTS = [
  'baidu.com',
  'baijiahao.baidu.com',
  'sohu.com',
  '163.com',
  'sina.com.cn',
  'sina.cn',
  'qq.com',
  'ifeng.com',
  'toutiao.com',
  'zhihu.com',
  'jianshu.com',
  'csdn.net',
  'cnblogs.com',
  '51cto.com',
  'juejin.cn',
  'segmentfault.com',
  'oschina.net',
  'docin.com',
  'doc88.com',
  '360doc.com',
  'yidianzixun.com',
  'weibo.com',
  'douban.com',
  'tieba.baidu.com',
  'medium.com',
  'reddit.com',
  'quora.com',
  'pinterest.com',
  'facebook.com',
  'x.com',
  'twitter.com',
  'linkedin.com',
]

/** Host suffixes of institutions and publishers that are first-hand by nature. */
const PRIMARY_HOST_PATTERNS = [
  /(^|\.)gov$/u,
  /(^|\.)gov\.[a-z]{2}$/u,
  /(^|\.)mil$/u,
  /(^|\.)edu$/u,
  /(^|\.)edu\.[a-z]{2}$/u,
  /(^|\.)ac\.[a-z]{2}$/u,
  /^arxiv\.org$/u,
  /(^|\.)doi\.org$/u,
  /(^|\.)ncbi\.nlm\.nih\.gov$/u,
  /(^|\.)who\.int$/u,
  /(^|\.)un\.org$/u,
  /(^|\.)worldbank\.org$/u,
  /(^|\.)imf\.org$/u,
  /(^|\.)oecd\.org$/u,
  /(^|\.)iso\.org$/u,
  /(^|\.)ieee\.org$/u,
  /(^|\.)acm\.org$/u,
  /(^|\.)nature\.com$/u,
  /(^|\.)science\.org$/u,
  /(^|\.)thelancet\.com$/u,
  /(^|\.)nejm\.org$/u,
  /(^|\.)wipo\.int$/u,
  /^patents\.google\.com$/u,
]

/**
 * Host suffixes that appear in page chrome — filing records, licence links —
 * rather than as a citation of a source. Counting these as first-hand evidence
 * would mark every page that carries a footer as traceable.
 */
const BOILERPLATE_HOSTS = [
  'beian.miit.gov.cn',
  'beian.gov.cn',
  'creativecommons.org',
  'w3.org',
]

/** Phrases by which a page says its own text came from somewhere else. Kept
 * narrow on purpose: bare English `via` and `source:` occur in ordinary prose
 * ("memory via scalable lookup"), and a false "this is a repost" label costs
 * more than a missed one.
 */
const SELF_REPORTED_REPUBLISH =
  /转载自|转自[:：]|本文转载|原文链接|原文出处|版权归原作者|编译自|据[^。，,]{0,12}(报道|消息|披露)|this (?:article|story) (?:originally )?appeared/iu

/**
 * Minimum amount of extracted text for a page to be worth comparing. Below this
 * a page is navigation, a cookie banner, or a stub, and containment against it
 * says nothing about copying.
 */
const MIN_TEXT_CHARS = 600

/** Minimum token count for a page to be worth comparing. */
const MIN_TOKENS = 150

/**
 * Minimum token count for two search excerpts to be compared before any page is
 * fetched. Excerpts are a sentence or two, so this bar is far below the one that
 * decides whether two pages are copies.
 */
export const MIN_SNIPPET_TOKENS = 60

/**
 * Excerpt similarity at which two search results are assumed to cover the same
 * story and should both be audited.
 */
export const SNIPPET_GROUP_THRESHOLD = 0.35

/**
 * Registerable host of a URL: lowercased hostname without a leading `www.`.
 * @param url - any URL string.
 * @returns the host, or an empty string for an unparsable URL.
 */
export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, '')
  } catch {
    return ''
  }
}

/**
 * Whether a host is, or is a subdomain of, one of the given suffixes.
 * @param host - lowercased hostname.
 * @param suffixes - host suffixes.
 * @returns true for a match.
 */
function matchesSuffix(host, suffixes) {
  if (host === '') return false
  return suffixes.some(suffix => host === suffix || host.endsWith(`.${suffix}`))
}

/**
 * Second-level labels that belong to a multi-part suffix, so `stats.gov.cn` and
 * `bbc.co.uk` keep three labels instead of collapsing to `gov.cn` or `co.uk`.
 */
const MULTI_PART_SUFFIX_LABELS = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'mil'])

/**
 * Publisher key of a host: the registrable domain, by label count. A site's
 * mobile and desktop hosts (`m.163.com`, `www.163.com`) and its subdomains
 * (`news.qq.com`) belong to ONE publisher, and must not count as two independent
 * sites corroborating each other.
 * @param host - lowercased hostname.
 * @returns the publisher key, or the host when it is already minimal.
 */
export function siteKey(host) {
  if (host === '') return ''
  const labels = host.split('.')
  if (labels.length <= 2) return host
  const parent = labels[labels.length - 2]
  if (parent !== undefined && MULTI_PART_SUFFIX_LABELS.has(parent)) return labels.slice(-3).join('.')
  return labels.slice(-2).join('.')
}

/**
 * Whether this host usually republishes or aggregates other people's reporting.
 * @param host - lowercased hostname.
 * @param extra - additional suffixes from the plugin configuration.
 * @returns true for a match.
 */
export function isDerivativeHost(host, extra = []) {
  return matchesSuffix(host, DERIVATIVE_HOSTS) || matchesSuffix(host, extra)
}

/**
 * Whether this host is institutionally first-hand (registry, government,
 * university, preprint, journal, or patent office).
 * @param host - lowercased hostname.
 * @returns true for a match.
 */
export function isPrimaryHost(host) {
  if (host === '') return false
  return PRIMARY_HOST_PATTERNS.some(pattern => pattern.test(host))
}

/** Named and numeric HTML entities this converter knows. */
const NAMED_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  '#34': '"',
}

/**
 * Decode the small set of entities that survives tag stripping.
 * @param text - raw text containing entities.
 * @returns decoded text.
 */
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, code) => {
    const named = NAMED_ENTITIES[String(code).toLowerCase()]
    if (named !== undefined) return named
    if (/^#x/iu.test(code)) {
      const point = Number.parseInt(String(code).slice(2), 16)
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match
    }
    if (code.startsWith('#')) {
      const point = Number.parseInt(String(code).slice(1), 10)
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match
    }
    return match
  })
}

/** Elements whose content never reaches the extracted text. */
const OPAQUE_ELEMENTS = /<(script|style|noscript|template|svg|iframe|canvas)\b[^>]*>[\s\S]*?<\/\1>/giu
const PAGE_CHROME = /<(nav|aside|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/giu

function documentMarkup(html) {
  const cleaned = html.replace(OPAQUE_ELEMENTS, ' ').replace(PAGE_CHROME, ' ').replace(/<!--[\s\S]*?-->/gu, ' ')
  return /<main\b[^>]*>([\s\S]*?)<\/main\s*>/iu.exec(cleaned)?.[1] ?? cleaned
}

/**
 * Flatten an HTML document to readable text.
 * @param html - raw HTML.
 * @returns whitespace-collapsed visible text.
 */
export function htmlToText(html) {
  return decodeEntities(
    documentMarkup(html).replace(/<[^>]*>/gu, ' '),
  )
    .replace(/\s+/gu, ' ')
    .trim()
}

/** One `href` occurrence in raw HTML. */
const HREF = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/giu

/**
 * Every absolute http(s) link in a document, in document order, without repeats.
 * @param html - raw HTML.
 * @param baseUrl - URL relative links resolve against.
 * @returns absolute link targets.
 */
export function extractLinks(html, baseUrl) {
  const links = []
  const seen = new Set()
  for (const match of documentMarkup(html).matchAll(HREF)) {
    const raw = decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim()
    if (raw === '' || raw.startsWith('#') || /^(?:javascript|mailto|tel|data):/iu.test(raw)) continue
    let absolute
    try {
      absolute = new URL(raw, baseUrl)
    } catch {
      continue
    }
    if ((absolute.protocol !== 'http:' && absolute.protocol !== 'https:') || absolute.username || absolute.password) continue
    absolute.hash = ''
    const href = absolute.href
    if (seen.has(href)) continue
    seen.add(href)
    links.push(href)
  }
  return links
}

/**
 * A labelled in-body link can be worth opening even on an unfamiliar domain.
 * The label is supplied by the page, not a verification of its destination.
 */
export function labelledLinks(html, baseUrl) {
  const from = documentMarkup(html), out = new Set()
  for (const m of from.matchAll(/<a\b([^>]{0,4096})>([\s\S]{0,800}?)<\/a\s*>/giu)) {
    if (!/原始(?:数据|记录|报告)|研究原文|公告原文|原文链接|会议纪要|官方公告|全文报告|会议记录|\b(?:original (?:study|report|document)|full report|source data|meeting minutes|official statement|read the (?:paper|report))\b/iu.test(htmlToText(m[2]))) continue
    for (const u of extractLinks(m[0], baseUrl)) out.add(u)
    if (out.size >= 20) break
  }
  return [...out]
}

/**
 * Comparable token set of a text: latin words of three or more characters plus
 * character bigrams for Han and kana. Two pages on one topic share tokens only
 * when they actually share wording.
 * @param text - plain text.
 * @returns the token set.
 */
export function textTokens(text) {
  const tokens = new Set()
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  if (normalized === '') return tokens
  for (const match of normalized.matchAll(/[a-z0-9]{3,}/gu)) tokens.add(match[0])
  const chars = [...normalized].filter(char => /[\u3040-\u30ff\u3400-\u9fff]/u.test(char))
  for (let index = 0; index + 1 < chars.length; index++) tokens.add(`\u0000${chars[index]}${chars[index + 1]}`)
  return tokens
}

/**
 * Share of the smaller token set that also occurs in the larger one. This is
 * containment rather than symmetric Jaccard, so a rewritten repost still counts
 * as overlapping the page it copies.
 * @param left - first token set.
 * @param right - second token set.
 * @param minTokens - smallest token count on either side worth comparing.
 * @returns ratio in [0, 1]; 0 when either side is too small to compare.
 */
export function overlapRatio(left, right, minTokens = MIN_TOKENS) {
  if (left.size < minTokens || right.size < minTokens) return 0
  const [small, large] = left.size <= right.size ? [left, right] : [right, left]
  let shared = 0
  for (const token of small) if (large.has(token)) shared++
  return shared / small.size
}

const GENERIC_PATH = /^\/(?:index\.(?:html?|php)|(?:[^/]+\/)?(?:about|contact|privacy|terms|help|home)\/?)?$/iu
const TRACKING_PARAMETERS = /^(?:utm_.+|fbclid|gclid)$/iu

function documentUrl(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return undefined
  const host = hostOf(url.href)
  if (!isPrimaryHost(host) || matchesSuffix(host, BOILERPLATE_HOSTS) || GENERIC_PATH.test(url.pathname)) return undefined
  if (host === 'doi.org' && !/^\/10\.\d{4,9}\/\S+$/u.test(url.pathname)) return undefined
  if (host === 'arxiv.org' && !/^\/(?:abs|pdf)\/\S+$/u.test(url.pathname)) return undefined
  url.hostname = host
  url.hash = ''
  for (const name of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMETERS.test(name)) url.searchParams.delete(name)
  }
  return url.href
}

function isComparable(entry) {
  return entry.fetched === true && typeof entry.text === 'string'
    && entry.text.length >= MIN_TEXT_CHARS && entry.tokens.size >= MIN_TOKENS
}

function scorePage(entry, derivativeHosts) {
  const reasons = []
  let score = 0
  const comparable = isComparable(entry)
  const derivative = isDerivativeHost(entry.host, derivativeHosts)
  const repost = entry.fetched === true && SELF_REPORTED_REPUBLISH.test(entry.text)
  const document = documentUrl(entry.url)
  const candidate = comparable && !repost && !derivative ? document : undefined
  const citations = entry.fetched === true
    ? [...new Set((entry.links ?? []).map(documentUrl).filter(url => url !== undefined && url !== document))]
    : []
  if (candidate) {
    score += 3
    reasons.push('机构原文候选')
  } else if (isPrimaryHost(entry.host)) {
    reasons.push('机构域名')
  }
  if (derivative) {
    score -= 2
    reasons.push('发布平台常见聚合或转载')
  }
  if (repost) {
    score -= 2
    reasons.push('正文注明转载或引用他处')
  }
  if (citations.length) reasons.push('发现可回查的具体文献链接')
  return {
    url: entry.url, host: entry.host, site: siteKey(entry.host),
    fetched: entry.fetched === true, comparable, failure: entry.failure,
    publishedAt: entry.publishedAt, candidate, citations, score, reasons,
  }
}

// Shared topic vocabulary alone does not establish copied wording. Keep token
// order as a second gate; mark a match only with several shared local phrases.
function orderedPhrases(text) {
  const tokens = text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}\d]+/gu) ?? []
  const phrases = new Set()
  for (let i = 3; i < tokens.length; i++) phrases.add(tokens.slice(i-3,i+1).join(' '))
  return phrases
}

function pairKey(left, right) {
  return left < right ? left + ':' + right : right + ':' + left
}

// Merge the strongest matches first. Every pair across a merge must pass the threshold.
function clusterEntries(entries, pages, threshold) {
  const phrases = entries.map((e,i) => pages[i].comparable ? orderedPhrases(e.text) : new Set())
  const membership = entries.map((_, index) => [index])
  const ratios = new Map()
  const matches = []
  for (let left = 0; left < entries.length; left++) {
    if (!pages[left].comparable) continue
    for (let right = left + 1; right < entries.length; right++) {
      if (!pages[right].comparable) continue
      const lexical = overlapRatio(entries[left].tokens, entries[right].tokens)
      const order = lexical >= threshold ? overlapRatio(phrases[left],phrases[right],12) : 0
      const ratio = order >= 0.12 ? lexical : 0
      ratios.set(pairKey(left, right), ratio)
      if (ratio >= threshold) matches.push({ left, right, ratio })
    }
  }
  matches.sort((a, b) => b.ratio - a.ratio)
  for (const { left, right } of matches) {
    const first = membership[left]
    const second = membership[right]
    if (first === second || !first.every(a => second.every(b => (ratios.get(pairKey(a, b)) ?? 0) >= threshold))) continue
    const combined = [...first, ...second].sort((a, b) => a - b)
    for (const index of combined) membership[index] = combined
  }
  return { groups: [...new Set(membership)], ratios }
}

function groupRatio(members, ratios) {
  let weakest = 1
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      weakest = Math.min(weakest, ratios.get(pairKey(members[i], members[j])) ?? 0)
    }
  }
  return members.length > 1 ? weakest : 0
}

export function auditEntries(entries, options = {}) {
  const threshold = typeof options.similarityThreshold === 'number' ? options.similarityThreshold : 0.45
  const derivativeHosts = Array.isArray(options.derivativeHosts) ? options.derivativeHosts : []
  const pages = entries.map(entry => scorePage(entry, derivativeHosts))
  const sites = [...new Set(pages.map(page => page.site).filter(Boolean))]
  const { groups, ratios } = clusterEntries(entries, pages, threshold)
  const audited = groups.map((members) => {
    const membersPages = members.map(index => pages[index])
    const groupSites = [...new Set(membersPages.map(page => page.site).filter(Boolean))]
    const corroborated = groupSites.length >= 2
    const indexedDates = membersPages
      .map(page => ({ page, timestamp: Date.parse(page.publishedAt) }))
      .filter(entry => Number.isFinite(entry.timestamp))
      .sort((a, b) => a.timestamp - b.timestamp)
    if (corroborated && indexedDates.length >= 2 && indexedDates.at(-1).timestamp - indexedDates[0].timestamp >= 86400000) {
      indexedDates[0].page.reasons.push('搜索结果标注的日期较早，可供追溯')
    }

    const origin = membersPages.find(page => corroborated && page.candidate
      && membersPages.some(peer => peer.site !== page.site && peer.citations.includes(page.candidate)))
    const citations = [...new Set(membersPages.flatMap(page => page.citations))]
    const candidates = [...new Set(membersPages.map(page => page.candidate).filter(Boolean))]
    for (const page of membersPages) {
      if (page === origin) page.role = 'origin'
      else if (page.citations.length || page.candidate) page.role = 'traceable'
      else page.role = corroborated ? 'corroborating' : 'isolated'
    }
    return {
      sites: groupSites, pages: membersPages, corroborated,
      ratio: groupRatio(members, ratios), originUrl: origin?.candidate,
      citations, candidates,
    }
  })
  const overlapping = audited.filter(group => group.corroborated)
  const traceable = audited.some(group => group.citations.length || group.candidates.length)
  const anchoredOverlap = overlapping.some(group => group.citations.length || group.candidates.length)
  const comparable = pages.filter(page => page.comparable).length
  const fetched = pages.filter(page => page.fetched).length
  const grade = audited.length === 1 && audited[0]?.originUrl && comparable === pages.length
    ? 'high' : traceable ? 'medium' : 'low'
  const verdict = overlapping.length > 0
    ? anchoredOverlap ? 'corroborated-with-origin' : 'corroborated-no-origin'
    : sites.length <= 1 ? 'single-source' : 'uncorroborated'
  return { verdict, grade, checked: pages.length, fetched, failed: pages.length - fetched, comparable, sites, groups: audited, pages }
}

const ROLE_LABELS = {
  origin: '组内文章指向这份原文候选',
  traceable: '有可回查材料',
  corroborating: '正文重合，可能同源',
  isolated: '未建立来源关系',
}

export const SEARCH_HEADING = '【信源证据 · 插件生成】'
export const AUDIT_HEADING = SEARCH_HEADING

function shortAddress(url) {
  const text = String(url).replace(/^https?:\/\//u, '').replace(/[?#].*$/u, '')
  return text.length <= 52 ? text : text.slice(0, 51) + '…'
}

export function renderReport(report, heading = SEARCH_HEADING) {
  const lines = [heading]
  const overlapping = report.groups.filter(group => group.corroborated)
  if (report.grade === 'high') {
    lines.push('来源证据较强。原文候选已纳入正文比对，组内有文章直接引用它。请核对原文是否支持你关心的说法。')
  } else if (report.grade === 'medium') {
    lines.push('来源可以追溯。已找到可回查的材料，具体说法仍需核对。评级仅覆盖当前所见材料。')
  } else if (report.trails?.length) {
    lines.push('证据偏弱。有跨站链接线索，但尚不能确认原始作者或主张真伪。')
  } else if (overlapping.length) {
    lines.push('证据偏弱。多个站点的文字高度重合，可能来自同一条消息。目前没有可回查的原文。')
  } else if (report.verdict === 'single-source') {
    lines.push('证据不足。样本来自同一站点，仍需要其他证据。')
  } else if (report.comparable < 2) {
    lines.push('证据不足。取得的正文太少，无法判断这些页面是否同源。')
  } else {
    lines.push('证据不足。可比对的页面之间未建立明确关系，且未找到可回查的原文。')
  }
  lines.push('以上等级只评来源可追溯性，不评主张真伪。')
  lines.push('抽查 ' + report.checked + ' 篇，来自 ' + report.sites.length + ' 个站点，取得 ' + report.comparable + ' 篇可比对正文。独立采编来源数未核实。')

  for (const group of report.groups) {
    const trail = group.originUrl ? '有组内引用的原文候选'
      : group.citations.length || group.candidates.length ? '待回查原文' : '暂缺原文'
    const label = group.corroborated
      ? '可能同源报道（' + group.sites.length + ' 个站点，组内最低重合 ' + Math.round(group.ratio * 100) + '%）'
      : '未归入跨站同源组'
    lines.push('- ' + label + ' · ' + trail)
    for (const page of group.pages) {
      const parts = [ROLE_LABELS[page.role]]
      if (page.reasons.length) parts.push(...page.reasons)
      if (!page.fetched) parts.push(page.failure ? '仅有检索摘要：' + page.failure : '仅有检索摘要')
      else if (!page.comparable) parts.push('正文不足以比对')
      lines.push('  - ' + safeText(shortAddress(page.url)) + ' · ' + parts.join(' · '))
    }
  }

  const origins = [...new Set(report.groups.map(g => g.originUrl).filter(Boolean))]
  const otherDocuments = [...new Set(report.groups.flatMap(g => [...g.candidates, ...g.citations]))]
    .filter(url => !origins.includes(url))
  for (const url of origins.slice(0, 3)) lines.push('- 已参与文本比对的原文候选：' + safeText(url))
  for (const url of otherDocuments.slice(0, 3)) lines.push('- 待回查的材料：' + safeText(url))
  const available = typeof report.available === 'number' ? report.available : report.checked
  if (available > report.checked) lines.push('检索共 ' + available + ' 条，本次抽查 ' + report.checked + ' 条。')
  lines.push('本报告检查来源之间的关系。关键决策仍需核对原文及独立证据。')
  return lines.join('\n')
}
