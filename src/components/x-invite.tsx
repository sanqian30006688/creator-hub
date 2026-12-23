'use client'
import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { brand } from '@/domain/brand'
import { api } from './common'
import { CopyText } from './x-copy'

type Invite = { owner: string; phrase: string; automatic: boolean }
export function XInvite() {
  const [data, set] = useState<Invite | null>()
  useEffect(() => {
    let active = true
    const [id, code] = window.location.hash.slice(1).split('.')
    api<Invite>('x-invite', { method: 'POST', body: JSON.stringify({ id, code }) })
      .then((result) => {
        if (active) set(result)
      })
      .catch(() => {
        if (active) set(null)
      })
    return () => {
      active = false
    }
  }, [])
  return (
    <main className="wrap xInvite">
      <section className="box xNotice">
        <h3 className="flexrow">
          <Bell size={18} />
          {brand.name} · 创作者合作提醒
        </h3>
        {data === undefined ? (
          <p>正在核对邀请…</p>
        ) : data === null ? (
          <p>邀请已使用、过期或暂不可用。请联系运营获取新的邀请。</p>
        ) : (
          <>
            <p>
              由 @{data.owner} 通过 X 私信{data.automatic ? '自动' : ''}
              提醒你查看合作邀请、排期、交付和结算进度。
            </p>
            <strong>跳转后请点私信，粘贴口令并发送。</strong>
            <div className="xQuote">
              <code>{data.phrase}</code>
              <CopyText value={data.phrase} handle={data.owner} />
            </div>
            <small>
              请使用收到邀请的账号。核验前不会开启提醒。回复「退订」可随时停止。
              {data.automatic && '系统会核验此对话内的订阅和退订消息。'}
            </small>
          </>
        )}
      </section>
    </main>
  )
}
