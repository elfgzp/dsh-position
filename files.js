import {lstatSync,realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'

export function stateRoot(root = process.env.DSH_HOME || join(homedir(),'.dsh')) {
  return join(realpathSync(root),'state')
}
export const present = path => !!lstatSync(path,{throwIfNoEntry:false})
export function check(ok) {
  if (!ok) throw Error('Session directory unavailable')
}
export function identity(path,folder=false,max=65536) {
  const s = lstatSync(path,{bigint:true})
  check(realpathSync(path) === path && (!process.getuid || s.uid === BigInt(process.getuid())))
  check(folder ? s.isDirectory() : s.isFile() && s.nlink === 1n && s.size <= max)
  if (process.platform !== 'win32') check((s.mode & 0o7777n) === (folder ? 0o700n : 0o600n))
  return [s.dev,s.ino,s.birthtimeNs].join('/')
}
