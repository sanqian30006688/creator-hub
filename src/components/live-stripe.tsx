'use client'
import { useState } from 'react'
import { brand } from '@/domain/brand'
import { globalRegions, globalRoute } from '@/domain/global-regions'
import { crossBorderRegions, stripeRedirectAllowed, transferRegions } from '@/domain/stripe-onboarding'
import { api, err } from './common'
import type { ClientOrder } from '@/domain/report'
import type { Desk } from '@/contracts/deals'
import { usdCents } from '@/domain/pricing'
function useRedirect() {
  const [busy, wait] = useState(false),
    [error, warn] = useState('')
  async function go(path: 'creator' | 'buyer', data: object, csrf?: string) {
    if (busy) return
    wait(true)
    warn('')
    try {
      const result = await api<{ url: string | null }>('stripe/' + path, {
        method: 'POST',
        body: JSON.stringify(data),
        headers: csrf ? { 'x-csrf': csrf } : {},
      })
      if (!result.url && path === 'creator') {
        window.location.reload()
        return
      }
      if (!result.url || !stripeRedirectAllowed(path, result.url))
        throw Error('Stripe 链接异常，请联系运营')
      window.location.assign(result.url)
    } catch (e) {
      warn(err(e))
      wait(false)
    }
  }
  return { busy, error, go }
}
export function CreatorBank({ data }: { data: Desk }) {
  const { busy, error, go } = useRedirect(),
    r = data.stripeRecipient
  const [country, setCountry] = useState('')
  if (!r) return null
  const route = globalRoute(r.started ? r.globalCountry : country)
  return (
    <section className="ds-card">
      <div className="ds-row">
        <h2>托管合作 · Stripe 收款</h2>
        <span className="ds-tag">
          {r.ready ? '已通过收款核验' : r.started ? '待核验' : '待本人绑定'}
        </span>
      </div>
      <p>
        托管订单将使用 {r.profile}（{r.publicId}）的收款身份。请在 Stripe
        页面完成身份验证和银行信息填写。绑定不产生订单或扣款。完成交付并验收后，运营按约定报酬确认付款，平台服务费由品牌另付。实际换汇和到账金额以
        Stripe 及收款银行为准。
      </p>
      {r.started && !r.ready && (
        <p className="notice">
          从 Stripe
          返回后，请勾选下方确认框，点击「核验状态或继续入驻」。资料核验通过后，这里会显示「已通过收款核验」。
        </p>
      )}
      {route && (
        <div className="notice" aria-live="polite">
          <strong>
            {route.name} · {route.currency.toUpperCase()} ·{' '}
            {route.rail === 'swift' ? '银行电汇' : '当地银行转账'}
          </strong>
          <p>
            通过 Stripe Global Payouts
            收款，请使用与收款主体匹配的本人或企业银行账户。中转行或收款行可能收取费用。
          </p>
        </div>
      )}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          void go(
            'creator',
            {
              consent: true,
              ...(!r.started
                ? {
                    email: String(form.get('email')).trim(),
                    country: String(form.get('country')),
                    ...(route ? { entity: String(form.get('entity')) } : {}),
                  }
                : {}),
            },
            data.csrf,
          )
        }}
      >
        {!r.started && (
          <>
            <label>
              收款主体所在国家或地区
              <select
                name="country"
                required
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                disabled={busy}
              >
                <option value="" disabled>
                  请选择个人居住地或企业注册地
                </option>
                <optgroup label="全球银行收款">
                  {Object.entries(globalRegions).map(([code, info]) => (
                    <option key={code} value={code}>
                      {info.name}（{code}） · {info.currency.toUpperCase()}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Stripe Connect">
                  {Object.entries(transferRegions).map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}（{code}）{Object.hasOwn(crossBorderRegions, code) ? ' · 跨境申请' : ''}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            <small>
              按个人真实居住地或企业注册地选择，开户后无法自行更改。银行卡所在地不能代替。美国、加拿大可提交跨境申请，收款资格以
              Stripe 核验结果为准。
            </small>
            <small>
              中国大陆及柬埔寨仍待开放。若实际地区未列出，请保留店铺和预约，联系运营后再安排交付。请勿借用其他地区。
            </small>
            {route && (
              <label>
                收款主体
                <select name="entity" required defaultValue="" disabled={busy}>
                  <option disabled value="">
                    请选择收款主体
                  </option>
                  <option value="individual">个人</option>
                  <option value="company">企业</option>
                </select>
              </label>
            )}
            <label>
              本人 Stripe 联系邮箱
              <input
                type="email"
                name="email"
                required
                maxLength={254}
                autoComplete="email"
                disabled={busy}
              />
            </label>
          </>
        )}
        <p>
          <label>
            <input type="checkbox" required /> 我确认资料真实有效，同意关联本人的 Stripe 收款账户并向
            Stripe 提交所填资料和账户关联标识。
            {route && !r.started ? '将使用我的 X 用户名作为 Stripe 收款人显示名称。' : ''}
          </label>
        </p>
        <button disabled={busy} className="secondary">
          {busy
            ? '正在连接 Stripe…'
            : r.ready
              ? '刷新收款状态'
              : r.started
                ? '核验状态或继续入驻'
                : '前往 Stripe 入驻'}
        </button>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <small>
          请使用系统浏览器打开工作台。入驻链接仅限本人使用一次，如链接失效，请从这里重新进入。
        </small>
      </form>
    </section>
  )
}
export function BuyerPayment({ order: o }: { order: ClientOrder }) {
  const { busy, error, go } = useRedirect(),
    s = o.stripe
  if (!s?.id) return null
  const gross = (o.quotedTotalUsd ?? 0) * 100,
    base = { orderNo: o.orderNo, checkout: s.id }
  return (
    <section className="live-checkout">
      <div className="line">
        <strong>{s.paid ? 'Stripe 已收款' : '正式订单 · ' + brand.merchant}</strong>
        <strong>{usdCents(gross)} USD</strong>
      </div>
      {s.breakdown && (
        <div className="brand-breakdown">
          <div>
            <small>达人报酬合计</small>
            <strong>{usdCents(s.breakdown.compensation)}</strong>
          </div>
          <div>
            <small>品牌服务费</small>
            <strong>{usdCents(s.breakdown.service)}</strong>
          </div>
          <div>
            <small>已含税额</small>
            <strong>{usdCents(s.breakdown.tax)}</strong>
          </div>
        </div>
      )}
      <p>服务费由品牌承担，包含交付验收、争议处理及账单支持。平台不从达人报酬中扣费。</p>
      <p>
        卖方与退款方为英国商户 {brand.merchant}。收款凭证为 Stripe
        收据。请按双方确认的投放协议验收或申请退款，联系 {brand.billingEmail} 并提供订单号。
      </p>
      {s.blocked && <p role="alert">渠道正在核查，请勿重复付款。</p>}
      {s.paid ? (
        <button
          disabled={busy}
          className="secondary"
          onClick={() => void go('buyer', { ...base, action: 'receipt' })}
        >
          查看 Stripe 收据
        </button>
      ) : s.ready ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void go('buyer', { ...base, action: 'pay', gross, version: s.version, accepted: true })
          }}
        >
          <label>
            <input type="checkbox" required />{' '}
            我已核对本单的卖方、达人报酬、服务费、含税总价、交付及退款约定，同意按此报价一次性支付。
          </label>
          <p>
            <button className="primary" disabled={busy}>
              {busy ? '正在打开…' : '前往 Stripe 支付 ' + usdCents(gross)}
            </button>
          </p>
          <small>银行卡信息仅在 Stripe 填写。返回后请刷新订单。状态未更新时请联系运营核款。</small>
        </form>
      ) : (
        <p>当前无法发起付款，请联系运营。</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
