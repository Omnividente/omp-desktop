// Explicit hosted route only. Synthetic metadata, no account, request, model worker or CLI installation.
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readEvidence } from './evidence.mjs'

const ordered = 'local/lfm2.5-230m,  example-route/backup:high'
const key = 'tiny'
const glm='zai/glm-4.7'
const raw = { modelRoles: { tiny: ordered, default: glm }, 'retry.fallbackChains': { default: ['example-route/backup'], [key]: [] },
  'retry.usageAwareFallback': false, disabledProviders: ['paused-route'] }
const model = (provider, id, kind) => ({ provider, id, kind, name: id, selector: provider + '/' + id, thinking: [] })
// The pinned 19.9.2 public quota shape. All times are fresh for this runner
// process; one numeric synthetic credential ID, no key, account name or endpoint.
const now=Date.now(), hour=3_600_000
const limit=(id,label,windowId,windowLabel,hours,unit,pct,feature=false)=>({
  id:'zai:'+id+':'+windowId, label, scope:{provider:'zai',windowId,shared:!feature,...(feature && {tier:'zread'})},
  window:{id:windowId,label:windowLabel,durationMs:hours*hour,resetsAt:now+hours*hour},
  amount:{unit,usedFraction:pct/100,remainingFraction:1-pct/100}, status:pct===100?'exhausted':'ok'
})
const reports=[{provider:'zai',fetchedAt:now,metadata:{credentialId:41},limits:[
  limit('features:zread','ZAI Zread Quota','1mo','Monthly',720,'requests',100,true),
  limit('tokens','ZAI 5 Hours Token Quota','5h','5 Hours',5,'tokens',51),
  limit('tokens','ZAI Weekly Token Quota','1w','Weekly',168,'tokens',38)
]}]
const fixture = {
  'agent/config.yml': JSON.stringify({ modelRoles: raw.modelRoles, retry: { fallbackChains: raw['retry.fallbackChains'], usageAwareFallback:false }, disabledProviders: raw.disabledProviders })+'\n',
  'agent/models.yml': JSON.stringify({ providers: { 'example-route': {}, 'empty-route': {} } })+'\n',
  'roles.json': JSON.stringify(Object.fromEntries(Object.entries(raw).map(([k,value])=>[k,{type:k==='disabledProviders'?'array':typeof value==='boolean'?'boolean':'record',value}]))),
  'models.json': JSON.stringify({models:[model('local','lfm2.5-230m','tiny'),model('example-route','backup','chat'),model('paused-route','paused','chat'),model('zai','glm-4.7','chat')]}),
  'usage.json': JSON.stringify({ generatedAt:now, reports, accountsWithoutUsage:[], disabledCredentials:[{provider:'example-route',id:1},{provider:'paused-route',id:2}] }),
}
const hash = data => createHash('sha256').update(data).digest('hex')
const digest = Object.fromEntries(Object.entries(fixture).map(([name,value])=>[name,hash(value)]))
export async function seedProviderSettings(root) {
  for (const [name,value] of Object.entries({...fixture, 'audit.log':''})) {
    await writeFile(join(root,name),value,{flag:'wx',mode:0o600})
  }
}
function immutable(root) {
  return Object.entries(digest).every(([name,expected]) => {
    const bytes=readEvidence(join(root,name),8192)
    return bytes && hash(bytes)===expected
  })
}
// Only bounded fixed metadata labels are retained by the local fixture. No raw arguments in artifacts.
export function allowedAudit(text) {
  if (typeof text!=='string' || text.length>8192 || !text.endsWith('\n')) return false
  const allowed=['version','path','config-json','config-text','models-refresh','models-list','usage','update-check','agents-empty']
  const rows=text.slice(0,-1).split('\n')
  return rows.every(row=>allowed.includes(row)) && ['version','path','config-json','config-text','usage','agents-empty'].every(row=>rows.includes(row)) &&
    rows.some(row=>row==='models-refresh'||row==='models-list')
}

