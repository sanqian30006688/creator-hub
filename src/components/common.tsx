'use client'
import { Dialog } from 'radix-ui'
import { X } from 'lucide-react'
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch('/api/' + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
    cache: 'no-store',
  })
  const value = await res.json()
  if (!res.ok)
    throw Object.assign(new Error(value.error?.message || '操作未成功'), {
      code: value.error?.code,
      status: res.status,
    })
  return value.data
}
export function Panel({
  title,
  children,
  close,
  small = false,
}: {
  title: string
  children: React.ReactNode
  close: () => void
  small?: boolean
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content aria-describedby={undefined} className={'panel ' + (small ? 'compact' : '')}>
          <div className="panelhead">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="icon">
              <X size={20} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export const err = (e: unknown) => (e instanceof Error ? e.message : '请求失败，请稍后再试')
