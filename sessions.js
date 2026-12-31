import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {stateRoot, check, present, identity} from './files.js'
import {localNotes,memoryResponse} from './memory.js'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual as same} from 'node:util'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const title = s => typeof s === 'string' && s.length > 0 && s.length <= 512 &&
  s.trim() === s && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s)
const valid = s => title(s) && s.length <= 256
function unique(seen,key) {
  check(!seen.has(key))
  seen.add(key)
}

// Keep only the fields consumed by session navigation. A matching title never
// establishes identity. Session ids are scoped to the device, not the workspace.
function navigation({schema,positions}) {
  check(schema === 1 && Array.isArray(positions) && positions.length <= 128)
  const devices = new Map(), sessions = new Set(), roles = new Set()
  function target({deviceId,workspaceId,sessionId,instance}) {
    check([deviceId,workspaceId,sessionId].every(valid))
    unique(sessions,JSON.stringify([deviceId,sessionId]))
    const route = {deviceId,workspaceId,sessionId}
    if (deviceId === 'local') {
      check(instance === undefined)
      return route
    }
    check(typeof instance === 'string' && /^[a-f0-9]{32}$/.test(instance))
    check(!devices.has(deviceId) || devices.get(deviceId) === instance)
    devices.set(deviceId,instance)
    return {...route,instance}
  }
  return {schema,positions:positions.map(({id,label,primary,tasks=[]})=>{
    check(valid(id) && title(label) && Array.isArray(tasks) && tasks.length <= 256)
    unique(roles,id)
    const seen = new Set()
    const children = tasks.map(({id,label,status,primary,others})=>{
      check(valid(id) && (label === undefined || valid(label)) && (status === undefined || valid(status)))
      unique(seen,id)
      const task = {id,primary:target(primary)}
      if (label !== undefined) task.label = label
      if (status !== undefined) task.status = status
      if (others !== undefined) {
        check(Array.isArray(others) && others.length <= 32)
        task.others = others.map(target)
      }
      return task
    })
    return {id,label,primary:target(primary),tasks:children}
  })}
}

// Same private file and inode pins as company-roles. Never initialize a
// directory or open the slots database for write, even during enrollment.
function read(path,max) {
  identity(path,false,max)
  return readFileSync(path)
}

function slots(dir,expected) {
  const path = join(dir,'slots.sqlite')
  function verify() {
    const key = identity(dir,true)+'/'+identity(path,false,4*1024*1024)
    check(read(join(dir,'slots.pin'),256).toString() === key)
    check(!['-wal','-shm','-journal'].some(suffix=>present(path+suffix)))
    const bytes = readFileSync(path)
    // Read-only SQLite can still make sidecars for checkpointed WAL files.
    check(bytes[18] === 1 && bytes[19] === 1 && (!expected || hash(bytes) === expected))
    return key
  }
  const key = verify()
  const db = new DatabaseSync(path,{readOnly:true})
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    check(db.prepare("SELECT type FROM sqlite_schema WHERE name='slots'").get()?.type === 'table')
    const rows = db.prepare('SELECT slot,session,ready FROM slots LIMIT 129').all()
    const result = new Map(), ids = new Set()
    check(rows.length <= 128)
    for (const row of rows) {
      check(digest(row.slot) && !result.has(row.slot) && valid(row.session) && [0,1].includes(row.ready))
      unique(ids,row.session)
      if (expected) check(row.ready === 1 && /^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.session))
      result.set(row.slot,row)
    }
    return result
  } finally {
    db.close()
    check(verify() === key)
  }
}

