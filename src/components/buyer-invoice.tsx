'use client'
import { useState, useEffect } from 'react'
import { FileText, Printer, ChevronRight, ShieldCheck, ArrowLeft } from 'lucide-react'
import { api, err, Panel } from './common'
import { price, type BuyerStatement, type Customer } from '@/domain/buyer-invoice'
import { BuyerRegion, InvoiceSheet } from './invoice-sheet'
import './buyer-invoice.css'

function InvoicePanel({ orderNo, close }: { orderNo: string; close: () => void }) {
  const [data, set] = useState<BuyerStatement | null>(null)
  const [busy, lock] = useState(false),
    [error, fail] = useState('')
  const [draft, review] = useState<Customer | null>(null)
  const [selected, select] = useState(0)
  const path = 'orders/invoice?orderNo=' + encodeURIComponent(orderNo)
  async function issue() {
    if (!data || !draft || busy) return
    lock(true)
    fail('')
    try {
      const next = await api<BuyerStatement>(path, {
        method: 'POST',
        headers: { 'x-csrf': data.csrf },
        body: JSON.stringify({ ...draft, revision: data.revision, acknowledged: true }),
      })
      set(next)
      review(null)
      select(0)
    } catch (e) {
      fail(err(e))
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    const c = new AbortController()
    api<BuyerStatement>(path, { signal: c.signal })
      .then(set)
      .catch((e) => {
        if (!c.signal.aborted) fail(err(e))
      })
    return () => c.abort()
  }, [path])
  const doc = data?.papers[selected]
  const editing = data && !doc && !draft
  return (
    <Panel title={doc ? '商业账单与退款凭证' : draft ? '核对账单' : '自助开商业账单'} close={close}>
      <div className="panelbody xs-billing">
        {!data && !error && <p role="status">正在核对订单和付款记录…</p>}
        {data && (
          <>
            <div className="xs-paid">
              <div>
                <small>{orderNo}</small>
                <strong>{price(data.gross, data.currency)}</strong>
              </div>
              <span>{data.method === 'Simulated checkout' ? '模拟付款' : 'Stripe 测试付款'}</span>
            </div>
            {data.refunded > 0 && (
              <p>
                已退 {price(data.refunded, data.currency)} · 净额{' '}
                {price(data.gross - data.refunded, data.currency)}。已确认退款另列贷项通知单。
              </p>
            )}
            {editing && (
              <form
                className="form"
                onSubmit={(e) => {
                  e.preventDefault()
                  const f = new FormData(e.currentTarget)
                  const value = (key: string) => String(f.get(key) ?? '').trim()
                  const region = value('buyerRegion')
                  const values: Customer = {
                    buyerRegion: region === 'outside_US' || region === 'US' ? region : 'unknown',
                    buyer: value('buyer'),
                    buyerAddress: value('buyerAddress'),
                    buyerTaxId: value('buyerTaxId'),
                  }
                  if (
                    values.buyer.length < 2 ||
                    values.buyerAddress.length < 5 ||
                    Object.values(values).some((v) => /[\p{Cc}\p{Cf}<>]/u.test(v))
                  ) {
                    fail('请填写完整的公司全称和单行账单地址。')
                    return
                  }
                  review(values)
                  fail('')
                }}
              >
                <p>
                  按付款全额出具中英双语样张，请填写虚构客户资料。美国境外样张按 0%
                  试算，正式税务处理待核实。
                </p>
                <label>
                  公司全称 / Legal name
                  <input
                    name="buyer"
                    autoComplete="off"
                    minLength={2}
                    maxLength={120}
                    required
                    defaultValue={data.billing.buyer}
                    placeholder="Example Studio Ltd"
                  />
                </label>
                <label>
                  账单地址（含邮编、国家或地区）/ Billing address
                  <input
                    name="buyerAddress"
                    autoComplete="off"
                    minLength={5}
                    maxLength={220}
                    required
                    defaultValue={data.billing.buyerAddress}
                    placeholder="12 Example Road, Sample City, UK"
                  />
                </label>
                <BuyerRegion initial={data.billing.buyerRegion} />
                <label>
                  公司税号（选填）/ Tax ID (optional)
                  <input
                    name="buyerTaxId"
                    autoComplete="off"
                    pattern={'[a-zA-Z0-9 ._\\/\\-]*'}
                    maxLength={40}
                    defaultValue={data.billing.buyerTaxId}
                    placeholder="仅使用虚构的测试税号"
                  />
                </label>
                <small className="flexrow">
                  <ShieldCheck size={16} /> 仅下单账号可自助查看，开单后抬头将锁定。
                </small>
                <button type="submit" className="primary">
                  预览双语账单 <ChevronRight size={16} />
                </button>
              </form>
            )}
            {data.papers.length > 1 && (
              <div className="xs-doc-list">
                {data.papers.map((p, i) => (
                  <button
                    key={p.number}
                    className="secondary"
                    aria-pressed={i === selected}
                    onClick={() => select(i)}
                  >
                    {p.original ? '贷项通知单 / Credit Note ' + i : '商业账单 / Invoice'} ·{' '}
                    {price(p.amount, data.currency)}
                  </button>
                ))}
              </div>
            )}
            {draft && (
              <InvoiceSheet
                data={data}
                preview={draft}
                doc={{
                  number: 'Pending / 待确认',
                  amount: data.gross,
                  date: 'Pending',
                  original: null,
                }}
              />
            )}
            {doc && <InvoiceSheet data={data} doc={doc} />}
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
      {(draft || doc) && (
        <div className="panelbottom flexrow">
          {draft && data ? (
            <>
              <button
                className="link flexrow"
                disabled={busy}
                onClick={() => {
                  set({ ...data, billing: { ...data.billing, ...draft } })
                  review(null)
                  fail('')
                }}
              >
                <ArrowLeft size={16} />
                修改资料
              </button>
              <button className="primary" disabled={busy} onClick={issue}>
                {busy ? '正在生成…' : '确认并生成样张'}
              </button>
            </>
          ) : (
            <button className="primary" onClick={() => window.print()}>
              <Printer size={16} />
              打印 / 保存 PDF
            </button>
          )}
        </div>
      )}
    </Panel>
  )
}
export function BuyerInvoice({ orderNo }: { orderNo: string }) {
  const [open, toggle] = useState(false)
  return (
    <>
      <button className="secondary xs-receipt" onClick={() => toggle(true)}>
        <FileText size={15} />
        商业账单
      </button>
      {open && <InvoicePanel key={orderNo} orderNo={orderNo} close={() => toggle(false)} />}
    </>
  )
}
