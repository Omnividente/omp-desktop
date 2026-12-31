// Closed, non-sensitive protocol detail shared by the host and report finalizer.
// Never retain response messages, URLs, scripts, selectors, arguments or output.
const httpOperations = new Set([
  'webview-list', 'driver-status', 'session-create', 'session-delete', 'execute-sync',
  'execute-async', 'element-lookup', 'element-click', 'element-value', 'window-rect',
])
const driverErrors = new Map([
  ['element not interactable', 'element-not-interactable'],
  ['element click intercepted', 'element-click-intercepted'],
  ['stale element reference', 'stale-element-reference'],
  ['no such element', 'no-such-element'],
  ['invalid session id', 'invalid-session-id'],
  ['timeout', 'webdriver-timeout'],
  ['script timeout', 'script-timeout'],
  ['invalid argument', 'invalid-argument'],
  ['javascript error', 'javascript-error'],
  ['unsupported operation', 'unsupported-operation'],
  ['unknown error', 'webdriver-unknown-error'],
])
const driverCategories = new Set([...driverErrors.values(), 'unknown-webdriver-error'])
const bodyCategories = new Set(['invalid-error-json', 'error-body-limit', 'error-body-read'])
const transportCategories = new Set(['timeout', 'aborted', 'transport'])
const cdpOperations = new Set([
  'Runtime.evaluate', 'Input.dispatchKeyEvent', 'Input.dispatchMouseEvent',
  'Input.insertText', 'Page.captureScreenshot', 'Browser.getVersion',
])
const rpcCategories = new Map([
  [-32700, 'parse'], [-32600, 'invalid-request'], [-32601, 'method-not-found'],
  [-32602, 'invalid-params'], [-32603, 'internal'],
])
export const validCdpCode = code => Number.isSafeInteger(code) && Math.abs(code) <= 65536
const boundedCode = code => validCdpCode(code) ? code : null
const rpcCategory = code => rpcCategories.get(code) ?? (code !== null && code >= -32099 && code <= -32000 ? 'server' : 'unknown')
const cdpPhases = new Map([
  ['Input.dispatchMouseEvent', new Set(['mousePressed', 'mouseReleased'])],
  ['Input.dispatchKeyEvent', new Set(['keyDown', 'keyUp'])],
])

export const driverCategory = value => driverErrors.get(value) ?? 'unknown-webdriver-error'
export const httpOperation = operation => httpOperations.has(operation)
export const transportCategory = error => error?.name === 'TimeoutError' ? 'timeout' : error?.name === 'AbortError' ? 'aborted' : 'transport'

// Reconstruct only admitted details; this is also the read-back whitelist for
// the untrusted runner checkpoint. Never spread a raw error or record.
export function safeNativeFailure(primary, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const { transport, operation, category } = raw
  if (transport === 'http' && primary === 'driver-request' && httpOperations.has(operation)) {
    const { status } = raw
    const httpStatus = Number.isSafeInteger(status) && status >= 100 && status <= 599
    const failedStatus = httpStatus && (status < 200 || status >= 300)
    const driver = operation !== 'webview-list'
    if ((status === null && transportCategories.has(category)) ||
        (httpStatus && category === 'response-json' && !failedStatus) ||
        (failedStatus && ((!driver && category === 'http-error') || (driver && (driverCategories.has(category) || bodyCategories.has(category)))))) {
      return { transport, operation, status, category }
    }
  } else if (transport === 'cdp' && cdpOperations.has(operation)) {
    const { code, phase } = raw
    const phases = cdpPhases.get(operation)
    if (phases ? !phases.has(phase) : phase !== undefined) return
    const expected = primary === 'cdp-timeout' && code === null ? 'timeout' :
      primary === 'webview-evaluation' && operation === 'Runtime.evaluate' && code === null ? 'evaluation-exception' :
      primary === 'cdp-command' && code === null && ['send', 'response'].includes(category) ? category :
      primary === 'cdp-command' && validCdpCode(code) ? rpcCategory(code) : null
    if (expected !== null && expected === category) {
      return { transport, operation, code, category, ...(phases ? { phase } : {}) }
    }
  }
}

function nativeError(primary, detail) {
  const valid = safeNativeFailure(primary, detail)
  return Object.assign(new Error(primary), valid ? { nativeFailure: valid } : {})
}
export const httpError = (operation, status, category) =>
  nativeError('driver-request', { transport: 'http', operation, status, category })

export function cdpError(primary, operation, phase, rawCode = null, kind) {
  const code = boundedCode(rawCode)
  const category = kind ?? (primary === 'cdp-timeout' ? 'timeout' :
    primary === 'webview-evaluation' ? 'evaluation-exception' : rpcCategory(code))
  return nativeError(primary, { transport: 'cdp', operation, code, category, phase })
}
