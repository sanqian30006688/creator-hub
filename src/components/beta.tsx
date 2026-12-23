'use client'
import { admissionRules } from '@/domain/admission'
import { brand } from '@/domain/brand'
import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { ShieldCheck, KeyRound, MessageSquarePlus, ArrowRight, LockKeyhole } from 'lucide-react'
import { api, err } from './common'
import { HomeLink } from './art'
import { NotificationMail } from './mail-settings'
import { type Mode, modeTitle } from '@/domain/modes'
import { rightsLabels } from '@/domain/creator-rights'
import './beta.css'

type Session = Awaited<ReturnType<typeof import('@/server/identity').sessionInfo>>
type Challenge = NonNullable<Session['pending']>
export const issueStates = { OPEN: '待处理', WORKING: '处理中', CLOSED: '已解决' } as const
const feedbackLabels = { BUG: '使用问题', IDEA: '产品建议', DATA: '数据纠错' } as const
export const categoryLabels = { ...feedbackLabels, ...rightsLabels } as const
const post = <T,>(path: string, data: object) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(data) })
function read(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
}
function Recovery({ codes, done }: { codes: string[]; done: () => void }) {
  return (
    <section className="box form betaCard">
      <ShieldCheck size={30} />
      <h2>保存一次性备用码</h2>
      <p>
        已绑定验证器。请将下列备用码保存在安全位置，丢失验证器时可在第一步登录后代替动态码。每个只能用一次，离开后不再显示。
      </p>
      <div className="backupCodes">
        {codes.map((c) => (
          <code key={c}>{c}</code>
        ))}
      </div>
      <button
        className="secondary"
        onClick={async (e) => {
          const el = e.currentTarget
          try {
            await navigator.clipboard.writeText(codes.join('\n'))
            el.textContent = '已复制，请妥善保管'
          } catch {
            el.textContent = '请手动选中并复制'
          }
        }}
      >
        复制备用码
      </button>
      <button className="primary" onClick={done}>
        已保存，继续 <ArrowRight size={16} />
      </button>
    </section>
  )
}
function Factor({
  challenge,
  busy,
  submit,
  reset,
}: {
  challenge: Challenge
  busy: boolean
  submit: (code: string) => void
  reset: () => void
}) {
  return (
    <form className="box form betaCard" onSubmit={(e) => submit(read(e).code)}>
      <KeyRound size={26} />
      <h2>{challenge.seed ? '绑定验证器' : '二次验证'}</h2>
      {challenge.qr ? (
        <>
          <p>用验证器应用扫描二维码，或手动录入下方密钥。请勿分享二维码和密钥。</p>
          {/* The QR encodes a private enrollment secret. Render in memory only. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            width={228}
            height={228}
            className="otpCode"
            src={challenge.qr}
            alt="绑定验证器的二维码"
          />
          <code>{challenge.seed}</code>
        </>
      ) : (
        <p>请输入验证器当前显示的六位动态码，或使用一次性备用码。</p>
      )}
      <label>
        验证码
        <input
          required
          autoComplete="one-time-code"
          name="code"
          minLength={6}
          maxLength={24}
          autoCapitalize="off"
          spellCheck={false}
        />
      </label>
      <button className="primary" disabled={busy}>
        验证并登录
      </button>
      <button type="button" className="link" onClick={reset}>
        重新登录
      </button>
    </form>
  )
}
export function OperatorLogin({ mode, ready }: { mode: Mode; ready: (csrf: string) => void }) {
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [finish, setFinish] = useState<{ backups: string[]; csrf: string } | null>(null)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function sign(input: { password: string } | { code: string }) {
    setError('')
    setBusy(true)
    try {
      if ('password' in input) setChallenge(await post<Challenge>('admin/session', input))
      else {
        const result = await post<{ backups: string[]; csrf: string }>('admin/session', input)
        if (result.backups.length) setFinish(result)
        else ready(result.csrf)
      }
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  if (finish) return <Recovery codes={finish.backups} done={() => ready(finish.csrf)} />
  return (
    <>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {challenge ? (
        <Factor
          challenge={challenge}
          busy={busy}
          submit={(code) => sign({ code })}
          reset={() => {
            setChallenge(null)
            setError('')
          }}
        />
      ) : (
        <form className="box form betaCard" onSubmit={(e) => sign({ password: read(e).password })}>
          <LockKeyhole size={28} />
          <h2>登录运营工作台</h2>
          <p>{modeTitle[mode]} · 密码和验证器双重验证</p>
          <label>
            管理员密码
            <input name="password" required type="password" autoComplete="current-password" />
          </label>
          <button className="primary" disabled={busy}>
            登录
          </button>
          <small>
            {mode === 'demo'
              ? '本机初始密码见 .local/admin-password'
              : '仅限运营人员使用。请使用此环境的独立密码，首次登录需绑定验证器。'}
          </small>
        </form>
      )}
    </>
  )
}
export function BetaPortal({ issue }: { issue?: string }) {
  const [state, set] = useState<Session | null>(null)
  const [codes, save] = useState<string[]>([]),
    [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(
      issue === 'rate'
        ? '当前网络或全站的登录次数已达上限，请稍后再试。'
        : issue === 'login'
          ? '登录未完成，请确认授权并重试。若当前仅限邀请注册，请核对邀请码。'
          : issue === 'paused'
            ? '公测已暂停，请联系运营。'
            : '',
    )
  const refresh = async () => set(await api<Session>('login/session'))
  useEffect(() => {
    let ignore = false
    api<Session>('login/session')
      .then((s) => {
        if (!ignore) set(s)
      })
      .catch((e) => setError(err(e)))
    return () => {
      ignore = true
    }
  }, [])
  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  const reset = () =>
    run(async () => {
      await post('login/logout', {})
      location.replace('/beta')
    })
  const verify = (code: string) =>
    run(async () => {
      const result = await post<{ backups: string[] }>('login/confirm', { code })
      if (result.backups.length) save(result.backups)
      else location.replace('/')
    })
  const provider = (key: 'google' | 'x') =>
    run(async () => {
      const { href } = await post<{ href: string }>('login/start', {
        provider: key,
        invite: invite.trim() || undefined,
      })
      location.assign(href)
    })
  return (
    <main className="wrap betaHome">
      <HomeLink />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!state ? (
        <div className="betaCard">
          {error ? (
            <button className="secondary" onClick={() => run(refresh)}>
              重试
            </button>
          ) : (
            '正在检查登录状态…'
          )}
        </div>
      ) : codes.length ? (
        <Recovery codes={codes} done={() => location.replace('/')} />
      ) : state.pending ? (
        <Factor challenge={state.pending} submit={verify} busy={busy} reset={reset} />
      ) : state.member ? (
        <section className="box betaCard form">
          <div className="line">
            <h2>{state.member.label}</h2>
            <button className="link" disabled={busy} onClick={reset}>
              退出账号
            </button>
          </div>
          <span className="chip">
            已绑定验证器 · {state.member.provider === 'local' ? '模拟账号' : state.member.provider}
          </span>
          <div className="flexrow">
            <Link href="/" className="primary">
              前往广场
            </Link>
            <Link href="/deals" className="secondary">
              达人预约
            </Link>
            {state.member.provider === 'x' && (
              <Link href="/creator" className="secondary">
                达人工作台
              </Link>
            )}
            <Link href="/orders" className="secondary">
              我的投放
            </Link>
          </div>
          {!state.local && <NotificationMail />}
          <form
            className="form"
            onSubmit={(e) => {
              const data = read(e),
                form = e.currentTarget
              run(async () => {
                await post('login/feedback', data)
                form.reset()
                await refresh()
              })
            }}
          >
            <h3>公测反馈</h3>
            <label>
              类型
              <select name="category">
                {Object.entries(feedbackLabels).map(([k, t]) => (
                  <option key={k} value={k}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label>
              问题或建议
              <textarea
                name="message"
                required
                minLength={4}
                maxLength={1200}
                placeholder="描述所在页面、操作步骤和预期结果。不要填写密钥或支付资料。"
              />
            </label>
            <button className="primary" disabled={busy}>
              <MessageSquarePlus size={16} />
              提交反馈
            </button>
          </form>
          <h3>我的反馈</h3>
          {!state.feedback.length && <small>提交后可在这里跟踪处理进度。</small>}
          {state.feedback.map((f) => (
            <article className="note" key={f.id}>
              <span className="chip">
                {categoryLabels[f.category as keyof typeof categoryLabels] ?? f.category} ·{' '}
                {issueStates[f.state as keyof typeof issueStates]}
              </span>
              <p>{f.message}</p>
              {f.response && <p>运营回复 · {f.response}</p>}
            </article>
          ))}
        </section>
      ) : (
        <div className="box betaCard form">
          <ShieldCheck size={32} />
          <h1>{(state.openRegistration ? '注册或登录 ' : '加入 ') + brand.name}</h1>
          <p>
            {state.local
              ? '本地演练使用测试口令和验证器，无需连接外部账号。'
              : state.openRegistration
                ? '公测开放注册，无需邀请码。首次登录请绑定验证器，已有账号请使用原登录方式。'
                : '首次登录请先填写邀请码，再绑定验证器。已有账号无需填写邀请码。'}
          </p>
          {state.openRegistration && (
            <p className="betaHint">
              <strong>品牌投放</strong> 可用 Google 或 X 登录。
              <br />
              <strong>达人入驻</strong> 各地区、各领域均可申请。请用本人 X 登录。
              {state.creatorAdmission ? (
                <>
                  新申请需有至少 {admissionRules.followers} 位粉丝，账号满 {admissionRules.ageDays}{' '}
                  天，并提交近 {admissionRules.originalDays} 天的原创代表作。X
                  登录时一并核验公开粉丝数和注册时间，粉丝档位也用于向你推荐报价。品牌注册无此要求。
                </>
              ) : (
                '提交代表作和报价后等待审核。'
              )}
              <br />
              {state.managedPayments ? (
                <>
                  <strong>托管投放</strong> 由 {brand.merchant}{' '}
                  按审核后的美元报价收款，仅在「我的投放」通过 Stripe 支付。提交合作需求不会扣款。
                </>
              ) : (
                <>{state.local ? '演示环境仅模拟交易。' : '正式收款暂未开放。'}请勿私下转账。</>
              )}
            </p>
          )}
          {!state.openRegistration && (
            <label>
              {state.local ? '测试口令' : '邀请码（仅首次）'}
              <input
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                type="password"
                autoComplete="off"
                placeholder="由运营在测试管理生成"
              />
            </label>
          )}
          {state.local ? (
            <button
              className="primary"
              disabled={busy || !invite.trim()}
              onClick={() =>
                run(async () => {
                  await post('login/local', { token: invite.trim() })
                  setInvite('')
                  await refresh()
                })
              }
            >
              使用测试口令
            </button>
          ) : (
            (['google', 'x'] as const).map((p) => (
              <button
                className="secondary"
                key={p}
                disabled={busy || !state.providers[p]}
                onClick={() => provider(p)}
              >
                使用 {p === 'google' ? 'Google' : 'X（Twitter）'}{' '}
                {state.openRegistration ? '继续' : '登录'} {state.providers[p] ? '' : ' · 尚未配置'}
              </button>
            ))
          )}
          <small>Google 和 X 对应独立账号。请妥善保管动态码和备用码。</small>
        </div>
      )}
    </main>
  )
}
