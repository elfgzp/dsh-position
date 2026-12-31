import {mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {stateRoot, check, present, identity} from './files.js'

// Only owner-authored plain text. No prompt, session, command or task hooks.
const validText = text => typeof text === 'string' && !/[\u0000\p{Cs}]/u.test(text) && [...text].length <= 4000
const revision = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER
const ok = (id,revision,text) => ({status:200,data:{id,revision,text}})

// This directory is local and owner-only. A note without a route grants no
// right to open a session or write to a position. Never include note text.
export function localNotes(root) {
  const dir=join(stateRoot(root),'dsh-position'), file=join(dir,'memory.sqlite')
  if(!present(file))return []
  identity(dir,true)
  identity(file,false,Number.MAX_SAFE_INTEGER)
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=250')
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='position_labels'").get())return []
    const rows=db.prepare("SELECT id,label FROM position_labels JOIN notes USING(id) WHERE text<>'' ORDER BY label,id LIMIT 1025").all()
    check(rows.length<=1024)
    return rows.map(({id,label})=>{
      check([id,label].every(v=>typeof v==='string' && v.length && v.trim()===v &&
        !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(v)) && id.length<=256 && label.length<=512)
      return {id,label}
    })
  } finally {db.close()}
}

function memory(root,{id,text,revision:expected},label) {
  const state = stateRoot(root)
  const dir = join(state,'dsh-position')
  const file = join(dir,'memory.sqlite')
  const save = text !== undefined
  if (!present(file)) {
    if (!save) return ok(id,0,'')
    if (expected !== 0) return {status:409}
    check(realpathSync(state) === state)
    if (!present(dir)) mkdirSync(dir,{mode:0o700})
    identity(dir,true)
    writeFileSync(file,'',{mode:0o600,flag:'wx'})
  }
  identity(dir,true)
  identity(file,false,Number.MAX_SAFE_INTEGER)
  const db = new DatabaseSync(file,{readOnly:!save})
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250')
    if (save) {
      // The write lock spans the revision check and update across host processes.
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS notes (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL, text TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS position_labels (
          id TEXT PRIMARY KEY, label TEXT NOT NULL
        ) STRICT`)
    }
    const current = db.prepare('SELECT revision,text FROM notes WHERE id=?').get(id) ?? {revision:0,text:''}
    check(revision(current.revision) && validText(current.text))
    if (!save) return ok(id,current.revision,current.text)
    if (expected !== current.revision) return {status:409}
    db.prepare('INSERT OR REPLACE INTO notes(id,revision,text) VALUES (?,?,?)').run(id,expected+1,text)
    db.prepare('INSERT OR REPLACE INTO position_labels(id,label) VALUES (?,?)').run(id,label)
    db.exec('COMMIT')
    return ok(id,expected+1,text)
  } finally { db.close() }
}

export async function memoryResponse(request,authorized,readView,root) {
  const headers = request.headers || {}
  if (headers['x-dsh-position'] !== 'memory') return {status:403}
  if (String(headers['content-type']).split(';')[0].trim().toLowerCase() !== 'application/json') return {status:415}
  const limit = 65536
  if (Number(headers['content-length']) > limit) return {status:413}
  const chunks = []
  let bytes = 0, input
  try {
    for await (const part of request) {
      bytes += Buffer.byteLength(part)
      if (bytes > limit) return {status:413}
      chunks.push(Buffer.from(part))
    }
    input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  } catch { return {status:400} }
  if (!authorized()) return {status:403}
  if (typeof input?.id !== 'string') return {status:400}
  const keys = Object.keys(input).length
  if(Object.hasOwn(input,'cached')){
    if(keys!==2 || input.cached!==true)return {status:400}
    if(!localNotes(root).some(n=>n.id===input.id))return {status:404}
    return memory(root,{id:input.id})
  }
  if (keys !== 1 && !(keys === 3 && revision(input.revision) && validText(input.text))) return {status:400}
  const position=readView().positions.find(p=>p.id===input.id)
  if(!position)return {status:404}
  return memory(root,input,position.label)
}
