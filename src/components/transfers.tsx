'use client'
import { useState, type FormEvent } from 'react'
import type { AdminOrder } from '@/contracts/admin'
import {
  channels,
  currencies,
  directions,
  nativeShare,
  splitGross,
  type Book,
  type Channel,
  type Direction,
} from '@/domain/finance'
import { usdCents as usd } from '@/domain/pricing'
import { PaymentEstimate } from './pricing'

export type Send = (data: Record<string, unknown>) => void
export const fields = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault()
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
}
const cents = (n: string) => Math.round(Number(n) * 100)
const readTransfer = (f: Record<string, string>, amount: number) => ({
  channel: f.channel,
  reference: f.reference,
  currency: f.currency,
  native: f.currency === 'USD' ? (amount / 100).toFixed(2) : f.native,

  fee: cents(f.fee),
  bearer: 'platform',
  proof: f.proof,
})
const referenceHints: Partial<Record<Channel, string>> = {
  stripe: 'PaymentIntent / Transfer / Refund / Transfer Reversal',

  alipay: '交易号 / 转账单号 / 退款请求号',
}
function TransferFields({
  demo,
  direction,
  limit,
  book,
  initialFee = 0,
  backup = false,
}: {
  demo: boolean
  direction: Direction
  limit: number
  book?: Book
  initialFee?: number
  backup?: boolean
}) {
  const src = direction === 'refund' ? book?.entries[0] : undefined
  const [method, select] = useState<Channel>(book?.channel ?? 'stripe')
  const unit = currencies[method][0]
  const [value, setValue] = useState((limit / 100).toFixed(2))
  const [charge, setCharge] = useState((initialFee / 100).toFixed(2))
  const [native, setNative] = useState('')
  const amount = cents(value),
    fee = cents(charge)
  const digits = 2
  const refund =
    src && book && Number.isSafeInteger(amount) && amount > 0 && amount <= limit
      ? nativeShare(src.native, unit, amount, book.gross, book.refunded)
      : ''
  return (
    <>
      <div className="pair">
        <label>
          {directions[direction]}渠道
          <select
            name="channel"
            value={method}
            onChange={(e) => {
              const c = e.target.value as Channel
              select(c)
              setNative('')
              setCharge('')
            }}
          >
            {Object.entries(channels)
              .filter(([c]) =>
                book ? c === book.channel : c === 'stripe' || (c === 'alipay' && backup),
              )
              .map(([c, name]) => (
                <option key={c} value={c}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        <label>
          账面金额（USD）
          <input
            name="amount"
            required
            type="number"
            step={direction === 'fund' ? 1 : 0.01}
            min="0.01"
            max={limit / 100}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            readOnly={direction === 'fund'}
          />
        </label>
      </div>
      {src && <small>关联原收款 {src.reference} · 退回原渠道，核实原付款人和收款路径</small>}
      <div className="pair">
        <label>
          原币
          <input name="currency" readOnly value={unit} />
        </label>
        {unit !== 'USD' && (
          <label>
            原币金额（不含手续费）
            <input
              name="native"
              type="number"
              min={10 ** -digits}
              step={10 ** -digits}
              required
              value={src ? refund : native}
              readOnly={!!src}
              onChange={(e) => setNative(e.target.value)}
            />
          </label>
        )}
        <label>
          渠道手续费（折合 USD）
          <input
            type="number"
            step=".01"
            min="0"
            name="fee"
            required
            value={charge}
            onChange={(e) => setCharge(e.target.value)}
          />
        </label>
      </div>
      {method === 'alipay' && (
        <small>支付宝备用 · 独立商户人工对账，原路退款，不开票。请核实 CNY 到账及汇率依据。</small>
      )}
      {amount > 0 && (
        <small>
          {direction === 'payout'
            ? '达人预计到账 ' + usd(amount)
            : directions[direction] + ' ' + usd(amount)}
          {unit !== 'USD' && Number(src ? refund : native) > 0 && (
            <>
              {' '}
              · 1 USD ≈ {((Number(src ? refund : native) * 100) / amount).toFixed(6)} {unit}
              {direction === 'payout' && (
                <>
                  {' '}
                  · 预计到账 {native} {unit}
                </>
              )}
            </>
          )}
          {' · '}渠道成本 {usd(fee || 0)}，计入品牌报价，不扣达人报酬
        </small>
      )}
      <label>
        {demo ? '模拟流水号（demo_ 开头）' : '渠道流水号'}
        <input
          key={method}
          name="reference"
          placeholder={demo ? 'demo_…' : referenceHints[method]}
          required
          maxLength={120}
          pattern={demo ? 'demo_[a-zA-Z0-9_\\-]{4,100}' : undefined}
        />
      </label>
      <small>{referenceHints[method]}。仅填写凭证索引，勿填密钥、完整账号或身份证件。</small>
      <label>
        {direction === 'fund' ? '成功入账凭证' : '渠道受理凭证'}
        {unit !== 'USD' ? '及汇率依据' : ''}
        <input key={method} name="proof" minLength={3} maxLength={500} required />
      </label>
    </>
  )
}

export function FundingForm({
  order: o,
  demo,
  busy,
  save,
}: {
  order: AdminOrder
  demo: boolean
  busy: boolean
  save: Send
}) {
  const amount = o.quotedTotalUsd! * 100
  const items = o.items.filter((i) => i.deliveryStatus !== 'DROPPED')
  const lines = splitGross(amount, items)
  const ready = items.length > 0 && items.every((i) => !!i.agreedPriceUsd)
  return (
    <form
      className="form sub"
      onSubmit={(e) => {
        const f = fields(e)
        if (!demo && !confirm('已核实渠道成功入账、金额、手续费和双方分项条款？核款后锁定分项价。'))
          return
        save({
          amount: amount / 100,
          funding: {
            transfer: readTransfer(f, amount),
            agreement: f.agreement,
            allocations: lines.map((l) => ({ itemId: l.itemId, gross: cents(f['line-' + l.itemId]) })),
          },
        })
      }}
    >
      <strong>核款并锁定分项价 · {usd(amount)}</strong>
      <PaymentEstimate order={o} />
      {ready && (
        <>
          <div className="pair">
            {items.map((i) => (
              <label key={i.id}>
                {(i.selectionSnapshot as { publicId: string }).publicId} · 采购{' '}
                {usd(i.agreedPriceUsd! * 100)} · 品牌价 USD
                <input
                  name={'line-' + i.id}
                  type="number"
                  required
                  step=".01"
                  min=".01"
                  defaultValue={(lines.find((l) => l.itemId === i.id)!.gross / 100).toFixed(2)}
                />
              </label>
            ))}
          </div>
          <small>
            按达人报酬预分摊，每项品牌价须覆盖对应报酬。请事先确认定稿 30%、发布满 24 小时再计
            50%、留存满 7 天及报告再计 20%，以及撤单与争议处理条款。
          </small>
          <label>
            双方确认的版本和凭证
            <input name="agreement" minLength={3} maxLength={500} required />
          </label>
          <TransferFields
            demo={demo}
            direction="fund"
            backup={o.alipayAvailable}
            limit={amount}
            initialFee={demo ? o.pricing?.result.costs?.processingCents : 0}
          />
          <small>手工登记不会触发扣款。请先排除其他渠道在途支付，核款后锁定结算渠道。</small>
          <button disabled={busy} className="primary">
            {demo ? '确认模拟核款' : '登记人工核款'}
          </button>
        </>
      )}
    </form>
  )
}

export function PaymentForm({
  book,
  demo,
  send,
  itemId,
  direction,
  limit,
}: {
  book: Book
  demo: boolean
  send: Send
  itemId: string
  direction: Exclude<Direction, 'fund'>
  limit: number
}) {
  return (
    <details className="note">
      <summary>
        登记{directions[direction]} · 可用 {usd(limit)}
      </summary>
      <form
        className="form sub"
        onSubmit={(e) => {
          const f = fields(e)
          const amount = cents(f.amount)
          send({ kind: 'send', itemId, direction, cents: amount, ...readTransfer(f, amount) })
        }}
      >
        <TransferFields demo={demo} direction={direction} limit={limit} book={book} />
        <button className="primary">登记待核对流水</button>
      </form>
    </details>
  )
}
