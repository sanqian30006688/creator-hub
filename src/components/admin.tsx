'use client'
import { useState, useEffect, type FormEvent } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { StripeConnect, type StripeAction } from './stripe-connect'
import { InboxBell } from './deals/inbox'
import { XInbox } from './x-inbox'
import { OperatorLogin } from './beta'
import { ControlHub, ImportSheet } from './control'
import { Dashboard, Queue } from './operations'
import { ReportEditor } from './admin-reports'
import { ReceiptCode } from './receipt'
import { CreatorBatch } from './creator-batch'
import { OrderProgress, ItemTrack, OutreachPanel } from './outreach'
import { progress } from '@/domain/operations'
import { ArrowLeft, ChevronRight, LogOut, RefreshCw, Check, Loader2 } from 'lucide-react'
import { type AdminOrder, type Overview, type AdminCreator } from '@/contracts/admin'
import { money, storeAlias, type Currency, type Format } from '@/domain/deals'
import { statuses, steps, available, formats, operations, itemActions } from '@/domain/orders'
import { formatMoney as usd, niches, languages, range } from '@/domain/metrics'
import { Panel, api, err } from './common'
import { Avatar, HomeLink } from './art'
import { Services, Intake, ReviewSummary } from './integrations'
import { type Mode, type Status } from '@/domain/modes'
import { FundingForm } from './transfers'
import { Finance } from './finance'
import { PricingPanel, PricingHistory } from './pricing'
import './admin.css'
import './operations.css'

