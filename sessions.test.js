import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {apply} from './index.js'
import {sessionRoute, memoryRoute, readSessions, registerSessions} from './sessions.js'

const owner = {principal:{kind:'owner'}}
const local = {deviceId:'local', workspaceId:'W', sessionId:'S'}
const remote = {deviceId:'desk', workspaceId:'W2', sessionId:'S', instance:'1'.repeat(32)}
const task = {id:'T', label:'Check', status:'running', primary:remote, others:[{...local,sessionId:'other'}]}
const entry = {id:'P', label:'Dev', primary:local, tasks:[task]}
const snapshot = {schema:1,positions:[entry]}
const empty = {schema:1,positions:[]}

async function get(route, peer=owner, options={}) {
  const headers = {}
  const response = {setHeader(key,value) {headers[key]=value}, end(body) {this.body=body}}
  await route.handler({method:'GET',url:route.path,headers:{},...options},response,peer)
  assert.equal(headers['Cache-Control'],'no-store')
  assert.match(headers['Content-Type'],/^application\/json/)
  return {status:response.statusCode, body:response.body}
}

test('owner-only exact GET honors direct peers and fallback admission',async()=>{
  let calls=0, reads=0
  const connection = {admit:async request=>{
    assert.equal(request.url,'/plugins/dsh-position/sessions')
    calls++
    return {peer:owner}
  }}
  const route = sessionRoute(connection,()=>{ reads++; return snapshot })
  assert.deepEqual([route.path,route.kind,route.auth],['/plugins/dsh-position/sessions','exact','required'])
  assert.equal((await get(route,null,{method:'POST'})).status,405)
  for (const headers of [{'sec-fetch-site':'cross-site'},{'sec-fetch-site':'same-site'},
    {origin:'https://other',host:'host'},{origin:'null'}]) {
    assert.equal((await get(route,null,{headers})).status,403)
  }
  assert.equal((await get(route,{principal:{kind:'member'}})).status,403)
  assert.equal((await get(route,{...owner,signal:{aborted:true}})).status,403)
  assert.equal((await get(route,owner,{aborted:true})).status,403)
  assert.equal(reads,0)
  assert.equal(calls,0)
  assert.deepEqual(JSON.parse((await get(route)).body),snapshot)
  assert.equal(calls,0)
  assert.deepEqual(JSON.parse((await get(route,null)).body),snapshot)
  assert.equal(calls,1)
  connection.admit=async()=>({peer:owner,rejection:{}})
  assert.equal((await get(route,null)).status,403)
  assert.equal(reads,2)
})

test('activation is optional and cleans up the route',()=>{
  const injected = new Map()
  const active = new Set()
  apply({inject:(keys,fn)=>injected.set(keys.join(','),fn),effect:f=>f(),reflect:{provide(){}}})
  assert.equal(active.size,0)
  const use = injected.get('webServer,connection,connection.authentication')
  const cleanup=[]
  use({effect:fn=>cleanup.push(fn()),connection:{},webServer:{register:route=>{
    active.add(route.path)
    return ()=>active.delete(route.path)
  }}})
  assert.deepEqual([...active],['/plugins/dsh-position/sessions','/plugins/dsh-position/memory'])
  cleanup.forEach(fn=>fn())
  assert.equal(active.size,0)
})

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(process.cwd(),'.test-home-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const sub of ['dsh-position','company-roles'])mkdirSync(join(root,'state',sub),{recursive:true,mode:0o700})
  const file=join(root,'state','dsh-position','sessions.json')
  return {root,file,save:data=>writeFileSync(file,JSON.stringify(data),{mode:0o600})}
}

test('standalone config returns only navigation fields and exact device routes',t=>{
  const {root,save}=fixture(t)
  assert.deepEqual(readSessions(root),empty)
  save({schema:1,roster:'private',positions:[{...entry,owner:'private',primary:{...local,token:'private'},
    tasks:[{...task,history:'private',primary:{...remote,secret:'private'}}]}]})
  assert.deepEqual(readSessions(root),snapshot)
  save({...snapshot,positions:[{...entry,primary:remote,tasks:[{id:'T',primary:local}]}]})
  assert.deepEqual(readSessions(root).positions[0].primary,remote)
})

