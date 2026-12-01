/**
 * Engine check for the web-credibility plugin: pure functions only, no Harness,
 * no network. Run with `node test/core.test.mjs`.
 */
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import {
  auditEntries,
  renderReport,
  hostOf,
  siteKey,
  extractLinks,
  htmlToText,
  textTokens,
  overlapRatio,
  isPrimaryHost,
  isDerivativeHost,
} from '../src/core.js'
import { auditSources, pickSources, reportValue } from '../src/audit.js'

const S1 = '国务院常务会议今日审议通过关于加快城市地下管网更新改造的实施意见，要求各地在三年内完成老旧供水、排水、燃气管道改造，并建立管网数字化台账，明确管网普查、隐患排查和应急处置的责任主体，同时安排中央预算内投资予以支持。'
const S2 = '会议还提出要健全管网建设运维的长效机制，推动地方政府把管网改造列入年度重点任务清单，按季度报送进展，对进展缓慢的地区开展专项督导，并将考核结果与来年资金安排挂钩。'
const S3 = '住房城乡建设部门将会同有关部门制定管网普查的技术规范，统一数据格式和编码规则，建成覆盖全国的城市地下管网综合管理平台，向地方开放接口，避免各地重复建设。'
const S4 = '在资金保障方面，中央预算内投资将重点支持中西部地区和东北地区，地方要通过发行专项债券、吸引社会资本等方式拓宽融资渠道，严禁新增隐性债务，改造项目要纳入全过程绩效管理。'
const ARTICLE = `${S1}${S2}${S3}${S4}`
const BASE = `${ARTICLE}${ARTICLE}`
const REWRITE = BASE.replace(/今日/gu, '近日').replace(/要求各地/gu, '明确各地').replace(/同时安排/gu, '并将安排')

function entry(url, text, extra = {}) {
  return { url, host: hostOf(url), text, tokens: textTokens(text), fetched: true, links: [], ...extra }
}

let counter = 0
function page(host, text, extra = {}) {
  counter += 1
  return entry(`https://${host}/article/${counter}`, text, extra)
}

// --- primitives ---------------------------------------------------------
assert.equal(hostOf('https://www.Example.com/a?b=1'), 'example.com')
assert.equal(hostOf('not a url'), '')
assert.equal(siteKey('m.163.com'), '163.com')
assert.equal(siteKey('www.163.com'), '163.com')
assert.equal(siteKey('news.qq.com'), 'qq.com')
assert.equal(siteKey('www.stats.gov.cn'), 'stats.gov.cn')
assert.equal(siteKey('example.com'), 'example.com')
assert.equal(siteKey('localhost'), 'localhost')
assert.equal(isPrimaryHost('www.stats.gov.cn'), true)
assert.equal(isPrimaryHost('news.sohu.com'), false)
assert.equal(isDerivativeHost('bj.news.sohu.com'), true)
assert.equal(isDerivativeHost('example.com', ['example.com']), true)
assert.equal(extractLinks('<a href="/a">x</a><a href="https://b.example/y#z">y</a>', 'https://a.example/x').length, 2)
assert.equal(extractLinks('<a href="/a">x</a>', 'https://a.example/x')[0], 'https://a.example/a')
assert.deepEqual(extractLinks(
  '<footer><a href="https://gov.cn/not-a-citation">Footer</a></footer><p><a href="https://gov.cn/report?a=1&amp;b=2">Text</a></p>',
  'https://a.example/x',
), ['https://gov.cn/report?a=1&b=2'])
assert.equal(htmlToText('<style>p{}</style><p>你好&nbsp;世界</p><script>x</script>'), '你好 世界')
assert.ok(textTokens(BASE).size > 150, `tokens ${textTokens(BASE).size}`)
assert.ok(BASE.length >= 600, `chars ${BASE.length}`)
assert.equal(overlapRatio(textTokens(BASE), textTokens(BASE)), 1)
assert.equal(overlapRatio(textTokens(BASE), textTokens('完全无关的另一段内容')), 0)