// Inspected inside the actual WebView. A failed/missing observation cannot produce a positive receipt.
// Pass only fixed script literals to the native evaluation transport. Values in the
// fixture are deliberately repeated here; never turn runtime data or Function#toString
// into executable code, even when the expected values are synthetic.
export const modelPolicyProbe = `(() => {
  const clean=document.querySelector('.workspace-settings-footer .settings-actions .primary')?.disabled === true &&
    !document.querySelector('.settings-draft-review') && !document.querySelector('.settings-save-error')
  const row=document.querySelector('[data-role="tiny"]')
  const lists=row?.querySelectorAll('[role="group"]')
  const group=lists?.length===1 && lists[0]
  const chains=[...document.querySelectorAll('.fallback-chain')].filter(e=>e.querySelector('.fallback-chain-key input')?.value==='tiny')
  const chain=chains.length===1 && chains[0]
  const shown=e=>e && e.getClientRects().length>0 && getComputedStyle(e).visibility!=='hidden' && !e.closest('[inert],[hidden]')
  const emptyLabel='No fallback models are set for this rule. Removing the rule allows OMP to use another matching rule or the default setting.'
  return !!(clean && shown(group) && group.tabIndex===0 && group.getAttribute('aria-label')==='Role model list' &&
    shown(group.querySelector('code')) && group.querySelector('code').textContent==='local/lfm2.5-230m,  example-route/backup:high' &&
    row.querySelector('.role-status.is-runtime')?.textContent==='Resolved by OMP' &&
    row.querySelector('.role-health')?.textContent==='OMP chooses a model in the listed order. Edit the list in OMP.' &&
    !row.querySelector('input,button,select,textarea,.model-picker') && shown(chain) &&
    !chain.querySelector('.fallback-entry') && shown(chain.querySelector('.fallback-add-model:enabled')) &&
    shown(chain.querySelector('.fallback-chain-remove:enabled')) && chain.querySelector('.fallback-chain-label small')?.textContent===emptyLabel)
})()`
export const providerLabelsProbe = `(() => {
  const rows=[...document.querySelectorAll('.provider-credential-list .provider-credential')]
  return [
    ['example-route','auth-error','authentication error',1,true],
    ['paused-route','disabled','disabled',1,false],
    ['empty-route','missing','models not found',0,true],
    ['zai','limited','chat estimate',1,true],
  ].every(([id,status,expected,count,enabled])=>{
    const found=rows.filter(row=>row.querySelector('.provider-credential-main strong')?.textContent===id)
    if(found.length!==1)return false
    const row=found[0], badge=row.querySelector('.credential-status')
    const tally=row.querySelector(':scope > small'), toggle=row.querySelector('.provider-enabled-toggle input')
    return !!(badge?.getClientRects().length && tally?.getClientRects().length && !row.closest('[inert],[hidden]') &&
      badge.classList.contains('is-'+status) && badge.textContent===expected &&
      tally.textContent==='models: '+count && toggle?.checked===enabled)
  })
})()`

// These literals only inspect an owned synthetic WebView. No arbitrary DOM text
// leaves it: successful results contain an allowlisted selector or three numbers.
const visible = `
  const one=(el,css)=>{ const a=el?.querySelectorAll(css); return a?.length===1 ? a[0] : null }
  const hit=el=>{
    if(!el || el.closest('[hidden],[inert]')) return false
    for(let n=el;n;n=n.parentElement) {
      const s=getComputedStyle(n)
      if(s.display==='none' || s.visibility!=='visible' || !(Number(s.opacity)>0)) return false
    }
    const r=el.getBoundingClientRect()
    return r.width>0 && r.height>0 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  }
  const reads=(el,label)=>hit(el) && el.textContent===label
`
export const zaiRoleProbe = `(() => { ${visible}
  const role=one(document,'[data-role="default"]')
  const trigger=one(role,'.model-picker-trigger')
  return reads(one(role,'.role-status.is-ok'),'available') &&
    reads(one(trigger,'.model-picker-copy small'),'zai/glm-4.7') &&
    reads(one(trigger,'.model-picker-status.is-ok'),'available') && hit(trigger)
})()`
export const zaiPickerProbe = `(() => { ${visible}
  const role=one(document,'[data-role="default"]'), panel=one(role,'#model-picker-default')
  const list=one(panel,'[role="listbox"]')
  if(!list || one(panel,'.model-picker-search input')?.value!=='' ||
    one(panel,'.model-picker-input-filter input')?.checked!==false) return false
  const rows=[...list.querySelectorAll(':scope > [role="option"]')]
  const ids=rows.map(row=>one(row,'small')?.textContent)
  const z=ids.indexOf('zai/glm-4.7'), a=ids.indexOf('example-route/backup')
  // Same unfiltered list: availability sorts first, then provider/name. With
  // both unavailable the alphabetically earlier auth-error control sorts first.
  if(ids.length!==3 || new Set(ids).size!==3 || !ids.includes('paused-route/paused') || z<0 || a<=z ||
    rows[z].getAttribute('aria-selected')!=='true' || rows[a].getAttribute('aria-selected')!=='false') return false
  return reads(one(rows[z],'small'),'zai/glm-4.7') && reads(one(rows[z],'.model-picker-option-status.is-ok'),'available') &&
    reads(one(rows[a],'small'),'example-route/backup') && reads(one(rows[a],'.model-picker-option-status.is-auth-error'),'authentication error') && ids[z]
})()`

