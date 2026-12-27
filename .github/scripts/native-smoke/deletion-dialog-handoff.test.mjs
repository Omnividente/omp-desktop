import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import vm from 'node:vm'
import {FLAGS,ROW_MARKERS,targetExpression,validTarget,sameTarget,targetEvidence,exchangeHandoff,nativeGeometry,fitEvidence,cancelIdentity} from './deletion-dialog-handoff.mjs'
import {stopWithDisconnect} from './host.mjs'

const flagObject=(names)=>Object.fromEntries(FLAGS.map(k=>[k,names.includes(k)]))
const ready={kind:'ready',ok:true,diagnostics:{stage:'ready',flags:flagObject(FLAGS.slice(0,6))}}
const good={kind:'result',ok:true,receipt:{fixture:true},diagnostics:{stage:'complete',flags:flagObject(FLAGS)}}
const progress=(stage,names)=>({kind:'progress',diagnostics:{stage,flags:flagObject(names)}})
const failed={kind:'result',ok:false,failure:'dialog-close-timeout',diagnostics:{stage:'dialog-close',flags:flagObject(FLAGS.filter(k=>k!=='cancelClosed'&&k!=='pngWritten'))}}
const fake=(mode)=>{
 const script=`
 const readline=require('node:readline')
 const rl=readline.createInterface({input:process.stdin})
 const ready=${JSON.stringify(ready)},good=${JSON.stringify(good)},failed=${JSON.stringify(failed)}
 const send=v=>process.stdout.write(JSON.stringify(v)+'\\n')
 let seen=0
 rl.on('line',line=>{
   seen++
   if(seen===1){
     if(${JSON.stringify(mode)}==='pre-fail'){send({kind:'result',ok:false,diagnostics:{stage:'preopen-main',flags:${JSON.stringify(flagObject([]))}},failure:'opener-foreground'});process.exitCode=1;rl.close();return}
     if(${JSON.stringify(mode)}==='invalid-ready'){send({...ready,diagnostics:{...ready.diagnostics,flags:{...ready.diagnostics.flags,pointerOwned:false}}});return}
     if(${JSON.stringify(mode)}==='rogue-progress'){send(${JSON.stringify(progress('open',[...FLAGS.slice(0,6),'clickAttempted']))});return}
     send(${JSON.stringify(progress('preopen-main',['admitted','mainOwned']))})
     // A malformed frame advertised as *early* is one complete batch.
     // Separate writes can arrive after the legitimate explicit GO.
     if(${JSON.stringify(mode)}==='duplicate-ready')process.stdout.write(JSON.stringify(ready)+'\\n'+JSON.stringify(ready)+'\\n')
     else if(${JSON.stringify(mode)}==='early-result')process.stdout.write(JSON.stringify(ready)+'\\n'+JSON.stringify(good)+'\\n')
     else send(ready)
     return
   }
   if(seen!==2||line!=='open'){process.exit(8);return}
   send(${JSON.stringify(progress('open',[...FLAGS.slice(0,9)]))})
   if(${JSON.stringify(mode)}==='hung-cancel'){send(${JSON.stringify(progress('cancel-invoke',FLAGS.filter(k=>!['cancelReturned','cancelClosed','pngWritten'].includes(k))))});return}
   if(${JSON.stringify(mode)}==='close-fail'){send(failed);process.exitCode=1}
   else send(good)
   rl.close()
 })
 if(${JSON.stringify(mode)}==='hung-cancel')setInterval(()=>{},1000)
 `
 return spawn(process.execPath,['-e',script],{stdio:['pipe','pipe','ignore']})
}
const run=(mode,revalidate=async()=>true,timeoutMs=2500)=>exchangeHandoff(fake(mode),{fixture:true},{revalidate,timeoutMs})
test('real child framing admits one GO only after exact ready and revalidation',async()=>{
 let calls=0
 const result=await run('normal',async()=>{calls++;return true})
 assert.equal(calls,1);assert.equal(result.failure,null);assert.equal(result.phase,'complete')
 assert.ok(result.ready&&result.postReadyTargetVerified&&result.goSent&&result.helperClosed&&result.helperExitCodeZero)
 assert.equal(result.progressCount,2);assert.ok(result.diagnostics.flags.cancelClosed);assert.deepEqual(result.receipt,{fixture:true})
})
test('invalid/duplicate/early ready or native pre-open failure never authorizes a click',async()=>{
 for(const mode of ['invalid-ready','rogue-progress','duplicate-ready','early-result','pre-fail']){
  const result=await run(mode)
  assert.ok(result.failure,mode);assert.equal(result.goSent,false,mode);assert.equal(result.helperClosed,true,mode)
 }
})
test('driver recheck rejects changed point or non-2xx without reclick',async()=>{
 for(const [fn,code] of [[async()=>false,'target-changed-after-ready'],[async()=>{throw Error('driver-request')},'driver-request']]){
   const result=await run('normal',fn)
   assert.equal(result.failure,code);assert.equal(result.phase,'driver-recheck')
   assert.equal(result.goSent,false);assert.equal(result.helperClosed,true)
 }
})
test('closure failure and hung Cancel are distinct bounded evidence, never assumed success',async()=>{
 const failed=await run('close-fail')
 assert.equal(failed.failure,'dialog-close-timeout');assert.equal(failed.goSent,true)
 assert.equal(failed.diagnostics.stage,'dialog-close');assert.equal(failed.diagnostics.flags.cancelClosed,false)
 assert.equal(failed.receipt,null)
 const hung=await run('hung-cancel',async()=>true,1500)
 assert.equal(hung.failure,'native-probe-timeout');assert.equal(hung.goSent,true)
 assert.equal(hung.diagnostics.stage,'cancel-invoke');assert.equal(hung.diagnostics.flags.cancelAttempted,true)
 assert.equal(hung.diagnostics.flags.cancelReturned,false);assert.equal(hung.helperClosed,true)
})
test('exact synthetic row/button/hit geometry and hover revalidation fail closed',()=>{
 const title='Identical synthetic labels'
 const rows=ROW_MARKERS.map((marker,i)=>{
   const r={}
   const button={disabled:false,title:'Delete session',closest:()=>r,getClientRects:()=>[1],
     getBoundingClientRect:()=>({left:100,top:50+i*30,right:124,bottom:74+i*30,width:24,height:24}),contains:x=>x===button}
   const select={pressed:false,getAttribute(k){return k==='aria-pressed'?String(this.pressed):title}}
   const stamp={textContent:marker}
   Object.assign(r,{button,stamp,select,getBoundingClientRect:()=>({left:80,top:40+i*30,right:130,bottom:78+i*30}),contains:e=>e===button||e===r,querySelectorAll:s=>s==='.session-select'?[select]:s==='button.session-delete'?[button]:[],
     querySelector:s=>s==='.session-select'?select:s==='.session-copy > small > span'?stamp:null})
   return r
 })
 let opacity='0',hit=rows[0],focused=true
 const context={document:{querySelectorAll:s=>s==='.session-list .session-item'?rows:s==='.session-delete'?rows.map(r=>r.button):[],
   querySelector:()=>null,elementFromPoint:()=>hit,hasFocus:()=>focused,visibilityState:'visible'},
   innerWidth:1200,innerHeight:820,devicePixelRatio:1,getComputedStyle:()=>({visibility:'visible',display:'grid',opacity})}
 const expr=targetExpression(0,title)
 const evaluate=()=>JSON.parse(JSON.stringify(vm.runInNewContext(expr,context)))
 const before=evaluate();assert.ok(validTarget(before));assert.equal(validTarget(before,true),false)
 opacity='1';hit=rows[0].button;const after=evaluate();assert.ok(sameTarget(before,after))
 rows[1].select.pressed=true;assert.equal(sameTarget(before,evaluate()),false);rows[1].select.pressed=false
 assert.equal(targetEvidence({booleans:{hit:'PRIVATE'}}).hit,false)
 hit=rows[1].button;assert.equal(validTarget(evaluate(),true),false)
 hit=rows[0].button;rows[0].stamp.textContent='wrong';assert.equal(validTarget(evaluate(),true),false)
 rows[0].stamp.textContent=ROW_MARKERS[0];focused=false;assert.equal(validTarget(evaluate(),true),false)
})
test('default cleanup disconnects first, emergency never calls driver and always terminates',async()=>{
 const seen=[]
 await stopWithDisconnect(async()=>seen.push('disconnect'),async()=>seen.push('terminate'))
 assert.deepEqual(seen,['disconnect','terminate'])
 seen.length=0
 await stopWithDisconnect(async()=>{throw Error('must not call')},async()=>seen.push('terminate'),true)
 assert.deepEqual(seen,['terminate'])
 await assert.rejects(stopWithDisconnect(async()=>{throw Error('driver')},async()=>seen.push('terminate')),/driver/)
 assert.deepEqual(seen,['terminate','terminate'])
})