function published(dir,roster,bytes) {
  const base = join(dir,'workspaces')
  identity(base,true)
  const enrollment = read(join(dir,'enroll.json'))
  const token = hash(identity(dir,true)+':'+hash(enrollment))
  check(roster.enrollment === token && read(join(base,'published-'+token)).toString() === hash(bytes))
  const {deviceId,release,bindings} = roster
  const positions = bindings.map(({project,role})=>({project,role}))
  check(same(JSON.parse(enrollment),{schema:1,deviceId,release,positions}) && positions.length > 0)
  const seen = new Set()
  for (const binding of bindings) {
    const {project,role,workspaceId} = binding
    check(same(binding,{project,role,workspaceId,allowCreate:true}))
    unique(seen,workspaceId)
    const path = join(base,hash(JSON.stringify([project,role])))
    check(same(JSON.parse(read(path+'.json')),{token,workspaceId,folder:identity(path,true)}))
  }
}

function registered(dir,host) {
  const source = host?.companyResources
  const device = source?.version === 1 && source.roleDevice?.()
  const registry = host?.workspaceRegistry
  if (!device || !registry || !present(join(dir,'roster.json'))) return []
  identity(dir,true)
  const bytes = read(join(dir,'roster.json'))
  const roster = JSON.parse(bytes)
  const {schema,deviceId,release,bindings} = roster
  check(schema === 1 && valid(deviceId) && deviceId === device.deviceId && digest(device.release))
  check(Array.isArray(bindings) && bindings.length <= 128)
  const carry = device.carry
  if ('carry' in device) {
    check(device.canCreate === false && carry && Object.keys(carry).length === 3 &&
      digest(carry.slots) && digest(carry.release) && carry.roster === hash(bytes) &&
      release === carry.release && release !== device.release && Object.keys(roster).length === 5)
  } else check(release === device.release)
  if (carry || 'enrollment' in roster) published(dir,roster,bytes)
  const rows = slots(dir,carry?.slots)
  if (carry) check(rows.size === bindings.length)
  const spaces = registry.list(), archived = registry.archivedSessionIds
  check(Array.isArray(spaces) && Array.isArray(archived) && spaces.every(s=>Array.isArray(s?.sessionIds)))
  const seen = new Set(), positions = []
  for (const binding of bindings) {
    const {project,role,workspaceId,sessionId} = binding
    check([project,role,workspaceId].every(valid) && Object.keys(binding).every(key=>
      key === 'allowCreate' ? typeof binding[key] === 'boolean' :
        ['project','role','workspaceId','sessionId','title'].includes(key) && valid(binding[key])))
    const id = hash(JSON.stringify([project,role]))
    unique(seen,id)
    const row = rows.get(hash(JSON.stringify([deviceId,project,role,workspaceId])))
    if (carry) check(row)
    if (!row) continue
    check(sessionId === undefined || sessionId === row.session)
    if (!row.ready || archived.includes(row.session)) continue
    const targets = spaces.filter(s=>s.id === workspaceId)
    const members = spaces.filter(s=>s.sessionIds.includes(row.session))
    if (targets.length !== 1 || members.length !== 1 || members[0] !== targets[0] ||
        targets[0].sessionIds.filter(s=>s === row.session).length !== 1) continue
    positions.push({id,project,role,primary:{deviceId:'local',workspaceId,sessionId:row.session}})
  }
  const counts = new Map()
  for (const {role} of positions) counts.set(role,(counts.get(role) ?? 0)+1)
  return positions.map(({id,project,role,primary})=>({
    id,label:counts.get(role) > 1 ? project+' · '+role : role,primary,tasks:[]
  }))
}

export function readSessions(root, host) {
  const state = stateRoot(root)
  const config = join(state,'dsh-position','sessions.json')
  if (present(config)) {
    identity(join(state,'dsh-position'),true)
    const data=JSON.parse(read(config,1024*1024))
    const view=navigation(data)
    if(data.tasksLinked===false)view.tasksLinked=false
    return view
  }
  const view = navigation({schema:1,positions:registered(join(state,'company-roles'),host)})
  if (view.positions.length) view.tasksLinked = false
  return view
}

function sameOrigin(headers={}) {
  const site = headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
  if (headers.origin === undefined) return true
  return typeof headers.host === 'string' && ['https://','http://'].some(p=>headers.origin === p+headers.host)
}