test('invalid routes and ambiguous bindings fail closed without returning diagnostics',async t=>{
  const {root,save,file}=fixture(t)
  const route=sessionRoute(null,()=>readSessions(root))
  for(const primary of [{...remote,instance:undefined},{...remote,instance:'bad'},{...local,instance:remote.instance},
    {...local,workspaceId:' W'}, {...local,sessionId:''}]) {
    save({...snapshot,positions:[{...entry,primary,tasks:[]}]})
    assert.throws(()=>readSessions(root))
  }
  for(const positions of [[entry,entry],[entry,{...entry,id:'other'}],[{...entry,tasks:[task,task]}],
    [{...entry,tasks:[{...task,others:[{...remote,sessionId:'another',instance:'2'.repeat(32)}]}]}]]) {
    save({schema:1,positions})
    assert.throws(()=>readSessions(root))
  }
  save(snapshot)
  if (process.platform === 'win32') save(null)
  else chmodSync(file,0o644)
  const result=await get(route)
  assert.equal(result.status,503)
  assert.equal(result.body,'')
})

const sha = data=>createHash('sha256').update(data).digest('hex')
function identity(path) {
  const s=lstatSync(path,{bigint:true})
  return [s.dev,s.ino,s.birthtimeNs].join('/')
}

function rosterFixture(t,ready=1) {
  const fixtureData=fixture(t)
  const {root}=fixtureData
  const dir=join(root,'state','company-roles')
  const device={deviceId:'desk',release:'2'.repeat(64),canCreate:true}
  const sessionId='session-00000000-0000-4000-8000-000000000001'
  const roster={schema:1,deviceId:device.deviceId,release:device.release,
    bindings:[{project:'P',role:'Dev',workspaceId:'W',allowCreate:true}]}
  const write=(name,value)=>writeFileSync(join(dir,name),typeof value==='string'?value:JSON.stringify(value),{mode:0o600})
  write('roster.json',roster)
  const file=join(dir,'slots.sqlite')
  write('slots.sqlite','')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE slots(slot TEXT PRIMARY KEY, session TEXT UNIQUE NOT NULL, ready INTEGER NOT NULL CHECK(ready IN(0,1))) STRICT')
  db.prepare('INSERT INTO slots VALUES(?,?,?)').run(sha(JSON.stringify([device.deviceId,'P','Dev','W'])),sessionId,ready)
  db.close()
  write('slots.pin',identity(dir)+'/'+identity(file))
  const spaces=[{id:'W',sessionIds:[sessionId]}]
  const host={companyResources:{version:1,roleDevice:()=>device},workspaceRegistry:{list:()=>spaces,archivedSessionIds:[]}}
  return {...fixtureData,dir,device,sessionId,host,spaces,roster,write,read:()=>readSessions(root,host)}
}

test('only show ready pinned local slots in their current workspace, without mutating state',t=>{
  const {root,dir,read,spaces,host,sessionId,save}=rosterFixture(t)
  const contents=()=>readdirSync(dir).map(name=>[name,sha(readFileSync(join(dir,name)))])
  const before=contents()
  assert.deepEqual(readSessions(root),empty)
  const [found]=read().positions
  assert.deepEqual(found,{id:found.id,label:'Dev',primary:{...local,sessionId},tasks:[]})
  assert.deepEqual(contents(),before)
  host.workspaceRegistry.archivedSessionIds.push(sessionId)
  assert.deepEqual(read(),empty)
  host.workspaceRegistry.archivedSessionIds=[]
  spaces.push({id:'other',sessionIds:[sessionId]})
  assert.deepEqual(read(),empty)
  spaces.pop()
  spaces[0].id='moved'
  assert.deepEqual(read(),empty)
  save(snapshot)
  assert.deepEqual(read(),snapshot)
})

test('reject incomplete or conflicting registrations and never substitute an inferred title',t=>{
  assert.deepEqual(rosterFixture(t,0).read(),empty)
  const {dir,roster,read,write}=rosterFixture(t)
  write('roster.json',{...roster,deviceId:'other'})
  assert.throws(read)
  write('roster.json',{...roster,release:'3'.repeat(64)})
  assert.throws(read)
  write('roster.json',{...roster,bindings:[{...roster.bindings[0],sessionId:'other'}]})
  assert.throws(read)
  write('roster.json',{...roster,bindings:[...roster.bindings,...roster.bindings]})
  assert.throws(read)
  write('roster.json',roster)
  write('slots.sqlite-journal','')
  assert.throws(read)
  rmSync(join(dir,'slots.sqlite-journal'))
  write('slots.pin','forged')
  assert.throws(read)
})

