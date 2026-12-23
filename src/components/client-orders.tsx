'use client'
import { BuyerPayment } from './live-stripe'
import { BuyerInvoice } from './buyer-invoice'
import { InboxBell } from './deals/inbox'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  ClipboardList,
  Download,
  KeyRound,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react'
import { formats, statuses, steps } from '@/domain/orders'
import { interactions, summarize, type ClientOrder, type Interaction } from '@/domain/report'
import { usdCents } from '@/domain/pricing'
import { OrderXNotices } from './x-order'
import { formatMoney as usd } from '@/domain/metrics'
import { Avatar, HomeLink } from './art'
import { api, err } from './common'
import './client-orders.css'

const number = (v: number | null) =>
  v === null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const fields = Object.keys(interactions) as Interaction[]
const label = (o: ClientOrder) =>
  o.paused
    ? '已暂停'
    : o.status === 'CANCELLED' && o.paidAmountUsd !== null
      ? '已退款'
      : statuses[o.status]
const hints = {
  PENDING: '运营将与你联系并确认需求，当前无需付款。',
  QUOTING: '运营正在核对档期和价格，请等待确认。',
  PAID: '款项已确认，接下来请关注每位创作者的发布排期。',
  LIVE: '内容陆续发布中。核验通过后，运营会分批补充效果数据。',
  COMPLETED: '所有有效合作均已核验。效果数据以各条内容的统计日期为准。',
  CANCELLED: '订单已关闭。如需协助，请联系运营。',
}

