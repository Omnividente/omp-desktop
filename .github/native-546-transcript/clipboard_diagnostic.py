"""One Windows observation of the existing third-copy oracle; no retries or raw data in receipts."""
from native_common import BODIES, clipboard_matches, emit, wait_for

DOM_COUNTS = {"trustedIntendedClicks","untrustedIntendedClicks","otherTrustedClicks","trustedPointerDown"}
DOM_FLAGS = {"sawCopying","sawCopied","buttonDetached","newErrorToast","mentionsClipboardBusy"}

def payload_shape(data, expect, sentinel, encoding):
    if data is None:
        return {"available":False}
    shape = {"available":True, "bytes":len(data),
             "sentinel":clipboard_matches(data,sentinel,encoding),
             "exactExpected":clipboard_matches(data,expect,encoding),
             "otherBlock":next((i for i,b in enumerate(BODIES) if b!=expect and clipboard_matches(data,b,encoding)),-1)}
    try:
        # Comparison only: even unexpected bytes/text are never reported or persisted.
        text = data.decode(encoding,"strict")
    except UnicodeError:
        return {**shape,"validUnicode":False}
    return {**shape,"validUnicode":True,"hasLS":"\u2028" in text,"hasPS":"\u2029" in text,
            "keptSpacesAfterPS":"\u2029  right-paragraph" in text,
            "leftMarker":"left-paragraph" in text,"rightMarker":"right-paragraph" in text,
            "hasCRLF":"\r\n" in text,"endsLF":text.endswith("\n"),"endsCRLF":text.endswith("\r\n")}

def sanitize_dom(row):
    if not isinstance(row,dict) or set(row)!=(DOM_COUNTS|DOM_FLAGS):
        return None
    if not all(type(row[k]) is int and 0<=row[k]<=8 for k in DOM_COUNTS):
        return None
    if not all(type(row[k]) is bool for k in DOM_FLAGS):
        return None
    return row

def observe_once(ui, clipboard, phase, index, expect, sentinel):
    try:
        first = clipboard.diagnostic_state()
    except Exception:
        first = (0,"unknown","unknown",False)
    meta = {"sampleCount":0, "missingReads":0, "seenSequenceChange":False, "lastOwner":first[1],
            "openerKinds":[], "seenUnicodeFormat":False, "distinctPayloadShapes":[]}
    armed, click_response, match = False, False, False
    def sample():
        nonlocal match
        # The existing oracle still consumes exactly one clipboard read per poll.
        data = clipboard.read()
        match = clipboard_matches(data,expect,clipboard.encoding)
        try:
            seq, owner, opener, available = clipboard.diagnostic_state()
            meta["sampleCount"] += 1
            meta["missingReads"] += int(data is None)
            meta["seenSequenceChange"] |= bool(first[0] and seq and first[0]!=seq)
            meta["lastOwner"] = owner
            if opener not in meta["openerKinds"]:
                meta["openerKinds"].append(opener)
            meta["seenUnicodeFormat"] |= available
            shape=payload_shape(data,expect,sentinel,clipboard.encoding)
            meta["lastPayloadShape"] = shape
            if len(meta["distinctPayloadShapes"])<6 and shape not in meta["distinctPayloadShapes"]:
                meta["distinctPayloadShapes"].append(shape)
        except Exception:
            meta["observationIncomplete"] = True
        return match
    try:
        try:
            armed = ui.query("copy-diagnostic-arm",index) is True
        except Exception:
            pass  # Failure of the observer cannot replace the original oracle.
        ui.click(phase,index)
        click_response = True
        wait_for("clipboard-exact-bytes-not-observed-"+phase+"-"+str(index),sample,5)
    finally:
        try:
            dom = sanitize_dom(ui.query("copy-diagnostic-finish")) if armed else None
        except Exception:
            dom = None
        emit("WIN546_THIRD_BLOCK_DIAGNOSTIC",expectedBytes=len(expect.encode(clipboard.encoding)),
             sentinelSequenceKnown=bool(first[0]),sentinelOwner=first[1],domArmed=armed,
             w3cClickReturned=click_response,exactOracleMatched=match,dom=dom,**meta)
