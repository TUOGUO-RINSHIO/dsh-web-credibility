/**
 * Network half of the credibility check: fetch each candidate page once through
 * `ctx.web`, turn it into an analysis entry, and hand the entries to the pure
 * engine. Every fetch is bounded by the caller's deadline and cancellation
 * signal so a slow site can never hold a tool call open.
 * @module web-credibility/audit
 */

import { keyOf, traceLinks, locateClaim, renderLedger } from './evidence.js'
import {
  MIN_SNIPPET_TOKENS,
  SNIPPET_GROUP_THRESHOLD,
  auditEntries,
  extractLinks,
  labelledLinks,
  hostOf,
  htmlToText,
  overlapRatio,
  renderReport,
  siteKey,
  textTokens,
} from './core.js'

/** Largest body a single fetch may contribute to similarity, in characters. */
const TEXT_SLICE = 6000
const CLAIM_SLICE = 24000

/**
 * Whether a source record is usable.
 * @param source - candidate source from a search result.
 * @returns true when it carries an http(s) URL.
 */
function usableSource(source) {
  if (typeof source !== 'object' || source === null || Array.isArray(source)) return false
  const { url } = source
  if (typeof url !== 'string' || url.trim() === '') return false
  return Boolean(keyOf(url.trim()))
}

/**
 * Text a search result shows before any page is fetched: the title plus the
 * summary, else the snippet. Titles matter here because reposts of one story
 * usually share a near-identical headline even when each outlet rewrites its own
 * lede, so the title is the stable signal that two results cover one event.
 */
function excerptOf(source) {
  const title = typeof source.title === 'string' ? source.title : ''
  const body = typeof source.summary === 'string' && source.summary !== ''
    ? source.summary
    : typeof source.snippet === 'string' ? source.snippet : ''
  return `${title} ${body}`.trim()
}

/**
 * The largest group of results from different publishers whose search excerpts
 * overlap the most. Search engines usually rank first-hand pages above the pages
 * that copy them, so the reposting cluster that answers "are these all the same
 * story?" can sit below unrelated results; comparing excerpts costs nothing and
 * keeps that cluster in the audit. Two hosts of one publisher never belong to the
 * same group: they cannot show that independent sites agree.
 * @param sources - usable sources in result order.
 * @param size - how many group members to keep at most.
 * @returns the group, when it has at least two members.
 */
function excerptGroup(sources, size) {
  const keys = sources.map(source => siteKey(hostOf(source.url)))
  const tokens = sources.map((source) => {
    const excerpt = excerptOf(source)
    return excerpt === '' ? undefined : textTokens(excerpt.slice(0,1000))
  })
  const neighbours = sources.map(() => [])
  for (let left = 0; left < sources.length; left++) {
    const leftTokens = tokens[left]
    if (leftTokens === undefined || leftTokens.size < MIN_SNIPPET_TOKENS) continue
    for (let right = left + 1; right < sources.length; right++) {
      if (keys[left] === keys[right]) continue
      const rightTokens = tokens[right]
      if (rightTokens === undefined || rightTokens.size < MIN_SNIPPET_TOKENS) continue
      const ratio = overlapRatio(leftTokens, rightTokens, MIN_SNIPPET_TOKENS)
      if (ratio < SNIPPET_GROUP_THRESHOLD) continue
      neighbours[left].push({ index: right, ratio })
      neighbours[right].push({ index: left, ratio })
    }
  }
  let anchor
  for (let index = 0; index < sources.length; index++) {
    if (neighbours[index].length === 0) continue
    if (anchor === undefined || neighbours[index].length > neighbours[anchor].length) anchor = index
  }
  if (anchor === undefined) return undefined
  const ordered = [...neighbours[anchor]].sort((left, right) => right.ratio - left.ratio)
  const distinct = new Set([keys[anchor]])
  const group = [anchor]
  for (const { index } of ordered) {
    if (distinct.has(keys[index])) continue
    distinct.add(keys[index])
    group.push(index)
    if (group.length >= size) break
  }
  return group
}

/**
 * Choose the sources to audit: the excerpt group first, then one source per site
 * in result order, so a single site cannot take the whole budget.
 * @param sources - candidate sources.
 * @param limit - maximum count.
 * @returns the accepted sources; their order is the audit order.
 */
