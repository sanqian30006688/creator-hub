'use client'
import { discoveryPrice, portraitId, StoreAction } from './discovery'
import { cartEligible } from '@/domain/catalog'
import type { Features } from '@/domain/modes'
import { useState, useRef } from 'react'
import Link from 'next/link'
import { ArrowRight, CheckCircle2, Plus, Sparkles, Trash2, ShoppingBag } from 'lucide-react'
import { formatMoney as usd, range } from '@/domain/metrics'
import { type Card, type Match, suggest, total } from '@/domain/catalog'
import { api, err, Panel } from './common'
import { ReceiptCode } from './receipt'
import { Avatar } from './art'
export type Brief = { description: string; productUrl: string; budgetUsd: number }
const example = '开源代码审查助手，帮助小型研发团队在合并前发现重复逻辑并生成修改建议。'
export function Matcher({
  services,
  brief,
  setBrief,
  match,
  setMatch,
  cartRows,
  add,
  open,
  toggle,
}: {
  services: Features
  brief: Brief
  setBrief: (b: Brief) => void
  match: Match | null
  setMatch: (m: Match | null) => void
  cartRows: Card[]
  add: (ids: string[]) => void
  open: (c: Card) => void
  toggle: (id: string) => void
}) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const rows = match?.ranked.map((r) => r.creator) ?? []
  const { suggestedIds, remainingUsd } = suggest(brief.budgetUsd, cartRows, rows)
  const has = (id: string) => cartRows.some((c) => c.publicId === id)
  const all = rows.filter((c) => cartEligible(c) && !has(c.publicId))
  const sum = total([...cartRows, ...all])
  function change(v: Partial<Brief>) {
    setBrief({ ...brief, ...v })
    setMatch(null)
    setError('')
  }
  return (
    <section className="matchPage">
      <div className="matchIntro">
        <div className="sicon">
          <Sparkles />
        </div>
        <h1>AI 智能选人</h1>
        <p>写下品牌、受众和合作计划，按内容领域和预算寻找合适的创作者。</p>
      </div>
      <form
        className="box form"
        onSubmit={async (e) => {
          e.preventDefault()
          setError('')
          setBusy(true)
          try {
            setMatch(
              await api<Match>('ai/match', {
                method: 'POST',
                body: JSON.stringify({
                  ...brief,
                  productUrl: brief.productUrl || undefined,
                  description: brief.description || undefined,
                  cartIds: cartRows.map((c) => c.publicId),
                }),
              }),
            )
          } catch (e) {
            setError(err(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <div className="line">
          <label htmlFor="summary">合作简介</label>
          <button
            type="button"
            className="link"
            onClick={() =>
              change({
                description:
                  services.mode === 'demo'
                    ? example
                    : '我们是户外品牌，想邀请旅行和摄影创作者试用新款背包，分享徒步路线和收纳体验。',
                productUrl: '',
                budgetUsd: 1000,
              })
            }
          >
            填入示例
          </button>
        </div>
        <textarea
          required={(!services.web && services.mode === 'direct') || !brief.productUrl}
          minLength={10}
          maxLength={2000}
          id="summary"
          value={brief.description}
          onChange={(e) => change({ description: e.target.value })}
          rows={4}
          placeholder="例如，想请旅行和摄影创作者试用轻量背包，分享周末徒步体验…"
        />
        <div className="pair">
          <label>
            {!services.web && services.mode === 'direct'
              ? '品牌官网（选填）'
              : '品牌官网（与简介任选一项）'}
            <input
              type="url"
              placeholder="https://"
              value={brief.productUrl}
              onChange={(e) => change({ productUrl: e.target.value })}
            />
          </label>
          <label>
            预算上限（美元）
            <input
              type="number"
              min={1}
              max={1000000}
              required
              value={brief.budgetUsd || ''}
              onChange={(e) => change({ budgetUsd: Number(e.target.value) })}
            />
          </label>
        </div>
        <small>
          预算以美元计。预约按含服务费的最低报价匹配，人民币仅作折算比较。托管按达人报酬匹配，费用另计。
        </small>
        <small>
          {services.mode === 'demo'
            ? '演示模式按本地规则匹配，不会读取网站或调用外部模型。'
            : (services.web ? '未填写简介时会读取官网。' : '请填写合作简介，官网读取已关闭。') +
              (services.claude
                ? '提交后将使用 Claude 分析产品与获准的候选资料，请勿填写敏感信息。'
                : '当前按赛道、语言与报价筛选。')}
        </small>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          <Sparkles size={17} />
          {busy ? '正在选人…' : '开始匹配'}
        </button>
      </form>
      {match && (
        <div className="results">
          <h2>推荐创作者 · {rows.length} 位</h2>
          {match.mode !== 'demo' && (
            <p>
              {match.mode === 'rules' ? '按筛选条件排序' : 'Claude 辅助排序'} · {match.product.summary}
            </p>
          )}
          {match.warnings.map((t) => (
            <p key={t}>{t}</p>
          ))}
          {match.emptyReason === 'NO_CREATORS' ? (
            <p>
              目前还没有上架的创作者。请稍后再来，或
              <Link className="link" href="/beta">
                告诉我们想合作的赛道
              </Link>
              。
            </p>
          ) : !rows.length ? (
            <p>
              {match.emptyReason === 'NO_PRICES'
                ? '目前没有可用于自动匹配的有效报价。你可以前往广场'
                : '暂时没有符合条件的创作者。可以调整预算或'}
              <Link className="link" href="/">
                手动选人
              </Link>
              。
            </p>
          ) : (
            <>
              {rows.some(cartEligible) && (
                <div className="box">
                  <strong>{match.product.sellingPoints.join(' · ')}</strong>
                  <p>
                    {remainingUsd === null
                      ? '投放车中有待询价项，请先人工核价。'
                      : remainingUsd < 0
                        ? '投放车已超出预算 ' + usd(-remainingUsd)
                        : !suggestedIds.length
                          ? (all.length ? '暂无可新增的预算内组合' : '可投放的托管达人已加入投放车') +
                            '，剩余预算 ' +
                            usd(remainingUsd)
                          : '建议新增 ' +
                            suggestedIds.length +
                            ' 位，按报价上限计算，加入后剩余 ' +
                            usd(remainingUsd)}
                  </p>
                  <div className="flexrow">
                    <button
                      disabled={!suggestedIds.length}
                      className="primary"
                      onClick={() => add(suggestedIds)}
                    >
                      加入预算内组合
                    </button>
                    <button
                      className="secondary"
                      disabled={!all.length}
                      onClick={() => {
                        if (
                          (!sum.unknown && sum.max <= brief.budgetUsd) ||
                          confirm(
                            '已知报价上限 ' +
                              usd(sum.max) +
                              '，' +
                              (sum.unknown
                                ? '另有待询价项目。'
                                : '超出预算 ' + usd(sum.max - brief.budgetUsd) + '。') +
                              '确认全部加入？',
                          )
                        )
                          add(all.map((c) => c.publicId))
                      }}
                    >
                      全部加入
                    </button>
                  </div>
                </div>
              )}
              {rows.some((c) => c.store) && (
                <p>
                  可单独预约达人，提交需求不扣款。运营核实档期和报价后，由品牌确认付款。
                  {rows.some((c) => c.own) && '本人卡片仅供预览。'}
                </p>
              )}
              {match.ranked.map(({ creator: c, format, reason }) => (
                <article className="box" key={c.publicId}>
                  <div className="line">
                    <button className="identity" onClick={() => open(c)}>
                      <Avatar id={portraitId(c)} />
                      <span>
                        {c.displayName}
                        <small>
                          {c.store ? '达人预约' : c.style} ·{' '}
                          {{ THREAD: '长帖', POST: '单帖', VIDEO: '视频' }[format]}
                        </small>
                      </span>
                    </button>
                    {!cartEligible(c) ? (
                      <StoreAction card={c} />
                    ) : (
                      <button className="add" onClick={() => toggle(c.publicId)}>
                        {has(c.publicId) ? (
                          '已加入'
                        ) : (
                          <>
                            <Plus />
                            加入投放车
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <p>{reason}</p>
                  <div className="line">
                    <strong>{discoveryPrice(c)}</strong>
                    <small>
                      {c.own
                        ? '本人不可下单'
                        : c.store
                          ? '品牌应付 · 含服务费'
                          : suggestedIds.includes(c.publicId)
                            ? '预算内组合'
                            : has(c.publicId)
                              ? '投放车中'
                              : remainingUsd !== null && c.price && c.price.maxUsd > remainingUsd
                                ? '加入后超出 ' + usd(c.price.maxUsd - remainingUsd)
                                : '备选'}
                    </small>
                  </div>
                </article>
              ))}
            </>
          )}
        </div>
      )}
    </section>
  )
}
type Receipt = { orderNo: string; contactEmailMasked: string; code?: string }
export function Cart({
  services,
  brief,
  match,
  cartRows,
  missing,
  ids,
  save,
  close,
  refreshCart,
}: {
  services: Features
  brief: Brief
  match: Match | null
  cartRows: Card[]
  missing: string[]
  ids: string[]
  save: (ids: string[]) => void
  close: () => void
  refreshCart: () => Promise<void>
}) {
  const [form, setForm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [budget, setBudget] = useState(brief.budgetUsd)
  const previous = useRef({ json: '', key: '', proof: '' })
  const sum = total(cartRows),
    ack = sum.max > budget || !!sum.unknown
  function remove(id: string) {
    save(ids.filter((i) => i !== id))
  }
  return (
    <Panel
      title={receipt ? '需求已提交' : form ? '提交投放需求' : '投放车 · ' + ids.length}
      close={close}
    >
      {receipt ? (
        <div className="panelbody empty">
          <CheckCircle2 size={46} />
          <h2>{receipt.orderNo}</h2>
          <p>运营将通过 {receipt.contactEmailMasked} 联系你确认报价，当前无需付款。</p>
          <small>
            {services.mode === 'demo'
              ? '这是一笔演示订单，不会发送邮件。'
              : '需求已保存到运营后台，待人工核价。尚未发送邮件或扣款。'}
          </small>
          {receipt.code && <ReceiptCode code={receipt.code} orderNo={receipt.orderNo} />}
          <small>在「我的投放」中可为本单开启 X 私信提醒。</small>
          <Link href="/orders" className="primary">
            查看我的投放 <ArrowRight size={16} />
          </Link>
          <button className="link" onClick={close}>
            完成
          </button>
        </div>
      ) : !ids.length ? (
        <div className="panelbody empty">
          <ShoppingBag size={44} />
          <p>投放车里还没有创作者</p>
          <button className="secondary" onClick={close}>
            继续选人
          </button>
        </div>
      ) : (
        <>
          <div className="panelbody">
            {missing.map((id) => (
              <div key={id} className="line error">
                该创作者已下架或不可加入托管投放车 <button onClick={() => remove(id)}>移除</button>
              </div>
            ))}
            {cartRows.map((c) => (
              <div className="cartrow" key={c.publicId}>
                <Avatar id={c.publicId} size={38} />
                <span>
                  {c.displayName}
                  <small>{c.style}</small>
                </span>
                <b>{range(c.price)}</b>
                <button
                  className="icon"
                  aria-label={'移除' + c.publicId}
                  onClick={() => remove(c.publicId)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
            <div className="note">
              <div className="line">
                <span>{sum.unknown ? '已知达人报酬小计' : '预计达人报酬'}</span>
                <strong>
                  {range(cartRows.length > sum.unknown ? { minUsd: sum.min, maxUsd: sum.max } : null)}
                </strong>
              </div>
              <p>托管服务费和适用税费由品牌另付。请填写包含这些费用的总预算，最终报价确认后再付款。</p>
              {!!sum.unknown && <p>{sum.unknown} 位待人工询价</p>}
              <div className="line">
                <span>
                  参考曝光合计
                  {sum.coverage > 0 && ' · 已覆盖 ' + sum.coverage + ' / ' + cartRows.length + ' 位'}
                </span>
                <strong>{sum.views?.toLocaleString('en-US') ?? '—'}</strong>
              </div>
            </div>
            <small>
              {sum.views === null
                ? '所选创作者暂无可用的曝光数据。'
                : '仅合计有数据的创作者的单帖曝光中位数，不代表独立用户或保量承诺。'}
            </small>
            {form && (
              <form
                id="checkout"
                className="form"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (busy) return
                  const fields = Object.fromEntries(
                    [...new FormData(e.currentTarget)].filter(([, v]) => v !== ''),
                  )
                  const json = JSON.stringify({
                    ...fields,
                    targetBudgetUsd: budget,
                    matchId: match?.matchId,
                    acceptManualQuote: fields.acceptManualQuote === 'on',
                    items: cartRows.map(({ publicId, version }) => ({ publicId, version })),
                  })
                  if (previous.current.json !== json)
                    previous.current = { json, key: crypto.randomUUID(), proof: crypto.randomUUID() }
                  setBusy(true)
                  setError('')
                  try {
                    const result = await api<Receipt>('campaigns', {
                      method: 'POST',
                      body: json,
                      headers: {
                        'Idempotency-Key': previous.current.key,
                        'x-receipt-proof': previous.current.proof,
                      },
                    })
                    setReceipt(result)
                    save([])
                  } catch (e) {
                    setError(err(e))
                    if ((e as { code: string }).code === 'CART_CHANGED') {
                      await refreshCart().catch(() => setError('请重新打开投放车'))
                    }
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <h3>品牌与合作内容</h3>
                <div className="pair">
                  <label>
                    品牌名称
                    <input name="brandName" maxLength={80} required />
                  </label>
                  <label>
                    总预算（美元）
                    <input
                      type="number"
                      min={1}
                      max={1000000}
                      value={budget || ''}
                      required
                      onChange={(e) => setBudget(Number(e.target.value))}
                    />
                  </label>
                </div>
                <label>
                  合作简介（与官网任选一项）
                  <textarea
                    rows={3}
                    minLength={10}
                    maxLength={2000}
                    name="description"
                    defaultValue={brief.description}
                  />
                </label>
                <label>
                  品牌官网
                  <input
                    type="url"
                    name="productUrl"
                    placeholder="https://"
                    defaultValue={brief.productUrl}
                  />
                </label>
                <label>
                  联系邮箱
                  <input name="contactEmail" type="email" required />
                </label>
                <div className="pair">
                  <label>
                    X 账号（选填）
                    <input name="contactTwitter" placeholder="@username" />
                  </label>
                  <label>
                    发布日期（选填）
                    <input type="date" min={new Date().toISOString().slice(0, 10)} name="launchDate" />
                  </label>
                </div>
                {ack && (
                  <label className="ack">
                    <input type="checkbox" name="acceptManualQuote" required />
                    {sum.unknown ? '有待询价项' : '预计超出预算 ' + usd(sum.max - budget)}
                    ，我接受人工核价
                  </label>
                )}
              </form>
            )}
          </div>
          <div className="panelbottom actions">
            {error && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
            {form ? (
              <button
                key="submit"
                className="primary"
                form="checkout"
                type="submit"
                disabled={busy || !!missing.length}
              >
                {busy ? '正在提交…' : '确认提交需求'}
              </button>
            ) : (
              <button
                key="next"
                disabled={!!missing.length}
                className="primary"
                onClick={() => setForm(true)}
              >
                填写投放需求 <ArrowRight size={16} />
              </button>
            )}
          </div>
        </>
      )}
    </Panel>
  )
}
