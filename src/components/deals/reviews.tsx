'use client'
import { useState, useEffect } from 'react'
import type { Desk, Store, ReviewPage, ReviewAction } from '@/contracts/deals'
import { formats, money, dateOf } from '@/domain/deals'
import { api, err } from '../common'

import { admissionRules } from '@/domain/admission'
const path = 'admin/deals/reviews'
const names = { pending: '待审核', approved: '已通过', returned: '已退回' }
function ReviewItem({
  s,
  busy,
  decide,
  demo,
}: {
  s: Store
  busy: boolean
  decide: (action: ReviewAction) => void
  demo: boolean
}) {
  const [note, change] = useState(''),
    [checked, check] = useState(false)
  const [recent, setRecent] = useState(false)
  const admissionEnabled = s.screening === 'verified'
  const canApprove = s.screening !== 'missing' && s.sampleUrl && s.through >= dateOf()
  return (
    <article className="ds-card form reviewItem">
      <div className="ds-row">
        <strong>
          @{s.handle} · {s.topics}
        </strong>
        <span className="ds-tag">
          {names[s.reviewStatus]}
          {s.reviewStatus === 'approved' && !s.listed ? ' · 已暂停' : ''}
        </span>
      </div>
      <p>{s.intro}</p>
      {admissionEnabled && (
        <span className="ds-tag">
          X 已核验 · 至少 {admissionRules.followers} 粉 · 账号满 {admissionRules.ageDays} 天
        </span>
      )}
      {s.screening === 'existing' && <small>已通过入驻的达人，复核变更资料。</small>}
      <div className="flexrow">
        {demo ? (
          <small>演示资料 · 虚构账号与代表作</small>
        ) : (
          <>
            <a className="link" href={'https://x.com/' + s.handle} target="_blank" rel="noreferrer">
              查看 X 主页 ↗
            </a>
            {s.sampleUrl && (
              <a className="link" href={s.sampleUrl} target="_blank" rel="noreferrer">
                核对代表作 ↗
              </a>
            )}
          </>
        )}
        <small>
          {s.availableOn} 至 {s.through} · UTC
        </small>
      </div>
      <div className="flexrow">
        {s.offers.map((o) => (
          <span className="ds-tag" key={o.format + o.currency}>
            {formats[o.format]} · 期望到手 {money(o.net, o.currency)}
          </span>
        ))}
      </div>
      {s.reviewStatus === 'returned' ? (
        <p>已反馈给达人 · {s.reviewNote}</p>
      ) : (
        <>
          {s.reviewStatus === 'pending' &&
            (canApprove ? (
              <>
                <label className="ack">
                  <input type="checkbox" checked={checked} onChange={(e) => check(e.target.checked)} />
                  已核对本人公开原创内容、方向匹配度、简介与报价，未发现冒用或站外引流。
                </label>
                {admissionEnabled && (
                  <label className="ack">
                    <input
                      type="checkbox"
                      checked={recent}
                      onChange={(e) => setRecent(e.target.checked)}
                    />
                    已确认代表作属于本人，且在申请日（{s.appliedOn} UTC）前 {admissionRules.originalDays}{' '}
                    天内发布。
                  </label>
                )}
                <button
                  disabled={!checked || busy || (!!admissionEnabled && !recent)}
                  className="primary"
                  onClick={() =>
                    decide({
                      action: 'approveStore',
                      id: s.id,
                      version: s.version,
                      checked: true,
                      ...(admissionEnabled ? { recentOriginal: true as const } : {}),
                    })
                  }
                >
                  通过并上架
                </button>
              </>
            ) : (
              <p>
                {s.screening === 'missing'
                  ? '旧申请缺少准入核验，请退回并请申请人重新登录 X 提交。'
                  : '代表作缺失或档期已过，请退回补充。'}
              </p>
            ))}
          <label>
            退回原因 · 申请人可见
            <textarea
              rows={2}
              maxLength={300}
              value={note}
              onChange={(e) => change(e.target.value)}
              placeholder="请写明需要修改的内容，至少 4 个字"
            />
          </label>
          <button
            className="secondary"
            disabled={busy || note.trim().length < 4}
            onClick={() => decide({ action: 'returnStore', id: s.id, version: s.version, note })}
          >
            {s.reviewStatus === 'approved' ? '下架并退回' : '退回修改'}
          </button>
        </>
      )}
    </article>
  )
}

export function ReviewQueue({ csrf, snapshot }: { csrf: string; snapshot: Desk }) {
  const [filter, choose] = useState<Store['reviewStatus']>('pending')
  const [page, goto] = useState(1),
    [rev, refresh] = useState(0)
  const [list, set] = useState<ReviewPage | null>(null)
  const [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [message, notify] = useState('')
  useEffect(() => {
    let active = true
    api<ReviewPage>(path + '?status=' + filter + '&page=' + page)
      .then((r) => {
        if (!active) return
        if (page > r.pages) {
          goto(r.pages)
          return
        }
        set(r)
      })
      .catch((e) => {
        if (active) {
          set(null)
          fail(err(e))
        }
      })
    return () => {
      active = false
    }
  }, [rev, filter, page, snapshot])
  async function decide(action: ReviewAction) {
    if (busy) return
    lock(true)
    fail('')
    notify('')
    try {
      await api(path, { method: 'POST', headers: { 'x-csrf': csrf }, body: JSON.stringify(action) })
      set(null)
      notify(
        action.action === 'approveStore'
          ? '已通过，品牌现在可以查看报价。'
          : '已退回，达人可查看原因并重新申请。',
      )
    } catch (e) {
      fail(err(e))
    } finally {
      lock(false)
      refresh((v) => v + 1)
    }
  }
  return (
    <section className="ds-review">
      <div className="ds-row">
        <h2>达人入驻审核</h2>
        <small>待审 {list?.pending ?? '…'} 份</small>
      </div>
      <div className="ds-tabs">
        {(['pending', 'approved', 'returned'] as const).map((v) => (
          <button
            type="button"
            className={filter === v ? 'selected' : ''}
            key={v}
            disabled={busy}
            onClick={() => {
              if (v !== filter) {
                choose(v)
                goto(1)
                set(null)
                fail('')
                notify('')
              }
            }}
          >
            {names[v]}
          </button>
        ))}
      </div>
      {message && (
        <div role="status" className="ds-good">
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {list ? (
        <>
          {list.items.map((s) => (
            <ReviewItem
              key={s.id + ':' + s.version}
              s={s}
              busy={busy}
              demo={snapshot.demo}
              decide={decide}
            />
          ))}
          {!list.total && <p>暂无{names[filter]}的入驻申请。</p>}
          {list.pages > 1 && (
            <div className="ds-pager">
              <button
                disabled={page === 1 || busy}
                onClick={() => {
                  set(null)
                  goto(page - 1)
                }}
              >
                上一页
              </button>
              <small>
                {page} / {list.pages}
              </small>
              <button
                disabled={page === list.pages || busy}
                onClick={() => {
                  set(null)
                  goto(page + 1)
                }}
              >
                下一页
              </button>
            </div>
          )}
        </>
      ) : (
        !error && <p>正在读取申请…</p>
      )}
    </section>
  )
}
