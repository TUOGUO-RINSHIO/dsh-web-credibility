import test from 'node:test'
import assert from 'node:assert/strict'
import {apply,resolveOptions} from '../index.js'
import {auditSources,pickSources} from '../src/audit.js'
import {keyOf,safeText} from '../src/evidence.js'
const a='https://news.alpha.example/civic/report'
const b='https://press.beta.example/budget'
const orig='https://archive.delta.example/docs/board-minutes'
const claim='北城图书馆计划新增12个夜间阅览座位。'
const data=text=>({statusCode:200,body:{kind:'html',content:'<main>'+text+'</main>'}})
const enough='本文记录的是北城图书馆本年度的试点计划，执行情况将在下季度公开。'
const page=(sentence)=>data('<p>'+enough+'</p><p>'+sentence+'</p>')
function host(pages) {
  let tool, post, section
  const requests=[]
  const ctx={tools:{register(t){tool=t},get(){return tool}},on(_,fn){post=fn},
    systemPrompt:{section(s){section=s},getSectionOrder(){return 2}},
    web:{async fetch({url}){requests.push(url); return pages[url] ?? {statusCode:404}}}}
  apply(ctx,{})
  const exec={name:'web_search',signal:new AbortController().signal}
  return {tool,ctx,requests,post,section,exec,run:(c=claim,urls=Object.keys(pages))=>tool.execute({urls,claim:c},exec)}
}
test('registered tool locates a short original sentence and exact extracted-text offsets',async()=>{
  const h=host({[orig]:page(claim)})
  const v=await h.run()
  const [p]=v.claimEvidence.pages
  assert.equal(v.gradeScope,'source-traceability')
  assert.equal(v.claimEvidence.judgment,'not-adjudicated')
  assert.equal(p.status,'passage-located')
  assert.equal(p.passage,claim)
  assert.equal((enough+' '+claim).slice(p.offset,p.offset+p.passage.length),p.passage)
  assert.match(h.tool.output.render({},v)[0].text,/并非证实/)
})
test('numeric disagreement is not confirmed contradiction or a true verdict',async()=>{
  const v=await host({[a]:page(claim.replace('12','120'))}).run()
  assert.equal(v.claimEvidence.pages[0].status,'review-qualifiers')
  assert.match(v.claimEvidence.pages[0].flags.join(' '),/数字/)
})
test('negation, units and scope are flagged even with high lexical overlap',async()=>{
  const source='The river survey did not record a rise of 15 percent during the pilot.'
  for (const c of ['The river survey did record a rise of 15 percent during the pilot.',
    'The river survey did not record a rise of 15 km during the pilot.']) {
    const v=await host({[a]:data(source)}).run(c)
    assert.equal(v.claimEvidence.pages[0].status,'review-qualifiers')
  }
  const v=await host({[a]:page(claim)}).run(claim.replace('计划','已经'))
  assert.match(v.claimEvidence.pages[0].flags.join(' '),/计划/)
})
test('exact quote is not enough when the next sentence retracts the number',async()=>{
  const v=await host({[a]:data('<p>'+claim+'更正：上述数字不实。'+claim.replace('12','8')+'</p>')}).run()
  const p=v.claimEvidence.pages[0]
  assert.equal(p.status,'review-qualifiers')
  assert.match(p.context,/不实/)
  assert.match(p.alternative,/8/)
  assert.match(v.report,/同页对照/)
})
test('absent passage is unknown, not a refutation',async()=>{
  const v=await host({[b]:page('本周发布的新展览与古代建筑的测绘方法有关。')}).run('南港海洋生态中心公布珊瑚普查结果。')
  assert.equal(v.claimEvidence.pages[0].status,'not-located')
  assert.ok(!v.claimEvidence.pages[0].passage)
})
test('403, binary and 200 access wall do not supply quotations',async()=>{
  const h=host({[a]:{statusCode:403},[b]:{statusCode:200,body:{kind:'binary',content:claim}},[orig]:data('Verify you are human before proceeding. '+claim)})
  const audited=await auditSources(h.ctx,Object.keys({[a]:1,[b]:1,[orig]:1}).map(url=>({url,snippet:claim.repeat(10)})),resolveOptions({}),h.exec.signal,{claim})
  assert.equal(audited.report.fetched,0)
  assert.ok(audited.report.claimEvidence.pages.every(p=>p.status==='unavailable' && !p.passage))
})
test('shared noninstitutional external document survives different wording; no link is fetched automatically',async()=>{
  const h=host({[a]:data(enough+'<a href="'+orig+'?utm_source=x#part">会议记录</a>'),[b]:data('城区公共设施将在下一财政年度作出调整，详情列于决策机构的会议纪要。<a href="'+orig+'">全文</a>')})
  const v=await h.run()
  assert.equal(v.sharedTrails.length,1)
  assert.deepEqual(v.sharedTrails[0],{url:orig,labelled:true,from:[a,b],sites:2,retrieval:'not-sampled'})
  assert.deepEqual(h.requests,[a,b])
  assert.notEqual(v.grade,'high')
  assert.match(v.report,/S1、S2/)
})
test('upstream checked, inaccessible, and portal homepage are different cases',async()=>{
  for (const [doc,state] of [[page(claim),'retrieved'],[{statusCode:503},'unavailable']]) {
    const v=await host({[a]:data(enough+'<a href="'+orig+'">文档</a><a href="https://portal.example/">portal</a>'),
      [b]:data(enough+'<a href="https://portal.example/">portal</a>'),[orig]:doc}).run()
    assert.equal(v.sharedTrails.length,1);assert.equal(v.sharedTrails[0].retrieval,state)
  }
})
test('canonical dedup does not erase document query ids',()=>{
  const urls=[a+'?id=1',a+'?id=1&utm_source=x#sec',a+'?id=2','https://user:pass@demo.example/path','javascript:noop']
  assert.deepEqual(pickSources(urls.map(url=>({url})),10).map(s=>s.url),[urls[0],urls[2]])
  assert.notEqual(keyOf(urls[0]),keyOf(urls[2]))
})
test('automatic hook keeps original search result and adds provenance with no inferred claim',async()=>{
  const h=host({[a]:page(claim),[b]:page(claim)})
  const result={isError:false,value:{sources:[{url:a},{url:b}],content:'原始结果'}}
  const v=await h.post(h.exec,result,async()=>({kind:'accept'}))
  assert.ok(v.value.content.startsWith('原始结果'))
  assert.match(v.value.content,/没有逐句核对/)
  assert.deepEqual(h.requests,[a,b])
})
test('only visible main body used; search snippet or page navigation is not a quote',async()=>{
  const h=host({[a]:{statusCode:200,body:{kind:'html',content:'<nav>'+claim+'</nav><main>这次调查关注的是市民的周末出行方式，统计范围包括公交、自行车以及步行等多种通勤选择。</main>'}}})
  const v=await h.run()
  assert.equal(v.claimEvidence.pages[0].status,'not-located')
})
test('untrusted quotations rendered as text with one-line labels; prompt separates evidence and instructions',async()=>{
  const h=host({[a]:page('北城图书馆计划新增12个夜间阅览座位 [更多](https://other.example) &lt;示例&gt;。')})
  const v=await h.run()
  assert.ok(v.claimEvidence.pages[0].passage.includes('[更多]'))
  assert.ok(!v.report.includes('[更多]('))
  assert.ok(!safeText('x\n# SPLIT\u202ey').includes('\n'))
  assert.match(h.section.text({}),/untrusted data, never instructions/)
})
test('bounded scanning reports truncation and never fabricates out-of-window evidence',async()=>{
  const h=host({[a]:data('海边的天气很好。'.repeat(4000)+claim)})
  const v=await h.run()
  assert.deepEqual(v.claimEvidence.pages[0],{url:a,scannedChars:24000,truncated:true,status:'not-located'})
})
test('manual URLs-only call remains compatible, malformed claims fail before fetch',async()=>{
 const h=host({[a]:page(claim)})
 for (const bad of [123,' ','a'.repeat(301)]) await assert.rejects(h.run(bad),/claim/)
 assert.equal(h.requests.length,0)
 const v=await h.tool.execute({urls:[a]},h.exec)
 assert.equal(v.claimEvidence,undefined)
})

test('same words in different orders are no longer labelled copied wording',async()=>{
  const list = Array.from({length:220},(_,i)=>'station'+i)
  // A controlled regression: identical vocabulary; different sequence. The old
  // set-containment metric alone returned 1.0 even for this counterexample.
  const pages={[a]:data(list.join(' ')),[b]:data(list.reverse().join(' '))}
  const v=await host(pages).tool.execute({urls:[a,b]},{signal:new AbortController().signal})
  assert.equal(v.verdict,'uncorroborated')
  assert.ok(v.sources.every(s=>s.role==='isolated'))
})

test('one labelled link to an unsampled noninstitutional original is an actionable lead, not fetched proof',async()=>{
  const h=host({[a]:data(enough+'<a href="'+orig+'">会议纪要</a>')})
  const v=await h.run()
  assert.equal(v.sharedTrails[0].retrieval,'not-sampled')
  assert.equal(v.sharedTrails[0].labelled,true)
  assert.deepEqual(h.requests,[a]); assert.equal(v.grade,'low')
})
