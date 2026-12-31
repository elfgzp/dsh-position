import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {registerSessions} from './sessions.js'

export function directory(data) {
  if (data?.schema !== 1 || !Array.isArray(data.positions)) throw Error('Invalid directory')
  const seen = new Set()
  return data.positions.map(({role,scope,host,kind})=>{
    if (seen.has(role) || ![role,scope,host,kind].every(x=>typeof x === 'string' && x.trim() && x.trim() === x))
      throw Error('Invalid or duplicate position')
    seen.add(role)
    return {role,scope,host,kind}
  })
}

export function readDirectory(root = process.env.DSH_HOME || join(homedir(),'.dsh')) {
  try {
    return directory(JSON.parse(readFileSync(join(root,'state','dsh-position','positions.json'),'utf8')))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

export const name = 'dsh-position'
export const inject = []
export const provide = 'positions'

export function positions(roles, read = () => roles) {
  if (roles && roles.version !== 1) throw Error('Expected companyRoles v1')
  return Object.freeze({
    version: 1,
    directory: () => readDirectory(),
    assignment({project,role,owner}) {
      const valid = x => typeof x === 'string' && x.trim() && x.trim() === x
      if (!valid(project) || !valid(role)) return null
      return [project,role,valid(owner) ? owner : null]
    },
    async resolve(project, role) {
      const source = read()
      if (source?.version !== 1) return null
      const matches = source.candidates().filter(x => x.project === project && x.role === role)
      if (matches.length !== 1) return null
      const item = structuredClone(matches[0])
      const keys = ['project','role','sessionId','workspaceId','deviceId','id']
      if (!keys.every(k => typeof item[k] === 'string' && item[k].trim()) ||
          !Number.isSafeInteger(item.version) || item.version < 1) return null
      return await source.verify(item) === true && source === read() ? item : null
    }
  })
}

export function apply(ctx) {
  registerSessions(ctx)
  const count = readDirectory().length
  console.info(`[dsh-position] loaded ${count} positions`)
  let current
  const api = positions(null, () => current)
  ctx.inject(['companyRoles'], child => {
    const source = current = child.companyRoles
    return () => { if (current === source) current = undefined }
  })
  ctx.effect(() => ctx.reflect.provide(provide, api))
}
