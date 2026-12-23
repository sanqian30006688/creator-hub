'use client'

import { useEffect, useState } from 'react'
import { Mail, MailCheck } from 'lucide-react'
import { api, err } from './common'
import type { MailSettings } from '@/server/mail-settings'

export function NotificationMail() {
  const [state, set] = useState<MailSettings | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => {
    let active = true
    api<MailSettings>('login/email')
      .then((d) => {
        if (active) set(d)
      })
      .catch(() => {
        if (active) setError('暂时无法读取邮件偏好，请刷新后重试。')
      })
    return () => {
      active = false
    }
  }, [])
  async function change(input: object, message: string) {
    if (!state || busy) return
    setBusy(true)
    setError('')
    setNote('')
    try {
      set(
        await api<MailSettings>('login/email', {
          method: 'POST',
          headers: { 'x-csrf': state.csrf },
          body: JSON.stringify(input),
        }),
      )
      setNote(message)
    } catch (e) {
      setError(err(e))
      const latest = await api<MailSettings>('login/email').catch(() => null)
      if (latest) set(latest)
    } finally {
      setBusy(false)
    }
  }
  if (!state) return error ? <small role="alert">{error}</small> : null
  if (!state.enabled && state.status === 'off') return null
  const on = state.status === 'on'
  return (
    <section className="form mailSettings" aria-labelledby="mail-title">
      <div className="line">
        <h3 id="mail-title">{on ? <MailCheck size={18} /> : <Mail size={18} />} 邮件通知</h3>
        <small>
          {!state.enabled ? '已暂停' : on ? '已订阅' : state.status === 'off' ? '可选' : '待验证'}
        </small>
      </div>
      {state.status === 'off' ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            const address = new FormData(e.currentTarget).get('address')
            void change(
              { action: 'request', address, consent: true },
              '已申请验证码，请检查收件箱或垃圾邮件。',
            )
          }}
        >
          <label>
            本人邮箱
            <input
              name="address"
              type="email"
              required
              autoComplete="email"
              placeholder="name@example.com"
              maxLength={254}
            />
          </label>
          <label className="mailConsent">
            <input type="checkbox" required />
            <span>验证后订阅入驻审核与历史订单提醒。可随时关闭，站内通知照常保留。</span>
          </label>
          <button className="secondary" disabled={busy}>
            获取邮箱验证码
          </button>
        </form>
      ) : (
        <>
          <p>{state.address}</p>
          {on ? (
            <small>只发送业务提醒。关闭后移除邮箱，再次订阅需重新验证。</small>
          ) : state.enabled && state.status === 'pending' ? (
            <form
              className="form"
              onSubmit={(e) => {
                e.preventDefault()
                void change(
                  { action: 'verify', code: new FormData(e.currentTarget).get('code') },
                  '已开启业务邮件。',
                )
              }}
            >
              <label>
                邮箱验证码
                <input
                  required
                  name="code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  placeholder="6 位数字"
                />
              </label>
              <small>申请后 10 分钟内有效，连续输错 5 次将失效。此验证码只用于订阅。</small>
              <button className="primary" disabled={busy}>
                验证并订阅
              </button>
            </form>
          ) : (
            <small>验证码已失效或邮件已暂停，请取消后重新申请。</small>
          )}
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() =>
              void change({ action: 'remove' }, on ? '已关闭邮件通知并移除邮箱。' : '已取消申请。')
            }
          >
            {on ? '关闭订阅并移除邮箱' : '取消或更换邮箱'}
          </button>
        </>
      )}
      {note && <small role="status">{note}</small>}
      {error && (
        <small role="alert" className="error">
          {error}
        </small>
      )}
    </section>
  )
}