function exportCsv(order: ClientOrder) {
  const rows = [
    [
      '订单号',
      '创作者代号',
      '交付状态',
      '约定日期 UTC',
      '统计日 UTC',
      '曝光',
      ...Object.values(interactions),
    ],
    ...order.items.map((i) => [
      order.orderNo,
      i.publicId,
      steps[i.deliveryStatus],
      i.scheduledFor,
      i.report?.measuredOn,
      i.report?.impressions,
      ...fields.map((k) => i.report?.[k]),
    ]),
  ]
  const csv = rows
    .map((row) =>
      row
        .map(
          (v) =>
            '"' +
            String(v ?? '')
              .replace(/^[=+@-]/, "'$&")
              .replaceAll('"', '""') +
            '"',
        )
        .join(','),
    )
    .join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = order.orderNo + '-report.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function Results({
  order: o,
  demo,
  signedIn = false,
}: {
  order: ClientOrder
  demo: boolean
  signedIn?: boolean
}) {
  const m = summarize(o)
  const path = ['PENDING', 'QUOTING', 'PAID', 'LIVE', 'COMPLETED'] as const
  const current = path.findIndex((s) => s === o.status)
  return (
    <article className="campaignSheet">
      <section className="box orderIntro">
        <div className="line">
          <small>
            {o.stripe ? '正式托管 · ' : demo ? '模拟订单 · ' : ''}
            {o.orderNo} · {o.createdOn} 提交
          </small>
          <span className="chip">{label(o)}</span>
        </div>
        <h2>{o.brandName}</h2>
        <p>
          {o.paused
            ? '履约已暂停，请联系运营确认下一步。'
            : o.stripe?.ready
              ? '报价已锁定，请核对下方收款信息。'
              : hints[o.status]}
        </p>
        {current >= 0 && (
          <ol className="clientSteps">
            {path.map((s, index) => (
              <li
                key={s}
                className={current >= index ? 'done' : ''}
                aria-current={current === index ? 'step' : undefined}
              >
                <span>{index < current || current === 4 ? <Check size={13} /> : index + 1}</span>
                {statuses[s]}
              </li>
            ))}
          </ol>
        )}
        <dl className="orderMoney">
          <div>
            <dt>品牌预算</dt>
            <dd>{usd(o.targetBudgetUsd)}</dd>
          </div>
          <div>
            <dt>总报价</dt>
            <dd>{o.quotedTotalUsd === null ? '待核价' : usd(o.quotedTotalUsd)}</dd>
          </div>
          <div>
            <dt>{o.status === 'CANCELLED' && o.paidAmountUsd !== null ? '已退款' : '已核款'}</dt>
            <dd>{o.paidAmountUsd === null ? '—' : usd(o.paidAmountUsd)}</dd>
          </div>
        </dl>
        {signedIn && o.stripe && <BuyerPayment key={o.stripe.id ?? o.orderNo} order={o} />}
        {o.billing && (
          <div className="sub">
            <strong>结算进度</strong>
            <p>
              已退 {usdCents(o.billing.refunded)} · 待退 {usdCents(o.billing.pending)} · 争议中{' '}
              {o.billing.disputes} 项 {o.billing.stopped ? ' · 整单止付' : ''}
            </p>
            <p>
              {o.billing.invoiceEligible
                ? signedIn
                  ? '可在下方核对账单资料。'
                  : '请登录下单账号后查看商业账单。'
                : o.stripe
                  ? '请通过 Stripe 查看原始收据。'
                  : '此渠道仅支持历史对账。'}
              如需申诉，请向运营提供订单号、达人代号和交付凭证。
            </p>
            {signedIn && o.billing.invoiceEligible && (
              <BuyerInvoice key={o.orderNo} orderNo={o.orderNo} />
            )}
          </div>
        )}
      </section>
      {o.orderNo !== 'XS-DEMO' && (
        <OrderXNotices key={o.orderNo} orderNo={o.orderNo} closed={o.status === 'CANCELLED'} />
      )}
      <section className="box clientReport">
        <div className="line">
          <h3>投放效果报告</h3>
          <div className="flexrow reportTools">
            <button className="secondary" onClick={() => exportCsv(o)}>
              <Download size={14} />
              导出 CSV
            </button>
            <button className="secondary" onClick={() => window.print()}>
              <Printer size={14} />
              打印 / PDF
            </button>
          </div>
        </div>
        <p>
          {demo ? '模拟数据' : '运营核验后人工录入'} · 已覆盖 {m.coverage} / {m.total} 项合作
        </p>
        <dl className="reportStats">
          <div>
            <dt>累计曝光</dt>
            <dd>{number(m.impressions)}</dd>
          </div>
          <div>
            <dt>互动次数</dt>
            <dd>{number(m.actions)}</dd>
          </div>
          <div>
            <dt>互动率</dt>
            <dd>{m.engagement === null ? '—' : number(m.engagement * 100) + '%'}</dd>
          </div>
          <div>
            <dt>综合 CPM</dt>
            <dd>{m.cpm === null ? '—' : '$' + number(m.cpm)}</dd>
          </div>
        </dl>
        {m.coverage ? (
          <small>
            曝光为各帖累计次数，可能包含重复浏览。互动率按点赞、回复、转发和收藏均有记录的{' '}
            {m.interactionCoverage}{' '}
            项计算。全部有效项有曝光且总曝光大于零时，按核款金额计算千次曝光成本。
          </small>
        ) : (
          <small>
            {o.paused || o.status === 'CANCELLED'
              ? '当前订单暂不展示效果数据。'
              : '尚无已核验的效果数据。缺失的指标用「—」表示。'}
          </small>
        )}
      </section>
      <section className="box clientDelivery">
        <div className="line">
          <h3>交付明细</h3>
          <small>
            已发布 {m.published} · 已核验 {m.verified} / {m.total}
          </small>
        </div>
        {o.launchDate && <p>品牌期望发布日期 {o.launchDate}（UTC）</p>}
        {o.items.map((i) => (
          <div className="delivery" key={i.publicId}>
            <div className="line">
              <div className="identity">
                <Avatar id={i.publicId} />
                <div>
                  <strong>{i.publicId.startsWith('达人 ') ? i.publicId : '创作者 ' + i.publicId}</strong>
                  <small>
                    {i.format && formats[i.format as keyof typeof formats]}
                    {i.scheduledFor && ' · 约定发布 ' + i.scheduledFor}
                  </small>
                </div>
              </div>
              <span className="chip">{steps[i.deliveryStatus]}</span>
            </div>
            {i.report && (
              <>
                <div className="line">
                  <small>统计至 {i.report.measuredOn}（UTC）</small>
                  {i.link && (
                    <a className="flexrow link" target="_blank" rel="noopener noreferrer" href={i.link}>
                      查看发布内容
                      <ArrowUpRight size={14} />
                    </a>
                  )}
                </div>
                <dl className="postStats">
                  <div>
                    <dt>曝光</dt>
                    <dd>{number(i.report.impressions)}</dd>
                  </div>
                  {fields.map((k) => (
                    <div key={k}>
                      <dt>{interactions[k]}</dt>
                      <dd>{number(i.report![k])}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </div>
        ))}
        <small>
          <ShieldCheck size={14} /> 仅展示已获授权的发布链接。日期均按 UTC 记录。
        </small>
      </section>
    </article>
  )
}

export function Orders({ demo, signedIn }: { demo: boolean; signedIn: boolean }) {
  const [orders, setOrders] = useState<ClientOrder[] | null>(null)
  const [selected, setSelected] = useState('')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [unlock, setUnlock] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api<ClientOrder[]>('orders', { signal: controller.signal })
      .then(setOrders)
      .catch((e) => {
        if (!controller.signal.aborted) setError(err(e))
      })
    return () => controller.abort()
  }, [])
  async function reload(method: 'GET' | 'POST' | 'DELETE', data?: { orderNo: string; code: string }) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (method !== 'GET')
        await api('orders', { method, body: data ? JSON.stringify(data) : undefined })
      if (method === 'DELETE') {
        setOrders([])
        setSelected('')
        setQuery('')
        setNotice('本浏览器中的订单访问权限已清除。')
        return
      }
      const fresh = await api<ClientOrder[]>('orders')
      setOrders(fresh)
      if (data) {
        setQuery('')
        setSelected(data.orderNo.trim().toUpperCase())
        setUnlock(false)
        setNotice('已在本浏览器中恢复访问。')
      }
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  const list = (orders ?? []).filter((o) =>
    (o.brandName + ' ' + o.orderNo).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const current = list.find((o) => o.orderNo === selected) ?? list[0]
  return (
    <>
      <header>
        <div className="wrap top">
          <HomeLink />
          <div className="right">
            {signedIn && <InboxBell />}
            <Link href={demo ? '/deals#orders' : '/deals'} className="link">
              {demo ? '自助订单' : '达人预约'}
            </Link>
            <Link href="/" className="link flexrow">
              <ArrowLeft size={15} />
              返回广场
            </Link>
          </div>
        </div>
      </header>
      <main className="wrap clientOrders">
        <div className="line centerHeading">
          <div>
            <h1>我的投放</h1>
            <p>{demo ? '演示模式 · ' : ''}查看报价、合作进度与交付成果</p>
          </div>
          <div className="flexrow">
            {demo && (
              <Link href="/orders/example" className="secondary">
                <ClipboardList size={16} />
                示例报告
              </Link>
            )}
            {!!orders?.length && (
              <button
                className="secondary"
                onClick={() => {
                  setUnlock(!unlock)
                  setError('')
                }}
              >
                <KeyRound size={16} />
                凭码查单
              </button>
            )}
            <button
              className="icon"
              aria-label="刷新订单"
              disabled={busy || (!orders && !error)}
              onClick={() => reload('GET')}
            >
              <RefreshCw size={17} />
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="clientError">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="clientNotice">
            {notice}
          </p>
        )}
        {orders && (unlock || !orders.length) && (
          <form
            className="box form recover"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              void reload('POST', { orderNo: String(f.get('orderNo')), code: String(f.get('code')) })
            }}
          >
            <strong className="flexrow">
              <KeyRound size={17} />
              用回执查询订单
            </strong>
            <div className="recoverInputs">
              <label>
                订单号
                <input name="orderNo" placeholder="XS-…" required maxLength={24} autoComplete="off" />
              </label>
              <label>
                查询码
                <input
                  name="code"
                  type="password"
                  required
                  maxLength={80}
                  autoComplete="off"
                  placeholder="粘贴提交成功时保存的查询码"
                />
              </label>
              <button className="primary" disabled={busy}>
                查看订单
              </button>
            </div>
            <small>
              {signedIn
                ? '请用提交时的账号查单。退出或重新登录后需再次输入查询码。'
                : '本浏览器最多保留 30 天访问权限。登录公测账号前请保存查询码。'}
              若未保存查询码，请联系运营核实身份后补发。
            </small>
          </form>
        )}
        {!orders && !error && <p>正在读取订单…</p>}
        {orders && !orders.length && (
          <section className="box empty noOrders">
            <ClipboardList size={35} />
            <h2>本浏览器暂无订单</h2>
            <p>新提交的订单会自动出现在这里。已有回执可在上方查单。</p>
            <Link href="/" className="secondary">
              去达人广场
            </Link>
          </section>
        )}
        {!!orders?.length && (
          <div className="orderLayout">
            <aside>
              <div className="findOrders">
                <Search size={15} />
                <input
                  type="search"
                  aria-label="搜索订单"
                  placeholder="搜索品牌或订单号"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <div className="orderChoices">
                {list.map((o) => (
                  <button
                    key={o.orderNo}
                    aria-pressed={current?.orderNo === o.orderNo}
                    onClick={() => setSelected(o.orderNo)}
                  >
                    <span className="line">
                      <strong>{o.brandName}</strong>
                      <ChevronRight size={15} />
                    </span>
                    <small>{o.orderNo}</small>
                    <span className="line">
                      <span>{label(o)}</span>
                      <small>{o.createdOn}</small>
                    </span>
                  </button>
                ))}
              </div>
              {!list.length && <p>没有匹配的订单</p>}
              <button
                className="link forget"
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      '将清除本浏览器的全部订单访问权限。请先保存各单查询码。订单仍会保留，确定继续？',
                    )
                  )
                    void reload('DELETE')
                }}
              >
                清除本机访问权限
              </button>
            </aside>
            {current && <Results order={current} demo={demo} signedIn={signedIn} />}
          </div>
        )}
      </main>
    </>
  )
}
