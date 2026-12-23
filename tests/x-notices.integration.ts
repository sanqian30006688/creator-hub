import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isolated, rightsUntil } from './isolated'
import { register, withdraw } from '../src/server/creators'
import { changeOrder } from '../src/server/orders'
import { digest } from '../src/server/http'
import {
  adminChange,
  creatorInvitation,
  administer,
  orderSubscription,
  xOverview,
  queueChanges,
  xStatus,
} from '../src/server/x-notices'
import { deliverNext, type XChannel } from '../src/server/x-delivery'
import { rotateCode } from '../src/server/access'
import { meterChat } from '../src/server/budget'

const client = await isolated('direct')
process.env.X_NOTIFY_HANDLE = '@Personal_Owner'
const operate = (v: object) => administer(adminChange.parse(v))
async function setup() {
  const c = await register({
    source: 'DIRECT',
    name: 'private actor',
    reference: randomUUID(),
    rightsUntil,
    approved: true,
    allowModel: false,
    lang: 'zh',
    style: '实操教程',
    niche: 'AI_CODING',
    publicPriceUsd: 300,
  })
  const cookie = randomUUID()
  const campaign = await client.campaignOrder.create({
    data: {
      orderNo: 'XS-' + randomUUID().slice(0, 8),
      idempotencyKey: randomUUID(),
      requestHash: 'qa',
      brandName: 'private customer',
      productSummary: 'private product',
      contactEmail: 'secret@example.invalid',
      contactTwitter: '@untrusted',
      targetBudgetUsd: 500,
      memberId: 'member',
      access: {
        create: {
          codeHash: randomUUID(),
          grants: { create: { sessionHash: digest(cookie), expiresAt: new Date(Date.now() + 60000) } },
        },
      },
      items: { create: { creatorId: c.id, selectionSnapshot: { publicId: c.publicId } } },
    },
    include: { items: true },
  })
  const invite = await operate({ action: 'invite', handle: '@subscribed', creatorId: c.id })
  assert('phrase' in invite)
  const confirm = {
    action: 'confirm',
    id: invite.binding.id,
    phrase: invite.phrase,
    handle: '@subscribed',
  }
  return { c, campaign, invite, cookie, confirm }
}
test('Personal X owner: separate grant, consumed code, role-specific updates, revocation and rotation', async () => {
  const { c, campaign: o, invite, cookie, confirm } = await setup()
  const code = invite.phrase.split(' ').at(-1)!
  const view = await creatorInvitation(invite.binding.id, code)
  assert.deepEqual(Object.keys(view).sort(), ['automatic', 'owner', 'phrase'])
  assert.equal(view.phrase, invite.phrase)
  await assert.rejects(creatorInvitation(invite.binding.id, 'A'.repeat(23)))
  const data = await client.xSubscription.findUniqueOrThrow({ where: { id: invite.binding.id } })
  assert(!JSON.stringify(data).includes('subscribed'))
  assert(!JSON.stringify(data).includes(invite.phrase))
  const start = { action: 'start', handle: 'buyer' } as const
  await assert.rejects(orderSubscription(cookie, 'other', o.orderNo, start))
  await assert.rejects(orderSubscription('other', 'member', o.orderNo, start))
  const brand = await orderSubscription(cookie, 'member', o.orderNo, start)
  assert('phrase' in brand && brand.binding)
  await changeOrder(o.id, undefined, { action: 'claim', expectedVersion: 1 })
  assert.equal(await client.xNotice.count(), 0)
  await operate(confirm)
  await assert.rejects(creatorInvitation(invite.binding.id, code))
  await operate({ action: 'confirm', handle: 'buyer', phrase: brand.phrase, id: brand.binding.id })
  await assert.rejects(operate(confirm))
  await assert.rejects(orderSubscription(cookie, 'member', o.orderNo, start))
  const item = o.items[0]
  await changeOrder(o.id, item.id, {
    action: 'contact',
    expectedVersion: 1,
    outreach: { kind: 'SENT', channel: 'EMAIL' },
  })
  const { notices } = await xOverview()
  assert.equal(notices.length, 1)
  assert.equal(notices[0].handle, 'subscribed')
  assert.match(notices[0].text, /合作邀请/)
  assert.doesNotMatch(notices[0].text, /private|untrusted|secret|300|500/)
  await changeOrder(o.id, item.id, { action: 'confirm', expectedVersion: 2, amount: 320, form: 'POST' })
  await queueChanges(client, o.id, 4, 'confirm', item.id)
  assert.equal(await client.xNotice.count(), 3)
  await withdraw(c.id, 1)
  assert.deepEqual(
    (await xOverview()).notices.map((n) => n.handle),
    ['buyer'],
  )
  await rotateCode(o.id, 4)
  assert.equal(await client.xNotice.count(), 0)
  assert.equal(await client.xSubscription.count(), 0)
})
test('No verification after expiry or reissue, no implicit opt-in by enabling Chat', async () => {
  const { c, invite, confirm } = await setup()
  await client.xSubscription.update({
    where: { id: invite.binding.id },
    data: { expiresAt: new Date(0) },
  })
  await assert.rejects(operate(confirm))
  await operate({ action: 'invite', handle: 'other', creatorId: c.id })
  await assert.rejects(operate(confirm))
  await withdraw(c.id, 1)
  assert(!xStatus().automatic)
  await assert.rejects(
    meterChat(50, async () => {
      throw Error('unexpected network')
    }),
    { code: 'SOURCE_NOT_ALLOWED' },
  )
})
test('Automatic mode needs separate consent, verified sender, fresh stop check and single claim', async () => {
  Object.assign(process.env, {
    ENABLE_X_CHAT: 'true',
    X_CHAT_APPROVAL_REFERENCE: 'offline-only',
    X_CHAT_DAILY_CAP_MICROS: '10000',
  })
  assert(xStatus().automatic)
  await meterChat(10000, async () => ({ value: 'ok', cost: 10000 }))
  await assert.rejects(
    meterChat(1, async () => ({ value: 'bad', cost: 1 })),
    { code: 'BUDGET_PAUSED' },
  )
  const { c, campaign: o, invite, confirm } = await setup()
  assert.match(invite.phrase, /自动私信/)
  let messages = [invite.phrase]
  let sent = 0
  const channel: XChannel = {
    async inspect(peer) {
      assert.equal(peer.handle, 'subscribed')
      return { uid: '88', messages }
    },
    async send(uid, text, check) {
      await check()
      assert.equal(uid, '88')
      assert.match(text, /退订/)
      sent++
    },
  }
  assert.equal(await deliverNext(channel), 'idle')
  await operate(confirm)
  assert.equal((await xOverview()).bindings[0].active, false)
  assert.equal(await deliverNext(channel), 'verified')
  await queueChanges(client, o.id, 2, 'contact', o.items[0].id)
  await Promise.all([deliverNext(channel), deliverNext(channel)])
  assert.equal(sent, 1)
  await queueChanges(client, o.id, 3, 'confirm', o.items[0].id)
  assert.equal(
    await deliverNext({
      ...channel,
      send: async () => {
        throw Error('timeout')
      },
    }),
    'review',
  )
  assert.equal(await deliverNext(channel), 'idle')
  await queueChanges(client, o.id, 4, 'schedule', o.items[0].id)
  messages = ['退订']
  assert.equal(await deliverNext(channel), 'stopped')
  assert.equal(sent, 1)
  assert.equal(await client.xSubscription.count({ where: { creatorId: c.id } }), 0)
  assert.equal(await client.xNotice.count(), 0)
})