const zaiAccount = `
  const groups=[...document.querySelectorAll('.provider-account-group')].filter(g=>
    one(g,'.provider-account-group-header strong')?.textContent==='zai')
  const g=groups.length===1 && groups[0], card=g && one(g,'.provider-account')
`
export const zaiCardProbe = `(() => { ${visible} ${zaiAccount}
  if(!card?.open || !card.classList.contains('is-limited') ||
    !reads(one(g,'.provider-account-group-header span'),'1/1 active · 1/1 reporting · 1/1 available per OMP data') ||
    !reads(one(card,'summary .credential-status.is-limited'),'chat estimate') ||
    !reads(one(card,'.provider-account-health .is-eligible'),'usage limits allow chat requests') ||
    !reads(one(card,'.provider-account-route.is-ready'),'ZAI · chat: available')) return false
  const limits=[...card.querySelectorAll('.provider-account-limit')]
  const expected=[
    ['ZAI Zread Quota · Monthly',100,'exhausted'],
    ['ZAI 5 Hours Token Quota · 5 Hours',51,'ok'],
    ['ZAI Weekly Token Quota · Weekly',38,'ok']
  ]
  if(limits.length!==3) return false
  const values=[]
  for(const [label,pct,status] of expected) {
    const matches=limits.filter(r=>one(r,':scope > div > span')?.textContent===label)
    if(matches.length!==1) return false
    const row=matches[0], meter=one(row,'[role="meter"]')
    if(!reads(one(row,':scope > div > span'),label) || !reads(one(row,'strong'),pct+'% · '+(100-pct)+'% remaining') ||
      !hit(meter) || !meter.classList.contains('is-'+status) || meter.getAttribute('aria-valuenow')!==String(pct)) return false
    values.push(Number(meter.getAttribute('aria-valuenow')))
  }
  return values
})()`

export async function captureZaiAccount({wait,capture,evaluate}) {
  const usage=await wait('zai-account',zaiCardProbe)
  await capture('zai-account')
  if(JSON.stringify(await evaluate(zaiCardProbe))!==JSON.stringify(usage)) throw Error('zai-account')
  return usage
}

