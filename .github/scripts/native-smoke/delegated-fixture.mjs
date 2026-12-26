// Fixture-only native v19.8.14 JSONL layout. No real OMP runtime or user data.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdir, lstat, realpath, writeFile, link, readFile, readdir, appendFile } from 'node:fs/promises'
import { join, relative, isAbsolute, sep, basename } from 'node:path'
export const stamp='2026-02-20T10:20:30.000Z',title='Native delegated fixture'
const time=Date.parse(stamp),uuid=n=>`019c625b-b900-7000-8000-${n.toString(16).padStart(12,'0')}`
const line=v=>JSON.stringify(v)+'\n'
const id8=n=>n.toString(16).padStart(8,'0')
const sha=b=>createHash('sha256').update(b).digest('hex')
const owned=(root,path)=>{const r=relative(root,path);return r!==''&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)}
const header=(id,cwd,parentSession)=>({type:'session',version:3,id,timestamp:stamp,cwd,...(parentSession?{parentSession,forkTrigger:'task'}:{})})
// v19.8.14 session-title-slot.ts: fixed-width line, incl LF, before native header.
function slot(title){
 const value={type:'title',v:1,title,source:'user',updatedAt:stamp,pad:''}
 value.pad=' '.repeat(256-Buffer.byteLength(line(value),'utf8'));const text=line(value)
 assert.equal(Buffer.byteLength(text,'utf8'),256);return text
}
const text=value=>({type:'text',text:value})
const usage={input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}
function message(n,previous,role,content,extra={}){
 return {type:'message',id:id8(n),parentId:previous===null?null:id8(previous),timestamp:stamp,message:{role,content,timestamp:time,...(role==='assistant'?{api:'openai-completions',provider:'fixture-local',model:'fixture-model',usage,stopReason:'stop'}:{}),...extra}}
}
const privateInit={type:'session_init',id:id8(1),parentId:null,timestamp:stamp,systemPrompt:['DENY_SYSTEM_PROBE'],context:'DENY_CONTEXT_PROBE',task:'DENY_TASK_PROBE',tools:[],agent:'reviewer',parentToolCallId:'fixture-task'}
const toolResult=(n,previous,content)=>message(n,previous,'toolResult',[text(content)],{toolCallId:'fixture-call',toolName:'fixture-tool',isError:false})
export const expected={
 user:'  Проверь\t世界\n',assistant:'  Проверка 😀\n\tточно  \nhttps://example.invalid/delegated <b>literal</b>',
 newer:'Synthetic newer saved reply.', bounded:'  LAST 世界\t\n',
 agents:Array.from({length:16},(_,i)=>'Agent'+String(i+1).padStart(2,'0')),
 skipped:3,partial:true,earlier:true,
}
const marker='DENY_'
export const locale={
 en:{title:'Saved subagents',list:'Saved subagents list',back:'Back to subagents',read:'Read saved dialogue of Agent16',user:'User',assistant:'Assistant',skipped:'Unverified or unavailable files: 3.',unavailable:'The dialogue changed or is unavailable. Return to the list and refresh it.',refresh:'Refresh list',earlier:'Showing the bounded end of the history; earlier records were not read.',partial:'The incomplete final record is not shown.'},
 ru:{title:'Сохранённые субагенты',list:'Список сохранённых субагентов',back:'К субагентам',read:'Читать сохранённый диалог Agent16',user:'Пользователь',assistant:'Ассистент',skipped:'Неподтверждённых или недоступных файлов: 3.',unavailable:'Диалог изменился или недоступен. Вернитесь к списку и обновите его.',refresh:'Обновить список',earlier:'Показан ограниченный конец истории; более ранние записи не прочитаны.',partial:'Последняя незавершённая запись не показана.'},
 zh:{title:'已保存的子代理',list:'已保存的子代理列表',back:'返回子代理列表',read:'读取 Agent16 的已保存对话',user:'用户',assistant:'助手',skipped:'未验证或不可用的文件：3 个。',unavailable:'对话已更改或不可用。请返回列表并刷新。',refresh:'刷新列表',earlier:'仅显示历史末尾的有限部分；未读取更早的记录。',partial:'未显示末尾不完整的记录。'},
}
// Caller supplies a NEW private owned mkdtemp path. No paths accepted from UI.
export async function makeFixture(root){
 assert.equal(await realpath(root),root);const st=await lstat(root);assert(st.isDirectory()&&!st.isSymbolicLink());assert.deepEqual(await readdir(root),[])
 const p=(...names)=>join(root,...names)
 const workspace=p('workspace'),hidden=p('hidden'),sessions=p('sessions'),foreign=p('foreign')
 for(const path of [workspace,hidden,sessions,foreign])await mkdir(path,{mode:0o700})
 const parentId=uuid(1),stem=stamp.replace(/[:.]/g,'-')+'_'+parentId,parent=join(sessions,stem+'.jsonl'),artifacts=join(sessions,stem)
 await mkdir(artifacts,{mode:0o700})
 const foreignParent=join(foreign,stem+'.jsonl')
 const files=new Map()
 async function seed(path,contents){assert(owned(root,path));await writeFile(path,contents,{mode:0o600,flag:'wx'});files.set(path,Buffer.from(contents))}
 let parentData=slot(title)+line(header(parentId,workspace))
 for(let n=1;n<=24;n++)parentData+=line(message(n,n===1?null:n-1,n%2?'user':'assistant',[text(`Parent fixture message ${String(n).padStart(2,'0')}\n`+('Plain synthetic parent text.\n').repeat(4))]))
 await seed(parent,parentData);await seed(foreignParent,slot('Foreign parent')+line(header(parentId,workspace)))
 const child=(idx,name,cwd=workspace,sourceParent=parent)=>slot(name)+line(header(uuid(idx+32),cwd,sourceParent))
 for(let i=1;i<=16;i++){
  const name=expected.agents[i-1],path=join(artifacts,name+'.jsonl');let data=child(i,name)
  if(i===1){data+=line(privateInit)+line(toolResult(2,1,'DENY_OVERSIZED_PROBE'+ 'x'.repeat(1024*1024+100)))+line(message(3,2,'assistant',[text(expected.bounded)]))+'{"type":"message"'}
  else if(i===16){
   data+=line(privateInit)+line(message(2,1,'user',[text(expected.user)]))+line(message(3,2,'assistant',[{type:'thinking',thinking:'DENY_THINKING_PROBE'},{type:'toolCall',id:'fixture-call',name:'fixture-tool',arguments:{value:'DENY_ARGUMENT_PROBE'}},text('  Проверка 😀\n\tточно  '),{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVuMAAAAASUVORK5CYII='},text('https://example.invalid/delegated <b>literal</b>')],{stopReason:'toolUse'}))+line(toolResult(4,3,'DENY_RESULT_PROBE'))
   // Deliberately negative records exercise withheld display/error fields.
   data+=line({...message(5,4,'assistant',[text('DENY_EXCLUDED_RECORD')]),display:false})+line(message(6,5,'user',[text('DENY_EXCLUDED_MESSAGE')],{excludeFromContext:true}))+line(message(7,6,'assistant',[],{stopReason:'error',errorMessage:'DENY_ERROR_PROBE'}))
  }else data+=line(message(1,null,'assistant',[text('Synthetic sibling '+name)]))
  await seed(path,data)
 }
 await seed(join(artifacts,'ZHidden.jsonl'),child(21,'ZHidden',hidden)+line(message(1,null,'assistant',[text('DENY_HIDDEN_PROBE')])))
 await seed(join(artifacts,'ZForeign.jsonl'),child(22,'ZForeign',workspace,foreignParent)+line(message(1,null,'assistant',[text('DENY_FOREIGN_PROBE')])))
 const target=join(foreign,'ZAlias.jsonl'),alias=join(artifacts,'ZAlias.jsonl')
 await seed(target,child(23,'ZAlias')+line(message(1,null,'assistant',[text('DENY_LINK_PROBE')])));await link(target,alias);files.set(alias,files.get(target))
 const a=await lstat(alias,{bigint:true}),t=await lstat(target,{bigint:true});assert(a.isFile()&&t.isFile()&&a.nlink===2n&&t.nlink===2n&&a.dev===t.dev&&a.ino===t.ino)
 await seed(join(artifacts,'__advisor.jsonl'),child(24,'__advisor')+line(message(1,null,'assistant',[text('DENY_ADVISOR_PROBE')])))
 await seed(join(artifacts,'Archived.jsonl.gz'),gzipSync(child(26,'Archived')+line(message(1,null,'assistant',[text('DENY_ARCHIVE_FIXTURE')]))))
 const nested=join(artifacts,'Agent16');await mkdir(nested,{mode:0o700});await seed(join(nested,'Nested.jsonl'),child(25,'Nested',workspace,join(artifacts,'Agent16.jsonl'))+line(message(1,null,'assistant',[text('DENY_NESTED_PROBE')])))
 const last=join(artifacts,'Agent16.jsonl')
 let childAppend=false,parentAppend=false
 const verify=async()=>{
  const exact=async path=>{const s=await lstat(path);assert(s.isFile()&&!s.isSymbolicLink());assert.equal(await realpath(path),path);assert.deepEqual(await readFile(path),files.get(path));return {file:basename(path),bytes:s.size,digest:sha(files.get(path))}}
  const expectedEntries={sessions:[basename(parent),basename(artifacts)].sort(),artifacts:[...expected.agents.map(n=>n+'.jsonl'),'ZHidden.jsonl','ZForeign.jsonl','ZAlias.jsonl','__advisor.jsonl','Archived.jsonl.gz','Agent16'].sort(),foreign:[basename(foreignParent),'ZAlias.jsonl'].sort(),nested:['Nested.jsonl']}
  for(const [d,names] of [[sessions,expectedEntries.sessions],[artifacts,expectedEntries.artifacts],[foreign,expectedEntries.foreign],[nested,expectedEntries.nested]]){const s=await lstat(d);assert(s.isDirectory()&&!s.isSymbolicLink());assert.equal(await realpath(d),d);assert.deepEqual((await readdir(d)).sort(),names)}
  const la=await lstat(alias,{bigint:true}),lt=await lstat(target,{bigint:true});assert(la.nlink===2n&&lt.nlink===2n&&la.dev===lt.dev&&la.ino===lt.ino)
  return {files:(await Promise.all([...files.keys()].map(exact))).length,manifestDigest:sha([...files.entries()].map(([f,b])=>relative(root,f).split(sep).join('/')+'\0'+sha(b)).sort().join('\n')),childAppend,parentAppend}
 }
 // Synthetic mutation only, after old list is visibly committed. One narrow append.
 const appendChild=async()=>{assert(!childAppend);await verify();const data=line(message(8,7,'assistant',[text(expected.newer)]));await appendFile(last,data);files.set(last,Buffer.concat([files.get(last),Buffer.from(data)]));childAppend=true;await verify()}
 const appendParent=async()=>{assert(!parentAppend);await verify();const data=line(message(25,24,'user',[text('Parent fixture follow-up.') ]));await appendFile(parent,data);files.set(parent,Buffer.concat([files.get(parent),Buffer.from(data)]));parentAppend=true;await verify()}
 const baseline=await verify()
 return {workspace,hidden,sessions,parent,artifacts,last,baseline,verify,appendChild,appendParent,marker}
}