// --- pickSources: distinct sites first, then leftovers ------------------
const pick = pickSources([
  { url: 'https://a.example/1' },
  { url: 'ftp://b.example/2' },
  { url: 'https://a.example/1' },
  { url: 'https://a.example/3' },
  { url: 'https://c.example/4' },
  { url: 'https://d.example/5' },
], 3)
assert.deepEqual(pick.map(s => s.url), ['https://a.example/1', 'https://c.example/4', 'https://d.example/5'])

// a reposting pair is picked even when it sits below unrelated results
const far = pickSources([
  { url: 'https://n1.example/a', snippet: '周末天气预报显示本市将迎来一次明显的降温过程，昼夜温差拉大到十度以上，出门记得添加衣物，早晚高峰道路湿滑，驾车出行要保持车距，公共交通客流也会明显增加，请注意错峰。' },
  { url: 'https://n2.example/b', snippet: '远洋渔业的捕捞配额谈判在本周继续，各代表团围绕金枪鱼和鳕鱼的年度上限展开讨论，科学评估报告建议把总允许捕捞量下调百分之十，渔业协会担心这会影响沿岸社区的就业与收入。' },
  { url: 'https://n3.example/c', snippet: '国务院常务会议今日审议通过关于加快城市地下管网更新改造的实施意见，要求各地在三年内完成老旧供水、排水、燃气管道改造，并建立管网数字化台账，明确责任主体。' },
  { url: 'https://n4.example/d', snippet: '国务院常务会议近日审议通过关于加快城市地下管网更新改造的实施意见，明确各地要在三年内完成老旧供水、排水、燃气管道改造，并建立管网数字化台账，明确责任主体。' },
], 3)
assert.ok(far.some(s => s.url.includes('n3.example')), JSON.stringify(far.map(s => s.url)))
assert.ok(far.some(s => s.url.includes('n4.example')), JSON.stringify(far.map(s => s.url)))
assert.equal(far.length, 3)

const options = { similarityThreshold: 0.45, derivativeHosts: [] }

// --- A. corroborated, all republishers, no first-hand source -----------
const caseA = auditEntries([
  page('news.sohu.com', BASE),
  page('baijiahao.baidu.com', BASE),
  page('www.toutiao.com', REWRITE),
], options)
assert.equal(caseA.verdict, 'corroborated-no-origin', `A verdict ${caseA.verdict}`)
assert.equal(caseA.grade, 'low')
assert.ok(caseA.pages.every(p => p.role === 'corroborating'), JSON.stringify(caseA.pages.map(p => p.role)))
assert.ok(caseA.pages.every(p => p.comparable === true))
assert.ok(renderReport(caseA).includes('可能来自同一条消息'))
console.log('A ok:', renderReport(caseA).split('\n')[1])

// --- B. corroborated with a first-hand source --------------------------
const original = page('www.gov.cn', BASE)
const caseB = auditEntries([
  page('news.sohu.com', BASE, { links: [original.url + '?utm_source=example'] }),
  original,
  page('tech.163.com', REWRITE),
], options)
assert.equal(caseB.verdict, 'corroborated-with-origin', `B verdict ${caseB.verdict}`)
assert.equal(caseB.grade, 'high')
assert.equal(caseB.pages.find(p => p.host === 'gov.cn').role, 'origin')
assert.equal(caseB.pages.find(p => p.host === 'news.sohu.com').role, 'traceable')
assert.equal(auditEntries([original], options).grade, 'medium')
assert.equal(auditEntries([
  original,
  page('news.sohu.com', BASE, { links: [original.url] }),
  page('other.example', [...BASE].reverse().join('')),
], options).grade, 'medium')
console.log('B ok:', renderReport(caseB).split('\n')[1])

// --- C. upstream citation identifies the origin ------------------------
const citePage = page('news.qq.com', BASE, { links: ['https://www.stats.gov.cn/sj/zxfb/202501/t1.html'] })
const caseC = auditEntries([
  page('finance.sina.com.cn', BASE),
  citePage,
  page('www.163.com', REWRITE),
], options)
assert.equal(caseC.verdict, 'corroborated-with-origin', `C verdict ${caseC.verdict}`)
assert.equal(caseC.grade, 'medium')
assert.equal(caseC.pages.find(p => p.host === 'news.qq.com').role, 'traceable', JSON.stringify(caseC.pages))
assert.ok(renderReport(caseC).includes('stats.gov.cn'))
assert.ok(renderReport(caseC).includes('https://stats.gov.cn/sj/zxfb/202501/t1.html'))
console.log('C ok:', renderReport(caseC).split('\n')[1])