test('validate published enrollment, folder receipts and carried release digests',t=>{
  const {dir,device,roster,read,write}=rosterFixture(t)
  const hash=name=>sha(readFileSync(join(dir,name)))
  const project='P',role='Dev'
  write('enroll.json',{schema:1,release:device.release,deviceId:device.deviceId,positions:[{project,role}]})
  const token=sha(identity(dir)+':'+hash('enroll.json'))
  write('roster.json',{...roster,enrollment:token})
  assert.throws(read)
  const relative=join('workspaces',sha(JSON.stringify([project,role])))
  mkdirSync(join(dir,relative),{recursive:true,mode:0o700})
  write(relative+'.json',{token,workspaceId:'W',folder:identity(join(dir,relative))})
  write('workspaces/published-'+token,hash('roster.json'))
  assert.equal(read().positions.length,1)
  device.carry={release:device.release,roster:hash('roster.json'),slots:hash('slots.sqlite')}
  device.release='3'.repeat(64)
  device.canCreate=false
  assert.equal(read().positions.length,1)
  device.carry.slots='4'.repeat(64)
  assert.throws(read)
  device.carry.slots=hash('slots.sqlite')
  write(relative+'.json',{token,workspaceId:'other',folder:identity(join(dir,relative))})
  assert.throws(read)
})

const jsonHeaders={'content-type':'application/json; charset=utf-8','x-dsh-position':'memory'}
function post(route,doc,options={},peer=owner) {
  const body=typeof doc === 'string' ? doc : JSON.stringify(doc)
  return get(route,peer,{method:'POST',headers:jsonHeaders,async *[Symbol.asyncIterator](){yield Buffer.from(body)},...options})
}

test('memory requires an active role, same-origin, owner and explicit JSON intent',async t=>{
  const {root,save}=fixture(t)
  save(snapshot)
  const route=memoryRoute({admit:async()=>({peer:owner})},()=>readSessions(root),root)
  assert.deepEqual([route.kind,route.auth,route.path],['exact','required','/plugins/dsh-position/memory'])
  const id='P',doc={id,text:'note',revision:0}
  assert.equal((await get(route)).status,405)
  assert.equal((await post(route,doc,{}, {principal:{kind:'guest'}})).status,403)
  assert.equal((await post(route,doc,{headers:{...jsonHeaders,'sec-fetch-site':'cross-site'}})).status,403)
  assert.equal((await post(route,doc,{headers:{...jsonHeaders,origin:'https://other',host:'host'}})).status,403)
  assert.equal((await post(route,doc,{headers:{...jsonHeaders,'x-dsh-position':''}})).status,403)
  assert.equal((await post(route,doc,{headers:{...jsonHeaders,'content-type':'text/plain'}})).status,415)
  assert.equal((await post(route,doc,{headers:{...jsonHeaders,'content-length':'70000'}})).status,413)
  assert.equal((await post(route,'a'.repeat(70000))).status,413)
  const signal={aborted:false}
  assert.equal((await post(route,doc,{async *[Symbol.asyncIterator](){
    yield Buffer.from(JSON.stringify(doc))
    signal.aborted=true
  }},{...owner,signal})).status,403)
  for(const input of ['{',{},null,{id,text:''},{id,revision:0},{...doc,revision:-1},{...doc,revision:'0'},
    {...doc,text:'a'.repeat(4001)},{...doc,text:'a\0b'},{...doc,role:'other'}]) {
    assert.equal((await post(route,input)).status,400)
  }
  assert.equal((await post(route,{id:'other'})).status,404)
  assert.equal((await post(route,{...doc,id:'other'})).status,404)
  assert.deepEqual(JSON.parse((await post(route,{id},{},null)).body),{id,revision:0,text:''})
  assert.deepEqual(readdirSync(join(root,'state','dsh-position')),['sessions.json'])
})

