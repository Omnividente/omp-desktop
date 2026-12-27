// Closed structured native receipt, no paths, PIDs, logs, token or arbitrary errors.
const checks=["packagedResourcesAndOriginalPeer","canonicalHost","wrongScopeAndPathNoFrame","modelContract","liveEffort","trueSocketShutdownBeforeExit","persistedSelectorsAndMessages","siblingUnchanged","privateResourcesRemoved"]
const reload=["actualReloadOriginalWire","retainedPendingClear","staleReceiptSentAndRefused","freshEffortAfterReload"]
const stages=["verify","rust-bootstrap","initial-authenticated-state","live-model-effort","retained-clear-reload","true-shutdown"]
const errors=new Set("child-wait child-exited child-status child-exit-timeout receipt-encode receipt-write receipt-replace receipt-rename observer-read observer-cap observer-json observer-pid observer-sequence-owner host-import host-policy host-identity observer-model unexpected-input unexpected-work shutdown-receipt observer-error observer-row-cap rust-request binding transport-stamp effort-refused effort-receipt marker-exists marker-create marker-encode marker-write marker-rename journal-read journal-cap journal-json observer-shape pty-write version fixture-scope fixture-env sibling-read bridge-create private-root registrar-read core-read packaged-bytes pty-open pty-reader pty-writer pty-spawn pty-pid job-handle job-assign peer-authority host-start initial-state initial-observer observer-peer peer-depth scope-refusal wrong-binding-frame model-refused model-receipt old-model-frame disabled-model-frame model-journal model-settled model-observer effort-journal medium-observer clear-draft clear-consumed clear-fence reload-peer reload-draft reload-suspend reload-ready reload-journal stale-reload-wire fresh-reload original-socket pending-model-frame low-observer post-reload-journal shutdown-enter true-channel-close shutdown-complete pty-drain pty-bytes persisted-scope private-cleanup".split(" "))
const ints=["peerDepth","genInitial","genPending","genReloaded","wireBeforeReload","wireStaleRefusal","wireAfterReload","inputWrites","ptyBytes","modelRowsBefore","modelRowsAfter","effortRowsBefore","effortRowsAfter","effortRowsFinal"]
const int=x=>Number.isSafeInteger(x)&&x>=0&&x<=16*1024*1024
export function sanitizeNative(raw){
 const r={version:["19.8.14","19.8.15"].includes(raw?.version)?raw.version:null,status:["running","failed","passed"].includes(raw?.status)?raw.status:"failed",stage:stages.includes(raw?.stage)?raw.stage:"unknown",failure:raw?.failure===null?null:errors.has(raw?.failure)?raw.failure:"unknown",checks:{}}
 for(const k of [...checks,...reload])if(raw?.checks?.[k]===true)r.checks[k]=true
 for(const k of ints)if(int(raw?.[k]))r[k]=raw[k]
 for(const k of ["modelApplied","modelTemporary","modelNonFallback"])if(typeof raw?.[k]==="boolean")r[k]=raw[k]
 return r
}
export function verifyNative(r,version,expectedModel){
 const modern=version==="19.8.15",expected=modern?[...checks,...reload]:checks
 return r?.version===version&&r.status==="passed"&&r.failure===null&&r.stage==="true-shutdown"&&r.modelApplied===expectedModel&&
 Object.keys(r.checks??{}).length===expected.length&&expected.every(k=>r.checks[k]===true)&&[1,2].includes(r.peerDepth)&&int(r.genInitial)&&r.genInitial>0&&int(r.ptyBytes)&&r.ptyBytes>0&&r.inputWrites===(modern?4:0)&&int(r.modelRowsBefore)&&r.modelRowsBefore>0&&r.modelRowsAfter===r.modelRowsBefore+(expectedModel?1:0)&&r.modelTemporary===expectedModel&&(!modern||r.modelNonFallback===expectedModel)&&int(r.effortRowsBefore)&&r.effortRowsBefore>0&&r.effortRowsAfter===r.effortRowsBefore+1&&
 (modern?int(r.genPending)&&int(r.genReloaded)&&r.genInitial<r.genPending&&r.genPending<r.genReloaded&&int(r.wireBeforeReload)&&r.wireBeforeReload>0&&r.wireStaleRefusal===r.wireBeforeReload+1&&int(r.wireAfterReload)&&r.wireAfterReload>r.wireStaleRefusal&&r.effortRowsFinal===r.effortRowsAfter+1:!["genPending","genReloaded","wireBeforeReload","wireStaleRefusal","wireAfterReload","effortRowsFinal"].some(k=>Object.hasOwn(r,k)))
}