const g={viewport:[1100,700],mainClient:[0,0,1100,700],mainPhysical:[30,50,1130,750],mainViewportDelta:[1100,700],
 webviewClient:[0,0,1100,700],webviewPhysical:[30,50,1130,750],webviewViewportDelta:[1100,700],outer:[22,19,1138,758],
 primary:[0,0,1680,1050],work:[0,0,1680,1010],mainSizeMatches:true,mainDeltaMatches:true,mainScreenContained:true,
 mainPhysicalExact:true,webviewSizeMatches:true,webviewDeltaMatches:true,webviewPhysicalExact:true,webviewInsideMain:true,
 webviewScreenContained:true,outerInWork:true,mainInsideOuter:true,webviewInWork:true}
const oldGeometry={...g,primary:[0,0,1024,768],work:[0,0,1024,728],
 mainScreenContained:false,webviewScreenContained:false,outerInWork:false,webviewInWork:false}
test('bounded geometry diagnostics distinguish old conjuncts, reject impossible or arbitrary payload',()=>{
 assert.deepEqual(nativeGeometry(g),g);assert.deepEqual(nativeGeometry(oldGeometry),oldGeometry)
 for(const bad of [{...g,windowName:'PRIVATE'},{...g,mainPhysical:[0,0,100000,1000]},
   {...oldGeometry,mainScreenContained:true},{...g,webviewViewportDelta:[1101,700]},
   {...g,webviewInsideMain:false},{...g,webviewClient:[0,0,1099,700]}])assert.equal(nativeGeometry(bad),null)
 const fitted={ok:true,before:oldGeometry,after:g,fitAttempted:true,fitReturned:true,failure:null,phase:'complete'}
 assert.deepEqual(fitEvidence(fitted,0),fitted)
 const already={...fitted,before:g,fitAttempted:false,fitReturned:false}
 assert.deepEqual(fitEvidence(already,0),already)
 for(const bad of [{...fitted,before:g},{...fitted,after:oldGeometry},{...fitted,fitReturned:false},
   {...fitted,failure:'private raw error'},{...fitted,extra:'private'},{...fitted,phase:'identity-window-state'}])assert.equal(fitEvidence(bad,0),null)
 assert.equal(fitEvidence(fitted,1),null)
 const failedFit={ok:false,before:oldGeometry,after:null,fitAttempted:true,fitReturned:false,failure:'opener-fit-window',phase:'fit-settle'}
 assert.deepEqual(fitEvidence(failedFit,1),failedFit)
 const preSnapshot={ok:false,before:null,after:null,fitAttempted:false,fitReturned:false,failure:'native-api',phase:'identity-window-state'}
 assert.deepEqual(fitEvidence(preSnapshot,1),preSnapshot)
 assert.equal(fitEvidence({...preSnapshot,phase:'PRIVATE error string'},1),null)
 assert.equal(fitEvidence({...preSnapshot,phase:'complete'},1),null)
})
const cancelFlags=Object.fromEntries(['dialogOwned','rootUiaOwned','cancelUiaOwned','okUiaOwned','distinctRuntime','rectsInside',
 'cancelNativeHit','okNativeHit','cancelUiaHit','okUiaHit'].map(k=>[k,true]))
