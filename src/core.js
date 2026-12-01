/**
 * Pure text analysis behind the web credibility check: source typing, similarity
 * clustering, first-hand-source evidence, and the verdict. Everything here is a
 * pure function over plain data (no Cordis service, no network, no timers), so
 * the engine can be tested and reused outside a running Harness.
 * @module web-credibility/core
 */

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

/**
 * Flatten an HTML document to readable text.
 * @param html - raw HTML.
 * @returns whitespace-collapsed visible text.
 */
export function htmlToText(html) {
  return decodeEntities(
    html
      .replace(OPAQUE_ELEMENTS, ' ')
      .replace(/<!--[\s\S]*?-->/gu, ' ')
      .replace(/<[^>]*>/gu, ' '),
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
  for (const match of html.matchAll(HREF)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    if (raw === '' || raw.startsWith('#') || /^(?:javascript|mailto|tel|data):/iu.test(raw)) continue
    let absolute
    try {
      absolute = new URL(raw, baseUrl)
    } catch {
      continue
    }
    if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') continue
    absolute.hash = ''
    const href = absolute.href
    if (seen.has(href)) continue
    seen.add(href)
    links.push(href)
  }
  return links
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

/**
 * Best upstream reference a page makes to a first-hand document.
 * @param links - absolute links of the page.
 * @param peerHosts - hosts of the audited sources.
 * @param boilerplate - link hosts shared by every audited page, which are page
 *   chrome rather than citations.
 * @returns the cited first-hand host, or undefined.
 */
function upstreamEvidence(links, peerHosts, boilerplate) {
  for (const link of links) {
    const host = hostOf(link)
    if (host === '' || peerHosts.has(host)) continue
    if (boilerplate.has(host) || matchesSuffix(host, BOILERPLATE_HOSTS)) continue
    if (isPrimaryHost(host)) return host
  }
  return undefined
}

/**
 * Link hosts that every audited page carries. A host cited by all of them is
 * site chrome (a filing record, a licence, a shared sidebar), not a citation.
 * Needs at least two pages that actually link out to mean anything.
 * @param entries - normalised source entries.
 * @returns the shared link hosts.
 */
function sharedLinkHosts(entries) {
  const linking = entries.filter(entry => Array.isArray(entry.links) && entry.links.length > 0)
  if (linking.length < 2) return new Set()
  let shared
  for (const entry of linking) {
    const hosts = new Set(entry.links.map(link => hostOf(link)).filter(host => host !== ''))
    if (shared === undefined) {
      shared = hosts
      continue
    }
    for (const host of shared) if (!hosts.has(host)) shared.delete(host)
    if (shared.size === 0) return shared
  }
  return shared ?? new Set()
}

/**
 * Evidence score and human-readable reasons for one page.
 * @param entry - a normalised source entry.
 * @param peerHosts - hosts of every audited source.
 * @param options - resolved plugin options.
 * @param boilerplate - link hosts shared by every audited page.
 * @returns the score, its reasons, and any cited first-hand host.
 */
function scorePage(entry, peerHosts, options, boilerplate) {
  const reasons = []
  let score = 0
  const upstream = upstreamEvidence(entry.links, peerHosts, boilerplate)
  if (isPrimaryHost(entry.host)) {
    score += 3
    reasons.push('机构或一手域名')
  }
  if (isDerivativeHost(entry.host, options.derivativeHosts)) {
    score -= 2
    reasons.push('聚合或转载平台')
  }
  if (upstream !== undefined) reasons.push(`引用一手来源 ${upstream}`)
  if (SELF_REPORTED_REPUBLISH.test(entry.text)) {
    score -= 2
    reasons.push('正文自述转载或引用他处')
  }
  return { score, reasons, upstream }
}

/**
 * Whether a fetched page carries enough text to compare with another page. A
 * page that could not be fetched only has its search summary, which is far too
 * short to prove anything about copying.
 * @param entry - a normalised source entry.
 * @returns true when the page may take part in similarity clustering.
 */
function isComparable(entry) {
  return entry.fetched === true
    && typeof entry.text === 'string'
    && entry.text.length >= MIN_TEXT_CHARS
    && entry.tokens.size >= MIN_TOKENS
}

/**
 * Union-find over the similarity matrix.
 * @param entries - normalised source entries.
 * @param threshold - similarity at which two pages join one group.
 * @returns member indexes per group, best-known pairwise ratio per group.
 */
function clusterEntries(entries, threshold) {
  const parent = entries.map((_, index) => index)
  const find = (index) => {
    let root = index
    while (parent[root] !== root) root = parent[root]
    let cursor = index
    while (parent[cursor] !== cursor) {
      const next = parent[cursor]
      parent[cursor] = root
      cursor = next
    }
    return root
  }
  const ratios = new Map()
  for (let left = 0; left < entries.length; left++) {
    if (!isComparable(entries[left])) continue
    for (let right = left + 1; right < entries.length; right++) {
      if (!isComparable(entries[right])) continue
      const ratio = overlapRatio(entries[left].tokens, entries[right].tokens)
      if (ratio <= 0) continue
      ratios.set(`${left}:${right}`, ratio)
      if (ratio < threshold) continue
      const leftRoot = find(left)
      const rightRoot = find(right)
      if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot
    }
  }
  const groups = new Map()
  for (let index = 0; index < entries.length; index++) {
    const root = find(index)
    const members = groups.get(root)
    if (members === undefined) groups.set(root, [index])
    else members.push(index)
  }
  return { groups: [...groups.values()], ratios }
}

/** Latest ratio between any two members of one group. */
function groupRatio(members, ratios) {
  let best = 0
  for (const left of members) {
    for (const right of members) {
      if (left >= right) continue
      const ratio = ratios.get(`${left}:${right}`)
      if (ratio !== undefined && ratio > best) best = ratio
    }
  }
  return best
}

/**
 * Decide whether a group has a first-hand source and who it is.
 * @param pages - scored pages of one group.
 * @returns the chosen origin, or undefined.
 */
function pickOrigin(pages) {
  let best
  for (const page of pages) {
    if (page.score < 2) continue
    if (best === undefined || page.score > best.score) best = page
  }
  return best
}

/**
 * Audit a set of pages that were already turned into entries.
 * @param entries - `{ url, host, title, publishedAt, text, tokens, fetched, failure, links }`.
 * @param options - `{ similarityThreshold, derivativeHosts }` plus ignored extras.
 * @returns the report consumed by {@link renderReport}.
 */
export function auditEntries(entries, options = {}) {
  const threshold = typeof options.similarityThreshold === 'number' ? options.similarityThreshold : 0.45
  const derivativeHosts = Array.isArray(options.derivativeHosts) ? options.derivativeHosts : []
  const peerHosts = new Set(entries.map(entry => entry.host).filter(host => host !== ''))
  const peerSites = new Set(entries.map(entry => siteKey(entry.host)).filter(site => site !== ''))
  const boilerplate = sharedLinkHosts(entries)
  const resolved = { derivativeHosts }
  const scored = entries.map((entry) => {
    const evidence = scorePage(entry, peerHosts, resolved, boilerplate)
    return {
      url: entry.url,
      host: entry.host,
      site: siteKey(entry.host),
      title: entry.title,
      publishedAt: entry.publishedAt,
      fetched: entry.fetched === true,
      comparable: isComparable(entry),
      failure: entry.failure,
      score: evidence.score,
      reasons: evidence.reasons,
      upstream: evidence.upstream,
    }
  })
  const { groups, ratios } = clusterEntries(entries, threshold)
  const audited = groups.map((members) => {
    const pages = members.map(index => scored[index])
    const sites = [...new Set(pages.map(page => page.site).filter(site => site !== ''))]
    const corroborated = sites.length >= 2
    const dated = pages
      .filter(page => typeof page.publishedAt === 'string' && page.publishedAt !== '')
      .map(page => ({ page, time: Date.parse(page.publishedAt) }))
      .filter(item => Number.isFinite(item.time))
    if (corroborated && dated.length >= 2) {
      const earliest = dated.reduce((best, item) => (item.time < best.time ? item : best))
      const later = dated.some(item => item !== earliest && item.time - earliest.time >= 24 * 60 * 60 * 1000)
      if (later) {
        earliest.page.score += 2
        earliest.page.reasons.push('发布时间明显早于同组其他来源')
      }
    }
    const origin = corroborated ? pickOrigin(pages) : undefined
    const upstreamHost = corroborated
      ? pages.find(page => page.upstream !== undefined)?.upstream
      : undefined
    for (const page of pages) {
      if (!corroborated) page.role = 'isolated'
      else if (origin !== undefined && page === origin) page.role = 'origin'
      else if (page.upstream !== undefined) page.role = 'traceable'
      else page.role = 'corroborating'
    }
    return {
      sites,
      pages,
      corroborated,
      ratio: groupRatio(members, ratios),
      originUrl: origin?.url,
      upstreamHost,
    }
  })
  const corroboratedGroups = audited.filter(group => group.corroborated)
  const anchoredGroups = corroboratedGroups.filter(group => group.originUrl !== undefined || group.upstreamHost !== undefined)
  const fetched = scored.filter(page => page.fetched).length
  let verdict
  if (corroboratedGroups.length === 0) verdict = peerSites.size <= 1 ? 'single-source' : 'uncorroborated'
  else if (anchoredGroups.length > 0) verdict = 'corroborated-with-origin'
  else verdict = 'corroborated-no-origin'
  let grade
  if (verdict === 'corroborated-with-origin') grade = 'high'
  else if (verdict === 'corroborated-no-origin') grade = 'medium'
  else grade = 'low'
  return {
    verdict,
    grade,
    checked: scored.length,
    fetched,
    failed: scored.length - fetched,
    sites: [...peerSites],
    groups: audited,
    pages: scored,
  }
}

/** Per-grade label shown to the user. */
const GRADE_LABELS = {
  high: '较高（可回溯一手来源）',
  medium: '中等（多源正文重合，但未识别到一手信源）',
  low: '偏低（无法形成多源重合）',
}

/** Per-role label shown to the user. */
const ROLE_LABELS = {
  origin: '疑似首发',
  traceable: '交叉印证·已指向一手来源',
  corroborating: '交叉印证（未识别到一手来源）',
  isolated: '未获印证',
}

/** Header used when the block rides on a web search result. */
export const SEARCH_HEADING = '【信度核查 · 本段由插件自动生成，不属于网页内容】'

/** Header used when the block is the whole answer of `web_source_audit`. */
export const AUDIT_HEADING = '【信度核查 · 本段由插件自动生成】'

/**
 * Short address of one page: host plus path, so a line in the report can be
 * matched to the source list of the search card without pasting a long URL.
 * @param url - absolute page URL.
 * @returns at most 52 characters of `host/path`.
 */
function shortAddress(url) {
  const text = String(url).replace(/^https?:\/\//u, '').replace(/[?#].*$/u, '')
  return text.length <= 52 ? text : `${text.slice(0, 51)}…`
}

/**
 * Render a report as the markdown block appended to tool output.
 * @param report - the value {@link auditEntries} returned.
 * @param heading - first line; defaults to the web-search wording.
 * @returns the Chinese markdown block, headed by a marker the model can find.
 */
export function renderReport(report, heading = SEARCH_HEADING) {
  const lines = [heading]
  const checked = report.checked
  const corroborated = report.groups.filter(group => group.corroborated)
  const comparable = report.pages.filter(page => page.comparable === true).length
  const bestPercent = Math.round(corroborated.reduce((best, group) => Math.max(best, group.ratio), 0) * 100)
  const unanchored = corroborated.length - corroborated.filter(group => group.originUrl !== undefined || group.upstreamHost !== undefined).length
  if (checked === 1) {
    lines.push(`结论：仅 1 个来源（${report.sites.join('、')}），无法交叉印证；信度${GRADE_LABELS.low}。`)
  } else if (comparable < 2) {
    lines.push(comparable === 0
      ? `结论：${checked} 个来源中没有任何一个页面能取到足量正文（抓取失败或正文过短），无法比对是否互为转载；信度${GRADE_LABELS.low}。`
      : `结论：${checked} 个来源中只有 1 个取到足量正文，其余抓取失败或正文过短，无法比对是否互为转载；信度${GRADE_LABELS.low}。`)
  } else if (report.verdict === 'single-source') {
    lines.push(`结论：${checked} 个来源都来自 ${report.sites.join('、')}，同一站点的多篇内容不构成多源交叉印证；信度${GRADE_LABELS.low}。`)
  } else if (report.verdict === 'uncorroborated') {
    lines.push(`结论：${comparable} 个可比对的页面正文互不重合，未形成交叉印证；信度${GRADE_LABELS.low}。`)
  } else if (report.verdict === 'corroborated-no-origin') {
    lines.push(`结论：多个来源内容交叉印证（正文重合最高 ${bestPercent}%），但没有可识别的首发信源，疑似同源转载或转写；信度${GRADE_LABELS.medium}。`)
  } else {
    const mixed = unanchored > 0 ? `；另有 ${unanchored} 个交叉印证组未找到一手来源` : ''
    lines.push(`结论：多个来源内容交叉印证（正文重合最高 ${bestPercent}%），并出现可回溯的一手来源${mixed}；信度${GRADE_LABELS.high}。`)
  }
  for (const group of report.groups) {
    const label = group.corroborated
      ? `交叉印证组（${group.sites.length} 个站点，正文重合 ${Math.round(group.ratio * 100)}%）`
      : '独立来源'
    lines.push(`- ${label}`)
    for (const page of group.pages) {
      const parts = [ROLE_LABELS[page.role] ?? page.role]
      if (page.reasons.length > 0) parts.push(page.reasons.join('、'))
      if (page.fetched !== true) parts.push(page.failure === undefined ? '仅依据搜索摘要' : `仅依据搜索摘要：${page.failure}`)
      else if (page.comparable !== true) parts.push('正文过短，未参与比对')
      lines.push(`  - ${shortAddress(page.url)} — ${parts.join('；')}`)
    }
  }
  const origins = report.pages.filter(page => page.role === 'origin')
  const upstreams = [...new Set(report.pages.map(page => page.upstream).filter(host => host !== undefined))]
  if (origins.length > 0) {
    lines.push(`- 回溯建议：先核对 ${origins.map(page => page.url).join('、')}，再决定是否引用。`)
  } else if (upstreams.length > 0) {
    lines.push(`- 回溯建议：这些页面指向一手来源 ${upstreams.join('、')}，引用前先核对该来源本身。`)
  } else {
    lines.push('- 回溯建议：自行查找官方公告、论文、监管文件或当事人声明等一手材料后再引用。')
  }
  const available = typeof report.available === 'number' ? report.available : checked
  const coverage = []
  if (available > checked) coverage.push(`检索结果共 ${available} 条，本次抽查 ${checked} 条`)
  if (report.failed > 0) coverage.push(`其中 ${report.failed} 条仅依据搜索摘要`)
  if (coverage.length > 0) lines.push(`覆盖：${coverage.join('；')}。`)
  lines.push('（机器文本比对，不等于事实核查；结论只用于提示来源可靠程度。）')
  return lines.join('\n')
}