const fields = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault()
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
}
const actionName = (a: string) => operations[a as keyof typeof operations] || a
async function runJob(path: string, data: object, csrf: string) {
  const { costMicros } = await api<{ costMicros: number }>('admin/' + path, {
    method: 'POST',
    headers: { 'x-csrf': csrf },
    body: JSON.stringify({ ...data, dryRun: true }),
  })
  if (
    costMicros &&
    !confirm(
      '本次任务将调用已启用的外部服务，预计最多 $' + (costMicros / 1000000).toFixed(4) + '。确认继续？',
    )
  )
    return '已取消，未调用服务'

  const { jobId } = await api<{ jobId: string }>('admin/' + path, {
    method: 'POST',
    headers: { 'x-csrf': csrf, 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ ...data, confirmCostMicros: costMicros }),
  })
  for (let i = 0; i < 400; i++) {
    const j = await api<{
      status: string
      lastErrorCode: string
      checkpoint: { completed: number; skipped: number }
    }>('admin/jobs/' + jobId)
    if (j.status === 'SUCCEEDED')
      return '任务完成 · ' + j.checkpoint.completed + ' 项已更新，' + j.checkpoint.skipped + ' 项跳过'
    if (j.status === 'FAILED')
      throw Error(
        (
          {
            NO_SAMPLE: '暂无满 48 小时的非置顶原创帖',
            X_PROTECTED: '账号受保护，已清理资料',
            SYNC_FIRST: '请先完成同步',
            BUDGET_PAUSED: '今日可用额度不足',
            X_RATE_LIMIT: 'X 已限流，请稍后重试',
          } as Record<string, string>
        )[j.lastErrorCode] || '任务未完成，请检查输入和服务配置 · ' + j.lastErrorCode,
      )
    await new Promise((resolve) => setTimeout(resolve, i < 8 ? 400 : 2000))
  }
  return '任务仍在队列中，请稍后刷新'
}
export function Admin({ orderId, mode }: { orderId?: string; mode: Mode }) {
  const review = mode === 'x_review',
    demo = mode === 'demo'
  const [service, setService] = useState<Status | null>(null)
  const [csrf, setCsrf] = useState(''),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(''),
    [error, setError] = useState('')
  const [order, setOrder] = useState<AdminOrder | null>(null),
    [overview, setOverview] = useState<Overview | null>(null)
  const orders = overview?.orders ?? []
  const [authors, setAuthors] = useState<AdminCreator[]>([])
  const params = useSearchParams()
  const tabs = review
    ? [
        ['authors', '创作者库'],
        ['control', '测试管理'],
      ]
    : [
        ['dashboard', '经营看板'],
        ['orders', '投放订单'],
        ['queue', '邀约跟进'],
        ['notifications', 'X 私信'],
        ['authors', '创作者库'],
        ['control', '测试管理'],
      ]
  const tab = tabs.find(([key]) => key === params.get('tab'))?.[0] ?? (demo ? 'orders' : 'authors')
  const back = tabs.find(([key]) => key === params.get('from')) ?? ['orders', '投放订单']
  const [search, setSearch] = useState(''),
    [status, setStatus] = useState('')
  const [creator, setCreator] = useState<AdminCreator | null>(null)
  async function load() {
    setService(await api<Status>('admin/status'))
    if (orderId) {
      setOrder(await api<AdminOrder>('admin/campaigns/' + orderId))
      return
    }
    const [list, rows] = await Promise.all([
      review ? Promise.resolve(null) : api<Overview>('admin/overview'),
      api<AdminCreator[]>('admin/creators'),
    ])
    setOverview(list)
    setAuthors(rows)
  }
  async function perform(fn: () => Promise<void>) {
    setBusy(true)
    setMsg('')
    setError('')
    try {
      await fn()
    } catch (e) {
      if ((e as { status?: number }).status === 401) {
        setCsrf('')
        setOrder(null)
        setOverview(null)
        setAuthors([])
        setCreator(null)
      }
      if ((e as { code?: string }).code === 'VERSION_CONFLICT') await load()
      setError(err(e))
    } finally {
      setBusy(false)
      setReady(true)
    }
  }
  useEffect(() => {
    let active = true
    api<{ csrf: string }>('admin/session')
      .then(async (r) => {
        if (active) {
          setCsrf(r.csrf)
          await load()
        }
      })
      .catch((e) => {
        if (e.status !== 401) setError(err(e))
      })
      .finally(() => {
        if (active) setReady(true)
      })
    return () => {
      active = false
    }
    // Route changes remount the detail page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, review])
  const mutate = (path: string, method: string, v?: unknown) =>
    api('admin/' + path, {
      method,
      headers: { 'x-csrf': csrf },
      body: v ? JSON.stringify(v) : undefined,
    })
  const filtered = orders.filter(
    (o) =>
      (!status || o.status === status) &&
      [o.orderNo, o.brandName, o.createdAt.slice(0, 10)].some((s) =>
        s.toLowerCase().includes(search.toLowerCase()),
      ),
  )
  return (
    <>
      <header>
        <div className="wrap top">
          <HomeLink />
          <span className="adminlabel">运营工作台</span>
          {csrf && !review && (
            <Link className="link" href="/admin/deals">
              达人审核与历史单
            </Link>
          )}
          <div className="right">
            {csrf && !review && <InboxBell operator />}
            {!review && (
              <Link href="/" className="link">
                返回广场
              </Link>
            )}
            {csrf && (
              <button
                className="icon"
                aria-label="退出登录"
                onClick={() =>
                  perform(async () => {
                    await mutate('session', 'DELETE')
                    setCsrf('')
                    setOrder(null)
                    setOverview(null)
                    setCreator(null)
                    setAuthors([])
                  })
                }
              >
                <LogOut />
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="wrap admin">
        {busy && (
          <div className="toast">
            <Loader2 className="animate-spin" size={16} />
            正在处理…
          </div>
        )}
        {!ready ? (
          <p>正在检查会话…</p>
        ) : !csrf ? (
          <OperatorLogin
            mode={mode}
            ready={(token) =>
              perform(async () => {
                setCsrf(token)
                await load()
              })
            }
          />
        ) : (
          <>
            <div className="line">
              {orderId ? (
                <Link className="flexrow link" href={'/admin?tab=' + back[0]}>
                  <ArrowLeft size={16} />
                  返回{back[1]}
                </Link>
              ) : (
                <div className="adminTabs" role="group" aria-label="运营页面">
                  {tabs.map(([key, label]) => (
                    <button
                      key={key}
                      aria-pressed={tab === key}
                      className={tab === key ? 'primary' : 'secondary'}
                      onClick={() => {
                        if (tab !== key) window.history.pushState(null, '', '?tab=' + key)
                        setMsg('')
                      }}
                    >
                      {label}
                      {key === 'orders'
                        ? ' · ' + orders.length
                        : key === 'authors'
                          ? ' · ' + authors.length
                          : ''}
                    </button>
                  ))}
                </div>
              )}
              <button className="icon" aria-label="刷新" onClick={() => perform(load)}>
                <RefreshCw />
              </button>
            </div>
            {service && <Services value={service} />}
            {msg && (
              <div role="status" className="notice">
                {msg}
              </div>
            )}
            {!orderId && tab === 'notifications' && !review ? (
              <XInbox authors={authors} csrf={csrf} />
            ) : !orderId && tab === 'control' && service ? (
              <ControlHub
                service={service}
                csrf={csrf}
                busy={busy}
                run={perform}
                reload={load}
                authors={authors}
                retry={(kind, id, version) =>
                  runJob(
                    kind === 'sync' ? 'sync/x' : 'analyze/claude',
                    { creatorId: id, expectedVersion: version },
                    csrf,
                  )
                }
              />
            ) : orderId ? (
              order && (
                <OrderPanel
                  stripe={(command) =>
                    perform(async () => {
                      try {
                        const result = await api<{ url: string | null; order: AdminOrder }>(
                          'admin/stripe/' + order.id,
                          {
                            method: 'POST',
                            headers: { 'x-csrf': csrf },
                            body: JSON.stringify({ ...command, expectedVersion: order.version }),
                          },
                        )
                        setOrder(result.order)
                        if (result.url) window.location.assign(result.url)
                        else setMsg('Stripe 状态已更新')
                      } catch (e) {
                        await load()
                        throw e
                      }
                    })
                  }
                  order={order}
                  rotate={(done) =>
                    perform(async () => {
                      const result = (await mutate('campaigns/' + order.id + '/access', 'POST', {
                        expectedVersion: order.version,
                      })) as { code: string; version: number }
                      setOrder({ ...order, version: result.version })
                      done(result.code)
                      await load()
                    })
                  }
                  demo={demo}
                  live={!!service?.liveOrders}
                  busy={busy}
                  update={(action, data = {}, itemId) =>
                    perform(async () => {
                      const item = order.items.find((i) => i.id === itemId)
                      const path = 'campaigns/' + order.id
                      const payload = { expectedVersion: item?.version ?? order.version, ...data }
                      if (action === 'store') {
                        setOrder((await mutate(path + '/store', 'POST', payload)) as AdminOrder)
                        setMsg(
                          '已核实授权并接单。请通知达人在工作台完成 Stripe 收款认证，再核实报价和排期。',
                        )
                      } else if (action === 'finance') {
                        setOrder((await mutate(path + '/finance', 'POST', payload)) as AdminOrder)
                        setMsg('结算记录已更新')
                      } else if (action === 'generate') {
                        setMsg(await runJob(path + '/generate-assets', payload, csrf))
                        await load()
                      } else {
                        setOrder(
                          (await mutate(path + (itemId ? '/items/' + itemId : ''), 'PATCH', {
                            ...payload,
                            action,
                          })) as AdminOrder,
                        )
                        setMsg(
                          '已更新 · ' +
                            (!demo && action === 'pay'
                              ? '核款'
                              : !demo && action === 'refund'
                                ? '退款关闭'
                                : actionName(action)),
                        )
                      }
                    })
                  }
                />
              )
            ) : !review && !overview ? (
              <p role="status">{error ? '数据未能载入，请刷新重试' : '正在载入运营数据…'}</p>
            ) : overview && tab === 'dashboard' ? (
              <Dashboard value={overview} demo={demo} />
            ) : overview && tab === 'queue' ? (
              <Queue value={overview} />
            ) : tab === 'orders' ? (
              <>
                <div className="line orderTools">
                  <h2>投放需求</h2>
                  <div className="flexrow">
                    <input
                      className="field"
                      placeholder="编号、品牌或日期"
                      aria-label="搜索需求"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    <select
                      className="field"
                      aria-label="按状态筛选"
                      onChange={(e) => setStatus(e.target.value)}
                      value={status}
                    >
                      <option value="">全部状态</option>
                      {Object.entries(statuses).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {!filtered.length ? (
                  <div className="box empty">
                    暂无符合条件的需求。
                    <Link href="/" className="link">
                      去广场创建需求
                    </Link>
                  </div>
                ) : (
                  filtered.map((o) => (
                    <Link key={o.id} className="box listItem" href={'/admin/campaigns/' + o.id}>
                      <span>
                        <strong>{o.brandName}</strong>
                        <small>
                          {o.orderNo} · {o.createdAt.slice(0, 10)}
                        </small>
                      </span>
                      <span>
                        <small>品牌预算</small>
                        {usd(o.targetBudgetUsd)}
                      </span>
                      <span>
                        <small>最终报价</small>
                        {o.quotedTotalUsd ? usd(o.quotedTotalUsd) : '—'}
                      </span>
                      <span>
                        <small>交付核验</small>
                        {o.storePending
                          ? '达人预约'
                          : progress(o.items).verified + ' / ' + progress(o.items).total}
                      </span>
                      <span className="chip">{o.paused ? '暂停' : statuses[o.status]}</span>
                      <ChevronRight size={18} />
                    </Link>
                  ))
                )}
              </>
            ) : (
              <>
                {!demo && (
                  <ImportSheet csrf={csrf} review={review} run={perform} reload={load} busy={busy} />
                )}
                {!demo ? (
                  <Intake
                    busy={busy}
                    review={review}
                    submit={(data, done) =>
                      perform(async () => {
                        const row = (await mutate('creators/import', 'POST', data)) as {
                          publicId: string
                        }
                        done()
                        await load()
                        setMsg(
                          row.publicId +
                            (review ? ' 已登记，请核对服务状态后同步。' : ' 已保存为草稿。'),
                        )
                      })
                    }
                  />
                ) : (
                  <form
                    className="box form"
                    onSubmit={(e) => {
                      const { names } = fields(e)
                      perform(async () => {
                        const rows = (await mutate('creators/import', 'POST', {
                          source: 'DEMO',
                          usernames: names.trim().split(/\s+/),
                        })) as { name: string; status: string }[]
                        setMsg(rows.map((r) => r.name + ' · ' + r.status).join('，'))
                        await load()
                      })
                    }}
                  >
                    <label>
                      导入演示账号（请使用虚构代号，每行一个）
                      <textarea name="names" required rows={2} placeholder="@demo_creator" />
                    </label>
                    <button disabled={busy} className="secondary">
                      批量导入草稿
                    </button>
                  </form>
                )}
                <CreatorBatch
                  rows={authors}
                  busy={busy}
                  review={review}
                  submit={(data, done) =>
                    perform(async () => {
                      const result = (await mutate('creators/batch', 'POST', data)) as {
                        updated: number
                        unchanged: number
                      }
                      done()
                      await load()
                      setMsg(
                        '已更新 ' + result.updated + ' 位创作者，' + result.unchanged + ' 位资料无变化',
                      )
                    })
                  }
                >
                  {(c) => (
                    <>
                      <span className="identity">
                        <Avatar id={c.publicId} />
                        <span>
                          {c.publicId}
                          <small>{c.name}</small>
                          {review && <small>凭据 {c.reference}</small>}
                          {c.rightsUntil && <small>授权至 {c.rightsUntil.slice(0, 10)}</small>}
                        </span>
                      </span>
                      {review ? (
                        <ReviewSummary c={c} />
                      ) : (
                        <span>
                          {c.isActive ? '已上架' : '未上架'}
                          <small>{c.publicPriceUsd ? usd(c.publicPriceUsd) : '无固定价'}</small>
                          {c.priceValidUntil && c.publicPriceUsd && (
                            <small>报价至 {c.priceValidUntil.slice(0, 10)}</small>
                          )}
                        </span>
                      )}
                      <div className="flexrow">
                        {(review || demo) &&
                          ['sync/x', 'analyze/claude'].map((p, i) => (
                            <button
                              key={p}
                              className="secondary"
                              disabled={
                                busy ||
                                (review &&
                                  (!service?.x ||
                                    (!!i &&
                                      (!service.claude ||
                                        !c.allowModel ||
                                        !c.lastSyncedAt ||
                                        c.morePages))))
                              }
                              onClick={() =>
                                perform(async () => {
                                  setMsg(
                                    await runJob(
                                      p,
                                      { creatorId: c.id, expectedVersion: c.version },
                                      csrf,
                                    ),
                                  )
                                  await load()
                                })
                              }
                            >
                              {(demo ? '模拟' : '') + (i ? '分析' : '同步')}
                            </button>
                          ))}
                        {!review && (
                          <button className="secondary" onClick={() => setCreator(c)}>
                            维护
                          </button>
                        )}
                        {!demo && (
                          <button
                            disabled={busy}
                            className="secondary"
                            onClick={() => {
                              if (
                                confirm(
                                  '确定撤回 ' +
                                    c.publicId +
                                    ' 的授权？将删除资料、样本及关联草稿，保留必要的去标识订单记录。',
                                )
                              )
                                perform(async () => {
                                  await mutate('creators/' + c.id, 'DELETE', {
                                    expectedVersion: c.version,
                                  })
                                  await load()
                                  setMsg('已撤回授权并清理资料')
                                })
                            }}
                          >
                            撤回
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </CreatorBatch>
                {creator && (
                  <Panel small title={'维护 ' + creator.publicId} close={() => setCreator(null)}>
                    <form
                      className="panelbody form"
                      onSubmit={(e) => {
                        const f = fields(e)
                        const data = {
                          expectedVersion: creator.version,
                          priceValidUntil:
                            f.until && f.until !== creator.priceValidUntil?.slice(0, 10)
                              ? f.until
                              : undefined,
                          isActive: f.active === 'on',
                          niches: [f.tag],
                          primaryLanguage: f.lang,
                          verifiedPriceUsd: Number(f.cost) || null,
                          ...((Number(f.price) || null) !== creator.publicPriceUsd
                            ? { publicPriceUsd: Number(f.price) || null }
                            : {}),
                        }
                        setCreator(null)
                        perform(async () => {
                          await mutate('creators/' + creator.id, 'PATCH', data)
                          await load()
                          setMsg('资料已更新')
                        })
                      }}
                    >
                      <label>
                        {!demo && (
                          <span className="note">
                            凭据 {creator.reference} ·{' '}
                            {creator.allowModel ? '已授权模型处理' : '仅限本地处理'}
                            <br />
                            {creator.contentStyle} · {creator.bio || '未填写内部简介'}
                          </span>
                        )}
                        内容赛道
                        <select name="tag" defaultValue={creator.niches[0]}>
                          {Object.entries(niches).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        语言
                        <select name="lang" defaultValue={creator.primaryLanguage}>
                          {Object.entries(languages).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        内部底价（美元）
                        <input
                          name="cost"
                          type="number"
                          min="1"
                          defaultValue={creator.verifiedPriceUsd ?? ''}
                        />
                      </label>
                      <label>
                        对外报价（美元）
                        <input
                          name="price"
                          type="number"
                          min="1"
                          defaultValue={creator.publicPriceUsd ?? ''}
                        />
                      </label>
                      {!demo && (
                        <label>
                          报价有效期
                          <input
                            type="date"
                            name="until"
                            max={creator.rightsUntil?.slice(0, 10)}
                            defaultValue={creator.priceValidUntil?.slice(0, 10)}
                          />
                        </label>
                      )}
                      <label className="ack">
                        <input name="active" type="checkbox" defaultChecked={creator.isActive} />
                        在广场上架
                      </label>
                      <button className="primary">保存</button>
                    </form>
                  </Panel>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <button className="toast error" role="alert" onClick={() => setError('')}>
            {error} ×
          </button>
        )}
      </main>
    </>
  )
}

type Update = (action: string, values?: Record<string, unknown>, item?: string) => void
function OrderPanel({
  stripe,
  order: o,
  busy,
  rotate,
  update,
  demo,
  live,
}: {
  demo: boolean
  live: boolean
  order: AdminOrder
  busy: boolean
  update: Update
  stripe: (a: StripeAction) => void
  rotate: (done: (code: string) => void) => void
}) {
  const [code, setCode] = useState('')
  const blocked =
    (!!o.request && !o.items.length) ||
    o.items.some((i) => !i.permitted && i.deliveryStatus !== 'DROPPED')
  const choices = available(o.status, !!o.holdReason).filter(
    (key) =>
      !(o.stripeLive && key === 'pay') &&
      !(o.stripeManaged && ['cancel', 'pay', 'quote'].includes(key)) &&
      !(o.finance && key === 'refund') &&
      (!blocked || ['pause', 'cancel', 'refund'].includes(key)),
  )
  if (o.status === 'PAID' && o.finance?.settled && !blocked && !o.holdReason) choices.push('finish')
  const aliases = new Map(
    o.items.map((i) => [i.id, (i.selectionSnapshot as { publicId: string }).publicId]),
  )
  useEffect(() => {
    const anchor = window.location.hash.slice(1)
    if (anchor === 'finance' || anchor.startsWith('item-'))
      document.getElementById(anchor)?.scrollIntoView({ block: 'start' })
  }, [o.id])
  const [copied, setCopied] = useState('')
  const copy = async (value: string, key: string) => {
    await navigator.clipboard.writeText(value)
    setCopied(key)
  }
  const actions = (s: string[]) =>
    s.map((key) => (
      <button
        key={key}
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() => {
          if (['pause', 'resume', 'cancel', 'drop', 'refund'].includes(key)) {
            const reason = prompt('请填写操作原因或处理凭据')
            if (reason?.trim()) update(key, { reason })
          } else update(key)
        }}
      >
        {!demo && key === 'refund' ? '登记退款关闭' : actionName(key)}
      </button>
    ))
  return (
    <>
      <section className="box">
        <div className="line">
          <h2>{o.brandName}</h2>
          <span className="chip">{o.holdReason ? '已暂停' : statuses[o.status]}</span>
        </div>
        <p>
          {o.orderNo} · {o.contactEmail} {o.contactTwitter} · 品牌预算 {usd(o.targetBudgetUsd)}{' '}
          {o.launchDate && ' · ' + o.launchDate.slice(0, 10)}
        </p>
        {o.productUrl && <small>{o.productUrl}</small>}
        <p>{o.productSummary || '待补充产品简介'}</p>
        {o.request && (
          <section className="box">
            <h3>
              达人预约 · {storeAlias(o.request.storeId)} · @{o.request.store.handle}
            </h3>
            <p>
              {o.request.store.topics} ·{' '}
              {o.request.store.sampleUrl && (
                <a href={o.request.store.sampleUrl} className="link" target="_blank" rel="noreferrer">
                  核对代表作 ↗
                </a>
              )}
            </p>
            <p>
              {formats[o.request.format as Format]} · 期望档期 {o.launchDate?.slice(0, 10)} UTC ·
              达人期望到手 {money(o.request.net, o.request.currency as Currency)} · 品牌参考合计{' '}
              {money(o.request.gross, o.request.currency as Currency)}
            </p>
            {!o.items.length && o.status === 'PENDING' && (
              <form
                className="form"
                onSubmit={(e) => {
                  const f = fields(e)
                  if (
                    confirm(
                      '确认本人已授权并同意档期？将关联此 X 账号用于正式收款认证，已有绑定不会更换。此操作不扣款。',
                    )
                  )
                    update('store', {
                      handle: f.handle,
                      rightsUntil: f.rightsUntil,
                      reference: f.reference,
                      confirmed: true,
                    })
                }}
              >
                <label>
                  请再次输入达人 X 用户名（不含 @）
                  <input
                    name="handle"
                    required
                    maxLength={15}
                    autoComplete="off"
                    pattern="[A-Za-z0-9_]+"
                  />
                </label>
                <label>
                  授权凭证编号（不填银行或身份证件信息）
                  <input name="reference" required minLength={4} maxLength={120} />
                </label>
                <label>
                  商业授权有效至
                  <input name="rightsUntil" type="date" min={o.launchDate?.slice(0, 10)} required />
                </label>
                <label className="ack">
                  <input type="checkbox" required />
                  <span>
                    已核对达人本人、档期、展示与商业授权，确认关联该 X 账号。正式报价前还需核实 Stripe
                    分账及提现权限。
                  </span>
                </label>
                <button disabled={busy} className="primary">
                  核实授权并关联接单
                </button>
              </form>
            )}
          </section>
        )}
        {o.holdReason && <p className="error">暂停原因 · {o.holdReason}</p>}
        {o.quotedTotalUsd && (
          <p>
            对外报价 {usd(o.quotedTotalUsd)} ·{' '}
            {o.paidAt
              ? (o.stripeLive ? 'Stripe 已核款 ' : demo ? '模拟已核款 ' : '已人工核款 ') + o.paymentRef
              : o.stripeManaged
                ? o.stripeLive
                  ? 'Stripe 待核款'
                  : 'Stripe 沙盒待核款'
                : demo
                  ? '模拟收款编号 ' + o.stripePaymentLink
                  : o.stripePaymentLink || '未录入支付链接'}
          </p>
        )}
        <div className="flexrow">
          {actions(choices.filter((v) => !['quote', 'pay', 'generate'].includes(v)))}
        </div>
        <details>
          <summary>广告主查单权限</summary>
          <p>
            核实广告主身份后，可为旧订单补发查询码。新码会立即撤销该单的旧码和所有设备访问权限，请通过已核实的渠道人工交付。
          </p>
          <button
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (confirm('已核实本单广告主身份，并确认撤销旧查询码和全部查单会话？')) rotate(setCode)
            }}
          >
            补发查询码
          </button>
        </details>
        {code && (
          <Panel title="新查询码已生效" small close={() => setCode('')}>
            <div className="panelbody">
              <strong>{o.orderNo}</strong>
              <ReceiptCode code={code} orderNo={o.orderNo} />
              <button className="secondary" onClick={() => setCode('')}>
                已保存并关闭
              </button>
            </div>
          </Panel>
        )}
        <OrderProgress order={o} />
        {(!o.request || o.items.length > 0) && (
          <PricingPanel
            key={o.id + (o.pricingEventId ?? '')}
            order={o}
            busy={busy || blocked || !!o.stripeManaged}
            demo={demo}
            live={live}
            save={(data) => update('quote', data)}
          />
        )}
        {(demo || live) && choices.includes('pay') && o.quotedTotalUsd && (
          <FundingForm
            key={o.version}
            order={o}
            busy={busy}
            demo={demo}
            save={(data) => update('pay', data)}
          />
        )}
      </section>
      {o.stripeManaged && !o.connect && (
        <p className="notice">本单已绑定 Stripe，请在原沙盒环境继续核对。</p>
      )}
      {(!o.request || o.items.length > 0) && <StripeConnect order={o} busy={busy} submit={stripe} />}
      <Finance
        key={o.id}
        order={o}
        demo={demo}
        busy={busy}
        send={(command) => update('finance', { command })}
      />
      <div className="line sub">
        {(!o.request || o.items.length > 0) && <h2>合作明细 · {o.items.length} 位</h2>}
        {choices.includes('generate') && (
          <button
            disabled={busy || !o.productSummary}
            className="primary"
            onClick={() => update('generate')}
          >
            生成 DM 和 Brief
          </button>
        )}
      </div>
      {o.items.map((i) => {
        const s = i.selectionSnapshot as {
          publicId: string
          minUsd: number | null
          maxUsd: number | null
        }
        const possible = o.holdReason
          ? []
          : itemActions(o.status, i.deliveryStatus).filter(
              (key) =>
                (!blocked || key === 'drop') &&
                (key === 'report' || !o.finance?.lines.some((l) => l.itemId === i.id && l.dispute)),
            )
        const text = (i.generatedBrief as { text?: string } | null)?.text
        return (
          <div id={'item-' + i.id} className="box sub itemPanel" key={i.id + '-' + i.version}>
            <div className="line">
              <div className="identity">
                <Avatar id={s.publicId} />
                <span>
                  创作者 {s.publicId}
                  <small>
                    提交时{' '}
                    {range(
                      s.minUsd != null && s.maxUsd != null
                        ? { minUsd: s.minUsd, maxUsd: s.maxUsd }
                        : null,
                    )}
                    {i.agreedPriceUsd && ' · 约定到手 ' + usd(i.agreedPriceUsd)}
                  </small>
                </span>
              </div>
              <span className="chip">{steps[i.deliveryStatus]}</span>
            </div>
            {!i.permitted && i.deliveryStatus !== 'DROPPED' && (
              <p className="quoteWarning">
                此创作者的投放授权已失效，邀约和交付操作已停用。
                {possible.includes('drop')
                  ? '请移除此项后继续。'
                  : choices.includes('pause')
                    ? '请先暂停履约。'
                    : ''}
              </p>
            )}
            <ItemTrack order={o} item={i} />
            <p>{i.aiMatchReason}</p>
            <OutreachPanel
              item={i}
              possible={possible}
              busy={busy}
              save={(action, fields) => update(action, fields, i.id)}
            />
            {i.publishedTweetUrl && <p>{i.publishedTweetUrl}</p>}
            {possible.includes('confirm') && i.outreach[0]?.kind !== 'DECLINED' && (
              <form
                className="form"
                onSubmit={(e) => {
                  const f = fields(e)
                  update(
                    'confirm',
                    { form: f.kind, amount: Number(f.cost), scheduledFor: f.scheduledFor || undefined },
                    i.id,
                  )
                }}
              >
                <div className="pair">
                  <label>
                    达人约定到手（美元）
                    <input required min={1} type="number" name="cost" />
                  </label>
                  <label>
                    形式
                    <select name="kind" defaultValue={i.collaborationForm || 'POST'}>
                      {Object.entries(formats).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  约定发布日期（UTC，可选）
                  <input
                    type="date"
                    name="scheduledFor"
                    defaultValue={i.scheduledFor?.slice(0, 10)}
                    min={new Date().toISOString().slice(0, 10)}
                  />
                </label>
                <button className="primary" disabled={busy}>
                  确认合作
                </button>
              </form>
            )}
            {possible.includes('publish') && (
              <form
                className="form"
                onSubmit={(e) => {
                  const f = fields(e)
                  update('publish', { url: f.url }, i.id)
                }}
              >
                <label>
                  {demo ? '演示发布链接' : '发布链接'}
                  <input required type="url" placeholder="https://x.com/demo/status/123" name="url" />
                </label>
                <button className="secondary" disabled={busy}>
                  确认发布账号并记录
                </button>
              </form>
            )}
            <div className="flexrow">
              {possible
                .filter(
                  (a) =>
                    !['contact', 'followUp', 'schedule', 'confirm', 'publish', 'report'].includes(a),
                )
                .map((a) => (
                  <button
                    disabled={busy}
                    className="secondary"
                    key={a}
                    onClick={() => {
                      if (a === 'drop') {
                        const reason = prompt('请记录原因。移除最后一位将取消整单。')
                        if (reason) update(a, { reason }, i.id)
                      } else if (a !== 'verify' || confirm('已检查内容、披露和链接？'))
                        update(a, {}, i.id)
                    }}
                  >
                    {actionName(a)}
                  </button>
                ))}
            </div>
            {possible.includes('report') && (
              <ReportEditor
                order={o}
                item={i}
                busy={busy}
                demo={demo}
                save={(data) => update('report', data, i.id)}
              />
            )}
            {i.generatedDm && text && (
              <details>
                <summary>
                  邀约与合作草稿 · {i.editedAt ? '已人工编辑' : demo ? '模拟生成' : '待人工复核'}
                </summary>
                <form
                  className="form"
                  onSubmit={(e) => {
                    const f = fields(e)
                    update('edit', { dm: f.dm, brief: f.brief }, i.id)
                  }}
                >
                  {(
                    [
                      ['dm', '外联私信', i.generatedDm],
                      ['brief', '合作 Brief', text],
                    ] as const
                  ).map(([key, label, value]) => (
                    <div key={key}>
                      <label>
                        {label}
                        <textarea name={key} rows={key === 'dm' ? 4 : 9} defaultValue={value} required />
                      </label>
                      <button
                        type="button"
                        className="link"
                        onClick={(e) => {
                          const data = new FormData(e.currentTarget.form!)
                          void copy(String(data.get(key)), i.id + key)
                        }}
                      >
                        {copied === i.id + key ? '已复制' : '复制' + label}
                      </button>
                    </div>
                  ))}
                  {choices.includes('generate') && i.deliveryStatus !== 'DROPPED' && (
                    <button className="secondary" disabled={busy}>
                      <Check size={15} />
                      保存编辑
                    </button>
                  )}
                </form>
              </details>
            )}
          </div>
        )
      })}
      <h3>操作记录</h3>
      {o.events.map((e) => (
        <div key={e.id} className="work historyEntry">
          <small>{e.createdAt.slice(0, 16).replace('T', ' ')} UTC</small>
          {aliases.get((e.details as { itemId?: string })?.itemId ?? '')}
          {!demo && e.action === 'pay'
            ? '登记核款'
            : !demo && e.action === 'refund'
              ? '登记退款'
              : actionName(e.action)}{' '}
          <span>
            {(e.details as { reason?: string }).reason}{' '}
            {(e.details as { scheduledFor?: string }).scheduledFor}
          </span>
          <PricingHistory details={e.details} />
        </div>
      ))}
    </>
  )
}
