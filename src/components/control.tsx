'use client'
import { useState, useCallback, useEffect } from 'react'
import { ShieldCheck, UsersRound, Activity, MessagesSquare } from 'lucide-react'
import type { Jsonify, AdminCreator } from '@/contracts/admin'
import type { Status } from '@/domain/modes'
import { styles } from '@/domain/modes'
import { niches } from '@/domain/metrics'
import { api, err } from './common'
import { categoryLabels, issueStates } from './beta'
import { isRights, rightsDeadline } from '@/domain/creator-rights'
type Data = Jsonify<Awaited<ReturnType<typeof import('@/server/console').consoleData>>>
const amount = (n: number) => '$' + (n / 1e6).toFixed(6)
const time = (s: string) => s.slice(5, 16).replace('T', ' ') + ' UTC'
const actions: Record<string, string> = {
  invite: '创建邀请',
  revoke: '撤销邀请',
  feedback: '更新反馈',
  enrolled: '绑定验证器',
  login: '双重验证登录',
  backup_login: '使用备用码',
  freeze_on: '暂停公测',
  freeze_off: '恢复公测',
  pauseBilling_on: '暂停调用',
  pauseBilling_off: '恢复调用',
  inviteOnly_on: '开启邀请制',
  inviteOnly_off: '关闭邀请制',
  disableMember: '停用注册账号',
}
const results: Record<string, string> = {
  QUEUED: '排队中',
  RUNNING: '执行中',
  SUCCEEDED: '完成',
  SUCCESS: '成功',
  FAILED: '失败',
}
type Runner = (task: () => Promise<void>) => void
type Reply = { token?: string; proof?: string; count?: number; codes?: string[] }
const post = (csrf: string, value: object) =>
  api<Reply>('admin/console', {
    method: 'POST',
    headers: { 'x-csrf': csrf },
    body: JSON.stringify(value),
  })