export function pickSources(sources, limit) {
  if (!Array.isArray(sources)) return []
  const usable = []
  const seen = new Set()
  for (const source of sources.slice(0, 80)) {
    if (!usableSource(source)) continue
    const url = String(source.url).trim()
    const key = keyOf(url)
    if (seen.has(key)) continue
    seen.add(key)
    usable.push(source)
  }
  const picked = []
  const taken = new Set()
  if (limit >= 2) {
    const group = excerptGroup(usable, Math.min(limit, 3))
    if (group !== undefined) {
      for (const index of group) {
        picked.push(usable[index])
        taken.add(usable[index])
      }
    }
  }
  const sites = new Set(picked.map(source => siteKey(hostOf(source.url))))
  const deferred = []
  for (const source of usable) {
    if (picked.length >= limit) break
    if (taken.has(source)) continue
    const site = siteKey(hostOf(source.url))
    if (site !== '' && sites.has(site)) {
      deferred.push(source)
      continue
    }
    if (site !== '') sites.add(site)
    picked.push(source)
    taken.add(source)
  }
  for (const source of deferred) {
    if (picked.length >= limit) break
    picked.push(source)
  }
  return picked.slice(0, limit)
}

/** Field names under which a JSON-wrapped response tends to carry the document. */
const WRAPPED_FIELDS = ['html', 'content', 'data', 'body', 'result']

/** Whether a string looks like a markup document rather than plain text. */
const MARKUP = /<\/(?:p|div|span|a|h1|h2|h3|li|td|article|body|html)>|<html[\s>]/iu

/**
 * A local HTTP provider returns exactly what the server sent, so some sites hand
 * back markup inside a JSON string (an API or bot-check wrapper) or declare
 * `text/plain` for a page. Unwrap those shapes before extracting text; without
 * this, the "text" is escaped markup and page similarity is meaningless.
 * @param raw - body content as the provider returned it.
 * @param kind - the provider's content classification.
 * @returns the document and whether it should be parsed as markup.
 */
export function normalizeBody(raw, kind) {
  let content = raw
  const trimmed = raw.trim()
  if (trimmed.length > 1 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed === 'string') content = parsed
    } catch {
      // Not a JSON string; keep the body as sent.
    }
  } else if (/^\{\s*"/u.test(trimmed)) {
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const record = parsed
        const nested = WRAPPED_FIELDS
          .map(field => record[field])
          .find(candidate => typeof candidate === 'string' && MARKUP.test(candidate))
        if (typeof nested === 'string') content = nested
      }
    } catch {
      // Not JSON; keep the body as sent.
    }
  }
  return { content, looksMarkup: kind === 'html' || MARKUP.test(content) }
}

/**
 * Fetch one page under the shared deadline.
 * @param ctx - context whose `web` service performs the fetch.
 * @param source - the source to fetch.
 * @param options - resolved plugin options.
 * @param signal - the tool call's cancellation signal.
 * @param deadline - wall-clock budget end, in epoch milliseconds.
 * @returns the page outcome; failures carry a short reason.
 */
