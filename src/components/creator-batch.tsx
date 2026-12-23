'use client'
import { useState, type ReactNode } from 'react'
import type { AdminCreator } from '@/contracts/admin'
import { languages, niches, type Language, type Niche } from '@/domain/metrics'
import { ListChecks } from 'lucide-react'
import { Panel } from './common'

export function CreatorBatch({
  rows,
  busy,
  review,
  submit,
  children,
}: {
  rows: AdminCreator[]
  busy: boolean
  review: boolean
  submit: (data: object, done: () => void) => void
  children: (c: AdminCreator) => ReactNode
}) {
  const [search, setSearch] = useState('')
  const [niche, setNiche] = useState('')
  const [listing, setListing] = useState('')
  const [chosen, setChosen] = useState<AdminCreator[]>([])
  const [active, setActive] = useState('')
  const [tag, setTag] = useState('')
  const [lang, setLang] = useState('')
  const [preview, setPreview] = useState(false)
  const found = rows.filter(
    (c) =>
      (!niche || c.niches.includes(niche)) &&
      (!listing || (listing === 'on') === c.isActive) &&
      [c.publicId, c.name, c.reference].some((s) =>
        s?.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  )
  const selected = chosen.length
  function clear() {
    setChosen([])
    setActive('')
    setTag('')
    setLang('')
    setPreview(false)
  }
  const dirty = chosen.some((c) => !rows.some((r) => r.id === c.id && r.version === c.version))
  const changes = {
    ...(active && { isActive: active === 'on' }),
    ...(tag && { niche: tag }),
    ...(lang && { primaryLanguage: lang }),
  }
  return (
    <>
      <section className="box batchPanel">
        <div className="line">
          <h3 className="flexrow">
            <ListChecks size={18} />
            创作者管理
          </h3>
          <small>
            筛选结果 {found.length} / {rows.length}
          </small>
        </div>
        <div className="batchFilters">
          <input
            type="search"
            className="field"
            placeholder="代号、内部名称或授权编号"
            aria-label="搜索创作者库"
            value={search}
            onChange={(e) => {
              clear()
              setSearch(e.target.value)
            }}
          />
          {!review && (
            <>
              <select
                aria-label="筛选赛道"
                className="field"
                value={niche}
                onChange={(e) => {
                  clear()
                  setNiche(e.target.value)
                }}
              >
                <option value="">全部赛道</option>
                {Object.entries(niches).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                aria-label="筛选上架状态"
                className="field"
                value={listing}
                onChange={(e) => {
                  clear()
                  setListing(e.target.value)
                }}
              >
                <option value="">全部状态</option>
                <option value="on">已上架</option>
                <option value="off">未上架</option>
              </select>
            </>
          )}
        </div>
        {!review && !!found.length && (
          <div className="line">
            <button
              disabled={busy}
              className="link"
              onClick={() => (selected ? clear() : setChosen(found.slice(0, 100)))}
            >
              {selected ? '取消选择' : found.length > 100 ? '选择前 100 位' : '全选筛选结果'}
            </button>
            <small>已选 {selected} 位 · 每次最多 100 位</small>
          </div>
        )}
        {selected > 0 && (
          <>
            <div className="batchFilters">
              <select
                className="field"
                aria-label="批量上架状态"
                value={active}
                onChange={(e) => setActive(e.target.value)}
              >
                <option value="">保留上架状态</option>
                <option value="on">批量上架</option>
                <option value="off">批量下架</option>
              </select>
              <select
                className="field"
                aria-label="批量修改赛道"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
              >
                <option value="">保留原赛道</option>
                {Object.entries(niches).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                className="field"
                aria-label="批量修改语言"
                value={lang}
                onChange={(e) => setLang(e.target.value)}
              >
                <option value="">保留原语言</option>
                {Object.entries(languages).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="line">
              <small>
                {dirty
                  ? '所选资料已更新，请取消选择后重新勾选。'
                  : '更改筛选条件会清空选择。价格和授权保持原值。'}
              </small>
              <button
                className="primary"
                disabled={busy || dirty || !Object.keys(changes).length}
                onClick={() => setPreview(true)}
              >
                预览修改
              </button>
            </div>
          </>
        )}
      </section>
      {!found.length && <div className="box empty">暂无符合条件的创作者</div>}
      {found.map((c) => {
        const checked = chosen.some((row) => row.id === c.id)
        return (
          <div key={c.id} className={'box listItem creatorEntry' + (checked ? ' chosen' : '')}>
            {!review && (
              <input
                type="checkbox"
                aria-label={'选择 ' + c.publicId}
                checked={checked}
                disabled={busy || (!checked && selected >= 100)}
                onChange={() =>
                  setChosen(checked ? chosen.filter((row) => row.id !== c.id) : [...chosen, c])
                }
              />
            )}
            {children(c)}
          </div>
        )
      })}
      {preview && (
        <Panel title="预览批量修改" small close={() => setPreview(false)}>
          <div className="panelbody form">
            <strong>共选择 {selected} 位创作者</strong>
            {active && <span>上架状态将改为「{active === 'on' ? '已上架' : '未上架'}」</span>}
            {tag && <span>原有赛道将全部替换为「{niches[tag as Niche]}」</span>}
            {lang && <span>主要语言将改为「{languages[lang as Language]}」</span>}
            <div className="batchPreview">
              {chosen.map((c) => (
                <div key={c.id}>
                  {c.publicId} · {c.name} · {c.isActive ? '已上架' : '未上架'} ·{' '}
                  {c.niches.map((k) => niches[k as Niche]).join(' / ')} ·{' '}
                  {languages[c.primaryLanguage as Language]}
                </div>
              ))}
            </div>
            <small>全部资料通过版本和授权检查后才会一起保存。此操作不会触发同步或分析。</small>
            <button
              disabled={busy || dirty}
              className="primary"
              onClick={() => {
                setPreview(false)
                submit(
                  { targets: chosen.map((c) => ({ id: c.id, expectedVersion: c.version })), changes },
                  clear,
                )
              }}
            >
              确认修改 {selected} 位
            </button>
          </div>
        </Panel>
      )}
    </>
  )
}
