'use client'
import Link from 'next/link'
import { useState } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  Clock3,
  CircleCheck,
  CalendarDays,
  Send,
  ChartNoAxesCombined,
} from 'lucide-react'
import type { Overview } from '@/contracts/admin'
import { agenda, metrics, channels, outcomes, tasks, type Task } from '@/domain/operations'
import { formatMoney as usd } from '@/domain/metrics'
import { usdCents, percentBps } from '@/domain/pricing'
import { ChannelTable } from './finance'
import { Avatar } from './art'

const groups = {
  all: '全部待办',
  due: '今日与逾期',
  contact: '待邀约',
  follow: '待跟进',
  declined: '婉拒',
  delivery: '发布与核验',
  orders: '订单与异常',
}
function matches(t: Task, group: string, today: string) {
  switch (group) {
    case 'due':
      return !!t.due && t.due <= today
    case 'contact':
      return t.kind === 'CONTACT'
    case 'follow':
      return t.kind === 'FOLLOW_UP'
    case 'declined':
      return t.kind === 'DECLINED'
    case 'delivery':
      return t.kind === 'PUBLISH' || t.kind === 'VERIFY'
    case 'orders':
      return !['CONTACT', 'FOLLOW_UP', 'DECLINED', 'PUBLISH', 'VERIFY'].includes(t.kind)
    default:
      return true
  }
}
function TaskRow({ row, today, source }: { row: Task; today: string; source: string }) {
  const { order, item, kind, due } = row
  const recent = item?.latest
  const dueLabel =
    kind === 'FOLLOW_UP'
      ? '下次跟进'
      : kind === 'PAYMENT'
        ? '最早排期'
        : kind === 'PUBLISH' && item?.scheduledFor
          ? '约定发布'
          : '品牌期望'
  const href = '/admin/campaigns/' + order.id + '?from=' + source + (item ? '#item-' + item.id : '')
  return (
    <Link className="taskRow" href={href}>
      <div className="identity">
        {item ? (
          <Avatar id={item.publicId} />
        ) : (
          <span className="taskIcon">
            <CalendarDays size={18} />
          </span>
        )}
        <div>
          <strong>{order.brandName}</strong>
          <small>
            {item ? '创作者 ' + item.publicId : '整单'} · {order.orderNo}
          </small>
        </div>
      </div>
      <div>
        <span className="chip">{tasks[kind]}</span>
        {recent && ['FOLLOW_UP', 'DECLINED'].includes(kind) && (
          <small>
            {recent.date.slice(5)} · {channels[recent.channel]} · {outcomes[recent.kind]}
          </small>
        )}
        {kind === 'CLAIM' && (
          <small>
            {order.storePending ? '达人预约' : order.items.length + ' 位创作者'} ·{' '}
            {usd(order.targetBudgetUsd)} 预算
          </small>
        )}
        {kind === 'PAYMENT' && <small>总报价 {usd(order.quotedTotalUsd!)}</small>}
      </div>
      <div className={'taskDate ' + (due && due < today ? 'late' : due === today ? 'now' : '')}>
        {due ? (
          <>
            <strong>{due === today ? '今天' : due}</strong>
            <small>
              {due < today ? '逾期 · ' : ''}
              {dueLabel}
            </small>
          </>
        ) : kind === 'FOLLOW_UP' ? (
          '未设跟进日'
        ) : kind === 'PUBLISH' ? (
          '待定档'
        ) : (
          '去处理'
        )}
      </div>
      <ChevronRight size={16} />
    </Link>
  )
}