test('memory stays on the role after migration, isolated by home and versioned on clear',async t=>{
  const {root,save}=fixture(t)
  save(snapshot)
  const route=memoryRoute(null,()=>readSessions(root),root)
  const second=fixture(t)
  second.save(snapshot)
  const id='P',text='<b>记录</b>\n'+ '中'.repeat(3980)
  const doc={id,revision:0,text}
  const result=await post(route,doc,{headers:{...jsonHeaders,origin:'https://host',host:'host','sec-fetch-site':'same-origin'}})
  assert.equal(result.status,200)
  assert.deepEqual(JSON.parse(result.body),{id,revision:1,text})
  assert.equal((await post(route,doc)).status,409)
  const file=join(root,'state','dsh-position','memory.sqlite')
  if (process.platform!=='win32') assert.equal(lstatSync(file).mode & 0o777,0o600)
  save({...snapshot,positions:[{...entry,primary:remote,tasks:[]},{id:'Q',label:'Dev',primary:local,tasks:[]}]})
  const reopen=memoryRoute(null,()=>readSessions(root),root)
  assert.deepEqual(JSON.parse((await post(reopen,{id})).body),{id,revision:1,text})
  assert.deepEqual(JSON.parse((await post(reopen,{id:'Q'})).body),{id:'Q',revision:0,text:''})
  assert.deepEqual(JSON.parse((await post(memoryRoute(null,()=>readSessions(second.root),second.root),{id})).body),
    {id,revision:0,text:''})
  assert.deepEqual(JSON.parse((await post(reopen,{id,revision:1,text:''})).body),{id,revision:2,text:''})
  save(empty)
  assert.equal((await post(route,{id})).status,404)
  assert.equal((await post(route,{id,revision:2,text:'edited'})).status,404)
})

test('an auto-enrolled role can save when no private position directory exists yet',async t=>{
  const {root,read}=rosterFixture(t)
  const dir=join(root,'state','dsh-position')
  rmSync(dir,{recursive:true})
  const id=read().positions[0].id
  const route=memoryRoute(null,read,root)
  assert.equal((await post(route,{id,revision:3,text:'old'})).status,409)
  assert.deepEqual(JSON.parse((await post(route,{id,revision:0,text:'start'})).body),{id,revision:1,text:'start'})
  if(process.platform!=='win32') {
    chmodSync(join(dir,'memory.sqlite'),0o644)
    assert.equal((await post(route,{id})).status,503)
  }
})

test('only use validated task supplements from the active positionTasks v1 service',async t=>{
  const {root,save}=fixture(t)
  save(snapshot)
  const injected = new Map(), routes = new Map()
  registerSessions({inject:(deps,run)=>injected.set(deps.join(','),run)},root)
  injected.get('webServer,connection,connection.authentication')({
    effect:run=>run(),connection:{},webServer:{register:route=>routes.set(route.path,route)}
  })
  const route=routes.get('/plugins/dsh-position/sessions')
  const read=async()=>JSON.parse((await get(route)).body)
  assert.deepEqual(await read(),snapshot)
  const extra={id:'extra',primary:{...local,sessionId:'child'}}
  const tasks={version:2,navigation:async view=>{
    view.positions[0].tasks.push({...extra,private:'not for navigation'})
    return view
  }}
  const unload=injected.get('positionTasks')({positionTasks:tasks})
  assert.deepEqual(await read(),snapshot)
  tasks.version=1
  assert.deepEqual(await read(),{schema:1,positions:[{...entry,tasks:[task,extra]}]})
  for (const mutate of [
    seat=>{seat.id='forged'},seat=>{seat.label='forged'},seat=>{seat.primary.sessionId='forged'},
    seat=>{seat.tasks=[]},seat=>seat.tasks.push({id:'bad',primary:remote}),
    seat=>seat.tasks.push({...extra,primary:{...remote,instance:null}}),
    ()=>{throw Error('private')}
  ]) {
    tasks.navigation=view=>{mutate(view.positions[0]);return view}
    assert.deepEqual(await read(),snapshot)
  }
  tasks.navigation=async view=>{view.positions[0].tasks.push(extra);unload();return view}
  assert.deepEqual(await read(),snapshot)
  assert.deepEqual(await read(),snapshot)
})

test('only repeated ready role labels include the project',t=>{
  const {dir,device,roster,spaces,read,write}=rosterFixture(t)
  const db=new DatabaseSync(join(dir,'slots.sqlite'))
  try {
    const insert=db.prepare('INSERT INTO slots VALUES(?,?,?)')
    for(const [project,role,workspaceId] of [['Q','Dev','W2'],['R','Dev','W3'],['P','Lead','W4']]) {
      const sessionId='session-'+workspaceId
      roster.bindings.push({project,role,workspaceId,allowCreate:true})
      insert.run(sha(JSON.stringify([device.deviceId,project,role,workspaceId])),sessionId,1)
      spaces.push({id:workspaceId,sessionIds:[sessionId]})
    }
  } finally { db.close() }
  write('roster.json',roster)
  assert.deepEqual(read().positions.map(row=>row.label),['P · Dev','Q · Dev','R · Dev','Lead'])
})

