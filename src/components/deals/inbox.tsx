'use client'
import { useEffect, useState } from 'react'
import {
  Bell,
  CheckCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Clock3,
  ArrowUpRight,
  Scale,
} from 'lucide-react'
import { actors } from '@/domain/deals'
import { messages, inboxLink, type Inbox, type Notice } from '@/domain/notices'
import { api, err, Panel } from '../common'
import './inbox.css'

type View = 'count' | 'all' | 'unread'
function NoticeIcon({ item }: { item: Notice }) {
  const dispute = [
    'disputed',
    'investigate',
    'replyDue',
    'noReply',
    'replied',
    'assess',
    'verdict',
    'appeal',
    'reconsider',
    'rulingDue',
    'resolved',
  ].includes(item.kind)
  const Icon = dispute ? Scale : item.task ? Clock3 : Check
  return (
    <span className={'ni-symbol ' + (dispute ? 'ni-case' : item.task ? '' : 'ni-info')}>
      <Icon size={17} />
    </span>
  )
}
export function InboxBell({ operator = false }: { operator?: boolean }) {
  const path = (operator ? 'admin/' : '') + 'deals/inbox'
  const [view, select] = useState<View>('count')
  const [page, paginate] = useState(1)
  const [box, setBox] = useState<Inbox | null>(null)
  const [unread, setUnread] = useState(0)
  const [error, fail] = useState('')
  const [writeError, report] = useState('')
  const [busy, lock] = useState(false)
  const [revision, refresh] = useState(0)
  const open = view !== 'count'
  function change(next: View, p = 1) {
    report('')
    if (next === view && p === page) {
      refresh((n) => n + 1)
      return
    }
    select(next)
    paginate(p)
    setBox(null)
    fail('')
  }
  useEffect(() => {
    if (busy) return
    let request: AbortController | undefined
    function sync() {
      if (document.hidden) return
      request?.abort()
      const abort = new AbortController()
      request = abort
      api<Inbox>(path + '?view=' + view + '&page=' + page, { signal: abort.signal })
        .then((value) => {
          if (abort.signal.aborted) return
          setUnread(value.unread)
          fail('')
          if (view !== 'count') {
            if (page > 1 && !value.items.length) paginate(1)
            else setBox(value)
          }
        })
        .catch((e) => {
          if (abort.signal.aborted) return
          setBox(null)
          setUnread(0)
          fail(err(e))
        })
    }
    sync()
    const timer = window.setInterval(sync, 45000)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('hub:inbox', sync)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('hub:inbox', sync)
      request?.abort()
    }
  }, [path, view, page, revision, busy])
  async function mark(item?: Notice, visit = false) {
    if (!box || busy) return
    lock(true)
    report('')
    try {
      if (!item?.read) {
        await api(path, {
          method: 'POST',
          headers: { 'x-csrf': box.csrf },
          body: JSON.stringify(item ? { id: item.id } : { through: box.through }),
        })
      }
      if (item && visit) {
        const href = inboxLink(item.role, item.orderNo)
        if (window.location.pathname + window.location.search === href.split('#')[0])
          window.location.reload()
        else window.location.assign(href)
      } else {
        setBox(null)
        if (!item) paginate(1)
      }
    } catch (e) {
      report(err(e))
    } finally {
      lock(false)
    }
  }
  const label = unread ? '站内通知，' + unread + ' 条未读' : '站内通知'
  return (
    <>
      <button className="icon ni-bell" title={label} aria-label={label} onClick={() => change('all')}>
        <Bell size={18} />
        {unread > 0 && <b>{unread > 99 ? '99+' : unread}</b>}
      </button>
      {open && (
        <Panel title={operator ? '运营通知' : '站内通知'} close={() => change('count')}>
          <div className="panelbody ni-body">
            <div className="ni-tools">
              <button disabled={busy} aria-pressed={view === 'all'} onClick={() => change('all')}>
                全部
              </button>
              <button disabled={busy} aria-pressed={view === 'unread'} onClick={() => change('unread')}>
                未读 {unread}
              </button>
              <button className="ni-clear" disabled={busy || !box || !unread} onClick={() => mark()}>
                <CheckCheck size={15} />
                全部已读
              </button>
              <button
                className="icon"
                disabled={busy}
                aria-label="刷新通知"
                onClick={() => refresh((n) => n + 1)}
              >
                <RefreshCw size={15} />
              </button>
            </div>
            {(writeError || error) && (
              <div role="alert" className="error">
                {writeError || error}
              </div>
            )}
            {!box && !error && <p role="status">正在更新通知…</p>}
            {box && !box.items.length && (
              <div className="ni-empty">
                <Bell size={25} />
                <strong>{view === 'all' ? '暂无通知' : '已读完所有通知'}</strong>
                <span>入驻审核与历史订单提醒会在这里显示。</span>
              </div>
            )}
            {box?.items.map((n) => (
              <article className={'ni-item' + (n.read ? '' : ' ni-unread')} key={n.id}>
                <button className="ni-open" disabled={busy} onClick={() => mark(n, true)}>
                  <NoticeIcon item={n} />
                  <span>
                    <small>
                      {actors[n.role]} · {n.at.slice(5, 16).replace('T', ' ')} UTC
                    </small>
                    <strong>{messages[n.kind]}</strong>
                    <small>
                      {n.orderNo} {n.task && !n.current ? ' · 已处理' : ''}
                    </small>
                  </span>
                  <ArrowUpRight size={16} />
                </button>
                {!n.read && (
                  <button className="ni-read" disabled={busy} onClick={() => mark(n)}>
                    标为已读
                  </button>
                )}
              </article>
            ))}
            {box && (page > 1 || box.more) && (
              <div className="ni-pager">
                <button
                  className="icon"
                  aria-label="上一页通知"
                  disabled={busy || page === 1}
                  onClick={() => change(view, page - 1)}
                >
                  <ChevronLeft />
                </button>
                第 {page} 页
                <button
                  className="icon"
                  aria-label="下一页通知"
                  disabled={busy || !box.more}
                  onClick={() => change(view, page + 1)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
          </div>
          <div className="panelbottom ni-foot">正式付款进度请查看「我的投放」</div>
        </Panel>
      )}
    </>
  )
}
