import type { Metadata } from 'next'
import { brand } from '@/domain/brand'
import './globals.css'
export const metadata: Metadata = {
  title: { default: brand.name + ' · 达人广场', template: '%s · ' + brand.name },
  description: '面向品牌与各领域 X 创作者的合作平台，按内容领域、语言和预算筛选创作者。',
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  )
}