async function fetchOne(ctx, source, options, signal, deadline) {
  if (signal?.aborted) return { ok: false, reason: '核查被取消' }
  const remaining = deadline - Date.now()
  if (remaining < 300) return { ok: false, reason: '超出本次核查时间预算' }
  const timeoutMs = Math.min(options.fetchTimeoutMs, remaining)
  const timeout = new AbortController()
  const pageSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  let onAbort
  const aborted = new Promise(resolve => {
    onAbort = () => resolve(undefined)
    pageSignal.addEventListener('abort', onAbort, { once: true })
  })
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  const abortOutcome = () => ({ ok: false, reason: signal?.aborted ? '核查被取消' : '抓取超时' })
  try {
    const result = await Promise.race([ctx.web.fetch({ url: source.url }, pageSignal), aborted])
    if (pageSignal.aborted) return abortOutcome()
    const status = typeof result?.statusCode === 'number' ? result.statusCode : 0
    if (status < 200 || status >= 300) return { ok: false, reason: `HTTP ${status}` }
    const body = result?.body ?? {}
    const raw = typeof body.content === 'string' ? body.content : ''
    if (['binary', 'image', 'audio', 'video'].includes(body.kind) || raw.startsWith('%PDF-'))
      return { ok: false, reason: '不支持此正文格式' }
    const rawLimit = 1_000_000
    if (raw.length > rawLimit && /^[\s]*[{"\[]/u.test(raw)) return {ok:false,reason:'封装文档超过解析上限'}
    const { content, looksMarkup } = normalizeBody(raw.slice(0,rawLimit), body.kind)
    const text = looksMarkup ? htmlToText(content) : content.replace(/\s+/gu, ' ').trim()
    if (text.length < 2000 && /^(?:just a moment|verify (?:you are|that you are) human|attention required!|checking your browser|请完成安全验证|正在验证您是否是真人)/iu.test(text))
      return { ok: false, reason: '返回的是访问验证页，不是文章正文' }
    if (text.length < 32) return { ok: false, reason: '正文过短，无法核对' }
    return { ok: true, text: text.slice(0, TEXT_SLICE), claimText: text.slice(0, CLAIM_SLICE), claimTruncated: raw.length > rawLimit || text.length > CLAIM_SLICE, labelled: looksMarkup ? labelledLinks(content,source.url) : [], links: looksMarkup ? extractLinks(content, source.url) : [] }
  } catch {
    return pageSignal.aborted ? abortOutcome() : { ok: false, reason: '抓取失败' }
  } finally {
    clearTimeout(timer)
    pageSignal.removeEventListener('abort', onAbort)
  }
}

/**
 * Fetch every page concurrently and build the entries the engine expects.
 * @param ctx - context whose `web` service performs the fetches.
 * @param sources - the sources to analyse.
 * @param options - resolved plugin options.
 * @param signal - the tool call's cancellation signal.
 * @returns one entry per source, in source order.
 */
async function buildEntries(ctx, sources, options, signal) {
  const deadline = Date.now() + options.budgetMs
  const pages = await Promise.all(sources.map(source => fetchOne(ctx, source, options, signal, deadline)))
  return sources.map((source, index) => {
    const page = pages[index]
    const fallback = typeof source.summary === 'string' && source.summary !== ''
      ? source.summary
      : typeof source.snippet === 'string' ? source.snippet : ''
    const text = page.ok ? page.text : fallback
    return {
      url: String(source.url).trim(),
      host: hostOf(source.url),
      title: typeof source.title === 'string' ? source.title : undefined,
      publishedAt: typeof source.publishedAt === 'string' ? source.publishedAt : undefined,
      text,
      tokens: textTokens(text),
      claimText: page.ok ? page.claimText : undefined,
      claimTruncated: page.ok && page.claimTruncated,
      fetched: page.ok,
      failure: page.ok ? undefined : page.reason,
      labelled: page.ok ? page.labelled : [],
      links: page.ok && Array.isArray(page.links) ? page.links : [],
    }
  })
}

/**
 * Run the full audit for one set of sources.
 * @param ctx - context whose `web` service performs the fetches.
 * @param sources - candidate sources, already limited by the caller.
 * @param options - resolved plugin options.
 * @param signal - the tool call's cancellation signal.
 * @param view - `{ available, heading }`: how many results the caller had in
 *   total, and the block's first line.
 * @returns the report and its rendered block, or undefined for an empty set.
 */
export async function auditSources(ctx, sources, options, signal, view = {}) {
  const picked = pickSources(sources, options.maxSources)
  if (picked.length === 0) return undefined
  const entries = await buildEntries(ctx, picked, options, signal)
  const report = auditEntries(entries, options)
  report.available = typeof view.available === 'number' ? view.available : sources.length
  report.trails = traceLinks(entries)
  if (view.claim) report.claimEvidence = locateClaim(view.claim, entries)
  return { report, markdown: renderReport(report, view.heading) + '\n' + renderLedger(report) }
}

/**
 * Project a report into the JSON value the `web_source_audit` tool returns.
 * @param report - the engine report.
 * @param markdown - the rendered block.
 * @returns a lossless JSON value.
 */
export function reportValue(report, markdown) {
  return {
    verdict: report.verdict,
    grade: report.grade,
    checked: report.checked,
    fetched: report.fetched,
    gradeScope: 'source-traceability',
    sharedTrails: report.trails ?? [],
    ...(report.claimEvidence ? { claimEvidence: report.claimEvidence } : {}),
    report: markdown,
    sources: report.pages.map(page => ({
      url: page.url,
      host: page.host,
      role: page.role,
      score: page.score,
      ...page.failure === undefined ? {} : { failure: page.failure },
    })),
  }
}
