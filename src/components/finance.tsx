'use client'
import { useState } from 'react'
import { Scale, WalletCards, FileText, ListChecks } from 'lucide-react'
import type { AdminOrder } from '@/contracts/admin'
import { brand } from '@/domain/brand'
import {
  forecastProfit,
  channels,
  directions,
  kinds,
  nativeShare,
  parties,
  rates,
  reasons,
  stages,
  type Book,
  type Entry,
  type Action,
} from '@/domain/finance'
import { usdCents as usd } from '@/domain/pricing'
import { fields, PaymentForm, type Send } from './transfers'
import { Invoice } from './invoice'
import './finance.css'

type Balance = Book['lines'][number]
const stateName = { pending: '待核对', success: '已确认', failed: '已失败' }
const tabNames = ['分项与纠纷', '渠道对账', 'Invoice', '处理记录']
const icons = [Scale, WalletCards, FileText, ListChecks]

function Proof({
  label,
  button,
  send,
}: {
  label: string
  button: string
  send: (proof: string) => void
}) {
  return (
    <form className="form sub" onSubmit={(e) => send(fields(e).proof)}>
      <label>
        {label}
        <input name="proof" required minLength={3} maxLength={500} />
      </label>
      <button className="secondary">{button}</button>
    </form>
  )
}
function CaseReview({ line: l, send }: { line: Balance; send: Send }) {
  const { dispute: d, itemId } = l
  const [rate, setRate] = useState<number>(rates[l.stage])
  if (!d)
    return (
      <details>
        <summary>登记争议并冻结该分项</summary>
        <form className="form sub" onSubmit={(e) => send({ kind: 'open', itemId, ...fields(e) })}>
          <div className="pair">
            <label>
              提出方
              <select name="party">
                {Object.entries(parties).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              争议类型
              <select name="category">
                {Object.entries(reasons).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            诉求、任务版本及证据编号
            <textarea name="proof" required minLength={3} maxLength={500} />
          </label>
          <button className="secondary">确认立案</button>
        </form>
      </details>
    )
  if (d.decided)
    return (
      <p>
        已裁定按 {l.rate}% 结算 · {d.proposal?.reason}
      </p>
    )
  const act = (kind: string) => (proof: string) => send({ kind, itemId, proof })
  const pct = d.proposal?.rate ?? rate
  const earned = Math.round((l.price * pct) / 100)
  const refund = l.gross - Math.round((l.gross * pct) / 100)
  return (
    <div className="note sub">
      <strong>
        {parties[d.party]}提出 · {reasons[d.category]} · {d.appealed ? '复核中' : '冻结中'}
      </strong>
      <p>提出方证据 · {d.claim}</p>
      {!d.response ? (
        <Proof label="对方答辩、证据或送达及逾期记录" button="保存答辩" send={act('respond')} />
      ) : (
        <>
          <p>已核对答辩 · {d.response}</p>
          <small>
            核对分项约定，以证据判断责任。优先协商补发或改正。未承诺效果时，曝光低本身不扣款。
          </small>
          <p>
            按 {pct}% 结算，达人累计应得 {usd(earned)}，品牌应退 {usd(refund)}，平台留存{' '}
            {usd(l.gross - refund - earned)}。{l.paid > earned && '需追回 ' + usd(l.paid - earned)}
          </p>
          {!d.proposal ? (
            <form
              className="form sub"
              onSubmit={(e) => send({ kind: 'propose', itemId, rate, ...fields(e) })}
            >
              <label>
                建议结算比例
                <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
                  {rates.map((r, i) => (
                    <option key={r} value={r}>
                      {r}% · {stages[i]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                责任归属、已认可的工作及裁定依据
                <textarea required name="reason" minLength={3} maxLength={500} />
              </label>
              <button className="secondary">提交{d.appealed ? '复核' : '初步'}方案</button>
            </form>
          ) : (
            <>
              <p>方案依据 · {d.proposal.reason}</p>
              {!d.appealed && (
                <details>
                  <summary>申请一次复核</summary>
                  <Proof label="异议方及新增证据" send={act('appeal')} button="重新审查" />
                </details>
              )}
              {l.reserved ? (
                <p>请先核清该项在途付款。</p>
              ) : (
                <Proof
                  label="双方确认，或复核期届满及最终决定凭证（锁定后不可修改）"
                  button="确认最终裁定"
                  send={act('decide')}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
function Settlement({
  alipayAvailable,
  managed,
  book,
  line: l,
  send,
  demo,
  stopped,
}: {
  book: Book
  line: Balance
  alipayAvailable: boolean
  managed: boolean
  send: Send
  demo: boolean
  stopped: boolean
}) {
  return (
    <>
      <div className="moneyGrid">
        {[
          ['品牌分项', l.gross],
          ['约定到手', l.price],
          ['累计已付', l.paid],
          ['在途付款', l.reserved],
          ['可付余额', stopped || l.frozen ? 0 : l.due],
          ['待退余额', l.refund],
          ['已退品牌', l.refunded],
          ['待追回', l.recover],
        ].map(([label, n]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{usd(Number(n))}</strong>
          </div>
        ))}
      </div>
      {l.refunding + l.recovering > 0 && (
        <small>
          在途退款 {usd(l.refunding)} · 在途追回 {usd(l.recovering)}
        </small>
      )}
      {!l.dispute && !stopped && l.stage < 3 && (
        <details>
          <summary>
            下一步 · {stages[l.stage + 1]}（累计 {rates[l.stage + 1]}%）
          </summary>
          <form
            className="form sub"
            onSubmit={(e) => {
              const { proof, time } = fields(e)
              send({
                kind: 'accept',
                itemId: l.itemId,
                stage: l.stage + 1,
                proof,
                publishedAt: time ? new Date(time).toISOString() : undefined,
              })
            }}
          >
            {l.stage === 1 && (
              <label>
                实际发布时刻（本地时间）
                <input name="time" type="datetime-local" required />
              </label>
            )}
            <label>
              {
                [
                  '品牌批准最终稿的版本及凭证',
                  '约定账号、披露和连续可见满 24 小时的凭证',
                  '已核验、留存满 7 天及最新报告凭证',
                ][l.stage]
              }
              <input name="proof" required minLength={3} maxLength={500} />
            </label>
            <button className="secondary">确认节点</button>
          </form>
        </details>
      )}
      <CaseReview line={l} send={send} />
      {!managed &&
        (book.channel === 'stripe' || (book.channel === 'alipay' && alipayAvailable)) &&
        !l.frozen &&
        !stopped &&
        (['payout', 'refund', 'recovery'] as const).map((direction) => {
          const limit = { payout: l.due, refund: l.refund, recovery: l.recover }[direction]
          return limit > 0 ? (
            <PaymentForm
              key={direction}
              book={book}
              demo={demo}
              send={send}
              itemId={l.itemId}
              direction={direction}
              limit={limit}
            />
          ) : null
        })}
    </>
  )
}

export function ChannelTable({ rows }: { rows: Book['summary'] }) {
  return (
    <div className="moneyTable" tabIndex={0}>
      <table>
        <caption>渠道流水汇总 · USD 等值，仅计已确认金额</caption>
        <thead>
          <tr>
            {[
              '渠道',
              '品牌收款',
              '达人付款',
              '退款',
              '追回',
              '平台手续费',
              '历史达人手续费',
              '净流入',
              '待核对 / 失败',
            ].map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows
            .filter(
              (r) =>
                r.channel === 'stripe' ||
                r.fund ||
                r.payout ||
                r.refund ||
                r.recovery ||
                r.pending ||
                r.failed,
            )
            .map((r) => (
              <tr key={r.channel}>
                <th>{channels[r.channel]}</th>
                {[r.fund, r.payout, r.refund, r.recovery, r.platformFee, r.creatorFee, r.net].map(
                  (n, i) => (
                    <td key={i}>{usd(n)}</td>
                  ),
                )}
                <td>
                  {r.pending} / {r.failed}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  )
}
function Receipt({
  entry: e,
  send,
  name,
  managed,
}: {
  managed: boolean
  entry: Entry
  send: Send
  name?: string
}) {
  const net = e.cents - (e.bearer === 'creator' ? e.fee : 0)
  return (
    <details open={e.state === 'pending'} className="note">
      <summary>
        {stateName[e.state]} · {channels[e.channel]} {e.network} · {name} {directions[e.direction]} ·{' '}
        {usd(e.cents)}
      </summary>
      <p>
        {e.at.slice(0, 16).replace('T', ' ')} UTC · {e.reference} · {e.native} {e.currency}
      </p>
      <p>
        {e.bearer === 'platform' ? '平台' : '达人'}承担手续费 {usd(e.fee)} {e.feeConsent}
        {e.direction === 'payout' && e.state !== 'failed' && (
          <>
            {' '}
            · {e.state === 'success' ? '实际' : '预计'}到账 {usd(net)}（
            {nativeShare(e.native, e.currency, net, e.cents)} {e.currency}）
          </>
        )}
      </p>
      <small>
        受理依据 · {e.proof} {e.confirmation && ' · 结果凭证 ' + e.confirmation}
      </small>
      {e.state === 'pending' && (e.channel === 'stripe' || e.channel === 'alipay') && !managed && (
        <form
          className="form sub"
          onSubmit={(ev) => {
            const f = fields(ev)
            send({ kind: 'check', entry: e.id, proof: f.proof, success: f.result === 'yes' })
          }}
        >
          <small>仅凭终态凭证核销。已发送、待处理或尚未确认时保留在途状态。</small>
          <div className="pair">
            <label>
              核实结果
              <select name="result" required defaultValue="">
                <option value="" disabled>
                  请选择
                </option>
                <option value="yes">已确认到账</option>
                <option value="no">失败且无资金转移</option>
              </select>
            </label>
            <label>
              收款结果凭证或失败原因
              <input required name="proof" minLength={3} maxLength={500} />
            </label>
          </div>
          <button className="primary">确认并记账</button>
        </form>
      )}
    </details>
  )
}
const description = (a: Action) => {
  if (a.kind === 'propose') return a.rate + '% · ' + a.reason
  if (a.kind === 'invoice') return a.number
  if (a.kind === 'fund') return a.agreement
  if (a.kind === 'accept') return stages[a.stage] + ' ' + (a.publishedAt ?? '') + ' · ' + a.proof
  if (a.kind === 'open') return parties[a.party] + ' · ' + reasons[a.category] + ' · ' + a.proof
  if (a.kind === 'send') return a.reference + ' · ' + a.proof
  if (a.kind === 'check') return (a.success ? '成功' : '失败') + ' · ' + a.proof
  return a.proof
}
export function Finance({
  order,
  send,
  demo,
  busy,
}: {
  order: AdminOrder
  send: Send
  demo: boolean
  busy: boolean
}) {
  const [tab, setTab] = useState(0)
  const book = order.finance
  if (!book) return null
  const aliases = new Map(
    order.items.map((i) => [i.id, (i.selectionSnapshot as { publicId: string }).publicId]),
  )
  const pending = book.entries.filter((e) => e.state === 'pending').length
  const stopped = !!(book.hold || order.holdReason)
  const costs = order.pricing?.result.costs
  return (
    <section id="finance" className="box sub finance">
      <div className="line">
        <h2>结算中心</h2>
        <span className="chip">
          {stopped ? '整单止付' : book.settled ? '已结清' : channels[book.channel] + ' 收款'}
        </span>
      </div>
      <p>
        {demo ? '模拟账本' : '人工登记'} · 不触发转账、扣款或退款。原收款 {usd(book.gross)} · 已退款{' '}
        {usd(book.refunded)} · 预计税额 {usd(book.retainedTax)} · 品牌服务费 {usd(book.fee)} · 平台手续费{' '}
        {usd(book.platformFees)}
      </p>
      {costs && (
        <p>
          预计税前结余 {usd(forecastProfit(book, costs))} · 按分项裁定及已确认手续费更新，含待追回风险{' '}
          {usd(book.overdue)}。
        </p>
      )}
      <div className="flexrow">
        {tabNames.map((t, i) => {
          const Icon = icons[i]
          return (
            <button
              key={t}
              className={i === tab ? 'primary' : 'secondary'}
              aria-pressed={i === tab}
              onClick={() => setTab(i)}
            >
              <Icon size={15} />
              {t}
              {i === 1 && pending > 0 ? ' (' + pending + ')' : ''}
            </button>
          )
        })}
      </div>
      <fieldset key={order.version} disabled={busy} className="sub">
        {tab === 0 && (
          <>
            <small>
              约定凭证 · {book.agreement}。定稿后计 30%，发布满 24 小时累计可付 80%，满 7
              天并核验报告后付清。登记后前往渠道对账确认结果。
            </small>
            <details>
              <summary>{book.hold ? '整单止付中 · ' + book.hold : '遇到拒付或整单风险时止付'}</summary>
              <Proof
                label={book.hold ? '解除原因及渠道结案凭证' : '止付原因及渠道争议编号'}
                button={book.hold ? '解除整单止付' : '暂停整单结算'}
                send={(proof) => send({ kind: book.hold ? 'release' : 'hold', proof })}
              />
            </details>
            {book.lines.map((l) => (
              <div key={l.itemId} className="sub balance">
                <div className="line">
                  <strong>
                    {aliases.get(l.itemId)} · {stages[l.stage]}
                  </strong>
                  <span className="chip">
                    {l.frozen
                      ? '争议冻结'
                      : stopped
                        ? '止付'
                        : l.settled
                          ? '已结清'
                          : l.dispute?.decided
                            ? '已裁定'
                            : '处理中'}
                  </span>
                </div>
                <Settlement
                  alipayAvailable={order.alipayAvailable}
                  managed={order.stripeManaged}
                  line={l}
                  book={book}
                  stopped={stopped}
                  demo={demo}
                  send={send}
                />
              </div>
            ))}
          </>
        )}
        {tab === 1 && (
          <>
            <ChannelTable rows={book.summary} />
            <small>
              渠道费用计入品牌报价，平台按约定报酬分账。历史扣费保留原记录。退款关联原收款{' '}
              {book.entries[0].reference}。
            </small>
            {[...book.entries].reverse().map((e) => (
              <Receipt
                managed={order.stripeManaged}
                key={e.id}
                entry={e}
                name={aliases.get(e.itemId ?? '')}
                send={send}
              />
            ))}
          </>
        )}
        {tab === 2 &&
          (order.stripeLive ? (
            <p>
              由 {brand.merchant} 收款，品牌可在「我的投放」查看 Stripe 收据。正式订单不生成账单样张。
            </p>
          ) : (
            <Invoice book={book} order={order} demo={demo} send={send} />
          ))}
        {tab === 3 &&
          [...book.history].reverse().map(({ at, action: a, id }) => (
            <div key={id} className="work">
              <small>{at.slice(0, 16).replace('T', ' ')} UTC</small>
              <strong>
                {'itemId' in a ? aliases.get(a.itemId) : ''} {kinds[a.kind]}
              </strong>
              <span>{description(a)}</span>
            </div>
          ))}
      </fieldset>
    </section>
  )
}
