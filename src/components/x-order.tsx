'use client'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Bell } from 'lucide-react'
import type { XOrderStatus } from '@/domain/x-notices'
import { api, err } from './common'
import { CopyText, copyForX } from './x-copy'

function send(orderNo: string, change: object) {
  return api<XOrderStatus>('orders/notifications', {
    method: 'POST',
    body: JSON.stringify({ orderNo, change }),
  })
}
export function OrderXNotices({ orderNo, closed }: { orderNo: string; closed: boolean }) {
  const [status, setStatus] = useState<XOrderStatus>()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copyFailed, setCopyFailed] = useState(false)
  useEffect(() => {
    let mounted = true
    send(orderNo, { action: 'status' })
      .then((s) => {
        if (mounted) setStatus(s)
      })
      .catch((e) => {
        if (mounted) setError(err(e))
      })
    return () => {
      mounted = false
    }
  }, [orderNo])
  async function change(action: string, handle?: string) {
    setBusy(true)
    setError('')
    try {
      const request = send(
        orderNo,
        action === 'start'
          ? { action, handle }
          : action === 'status'
            ? { action }
            : { action, id: status?.binding?.id },
      )
      const copying =
        action === 'start' && status && !status.demo
          ? copyForX(
              request.then((next) => {
                if (!next.phrase || next.owner !== status.owner || next.demo)
                  throw Error('请重新核对通知账号')
                return next.phrase
              }),
              status.owner,
            )
          : null
      const [next, copied] = await Promise.all([request, copying])
      if (action === 'start') setCopyFailed(copied === false)
      if (next.binding && !next.binding.active && next.binding.id === status?.binding?.id)
        next.phrase = status?.phrase
      setStatus(next)
      if (action === 'stop') setOpen(false)
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  if (!status)
    return error ? (
      <div className="box xNotice" role="alert">
        私信设置加载失败{' '}
        <button className="link" disabled={busy} onClick={() => change('status')}>
          重试
        </button>
      </div>
    ) : null
  const { binding: b, owner, demo, automatic, phrase } = status
  if (!owner || (closed && !b)) return null
  return (
    <section className="box xNotice">
      <div className="line">
        <h3 className="flexrow">
          <Bell size={17} /> X 私信提醒 {demo && <small>仅演示</small>}
        </h3>
        {b?.active ? (
          <span className="xOn">已订阅 · @{b.handle}</span>
        ) : b ? (
          <span className="chip">待核验</span>
        ) : (
          <button
            type="button"
            className="secondary"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            {open ? '收起' : '开启提醒'}
          </button>
        )}
      </div>
      <p>
        由 @{owner} 提醒你查看本单的报价、排期、交付和报告更新。
        {demo
          ? '演示期间不会连接 X。'
          : (b?.automatic ?? automatic)
            ? automatic
              ? '订阅后会自动发送。'
              : '自动发送已暂停。'
            : '由运营核验后手动发送。'}
      </p>
      {open && !b && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            void change('start', String(new FormData(e.currentTarget).get('handle')))
          }}
        >
          <label>
            接收提醒的 X 用户名
            <input
              name="handle"
              required
              pattern="@?[A-Za-z0-9_]{1,15}"
              maxLength={16}
              placeholder="@username"
              autoComplete="off"
            />
          </label>
          <small>
            {!demo && '跳转后请点私信，粘贴口令并发送。'}
            用户名仅用于核对订阅和发送本单提醒。你可以随时在这里取消，或私信回复「退订」。
            {automatic && '系统会核验此对话内的订阅和退订消息。'}
          </small>
          <div>
            <button className="primary" disabled={busy}>
              {demo ? (
                '生成订阅口令'
              ) : (
                <>
                  复制口令并前往 X <ArrowUpRight size={15} />
                </>
              )}
            </button>
          </div>
        </form>
      )}
      {b && !b.active && (
        <>
          <p>
            {demo
              ? '请复制口令，在运营后台的「X 私信」中模拟核验。'
              : '请用 @' + b.handle + ' 向 @' + owner + ' 私信发送完整口令。请勿发送订单查询码。'}
          </p>
          {phrase ? (
            <div className="xQuote">
              <code>{phrase}</code>
              <div className="flexrow">
                <CopyText
                  key={phrase}
                  value={phrase}
                  handle={demo ? undefined : owner}
                  failed={copyFailed}
                />
              </div>
            </div>
          ) : (
            <p>口令只显示一次。未保存可取消申请后重新生成。</p>
          )}
          <small>
            有效至 {new Date(b.expires).toLocaleString('zh-CN')}。
            {!demo && (b.checking ? '正在等待系统核验。' : '发出私信后请等待运营核验。')}
          </small>
        </>
      )}
      {b && (
        <div className="flexrow">
          {!b.active && (
            <button className="link" disabled={busy} onClick={() => change('status')}>
              刷新状态
            </button>
          )}
          <button className="link" disabled={busy} onClick={() => change('stop')}>
            {b.active ? '退订本单提醒' : '取消申请'}
          </button>
        </div>
      )}
      {error && (
        <p className="clientError" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
