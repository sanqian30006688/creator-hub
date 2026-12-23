'use client'
import { useState } from 'react'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import type { Deal } from '@/contracts/deals'
import {
  actions,
  actionNames,
  actors,
  day,
  formats,
  labels,
  money,
  outcome,
  closed,
  type Action,
  type Role,
} from '@/domain/deals'
import { BuyerInvoice } from '../buyer-invoice'
import { Panel } from '../common'
import { alias, PlatformRule, type Controls } from './offers'

const prompt: Partial<Record<Action, string>> = {
  decline: '拒绝原因',
  revise: '修改意见',
  first: '核验发布内容和连续可见满 24 小时的凭证',
  report: '留存满 7 天的投放报告、统计日期及曝光和互动数据',
  submit: '完整稿件',
  finish: '终验凭证与报告确认',
  open: '争议原因、诉求及相关证据',
  reply: '答辩说明与证据',
  propose: '处理依据与建议',
  appeal: '复核理由与补充证据',
  resolve: '确认双方意见及最终裁定依据',
  publish: '本人发布的 X 帖子链接',
}
const stamp = (v: string) => v.slice(0, 16).replace('T', ' ') + ' UTC'
function Resolution({ o, rate }: { o: Deal; rate: number }) {
  const { paid, refunded, earned } = outcome(o.gross, o.fee, rate)
  return (
    <div className="ds-highlight">
      按 {rate}% 结算，达人累计应得 {money(paid, o.currency)}，品牌退款 {money(refunded, o.currency)}
      ，平台留存 {money(earned, o.currency)}。
      {o.stage === 'disputed' && o.paid > paid && '需冲回 ' + money(o.paid - paid, o.currency) + '。'}
    </div>
  )
}
function Perform({
  o,
  action,
  close,
  send,
  busy,
  error,
}: { o: Deal; action: Action; close: () => void } & Controls) {
  const [rate, set] = useState(o.rate ?? 80)
  const proof = prompt[action]
  return (
    <Panel title={actionNames[action]} close={close} small>
      <form
        className="panelbody form ds-modal"
        onSubmit={async (e) => {
          e.preventDefault()
          const fields = Object.fromEntries(new FormData(e.currentTarget))
          if (
            await send({
              action,
              id: o.id,
              version: o.version,
              ...fields,
              ...(action === 'propose' ? { rate } : {}),
            })
          )
            close()
        }}
      >
        <b>
          {o.brand} · {formats[o.format]} · {o.scheduled}
        </b>
        <p>{o.brief}</p>
        {action === 'accept' && (
          <div className="ds-highlight">
            预计到手 {money(o.gross - o.fee, o.currency)}
            。确认后将占用该日档期，当天其他待接邀请会自动拒绝。
          </div>
        )}
        {action === 'accept' && <PlatformRule />}
        {(action === 'cancel' || action === 'decline') && (
          <p>将向品牌模拟全额退款 {money(o.gross, o.currency)}。</p>
        )}
        {action === 'open' && <p>立案后冻结本单收益，另一方可以提交证据，由运营裁定。</p>}
        {action === 'approve' && <p className="ds-highlight">{o.draft}</p>}
        {action === 'propose' && (
          <label>
            累计履约比例
            <select value={rate} onChange={(e) => set(Number(e.target.value))}>
              {[0, 30, 80, 100].map((r) => (
                <option key={r} value={r}>
                  {r}%
                </option>
              ))}
            </select>
          </label>
        )}
        {['resolve', 'propose'].includes(action) && <Resolution o={o} rate={rate} />}
        {proof && (
          <label>
            {proof}
            <textarea
              name="note"
              required
              minLength={action === 'submit' ? 5 : 3}
              maxLength={action === 'submit' ? 4000 : action === 'publish' ? 120 : 1500}
              rows={action === 'submit' ? 8 : 4}
              defaultValue={action === 'submit' ? (o.draft ?? '') : ''}
              placeholder={
                action === 'publish'
                  ? 'https://x.com/username/status/123'
                  : '请勿填写密钥、收款账号等隐私信息'
              }
            />
          </label>
        )}
        <small>操作记录对双方和运营可见。仅模拟记账，资金不会实际划转。</small>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          确认 · {actionNames[action]}
        </button>
      </form>
    </Panel>
  )
}
function waiting(o: Deal) {
  if (o.stage === 'disputed')
    return o.rate !== null
      ? o.challenged
        ? '复核方案已提交，等待运营确认。'
        : '等待运营确认方案，可在确认前申请一次复核。'
      : o.reply
        ? '已提交答辩，等待运营处理。'
        : '等待答辩，48 小时未答辩后可由运营提出方案。'
  if (o.stage === 'published' || o.stage === 'retained')
    return (
      (o.stage === 'published' ? '品牌最早首验时间 ' : '达人最早提交报告时间 ') +
      stamp(
        new Date(Date.parse(o.publishedAt!) + (o.stage === 'published' ? day : day * 7)).toISOString(),
      )
    )
  if (o.stage === 'approved') return '达人可在约定日期起提交发布链接。'
  if (o.stage === 'pending') return '达人接单前可取消，超过约定日期仍未接单将模拟全额退款。'
  return null
}
export function OrderCard({ o, role, ...controls }: { o: Deal; role: Role } & Controls) {
  const [action, set] = useState<Action | null>(null)
  const available = actions(o, role)
  const cash = (v: number) => money(v, o.currency)
  const last = o.events[o.events.length - 1]
  return (
    <article className="ds-card ds-order">
      <div className="ds-row">
        <div>
          <small>
            {o.orderNo} · {o.scheduled} UTC · {formats[o.format]}
          </small>
          <h2>
            {o.brand} <small> / {alias(o.storeId)}</small>
          </h2>
        </div>
        <span
          className={
            'ds-tag ' + (o.stage === 'disputed' ? 'ds-warn' : closed.includes(o.stage) ? 'ds-muted' : '')
          }
        >
          {labels[o.stage]}
        </span>
      </div>
      <p>{o.brief}</p>
      <div className="ds-prices">
        <section>
          <small>品牌应付合计</small>
          <strong>{cash(o.gross)}</strong>
        </section>
        <section>
          <small>品牌服务费</small>
          <strong>{cash(o.fee)}</strong>
        </section>
        <section>
          <small>约定到手</small>
          <strong>{cash(o.gross - o.fee)}</strong>
        </section>
        <section>
          <small>已模拟结算</small>
          <strong>{cash(o.paid)}</strong>
        </section>
        {o.refunded > 0 && (
          <section>
            <small>已模拟退款</small>
            <strong>{cash(o.refunded)}</strong>
          </section>
        )}
      </div>
      {o.draft && (
        <details open={o.stage === 'draft'}>
          <summary>
            查看稿件 <ChevronDown size={14} />
          </summary>
          <p>{o.draft}</p>
        </details>
      )}
      {o.link && (
        <a className="link flexrow" href={o.link} target="_blank" rel="noopener noreferrer">
          查看 X 交付 <ArrowUpRight size={14} />
        </a>
      )}
      {o.rate !== null && <Resolution o={o} rate={o.rate} />}
      {last.note && last.action !== 'submit' && last.action !== 'place' && last.action !== 'publish' && (
        <div className="ds-highlight">
          {actors[last.actor]} · {actionNames[last.action]}　{last.note}
        </div>
      )}
      {waiting(o) && <small>{waiting(o)}</small>}
      <div className="ds-row">
        <small>更新于 {stamp(o.updatedAt)}</small>
        <div className="flexrow">
          {role === 'brand' && <BuyerInvoice orderNo={o.orderNo} />}
          {available.map((k, i) => (
            <button
              key={k}
              className={k === 'open' ? 'link' : i ? 'secondary' : 'primary'}
              disabled={controls.busy}
              onClick={() => set(k)}
            >
              {actionNames[k]}
            </button>
          ))}
        </div>
      </div>
      <details>
        <summary>
          履约记录 · {o.events.length} <ChevronDown size={14} />
        </summary>
        {[...o.events].reverse().map((e, i) => (
          <div className="ds-event" key={i}>
            <small>
              {stamp(e.at)} · {actors[e.actor]} · {actionNames[e.action]}
            </small>
            {e.note && <p>{e.note}</p>}
            {!!e.paidDelta && (
              <b>
                {e.paidDelta < 0 ? '模拟冲回 ' : '模拟结算 '}
                {cash(Math.abs(e.paidDelta))}
              </b>
            )}
            {!!e.refund && <b> 模拟退款 {cash(e.refund)}</b>}
          </div>
        ))}
      </details>
      {action && <Perform o={o} action={action} close={() => set(null)} {...controls} />}
    </article>
  )
}
