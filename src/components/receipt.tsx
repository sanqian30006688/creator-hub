'use client'
import { useState } from 'react'
import { Copy, Check } from 'lucide-react'

export function ReceiptCode({ code, orderNo }: { code: string; orderNo: string }) {
  const [result, setResult] = useState('')
  return (
    <div className="receiptCode">
      <strong>订单查询码</strong>
      <code>{code}</code>
      <button
        className="link flexrow"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(orderNo + '\n' + code)
            setResult('已复制订单号和查询码')
          } catch {
            setResult('无法复制，请手动选取保存')
          }
        }}
      >
        {result.startsWith('已') ? <Check size={15} /> : <Copy size={15} />}
        {result || '复制订单号和查询码'}
      </button>
      <small>查询码仅在这里显示一次。持有订单号和查询码的人可以查看本单，请妥善保存。</small>
    </div>
  )
}