function ownerRoute(connection,path,verb,run) {
  return {
    kind:'exact', path, auth:'required',
    async handler(request,response,peer) {
      response.setHeader('Cache-Control','no-store')
      response.setHeader('Content-Type','application/json; charset=utf-8')
      response.setHeader('X-Content-Type-Options','nosniff')
      const finish = (status,body='') => {
        response.statusCode = status
        response.end(body)
      }
      const {method,url,headers} = request
      if (method !== verb) return finish(405)
      if (!sameOrigin(headers) || request.aborted) return finish(403)
      if (peer == null && connection?.admit) {
        try {
          const result = await connection.admit({method,url,headers})
          if (!result?.rejection) peer = result?.peer
        } catch { return finish(403) }
      }
      const authorized = ()=>peer?.principal?.kind === 'owner' && !peer.signal?.aborted && !request.aborted
      if (!authorized()) return finish(403)
      try {
        const {status,data} = await run(request,authorized)
        return authorized() ? finish(status,JSON.stringify(data)) : finish(403)
      } catch { return finish(503) }
    }
  }
}

// A task provider can append navigation rows, never replace a seat or an
// explicit binding. Reject the entire supplement if ownership is ambiguous.
async function withTasks(readView,provider) {
  const view = readView()
  const source = provider()
  if (source?.version !== 1 || typeof source.navigation !== 'function') return view
  let result
  try { result = source.navigation(structuredClone({schema:view.schema,positions:view.positions})) }
  catch { return view }
  if (result?.then) {
    try { result = await result } catch { return readView() }
    const latest = readView()
    if (!same(latest,view)) return latest
  }
  if (provider() !== source) return view
  try {
    const next = navigation(result)
    check(next.positions.length === view.positions.length)
    let addedTasks = false
    for (const [i,prior] of view.positions.entries()) {
      const seat = next.positions[i]
      check(seat.id === prior.id && seat.label === prior.label && same(seat.primary,prior.primary))
      check(prior.tasks.every(task=>seat.tasks.some(row=>same(task,row))))
      // Validated supplements are append-only. Existing history is not a live link.
      if (seat.tasks.length > prior.tasks.length) addedTasks = true
    }
    if (view.tasksLinked === false && !addedTasks) return view
    return next
  } catch { return view }
}

export function sessionRoute(connection,readView,provider=()=>undefined,root=null) {
  return ownerRoute(connection,'/plugins/dsh-position/sessions','GET',
    async ()=>{
      let cached=[],data
      if(root!==null)try{cached=localNotes(root)}catch{/* keep the active directory available */}
      try {data=await withTasks(readView,provider)}
      catch(error) {
        if(!cached.length)throw error
        data={schema:1,positions:[],unavailable:true}
      }
      const linked=new Set(data.positions.map(p=>p.id))
      cached=cached.filter(row=>!linked.has(row.id))
      return {status:200,data:cached.length ? {...data,cached} : data}
    })
}

export function memoryRoute(connection,readView,root) {
  return ownerRoute(connection,'/plugins/dsh-position/memory','POST',
    (request,authorized)=>memoryResponse(request,authorized,readView,root))
}

export function registerSessions(ctx,root=process.env.DSH_HOME || join(homedir(),'.dsh')) {
  let host, tasks
  ctx.inject(['positionTasks'],child=>{
    const current = tasks = child.positionTasks
    return ()=>{ if (tasks === current) tasks = undefined }
  })
  ctx.inject(['companyResources','workspaceRegistry'],child=>{
    const current = host = {companyResources:child.companyResources,workspaceRegistry:child.workspaceRegistry}
    return ()=>{ if (host === current) host = undefined }
  })
  ctx.inject(['webServer','connection','connection.authentication'],child=>{
    const read = ()=>readSessions(root,host)
    for (const route of [sessionRoute(child.connection,read,()=>tasks,root),memoryRoute(child.connection,read,root)]) {
      child.effect(()=>child.webServer.register(route),route.path)
    }
  })
}
