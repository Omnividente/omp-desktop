import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath,pathToFileURL} from 'node:url'
const here=path.dirname(fileURLToPath(import.meta.url)), app=path.resolve(process.argv[2]), out=path.resolve(process.argv[3])
const hash=s=>createHash('sha256').update(s).digest('hex')
const css=fs.readFileSync(path.join(app,'src/App.css'),'utf8')
if(hash(css)!=='bafe07e5ff13b64454d31dc5176d9c25549d516f43783808e44365db74bd760c')throw Error('wrong product CSS bytes')
const {build}=await import(pathToFileURL(path.join(app,'node_modules/vite/dist/node/index.js')))
const built=await build({configFile:false,root:app,publicDir:false,logLevel:'error',resolve:{dedupe:['react','react-dom'],alias:{'@product':path.join(app,'src')}},
 define:{'process.env.NODE_ENV':'"production"'},oxc:{jsx:{runtime:'automatic'}},
 build:{write:false,target:'es2020',reportCompressedSize:false,minify:'oxc',lib:{name:'RatesGeometry',entry:path.join(here,'probe.tsx'),formats:['iife']}}})
const outputs=[built].flat().flatMap(x=>x.output),js=outputs.find(x=>x.type==='chunk'&&x.isEntry)
if(outputs.length!==1||!js||js.imports.length||js.dynamicImports.length)throw Error('non-standalone build')
const html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rates geometry</title><style>'+css+'</style><div id="surface" style="height:100vh;overflow:auto"></div><script>'+js.code.replace(/<\/script/gi,'<\\/script')+'</script>'
fs.writeFileSync(out,html,{flag:'wx'})
console.log('STANDALONE_PROOF_SHA256',hash(html),'PRODUCT_CSS_SHA256',hash(css))
