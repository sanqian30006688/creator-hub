'use client'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, err } from '../common'
import {
  appealTargets,
  eraseScopes,
  isRights,
  retentionNotice,
  rightsDeadline,
  rightsLabels,
  type RightsCategory,
} from '@/domain/creator-rights'

type Row = {
  id: string
  category: string
  state: string
  message: string
  response: string | null
  createdAt: string
}
const states: Record<string, string> = { OPEN: '待处理', WORKING: '处理中', CLOSED: '已办结' }
const day = (d: Date) => d.toISOString().slice(0, 10)

// Creator-side entry points for "delete my data" and "dispute my score" (SPEC 4.5).
export function CreatorRights() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [form, setForm] = useState<RightsCategory | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const load = useCallback(async () => {
    try {
      const s = await api<{ feedback: Row[] }>('login/session')
      setRows(s.feedback.filter((f) => isRights(f.category)))
    } catch {
      setRows([])
    }
  }, [])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
  }, [load])
  const pending = (c: RightsCategory) => !!rows?.some((r) => r.category === c && r.state !== 'CLOSED')
  async function submit(e: FormEvent<HTMLFormElement>, category: RightsCategory) {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
    const data =
      category === 'ERASE'
        ? { category, scope: f.scope, note: f.note ?? '', confirm: f.confirm === 'on' }
        : { category, target: f.target, reason: f.reason ?? '' }
    setBusy(true)
    setError('')
    try {
      await api('login/rights', { method: 'POST', body: JSON.stringify(data) })
      setForm(null)
      setDone(
        rightsLabels[category] +
          '已提交，运营会在 ' +
          day(rightsDeadline(category, new Date())) +
          '（UTC）前回复。',
      )
      await load()
    } catch (x) {
      setError(err(x))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="ds-card">
      <div className="ds-row">
        <h2>我的资料与评分</h2>
        <small>
          <a className="link" href="/beta">
            账号页
          </a>{' '}
          可查看全部反馈
        </small>
      </div>
      <p>
        平台为筛选和报价保存了你的 X
        公开资料、近期作品分析和评分。你可以申请删除这些资料，或对评分和审核结果提出异议。删除申请 30
        天内办结，评分异议 14 天内答复。已成交订单的财务记录依法保留，但会去掉你的个人信息。
      </p>
      <details>
        <summary>资料保存期限</summary>
        <ul>
          {retentionNotice.map(([k, v]) => (
            <li key={k}>
              {k}：{v}
            </li>
          ))}
        </ul>
        <small>
          不推断你的私人信息，不向品牌提供原始数据下载，不用你的数据训练模型。只通过 X
          私信提出删除时，运营会先确认是你本人的账号发出的。
        </small>
      </details>
      {done && (
        <p role="status" className="ds-good">
          {done}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="flexrow">
        <button
          className="secondary"
          disabled={busy || pending('ERASE')}
          onClick={() => setForm(form === 'ERASE' ? null : 'ERASE')}
        >
          {pending('ERASE') ? '删除申请处理中' : '申请删除资料'}
        </button>
        <button
          className="secondary"
          disabled={busy || pending('APPEAL')}
          onClick={() => setForm(form === 'APPEAL' ? null : 'APPEAL')}
        >
          {pending('APPEAL') ? '异议处理中' : '对评分提出异议'}
        </button>
      </div>
      {form === 'ERASE' && (
        <form className="form" onSubmit={(e) => submit(e, 'ERASE')}>
          <label>
            删除范围
            <select name="scope" defaultValue="ALL">
              {Object.entries(eraseScopes).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label>
            补充说明（选填）
            <textarea
              name="note"
              maxLength={600}
              placeholder="例如：只想删除某条作品分析。不要填写密码或银行资料。"
            />
          </label>
          <label className="flexrow">
            <input type="checkbox" name="confirm" required />
            我知道删除后无法恢复，进行中的合作需先完成或取消。
          </label>
          <button className="primary" disabled={busy}>
            提交删除申请
          </button>
        </form>
      )}
      {form === 'APPEAL' && (
        <form className="form" onSubmit={(e) => submit(e, 'APPEAL')}>
          <label>
            异议对象
            <select name="target" defaultValue="SCORE">
              {Object.entries(appealTargets).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label>
            理由
            <textarea
              name="reason"
              required
              minLength={10}
              maxLength={1200}
              placeholder="说明哪里不准确，可附作品链接。运营会人工复核，复核期间不改变已上架状态。"
            />
          </label>
          <button className="primary" disabled={busy}>
            提交异议
          </button>
        </form>
      )}
      {rows?.map((r) => (
        <article className="note" key={r.id}>
          <span className="ds-tag">
            {rightsLabels[r.category as RightsCategory]} · {states[r.state] ?? r.state}
          </span>
          <small>
            {' '}
            提交于 {day(new Date(r.createdAt))}
            {r.state !== 'CLOSED' &&
              ' · 预计 ' +
                day(rightsDeadline(r.category as RightsCategory, new Date(r.createdAt))) +
                ' 前答复'}
          </small>
          {r.response && <p>运营回复 · {r.response}</p>}
        </article>
      ))}
    </section>
  )
}
