'use client'
import { useState } from 'react'
import { Check, CalendarDays, MessagesSquare } from 'lucide-react'
import type { AdminOrder } from '@/contracts/admin'
import { channels, outcomes, progress, milestones } from '@/domain/operations'
import { steps } from '@/domain/orders'

type Item = AdminOrder['items'][number]
const eventName = ['PENDING', 'contact', 'confirm', 'publish', 'verify']
export function OrderProgress({ order }: { order: AdminOrder }) {
  const p = progress(order.items)
  return (
    <div className="orderTrack">
      <div className="line">
        <strong>合作进度 · {p.total} 位</strong>
        <small>
          已确认 {p.confirmed} · 已发布 {p.published} · 已核验 {p.verified}
        </small>
      </div>
      <div className="flexrow">
        {order.items.map((i) => (
          <a href={'#item-' + i.id} key={i.id} className="chip">
            {(i.selectionSnapshot as { publicId: string }).publicId} ·{' '}
            {i.deliveryStatus === 'CONTACTED' && i.outreach[0]?.kind === 'DECLINED'
              ? '已婉拒'
              : steps[i.deliveryStatus]}
          </a>
        ))}
      </div>
    </div>
  )
}
export function ItemTrack({ order, item }: { order: AdminOrder; item: Item }) {
  if (item.deliveryStatus === 'DROPPED') return null
  const idx = milestones.findIndex((m) => m === item.deliveryStatus)
  return (
    <ol className="itemSteps" aria-label="合作里程碑">
      {milestones.map((m, k) => {
        const at =
          k === 0
            ? item.createdAt
            : order.events.find(
                (e) =>
                  e.action === eventName[k] && (e.details as { itemId?: string })?.itemId === item.id,
              )?.createdAt
        return (
          <li
            key={m}
            className={k <= idx ? 'reached' : ''}
            aria-current={k === idx ? 'step' : undefined}
          >
            <i>{k <= idx ? <Check size={12} /> : k + 1}</i>
            {steps[m]}
            <small title={at}>{at?.slice(5, 10) ?? '—'}</small>
          </li>
        )
      })}
    </ol>
  )
}

export function OutreachPanel({
  item,
  possible,
  busy,
  save,
}: {
  item: Item
  possible: string[]
  busy: boolean
  save: (action: string, fields: Record<string, unknown>) => void
}) {
  const first = possible.includes('contact')
  const canLog = first || possible.includes('followUp')
  const last = item.outreach[0]
  const declined = last?.kind === 'DECLINED'
  const [kind, setKind] = useState(first ? 'SENT' : declined ? 'INTERESTED' : 'FOLLOW_UP')
  const today = new Date().toISOString().slice(0, 10)
  const scheduled = item.scheduledFor?.slice(0, 10)
  const followUp = last?.followUpDate?.slice(0, 10)
  const canSchedule = possible.includes('schedule')
  return (
    <>
      {last && (
        <details className="outreachLog">
          <summary>
            邀约记录 · {item.outreach.length} 次 · {outcomes[last.kind]}
            {canLog && followUp ? ' · 下次 ' + followUp : ''}
          </summary>
          {item.outreach.map((e) => (
            <div key={e.id}>
              <strong>{outcomes[e.kind]}</strong> · {channels[e.channel]}
              <small>
                {e.createdAt.slice(0, 16).replace('T', ' ')} UTC
                {e.followUpDate ? ' · 当时约定跟进 ' + e.followUpDate.slice(0, 10) : ''}
              </small>
              {e.note && <p>{e.note}</p>}
            </div>
          ))}
        </details>
      )}
      {canLog && (
        <>
          {declined && (
            <p className="quoteWarning">
              对方已婉拒，跟进提醒已停止。可以移除合作，或在对方主动恢复意向后登记。
            </p>
          )}
          <form
            className="form inviteForm"
            onSubmit={(e) => {
              e.preventDefault()
              const data = new FormData(e.currentTarget)
              save(first ? 'contact' : 'followUp', {
                outreach: {
                  kind,
                  channel: data.get('channel'),
                  note: data.get('note'),
                  followUpDate: data.get('followUpDate') || undefined,
                },
              })
            }}
          >
            <strong className="flexrow">
              <MessagesSquare size={17} />
              {first ? '登记首次邀约' : declined ? '登记恢复意向' : '记录跟进'}
            </strong>
            <div className="pair">
              <label>
                联系渠道
                <select name="channel" defaultValue={last?.channel ?? 'X_DM'}>
                  {Object.entries(channels).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {!first && (
                <label>
                  沟通结果
                  <select value={kind} onChange={(e) => setKind(e.target.value)}>
                    {Object.entries(outcomes)
                      .filter(([k]) => (declined ? k === 'INTERESTED' : k !== 'SENT'))
                      .map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {kind !== 'DECLINED' && (
                <label>
                  下次跟进日（UTC，可选）
                  <input name="followUpDate" type="date" min={today} />
                </label>
              )}
            </div>
            <label>
              内部备注（可选）
              <textarea
                rows={2}
                name="note"
                maxLength={500}
                placeholder="如有意向、等待报价。请勿填写联系方式、密钥或支付凭据。"
              />
            </label>
            <div className="line">
              <small>
                {first
                  ? '请先完成邀约。已订阅的创作者将加入提醒队列，X 私信邀约不重复提醒。'
                  : '仅登记沟通记录。'}
                {!first && kind !== 'DECLINED' && '日期留空会取消原提醒。'}
              </small>
              <button className="secondary" disabled={busy}>
                {first ? '已发出，登记邀约' : declined ? '确认对方恢复意向' : '保存跟进'}
              </button>
            </div>
          </form>
        </>
      )}
      {canSchedule ? (
        <form
          className="form scheduleForm"
          onSubmit={(e) => {
            e.preventDefault()
            save('schedule', { scheduledFor: new FormData(e.currentTarget).get('scheduledFor') })
          }}
        >
          <label>
            <span className="flexrow">
              <CalendarDays size={16} />
              {scheduled ? '已约定 ' + scheduled + ' · 调整发布日期' : '约定发布日期'}（UTC）
            </span>
            <input
              type="date"
              name="scheduledFor"
              min={today}
              required
              defaultValue={scheduled && scheduled >= today ? scheduled : ''}
            />
          </label>
          <button className="secondary" disabled={busy}>
            {scheduled ? '确认改期' : '保存排期'}
          </button>
        </form>
      ) : (
        scheduled && <small>约定发布 {scheduled} UTC</small>
      )}
    </>
  )
}
