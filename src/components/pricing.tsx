'use client'
import { useState } from 'react'
import { Calculator, LockKeyhole, TriangleAlert, ArrowUpRight, Check } from 'lucide-react'
import type { AdminOrder } from '@/contracts/admin'
import { formatMoney as usd } from '@/domain/metrics'
import {
  calculatePricing,
  pricingDefaults,
  purchaseLines,
  processingOptions,
  usdCents as dollars,
  percentBps as percent,
  type PricingResult,
  type Assumptions,
  type PricingInput,
  type PricingSnapshot,
} from '@/domain/pricing'

type Field = keyof Assumptions
const controls: Record<Field, [string, number]> = {
  minutes: ['运营工时（分钟）', 60000],
  hourlyCents: ['每小时成本（美元）', 1000000],
  targetBps: ['按达人报酬加收（%）', 99],
  minimumFeeCents: ['最低服务费（美元）', 1000000],
  targetProfitCents: ['目标结余（美元）', 1000000],
  processingBps: ['支付费率（%）', 99],
  processingFixedCents: ['每笔固定手续费（美元）', 1000000],
  modelCents: ['模型用量预算（美元）', 1000000],
  overheadCents: ['每单固定分摊（美元）', 1000000],
  extraCents: ['其他成本（美元）', 1000000],
}
const keys = Object.keys(controls) as Field[]
function asFields(p: Assumptions) {
  return Object.fromEntries(keys.map((k) => [k, String(p[k] / (k === 'minutes' ? 1 : 100))])) as Record<
    Field,
    string
  >
}
function parseFields(fields: Record<Field, string>) {
  const p = { ...pricingDefaults }
  for (const k of keys) {
    const scale = k === 'minutes' ? 1 : 100
    const v = Number(fields[k])
    if (
      !fields[k].trim() ||
      !Number.isFinite(v) ||
      v < 0 ||
      v > controls[k][1] ||
      Math.abs(Math.round(v * scale) - v * scale) > 0.000001
    )
      return null
    p[k] = Math.round(v * scale)
  }
  return p
}
function price(raw: string) {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 && n <= 1000000 ? n : null
}
function Summary({ result: r, params: p }: { result: PricingResult; params: Assumptions }) {
  const { plan, costs, totals } = r
  const loss = totals && totals.profitCents < 0
  return (
    <section className="quoteSummary" aria-label="本单测算结果">
      <div className="line">
        <span>预计税前结余</span>
        <small>{r.confirmed} 人已确认成交价</small>
      </div>
      <div className="quoteNet" aria-live="polite">
        <strong className={loss ? 'error' : ''}>{totals ? dollars(totals.profitCents) : '—'}</strong>
        {totals && <span>结余率 {percent(totals.marginBps)}</span>}
      </div>
      {totals && plan && costs && (
        <div className="quoteBar" aria-hidden="true">
          <i style={{ flexGrow: plan.procurementCents }} />
          <i style={{ flexGrow: costs.operatingCents }} />
          <i style={{ flexGrow: Math.max(0, totals.profitCents) }} />
        </div>
      )}
      <dl>
        <div>
          <dt>达人报酬合计</dt>
          <dd>{plan ? dollars(plan.procurementCents) : '待补充'}</dd>
        </div>
        <div>
          <dt>品牌服务费 {totals && '· 占总价 ' + percent(totals.shareBps)}</dt>
          <dd>{totals ? dollars(totals.feeCents) : '—'}</dd>
        </div>
        <div>
          <dt>支付手续费（平台成本）</dt>
          <dd>{costs ? dollars(costs.processingCents) : '—'}</dd>
        </div>
        {!!r.taxCents && (
          <div>
            <dt>已含税额</dt>
            <dd>{dollars(r.taxCents)}</dd>
          </div>
        )}
        <div>
          <dt>运营人工 · {p.minutes} 分钟</dt>
          <dd>{dollars(r.laborCents)}</dd>
        </div>
        <div>
          <dt>模型、分摊及其他</dt>
          <dd>{dollars(p.modelCents + p.overheadCents + p.extraCents)}</dd>
        </div>
        <div>
          <dt>总支出（含达人报酬及税额）</dt>
          <dd>{totals ? dollars(totals.totalCents) : '—'}</dd>
        </div>
        <div>
          <dt>保本报价</dt>
          <dd>{plan ? usd(plan.breakEvenUsd) : '—'}</dd>
        </div>
      </dl>
      {r.missing > 0 && <small>还缺 {r.missing} 位达人的报酬，暂不计算结余。</small>}
      {totals && !loss && totals.profitCents < p.targetProfitCents && (
        <small className="quoteWarning">
          距离目标结余还差 {dollars(p.targetProfitCents - totals.profitCents)}。
        </small>
      )}
      {loss && plan && costs && (
        <div role="alert" className="quoteWarning error">
          <TriangleAlert size={16} />
          预计亏损 {dollars(-totals.profitCents)}，报价至少增加 {usd(plan.breakEvenUsd - costs.grossUsd)}{' '}
          才能保本。
        </div>
      )}
    </section>
  )
}

