import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createChat } from '@xdevplatform/chat-xdk-server'
import { noticeText } from '../src/domain/x-notices'

test('The X Chat SDK signs an encrypted personal notification for the correct conversation offline', async () => {
  // The SDK makes anonymous feature lookups. Keep even those on the local machine.
  process.env.CHAT_XDK_API_BASE_URL = 'http://127.0.0.1:1'
  const owner = await createChat()
  const peer = await createChat()
  try {
    const signingKeyVersion = '123456789'
    const records = {
      '100': [{ ...owner.generateKeypairs().publicKey, publicKeyVersion: signingKeyVersion }],
      '200': [{ ...peer.generateKeypairs().publicKey, publicKeyVersion: signingKeyVersion }],
    }
    owner.setIdentity({ userId: '100', signingKeyVersion })
    peer.setIdentity({ userId: '200', signingKeyVersion })
    for (const chat of [owner, peer]) {
      chat.setCacheKeys(true)
      chat.addPublicKeys(records)
    }
    const conversationId = '100-200'
    const key = owner.prepareConversationKeyChange({ conversationId })
    const text = noticeText('report', false, 'XS-ABCD12345678')!
    assert(!text.includes('ABCD'))
    const payload = owner.encryptMessage({ conversationId, text })
    assert.equal(payload.restConversationId, conversationId)
    assert(payload.shouldNotify)
    assert(!JSON.stringify(payload.requestBody).includes(text))
    const message = peer.decryptEvent({
      eventB64: payload.eventB64,
      conversationKeys: { [key.conversationKeyVersion]: key.conversationKey },
    })
    assert(message.verified)
    assert.equal(message.senderId, '100')
    assert.equal(message.content?.text, text)
    assert.equal(noticeText('edit', true, 'XS-test'), null)
  } finally {
    owner.free()
    peer.free()
  }
})
