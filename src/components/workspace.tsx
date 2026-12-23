'use client'
import { discoveryPrice, portraitId, StoreAction } from './discovery'
import { cartEligible } from '@/domain/catalog'
import { modeTitle, type Features } from '@/domain/modes'
import { useEffect, useState, useRef } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  UserRound,
  ArrowDownWideNarrow,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronsUpDown,
  Compass,
  ClipboardList,
  Globe2,
  LayoutGrid,
  List,
  Plus,
  Settings2,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react'
import { day, languages, niches, percent } from '@/domain/metrics'
import { filterCards, type Match, type Card } from '@/domain/catalog'
import { Avatar, HomeLink, Trend } from './art'
import { api, err } from './common'
import { InboxBell } from './deals/inbox'
import { Sky } from './sky'
import { Cart, Matcher, type Brief } from './workflows'
import { Detail, Filters, Quality } from './detail'
function persist(key: string, ids: string[]) {
  localStorage.setItem(key, JSON.stringify({ ids, expires: Date.now() + 7 * day }))
}
const categories = Object.entries(niches)
export function Workspace({
  initial,
  services,
  matching = false,
  account,
}: {
  services: Features
  account?: string
  initial: Card[]
  matching?: boolean
}) {
  const key = 'hub-cart-v1' + (account ? '-' + account : '')
  const params = useSearchParams()
  const [cards, setCards] = useState(initial)
  const [ids, setIds] = useState<string[]>([])
  const [cart, setCart] = useState(false),
    [filters, setFilters] = useState(false)
  const [toast, setToast] = useState('')
  const [match, setMatch] = useState<Match | null>(null)
  const [brief, setBrief] = useState<Brief>({ description: '', productUrl: '', budgetUsd: 1000 })
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function notify(message: string) {
    setToast(message)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(''), 2600)
  }
  useEffect(() => {
    function restore() {
      try {
        const stored = JSON.parse(localStorage.getItem(key) || 'null')
        if (stored?.expires > Date.now() && Array.isArray(stored.ids))
          setIds(stored.ids.filter((id: unknown) => typeof id === 'string').slice(0, 20))
        else setIds([])
      } catch {
        localStorage.removeItem(key)
      }
    }
    const frame = requestAnimationFrame(restore)
    window.addEventListener('storage', restore)
    window.addEventListener('pageshow', restore)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('storage', restore)
      window.removeEventListener('pageshow', restore)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [key])
  const cartRows = ids.flatMap((id) => cards.find((c) => c.publicId === id && cartEligible(c)) ?? [])
  function save(next: string[]) {
    if (next.length > 20) return notify('一次最多选择 20 位创作者')
    setIds(next)
    persist(key, next)
  }
  function add(more: string[]) {
    if (more.some((id) => !cards.some((c) => c.publicId === id && cartEligible(c))))
      return notify('本人无法下单。预约达人请查看档期并单独提交需求')
    const next = [...new Set([...ids, ...more])]
    if (next.length > 20) return notify('一次最多选择 20 位创作者')
    save(next)
    notify('已加入投放车 · 共 ' + next.length + ' 位')
  }
  function toggle(id: string) {
    if (ids.includes(id)) {
      save(ids.filter((i) => i !== id))
      notify('已从投放车移除')
    } else add([id])
  }
  async function refreshCart() {
    if (!ids.length) return
    const { items } = await api<{ items: Card[] }>('creators?ids=' + encodeURIComponent(ids.join(',')))
    setCards((prev) => [...prev.filter((c) => !ids.includes(c.publicId)), ...items])
  }
  const [expanded, expand] = useState(false)
  const chosen = params.getAll('niche'),
    sort = params.get('sort') || 'score'
  const q = (name: string) => (params.get(name) ? Number(params.get(name)) : undefined)
  const localRows = filterCards(cards, {
    niche: chosen,
    lang: params.get('lang') || undefined,
    minViews: q('minViews'),
    minPrice: q('minPrice'),
    maxPrice: q('maxPrice'),
    minScore: q('minScore'),
    sort,
  })
  const page = Math.max(1, Number(params.get('page')) || 1)
  const query = new URLSearchParams()
  for (const k of ['niche', 'lang', 'minViews', 'minScore', 'minPrice', 'maxPrice', 'sort'])
    for (const value of params.getAll(k)) query.append(k, value)
  query.set('page', String(page))
  query.set('pageSize', '12')
  const remote = query.toString()
  const [version, retry] = useState(0)
  const [index, setIndex] = useState<{ query: string; rows: Card[]; total: number; error?: string }>()
  useEffect(() => {
    if (!account || matching) return
    const abort = new AbortController()
    api<{ items: Card[]; total: number }>('creators?' + remote, { signal: abort.signal })
      .then(({ items, total }) => {
        if (abort.signal.aborted) return
        setIndex({ query: remote, rows: items, total })
        setCards((old) => [
          ...old.filter((c) => !items.some((i) => i.publicId === c.publicId)),
          ...items,
        ])
      })
      .catch((e) => {
        if (!abort.signal.aborted) setIndex({ query: remote, rows: [], total: 0, error: err(e) })
      })
    return () => abort.abort()
  }, [account, matching, remote, version])
  const savedIds = ids.filter((id) => !cards.some((c) => c.publicId === id)).join(',')
  useEffect(() => {
    if (!account || !savedIds) return
    let active = true
    api<{ items: Card[] }>('creators?ids=' + encodeURIComponent(savedIds))
      .then(({ items }) => {
        if (active)
          setCards((old) => [...old.filter((c) => !savedIds.split(',').includes(c.publicId)), ...items])
      })
      .catch((e) => {
        if (active) setToast(err(e))
      })
    return () => {
      active = false
    }
  }, [account, savedIds])
  const filtered = account ? (index?.query === remote ? index.rows : []) : localRows
  const total = account ? (index?.total ?? 0) : filtered.length
  const grid = params.get('view') === 'grid'
  const extra = ['lang', 'minViews', 'minPrice', 'maxPrice', 'minScore'].filter((k) => params.has(k))
  const detail = params.get('creator')
  const onlyStores = !!filtered.length && filtered.every((c) => c.store)
  const setQuery = (values: Record<string, string | string[]>, push = false) => {
    const p = new URLSearchParams(params.toString())
    if (!('page' in values) && !('creator' in values) && !('view' in values)) p.delete('page')
    for (const [k, v] of Object.entries(values)) {
      p.delete(k)
      for (const i of Array.isArray(v) ? v : [v]) if (i) p.append(k, i)
    }
    const href = window.location.pathname + (p.size ? '?' + p.toString() : '')
    if (push) history.pushState({ hub: true }, '', href)
    else history.replaceState({}, '', href)
  }
  const reset = () =>
    setQuery({ niche: [], lang: '', minViews: '', maxPrice: '', minPrice: '', minScore: '' })
  function open(c: Card) {
    setQuery({ creator: c.publicId }, true)
  }
  const close = () => {
    if (history.state?.hub) history.back()
    else setQuery({ creator: '' })
  }
  return (
    <>
      <header>
        <div className="wrap top">
          <HomeLink />
          <nav>
            <Link href="/" className={matching ? '' : 'current'}>
              <Compass />
              达人广场
            </Link>
            <Link href="/match" className={matching ? 'current' : ''}>
              <Sparkles />
              AI 选人
            </Link>
          </nav>
          <div className="right">
            <span className="demo">
              <i />
              {modeTitle[services.mode]}
            </span>
            {account && <InboxBell />}
            <Link className="clientEntry" href="/orders" title="我的投放" aria-label="我的投放">
              <ClipboardList size={18} />
              <span>我的投放</span>
            </Link>
            <Link className="icon" href="/beta" title="公测账号与反馈" aria-label="公测账号与反馈">
              <UserRound size={18} />
            </Link>
            <Link className="icon" title="运营后台" aria-label="运营后台" href="/admin">
              <Settings2 />
            </Link>
            <button
              className="bag"
              onClick={() => {
                setCart(true)
                refreshCart().catch((e) => notify(err(e)))
              }}
            >
              <ShoppingBag />
              投放车<b>{ids.length}</b>
            </button>
          </div>
        </div>
      </header>
      <main className="wrap">
        {!matching ? (
          <>
            <section className="hero">
              <Sky />
              <div className="heroCopy">
                <h1>精选达人广场</h1>
                <p>
                  {services.mode === 'demo'
                    ? '对比内容表现与评论质量，找到适合你产品的 X 创作者。'
                    : '按领域、语言与预算筛选，找到适合你品牌的 X 创作者。'}
                </p>
                <Link href="/match" className="primary">
                  <Sparkles size={17} />
                  AI 智能选人 <ArrowUpRight size={16} />
                </Link>
              </div>
            </section>
            <div className="flexrow dealLinks">
              <Link href="/deals" className="secondary">
                达人预约
              </Link>
              <Link href="/creator" className="link">
                达人入驻与接单 →
              </Link>
            </div>
            <div className="tags" role="group" aria-label="内容领域，可多选">
              <button aria-pressed={!chosen.length} onClick={() => setQuery({ niche: [] })}>
                <LayoutGrid />
                全部领域
              </button>
              {categories
                .filter(([tag], i) => expanded || i < 6 || chosen.includes(tag))
                .map(([tag, label]) => (
                  <button
                    key={tag}
                    aria-pressed={chosen.includes(tag)}
                    onClick={() =>
                      setQuery({
                        niche: chosen.includes(tag) ? chosen.filter((k) => k !== tag) : [...chosen, tag],
                      })
                    }
                  >
                    {chosen.includes(tag) && <Check />}
                    {label}
                  </button>
                ))}
              <button aria-expanded={expanded} className="allTopics" onClick={() => expand(!expanded)}>
                {expanded ? '收起领域' : '更多领域'} <ChevronDown />
              </button>
            </div>
            <div className="bar">
              <h2>
                创作者列表 <span>{total}</span>
              </h2>
              <div className="controls">
                <button
                  className={'tool ' + (extra.length ? 'active' : '')}
                  onClick={() => setFilters(true)}
                >
                  <SlidersHorizontal />
                  筛选{extra.length ? ' · ' + extra.length : ''}
                </button>
                <label className="tool sort">
                  <ArrowDownWideNarrow />
                  <select
                    aria-label="排序"
                    value={sort}
                    onChange={(e) => setQuery({ sort: e.target.value })}
                  >
                    <option value="score">评论质量优先</option>
                    <option value="views">曝光量优先</option>
                    <option value="value">性价比优先</option>
                  </select>
                  <ChevronDown />
                </label>
                <div className="view">
                  <button
                    aria-label="列表视图"
                    aria-pressed={!grid}
                    onClick={() => setQuery({ view: '' })}
                  >
                    <List />
                  </button>
                  <button
                    aria-label="卡片视图"
                    aria-pressed={grid}
                    onClick={() => setQuery({ view: 'grid' })}
                  >
                    <LayoutGrid />
                  </button>
                </div>
              </div>
            </div>
            {!!extra.length && (
              <button className="clear" onClick={reset}>
                清除附加筛选 ×
              </button>
            )}
            <section className={grid ? 'roster gridCards' : 'roster'}>
              {!grid && (
                <div className="tr th">
                  <span>创作者</span>
                  <span>内容领域</span>
                  {onlyStores ? (
                    <span className="storeSummary">创作简介与档期</span>
                  ) : (
                    <>
                      <button onClick={() => setQuery({ sort: 'views' })}>
                        曝光中位数
                        <ChevronsUpDown />
                      </button>
                      <button onClick={() => setQuery({ sort: 'score' })}>
                        评论质量
                        <ChevronsUpDown />
                      </button>
                      <span>推广占比</span>
                    </>
                  )}
                  <span>{onlyStores ? '品牌应付' : '参考报价'}</span>
                  <span>操作</span>
                </div>
              )}
              {filtered.map((c) => (
                <article className="tr row" key={c.publicId} onClick={() => open(c)}>
                  <button
                    className="identity"
                    aria-label={'查看' + c.displayName}
                    onClick={(e) => {
                      e.stopPropagation()
                      open(c)
                    }}
                  >
                    <Avatar id={portraitId(c)} />
                    <span>
                      <strong>{c.displayName}</strong>
                      <small>
                        {c.store ? (
                          <>{c.style}</>
                        ) : (
                          <>
                            <Globe2 />
                            {languages[c.lang]}
                            <em>·</em>
                            {c.style}
                          </>
                        )}
                      </small>
                    </span>
                  </button>
                  <div className="category">
                    <span className={'chip ' + c.niches[0]}>{niches[c.niches[0]]}</span>
                  </div>
                  {c.store ? (
                    <div className="storeSummary">
                      <span>{c.profile}</span>
                      <small>
                        档期 {c.store.availableOn} 至 {c.store.through}
                      </small>
                    </div>
                  ) : (
                    <>
                      <div className="metric views">
                        <small>曝光中位数</small>
                        <b>{c.trueMedianViews?.toLocaleString('en-US') ?? '—'}</b>
                        <Trend values={c.trend} />
                      </div>
                      <div className="metric">
                        <small>评论质量</small>
                        <Quality score={c.realEngagementScore} />
                      </div>
                      <div className="metric ratio">
                        <small>推广占比</small>
                        {percent(c.adDensityRatio)}
                      </div>
                    </>
                  )}
                  <div className="money">
                    {discoveryPrice(c)}
                    {c.store && <small>预约参考价 · 含服务费</small>}
                  </div>
                  {!cartEligible(c) ? (
                    <StoreAction card={c} />
                  ) : (
                    <button
                      className={'add ' + (ids.includes(c.publicId) ? 'added' : '')}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggle(c.publicId)
                      }}
                    >
                      {ids.includes(c.publicId) ? (
                        <>
                          <Check />
                          已加入
                        </>
                      ) : (
                        <>
                          <Plus />
                          加入投放车
                        </>
                      )}
                    </button>
                  )}
                </article>
              ))}
              {!filtered.length && (
                <div className="empty">
                  {account && index?.query !== remote ? (
                    <p role="status">正在读取授权资料…</p>
                  ) : account && index?.error ? (
                    <>
                      <p role="alert">{index.error}</p>
                      <button className="secondary" onClick={() => retry((v) => v + 1)}>
                        重试
                      </button>
                      <Link className="link" href="/beta">
                        公测登录
                      </Link>
                    </>
                  ) : !cards.length && !query.has('niche') && services.mode === 'direct' ? (
                    <>
                      <h2>还没有上架的创作者</h2>
                      <p>欢迎各领域创作者申请入驻。品牌也可以告诉我们想合作的领域。</p>
                      <Link className="secondary" href="/creator">
                        创作者入驻
                      </Link>
                      <Link className="link" href="/beta">
                        提交需求
                      </Link>
                    </>
                  ) : (
                    <>
                      <p>没有符合条件的创作者</p>
                      <button className="secondary" onClick={reset}>
                        清空筛选
                      </button>
                    </>
                  )}
                </div>
              )}
            </section>
            {account && (page > 1 || total > 12) && (
              <div className="flexrow pager">
                <button
                  className="secondary"
                  disabled={page <= 1}
                  onClick={() => setQuery({ page: String(page - 1) }, true)}
                >
                  上一页
                </button>
                <small>第 {page} 页</small>
                <button
                  className="secondary"
                  disabled={page * 12 >= total}
                  onClick={() => setQuery({ page: String(page + 1) }, true)}
                >
                  下一页
                </button>
              </div>
            )}
            <p className="foot">
              共 {total} 位创作者 ·
              {services.mode === 'demo'
                ? '指标来自虚构样本，报价按单条常规帖估算，最终以人工核价为准。'
                : '预约参考价按原币显示，含预估品牌服务费。提交不扣款，最终以人工确认的含税美元报价为准。'}
            </p>
          </>
        ) : (
          <Matcher
            services={services}
            {...{ brief, setBrief, match, cartRows, add, open, toggle }}
            setMatch={(result) => {
              setMatch(result)
              if (result) {
                const list = result.ranked.map((r) => r.creator)
                setCards((old) => [
                  ...old.filter((c) => !list.some((i) => i.publicId === c.publicId)),
                  ...list,
                ])
              }
            }}
          />
        )}
      </main>
      {detail && (
        <Detail
          c={cards.find((c) => c.publicId === detail)}
          close={close}
          remove={ids.includes(detail)}
          toggle={() => toggle(detail)}
        />
      )}
      {filters && <Filters close={() => setFilters(false)} {...{ setQuery, reset }} />}
      {cart && (
        <Cart
          services={services}
          {...{ brief, match, cartRows, ids, save, refreshCart }}
          missing={ids.filter((id) => !cartRows.some((c) => c.publicId === id))}
          close={() => setCart(false)}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}
    </>
  )
}
