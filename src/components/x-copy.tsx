'use client'
import { useState } from 'react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'
import { xHandle } from '@/domain/x-notices'
import './x-notices.css'

function profile(handle: string) {
  if (!xHandle.test(handle)) throw Error('请核对 X 用户名')
  return 'https://x.com/' + handle.replace(/^@/, '')
}

// Start the clipboard write inside the click gesture, even when the phrase is still
// being issued. Safari requires this. Never attach the private text to a URL.
export async function copyForX(text: string | Promise<string>, handle?: string) {
  const href = handle && profile(handle)
  try {
    if (!navigator.clipboard) {
      await text
      return false
    }
    if (typeof text !== 'string' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const blob = text.then((value) => new Blob([value], { type: 'text/plain' }))
      void blob.catch(() => {})
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
    } else {
      await navigator.clipboard.writeText(await text)
    }
  } catch {
    return false
  }
  if (href) {
    const tab = window.open('about:blank', '_blank')
    if (tab) {
      tab.opener = null
      tab.location.replace(href)
    } else window.location.assign(href)
  }
  return true
}

export function CopyText({
  value,
  label = '复制口令',
  handle,
  failed = false,
}: {
  value: string
  label?: string
  handle?: string
  failed?: boolean
}) {
  const [state, setState] = useState<'ready' | 'pending' | 'copied' | 'failed'>(
    failed ? 'failed' : 'ready',
  )
  return (
    <>
      <button
        type="button"
        className={handle ? 'primary' : 'secondary'}
        disabled={state === 'pending'}
        onClick={async () => {
          setState('pending')
          setState((await copyForX(value, handle)) ? 'copied' : 'failed')
        }}
      >
        {state === 'copied' ? <Check size={15} /> : <Copy size={15} />}
        {handle ? label + '并前往 X' : state === 'copied' ? '已复制' : label}
        {handle && <ArrowUpRight size={15} />}
      </button>
      {state === 'failed' && (
        <small role="alert">
          浏览器未允许复制，请先手动复制上方文字。
          {handle && (
            <a className="link" href={profile(handle)} target="_blank" rel="noopener noreferrer">
              已复制，前往 @{handle} ↗
            </a>
          )}
        </small>
      )}
    </>
  )
}
