'use client'
import { useState } from 'react'
import { canInvoice, channels, documents, type Book } from '@/domain/finance'
import { usdCents as usd } from '@/domain/pricing'
import { fields, type Send } from './transfers'
import { Panel } from './common'
import { sampleIssuer } from '@/domain/buyer-invoice'
import { BuyerRegion, InvoiceSheet } from './invoice-sheet'
import './buyer-invoice.css'
import type { AdminOrder } from '@/contracts/admin'

export function Invoice({
  order,
  book,
  send,
  demo,
}: {
  order: AdminOrder
  book: Book
  send: Send
  demo: boolean
}) {
  const [selected, setSelected] = useState(-1)
  if (book.channel === 'alipay')
    return <div className="note">支付宝备用订单仅支持原渠道对账，不提供商业账单。</div>
  if (!canInvoice(book.channel) || (book.channel !== 'stripe' && !book.invoice))
    return <div className="note">此渠道仅保留历史对账，当前仅支持 Stripe 新开单。</div>
  const invoice = book.invoice
  if (!invoice)
    return (
      <form
        className="form"
        onSubmit={(e) => {
          send({ kind: 'invoice', billing: fields(e) })
        }}
      >
        <strong>
          双语商业账单样张 · {channels[book.channel]} · {usd(book.gross)}
        </strong>
        <small>
          {sampleIssuer.seller} · {sampleIssuer.sellerRegistration}
          。按品牌实付全额制样，确认退款另列贷项通知单。美国境外样张按 0% 试算，正式税务处理待核实。
        </small>
        <div className="pair">
          <label>
            客户全称
            <input name="buyer" required defaultValue={order.brandName} />
          </label>
          <label>
            客户地址及国家
            <input
              name="buyerAddress"
              defaultValue={demo ? '2 Sample St, Sample City, USA' : ''}
              minLength={3}
              required
            />
          </label>
          <label>
            客户税务编号（选填）
            <input name="buyerTaxId" maxLength={60} />
          </label>
          <label>
            服务日期
            <input
              name="serviceDate"
              type="date"
              max={new Date().toISOString().slice(0, 10)}
              defaultValue={order.paidAt?.slice(0, 10)}
              required
            />
          </label>
          <BuyerRegion />
        </div>
        <button className="primary" disabled={!!book.hold || !!order.holdReason}>
          生成 Invoice 样张
        </button>
      </form>
    )
  const docs = documents(book),
    doc = docs[selected]
  return (
    <>
      <small>已锁定商业账单样张。退款成功后自动生成关联贷项通知单。</small>
      {docs.map((d, i) => (
        <div key={d.number} className="line sub">
          <strong>
            {d.original ? 'Credit note' : 'Invoice'} · {d.number}
          </strong>
          <span>
            {d.original ? '−' : ''}
            {usd(d.amount)}
          </span>
          <button className="secondary" onClick={() => setSelected(i)}>
            预览 / PDF
          </button>
        </div>
      ))}
      {doc && (
        <Panel title="商业账单样张" close={() => setSelected(-1)}>
          <div className="panelbody xs-billing">
            <InvoiceSheet
              data={{
                orderNo: order.orderNo,
                paidOn: order.paidAt?.slice(0, 10) ?? '—',
                method: order.stripeManaged
                  ? 'Stripe test payment'
                  : demo && book.channel === 'stripe'
                    ? 'Simulated checkout'
                    : channels[book.channel],
                currency: 'USD',
                billing: invoice.billing,
                operatorServiceDate: !book.history.some(
                  (r) => r.action.kind === 'invoice' && r.action.source === 'brand',
                ),
              }}
              doc={doc}
            />
          </div>
          <button className="primary sub" onClick={() => window.print()}>
            打印 / 保存 PDF
          </button>
        </Panel>
      )}
    </>
  )
}
