'use client'
import { discoveryPrice, portraitId, StoreAction } from './discovery'
import { cartEligible } from '@/domain/catalog'
import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ChevronRight } from 'lucide-react'
import { Avatar } from './art'
import { Panel } from './common'
import { formats, money } from '@/domain/deals'
import { languages, percent } from '@/domain/metrics'
import type { Card } from '@/domain/catalog'
export function Quality({ score: n }: { score: number | null }) {
  return n === null ? (
    <span className="muted sm">样本不足</span>
  ) : (
    <span className={'score ' + (n > 75 ? 'good' : n >= 45 ? 'mid' : 'weak')}>
      <i />
      {n}
    </span>
  )
}
export function Detail({
  c,
  close,
  toggle,
  remove,
}: {
  c?: Card
  close: () => void
  toggle: () => void
  remove: boolean
}) {
  return (
    <Panel title={c?.store ? '达人资料与报价' : '创作者分析'} close={close}>
      {c ? (
        <>
          <div className="panelbody">
            <div className="identity">
              <Avatar id={portraitId(c)} size={58} />
              <span>
                <strong>{c.displayName}</strong>
                <small>
                  {c.style} · {c.store ? '达人预约' : languages[c.lang]}
                </small>
              </span>
            </div>
            <p>{c.profile}</p>
            {c.store ? (
              <>
                <h3>合作档期</h3>
                <p>
                  {c.store.availableOn} 至 {c.store.through} · UTC
                </p>
                <h3>品牌应付合计</h3>
                {c.store.rates.map((rate) => (
                  <div className="line" key={rate.currency + rate.format}>
                    <span>{formats[rate.format]}</span>
                    <strong>{money(rate.gross, rate.currency)}</strong>
                  </div>
                ))}
                <small>参考价已含预估服务费。提交不扣款，档期和含税美元报价由运营另行确认。</small>
              </>
            ) : (
              <>
                <div className="stats">
                  {[
                    [
                      '常规帖曝光中位数',
                      c.trueMedianViews?.toLocaleString('en-US') ?? '样本不足',
                      c.viewSampleSize + ' 条有效帖',
                    ],
                    [
                      '评论样本质量',
                      <Quality key="q" score={c.realEngagementScore} />,
                      c.replySampleSize + ' 条直接回复',
                    ],
                    ['收藏率', percent(c.bookmarkRate), c.bookmarkCount + ' 条有收藏数据'],
                    ['疑似推广占比', percent(c.adDensityRatio), c.observedCount + ' 条观察帖'],
                  ].map(([title, v, n]) => (
                    <div key={String(title)}>
                      <small>{title}</small>
                      <strong>{v}</strong>
                      <small>{n}</small>
                    </div>
                  ))}
                </div>
                {!!c.products.length && <h3>适配产品</h3>}
                <div className="flexrow">
                  {c.products.map((t) => (
                    <span className="chip" key={t}>
                      {t}
                    </span>
                  ))}
                </div>
                <h3>评论样本观察</h3>
                {c.realEngagementScore === null ? (
                  <p>可用回复不足 10 条或样本已过期，暂不评分。</p>
                ) : (
                  <>
                    <div className="note">
                      <strong>
                        具体讨论 {c.high} 条 · 一般相关 {c.replySampleSize - c.low - c.high} 条 ·
                        泛化回复 {c.low} 条
                      </strong>
                      <p>{c.examples.join(' ')}</p>
                    </div>
                    <small>分数基于具体讨论与一般相关回复的加权占比，仅代表本次抽样。</small>
                  </>
                )}
              </>
            )}
            {!!c.works.length && <h3>近期内容方向</h3>}
            {c.works.map((w, i) => (
              <div className="work" key={w}>
                <span>0{i + 1}</span>
                {w}
              </div>
            ))}
            {c.alternateStoreId && !c.own && (
              <div className="line">
                <span>也可自助预约</span>
                <StoreAction card={c} />
              </div>
            )}
            <small>匿名模式已隐藏原帖和账号 · 更新于 {c.asOf}</small>
          </div>
          <div className="panelbottom">
            <span>
              <small>
                {c.store ? '含服务费' : c.price?.source === 'PUBLIC' ? '对外报价' : '预估单价'}
              </small>
              <strong>{discoveryPrice(c)}</strong>
            </span>
            {!cartEligible(c) ? (
              <StoreAction card={c} primary />
            ) : (
              <button
                className="primary"
                onClick={() => {
                  toggle()
                  close()
                }}
              >
                {remove ? '从投放车移除' : '加入投放车'}
                <ChevronRight size={16} />
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="panelbody">创作者已下架</div>
      )}
    </Panel>
  )
}
export function Filters({
  close,
  reset,
  setQuery,
}: {
  close: () => void
  reset: () => void
  setQuery: (v: Record<string, string>) => void
}) {
  const params = useSearchParams()
  const [error, setError] = useState('')
  const q = (name: string) => params.get(name) || ''
  return (
    <Panel title="筛选创作者" small close={close}>
      <form
        className="panelbody form"
        onSubmit={(e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
          if (data.minPrice && data.maxPrice && Number(data.maxPrice) < Number(data.minPrice)) {
            setError('最高价不能低于最低价')
            return
          }
          setQuery(data)
          close()
        }}
      >
        <label>
          内容语言
          <select name="lang" defaultValue={q('lang')}>
            <option value="">全部语言</option>
            {Object.entries(languages).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <div className="pair">
          <label>
            最低曝光
            <input
              type="number"
              min="0"
              name="minViews"
              placeholder="不限"
              defaultValue={q('minViews')}
            />
          </label>
          <label>
            最低评论分
            <input
              type="number"
              min="0"
              max="100"
              name="minScore"
              placeholder="0 – 100"
              defaultValue={q('minScore')}
            />
          </label>
        </div>
        <div className="pair">
          <label>
            最低单价（美元）
            <input
              type="number"
              min="1"
              name="minPrice"
              placeholder="不限"
              defaultValue={q('minPrice')}
            />
          </label>
          <label>
            最高单价（美元）
            <input
              type="number"
              min="1"
              name="maxPrice"
              placeholder="不限"
              defaultValue={q('maxPrice')}
            />
          </label>
        </div>
        {error && <p className="error">{error}</p>}
        <div className="pair">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              reset()
              close()
            }}
          >
            重置
          </button>
          <button className="primary">应用筛选</button>
        </div>
      </form>
    </Panel>
  )
}
