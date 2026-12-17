"""One observation per Windows copy. The first failed original oracle emits bounded metadata."""
from native_common import BODIES, RENDERED, SOURCE, clipboard_matches, emit, require, wait_for
from passive_clipboard import passive_exact

DOM_COUNTS = {"trustedIntendedClicks","untrustedIntendedClicks","otherTrustedClicks","trustedPointerDown"}
DOM_FLAGS = {"sawCopying","sawCopied","buttonDetached","newErrorToast","mentionsClipboardBusy",
             "insideViewportAtArm","centerHitAtArm","trustedInputGeometrySampled",
             "hitAtTrustedInput","geometryChangedByTrustedInput"}
OWNERS = {"none","probe","desktop","webview","other","unknown"}
COPY_ACTIONS = tuple((f"block-{index}",body) for index,body in enumerate(BODIES)) + (
    ("rendered",RENDERED),("markdown",SOURCE))

def payload_shape(data, expect, sentinel, encoding):
    if data is None:
        return {"available":False}
    shape = {"available":True, "bytes":len(data),
             "sentinel":clipboard_matches(data,sentinel,encoding),
             "exactExpected":clipboard_matches(data,expect,encoding),
             "differentKnownCopy":next((k for k,b in COPY_ACTIONS if b!=expect and clipboard_matches(data,b,encoding)),None)}
    try:
        # Comparison only: even unexpected bytes/text are never reported or persisted.
        text = data.decode(encoding,"strict")
    except UnicodeError:
        return {**shape,"validUnicode":False}
    return {**shape,"validUnicode":True,"hasLS":"\u2028" in text,"hasPS":"\u2029" in text,
            "keptSpacesAfterLS":"\u2028  right-line" in text,
            "keptSpacesAfterPS":"\u2029  right-paragraph" in text,
            "syntheticLineMarkers":"left-line" in text and "right-line" in text,
            "syntheticParagraphMarkers":"left-paragraph" in text and "right-paragraph" in text,
            "hasCRLF":"\r\n" in text,"endsLF":text.endswith("\n"),"endsCRLF":text.endswith("\r\n")}

def sanitize_dom(row):
    if not isinstance(row,dict) or set(row)!=(DOM_COUNTS|DOM_FLAGS):
        return None
    if not all(type(row[k]) is int and 0<=row[k]<=8 for k in DOM_COUNTS):
        return None
    if not all(type(row[k]) is bool for k in DOM_FLAGS):
        return None
    return row

def observe_once(ui, clipboard, phase, index, expect, sentinel, prior_exact_copies):
    baseline, armed, click_response = None, False, False
    stage = "sentinel-write"
    meta = {"sentinelPolls":0, "passiveSamples":0, "sequenceUnavailable":0, "sequenceChanges":0,
            "exactReads":0, "lastOwner":"unknown", "openerKinds":[], "seenUnicodeFormat":False,
            "distinctPayloadShapes":[],"readOutcomes":[],"observationIncomplete":False}
    prev_seq = 0
    def metadata():
        try:
            seq, owner, opener, available = clipboard.diagnostic_state()
            if owner not in OWNERS or opener not in OWNERS or type(seq) is not int or type(available) is not bool:
                raise ValueError("metadata-enum-unavailable")
            meta["lastOwner"] = owner
            if opener not in meta["openerKinds"]:
                meta["openerKinds"].append(opener)
            meta["seenUnicodeFormat"] |= available
            return seq,owner
        except Exception:
            meta["observationIncomplete"] = True
            return 0,"unknown"
    def peek():
        nonlocal prev_seq
        seq,_ = metadata()
        meta["passiveSamples"] += 1
        meta["sequenceUnavailable"] += int(not seq)
        if seq and prev_seq and seq!=prev_seq:
            meta["sequenceChanges"] += 1
        if seq:
            prev_seq = seq
        return seq
    def read_at(trigger, budget):
        outcome=clipboard.observe_read(budget)
        if trigger!="sentinel":
            meta["exactReads"] += 1
        row=dict(trigger=trigger,result=outcome.status,winError=outcome.error,
                 closeError=outcome.close_error,elapsedMs=outcome.elapsed_ms)
        meta["lastReadOutcome"]=row
        if len(meta["readOutcomes"])<12:
            meta["readOutcomes"].append(row)
        require(outcome.close_error is None,"clipboard-close-failed")
        require(outcome.status not in ("read-timeout","read-abandoned"),"clipboard-read-timeout")
        return outcome.payload if outcome.status=="bytes" else None
    def sentinel_sample():
        meta["sentinelPolls"] += 1
        return clipboard_matches(read_at("sentinel",.25),sentinel,clipboard.encoding)
    def sample(trigger, budget):
        data=read_at(trigger,budget)
        shape=payload_shape(data,expect,sentinel,clipboard.encoding)
        meta["lastPayloadShape"]=shape
        if len(meta["distinctPayloadShapes"])<6 and shape not in meta["distinctPayloadShapes"]:
            meta["distinctPayloadShapes"].append(shape)
        return None if data is None else clipboard_matches(data,expect,clipboard.encoding)
    try:
        clipboard.seed(sentinel)
        stage = "sentinel-verify"
        wait_for("clipboard-sentinel-not-readable",sentinel_sample,3)
        baseline = metadata()
        prev_seq=baseline[0]
        try:
            armed = ui.query("copy-diagnostic-arm",phase,index) is True
        except Exception:
            meta["observationIncomplete"] = True  # Never replace the original oracle.
        stage = "w3c-click"
        ui.click(phase,index)
        click_response = True
        stage = "exact-byte-poll"
        require(passive_exact(baseline[0],peek,sample),"clipboard-exact-bytes-not-observed-"+phase+"-"+str(index))
        stage = "pass"
    finally:
        try:
            dom = sanitize_dom(ui.query("copy-diagnostic-finish")) if armed else None
        except Exception:
            dom = None
        if stage != "pass":
            # Never read the clipboard again on failure. A first failure still stops the route.
            emit("WIN546_FIRST_COPY_FAILURE",action=phase,index=index,priorExactCopies=prior_exact_copies,
                 failedStage=stage,expectedBytes=len(expect.encode(clipboard.encoding)),
                 sentinelVerified=baseline is not None,sentinelSequenceKnown=bool(baseline and baseline[0]),
                 sentinelOwner=baseline[1] if baseline else "unknown",domArmed=armed,
                 w3cClickReturned=click_response,dom=dom,seedIo=getattr(clipboard,"last_seed_io",None),**meta)