const cancelDiscover={phase:'discover',substage:'complete',sameIdentity:null,flags:cancelFlags,
 counts:{buttonCount:3,cancelNameCount:1,okNameCount:1,cancelEligibleCount:1,okEligibleCount:1,legacyId2Count:0}}
const cancelRevalidate={...cancelDiscover,phase:'revalidate',sameIdentity:true}
const cancelInvoke={...cancelDiscover,phase:'invoke',sameIdentity:true}
test('semantic Cancel identity exact visible proof and typed counts, legacy ID2 absent',()=>{
 for(const r of [cancelDiscover,cancelRevalidate,cancelInvoke])assert.deepEqual(cancelIdentity(r),r)
 for(const bad of [{...cancelDiscover,rawCaption:'Private'},{...cancelDiscover,counts:{...cancelDiscover.counts,cancelEligibleCount:2}},
  {...cancelDiscover,counts:{...cancelDiscover.counts,legacyId2Count:4}},{...cancelDiscover,sameIdentity:true},
  {...cancelRevalidate,substage:'uia-hit'},{...cancelRevalidate,sameIdentity:null},
  {...cancelDiscover,flags:{...cancelDiscover.flags,cancelNativeHit:false}}])assert.equal(cancelIdentity(bad),null)
 const stale={...cancelInvoke,sameIdentity:false}
 assert.deepEqual(cancelIdentity(stale),stale) // typed failure, not success
})
test('Windows ready rejects missing/invalid/duplicate/failed client geometry before any GO',async()=>{
 const geometryChild=(mode)=>spawn(process.execPath,['-e',`
   const rl=require('node:readline').createInterface({input:process.stdin})
   const mode=${JSON.stringify(mode)},g=${JSON.stringify(g)},old=${JSON.stringify(oldGeometry)},ready=${JSON.stringify(ready)},good=${JSON.stringify(good)}
   const send=v=>process.stdout.write(JSON.stringify(v)+'\\n')
   let count=0
   rl.on('line',line=>{
     if(++count===1){
       send(${JSON.stringify(progress('preopen-pointer',['admitted','mainOwned','foregroundOwned']))})
       if(mode!=='missing'){
         send({kind:'geometry',geometry:mode==='invalid'?{...g,private:'raw'}:mode==='outside'?old:g})
         if(mode==='duplicate')send({kind:'geometry',geometry:g})
       }
       send(ready);return
     }
     if(count!==2||line!=='open')process.exit(8)
     if(mode!=='cancel-missing'){
       send(${JSON.stringify(progress('dialog-accessibility',[...FLAGS.slice(0,9)]))})
       send({kind:'cancel-identity',identity:${JSON.stringify(cancelDiscover)}})
       send(${JSON.stringify(progress('cancel-validate',[...FLAGS.slice(0,9)]))})
       send({kind:'cancel-identity',identity:${JSON.stringify(cancelRevalidate)}})
       if(mode!=='cancel-third-missing'){
         send(${JSON.stringify(progress('cancel-invoke',[...FLAGS.slice(0,9)]))})
         send({kind:'cancel-identity',identity:mode==='cancel-invalid'?{...${JSON.stringify(cancelInvoke)},sameIdentity:false}:${JSON.stringify(cancelInvoke)}})
       }
     }
     send(good);rl.close()
   })
 `],{stdio:['pipe','pipe','ignore']})
 for(const mode of ['missing','invalid','duplicate','outside']){
   const state=await exchangeHandoff(geometryChild(mode),{fixture:true},{revalidate:async()=>true,requireGeometry:true,timeoutMs:2500})
   assert.equal(state.goSent,false,mode);assert.ok(state.failure,mode)
 }
 const state=await exchangeHandoff(geometryChild('good'),{fixture:true},{revalidate:async()=>true,requireGeometry:true,timeoutMs:2500})
 assert.equal(state.failure,null);assert.equal(state.goSent,true);assert.deepEqual(state.geometry,g)
 assert.deepEqual(state.cancelIdentity,[cancelDiscover,cancelRevalidate,cancelInvoke])
 for(const mode of ['cancel-missing','cancel-third-missing','cancel-invalid']){
   const state=await exchangeHandoff(geometryChild(mode),{fixture:true},{revalidate:async()=>true,requireGeometry:true,timeoutMs:2500})
   assert.equal(state.goSent,true);assert.equal(state.failure,'native-protocol');assert.equal(state.receipt,null)
 }
})
