import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
const dir=path.resolve(process.argv[2])
const where=path.join(dir,'results','native-layout.json')
const out=JSON.parse(fs.readFileSync(where,'utf8'))
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
assert.equal(out.os,'Windows')
assert.match(out.engine,/^WEBVIEW2 \d+\.\d+\.\d+\.\d+$/)
assert.equal(out.html,'9fc026002a757be39e3694e3b0f3d7248fd4b3cfe89bf0662c0b162d080182a0')
assert.deepEqual(out.widths.map(x=>x.width),[340,780])
out.windowsViewport=[]
for(const width of [340,780]){
  const m=JSON.parse(fs.readFileSync(path.join(dir,String(width),'windows-viewport.json'),'utf8'))
  assert.deepEqual(Object.keys(m),['control','product'])
  for(const sample of Object.values(m)){
    assert.equal(sample.width,width)
    assert.equal(sample.height,650)
    assert.ok(typeof sample.dpr==='number'&&Math.abs(sample.dpr-1)<.001)
  }
  out.windowsViewport.push({width,...m})
}
fs.writeFileSync(where,JSON.stringify(out,null,2))
console.log('WINDOWS_NATIVE_VIEWPORT_340_AND_780 exact CSS size, local control and product')
