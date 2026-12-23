'use client'
import { useState } from 'react'
import { CircleDollarSign, Plus } from 'lucide-react'
import { Panel } from './common'
import { modeTitle, styles, type Status } from '@/domain/modes'
import { languages, niches } from '@/domain/metrics'
import type { AdminCreator } from '@/contracts/admin'

const money = (n: number) => '$' + (n / 1000000).toLocaleString('en-US', { maximumFractionDigits: 6 })
export function Services({ value: s }: { value: Status }) {
  const x = s.mode === 'x_review'
  return (
    <section className="services">
      <div className="line">
        <strong>{modeTitle[s.mode]}</strong>
        <small>
          {s.mode === 'demo'
            ? '虚构样本 · 不发送、不收款'
            : x
              ? '仅限内部核验 · 不上架、不接单'
              : (s.web ? '可读取产品官网' : '官网读取已关') +
                ' · ' +
                (s.managedStripe
                  ? '托管投放 · Stripe 正式收款'
                  : s.liveOrders
                    ? '人工核款已启用'
                    : '核款已关')}
        </small>
      </div>
      <details>
        <summary>
          <CircleDollarSign size={16} /> 服务和每日额度 · {s.claude ? 'Claude 已开启' : 'Claude 已关闭'}
          {x && ' · X ' + (s.x ? '已开启' : '已关闭')}
        </summary>
        <div className="pair">
          {s.providers.map((p) => {
            const active = p.id === 'X' ? s.x : s.claude
            const reason =
              s.mode === 'demo' || (p.id === 'X' && !x)
                ? '当前环境隔离'
                : !p.enabled
                  ? '开关已关'
                  : !p.configured
                    ? '未配置密钥'
                    : !p.cap
                      ? '需设置日限额'
                      : '缺少授权依据'
            return (
              <div className="note" key={p.id}>
                <div className="line">
                  <b>{p.id === 'X' ? 'X API' : 'Claude'}</b>
                  <span className="chip">{active ? '已配置' : reason}</span>
                </div>
                <p>
                  预计已用 {money(p.spent)} / {money(p.cap)}
                </p>
                <small>已预留 {money(p.reserved)} · UTC 零点重置</small>
              </div>
            )
          })}
        </div>
        <p>金额为本地估算。失败请求按预留上限记账，实际费用以服务商账单为准。</p>
      </details>
    </section>
  )
}
export function Intake({
  review,
  busy,
  submit,
}: {
  review: boolean
  busy: boolean
  submit: (data: object, done: () => void) => void
}) {
  const [show, setShow] = useState(false)
  return (
    <>
      <div className="line orderTools">
        <h2>{review ? '内部核验' : '创作者资料'}</h2>
        <button className="primary" onClick={() => setShow(true)}>
          <Plus size={16} />
          录入授权资料
        </button>
      </div>
      <p>
        {review
          ? '同步和分析均需手动发起。仅抽样近 7 天的直接回复。若错过时间窗口，可能无法评分。'
          : '录入后先保存为草稿。核对对外报价后，点击「维护」上架。'}
      </p>
      {show && (
        <Panel small title={review ? '登记 X 核验授权' : '新增授权创作者'} close={() => setShow(false)}>
          <form
            className="panelbody form"
            onSubmit={(e) => {
              e.preventDefault()
              const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
              submit(
                {
                  reference: f.reference,
                  rightsUntil: f.until,
                  approved: !!f.approved,
                  allowModel: !!f.model,
                  ...(review
                    ? { source: 'X_API', username: f.username }
                    : {
                        source: 'DIRECT',
                        name: f.name,
                        style: f.style,
                        bio: f.bio,
                        lang: f.lang,
                        niche: f.niche,
                        publicPriceUsd: Number(f.price) || undefined,
                        priceValidUntil: f.priceUntil || undefined,
                      }),
                },
                () => setShow(false),
              )
            }}
          >
            {review ? (
              <label>
                X 用户名
                <input required name="username" placeholder="@username" pattern="@?[A-Za-z0-9_]{1,15}" />
              </label>
            ) : (
              <>
                <label>
                  内部名称
                  <input required name="name" maxLength={80} placeholder="仅运营可见" />
                </label>
                <div className="pair">
                  <label>
                    内容赛道
                    <select name="niche">
                      {Object.entries(niches).map(([k, n]) => (
                        <option key={k} value={k}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    创作形式
                    <select name="style">
                      {styles.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  语言
                  <select name="lang" defaultValue="zh">
                    {Object.entries(languages).map(([k, n]) => (
                      <option key={k} value={k}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  本人提供的简介（仅内部存档）
                  <textarea name="bio" maxLength={600} rows={2} />
                </label>
                <div className="pair">
                  <label>
                    对外报价（美元）
                    <input name="price" type="number" min={1} max={1000000} placeholder="待询价" />
                  </label>
                  <label>
                    报价有效期（选填）
                    <input name="priceUntil" type="date" />
                  </label>
                </div>
              </>
            )}
            <div className="pair">
              <label>
                授权凭据编号
                <input
                  required
                  name="reference"
                  minLength={3}
                  maxLength={120}
                  placeholder="每份授权唯一"
                />
              </label>
              <label>
                授权截止日（UTC）
                <input required name="until" type="date" />
              </label>
            </div>
            <label className="ack">
              <input type="checkbox" required name="approved" />
              {review ? '已核实内部读取和分析权限。' : '已核实资料来自本人，获准匿名展示和商业合作。'}
            </label>
            <label className="ack">
              <input type="checkbox" name="model" />
              {review
                ? '已另行确认所涉帖子及回复可交由 Claude 处理。'
                : '已另行获准将赛道、形式和语言交由 Claude 处理。'}
            </label>
            <button className="primary" disabled={busy}>
              保存资料
            </button>
          </form>
        </Panel>
      )}
    </>
  )
}
export function ReviewSummary({ c }: { c: AdminCreator }) {
  return (
    <span>
      {c.morePages ? '仍有待同步数据 · ' : ''}
      {c.postCount} 条帖子 · {c.lastAnalyzedAt ? '已分析' : '待分析'}
      <small>
        曝光中位数 {c.trueMedianViews ?? '—'} · 评论分 {c.realEngagementScore ?? '—'}
      </small>
      <small>
        {c.contentStyle || '暂无内容分析'} · {c.allowModel ? '已授权模型' : '未授权模型'}
      </small>
    </span>
  )
}
