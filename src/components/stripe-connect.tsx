'use client'
import type { AdminOrder } from '@/contracts/admin'
import { brand } from '@/domain/brand'
import { managedSplit, usdCents as usd } from '@/domain/pricing'
import { orderReserve } from '@/domain/stripe-reserve'
import { useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'

export type StripeAction = {
  gbpPerUsd?: string
  token?: string
  handle?: string
  reviewRef?: string
  taxUsd?: number
  confirmed?: boolean
  action:
    | 'approve'
    | 'bind'
    | 'checkout'
    | 'expire'
    | 'onboard'
    | 'sync'
    | 'payout'
    | 'recovery'
    | 'refund'
    | 'retry'
    | 'confirmGlobal'
    | 'cancelGlobal'
    | 'release'
  itemId?: string
  entry?: string
}
export function StripeConnect({
  order,
  busy,
  submit,
}: {
  order: AdminOrder
  busy: boolean
  submit: (a: StripeAction) => void
}) {
  const [confirm, setConfirm] = useState<{
    action: StripeAction
    message: string
    version: number
  } | null>(null)
  const [fundingRate, setFundingRate] = useState('')
  const [tax, setTax] = useState('')
  const config = order.connect
  if (!config || (!config.checkout && (order.status !== 'QUOTING' || !order.quotedTotalUsd))) return null
  const { checkout: co, recipients, live } = config
  const settled = co?.settledMinor ?? co?.grossGbp
  const display = (n: number) =>
    new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency: co?.settlementCurrency ?? 'gbp',
      currencyDisplay: 'code',
    }).format(n / 100)
  const request = (action: StripeAction, message: string) =>
    live ? setConfirm({ action, message, version: order.version }) : submit(action)
  const items = order.items.filter((i) => i.deliveryStatus !== 'DROPPED')
  const split = managedSplit(
    (order.quotedTotalUsd ?? 0) * 100,
    co?.taxUsd ?? (tax ? Math.round(Number(tax) * 100) : null),
    items,
  )
  const quoted = items.length > 0 && items.every((i) => i.deliveryStatus === 'CONFIRMED')
  const pending = co?.moves.find((m) => m.state === 'pending')
  const review =
    pending?.globalCountry && config.payoutPreview?.entry === pending.id ? config.payoutPreview : null
  const recipientName = pending
    ? recipients.find((r) => r.creatorId === items.find((i) => i.id === pending.itemId)?.creatorId)
        ?.handle
    : null
  const frozen = !!(order.finance?.hold || order.holdReason || co?.blocked)
  const name = (id: string) =>
    (items.find((i) => i.id === id)?.selectionSnapshot as { publicId: string })?.publicId
  const labels: Record<string, string> = { payout: '分账', recovery: '冲回分账', refund: '原路退款' }
  const retained = live && co?.charge ? orderReserve(order.finance, co, !!order.holdReason) : null
  const paid =
    co?.moves.reduce(
      (sum, m) =>
        sum +
        (m.state === 'success'
          ? m.kind === 'payout'
            ? m.amount
            : m.kind === 'recovery'
              ? -m.amount
              : 0
          : 0),
      0,
    ) ?? 0
  return (
    <section className="box sub finance" aria-label={live ? 'Stripe 正式收款' : 'Stripe Connect 沙盒'}>
      <div className="line">
        <h2>
          Stripe Connect <span className="chip">{live ? '正式交易 · ' + brand.merchant : '仅沙盒'}</span>
        </h2>
        {co?.session && (
          <button className="secondary" disabled={busy} onClick={() => submit({ action: 'sync' })}>
            <RefreshCw size={15} /> 同步流水
          </button>
        )}
      </div>
      {live ? (
        <p>
          核对授权代号及本人 X 店铺后绑定，由达人本人完成 Stripe 入驻。美元报价含税。Connect
          按本单入账币种分账，全球银行打款使用独立英镑余额，需逐笔核价确认。
        </p>
      ) : (
        <p>仅使用测试卡和虚拟达人。美元报价按 Stripe 本笔入账比例折算，分账进入英国 Express 账户。</p>
      )}
      {live &&
        co?.charge &&
        (retained ? (
          <div className="notice">
            <strong>本单预留约 {display(retained.estimate)} · 按实际入账比例估算</strong>
            <p>
              待付达人 {usd(retained.creators)} · 待退品牌 {usd(retained.refunds)} · 税款{' '}
              {usd(retained.tax)} · 暂留服务费 {usd(retained.heldService)}
            </p>
            <small>
              {retained.review
                ? '请暂缓提现并核对冻结、争议或追回款。'
                : retained.settled
                  ? '已结清服务费 ' + usd(retained.settledService) + '，需另扣实际成本。'
                  : '在途金额已计入。全单结清前先保留服务费。'}{' '}
              仅供对账，换汇与打款费用另备。
            </small>
          </div>
        ) : (
          <p className="error">入账明细待核实，请先对账，暂缓提现。</p>
        ))}
      {live && confirm && confirm.version === order.version && (
        <div className="notice" role="alert">
          <strong>{confirm.message}</strong>
          <p>本操作关联正式账户，请核对订单 {order.orderNo}。</p>
          <div className="flexrow">
            <button
              className="primary"
              disabled={busy}
              onClick={() => {
                submit({ ...confirm.action, confirmed: true })
                setConfirm(null)
              }}
            >
              确认正式操作
            </button>
            <button className="secondary" onClick={() => setConfirm(null)}>
              返回核对
            </button>
          </div>
        </div>
      )}
      {co?.blocked && (
        <div className="error">
          <p>渠道出现拒付或账实不符，已暂停本单。请在 Stripe 后台核查。</p>
          {live && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                request(
                  { action: 'release', confirmed: true },
                  '仅在 Stripe 后台确认所有争议已结案且品牌未取回款项、退款金额与本单一致后解除暂停。败诉或仍在处理中的争议会被拒绝。',
                )
              }
            >
              争议已结案，核账后解除暂停
            </button>
          )}
        </div>
      )}
      {co?.charge && settled != null ? (
        <div className="moneyGrid">
          {[
            ['品牌实付', usd(co.grossUsd)],
            ['实际入账毛额', display(settled)],
            ['收款手续费', display(co.feeMinor ?? co.feeGbp ?? 0)],
            ['达人净分账', display(paid)],
          ].map(([k, v]) => (
            <div key={k}>
              <small>{k}</small>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
      ) : live ? (
        co ? (
          <div className="flexrow">
            <strong>
              已锁价 {usd(co.grossUsd)} · 含税 {usd(co.taxUsd ?? 0)}
            </strong>
            <span>等待下单品牌在「我的投放」支付</span>
            <button
              className="secondary"
              disabled={busy || (!co.session && !!co.startedAt)}
              onClick={() => submit({ action: 'expire' })}
            >
              撤销未付收银台
            </button>
          </div>
        ) : (
          <form
            className="sub"
            onSubmit={(e) => {
              e.preventDefault()
              if (!split) return
              const f = new FormData(e.currentTarget)
              const taxUsd = split.tax
              request(
                { action: 'approve', taxUsd, reviewRef: String(f.get('review')).trim() },
                '向下单品牌开放 ' +
                  usd((order.quotedTotalUsd ?? 0) * 100) +
                  ' 正式收银台，品牌服务费 ' +
                  usd(split.service) +
                  '，含税 ' +
                  usd(taxUsd),
              )
            }}
          >
            <div className="flexrow">
              <label>
                已含税额（USD）
                <input
                  name="tax"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={tax}
                  onChange={(e) => setTax(e.target.value)}
                />
              </label>
              <label>
                合同与税务审核编号
                <input name="review" minLength={4} maxLength={120} required />
              </label>
            </div>
            {split ? (
              <p aria-live="polite">
                达人报酬 {usd(split.compensation)} + 品牌服务费 {usd(split.service)} + 税额{' '}
                {usd(split.tax)} = 品牌应付 {usd(split.gross)}
              </p>
            ) : (
              <p>请确认达人报酬和税额，品牌总价须覆盖两项金额。</p>
            )}
            <p>
              <label>
                <input type="checkbox" required /> 已核对 {brand.merchant}{' '}
                为合同卖方、客户地区、含税总价、履约和退款条款，并确认收款人。
              </label>
            </p>
            <button
              className="primary"
              disabled={
                busy ||
                frozen ||
                !quoted ||
                !split ||
                items.some((i) => !recipients.find((r) => r.creatorId === i.creatorId))
              }
            >
              审核并锁定报价
            </button>
          </form>
        )
      ) : (
        <div className="flexrow">
          <button
            className="primary"
            disabled={busy || frozen || !quoted}
            onClick={() => submit({ action: 'checkout' })}
          >
            {co?.session ? '返回测试收银台' : '打开测试收银台'} ·{' '}
            {usd((order.quotedTotalUsd ?? 0) * 100)} <ExternalLink size={14} />
          </button>
          {co?.session && (
            <button className="secondary" disabled={busy} onClick={() => submit({ action: 'expire' })}>
              关闭未付收银台
            </button>
          )}
          <small>
            {!quoted
              ? '请先确认全部达人价格'
              : co
                ? '收银台已锁价，请在付款后同步流水。'
                : '打开后锁定报价。'}
          </small>
        </div>
      )}
      {live &&
        co?.charge &&
        co.settlementCurrency !== 'gbp' &&
        !pending &&
        recipients.some((r) => r.globalCountry) && (
          <label>
            全球银行打款 · 每 1 美元实际兑换的英镑数
            <input
              value={fundingRate}
              onChange={(e) => setFundingRate(e.target.value)}
              inputMode="decimal"
              placeholder="按本单换汇凭证填写"
            />
            <small>仅适用于非英镑入账订单。请先核实实际换汇凭证，再生成付款预览。</small>
          </label>
        )}
      <div className="moneyTable">
        <table>
          <caption>达人收款账户与分账进度</caption>
          <thead>
            <tr>
              <th>达人</th>
              <th>账户状态</th>
              <th>累计净分账</th>
              <th>可操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => {
              const r = recipients.find((r) => r.creatorId === i.creatorId)
              const l = order.finance?.lines.find((l) => l.itemId === i.id)
              const bankLabel = '核价（不打款）'
              const button = (action: 'payout' | 'refund' | 'recovery', amount: number) =>
                amount > 0 ? (
                  action === 'recovery' && r?.globalCountry ? (
                    <span>银行款需人工核实退回，请暂停该单</span>
                  ) : (
                    <button
                      className="secondary"
                      disabled={
                        busy ||
                        frozen ||
                        !!pending ||
                        !!l?.frozen ||
                        (action === 'payout' &&
                          (!r?.ready ||
                            (!!r.globalCountry &&
                              co?.settlementCurrency !== 'gbp' &&
                              !/^0\.\d{1,8}$/.test(fundingRate))))
                      }
                      onClick={() =>
                        request(
                          {
                            action,
                            itemId: i.id,
                            ...(action === 'payout' &&
                            r?.globalCountry &&
                            co?.settlementCurrency !== 'gbp'
                              ? { gbpPerUsd: fundingRate }
                              : {}),
                          },
                          (action === 'payout' && r?.globalCountry ? bankLabel : labels[action]) +
                            ' · ' +
                            (r?.handle ? '@' + r.handle : name(i.id)) +
                            ' · ' +
                            usd(amount) +
                            (action === 'refund'
                              ? ' 原路退回'
                              : r?.globalCountry && co?.settlementCurrency !== 'gbp'
                                ? ' · 每美元 ' + fundingRate + ' 英镑'
                                : ' 等值，按本单入账比例折算'),
                        )
                      }
                    >
                      {action === 'payout' && r?.globalCountry ? bankLabel : labels[action]} ·{' '}
                      {usd(amount)}
                    </button>
                  )
                ) : null
              return (
                <tr key={i.id}>
                  <th>{name(i.id)}</th>
                  <td>
                    {live ? (
                      r ? (
                        <span>
                          @{r.handle} · {r.globalCountry && r.globalCountry + ' 银行 · '}
                          {r.ready ? '可收款' : '等待本人入驻或审核核验'}
                        </span>
                      ) : (
                        <form
                          className="flexrow"
                          onSubmit={(e) => {
                            e.preventDefault()
                            const handle = String(
                              new FormData(e.currentTarget).get('handle'),
                            ).toLowerCase()
                            request(
                              { action: 'bind', itemId: i.id, handle },
                              '将 ' +
                                name(i.id) +
                                ' 的收款身份固定为 @' +
                                handle +
                                '，绑定后不可直接替换',
                            )
                          }}
                        >
                          <input
                            name="handle"
                            aria-label="本人 X 用户名"
                            placeholder="X 用户名，不含 @"
                            pattern="[a-zA-Z0-9_]{1,15}"
                            required
                          />
                          <button className="secondary" disabled={busy || frozen || !!co}>
                            关联达人
                          </button>
                        </form>
                      )
                    ) : r?.ready ? (
                      '可收款'
                    ) : (
                      <button
                        disabled={busy}
                        className="secondary"
                        onClick={() => submit({ action: 'onboard', itemId: i.id })}
                      >
                        {r ? '核验入驻' : '测试入驻'}
                      </button>
                    )}
                  </td>
                  <td>{usd(l?.paid ?? 0)}</td>
                  <td>
                    {!l ? (
                      '等待支付'
                    ) : l.frozen ? (
                      '争议中'
                    ) : l.settled ? (
                      '已结清'
                    ) : l.recover ? (
                      button('recovery', l.recover)
                    ) : l.due || l.refund ? (
                      <>
                        {button('payout', l.due)}
                        {button('refund', l.refund)}
                      </>
                    ) : pending?.itemId === i.id ? (
                      '核对中'
                    ) : (
                      '等待验收'
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {pending?.globalCountry ? (
        <div className="notice" role="status">
          <strong>
            全球打款 · @{recipientName} · {pending.globalCountry} · {usd(pending.usd)} 等值
          </strong>
          {review ? (
            <>
              <p>
                {review.bank} · 预计到账 {review.credit} · 预计扣款 {review.debit}
              </p>
              <p>
                汇率 {review.rate} ·{' '}
                {review.expires
                  ? '锁价至 ' + new Date(review.expires).toLocaleString('zh-CN')
                  : '未锁价，以 Stripe 实际换汇为准'}
              </p>
              <p>
                预计费用 {review.fees.join('、') || 'Stripe 未列出单独费用'}。中转行及收款行可能另收费。
              </p>
              {!review.funded && <p>英镑金融账户可用余额不足，请核实资金后重新核价。</p>}
              <button
                className="primary"
                disabled={busy || frozen || !review.funded || !recipientName}
                onClick={() =>
                  request(
                    { action: 'confirmGlobal', entry: pending.id, token: review.token },
                    '确认正式银行打款给 @' +
                      recipientName +
                      ' · ' +
                      review.bank +
                      ' · 预计到账 ' +
                      review.credit +
                      ' · 预计扣款 ' +
                      review.debit +
                      ' · 汇率 ' +
                      review.rate +
                      ' · 预计费用 ' +
                      (review.fees.join('、') || '未单列') +
                      '。付款后无法直接冲回。',
                  )
                }
              >
                确认汇率、费用及收款人并打款
              </button>
            </>
          ) : (
            <p>请核价或同步在途状态。仅 Stripe 确认汇出后计入分账，银行到账时间另查。</p>
          )}
          <div className="flexrow">
            <button
              className="secondary"
              disabled={busy || frozen}
              onClick={() => submit({ action: 'retry', entry: pending.id, confirmed: true })}
            >
              更新核价与状态
            </button>
            {pending.reference && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  request(
                    { action: 'cancelGlobal', entry: pending.id },
                    '取消这笔尚未提交的银行付款意向，核对后可重新核价',
                  )
                }
              >
                取消未确认意向
              </button>
            )}
          </div>
        </div>
      ) : (
        pending && (
          <p className="notice">
            有待核对的流水，请先同步。{' '}
            <button
              disabled={busy || frozen}
              className="secondary"
              onClick={() =>
                request(
                  { action: 'retry', entry: pending.id },
                  '重试原' + labels[pending.kind] + ' · ' + usd(pending.usd),
                )
              }
            >
              重试原请求
            </button>
          </p>
        )
      )}
      {!!co?.moves.length && (
        <details>
          <summary>Stripe 流水 · {co.moves.length} 笔</summary>
          {co.moves.map((m) => (
            <p key={m.id}>
              {name(m.itemId)} · {m.globalCountry ? '全球打款 ' + m.globalCountry : labels[m.kind]} ·{' '}
              {usd(m.usd)}{' '}
              {m.globalGbp
                ? ' / GBP ' + (m.globalGbp / 100).toFixed(2)
                : m.kind !== 'refund' && ' / ' + display(m.amount)}{' '}
              · {m.state === 'success' ? '已确认' : m.state === 'failed' ? '失败' : '待核对'}{' '}
              <small>{m.reference}</small>
            </p>
          ))}
          <small>分账成功表示 Stripe 已接收转账，银行到账需另查提现状态。</small>
        </details>
      )}
    </section>
  )
}
