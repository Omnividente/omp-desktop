"""Two bounded auxiliary Win32 scan pairs; Enter and owned mouse use the reviewed R3 guard."""
import ctypes as C
from owned_input import Data, Input, Keyboard, require, verify_focus, wait

AUX = {"tab": (0x0F, 0x09), "q": (0x10, 0x51)}


def aux_pair(guard, kind):
    require(kind in AUX and not (guard.pending or guard.queued_up or guard.partial_click or guard.queued_pair),
            "aux-state")
    w = guard.w
    scan, vk = AUX[kind]
    pair = (Input * 2)(*[Input(1, Data(key=Keyboard(0, scan, flags, 0, 0x54400000))) for flags in (8, 10)])
    guard.current("web", False)
    require(not w.pressed(vk), "aux-already-down")
    sent = w.SendInput(2, pair, C.sizeof(Input))
    if sent == 1:
        # Only the down was accepted. Do not send anything until an owned foreground
        # and a transition to held have been independently confirmed.
        wait("aux-down-not-observed", lambda: w.pressed(vk), 0.6)
        side = "web" if w.GetForegroundWindow() == guard.owners["web"][0] else "sink"
        if side == "web":
            try:
                guard.anchors()
            except ValueError:
                side = "sink"
        check = guard.anchors if side == "web" else guard.sink_anchor
        check()
        if side == "sink" and w.GetForegroundWindow() != guard.owners["sink"][0]:
            w.SetForegroundWindow(guard.owners["sink"][0])
        def ready():
            check()
            try:
                verify_focus(guard.owners, side, w.sample(), False)
                return True
            except ValueError:
                return False
        wait("aux-unwind-foreground", ready, 0.7)
        check()
        verify_focus(guard.owners, side, w.sample(), False)
        require(w.pressed(vk) and w.SendInput(1, C.byref(pair[1]), C.sizeof(Input)) == 1, "aux-unwind-up")
        wait("aux-up-not-observed", lambda: not w.pressed(vk), 0.6)
    require(sent == 2, "aux-send-pair")
    guard.settled("web", False)
    wait("aux-still-down", lambda: not w.pressed(vk), 0.6)
    return sent