export async function exerciseProviderSettings({root,settings,click,wait,until,record,capture,evaluate,stop,restart}) {
  const check=(v,code)=>{if(!v)throw Error(code)}
  const saveButton='.workspace-settings-footer .settings-actions .primary'
  const toggle='#completed-answers-expand-fill'
  const close='.workspace-settings .settings-header .icon-button'
  const diskSetting=()=>JSON.parse(readEvidence(settings,256*1024)).completedAnswersExpandFill
  const viewPolicy=async()=>{
    await click('#settings-tab-models')
    await wait('model-policy',modelPolicyProbe)
    // Prove the full raw value is on a real, unobscured target, not a hidden duplicate.
    await evaluate(`document.querySelector('[data-role="tiny"] [role="group"] code').scrollIntoView({block:'center',behavior:'instant'})`)
    await wait('model-policy',`(() => {
      const e=document.querySelector('[data-role="tiny"] [role="group"] code'),r=e.getBoundingClientRect()
      return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
    })()`)
  }
  check(immutable(root) && diskSetting()===false,'model-policy')
  await click('.topbar-settings')
  await viewPolicy()
  record('model-policy')
  // Center before native clicks (especially WebKitGTK) and require that the
  // intended target, not a similarly named offscreen element, is exposed.
  const role='[data-role="default"]'
  await evaluate(`document.querySelector('[data-role="default"] .model-picker-trigger').scrollIntoView({block:'center',behavior:'instant'})`)
  await wait('zai-chat-order',zaiRoleProbe)
  await click(role+' .model-picker-trigger')
  await wait('zai-chat-order',`!!document.querySelector('#model-picker-default [role="listbox"]')`)
  await evaluate(`document.querySelector('#model-picker-default [role="listbox"]').scrollIntoView({block:'center',behavior:'instant'})`)
  const zaiSelector=await wait('zai-chat-order',zaiPickerProbe)
  record('zai-chat-order')
  await click('#settings-tab-providers')
  await wait('provider-labels',providerLabelsProbe)
  // Put the auth-error row, and its actual catalog count, in the app-only capture.
  const exposed=await evaluate(`(() => {
    const row=[...document.querySelectorAll('.provider-credential')].find(r=>r.querySelector('.provider-credential-main strong')?.textContent==='example-route')
    if(!row)return false
    row.scrollIntoView({block:'center',behavior:'instant'})
    return true
  })()`)
  check(exposed,'provider-labels')
  await wait('provider-labels',`(() => {
    const e=document.querySelector('.credential-status.is-auth-error'),c=e?.parentElement?.querySelector(':scope > small')
    return [e,c].every(x=>{ if(!x)return false; const r=x.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return r.width>0&&r.height>0&&(hit===x||x.contains(hit)) })
  })()`)
  await capture('provider-settings')
  record('provider-labels')
  const summary='details.provider-account.is-limited > summary'
  await wait('zai-account',`(() => { ${visible} ${zaiAccount}
    if(!card || card.open || !card.classList.contains('is-limited') || one(document,'details.provider-account.is-limited')!==card) return false
    const e=one(card,'summary'); if(!e) return false
    e.scrollIntoView({block:'center',behavior:'instant'}); return hit(e)
  })()`)
  await click(summary)
  await wait('zai-account',`(() => { ${visible} ${zaiAccount}
    if(!card?.open) return false
    g.scrollIntoView({block:'center',behavior:'instant'}); return true
  })()`)
  const zaiMeterUsage=await captureZaiAccount({wait,capture,evaluate})
  record('zai-account')
  await click('#settings-tab-general')
  await wait('initial-option',`document.querySelector('#completed-answers-expand-fill')?.checked === false &&
    document.querySelector('.workspace-settings-footer .settings-actions .primary')?.disabled === true &&
    !document.querySelector('.settings-draft-review') && !document.querySelector('.settings-save-error')`)
  await click(toggle)
  await wait('option-changed',`document.querySelector('#completed-answers-expand-fill').checked === true &&
    !document.querySelector('.workspace-settings-footer .settings-actions .primary').disabled`)
  await click(saveButton)
  await wait('save-acknowledged',`document.querySelector('.settings-save-status')?.textContent.includes('were saved') &&
    document.querySelector('.workspace-settings-footer .settings-actions .primary')?.disabled === true &&
    !document.querySelector('.settings-draft-review') && !document.querySelector('.settings-save-error')`)
  await until('option-persisted',()=>diskSetting()===true)
  check(immutable(root),'metadata-checked')
  await click(close)
  await wait('settings-closed',`!document.querySelector('.workspace-settings') && !document.querySelector('#settings-discard-title')`)
  record('saved-on-disk')
  await restart()
  await click('.topbar-settings')
  await click('#settings-tab-general')
  await wait('option-after-restart',`document.querySelector('#completed-answers-expand-fill')?.checked === true`)
  await viewPolicy()
  await click(close)
  await wait('settings-closed',`!document.querySelector('.workspace-settings') && !document.querySelector('#settings-discard-title')`)
  record('policy-reopened')
  await stop()
  const audit=readEvidence(join(root,'audit.log'),8192)
  check(immutable(root) && diskSetting()===true && allowedAudit(audit?.toString('utf8')),'metadata-checked')
  record('metadata-checked')
  return { language:'en', orderedRoleReadOnly:true, explicitEmpty:true, authErrorModels:1, disabledModels:1,
    missingModels:0, saveClicks:1, restarted:true, settingPersisted:true, immutablePolicyFiles:true, metadataOnly:true,
    zaiSelector, zaiBeforeAuthError:true, zaiLimitedWithChatEstimate:true, zaiMeterUsage }
}
