import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import path from 'node:path'
const dir=path.resolve(process.argv[2]),kind=process.env.RUNNER_OS
assert(['Windows','Linux'].includes(kind));assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const html=sha(path.join(dir,'geometry.html'))
const result={source:'b39ec6a733be1700d93bc963d2ef8433a4ec1253',tree:'0dcaf5f81cf7d57d41482687e20014dbb0ac622a',
  proof:process.env.GITHUB_SHA,run:process.env.GITHUB_RUN_ID,os:kind,html,scope:'standalone production ModelPicker synthetic catalog; no Tauri installation or provider',widths:[]}
for(const width of [340,780]){
  const sub=path.join(dir,String(width))
  assert.equal(sha(path.join(sub,'geometry.html')),html)
  const log=fs.readFileSync(path.join(sub,'native.log'),'utf8'),re=kind==='Windows'?/^WEBVIEW2 ([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)\s*$/m:/^WEBKITGTK (\d+ \d+ \d+)\s*$/m
  const match=log.match(re);assert.ok(match,'no native engine version printed');result.engine=match[0].trim()
  const z=JSON.parse(fs.readFileSync(path.join(sub,'geometry-result.json'),'utf8'));assert.ok(!z.error,z.error);assert.equal(z.width,width)
  assert.equal(z.viewHeight,650);assert.equal(z.height,650);assert.deepEqual(z.negatives,width===340?['horizontal-nowrap','vertical-clip','outer-horizontal-overflow']:[])
  if(width===340){
    const c=z.outerControl
    assert.ok(c&&Number.isInteger(c.client)&&c.client>0&&Number.isInteger(c.scroll)&&c.scroll-c.client>=30&&c.left===0)
  }else assert.equal(z.outerControl,undefined)
  assert.deepEqual(z.scenarios.map(v=>v.lang+':'+v.theme),['ru','en','zh'].flatMap(x=>['dark','light','system'].map(y=>x+':'+y)))
  for(const s of z.scenarios){assert.ok(s.theme==='system'?['light','dark'].includes(s.resolvedTheme):s.theme===s.resolvedTheme)
    for(const k of ['passportLines','comparisonLines','passportHelp','comparisonHelp'])assert.ok(Number.isInteger(s[k])&&s[k]>=1)
    assert.deepEqual(Object.keys(s.outer),['surface','picker','panel','passport','comparison'])
    for(const m of Object.values(s.outer)){assert.ok(Number.isInteger(m.client)&&m.client>0&&Number.isInteger(m.scroll)&&m.scroll<=m.client+1)
      assert.ok(Number.isFinite(m.left)&&Math.abs(m.left)<=1)}
    if(width===340){assert.ok(s.passportHelp>1&&s.comparisonHelp>1);if(s.lang==='ru')assert.ok(s.comparisonLines>1)}
  }result.widths.push(z)
}
fs.writeFileSync(path.join(dir,'results','native-layout.json'),JSON.stringify(result,null,2),{flag:'wx'})
console.log(result.engine,result.os,'18 layout cases, three clipping and overflow controls; proof',result.proof,'bundle',html)
