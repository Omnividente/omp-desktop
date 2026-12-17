"""One observation per Windows copy. The first failed original oracle emits bounded metadata."""
from native_common import BODIES, RENDERED, SOURCE, clipboard_matches, emit, wait_for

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
    meta = {"sentinelPolls":0, "sampleCount":0, "missingReads":0, "seenSequenceChange":False,
            "lastOwner":"unknown", "openerKinds":[], "seenUnicodeFormat":False,
            "distinctPayloadShapes":[],"observationIncomplete":False}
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
    def sentinel_sample():
        meta["sentinelPolls"] += 1
        data = clipboard.read()
        return clipboard_matches(data,sentinel,clipboard.encoding)
    def sample():
        # No additional native read; precisely the original oracle's read and byte comparison.
        meta["sampleCount"] += 1
        data = clipboard.read()
        match = clipboard_matches(data,expect,clipboard.encoding)
        try:
            seq,_ = metadata()
            meta["missingReads"] += int(data is None)
            meta["seenSequenceChange"] |= bool(baseline and baseline[0] and seq and baseline[0]!=seq)
            shape = payload_shape(data,expect,sentinel,clipboard.encoding)
            meta["lastPayloadShape"] = shape
            if len(meta["distinctPayloadShapes"])<6 and shape not in meta["distinctPayloadShapes"]:
                meta["distinctPayloadShapes"].append(shape)
        except Exception:
            meta["observationIncomplete"] = True
        return match
    try:
        clipboard.seed(sentinel)
        stage = "sentinel-verify"
        wait_for("clipboard-sentinel-not-readable",sentinel_sample,3)
        baseline = metadata()
        try:
            armed = ui.query("copy-diagnostic-arm",phase,index) is True
        except Exception:
            meta["observationIncomplete"] = True  # Never replace the original oracle.
        stage = "w3c-click"
        ui.click(phase,index)
        click_response = True
        stage = "exact-byte-poll"
        wait_for("clipboard-exact-bytes-not-observed-"+phase+"-"+str(index),sample,5)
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
                 w3cClickReturned=click_response,dom=dom,**meta)
