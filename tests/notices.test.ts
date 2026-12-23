import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day, actionNames, type Action } from '../src/domain/deals'
import { plan, inboxLink, messages } from '../src/domain/notices'

const at = Date.UTC(2026, 11, 15)
const now = new Date(at)
const time = { scheduled: new Date(at + 2 * day), publishedAt: now, updatedAt: now, openedAt: now }
test('every step has a recipient, no duplicate alerts, the correct role opens the matching order', () => {
  for (const event of Object.keys(actionNames) as Action[]) {
    const deliveries = plan(time, event, 'brand')
    assert(deliveries.length > 0, event)
    assert.equal(new Set(deliveries.map((n) => n.role + n.kind)).size, deliveries.length)
    for (const item of deliveries) {
      assert(messages[item.kind])
      assert(+item.availableAt >= at)
    }
  }
  assert.equal(inboxLink('brand', 'XS-S1'), '/deals?order=XS-S1#orders')
  assert.equal(inboxLink('creator', 'XS-S1'), '/creator?order=XS-S1')
  assert.equal(inboxLink('operator', 'XS-S1'), '/admin/deals?order=XS-S1')
})
test('reminders respect UTC cutoffs, first approval, report and late handoff times', () => {
  const due = (action: Action, data = time) =>
    plan(data, action, 'brand').map((n) => [n.role, n.kind, (+n.availableAt - at) / day])
  assert.deepEqual(due('place'), [
    ['creator', 'invite', 0],
    ['creator', 'lastCall', 2.75],
  ])
  assert.equal(due('place', { ...time, updatedAt: new Date(at + 2.75 * day) }).length, 1)
  assert.deepEqual(due('approve'), [
    ['creator', 'approved', 0],
    ['creator', 'publishDue', 2],
    ['operator', 'late', 3],
  ])
  assert.deepEqual(due('publish'), [
    ['brand', 'published', 0],
    ['brand', 'firstDue', 1],
    ['operator', 'stalled', 3],
  ])
  assert.deepEqual(due('first', { ...time, updatedAt: new Date(at + day) }), [
    ['creator', 'first', 1],
    ['creator', 'reportDue', 7],
    ['operator', 'stalled', 9],
  ])
  assert.equal(due('first', { ...time, updatedAt: new Date(at + 9 * day) })[1][2], 9)
})
test('dispute reply and escalation target counterpart and operator without judging the outcome', () => {
  const notices = plan(time, 'open', 'creator')
  assert.deepEqual(
    notices.map((n) => [n.role, n.kind, (+n.availableAt - at) / day]),
    [
      ['brand', 'disputed', 0],
      ['brand', 'replyDue', 1],
      ['operator', 'investigate', 0],
      ['operator', 'noReply', 2],
    ],
  )
  assert.equal(plan(time, 'open', 'brand')[0].role, 'creator')
  assert.deepEqual(
    plan(time, 'resolve', 'operator').map((n) => n.role),
    ['brand', 'creator'],
  )
})
