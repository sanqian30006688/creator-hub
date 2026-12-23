import { brand } from '@/domain/brand'
import {
  price,
  sampleBilling,
  type BuyerStatement,
  type Customer,
  type Paper,
} from '@/domain/buyer-invoice'

type SheetData = Pick<BuyerStatement, 'orderNo' | 'currency' | 'billing' | 'paidOn'> & {
  method: string
  operatorServiceDate?: boolean
}

export function BuyerRegion({ initial }: { initial?: Customer['buyerRegion'] }) {
  return (
    <label>
      客户所在地区 / Customer location
      <select name="buyerRegion" defaultValue={initial ?? 'unknown'}>
        <option value="unknown">待确认 / Unconfirmed</option>
        <option value="outside_US">美国境外 / Outside the US</option>
        <option value="US">美国境内 / United States</option>
      </select>
    </label>
  )
}

export function InvoiceSheet({
  data: s,
  doc,
  preview,
}: {
  data: SheetData
  doc: Paper
  preview?: Customer
}) {
  // Issued documents always use their own stored issuer, tax and service details.
  const b = preview ? sampleBilling(preview, s.billing.serviceDate) : s.billing
  const amount = price(doc.amount, s.currency)
  const tax = b.taxBps === 0 ? 0 : doc.tax
  const credit = !!doc.original
  const title = credit ? 'Credit Note' : 'Commercial Invoice'
  const titleZh = credit ? '贷项通知单' : '商业账单'
  const methodZh =
    s.method === 'Stripe test payment'
      ? 'Stripe 测试付款'
      : s.method === 'Simulated checkout'
        ? '模拟付款'
        : ''
  return (
    <article className="xs-invoice" lang="en" aria-label={title + ' / ' + titleZh}>
      <div className="xs-mast">
        <strong>{brand.name}</strong>
        <b>{preview ? 'DRAFT · 草稿' : 'SAMPLE · 样张'}</b>
      </div>
      <div className="xs-head">
        <h2>
          {title} <span lang="zh-CN">{titleZh}</span>
        </h2>
        <div>
          {credit ? 'Credit note no. / 贷项编号' : 'Invoice no. / 账单编号'}　
          <span className="xs-code">{doc.number}</span>
        </div>
      </div>
      <dl className="xs-meta">
        <div>
          <dt>
            Order <span lang="zh-CN">订单编号</span>
          </dt>
          <dd>{s.orderNo}</dd>
        </div>
        <div>
          <dt>
            Issue date <span lang="zh-CN">开具日期 · UTC</span>
          </dt>
          <dd>{preview ? 'Pending / 待确认' : doc.date}</dd>
        </div>
        <div>
          <dt>
            Payment date <span lang="zh-CN">付款日期 · UTC</span>
          </dt>
          <dd>{s.paidOn}</dd>
        </div>
        <div>
          <dt>
            Payment method <span lang="zh-CN">付款方式</span>
          </dt>
          <dd>
            {s.method}
            {methodZh && <span lang="zh-CN">{methodZh}</span>}
          </dd>
        </div>
      </dl>
      <dl className="xs-parties">
        <div>
          <dt>From / 开具方</dt>
          <dd>
            <strong>{b.seller}</strong>
            {b.sellerRegistration && (
              <div className="xs-reg">
                Registration no. / 注册号
                <br />
                {b.sellerRegistration}
              </div>
            )}
            <div>{b.sellerAddress || 'Address pending / 地址待补'}</div>
            {b.sellerEmail}
          </dd>
        </div>
        <div>
          <dt>Bill to / 购买方</dt>
          <dd>
            <strong>{b.buyer}</strong>
            {b.buyerAddress}
            {b.buyerTaxId && <div>Tax ID / 税号　{b.buyerTaxId}</div>}
          </dd>
        </div>
      </dl>
      {credit && (
        <div className="xs-related">
          Original invoice / 原账单　<span className="xs-code">{doc.original}</span>
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">
              Description
              <br />
              服务项目
            </th>
            <th scope="col">
              Qty
              <br />
              数量
            </th>
            <th scope="col">
              Amount
              <br />
              金额
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              {credit ? 'Refund · ' : ''}
              {b.service}
              {b.serviceZh && (
                <span lang="zh-CN" className="xs-service">
                  {credit ? '退款 · ' : ''}
                  {b.serviceZh}
                </span>
              )}
              <div>
                {s.operatorServiceDate ? 'Service date / 服务日期' : 'Booking date / 预订日期'}　
                <time>{b.serviceDate}</time>
              </div>
            </td>
            <td>1</td>
            <td>{price(doc.amount - (tax ?? 0), s.currency)}</td>
          </tr>
        </tbody>
      </table>
      <div className="xs-tax">
        <span>Tax / 税额{b.taxBps != null && ' (' + b.taxBps / 100 + '%)'}</span>
        <span>{tax == null ? 'Pending / 待核定' : price(tax, s.currency)}</span>
      </div>
      <div className="xs-total">
        <strong>{credit ? 'Total credited / 退款总额' : 'Total paid / 实付总额'}</strong>
        <strong>{amount}</strong>
      </div>
      <div className="xs-disclaimer">
        {b.proposedCollector && (
          <div className="xs-collector">Proposed collector / 拟收款方　{b.proposedCollector}</div>
        )}
        <b>SAMPLE · 样张</b>
        <div>
          Issuer and tax treatment pending review. Not valid for payment, reimbursement or tax filing.
        </div>
        <div lang="zh-CN">收款与开单安排及税务处理待核实。不可用于付款、报销或纳税申报。</div>
      </div>
    </article>
  )
}
