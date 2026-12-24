/**
 * bridge.test.mjs — 导演台桥纯判据（v1 骨架）：跑在编译副本 .test-build/web/src/director-bridge.js 上。
 *
 * 假注入面必须在 import 之前钉好 —— director-bridge 在模块顶层就调 t()。
 * 跑法：先 tsc -p tsconfig.test.json，再 node --test tests/。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

// 假注入面：t/tf 恒等（回落中文原文，与 studio 字典缺项同口径）。
globalThis.window = {
  __NEO_EXT__: {
    t: (key) => key,
    tf: (key, ...args) => key.replace(/\{(\d+)\}/g, (whole, index) => {
      const value = args[Number(index)]
      return value === undefined || value === null ? whole : String(value)
    }),
  },
}
globalThis.location = { origin: 'https://studio.local' }

const bridge = await import('../.test-build/web/src/director-bridge.js')

test('BRIDGE 名单与 BRIDGE_MESSAGES 同源', () => {
  assert.deepEqual(Object.values(bridge.BRIDGE), bridge.BRIDGE_MESSAGES)
  assert.ok(bridge.BRIDGE_MESSAGES.includes('director:ready'))
  assert.ok(bridge.BRIDGE_MESSAGES.includes('director:export-screenshot'))
})

test('isDirectorStatusShape：installed 必须是真布尔', () => {
  assert.equal(bridge.isDirectorStatusShape({ installed: true }), true)
  assert.equal(bridge.isDirectorStatusShape({ installed: 'yes' }), false)
  assert.equal(bridge.isDirectorStatusShape(null), false)
  assert.equal(bridge.isDirectorStatusShape({}), false)
})

test('unwrapCallReply：ok:false 时抛 error 或 director_call_rejected', () => {
  assert.throws(() => bridge.unwrapCallReply({ ok: false, error: 'boom' }), /boom/)
  assert.throws(() => bridge.unwrapCallReply({}), /director_call_rejected/)
  assert.deepEqual(bridge.unwrapCallReply({ ok: true, data: { a: 1 } }), { a: 1 })
})

test('acceptBridgeMessage：只认本页 iframe 的同源消息', () => {
  const frame = { contentWindow: {} }
  assert.equal(bridge.acceptBridgeMessage({ origin: 'https://evil', source: frame.contentWindow, data: { type: 'director:ready' } }, frame), false)
  assert.equal(bridge.acceptBridgeMessage({ origin: 'https://studio.local', source: {}, data: { type: 'director:ready' } }, frame), false)
  assert.equal(bridge.acceptBridgeMessage({ origin: 'https://studio.local', source: frame.contentWindow, data: { type: 'director:ready' } }, frame), true)
})