export function Queue({ value }: { value: Overview }) {
  const [group, setGroup] = useState('all')
  const [search, setSearch] = useState('')
  const rows = agenda(value.orders)
  const found = rows.filter(({ order, item }) =>
    [order.orderNo, order.brandName, item?.publicId].some((s) =>
      s?.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  )
  const filtered = found.filter((t) => matches(t, group, value.today))
  return (
    <section className="ops">
      <div className="line">
        <h2>邀约与交付</h2>
        <input
          className="field"
          type="search"
          aria-label="搜索待办"
          placeholder="品牌、单号或创作者代号"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <p>按日期优先处理。点击待办进入对应明细，登记结果或调整排期。仅在站内提醒，日期按 UTC 计算。</p>
      <div className="flexrow taskFilters">
        {Object.entries(groups).map(([key, label]) => (
          <button
            key={key}
            className="secondary"
            aria-pressed={group === key}
            onClick={() => setGroup(key)}
          >
            {label} <b>{found.filter((t) => matches(t, key, value.today)).length}</b>
          </button>
        ))}
      </div>
      <div className="box taskList">
        {filtered.length ? (
          filtered.map((t) => (
            <TaskRow row={t} today={value.today} key={t.order.id + (t.item?.id ?? '')} source="queue" />
          ))
        ) : (
          <div className="taskEmpty">
            <CircleCheck size={24} />{' '}
            {rows.length ? '当前筛选下没有待办' : '暂无待办，新订单会出现在这里。'}
          </div>
        )}
      </div>
    </section>
  )
}

function Stat({
  label,
  amount,
  detail,
  highlight = false,
}: {
  label: string
  amount: string | number
  detail: string
  highlight?: boolean
}) {
  return (
    <div className={'box statCard' + (highlight ? ' lit' : '')}>
      <span>{label}</span>
      <strong className={String(amount).startsWith('-') ? 'late' : ''}>{amount}</strong>
      <small>{detail}</small>
    </div>
  )
}
function SettlementSummary({ r }: { r: Overview['stripeReserve'] }) {
  const amounts = Object.entries(r.byCurrency).map(([currency, value]) =>
    new Intl.NumberFormat('zh-CN', { style: 'currency', currency, currencyDisplay: 'code' }).format(
      value / 100,
    ),
  )
  return (
    <section className="box sub finance" aria-label="Stripe 订单留款">
      <div className="line">
        <h3>Stripe 订单留款</h3>
        <span className="chip">全部已核款正式订单 · {r.orders} 笔</span>
      </div>
      {r.unknown > 0 && (
        <p role="alert" className="error">
          有 {r.unknown} 笔订单缺少完整入账信息。下方仅统计已核对订单，请先对账，暂停提现。
        </p>
      )}
      {r.review > 0 && (
        <p role="alert" className="notice">
          {r.review} 笔订单有止付、争议或待追回款，涉及资金请暂缓提取。
        </p>
      )}
      {r.orders === 0 ? (
        <p>暂无正式 Stripe 收款。此处只统计本站订单，不包含同一 Stripe 账户的其他业务。</p>
      ) : (
        <>
          <p>
            按订单入账比例估算需留 <strong>{amounts.join('、') || 'GBP 0.00'}</strong>，对应合同金额{' '}
            {usdCents(r.reserveUsd)}。
          </p>
          <div className="moneyGrid">
            {(
              [
                ['待付达人', r.creators],
                ['待退品牌', r.refunds],
                ['预留税额', r.tax],
                ['未结清服务费', r.heldService],
              ] as const
            ).map(([k, v]) => (
              <div key={k}>
                <small>{k}</small>
                <strong>{usdCents(v)}</strong>
              </div>
            ))}
          </div>
          <p>
            其中已验收待付 {usdCents(r.due)}，在途付款及退款 {usdCents(r.inFlight)} 已计入留款。
          </p>
          <p>
            已结清服务费 {usdCents(r.settledService)}
            ，提现前还要扣除收款、换汇、打款等实际成本，并核实退款和税款。
          </p>
        </>
      )}
      <small>
        覆盖全部日期。留款为账面估算，不会自动冻结或转出资金。Connect
        使用支付余额，全球银行打款需另备英镑金融账户余额。手动提现前请在 Stripe
        核对两个账户及其他业务的应付款。
      </small>
    </section>
  )
}

export function Dashboard({ value, demo }: { value: Overview; demo: boolean }) {
  const [days, setDays] = useState<7 | 30 | 0>(30)
  const m = metrics(value.orders, value.today, days)
  const p = m.progress
  const todo = agenda(value.orders)
  const due = todo.filter((t) => matches(t, 'due', value.today)).length
  const funnel = [
    ['选中', p.total],
    ['已联系', p.contacted],
    ['已确认', p.confirmed],
    ['已发布', p.published],
    ['已核验', p.verified],
  ] as const
  return (
    <section className="ops">
      <div className="line">
        <h2>经营看板</h2>
        <div className="flexrow taskFilters">
          {([7, 30, 0] as const).map((n) => (
            <button className="secondary" key={n} aria-pressed={days === n} onClick={() => setDays(n)}>
              {n ? '近 ' + n + ' 天' : '全部'}
            </button>
          ))}
        </div>
      </div>
      <p>
        {demo ? '模拟数据 · ' : ''}按订单创建日统计，含今天（UTC {value.today}
        ）。金额均为美元，已退款订单单列。
      </p>
      <div className="statGrid">
        <Stat label="新增需求" amount={m.total} detail={'有效预算 ' + usd(m.budgetUsd)} />
        <Stat
          label="净核款金额"
          amount={usdCents(Math.round(m.paidUsd * 100))}
          detail={m.paidCount + ' 笔 · 已退款 ' + usdCents(Math.round(m.refundedUsd * 100))}
        />
        <Stat
          label="平台服务费"
          amount={m.feeCents === null ? '—' : usdCents(m.feeCents)}
          detail={m.shareBps === null ? '暂无核款测算' : '服务费占净收款比例 ' + percentBps(m.shareBps)}
        />
        <Stat
          label="预计税前结余"
          amount={m.profitCents === null ? '—' : usdCents(m.profitCents)}
          detail={'含成本记录 ' + m.samples + ' / ' + m.paidCount + ' 笔'}
          highlight
        />
      </div>
      <div className="opsColumns">
        <div className="box">
          <h3>
            <Send size={17} />
            合作进度
          </h3>
          {funnel.map(([label, n]) => (
            <div className="stageRow" key={label}>
              <span>{label}</span>
              <div>
                <div style={{ width: (p.total ? (100 * n) / p.total : 0) + '%' }} />
              </div>
              <b>{n}</b>
            </div>
          ))}
          <small>按合作明细累计，剔除已移除明细及已取消订单。</small>
        </div>
        <div className="box">
          <h3>
            <ChartNoAxesCombined size={19} />
            订单进展
          </h3>
          <dl>
            <div>
              <dt>有效订单已报价</dt>
              <dd>
                {m.quoted} / {m.total - m.cancelled}
              </dd>
            </div>
            <div>
              <dt>首次报价中位耗时</dt>
              <dd>
                {m.medianMinutes === null ? '—' : m.medianMinutes + ' 分钟'} · {m.quoteSamples} 笔
              </dd>
            </div>
            <div>
              <dt>已完成 / 暂停</dt>
              <dd>
                {m.completed} / {m.paused}
              </dd>
            </div>
            <div>
              <dt>已取消 / 有退款</dt>
              <dd>
                {m.cancelled} 笔 · 退款 {m.refundedCount} 笔
              </dd>
            </div>
          </dl>
          <small>首报耗时从提交算至首次报价，含后续取消的订单。</small>
        </div>
      </div>
      <details className="statGuide">
        <summary>金额和样本如何计算</summary>
        <p>
          净核款金额扣除已确认退款，含暂停履约的订单。服务费按合同或最终裁定计算，扣除已核定的内含税额，服务费占净收款比例按有测算的净核款金额加权。预计税前结余扣除平台承担的已确认手续费、待追回超付款和预计人工等成本。未核销的退款可能造成时间差。
        </p>
      </details>
      {!demo && <SettlementSummary r={value.stripeReserve} />}
      <section className="box sub">
        <h3>全部订单对账 · {value.outstanding.length} 单待结清</h3>
        <ChannelTable rows={value.channels} />
        {value.outstanding.map((row) => (
          <Link
            className="taskRow"
            href={'/admin/campaigns/' + row.id + '?from=dashboard#finance'}
            key={row.id}
          >
            <strong>{row.orderNo}</strong>
            <span>
              {row.held ? '整单止付 · ' : ''}争议 {row.frozen} 项 · 待核对 {row.pending} 笔
            </span>
            <ChevronRight size={15} />
          </Link>
        ))}
      </section>
      <div className="line queueTitle">
        <h3>
          <Clock3 size={18} />
          全部待办 · {todo.length}
        </h3>
        <Link className="link flexrow" href="/admin?tab=queue">
          今日与逾期 {due} · 查看全部
          <ArrowUpRight size={15} />
        </Link>
      </div>
      <div className="box taskList">
        {todo.length ? (
          todo
            .slice(0, 4)
            .map((t) => (
              <TaskRow
                key={t.order.id + (t.item?.id ?? '')}
                row={t}
                today={value.today}
                source="dashboard"
              />
            ))
        ) : (
          <div className="taskEmpty">
            <CircleCheck size={23} />
            暂无进行中的订单
          </div>
        )}
      </div>
    </section>
  )
}
