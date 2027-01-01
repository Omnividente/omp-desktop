// Explicit hosted route only. Synthetic metadata, no account, request, model worker or CLI installation.
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readEvidence } from './evidence.mjs'

const ordered = 'local/lfm2.5-230m,  example-route/backup:high'
const key = 'tiny'
const raw = { modelRoles: { tiny: ordered }, 'retry.fallbackChains': { default: ['example-route/backup'], [key]: [] },
  disabledProviders: ['paused-route'] }
const model = (provider, id, kind) => ({ provider, id, kind, name: id, selector: provider + '/' + id, thinking: [] })
const fixture = {
  'agent/config.yml': JSON.stringify({ modelRoles: raw.modelRoles, retry: { fallbackChains: raw['retry.fallbackChains'] }, disabledProviders: raw.disabledProviders })+'\n',
  'agent/models.yml': JSON.stringify({ providers: { 'example-route': {}, 'empty-route': {} } })+'\n',
  'roles.json': JSON.stringify(Object.fromEntries(Object.entries(raw).map(([k,value])=>[k,{type:k==='disabledProviders'?'array':'record',value}]))),
  'models.json': JSON.stringify({models:[model('local','lfm2.5-230m','tiny'),model('example-route','backup','chat'),model('paused-route','paused','chat')]}),
  'usage.json': JSON.stringify({ reports:[], disabledCredentials:[{provider:'example-route',id:1},{provider:'paused-route',id:2}] }),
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
    missingModels:0, saveClicks:1, restarted:true, settingPersisted:true, immutablePolicyFiles:true, metadataOnly:true }
}
