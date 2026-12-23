'use client'
import { admissionRules, admissionHint, type Admission } from '@/domain/admission'
import { brand } from '@/domain/brand'
import {
  creatorRate,
  creatorTier,
  creatorTiers,
  draftAmount,
  referenceCnyPerUsd,
  setDraftAmount,
  tierLabel,
  type RateDraft,
} from '@/domain/creator-pricing'
import { ReceiptCode } from '../receipt'
import { CreatorRights } from './rights'
import { storeKey } from '@/domain/catalog'
import { statuses, steps, type OrderState, type Step } from '@/domain/orders'
import { api, err } from '../common'
import { useRef, useState } from 'react'
import { ArrowRight, CalendarDays, Plus, Trash2 } from 'lucide-react'
import {
  storeAlias as alias,
  storeAvatar as num,
  amount,
  day,
  dateOf,
  formats,
  money,
  servicePercent,
  minimum,
  quote,
  type Currency,
  type Format,
  type Offer,
} from '@/domain/deals'
import { platformTerms, topics, type Desk, type Listing, type Store } from '@/contracts/deals'
import { Avatar } from '../art'
import { CreatorBank } from '../live-stripe'
import { Panel } from '../common'
export type Submit = (data: object) => Promise<boolean>
export type Controls = { send: Submit; busy: boolean; error: string }
export { alias }
const days = (start: string, end: string, booked: string[]) => {
  const dates: string[] = []
  for (let t = Math.max(+new Date(start), +new Date(dateOf())); t <= +new Date(end); t += day)
    if (!booked.includes(dateOf(t))) dates.push(dateOf(t))
  return dates
}

export function PlatformRule({ children }: { children?: React.ReactNode }) {
  return (
    <div className="ds-rule">
      <strong>请在平台内完成合作</strong>
      <p>
        通过平台认识的品牌和达人，请勿绕过平台私下接单或付款。经核实，违规方可能被封禁账号，相关订单款项也可能暂停提现。
      </p>
      <small>如遇私下交易要求，请保留证据并通过账号页反馈。</small>
      <label className="ack">
        <input type="checkbox" required name="terms" value={platformTerms} />
        <span>我已阅读并同意平台交易规则。{children}</span>
      </label>
    </div>
  )
}
export function Split({ offer }: { offer: Offer }) {
  const { currency: c, net } = offer,
    q = quote(c, net)
  if (!q)
    return <p className="error">请输入正数，最多两位小数，品牌应付不超过 {money(99_999_999, c)}。</p>
  return (
    <div className="ds-breakdown" aria-live="polite">
      <div>
        <small>达人到手</small>
        <strong>{money(q.net, c)}</strong>
      </div>
      <div>
        <small>品牌服务费</small>
        <strong>{money(q.fee, c)}</strong>
      </div>
      <div>
        <small>品牌参考合计</small>
        <strong>{money(q.gross, c)}</strong>
      </div>
    </div>
  )
}

const blankOffer: RateDraft = { currency: 'CNY', format: 'POST', values: {} }
const calculate = (row: RateDraft): Offer => ({
  currency: row.currency,
  format: row.format,
  net: amount(draftAmount(row)),
})
const total = (offer: Offer) => quote(offer.currency, offer.net)!.gross
const charges =
  '品牌另付达人报酬的 ' +
  servicePercent +
  '% 作为服务费，每单最低 ¥' +
  minimum.CNY / 100 +
  ' 或 $' +
  minimum.USD / 100 +
  '。'
