import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { createChat, type PublicKeyRecords } from '@xdevplatform/chat-xdk-server'
import { normalizeHandle } from '@/domain/x-notices'
import type { XChannel } from '@/server/x-delivery'
import { meterChat } from '@/server/budget'
import { guard } from '@/server/http'
import { xStatus } from '@/server/x-notices'
import { externalAllowed } from '@/server/protection'

const numeric = z.string().regex(/^[1-9]\d{0,18}$/)
const identity = z.object({ data: z.object({ id: numeric, username: z.string() }) })
const history = z.object({
  data: z
    .array(z.object({ encoded_event: z.string().min(1), created_at: z.iso.datetime({ offset: true }) }))
    .min(1),
  meta: z.object({ has_more: z.boolean(), conversation_key_events: z.array(z.string()).optional() }),
})
const env = z.object({
  X_CHAT_OWNER_ID: numeric,
  X_CHAT_USER_TOKEN: z.string().trim().min(10),
  X_CHAT_KEY_FILE: z.string().min(1),
  X_CHAT_KEY_VERSION: z.string().trim().min(1),
})
export async function personalChannel(): Promise<XChannel & { close(): void }> {
  const { owner, automatic } = xStatus()
  guard(automatic, 'X 私信自动发送未启用')
  const config = env.parse(process.env)
  const self = config.X_CHAT_OWNER_ID
  const file = await stat(config.X_CHAT_KEY_FILE)
  guard(file.isFile() && !(file.mode & 0o077) && file.size < 64000, '请使用仅本人可读的密钥文件')
  // Estimated maximum per request, separate from X data review and login.
  async function request(path: string, limit: number, body?: object, check?: () => Promise<void>) {
    return meterChat(limit, async () => {
      if (check) await check()
      const response = await fetch('https://api.x.com/2/' + path, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: 'Bearer ' + config.X_CHAT_USER_TOKEN,
          'Content-Type': 'application/json',
        },
        ...(body && { body: JSON.stringify(body) }),
      })
      guard(response.ok)
      const json = await response.json()
      guard(!json.errors?.length)
      return { value: json, cost: limit }
    })
  }
  // Confirm the actual sender before accessing any conversation.
  const me = identity.parse(await request('users/me', 10000)).data
  guard(me.id === self && normalizeHandle(me.username) === owner, '通知账号与私信授权不匹配')
  await externalAllowed()
  let peer = ''
  const chat = await createChat({
    resolvePublicKeys: async (ids) => {
      const records: PublicKeyRecords = {}
      for (const id of ids) {
        guard(id === self || id === peer)
        const result = await request('users/' + id + '/public_keys', 10000)
        guard(Array.isArray(result.data) && result.data.length)
        records[id] = result.data
      }
      return records
    },
  })
  const keys = await readFile(config.X_CHAT_KEY_FILE)
  try {
    const signingKeyVersion = config.X_CHAT_KEY_VERSION
    chat.importKeys({ keys, signingKeyVersion })
    chat.setIdentity({ userId: self, signingKeyVersion })
    chat.setCacheKeys(true)
  } catch {
    chat.free()
    throw Error('无法加载 X Chat 密钥')
  } finally {
    keys.fill(0)
  }
  const conversation = (uid: string) =>
    BigInt(self) < BigInt(uid) ? self + '-' + uid : uid + '-' + self
  return {
    close() {
      chat.free()
    },
    async inspect(recipient, since) {
      const target = identity.parse(
        await request('users/by/username/' + encodeURIComponent(recipient.handle), 10000),
      ).data
      guard(
        normalizeHandle(target.username) === recipient.handle &&
          target.id !== self &&
          (!recipient.uid || recipient.uid === target.id),
      )
      peer = target.id
      const id = conversation(peer)
      const page = history.parse(
        await request(
          'chat/conversations/' +
            id +
            '/events?max_results=20&chat_message_event.fields=created_at,encoded_event,id,conversation_key_version,message_event_signature,conversation_id,sender_id',
          200000,
        ),
      )
      // Never send if part of the subscription window could contain an unseen opt-out.
      guard(!page.meta.has_more || page.data.some((e) => Date.parse(e.created_at) <= +since))
      const events = page.data
        .filter((e) => Date.parse(e.created_at) >= +since)
        .map((e) => e.encoded_event)
      const result = await chat.decryptEventsAsync({
        events: [...(page.meta.conversation_key_events ?? []), ...events],
      })
      guard(!Object.keys(result.errors).length && !Object.keys(result.unverifiedKeyChanges).length)
      const messages: string[] = []
      for (const { event: e } of result.events) {
        if (e.type !== 'message' || e.senderId === self) continue
        guard(e.verified && e.senderId === peer && e.conversationId?.replace(':', '-') === id)
        const text = e.content?.text ?? e.content?.updatedText
        if (text) messages.push(text.trim())
      }
      return { uid: peer, messages }
    },
    async send(uid, text, check) {
      guard(uid === peer && !!peer)
      const payload = chat.encryptMessage({ conversationId: conversation(uid), text })
      guard(payload.restConversationId === conversation(uid))
      const res = await request(
        'chat/conversations/' + payload.restConversationId + '/messages',
        15000,
        payload.requestBody,
        check,
      )
      guard(res.data?.success === true)
    },
  }
}