test('An unknown sender or an opt-out during dispatch suppresses the message', async () => {
  Object.assign(process.env, {
    ENABLE_X_CHAT: 'true',
    X_CHAT_APPROVAL_REFERENCE: 'offline-only',
    X_CHAT_DAILY_CAP_MICROS: '10000',
  })
  const { campaign, confirm, invite } = await setup()
  const channel: XChannel = {
    async inspect() {
      return { uid: '42', messages: [invite.phrase] }
    },
    async send() {
      throw Error('unexpected dispatch')
    },
  }
  await operate(confirm)
  assert.equal(await deliverNext(channel), 'verified')
  const item = campaign.items[0].id
  await queueChanges(client, campaign.id, 1, 'confirm', item)
  let attempts = 0
  assert.equal(
    await deliverNext({
      ...channel,
      inspect: async () => ({ uid: '43', messages: [] }),
      send: async () => {
        attempts++
      },
    }),
    'review',
  )
  assert.equal(attempts, 0)
  await queueChanges(client, campaign.id, 2, 'schedule', item)
  const outcome = await deliverNext({
    ...channel,
    send: async (_uid, _text, check) => {
      await operate({ action: 'stop', id: invite.binding.id })
      await check()
      attempts++
    },
  })
  assert.equal(outcome, 'review')
  assert.equal(attempts, 0)
  assert.equal(await client.xNotice.count({ where: { campaignId: campaign.id } }), 0)
})