export function PriceInput({
  row,
  set,
  tier,
}: {
  row: RateDraft
  set: (r: RateDraft) => void
  tier?: ReturnType<typeof creatorTier>
}) {
  const value = draftAmount(row)
  const rate = tier && creatorRate(tier, row.format, row.currency)
  const display = (n: number) => (row.currency === 'CNY' ? '¥' : '$') + n.toLocaleString('en-US')
  const applied = rate && amount(value) === rate.suggested * 100
  return (
    <>
      <div className="ds-fields">
        {tier !== undefined && (
          <label>
            合作形式
            <select
              value={row.format}
              onChange={(e) => set({ ...row, format: e.target.value as Format })}
            >
              {Object.entries(formats).map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          报价币种
          <select
            value={row.currency}
            onChange={(e) => set({ ...row, currency: e.target.value as Currency })}
          >
            <option value="CNY">人民币 ¥</option>
            <option value="USD">美元 $</option>
          </select>
        </label>
        <label>
          期望到手金额
          <input
            required
            inputMode="decimal"
            maxLength={9}
            placeholder={row.currency === 'CNY' ? '输入人民币金额' : '输入美元金额'}
            value={value}
            onChange={(e) => set(setDraftAmount(row, e.target.value))}
          />
        </label>
      </div>
      {rate && (
        <div className="ds-guide ds-row" aria-live="polite">
          <div>
            <small>{formats[row.format]} · 推荐到手价</small>
            <strong>
              {display(rate.min)}
              {rate.max === null ? ' 起' : ' – ' + display(rate.max)}
            </strong>
          </div>
          <button
            type="button"
            className="secondary"
            disabled={!!applied}
            onClick={() => set(setDraftAmount(row, String(rate.suggested)))}
          >
            {applied ? '已采用' : '采用'} {display(rate.suggested)}
          </button>
          {row.currency === 'USD' && <small>按 $1 ≈ ¥{referenceCnyPerUsd} 估算，仅供参考。</small>}
        </div>
      )}
      {value !== '' && <Split offer={calculate(row)} />}
    </>
  )
}
export function Calculator() {
  const [row, set] = useState(() => setDraftAmount(blankOffer, '300'))
  return (
    <div className="ds-card form ds-calc">
      <div className="ds-row">
        <h2>费用试算</h2>
        <small>创作者免平台服务费</small>
      </div>
      <p>{charges}</p>
      <PriceInput row={row} set={set} />
    </div>
  )
}

function ListingForm({
  store,
  verifiedHandle,
  admissionEnabled,
  pricingTier,
  demo,
  close,
  send,
  busy,
  error,
}: {
  store: Store | null
  verifiedHandle?: string | null
  admissionEnabled?: boolean
  pricingTier?: number
  demo: boolean
  close: () => void
} & Controls) {
  const [manualTier, selectTier] = useState('')
  const verifiedTier = creatorTier(pricingTier ?? null)
  const tier = verifiedTier ?? creatorTier(Number(manualTier))
  const [rows, set] = useState<RateDraft[]>(
    () =>
      store?.offers.map(({ currency, format, net }) =>
        setDraftAmount({ currency, format, values: {} }, (net / 100).toFixed(2)),
      ) ?? [blankOffer],
  )
  const seen = new Set(rows.map((r) => r.currency + r.format))
  const duplicate = seen.size < rows.length
  const nextOffer = (['CNY', 'USD'] as const)
    .flatMap((currency) =>
      (Object.keys(formats) as Format[]).map((format) => ({
        currency,
        format,
        values: {},
      })),
    )
    .find((o) => !seen.has(o.currency + o.format))
  const valid = rows.every((r) => quote(r.currency, amount(draftAmount(r)))) && !duplicate
  const [today] = useState(() => Date.now())
  const until = dateOf(today + 90 * day)
  return (
    <Panel title={store ? '编辑报价与档期' : '开通达人工作台'} close={close}>
      <form
        className="panelbody ds-modal form"
        onSubmit={async (e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.currentTarget))
          if (
            valid &&
            (await send({
              ...data,
              action: 'list',
              version: store?.version ?? 0,
              offers: rows.map(calculate),
              consent: true,
            }))
          )
            close()
        }}
      >
        <div className="ds-fields">
          <label>
            X 用户名
            {demo ? (
              <input
                required
                name="handle"
                readOnly={!!store}
                defaultValue={store?.handle}
                placeholder="虚构用户名，如 demo_A"
                pattern="@?[A-Za-z0-9_]{1,15}"
              />
            ) : (
              <strong className="ds-tag">@{verifiedHandle} · X 已验证</strong>
            )}
          </label>
          <label>
            内容方向
            <select name="topics" required defaultValue={store?.topics ?? ''}>
              <option value="" disabled>
                请选择主要内容领域
              </option>
              {topics.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        <small>
          {demo ? '仅使用虚构账号模拟绑定。' : '已从本次 X 授权读取本人账号。'}绑定后不能自行更换用户名。
        </small>
        <label>
          本人代表作
          <input
            type="url"
            name="sampleUrl"
            required
            maxLength={512}
            defaultValue={store?.sampleUrl ?? ''}
            placeholder="https://x.com/用户名/status/帖子编号"
          />
          <small>
            请选择{admissionEnabled ? '近 ' + admissionRules.originalDays + ' 天发布的' : ''}
            本人公开原创帖。代表作链接仅供本人和运营查看。
          </small>
        </label>
        <label>
          合作简介
          <textarea
            name="intro"
            minLength={6}
            maxLength={180}
            required
            rows={3}
            defaultValue={store?.intro}
            placeholder="介绍你的受众和擅长的内容，不含账号、外链或联系方式"
          />
        </label>
        <div className="ds-fields">
          <label>
            可约起日 · UTC
            <input
              type="date"
              name="availableOn"
              max={until}
              required
              defaultValue={store?.availableOn ?? dateOf()}
            />
          </label>
          <label>
            可约截止日 · UTC
            <input
              type="date"
              name="through"
              required
              min={dateOf()}
              max={until}
              defaultValue={store?.through ?? dateOf(today + 30 * day)}
            />
          </label>
        </div>
        <small>每个 UTC 日仅接一单，档期结束自动停止展示。</small>
        <p>填写你完成全部交付后希望获得的报酬，平台不从中抽成。{charges}</p>
        {verifiedTier ? (
          <small>
            按本次登录的 {tierLabel(verifiedTier)}{' '}
            粉丝档推荐。可参考近期曝光、受众匹配度和制作成本自行调整。
          </small>
        ) : (
          <label>
            粉丝档位（选填，仅供本次试算）
            <select value={manualTier} onChange={(e) => selectTier(e.target.value)}>
              <option value="">选择档位查看推荐价，或直接填价</option>
              {creatorTiers.map((t) => (
                <option key={t.from} value={t.from}>
                  {tierLabel(t)}
                </option>
              ))}
            </select>
          </label>
        )}
        {rows.map((row, i) => (
          <div key={i} className="ds-offer form">
            <div className="ds-row">
              <b>报价 {i + 1}</b>
              {rows.length > 1 && (
                <button
                  type="button"
                  className="icon"
                  aria-label={'移除报价 ' + (i + 1)}
                  onClick={() => set(rows.filter((_, j) => i !== j))}
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>
            <PriceInput
              row={row}
              tier={tier}
              set={(next) => set(rows.map((r, j) => (i === j ? next : r)))}
            />
          </div>
        ))}
        {rows.length < 6 && nextOffer && (
          <button type="button" className="secondary" onClick={() => set([...rows, nextOffer])}>
            <Plus size={15} />
            添加报价
          </button>
        )}
        {duplicate && <p className="error">每个币种和合作形式只能设置一个报价。</p>}
        <PlatformRule>
          我同意运营查看本人 X
          主页和代表作，审核通过后向已登录品牌展示代号、简介、报价与档期，并在达人广场和 AI
          选人中参与站内匹配。交付链接将提供给合作品牌和运营。
          {demo
            ? '演示环境仅模拟交易。'
            : '品牌提交正式合作需求后，运营将另行核实商业授权、收款资格、档期及报价。'}
        </PlatformRule>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <small>
          {store?.reviewStatus === 'approved'
            ? '仅调整档期可直接生效。修改内容、代表作或报价后将暂停展示，需重新审核。'
            : '运营将核对账号、内容质量、合作简介和报价。通过后才能上架接单。'}
        </small>
        <button className="primary" disabled={busy || !valid}>
          {store?.reviewStatus === 'approved' ? '保存并更新' : '提交审核'}
        </button>
      </form>
    </Panel>
  )
}

export function AdmissionPanel({ value: a }: { value: Admission }) {
  const ready = a.status === 'eligible'
  return (
    <section className="ds-admission" aria-label="入驻资格">
      <div className="ds-row">
        <strong>入驻资格</strong>
        <span className={'ds-tag' + (ready ? '' : ' ds-warn')}>
          {ready ? '基础条件已满足' : a.status === 'unknown' ? '待核验' : '暂未达标'}
        </span>
      </div>
      <div className="ds-prices">
        <section>
          <small>X 粉丝数 · 至少 {admissionRules.followers} 人</small>
          <strong>
            {a.followers === null ? '待核验' : a.followers.toLocaleString('zh-CN') + ' 人'}
          </strong>
        </section>
        <section>
          <small>账号年龄 · 至少 {admissionRules.ageDays} 天</small>
          <strong>{a.ageDays === null ? '待核验' : a.ageDays + ' 天'}</strong>
        </section>
      </div>
      <p>
        {admissionHint(a)}{' '}
        {!ready && (
          <a className="link" href="/beta">
            管理登录账号 →
          </a>
        )}
      </p>
    </section>
  )
}

export function CreatorHome({ data, ...controls }: { data: Desk } & Controls) {
  const [edit, open] = useState(false),
    s = data.store
  const needsLogin = !data.demo && (!data.verifiedHandle || (s && s.handle !== data.verifiedHandle))
  const blocked = !!data.admission && data.admission.status !== 'eligible'
  if (!data.canList)
    return (
      <>
        <div className="ds-card">
          <h2>使用 X 账号开通达人身份</h2>
          <a className="link" href="/beta">
            管理登录账号 →
          </a>
          <p>
            达人入驻需核验本人 X 账号，Google 账号可用于品牌投放。请先退出，再使用 X 登录并完成二次验证。
          </p>
        </div>
        <CreatorRights />
      </>
    )
  return (
    <>
      <div className="ds-card ds-shop">
        <div className="ds-row">
          <div className="ds-identity">
            <Avatar id={num(s?.id ?? 'star')} size={50} />
            <div>
              <h2>{s ? '@' + s.handle : '申请成为达人'}</h2>
              <small>
                {s
                  ? alias(s.id) + ' · ' + s.topics
                  : '来自各地的创作者都可申请。选择内容领域，提交本人作品、报价与档期，审核通过后接受品牌邀请。'}
              </small>
            </div>
          </div>
          <div className="flexrow">
            {s?.listed && (
              <button
                className="secondary"
                disabled={controls.busy}
                onClick={() => controls.send({ action: 'pause', version: s.version })}
              >
                暂停接单
              </button>
            )}
            <button className="primary" disabled={!!needsLogin || blocked} onClick={() => open(true)}>
              {!s
                ? '申请入驻'
                : s.reviewStatus === 'returned'
                  ? '修改并重新申请'
                  : s.reviewStatus === 'pending'
                    ? '编辑申请'
                    : s.listed
                      ? '修改报价与档期'
                      : '恢复上架'}
            </button>
          </div>
        </div>
        {data.admission && !needsLogin && <AdmissionPanel value={data.admission} />}
        {needsLogin && (
          <p className="ds-banner ds-warn">
            本次登录未能确认绑定的 X 用户名。请
            <a className="link" href="/beta">
              退出后使用原 X 账号重新登录
            </a>
            。如已改名，请联系运营。
          </p>
        )}
        {s && (
          <>
            {s.reviewStatus === 'pending' && (
              <div className="ds-banner">
                申请已提交，审核期间品牌看不到你的报价。可在这里刷新查看进度。
              </div>
            )}
            {s.reviewStatus === 'returned' && (
              <div className="ds-banner ds-warn">
                <strong>运营反馈</strong>
                <p>{s.reviewNote}</p>
              </div>
            )}
            <p>{s.intro}</p>
            <div className="flexrow">
              <span className="ds-tag">
                {s.reviewStatus === 'pending'
                  ? '待审核'
                  : s.reviewStatus === 'returned'
                    ? '需修改'
                    : !s.listed
                      ? '已暂停'
                      : s.through < dateOf()
                        ? '档期已过'
                        : '已上架'}
              </span>
              <small>
                {s.availableOn} 至 {s.through} · UTC
              </small>
            </div>
            <div className="ds-prices">
              {s.offers.map((o) => (
                <section key={o.format + o.currency}>
                  <strong>
                    {formats[o.format]} · 到手 {money(o.net, o.currency)}
                  </strong>
                  <small>品牌参考合计 {money(total(o), o.currency)}</small>
                </section>
              ))}
            </div>
          </>
        )}
      </div>
      {!needsLogin && s?.reviewStatus === 'approved' && <CreatorBank data={data} />}
      {data.collaborations && (
        <section className="ds-card">
          <h2>正式合作需求</h2>
          <p>
            最近 30 条 ·
            收到需求后，请与运营确认档期和报酬，按指引完成收款认证。以品牌付款和运营确认结果为准。
          </p>
          {!data.collaborations.length && <small>暂无正式合作需求</small>}
          {data.collaborations.map((x, i) => (
            <div className="ds-row" key={i}>
              <div>
                <strong>
                  {x.brand} · {formats[x.format as Format]}
                </strong>
                <p>
                  {x.when} UTC · 单号尾号 {x.short}
                </p>
                {x.payout && (
                  <small>
                    {x.payout.blocked ? (
                      '付款核对中，请联系运营'
                    ) : (
                      <>
                        {x.payout.sentUsd > 0 && (
                          <>
                            Stripe 已汇出约定报酬 {money(x.payout.sentUsd, 'USD')}{' '}
                            等值，实际到账请查收款账户。{' '}
                          </>
                        )}
                        {x.payout.pending && '有款项待确认或处理中。'}
                      </>
                    )}
                  </small>
                )}
              </div>
              <span className="ds-tag">
                {statuses[x.status as OrderState]}
                {x.step !== 'SELECTED' && ' · ' + steps[x.step as Step]}
              </span>
            </div>
          ))}
        </section>
      )}
      {data.totals.map((t) => (
        <div key={t.currency} className="ds-card">
          <div className="ds-row">
            <h2>
              {!data.demo && '历史'}模拟收益 · {t.currency}
            </h2>
            <small>按币种独立汇总</small>
          </div>
          <div className="ds-breakdown">
            <div>
              <small>待验收</small>
              <strong>{money(t.due, t.currency)}</strong>
            </div>
            <div>
              <small>争议冻结</small>
              <strong>{money(t.frozen, t.currency)}</strong>
            </div>
            <div>
              <small>已结算</small>
              <strong>{money(t.paid, t.currency)}</strong>
            </div>
          </div>
        </div>
      ))}
      <CreatorRights />
      {edit && !blocked && !needsLogin && (
        <ListingForm
          admissionEnabled={!!data.admission}
          pricingTier={data.pricingTier ?? data.admission?.followers ?? undefined}
          store={s}
          verifiedHandle={data.verifiedHandle}
          demo={data.demo}
          close={() => open(false)}
          {...controls}
        />
      )}
    </>
  )
}

function Booking({
  listing: s,
  close,
  ...controls
}: { listing: Listing; close: () => void } & Controls) {
  const [index, setIndex] = useState(0)
  const [key] = useState(() => crypto.randomUUID())
  const offer = s.offers[index],
    dates = days(s.availableOn, s.through, s.booked)
  return (
    <Panel title={'发起合作 · ' + alias(s.id)} close={close}>
      <form
        className="panelbody form ds-modal"
        onSubmit={async (e) => {
          e.preventDefault()
          const fields = Object.fromEntries(new FormData(e.currentTarget))
          if (
            await controls.send({
              ...fields,
              action: 'place',
              requestKey: key,
              storeId: s.id,
              version: s.version,
              offer,
              expectedGross: total(offer),
              simulation: true,
            })
          )
            close()
        }}
      >
        <p>{s.intro}</p>
        <div className="ds-fields">
          <label>
            合作报价
            <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
              {s.offers.map((o, i) => (
                <option value={i} key={i}>
                  {formats[o.format]} · 合计 {money(total(o), o.currency)}
                </option>
              ))}
            </select>
          </label>
          <label>
            约定发布日期 · UTC
            <select required name="scheduled">
              {dates.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
        </div>
        <Split offer={offer} />
        <small>{charges}服务包括交付验收、争议处理和账单支持。自助小单仅提供账单样张。</small>
        <label>
          品牌或产品名
          <input name="brand" required maxLength={80} placeholder="产品名称" />
        </label>
        <label>
          合作要求
          <textarea
            name="brief"
            required
            minLength={10}
            maxLength={1800}
            rows={5}
            placeholder="请写明卖点、内容要求、披露要求和发布时间。不要填写敏感信息。"
          />
        </label>
        <small>接单前可取消。发布满 24 小时验收后结算 80%，留存满 7 天并核对报告后结清余款。</small>
        <PlatformRule key={index}>确认达人报酬、另付服务费和档期。模拟下单不会扣款。</PlatformRule>
        {controls.error && (
          <p className="error" role="alert">
            {controls.error}
          </p>
        )}
        <button disabled={controls.busy || !dates.length} className="primary">
          模拟付款 {money(total(offer), offer.currency)} 并邀请
        </button>
      </form>
    </Panel>
  )
}

function ManagedBooking({ listing: s, close }: { listing: Listing; close: () => void }) {
  const [index, setIndex] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [receipt, setReceipt] = useState<{ orderNo: string; code?: string }>()
  const retry = useRef<{ body: string; key: string; proof: string } | null>(null)
  const offer = s.offers[index],
    dates = days(s.availableOn, s.through, s.booked)
  return (
    <Panel
      title={receipt ? '正式合作需求已提交' : '发起正式合作 · ' + alias(s.id)}
      close={() => {
        if (!busy) close()
      }}
    >
      {receipt ? (
        <div className="panelbody form ds-modal" role="status">
          <h2>{receipt.orderNo}</h2>
          <p>待运营接单，尚未扣款。请留意联系邮箱，在「我的投放」查看进度和最终报价。</p>
          {receipt.code && <ReceiptCode code={receipt.code} orderNo={receipt.orderNo} />}
          <a href="/orders" className="primary">
            查看我的投放 →
          </a>
        </div>
      ) : (
        <form
          className="panelbody form ds-modal"
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy) return
            const f = new FormData(e.currentTarget)
            const body = JSON.stringify({
              brandName: f.get('brandName'),
              description: f.get('description'),
              contactEmail: f.get('contactEmail'),
              launchDate: f.get('launchDate'),
              targetBudgetUsd: Number(f.get('targetBudgetUsd')),
              items: [{ publicId: storeKey(s.id), version: s.version }],
              booking: { storeId: s.id, offer, expectedGross: total(offer), terms: 'managed-v1' },
              acceptManualQuote: true,
            })
            if (retry.current?.body !== body)
              retry.current = { body, key: crypto.randomUUID(), proof: crypto.randomUUID() }
            const { key, proof } = retry.current
            setBusy(true)
            setError('')
            try {
              setReceipt(
                await api<{ orderNo: string; code?: string }>('campaigns', {
                  method: 'POST',
                  body,
                  headers: { 'idempotency-key': key, 'x-receipt-proof': proof },
                }),
              )
            } catch (e) {
              setError(err(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          <p>{s.intro}</p>
          <div className="ds-fields">
            <label>
              合作形式与参考价
              <select disabled={busy} value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                {s.offers.map((o, i) => (
                  <option key={i} value={i}>
                    {formats[o.format]} · {money(total(o), o.currency)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              期望发布日期 · UTC
              <select name="launchDate" required>
                {dates.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
          </div>
          <Split offer={offer} />
          <small>{charges}以上为参考金额。提交不锁定档期，最终含税美元报价需另行确认。</small>
          <div className="ds-fields">
            <label>
              品牌或产品名
              <input required name="brandName" maxLength={80} />
            </label>
            <label>
              联系邮箱
              <input required name="contactEmail" type="email" maxLength={254} />
            </label>
          </div>
          <label>
            品牌预算（美元）
            <input
              required
              name="targetBudgetUsd"
              type="number"
              min={1}
              max={1000000}
              step={1}
              placeholder="请填写整数美元预算"
            />
          </label>
          <label>
            合作要求
            <textarea
              name="description"
              required
              minLength={10}
              maxLength={1800}
              rows={4}
              placeholder="请写明产品、内容要求、披露要求和发布时间，至少 10 个字。"
            />
          </label>
          <PlatformRule key={index}>
            我同意由运营核实达人收款资格、档期和报价。提交不扣款，后续由我在「我的投放」核对{' '}
            {brand.merchant} 的含税美元报价，自行前往 Stripe 付款。
          </PlatformRule>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy || !dates.length}>
            {busy ? '提交中…' : '提交正式合作需求'}
          </button>
        </form>
      )}
    </Panel>
  )
}
export function Shelf({ data, ...controls }: { data: Desk } & Controls) {
  const [selected, set] = useState<Listing | null>(null)
  return (
    <>
      <div className="ds-listings">
        {data.listings.map((s) => {
          const next = days(s.availableOn, s.through, s.booked)[0]
          return (
            <article className="ds-card" key={s.id}>
              <div className="ds-identity">
                <Avatar id={num(s.id)} size={46} />
                <div>
                  <h2>
                    {alias(s.id)}
                    {s.own && ' · 本人'}
                  </h2>
                  <small>{s.topics}</small>
                </div>
              </div>
              <p>{s.intro}</p>
              {s.offers.map((o) => (
                <div className="ds-row" key={o.currency + o.format}>
                  <span>{formats[o.format]}</span>
                  <b>
                    {data.demo ? '合计' : '参考合计'} {money(total(o), o.currency)}
                  </b>
                </div>
              ))}
              <small className="flexrow">
                <CalendarDays size={15} />
                {next ? '最早可约 ' + next : '暂无空档'}
              </small>
              <button
                disabled={s.own || !next || controls.busy || (!data.demo && !data.liveRequests)}
                className="secondary"
                onClick={() => set(s)}
              >
                {s.own ? (
                  '本人不可下单'
                ) : !data.demo && !data.liveRequests ? (
                  '正式合作暂不可用'
                ) : (
                  <>
                    发起合作 <ArrowRight size={16} />
                  </>
                )}
              </button>
            </article>
          )
        })}
      </div>
      {selected &&
        data.listings.some(
          (s) =>
            !s.own &&
            s.id === selected.id &&
            s.version === selected.version &&
            s.booked.join() === selected.booked.join(),
        ) &&
        (data.demo ? (
          <Booking listing={selected} close={() => set(null)} {...controls} />
        ) : (
          data.liveRequests && <ManagedBooking listing={selected} close={() => set(null)} />
        ))}
    </>
  )
}
