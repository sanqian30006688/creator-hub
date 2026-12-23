'use client'
import { Bell, Inbox, RefreshCw, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AdminCreator } from '@/contracts/admin'
import { brand } from '@/domain/brand'
import type { XAdminStatus } from '@/domain/x-notices'
import { api, err } from './common'
import { CopyText } from './x-copy'

const path = 'admin/notifications'
export function XInbox({ authors, csrf }: { authors: AdminCreator[]; csrf: string }) {
  const [data, setData] = useState<XAdminStatus>()
  const [invitation, setInvitation] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [success, setSuccess] = useState('')
  useEffect(() => {
    let active = true
    api<XAdminStatus>(path)
      .then((r) => {
        if (active) setData(r)
      })
      .catch((e) => {
        if (active) setError(err(e))
      })
    return () => {
      active = false
    }
  }, [])
  async function run(command?: object, message?: string) {
    setBusy(true)
    setError('')
    setSuccess('')
    setInvitation('')
    try {
      if (command) {
        const result = await api<{ phrase?: string; inviteUrl?: string }>(path, {
          method: 'POST',
          headers: { 'x-csrf': csrf },
          body: JSON.stringify(command),
        })
        if (result.phrase)
          setInvitation(
            result.inviteUrl
              ? '如需接收合作提醒，请在 24 小时内打开专属邀请，点击「复制口令并前往 X」，再把口令私信发给 @' +
                  data?.owner +
                  '。请勿转发。\n\n' +
                  result.inviteUrl
              : `如需接收 ${brand.name} 合作邀约、排期、交付和结算` +
                  (data?.automatic ? '自动' : '') +
                  '提醒，请在 24 小时内向 @' +
                  data?.owner +
                  ' 私信发送下方整行口令。回复「退订」可随时停止。' +
                  (data?.automatic ? '系统会核验此对话内的订阅和退订消息。' : '') +
                  '\n\n' +
                  result.phrase +
                  (data?.demo ? '' : '\n\nhttps://x.com/' + data?.owner),
          )
        setSuccess(message || '操作已完成')
      }
      setData(await api<XAdminStatus>(path))
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  const operators = data?.bindings ?? []
  return (
    <div className="ops xDesk">
      <div className="line">
        <h2>个人账号私信 {data?.owner && <span>@{data.owner}</span>}</h2>
        <button className="secondary" disabled={busy} onClick={() => run()}>
          <RefreshCw size={14} />
          刷新通知列表
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="notice">
          {success}
        </p>
      )}
      {data && !data.owner && <p>尚未配置通知账号，请在当前环境设置 X_NOTIFY_HANDLE。</p>}
      {data?.owner && (
        <>
          <p>
            {data.demo
              ? '演示模式只模拟订阅和发送，不访问 X。'
              : data.automatic
                ? '自动模式需要独立的 X Chat 任务进程。请及时在 X 接受用户的会话请求。'
                : '人工模式不会读取你的私信。请先在 X 查看来信，核对口令和发送人，再登记订阅。'}{' '}
            收到「退订」请立即取消该账号全部订阅。
          </p>
          <section className="box xNotice">
            <h3>
              <Inbox size={18} />
              待处理通知 · {data.notices.length}
            </h3>
            {!data.notices.length && (
              <p>暂无待处理的私信。已订阅的订单或合作有新进展时，提醒会显示在这里。</p>
            )}
            {data.notices.map((n) => (
              <div className="xRow" key={n.id}>
                <div className="line">
                  <strong>
                    @{n.handle} · {n.label}
                  </strong>
                  <small>{new Date(n.time).toLocaleString('zh-CN')}</small>
                </div>
                <p className="xMessage">{n.text}</p>
                {n.automatic ? (
                  <small>
                    {n.state === 'review'
                      ? '待核查，请在 X 查看实际发送情况，系统不会重复发送。'
                      : n.state === 'sending'
                        ? '正在提交，如进程中断请核对 X 会话。'
                        : data.automatic
                          ? '等待自动发送'
                          : '自动发送已暂停'}
                  </small>
                ) : (
                  <div className="flexrow">
                    <CopyText
                      value={n.text}
                      label="复制提醒"
                      handle={data.demo ? undefined : n.handle}
                    />
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => run({ action: 'sent', id: n.id }, '已登记发送')}
                    >
                      {data.demo ? '模拟已发送' : '已手动发送，登记'}
                    </button>
                  </div>
                )}
                {n.state !== 'sending' && (
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() => run({ action: 'dismiss', id: n.id }, '已忽略此条提醒')}
                  >
                    忽略这条提醒
                  </button>
                )}
              </div>
            ))}
          </section>
          <section className="box xNotice">
            <h3>
              <Bell size={17} />
              邀请创作者订阅
            </h3>
            <p>只通过已核实的渠道交给本人。原有待核验口令会失效。品牌方可直接在「我的投放」申请。</p>
            <form
              className="form"
              onSubmit={(e) => {
                e.preventDefault()
                void run(
                  { action: 'invite', ...Object.fromEntries(new FormData(e.currentTarget)) },
                  '已生成口令，请单独交给这位创作者',
                )
              }}
            >
              <div className="pair">
                <label>
                  创作者
                  <select name="creatorId" required defaultValue="">
                    <option value="">选择创作者</option>
                    {authors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.publicId} · {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  对方的 X 用户名
                  <input
                    name="handle"
                    required
                    maxLength={16}
                    pattern="@?[A-Za-z0-9_]{1,15}"
                    autoComplete="off"
                    placeholder="@username"
                  />
                </label>
              </div>
              <div>
                <button className="secondary" disabled={busy}>
                  生成邀请口令
                </button>
              </div>
            </form>
            {invitation && (
              <div className="xQuote">
                <code>{invitation}</code>
                <CopyText key={invitation} value={invitation} label="复制邀请说明" />
              </div>
            )}
          </section>
          <section className="box xNotice">
            <h3>
              <ShieldCheck size={18} />
              订阅管理 · {operators.length}
            </h3>
            {!operators.length && <p>尚无订阅。仅在用户主动私信并通过核验后开始提醒。</p>}
            {operators.map((b) => (
              <div key={b.id} className="xRow">
                <div className="line">
                  <strong>
                    {b.label} · @{b.handle}
                  </strong>
                  <span className={b.active ? 'xOn' : 'chip'}>
                    {b.active ? '已订阅' : b.checking ? '等待系统核验' : '待核验'}
                  </span>
                </div>
                <small>
                  {b.automatic ? '自动' : '人工'}提醒
                  {!b.active && ' · 口令有效至 ' + new Date(b.expires).toLocaleString('zh-CN')}
                </small>
                {!b.active && !b.checking && (
                  <form
                    className="form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void run(
                        {
                          action: 'confirm',
                          id: b.id,
                          ...Object.fromEntries(new FormData(e.currentTarget)),
                        },
                        b.automatic ? '已提交 X 会话核验' : '已核对私信，订阅生效',
                      )
                    }}
                  >
                    <div className="pair">
                      <label>
                        私信发件人
                        <input
                          name="handle"
                          placeholder="@username"
                          required
                          autoComplete="off"
                          maxLength={16}
                        />
                      </label>
                      <label>
                        收到的完整口令
                        <input
                          name="phrase"
                          placeholder="粘贴对方发来的整行口令"
                          required
                          autoComplete="off"
                          maxLength={160}
                        />
                      </label>
                    </div>
                    <div>
                      <button className="primary" disabled={busy}>
                        {data.demo ? '模拟核验' : '确认本人主动订阅'}
                      </button>
                    </div>
                  </form>
                )}
                <div className="flexrow">
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() => run({ action: 'stop', id: b.id }, '已取消并清除待发提醒')}
                  >
                    {b.active ? '取消此订阅' : '作废口令'}
                  </button>
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() => {
                      if (confirm('确认停止 @' + b.handle + ' 的全部私信提醒并清除待发消息？'))
                        void run({ action: 'stopAll', id: b.id }, '已停止该账号全部提醒')
                    }}
                  >
                    全部退订
                  </button>
                </div>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  )
}
