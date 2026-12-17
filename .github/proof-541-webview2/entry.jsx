import React from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { SessionList } from "../../src/SessionList"
import { useDesktopTheme } from "../../src/useDesktopTheme"
import { t } from "../../src/i18n"

const root = createRoot(document.querySelector("#root"))
const noop = () => {}
const demo = {
  lang:"ru", theme:"dark", width:275, mode:"running", pinned:true, copy:true, selected:false, font:16
}
let current = demo
let calls = []
const title = "Synthetic • Длинное имя сессии · 合成会话 · Long synthetic session • 0123456789"
const model = "example/gpt-6.3-astra-synthetic-very-long-model"
const rows = Array.from({length: 24}, (_, i) => ({
  id: "s"+i, title: title+i, pinnedTitle: null, cwd: "/synthetic",
  projectKey:"/synthetic", filePath: "/synthetic/"+i+".jsonl", parentSessionPath:null,
  createdAt:"2026-10-01T00:00:00Z", updatedAt: Date.now()-60000*(3+i), model,
  thinkingLevel:null,configuredThinkingLevel:null,source:"omp",hasMessages:true,primaryProviderPinned:false
}))

function Fixture({settings}) {
  const {lang,theme,width,mode,pinned,copy,selected,platform="linux"}=settings
  useDesktopTheme(theme)
  const session={...rows[0],pinnedTitle:pinned?title+0:null}
  const sessions=[session,...rows.slice(1)]
  const isLive=mode==="running"||mode==="thinking"
  const tabs=mode==="closed"?[]:[{
    id:"tab1",label:"test",sessionId:session.id,sessionPath:session.filePath,cwd:session.cwd,
    pinnedTitle:session.pinnedTitle,kind:"agent",status:isLive?"running":"exited",activity:mode==="thinking"?"thinking":"idle",
    currentModel:model, processId:null, switching:false, switchRecovery:null,
    primaryProviderPinned:false,primaryProviderPinPending:false,exitCode:null,success:null
  }]
  return <div className={"app-shell"+(platform==="linux"?" is-linux":"")}>
    <div/><div/>
    <div className="workbench rail-expanded" style={{"--rail-preferred-width":width+"px"}}>
      <aside className="project-rail workspace-navigation is-expanded is-revealed" id="project-rail">
        <SessionList allSessions={sessions} visibleSessions={sessions} workspaceSessionsCount={sessions.length}
          lang={lang} search="" onSearchChange={noop} onClearSearch={noop} selectedSessionId={selected?session.id:null}
          launching={null} renamingSessionId={null} renameValue="" deletingSessionId={null}
          tabs={tabs} platform={platform} selectedWorkspaceName="Synthetic" selectedWorkspacePath="/synthetic"
          canLaunch onSelectSession={()=>calls.push("select")} onCopySession={copy?()=>calls.push("copy"):undefined}
          onLaunchSession={()=>calls.push("launch")} onNewSession={noop} onLoadTranscript={noop}
          onStartRename={noop} onToggleTitlePin={noop} onDeleteSession={noop} onSubmitRename={noop}
          onRenameValueChange={noop} onRenameKeyDown={noop} onOpenCodex={noop} onImportOmp={noop}
          onRevealWorkspace={noop} />
      </aside>
      <div className="project-rail-resize is-width"/><div className="main-stage"/>
    </div>
  </div>
}
function render(options) {
  current={...demo,...options}
  calls=[]
  document.documentElement.lang=current.lang
  document.documentElement.style.fontSize=current.font+"px"
  flushSync(()=>root.render(<Fixture settings={current}/>))
}
function read() {
  const {lang,theme,pinned,copy,mode}=current
  const rows=document.querySelectorAll(".session-item")
  const row=rows[0],select=row.querySelector(".session-select")
  const metadata=select.querySelector("small")
  const strip=row.querySelector(".workspace-session-actions")
  const buttons=Array.from(strip.querySelectorAll("button"))
  const titles=["editFixedTitle",...(copy?["sessionCopyTitle"]:[]),
    mode==="running"||mode==="thinking"?"closeSessionBeforeDelete":"deleteSession",
    pinned?"unpinSessionTitle":"pinSessionTitle","openTranscript","resumeSession"].map(key=>t(lang,key))
  const first=row.getBoundingClientRect()
  const second=rows[1].getBoundingClientRect()
  const meta=metadata.getBoundingClientRect()
  const resolved=theme==="system"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):theme
  const physical=typeof document.elementFromPoint==="function"
  return {
    ...current,calls,physical,themeOK:document.documentElement.dataset.desktopTheme===resolved,
    railWidth:document.querySelector("#project-rail").getBoundingClientRect().width, rowHeight:first.height,
    step:second.top-first.top,strideStyle:getComputedStyle(row).height,
    rowLeft:first.left,rowRight:first.right,rowTop:first.top,rowBottom:first.bottom,
    selectNameOK:select.getAttribute("aria-label")===title+0, nameOK:select.querySelector("strong").textContent===title+0,
    tooltipOK:document.getElementById(select.getAttribute("aria-describedby"))?.textContent===title+0,
    modelOK:select.querySelector(".workspace-session-model").textContent===model.split("/").at(-1),
    selectedNow:row.classList.contains("is-selected"),hover:row.matches(":hover"),focus:row.matches(":focus-within"),
    metadataEnd:meta.right,metadataWidth:meta.width,metadataMargin:parseFloat(getComputedStyle(metadata).marginInlineEnd),
    modelWidth:select.querySelector(".workspace-session-model").getBoundingClientRect().width,
    groupPointer:getComputedStyle(strip).pointerEvents,
    buttons:buttons.map((button,index)=>{
      const rect=button.getBoundingClientRect()
      const style=getComputedStyle(button)
      const hit=physical?document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2):null
      return {index, titleOK:button.title===titles[index],disabled:button.disabled,
        focused:document.activeElement===button,outline:style.outlineStyle,
        opacity:Number(style.opacity),pointer:style.pointerEvents,transition:style.transitionProperty,
        seen:style.visibility==="visible"&&style.display!=="none",
        hit:hit?.closest("button")===button?"action":hit?.closest(".session-select")===select?"row":"other",
        w:rect.width,h:rect.height,left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom}
    })
  }
}
window.railSmoke={render,read}
render(demo)
