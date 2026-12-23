'use client'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { InboxBell } from './inbox'
import { inboxLink } from '@/domain/notices'
import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, RefreshCw, Store, ClipboardList } from 'lucide-react'
import { topics, discovery, type Desk } from '@/contracts/deals'
import { actions, type Role } from '@/domain/deals'
import { HomeLink } from '../art'
import { api, err } from '../common'
import { CreatorHome, Calculator, Shelf } from './offers'
import { ReviewQueue } from './reviews'
import { OrderCard } from './order'
import './deals.css'

type View = Exclude<Role, 'system'>
const title = { brand: '达人预约', creator: '达人工作台', operator: '达人审核与历史单' }
function Pager({ page, total, change }: { page: number; total: number; change: (p: number) => void }) {
  if (total <= 1 && page === 1) return null
  return (
    <div className="ds-pager">
      <button
        className="icon"
        aria-label="上一页"
        disabled={page === 1}
        onClick={() => change(page - 1)}
      >
        <ArrowLeft size={16} />
      </button>
      <small>
        {page} / {total}
      </small>
      <button
        className="icon"
        aria-label="下一页"
        disabled={page >= total}
        onClick={() => change(page + 1)}
      >
        <ArrowRight size={16} />
      </button>
    </div>
  )
}
export function DealWorkspace({ role }: { role: View }) {
  const buyer = role === 'brand',
    ops = role === 'operator'
  const root = ops ? 'admin/deals' : 'deals'
  const params = useSearchParams()
  const focus = params.get('order')
  const store = buyer && !focus ? params.get('store') : null
  const [filters, setFilters] = useState('')
  const market = store ? '&store=' + encodeURIComponent(store) : filters
  const endpoint =
    root + '?role=' + role + (focus ? '&order=' + encodeURIComponent(focus) : buyer ? market : '')
  const [data, set] = useState<Desk | null>(null),
    [error, fail] = useState(''),
    [message, notify] = useState(''),
    [busy, lock] = useState(false)
  const [orders, show] = useState(!buyer)
  const filtered = !!market && !focus && buyer
  function applyMarket(topic?: string, keyword?: string) {
    const checked = discovery.safeParse({
      topic: topic || undefined,
      keyword: keyword?.trim() || undefined,
    })
    if (!checked.success) {
      fail('请检查领域和关键词，仅支持 32 个字符以内的文字、数字和常用标点。')
      return
    }
    const q = new URLSearchParams()
    if (checked.data.topic) q.set('topic', checked.data.topic)
    if (checked.data.keyword) q.set('keyword', checked.data.keyword)
    fail('')
    const next = q.size ? '&' + q.toString() : ''
    if (store) window.history.replaceState(null, '', '/deals#market')
    if (next === market) void refresh(1, 1)
    else {
      lock(true)
      setFilters(next)
    }
  }
  const load = useCallback(
    async (page = 1, orderPage = 1) => {
      const result = await api<Desk>(endpoint + '&page=' + page + '&orderPage=' + orderPage)
      set(result)
    },
    [endpoint],
  )
  function handle(e: unknown) {
    const problem = e as { status: number; code?: string }
    if (problem.status === 401 || (problem.status === 403 && problem.code !== 'X_IDENTITY')) set(null)
    fail(err(e))
  }
  useEffect(() => {
    const sync = () => show(!!focus || !buyer || window.location.hash === '#orders')
    window.addEventListener('hashchange', sync)
    sync()
    let active = true
    api<Desk>(endpoint)
      .then((d) => {
        if (active) {
          set(d)
          lock(false)
        }
      })
      .catch((e) => {
        if (active) {
          lock(false)
          handle(e)
        }
      })
    return () => {
      active = false
      window.removeEventListener('hashchange', sync)
    }
  }, [buyer, focus, endpoint])
  async function refresh(page = data?.page, orderPage = data?.orderPage) {
    lock(true)
    fail('')
    notify('')
    try {
      await load(page, orderPage)
    } catch (e) {
      handle(e)
    } finally {
      lock(false)
    }
  }
  async function send(input: object) {
    if (!data || busy) return false
    lock(true)
    fail('')
    notify('')
    try {
      await api(root, { method: 'POST', body: JSON.stringify(input), headers: { 'x-csrf': data.csrf } })
      window.dispatchEvent(new Event('hub:inbox'))
      const placed = 'action' in input && input.action === 'place'
      if (placed) {
        window.location.hash = 'orders'
        show(true)
      }
      try {
        await load(data.page, 1)
        notify(
          placed ? '已模拟付款，等待达人接单。可在订单中预览商业账单样张。' : '已保存，记录已更新。',
        )
      } catch {
        set(null)
        fail('操作已提交，请刷新查看最新记录。')
      }
      return true
    } catch (e) {
      handle(e)
      if ((e as { status: number }).status === 409) await load(data.page, data.orderPage).catch(handle)
      return false
    } finally {
      lock(false)
    }
  }
  const controls = { busy, error, send }
  const pending = data?.orders.filter((o) =>
    actions(o, role).some((a) => !['cancel', 'open'].includes(a)),
  ).length
  return (
    <div className="ds">
      <header>
        <div className="wrap top">
          <HomeLink />
          <div className="right">
            {data && <InboxBell operator={ops} />}
            {ops ? (
              <Link href="/admin" className="link">
                运营工作台
              </Link>
            ) : (
              <>
                <Link href="/" className="ds-home">
                  达人广场
                </Link>
                <Link href="/deals" aria-current={buyer ? 'page' : undefined}>
                  达人预约
                </Link>
                <Link href="/creator" aria-current={!buyer ? 'page' : undefined}>
                  达人工作台
                </Link>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="wrap">
        <div className="ds-row ds-title">
          <div>
            <h1>{title[role]}</h1>
            <p>
              {buyer
                ? '按内容领域和简介筛选创作者，查看报价和档期。'
                : ops
                  ? '审核达人入驻申请，核对订单记录与纠纷。'
                  : '各地区、各领域创作者均可申请。报价只填期望到手金额，平台服务费由品牌另付。'}
            </p>
          </div>
          <button className="secondary" disabled={busy} aria-label="刷新" onClick={() => refresh()}>
            <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
            刷新
          </button>
        </div>
        <div className="ds-banner">
          <i />
          {data?.demo ? (
            '演示环境 · 模拟交易，不实际收款、退款或提现'
          ) : ops ? (
            <>
              正式合作需求请在{' '}
              <Link href="/admin?tab=orders" className="link">
                投放订单
              </Link>{' '}
              核实授权并接单。
            </>
          ) : buyer ? (
            '提交需求不扣款。运营核实收款资格、档期和报价后，品牌本人在「我的投放」核对含税美元报价，通过 Stripe 付款。'
          ) : (
            '正式合作由运营对接。请在平台内确认合作，并通过 Stripe 完成收款认证。'
          )}
        </div>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {message && (
          <div role="status" className="ds-good">
            {message}
          </div>
        )}
        {!data ? (
          error ? (
            <Link className="link" href={ops ? '/admin' : '/beta'}>
              返回登录 →
            </Link>
          ) : (
            <p>正在读取记录…</p>
          )
        ) : (
          <>
            {focus && (
              <Link className="link flexrow" href={inboxLink(role)}>
                <ArrowLeft size={15} />
                返回全部订单
              </Link>
            )}
            {!focus && buyer && (
              <div className="ds-tabs">
                <a href="#market" className={!orders ? 'selected' : ''}>
                  <Store size={16} />
                  可约达人
                </a>
                {(data.demo || data.orders.length > 0) && (
                  <a href="#orders" className={orders ? 'selected' : ''}>
                    <ClipboardList size={16} />
                    {data.demo ? '自助订单' : '历史体验单'}
                  </a>
                )}
                <Link className="link" href="/orders">
                  我的投放 →
                </Link>
              </div>
            )}
            {!focus && ops && <ReviewQueue key={data.csrf} csrf={data.csrf} snapshot={data} />}
            {!focus && role === 'creator' && <CreatorHome data={data} {...controls} />}
            {!focus && !orders && buyer ? (
              <>
                {data.demo && !store && <Calculator />}
                <div className="ds-row">
                  <h2>{store ? '达人报价与档期' : '可预约的达人'}</h2>
                  <small>
                    {data.demo ? '每单一位达人 · 按原币结算' : '每次预约一位达人 · 价格仅供参考'}
                  </small>
                </div>
                {store ? (
                  <button className="link" onClick={() => applyMarket()}>
                    查看全部可约达人 →
                  </button>
                ) : (
                  <form
                    key={market}
                    className="ds-discovery"
                    role="search"
                    onSubmit={(e) => {
                      e.preventDefault()
                      const f = new FormData(e.currentTarget)
                      applyMarket(String(f.get('topic') || ''), String(f.get('keyword') || ''))
                    }}
                    onReset={() => applyMarket()}
                  >
                    <select
                      name="topic"
                      aria-label="内容领域"
                      defaultValue={new URLSearchParams(market).get('topic') ?? ''}
                    >
                      <option value="">全部领域</option>
                      {topics.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                    <input
                      name="keyword"
                      type="search"
                      aria-label="简介关键词"
                      defaultValue={new URLSearchParams(market).get('keyword') ?? ''}
                      maxLength={32}
                      placeholder="搜内容方向或简介，如徒步、探店"
                    />
                    <button className="primary" type="submit" disabled={busy}>
                      筛选
                    </button>
                    <button className="link" type="reset" disabled={busy}>
                      清空
                    </button>
                  </form>
                )}
                <Shelf data={data} {...controls} />
                {data.marketMessage && (
                  <p role="status" className="ds-card">
                    {data.marketMessage}
                  </p>
                )}
                {!data.marketMessage && !data.listings.length && (
                  <section className="ds-empty">
                    <Store />
                    <h2>
                      {store ? '该达人暂不可预约' : filtered ? '没有匹配的创作者' : '暂无达人上架'}
                    </h2>
                    <p>
                      {store
                        ? '达人可能已暂停接单、档期已结束或资料正在复审。'
                        : filtered
                          ? '试试其他关键词，或清空筛选查看全部领域。'
                          : '达人提交资料并通过审核后会出现在这里。'}
                    </p>
                    <Link className="link" href="/creator">
                      成为首批达人 →
                    </Link>
                  </section>
                )}
                <Pager page={data.page} total={data.pages} change={(v) => refresh(v, 1)} />
              </>
            ) : !data.demo && !focus && !data.orders.length ? (
              buyer ? (
                <Link className="link" href="/orders">
                  查看正式合作进度与付款 →
                </Link>
              ) : null
            ) : (
              <>
                <div className="ds-row">
                  <h2>
                    {!data.demo
                      ? '历史体验单 · 模拟交易'
                      : ops
                        ? '订单与纠纷'
                        : buyer
                          ? '我的自助单'
                          : '合作邀请与订单'}
                  </h2>
                  <small>本页待处理 {pending} 单</small>
                </div>
                {data.orders.map((o) => (
                  <OrderCard key={o.id + ':' + o.version} o={o} role={role} {...controls} />
                ))}
                {!data.orders.length && (
                  <section className="ds-empty">
                    <ClipboardList />
                    <h2>{focus ? '订单不存在或当前账号无权查看' : '暂无订单'}</h2>
                    {focus ? null : buyer ? (
                      <a className="link" href="#market">
                        去选择达人 →
                      </a>
                    ) : (
                      <p>新的订单会显示在这里。</p>
                    )}
                  </section>
                )}
                <Pager
                  page={data.orderPage}
                  total={data.orderPages}
                  change={(v) => refresh(data.page, v)}
                />
              </>
            )}
          </>
        )}
      </main>
    </div>
  )
}
