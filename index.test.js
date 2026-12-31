import test from 'node:test'
import assert from 'node:assert/strict'
import { positions } from './index.js'

test('resolve only a unique, freshly verified company nomination', async () => {
  const item = {id:'a', version:1, project:'P', role:'Dev', deviceId:'D', workspaceId:'W', sessionId:'S'}
  let valid = true, rows = [item]
  const directory = positions({version:1, candidates:()=>rows, verify:async x=>valid && x.id==='a'})
  assert.deepEqual(await directory.resolve('P','Dev'),item)
  assert.equal(await directory.resolve('Q','Dev'),null)
  valid = false
  assert.equal(await directory.resolve('P','Dev'),null)
  valid = true
  rows = [item,item]
  assert.equal(await directory.resolve('P','Dev'),null)
})

test('execution assignment is independent of a review nomination',()=>{
  const api=positions()
  assert.equal(api.assignment({project:'P',reviewRole:'Lead'}),null)
  assert.deepEqual(api.assignment({project:'P',role:'Dev',owner:'A',reviewRole:'Lead'}),['P','Dev','A'])
})