// --- C2. a search date is a lead and does not change the rating ---------
const caseC2 = auditEntries([
  page('a.example', BASE, { publishedAt: '2025-01-02T00:00:00Z' }),
  page('b.example', REWRITE, { publishedAt: '2025-01-06T00:00:00Z' }),
  page('c.example', REWRITE, { publishedAt: '2025-01-09T00:00:00Z' }),
], options)
assert.equal(caseC2.verdict, 'corroborated-no-origin')
assert.equal(caseC2.grade, 'low')
assert.ok(caseC2.pages.find(p => p.host === 'a.example').reasons.some(reason => reason.includes('日期较早')))
console.log('C2 ok:', renderReport(caseC2).split('\n')[1])

// --- D. isolated single source ----------------------------------------
const caseD = auditEntries([page('example.org', BASE)], options)
assert.equal(caseD.verdict, 'single-source')
assert.equal(caseD.grade, 'low')
assert.equal(caseD.pages[0].role, 'isolated')
console.log('D ok:', renderReport(caseD).split('\n')[1])

// --- E. two long pages that share no wording ---------------------------
// Reversing the fixture keeps the length and token volume but leaves almost no
// shared bigrams, which is what "two long unrelated articles" looks like.
const caseE = auditEntries([
  page('a.example', BASE),
  page('b.example', [...BASE].reverse().join('')),
], options)
assert.equal(caseE.verdict, 'uncorroborated', `E verdict ${caseE.verdict}`)
assert.equal(caseE.fetched, 2)
assert.equal(caseE.pages.filter(p => p.comparable).length, 2)
assert.ok(renderReport(caseE).includes('未建立明确关系'))
console.log('E ok:', renderReport(caseE).split('\n')[1])

// --- F. nothing fetched: no comparison is claimed ----------------------
const caseF = auditEntries([
  page('news.sohu.com', BASE, { fetched: false, failure: 'HTTP 403' }),
  page('news.163.com', BASE, { fetched: false, failure: '超出本次核查时间预算' }),
], options)
assert.equal(caseF.fetched, 0)
assert.equal(caseF.verdict, 'uncorroborated')
const blockF = renderReport(caseF)
assert.ok(blockF.includes('无法判断这些页面是否同源'), blockF)
assert.ok(blockF.includes('仅有检索摘要'))
console.log('F ok:', blockF.split('\n')[1])

// --- G. same site twice does not count as corroboration ----------------
const caseG = auditEntries([
  page('news.example.com', BASE),
  page('news.example.com', REWRITE),
], options)
assert.equal(caseG.verdict, 'single-source', `G verdict ${caseG.verdict}`)
assert.ok(caseG.pages.every(p => p.role === 'isolated'))
console.log('G ok:', renderReport(caseG).split('\n')[1])

// --- G2. a site's own mobile mirror is the same publisher --------------
const caseG2 = auditEntries([
  page('www.163.com', BASE),
  page('m.163.com', BASE),
], options)
assert.equal(caseG2.verdict, 'single-source', `G2 verdict ${caseG2.verdict}`)
assert.equal(caseG2.sites.length, 1)
assert.ok(renderReport(caseG2).includes('样本来自同一站点'))
console.log('G2 ok:', renderReport(caseG2).split('\n')[1])

// --- H. self-declared repost is reported as such ----------------------
const caseH = auditEntries([
  page('a.example', `${BASE}（本文转载自某某日报）`),
  page('b.example', BASE),
], options)
assert.ok(caseH.pages.find(p => p.host === 'a.example').reasons.includes('正文注明转载或引用他处'))
assert.ok(!renderReport(caseH).includes('via '), 'generic via must not be a signal')
console.log('H ok:', renderReport(caseH).split('\n')[2])

