'use client'
import { type AdminOrder } from '@/contracts/admin'
import { interactions, type Interaction } from '@/domain/report'
import { ChartNoAxesCombined } from 'lucide-react'
type Item = AdminOrder['items'][number]
const metrics = { impressions: '曝光', ...interactions }
const keys = Object.keys(metrics) as ('impressions' | Interaction)[]
export function ReportEditor({
  order,
  item,
  busy,
  save,
  demo,
}: {
  order: AdminOrder
  item: Item
  busy: boolean
  save: (data: Record<string, unknown>) => void
  demo: boolean
}) {
  const latest = item.reports[0]
  const today = new Date().toISOString().slice(0, 10)
  return (
    <section className="reportEditor">
      <h3 className="flexrow">
        <ChartNoAxesCombined size={18} />
        投放效果 · {latest ? '已更新至 ' + latest.measuredOn : '待录入'}
      </h3>
      {latest && (
        <p>
          曝光 {latest.impressions.toLocaleString('en-US')} ·{' '}
          {latest.shareLink ? '已向本单广告主展示链接' : '发布链接已隐藏'}
        </p>
      )}
      <details open={!latest}>
        <summary>{latest ? '更新效果数据或链接权限' : '录入核验数据'}</summary>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            const form = new FormData(e.currentTarget)
            const values = Object.fromEntries(
              keys.map((k) => [k, form.get(k) === '' ? null : Number(form.get(k))]),
            )
            save({
              report: {
                ...values,
                measuredOn: form.get('measuredOn'),
                approved: form.has('approved'),
                shareLink: form.has('shareLink'),
              },
            })
          }}
        >
          <small>
            {demo ? '请填写虚构数据。' : '请按获准的统计来源填写。'}
            填写该内容截至统计日的累计值，未知的互动指标留空。保存后本单广告主即可查看。
          </small>
          <div className="reportInputs">
            <label>
              统计日（UTC）
              <input
                required
                type="date"
                name="measuredOn"
                min={latest?.measuredOn ?? order.paidAt?.slice(0, 10)}
                max={today}
                defaultValue={latest?.measuredOn ?? today}
              />
            </label>
            {keys.map((k) => (
              <label key={k}>
                {metrics[k]}
                {k === 'impressions' ? '（必填）' : ''}
                <input
                  name={k}
                  type="number"
                  min={0}
                  step={1}
                  max={1000000000000}
                  required={k === 'impressions'}
                  placeholder="未提供"
                  defaultValue={latest?.[k] ?? ''}
                />
              </label>
            ))}
          </div>
          <label className="ack">
            <input type="checkbox" name="approved" required />
            已核对统计口径并确认可向本单广告主提供这些数据
          </label>
          <label className="ack">
            <input type="checkbox" name="shareLink" defaultChecked={latest?.shareLink} />
            已单独获准向本单广告主展示发布链接和账号（可选，取消勾选后保存可隐藏链接）
          </label>
          <button className="secondary" disabled={busy}>
            保存并更新报告
          </button>
        </form>
      </details>
      {latest && (
        <details>
          <summary>历史统计 · {item.reports.length} 次</summary>
          {item.reports.map((r) => (
            <p key={r.id}>
              {r.measuredOn} · {keys.map((k) => metrics[k] + ' ' + (r[k] ?? '—')).join(' · ')} ·{' '}
              {r.shareLink ? '展示链接' : '隐藏链接'}
            </p>
          ))}
        </details>
      )}
    </section>
  )
}