test('distinguish an unlinked company task source from an explicitly empty task list',async t=>{
  const {read,save}=rosterFixture(t)
  const route=provider=>sessionRoute(null,read,()=>provider)
  const fetch=async provider=>JSON.parse((await get(route(provider))).body)
  assert.equal((await fetch()).tasksLinked,false)
  assert.equal((await fetch({version:1,navigation:view=>view})).tasksLinked,false)
  const linked=await fetch({version:1,navigation:view=>{
    assert.deepEqual(Object.keys(view),['schema','positions'])
    view.positions[0].tasks.push(task)
    return view
  }})
  assert.deepEqual(linked.positions[0].tasks,[task])
  assert.equal('tasksLinked' in linked,false)
  const configured={schema:1,positions:[{...entry,tasks:[]}]}
  save(configured)
  assert.deepEqual(await fetch(),configured)
  save({...configured,tasksLinked:false})
  assert.deepEqual(await fetch(),{...configured,tasksLinked:false})
})

test('an offline device can browse a local replica without a route, never a new binding',async t=>{
  const {root,save}=fixture(t)
  save(snapshot)
  const write=memoryRoute(null,()=>readSessions(root),root)
  assert.equal((await post(write,{id:'P',revision:0,text:'offline handover'})).status,200)
  const noHost=()=>{throw Error('remote unavailable')}
  const read=memoryRoute(null,noHost,root)
  const list=sessionRoute(null,noHost,()=>null,root)
  const response=await get(list)
  assert.equal(response.status,200)
  assert.deepEqual(JSON.parse(response.body),{schema:1,positions:[],cached:[{id:'P',label:'Dev'}],unavailable:true})
  const request={id:'P',cached:true}
  assert.equal((await post(read,request,{}, {principal:{kind:'guest'}})).status,403)
  assert.equal((await post(read,{...request,revision:1,text:'overwrite'})).status,400)
  assert.equal((await post(read,{...request,id:'absent'})).status,404)
  assert.deepEqual(JSON.parse((await post(read,request)).body),{id:'P',revision:1,text:'offline handover'})
  assert.deepEqual(JSON.parse((await get(sessionRoute(null,()=>snapshot,()=>null,root))).body),snapshot)
  assert.equal((await post(write,{id:'P',revision:1,text:''})).status,200)
  assert.deepEqual(JSON.parse((await get(sessionRoute(null,()=>empty,()=>null,root))).body),empty)
  assert.equal((await post(read,request)).status,404)
})

test('the offline directory accepts the same 1024 notes as the sync channel',async t=>{
  const {root,save}=fixture(t)
  save(snapshot)
  const write=memoryRoute(null,()=>readSessions(root),root)
  assert.equal((await post(write,{id:'P',revision:0,text:'first'})).status,200)
  const db=new DatabaseSync(join(root,'state/dsh-position/memory.sqlite'))
  try {
    db.exec('BEGIN')
    const add=db.prepare('INSERT INTO notes VALUES(?,1,?)')
    const label=db.prepare('INSERT INTO position_labels VALUES(?,?)')
    for(let i=1;i<1024;i++){
      add.run(String(i),'private text')
      label.run(String(i),'Position '+i)
    }
    db.exec('COMMIT')
  } finally {db.close()}
  const response=await get(sessionRoute(null,()=>empty,()=>null,root))
  assert.equal(JSON.parse(response.body).cached?.length,1024)
  assert.ok(!response.body.includes('private text'))
})

test('explicit history alone does not signal a connected dynamic task source',async t=>{
  const {root,save}=fixture(t)
  const history={...task,status:'done'}
  const first={...entry,tasks:[history]}
  const second={id:'Q',label:'QA',primary:{...local,sessionId:'qa'},tasks:[]}
  const configured={schema:1,positions:[first,second],tasksLinked:false}
  save(configured)
  const read=()=>readSessions(root)
  const fetch=async navigation=>{
    const provider={version:1,navigation}
    return JSON.parse((await get(sessionRoute(null,read,()=>provider))).body)
  }
  assert.deepEqual(await fetch(view=>view),configured)
  assert.deepEqual(await fetch(async view=>view),configured)
  const extra={id:'new',primary:{...local,sessionId:'child'}}
  const linked=await fetch(async view=>{
    view.positions[1].tasks.push(extra)
    return view
  })
  assert.deepEqual(linked,{schema:1,positions:[first,{...second,tasks:[extra]}]})
  assert.deepEqual(await fetch(view=>view),configured)
})