export function ControlHub({
  service,
  csrf,
  busy,
  run,
  reload,
  authors,
  retry,
}: {
  service: Status
  csrf: string
  busy: boolean
  run: Runner
  reload: () => Promise<void>
  authors: AdminCreator[]
  retry: (action: string, id: string, version: number) => Promise<string>
}) {
  const [data, set] = useState<Data | null>(null),
    [token, show] = useState(''),
    [error, setError] = useState(''),
    [note, setNote] = useState('')
  const [account, choose] = useState('')
  const [section, select] = useState(0)
  const refresh = useCallback(async () => {
    const d = await api<Data>('admin/console')
    set(d)
    setError('')
  }, [])
  useEffect(() => {
    let current = true
    api<Data>('admin/console')
      .then((d) => {
        if (current) set(d)
      })
      .catch((e) => {
        if (current) setError(err(e))
      })
    return () => {
      current = false
    }
  }, [service])
  if (!data)
    return (
      <div className="box">
        {error || '正在读取公测状态…'}
        {error && (
          <button className="secondary" onClick={() => run(refresh)}>
            重试
          </button>
        )}
      </div>
    )
  const { settings } = data
  const review = service.mode === 'x_review'
  const mutate = (command: object) =>
    run(async () => {
      setNote('')
      const result = await post(csrf, command)
      if (result.token) show(result.token)
      else setNote('已更新')
      await refresh()
      await reload()
    })
  const toggle = (flag: 'freeze' | 'pauseBilling' | 'inviteOnly', label: string, detail: string) => (
    <div className="hubRow">
      <div>
        <strong>{label}</strong>
        <small>{detail}</small>
      </div>
      <button
        className={settings[flag] ? 'primary' : 'secondary'}
        onClick={() => {
          if (confirm((settings[flag] ? '关闭' : '开启') + '「' + label + '」？' + detail))
            mutate({ kind: 'control', flag, value: !settings[flag], version: settings.version })
        }}
      >
        {settings[flag] ? '已开启 · 关闭' : '开启'}
      </button>
    </div>
  )
  const job = (kind: string, c: Pick<AdminCreator, 'id' | 'version'>) =>
    run(async () => {
      try {
        setNote(await retry(kind, c.id, c.version))
      } finally {
        await refresh()
        await reload()
      }
    })
  const Icon = [ShieldCheck, Activity, UsersRound, MessagesSquare][section]
  const labels = ['安全防护', 'API 与任务', '账号管理', '问题反馈']
  const costs = data.costs
  return (
    <fieldset className="controlHub" disabled={busy}>
      <div className="flexrow">
        {labels.slice(0, review ? 2 : 4).map((t, i) => (
          <button
            key={t}
            className={i === section ? 'primary' : 'secondary'}
            onClick={() => {
              select(i)
              setNote('')
            }}
          >
            {t}
            {i === 3 ? ' · ' + data.feedback.filter((f) => f.state !== 'CLOSED').length : ''}
          </button>
        ))}
      </div>
      <div className="line sub">
        <h3>
          <Icon size={19} />
          {labels[section]}
        </h3>
        <button
          className="link"
          onClick={() =>
            run(async () => {
              await refresh()
              await reload()
            })
          }
        >
          刷新状态
        </button>
      </div>
      {note && (
        <div className="notice" role="status">
          {note}
        </div>
      )}
      {section === 0 && (
        <>
          <div className="box">
            {toggle(
              'pauseBilling',
              '暂停外部调用',
              '暂停第三方登录、邮件发送、X 采集、Claude 和产品官网读取。已发出的请求可能继续计费。',
            )}
            {toggle('freeze', '紧急暂停', '停止前台业务和外部调用，清退公测会话。管理员仍可处理问题。')}
            {service.mode === 'demo' ? (
              toggle('inviteOnly', '演示站邀请制', '开启后查看模拟达人也需要口令和验证器。')
            ) : review ? (
              <p>仅限运营核验</p>
            ) : (
              toggle(
                'inviteOnly',
                '仅限邀请注册',
                '关闭时允许 Google 和 X 用户自由注册。业务数据始终需要登录和二次验证。',
              )
            )}
            <p>
              受保护账号每分钟可请求 30 次达人列表或详情，每个 UTC 日最多查看 60
              位不同达人。公测不开放整库导出。
            </p>
          </div>
          <div className="hubGrid sub">
            <div className="box">
              <h3>今日拦截</h3>
              {!data.security.length && <p>暂无异常记录</p>}
              {data.security.map((s) => (
                <div className="hubRow" key={s.code}>
                  <span>{s.code}</span>
                  <b>{s.count} 次</b>
                </div>
              ))}
            </div>
            <div className="box">
              <h3>Stripe 每日对账</h3>
              {!data.reconcile.length && <p>暂无记录。仅正式收款环境由后台任务每天运行一次。</p>}
              {data.reconcile.map((r) => (
                <div className="hubRow" key={r.day}>
                  <span>
                    {r.day} · 核对 {r.checked} 单
                  </span>
                  <b>{r.clean ? '一致' : r.issues + ' 项待核，订单已暂停'}</b>
                </div>
              ))}
            </div>
            <div className="box">
              <h3>最近安全记录</h3>
              {data.audits.map((a, i) => (
                <div className="hubRow" key={i}>
                  <span>
                    {a.actor === 'tester' ? '测试用户' : '运营'} · {actions[a.action] ?? a.action}
                  </span>
                  <small>{time(a.createdAt)}</small>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      {section === 1 && (
        <>
          <p>
            {settings.freeze || settings.pauseBilling ? '外部调用已暂停。' : ''}
            连接状态取最近请求结果。刷新只读本地记录，不触发外部请求。
          </p>
          <div className="hubGrid">
            {service.mode === 'direct' && (
              <div className="box">
                <h3>业务邮件</h3>
                <span className="chip">
                  {!data.mail.enabled
                    ? '未启用'
                    : settings.freeze || settings.pauseBilling
                      ? '已暂停'
                      : '按订阅发送'}
                </span>
                <p>
                  近 24 小时已尝试 {data.mail.daily} / {data.mail.caps.day} 封
                </p>
                <progress className="meter" max={data.mail.caps.day} value={data.mail.daily} />
                <small>
                  近 31 天 {data.mail.monthly} / {data.mail.caps.month} 封，含验证码
                </small>
                <small className={data.mail.alerts ? 'warn' : ''}>
                  待发 {data.mail.waiting} · 近 24 小时服务已受理 {data.mail.accepted} · 异常或受限{' '}
                  {data.mail.alerts}
                </small>
                <small>遇到超时不会自动重发。可在安全防护中暂停外部调用。</small>
              </div>
            )}
            {service.providers.map((p) => {
              const recent = data.calls.find((c) => c.provider === p.id)
              const ready = p.id === 'X' ? service.x : service.claude
              const percent = p.cap ? Math.ceil((100 * (p.spent + p.reserved)) / p.cap) : 0
              return (
                <div className="box" key={p.id}>
                  <h3>{p.id === 'X' ? 'X API' : 'Claude'}</h3>
                  <span className="chip">
                    {ready ? '配置就绪' : p.configured ? '未启用或缺少条件' : '未配置'}
                  </span>
                  <p>
                    {recent
                      ? time(recent.at) + ' · ' + results[recent.status] + ' · ' + recent.ms + ' ms'
                      : '尚无连接记录'}
                  </p>
                  <progress className="meter" max={100} value={Math.min(100, percent)} />
                  <small className={percent >= 80 ? 'warn' : ''}>
                    {amount(p.spent)} 已用 · {amount(p.reserved)} 在途 · {percent}%
                    {percent >= 80 ? ' · 预算预警' : ''}
                  </small>
                  {ready &&
                    !settings.pauseBilling &&
                    !settings.freeze &&
                    (p.id === 'CLAUDE' ? (
                      <button
                        className="secondary sub"
                        onClick={() => {
                          if (
                            confirm('使用固定示例发起一次 Claude 产品分析，预留上限 $0.21。确认执行？')
                          )
                            run(async () => {
                              try {
                                await post(csrf, { kind: 'probe', confirmed: true })
                                setNote('Claude 示例验证通过')
                              } finally {
                                await refresh()
                                await reload()
                              }
                            })
                        }}
                      >
                        测试示例分析
                      </button>
                    ) : (
                      <div className="form sub">
                        <label>
                          选择已授权的核验对象
                          <select value={account} onChange={(e) => choose(e.target.value)}>
                            <option value="">请选择</option>
                            {authors.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.publicId}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          disabled={!account}
                          className="secondary"
                          onClick={() => {
                            const c = authors.find((a) => a.id === account)
                            if (c) job('sync', c)
                          }}
                        >
                          预估并确认同步
                        </button>
                      </div>
                    ))}
                </div>
              )
            })}
          </div>
          <div className="box sub">
            <h3>今日单人采集与分析成本</h3>
            {!costs.length && <p>暂无付费采集。仅显示本地估算，失败请求按上限记录。</p>}
            {costs.map((c, i) => (
              <div className="hubRow" key={i}>
                {c.alias} · {c.count} 次<strong>{amount(c.cost)}</strong>
              </div>
            ))}
            <details>
              <summary>最近的外部请求 · {data.calls.length}</summary>
              {data.calls.map((c) => (
                <div className="hubRow" key={c.id}>
                  <span>
                    {c.provider} · {c.alias} {c.kind} · {results[c.status]}
                  </span>
                  <b>{amount(c.cost)}</b>
                  <small>{time(c.at)}</small>
                </div>
              ))}
            </details>
          </div>
          <div className="box sub">
            <h3>任务进度</h3>
            {!data.jobs.length && <p>还没有任务。录入创作者后可在创作者库执行同步或分析。</p>}
            {data.jobs.map((j) => (
              <div className="hubRow" key={j.id}>
                <div>
                  {j.creator?.publicId} · {j.kind} · {results[j.status] ?? j.status}
                  <small>
                    {time(j.at)} · {amount(j.cost)} / 上限 {amount(j.max)} {j.error}
                  </small>
                </div>
                {j.status === 'FAILED' && j.creator && j.kind !== 'assets' && (
                  <button
                    className="secondary"
                    onClick={() => {
                      if (confirm('请先核实上次任务和费用。重新按当前版本估价并创建新任务？'))
                        job(j.kind, j.creator!)
                    }}
                  >
                    核对后重试
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {section === 2 && (
        <>
          <form
            className="box form"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              mutate({ kind: 'invite', days: Number(f.get('days')), label: f.get('label') })
            }}
          >
            <p>
              {service.mode === 'demo'
                ? '演示口令仅用于本机测试，再次登录仍需口令和验证器。'
                : 'Google ' +
                  (data.oauth.google ? '已配置' : '待配置') +
                  ' · X ' +
                  (data.oauth.x ? '已配置' : '待配置') +
                  '。每个邀请码只能绑定一个第三方账号。X 登录每天全站最多查询 ' +
                  data.oauth.loginReadCap +
                  ' 次身份，费用请单独核对。'}
            </p>
            <div className="pair">
              <label>
                测试代号
                <input required name="label" placeholder="例如 体验组 01" maxLength={48} />
              </label>
              <label>
                首次绑定有效期（天）
                <input name="days" type="number" min={1} max={30} defaultValue={7} />
              </label>
            </div>
            <button disabled={!!token} className="primary">
              生成{service.mode === 'demo' ? '测试口令' : '邀请码'}
            </button>
            {token && (
              <div className="note">
                <p>仅显示一次，请单独保存并交给对应测试者。</p>
                <code>{token}</code>
                <div className="flexrow">
                  <button type="button" className="link" onClick={() => show('')}>
                    已保存并隐藏
                  </button>
                </div>
              </div>
            )}
            <a className="link" href="/beta">
              打开公测登录页
            </a>
          </form>
          {service.mode === 'direct' && (
            <>
              <h3>公开注册 · 最近 100 位</h3>
              {!data.registrations.length && <p>暂无公开注册账号。</p>}
              {data.registrations.map((m) => (
                <div className="hubRow" key={m.id}>
                  <div>
                    {m.label}
                    <small>注册于 {time(m.createdAt)}</small>
                  </div>
                  {m.disabledAt ? (
                    '已停用'
                  ) : (
                    <button
                      className="secondary"
                      onClick={() => {
                        if (confirm('停用 ' + m.label + ' 并清退其会话？'))
                          mutate({ kind: 'disableMember', id: m.id })
                      }}
                    >
                      停用账号
                    </button>
                  )}
                </div>
              ))}
              <h3>邀请码记录</h3>
            </>
          )}
          {data.invites.map((i) => (
            <div className="hubRow" key={i.id}>
              <div>
                {i.label} ·{' '}
                {i.revokedAt
                  ? '已撤销'
                  : i.member
                    ? '已绑定 ' + i.member.provider
                    : new Date(i.expiresAt) < new Date()
                      ? '已过期'
                      : '待绑定'}
                <small>邀请截止 {time(i.expiresAt)}</small>
              </div>
              {!i.revokedAt && (
                <button
                  className="secondary"
                  onClick={() => {
                    if (confirm('撤销此邀请并停用已绑定的公测账号？'))
                      mutate({ kind: 'revoke', id: i.id })
                  }}
                >
                  撤销
                </button>
              )}
            </div>
          ))}
        </>
      )}
      {section === 3 && (
        <>
          <form
            className="box sub form"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              mutate({
                kind: 'retention',
                checked: Number(f.get('checked')),
                cleaned: Number(f.get('cleaned')),
              })
            }}
          >
            <strong>每月资料保存期限检查（SPEC 4.5）</strong>
            <small>
              {data.retention.last
                ? '上次 ' +
                  time(data.retention.last.at) +
                  ' · 检查 ' +
                  data.retention.last.checked +
                  ' 条，清理 ' +
                  data.retention.last.cleaned +
                  ' 条'
                : '还没有检查记录'}
              {data.retention.overdue && ' · 本月未检查，连续两个月漏查须提前做自动清理'}
            </small>
            <div className="flexrow">
              <label>
                检查条数
                <input name="checked" type="number" min={0} required />
              </label>
              <label>
                清理条数
                <input name="cleaned" type="number" min={0} required />
              </label>
              <button className="secondary">记录本次检查</button>
            </div>
          </form>
          {!data.feedback.length && <div className="box sub">暂无反馈，测试用户可通过账号页提交。</div>}
          {data.feedback.map((f) => (
            <form
              key={f.id}
              className="box sub form"
              onSubmit={(e) => {
                e.preventDefault()
                mutate({
                  kind: 'feedback',
                  id: f.id,
                  ...Object.fromEntries(new FormData(e.currentTarget)),
                })
              }}
            >
              <strong>
                {f.member.label} · {categoryLabels[f.category as keyof typeof categoryLabels]} ·{' '}
                {time(f.createdAt)}
                {isRights(f.category) &&
                  f.state !== 'CLOSED' &&
                  ' · 须在 ' +
                    time(rightsDeadline(f.category, new Date(f.createdAt)).toISOString()) +
                    ' 前办结'}
              </strong>
              <p>{f.message}</p>
              <label>
                状态
                <select name="state" defaultValue={f.state}>
                  {Object.entries(issueStates).map(([k, t]) => (
                    <option key={k} value={k}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                回复（提交者可见）
                <textarea name="response" defaultValue={f.response ?? ''} maxLength={500} />
              </label>
              <button className="secondary">更新处理结果</button>
            </form>
          ))}
        </>
      )}
    </fieldset>
  )
}

export function ImportSheet({
  review,
  run,
  reload,
  csrf,
  busy,
}: {
  review: boolean
  run: Runner
  reload: () => Promise<void>
  csrf: string
  busy: boolean
}) {
  const [text, change] = useState(''),
    [proof, approve] = useState(''),
    [result, show] = useState('')
  const columns = review
    ? 'X 用户名、授权编号、截止日期、模型授权'
    : '显示名、授权编号、截止日期、模型授权、语言、赛道、风格、美元报价'
  const rows = text
    .trim()
    .split(/\r?\n/)
    .filter((s) => s.trim())
  const submit = () =>
    run(async () => {
      const values = rows.map((line, i) => {
        const cells = line.split(line.includes('\t') ? '\t' : ',').map((s) => s.trim())
        const [name, reference, rightsUntil, permission, lang, niche, style, price] = cells
        if (
          !['是', '否'].includes(permission) ||
          !(review ? cells.length === 4 : [7, 8].includes(cells.length))
        )
          throw Error('请核对第 ' + (i + 1) + ' 行的列数和模型授权')
        const common = { approved: true, allowModel: permission === '是', reference, rightsUntil }
        return review
          ? { ...common, source: 'X_API', username: name }
          : {
              ...common,
              source: 'DIRECT',
              name,
              lang,
              niche,
              style,
              publicPriceUsd: price ? Number(price) : undefined,
            }
      })
      const res = await post(csrf, {
        kind: 'import',
        rows: values,
        preview: !proof,
        proof: proof || undefined,
      })
      approve(res.proof ?? '')
      if (res.codes) {
        show('已导入待复核草稿 · ' + res.codes.join('、'))
        change('')
        await reload()
      } else
        show(
          '预检通过 · ' +
            res.count +
            ' 条，其中允许模型处理 ' +
            values.filter((v) => v.allowModel).length +
            ' 条。请复核并确认。',
        )
    })
  return (
    <details className="box sub">
      <summary>批量导入已授权资料</summary>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <p>从表格复制最多 30 行，无表头。按顺序用制表符或英文逗号分隔，单元格内不含分隔符。</p>
        <label>
          {columns}
          <textarea
            rows={6}
            required
            value={text}
            placeholder={
              review
                ? 'example,REF-001,2027-06-30,否'
                : '示例,REF-001,2027-06-30,否,zh,AI_CODING,实操教程,300'
            }
            onChange={(e) => {
              change(e.target.value)
              approve('')
              show('')
            }}
          />
        </label>
        <small>
          日期用 YYYY-MM-DD。模型授权填写「是」或「否」。
          {!review &&
            '语言 en/zh/ja/other，赛道 ' +
              Object.keys(niches).join('、') +
              '，风格 ' +
              styles.join('、') +
              '。报价可省略。'}
        </small>
        <label className="ack">
          <input type="checkbox" required />
          我已核对每行的独立授权、期限及第三方处理范围。
        </label>
        {result && <p role="status">{result}</p>}
        <button className="secondary" disabled={busy}>
          {proof ? '确认导入草稿' : '预检并查重'}
        </button>
      </form>
    </details>
  )
}