type Props = {
  order: AdminOrder
  busy: boolean
  demo: boolean
  live: boolean
  save: (values: Record<string, unknown>) => void
}
export function PricingPanel({ order: o, busy, demo, live, save }: Props) {
  const saved = o.pricing
  const editing = o.status === 'PENDING' || o.status === 'QUOTING'
  const active = o.items.filter((i) => i.deliveryStatus !== 'DROPPED')
  const [values, setValues] = useState(() => asFields(saved?.assumptions ?? pricingDefaults))
  const [bid, setBid] = useState(() => {
    if (o.quotedTotalUsd !== null) return String(o.quotedTotalUsd)
    return demo
      ? String(
          calculatePricing(
            null,
            active.map((i) => ({
              itemId: i.id,
              usd: i.agreedPriceUsd ?? 300,
              confirmed: i.agreedPriceUsd !== null,
            })),
            pricingDefaults,
          ).plan?.suggestedUsd ?? '',
        )
      : ''
  })
  const [prices, setPrices] = useState(() =>
    Object.fromEntries(
      active.map((i) => {
        const v = saved ? saved.lines.find((l) => l.itemId === i.id)?.usd : demo ? 300 : null
        return [i.id, String(v ?? '')]
      }),
    ),
  )
  const amount = price(bid)
  const assumptions = parseFields(values)
  const estimates = active.map((i) => ({
    itemId: i.id,
    usd: i.agreedPriceUsd ?? price(prices[i.id] ?? ''),
  }))
  const lines = purchaseLines(active, estimates)
  const result = assumptions
    ? calculatePricing(amount, lines, assumptions, o.connect?.checkout?.taxUsd ?? 0)
    : null
  const suggested = result?.plan?.suggestedUsd
  const changed =
    saved &&
    (saved.lines.length !== lines.length ||
      lines.some((l) => l.usd !== saved.lines.find((s) => s.itemId === l.itemId)?.usd))
  const over = amount !== null && amount > o.targetBudgetUsd
  const canSave = o.status === 'QUOTING'
  const setting = (k: Field) => (
    <label key={k}>
      {controls[k][0]}
      <input
        type="number"
        min={0}
        max={controls[k][1]}
        step={k === 'minutes' ? 1 : 0.01}
        required
        value={values[k]}
        onChange={(e) => setValues({ ...values, [k]: e.target.value })}
      />
    </label>
  )
  if (o.status === 'CANCELLED') return null
  if (!editing)
    return saved ? (
      <section className="quoteArchive">
        <h3>核款时的成本测算 · 仅运营可见</h3>
        <Summary result={saved.result} params={saved.assumptions} />
        <small>按核款时的达人报酬和最近一次已保存的成本参数计算。实际支出以对账为准。</small>
      </section>
    ) : null
  return (
    <form
      className="form quotePanel"
      aria-label="运营报价测算"
      onSubmit={(e) => {
        e.preventDefault()
        if (!canSave || !assumptions || !amount || busy) return
        const f = new FormData(e.currentTarget)
        const pricing: PricingInput = { ...assumptions, estimates }
        save({
          amount,
          pricing,
          summary: f.get('summary'),
          paymentLink: f.get('paymentLink') || undefined,
          reason: f.get('reason') || undefined,
          notes: f.get('notes'),
        })
      }}
    >
      <div className="line quoteTitle">
        <h3>
          <Calculator size={18} />
          报价与利润测算
        </h3>
        <small>
          <LockKeyhole size={13} /> 仅运营可见 · USD
        </small>
      </div>
      <div className="quoteGrid">
        <div className="quoteInputs">
          <label>
            品牌报价（美元）
            <input
              className="quoteAmount"
              name="amount"
              type="number"
              min={1}
              max={1000000}
              required
              value={bid}
              placeholder="输入品牌总价"
              onChange={(e) => setBid(e.target.value)}
            />
          </label>
          <div className="line">
            <small>品牌预算 {usd(o.targetBudgetUsd)}</small>
            {suggested !== undefined && suggested <= 1000000 && (
              <button
                type="button"
                className="link"
                onClick={() => setBid(String(suggested))}
                disabled={suggested === amount}
              >
                {suggested === amount ? <Check size={14} /> : <ArrowUpRight size={14} />}
                {suggested === amount ? '已用建议价' : '采用建议价'} {usd(suggested)}
              </button>
            )}
          </div>
          {over && (
            <span className="quoteWarning" role="alert">
              超预算 {usd(amount - o.targetBudgetUsd)}，记录报价时需填写品牌同意依据。
            </span>
          )}
          {suggested !== undefined && suggested > o.targetBudgetUsd && (
            <small>建议价 {usd(suggested)} 超出预算，请核对达人报酬和服务范围。</small>
          )}
          <fieldset>
            <legend>达人约定到手 · {active.length} 位</legend>
            <div className="purchaseGrid">
              {active.map((i) => {
                const id = (i.selectionSnapshot as { publicId: string }).publicId
                const confirmed = i.agreedPriceUsd !== null
                return (
                  <label key={i.id}>
                    <span>
                      {id} · {confirmed ? '成交' : '预估'}
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={1000000}
                      readOnly={confirmed}
                      value={confirmed ? String(i.agreedPriceUsd) : (prices[i.id] ?? '')}
                      onChange={(e) => setPrices({ ...prices, [i.id]: e.target.value })}
                      placeholder="待询价"
                    />
                  </label>
                )
              })}
            </div>
          </fieldset>
          <small>
            {demo && !saved && lines.some((l) => !l.confirmed) ? '演示默认每人 $300。' : ''}
            填写达人完整履约后的约定报酬。品牌另付服务费，渠道费用计入品牌报价。
          </small>
          {changed && (
            <small className="quoteWarning">
              达人报酬已变化，当前结余按最新明细重算。历史报价保留原记录。
            </small>
          )}
          <div className="purchaseGrid">
            {setting('minutes')}
            {setting('hourlyCents')}
          </div>
        </div>
        {result && assumptions ? (
          <Summary result={result} params={assumptions} />
        ) : (
          <div className="quoteWarning" role="alert">
            请检查人工和费用参数。金额及费率最多保留两位小数。
          </div>
        )}
      </div>
      <details className="quoteSettings">
        <summary>
          调整费用参数
          {assumptions &&
            ' · 按报酬加收 ' +
              percent(assumptions.targetBps) +
              ' · 最低 ' +
              dollars(assumptions.minimumFeeCents) +
              ' · 目标结余 ' +
              dollars(assumptions.targetProfitCents) +
              ' · 支付 ' +
              percent(assumptions.processingBps) +
              ' + ' +
              dollars(assumptions.processingFixedCents)}
        </summary>
        <div className="flexrow">
          {processingOptions.map((c) => (
            <button
              type="button"
              key={c.bps}
              className="secondary"
              aria-pressed={
                Number(values.processingBps) === c.bps / 100 &&
                Number(values.processingFixedCents) === 0.3
              }
              onClick={() =>
                setValues({
                  ...values,
                  processingBps: String(c.bps / 100),
                  processingFixedCents: '0.30',
                })
              }
            >
              {c.label} {percent(c.bps)}
            </button>
          ))}
        </div>
        <div className="quoteParams">{keys.slice(2).map(setting)}</div>
        <small>
          按品牌总价一次收款。未锁价前，建议价不含待核税额，报价时请预留。建议价同时满足目标结余、按达人报酬加收的目标服务费和最低服务费，向上取整。请将获客、汇款、返工等支出填入其他成本。
        </small>
      </details>
      {canSave ? (
        <>
          {over && (
            <label>
              超预算同意依据
              <input name="reason" required maxLength={500} defaultValue={o.quoteApprovalRef || ''} />
            </label>
          )}
          <label>
            产品简介
            <textarea name="summary" maxLength={2000} defaultValue={o.productSummary || ''} required />
          </label>
          {live && (
            <label>
              Stripe 支付链接（仅存档）
              <input
                type="url"
                name="paymentLink"
                defaultValue={o.stripePaymentLink || ''}
                placeholder="https://buy.stripe.com/…"
              />
            </label>
          )}
          <label>
            内部备注
            <input name="notes" maxLength={2000} defaultValue={o.adminNotes || ''} />
          </label>
          <div className="line">
            <small>保存后保留本次测算。核款时使用已保存报价及参数。</small>
            <button className="primary" disabled={busy || !amount || !assumptions}>
              记录报价
            </button>
          </div>
        </>
      ) : (
        <small>接单后可记录报价。当前试算不会改变订单。</small>
      )}
    </form>
  )
}
export function PaymentEstimate({ order }: { order: AdminOrder }) {
  const lines = purchaseLines(order.items, [])
  const result = calculatePricing(
    order.quotedTotalUsd,
    lines,
    order.pricing?.assumptions ?? pricingDefaults,
  )
  if (!result.totals) return <small>还有 {result.missing} 位未确认报酬，全部确认后可核款。</small>
  const loss = result.totals.profitCents < 0
  return (
    <span className={loss ? 'quoteWarning error' : 'muted'}>
      按已保存报价和当前成交价，预计{loss ? '亏损' : '结余'}{' '}
      {dollars(Math.abs(result.totals.profitCents))}。未保存的试算不参与核款。
    </span>
  )
}
export function PricingHistory({ details }: { details: unknown }) {
  const { pricing, amount } = details as { pricing?: PricingSnapshot; amount?: number }
  if (!pricing || !['quote-v1', 'quote-v2'].includes(pricing.policy)) return null
  const { result: r, assumptions: p } = pricing
  return (
    <details className="quoteHistory">
      <summary>
        {amount && usd(amount)} · {r.totals ? '预计结余 ' + dollars(r.totals.profitCents) : '成本待补充'}
      </summary>
      <div>
        人工 {p.minutes} 分钟 × {dollars(p.hourlyCents)}/小时 · 支付 {percent(p.processingBps)} +{' '}
        {dollars(p.processingFixedCents)}
      </div>
      <div>
        模型 {dollars(p.modelCents)} · 分摊 {dollars(p.overheadCents)} · 其他 {dollars(p.extraCents)}
      </div>
      {r.plan && (
        <div>
          报酬 {dollars(r.plan.procurementCents)} · 保本价 {usd(r.plan.breakEvenUsd)} · {r.confirmed}{' '}
          位成交价
        </div>
      )}
    </details>
  )
}
