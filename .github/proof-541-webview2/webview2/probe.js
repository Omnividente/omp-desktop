function probe(side) {
  "use strict";
  if (location.href !== "https://rail-fixture.invalid/" + side + ".html" ||
      !window.railSmoke || innerWidth < 620 || innerHeight < 440) {
    return { side, pass:false, setup:"wrong document, missing fixture, or insufficient workspace" };
  }
  const snapshots = [];
  const near = (a,b) => Math.abs(a-b) < .6;
  for (const width of [275,220]) for (const copy of [true,false]) {
    for (const selected of [false,true]) {
      // Only mutate the synthetic fixture controls; all observations below are DOM reads.
      window.railSmoke.render({width,copy,selected,lang:"ru",theme:"dark",
        platform:"windows",pinned:true,mode:"running",font:16});
      const r = window.railSmoke.read();
      const row = document.querySelector(".session-item");
      const list = row.closest(".session-list");
      const css = getComputedStyle(list);
      const available = list.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const rowW = row.getBoundingClientRect().width;
      const max = getComputedStyle(row).maxInlineSize;
      const linux = !!row.closest(".app-shell.is-linux");
      const bs = Array.from(row.querySelectorAll(".workspace-session-actions button"));
      const last = bs[bs.length-1], rect = last.getBoundingClientRect();
      const hits = Array.from({length:24},(_,i) =>
        document.elementFromPoint(rect.left+i+.5,rect.top+rect.height/2)?.closest("button") === last ? "B" : "X").join("");
      const problems = [], check = (v,k) => {if (!v) problems.push(k);};
      const n = bs.length, first = selected ? 0 : n-3;
      const gap = r.buttons[first].left - r.metadataEnd;
      const disabledHidden = r.buttons.filter(b => b.disabled && b.index < first);
      check(r.physical && near(r.railWidth,width) && r.selectedNow === selected &&
        !r.hover && !r.focus && !r.calls.length, "layout/state");
      check(r.rowHeight === 55 && r.step === 57 && n === (copy?6:5), "row/strip shape");
      check(r.nameOK && r.modelOK && r.selectNameOK && r.buttons.every(b=>b.titleOK), "RU DOM labels");
      check(max === "none" && !linux && near(rowW,available), "unexpected Windows gutter");
      if (side === "base") {
        // Require independent red witnesses before interpreting candidate measurements.
        check(r.metadataMargin === 74, "baseline reserve not reproduced");
        check(selected ? gap < -1 :
          disabledHidden.length === (copy?2:1) &&
          disabledHidden.some(b=>b.opacity>0 && b.left<r.metadataEnd-1),
          "baseline overlap not reproduced");
      } else {
        check(r.metadataMargin === (n-first)*24+2 && r.metadataWidth>0 && gap>=-.1, "metadata overlap/reserve");
        check(hits === "B".repeat(24), "last action hit pixels");
        for (const b of r.buttons) {
          const visible = b.index >= first;
          const disabled = b.index === (copy?2:1) || (copy && b.index===1);
          check(b.disabled === disabled && b.w===24 && b.h===24 &&
            b.left>=r.rowLeft-.1 && b.right<=r.rowRight+.1 &&
            b.top>=r.rowTop-.1 && b.bottom<=r.rowBottom+.1, "action bounds/availability");
          check(visible
            ? b.seen && b.opacity>0 && (!b.disabled||b.opacity<1) && b.pointer==="auto" && b.hit==="action"
            : b.opacity===0 && b.pointer==="none" && b.hit==="row", "action visibility/hit");
        }
      }
      snapshots.push({width,copy,selected,margin:r.metadataMargin,gap,available,rowW,max,
        lastHits:hits,disabledRestOpacity:disabledHidden.map(b=>b.opacity),problems});
    }
  }
  return {side,pass:snapshots.length===8 && snapshots.every(s=>!s.problems.length),
    viewport:[innerWidth,innerHeight],scale:devicePixelRatio,snapshots};
}
