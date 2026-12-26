// Optional, online, read-only smoke. Exactly these public W3C pages are requested.
// Uses the plugin's registered tool with a minimal host adapter, not a deployed DSH instance.
import { apply } from '../index.js'
import assert from 'node:assert/strict'
const urls = [
  'https://www.w3.org/WAI/news/2023-10-05/wcag22rec/',
  'https://www.w3.org/news/2023/web-content-accessibility-guidelines-wcag-2-2-is-a-w3c-recommendation/',
]
const claim = 'WCAG 2.2 adds 9 requirements since WCAG 2.1.'
const cache = new Map()
let tool
apply({ tools: {register(t) {tool=t}}, web: {async fetch({url},signal) {
  if (!urls.includes(url)) throw new Error('Unexpected URL')
  if (cache.has(url)) return cache.get(url)
  const res = await fetch(url,{signal,redirect:'error'})
  const result = {statusCode:res.status,body:{kind:'html',content:await res.text()}}
  cache.set(url,result);return result
}},systemPrompt:{section(){}, getSectionOrder(){return 0}} }, {autoCheck:false,fetchTimeoutMs:15000,budgetMs:18000})
const value = await tool.execute({urls,claim},{signal:new AbortController().signal})
console.log(JSON.stringify({fetched:value.fetched,gradeScope:value.gradeScope,judgment:value.claimEvidence.judgment,
  pages:value.claimEvidence.pages.map(({url,status,flags})=>({url,status,flags})),
  sourceVerdict:value.verdict},null,2))
assert.equal(value.fetched,2,'No pass if the two public pages were not obtained')
assert.ok(value.claimEvidence.pages.every(p=>p.status==='passage-located' && /9 requirements/i.test(p.passage)), 'Expected a passage on both pages')
assert.equal(value.claimEvidence.judgment,'not-adjudicated')
assert.equal(value.verdict,'single-source')
const altered = await tool.execute({urls,claim:claim.replace('9','19')},{signal:new AbortController().signal})
assert.ok(altered.claimEvidence.pages.every(p=>p.status==='review-qualifiers'))
console.log('Same downloaded pages, 9 → 19: both marked for quantity review, not adjudicated.')