// --- I. filing/licence links are chrome, not citations -----------------
const caseI = auditEntries([
  page('a.example', BASE, { links: ['https://beian.miit.gov.cn/x'] }),
  page('b.example', BASE, { links: ['https://beian.miit.gov.cn/x'] }),
], options)
assert.equal(caseI.verdict, 'corroborated-no-origin', `I verdict ${caseI.verdict}`)
assert.ok(caseI.pages.every(p => p.role === 'corroborating'), JSON.stringify(caseI.pages.map(p => [p.host, p.role, p.reasons])))
console.log('I ok:', renderReport(caseI).split('\n')[1])

// --- J. a real citation next to a filing link still counts --------------
const caseJ = auditEntries([
  page('a.example', BASE, { links: ['https://beian.miit.gov.cn/x', 'https://www.stats.gov.cn/y'] }),
  page('b.example', BASE),
], options)
assert.equal(caseJ.verdict, 'corroborated-with-origin', `J verdict ${caseJ.verdict}`)
assert.equal(caseJ.pages.find(p => p.host === 'a.example').role, 'traceable', JSON.stringify(caseJ.pages))
console.log('J ok:', renderReport(caseJ).split('\n')[1])

const firstStory = Array.from({ length: 180 }, (_, i) => 'firstevent' + i).join(' ')
const secondStory = Array.from({ length: 180 }, (_, i) => 'secondevent' + i).join(' ')
const connected = auditEntries([
  page('north.example', firstStory),
  page('digest.example', firstStory + ' ' + secondStory),
  page('south.example', secondStory),
], options)
assert.equal(connected.groups.length, 2)
assert.ok(connected.groups.every(group => group.sites.length < 3))

const doi = 'https://doi.org/10.1234/shared-paper'
const sharedLink = auditEntries([
  page('one.example', BASE, { links: [doi] }),
  page('two.example', BASE, { links: [doi] }),
], options)
assert.equal(sharedLink.grade, 'medium')
assert.deepEqual(sharedLink.groups[0].citations, [doi])
assert.ok(renderReport(sharedLink).includes(doi))

let slowFetchSignal
const bounded = await auditSources({ web: {
  fetch({ url }, signal) {
    if (url.includes('fast.example')) return Promise.resolve({ statusCode: 200, body: { kind: 'text', content: BASE } })
    slowFetchSignal = signal
    // This provider never observes cancellation or resolves the request.
    return new Promise(() => {})
  },
} }, [{ url: 'https://fast.example/doc' }, { url: 'https://slow.example/doc' }],
{ ...options, maxSources: 2, fetchTimeoutMs: 20, budgetMs: 1000 }, new AbortController().signal)
assert.equal(bounded.report.fetched, 1)
assert.equal(slowFetchSignal.aborted, true)
assert.match(bounded.markdown, /抓取超时/)

let postExecute
let auditTool
apply({
  on(event, handler) {
    assert.equal(event, 'tools/post-execute')
    postExecute = handler
  },
  tools: { register(tool) { auditTool = tool } },
  systemPrompt: { section() {}, getSectionOrder() { return 0 } },
  web: { async fetch() { return { statusCode: 200, body: { kind: 'text', content: BASE } } } },
}, {})
const exec = { name: 'web_search', signal: new AbortController().signal }
const search = { isError: false, value: { content: '搜索结果', sources: [{ url: original.url }], extra: 42 } }
const annotated = await postExecute(exec, search, async () => ({ kind: 'accept' }))
assert.match(annotated.value.content, /^搜索结果[\s\S]+【信源证据/)
assert.equal(annotated.value.extra, 42)
const veto = { kind: 'reject' }
assert.equal(await postExecute(exec, search, async () => veto), veto)
const manual = await auditTool.execute({ urls: [original.url] }, exec)
assert.equal(manual.grade, 'medium')
assert.match(manual.report, /待回查的材料/)

// --- value shape -------------------------------------------------------
const value = reportValue(caseA, renderReport(caseA))
for (const key of ['verdict', 'grade', 'checked', 'fetched', 'report', 'sources']) {
  assert.ok(Object.hasOwn(value, key), `value.${key}`)
}
assert.equal(value.checked, 3)
assert.doesNotThrow(() => JSON.parse(JSON.stringify(value)))
assert.deepEqual(Object.keys(value.sources[0]).sort(), ['host', 'role', 'score', 'url'])

console.log('\nall core assertions passed')
