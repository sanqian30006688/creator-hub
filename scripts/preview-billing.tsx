import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { InvoiceSheet } from '../src/components/invoice-sheet'
import { brand } from '../src/domain/brand'
import { renderMail, type Template } from '../src/domain/mail'
import { sampleBilling, type BuyerStatement } from '../src/domain/buyer-invoice'

const orderNo = 'XS-S0218B310CC14'
const emails: [string, Template][] = [
  ['邮箱验证', { kind: 'verify', code: '058271' }],
  ['入驻通过', { kind: 'storeApproved' }],
  ['入驻退回', { kind: 'storeReturned' }],
  ['订单审稿', { kind: 'order', role: 'brand', orderNo, event: 'review' }],
  ['纠纷进度', { kind: 'order', role: 'creator', orderNo, event: 'disputed' }],
]
const number = 'SAMPLE-' + orderNo
const data: BuyerStatement = {
  orderNo,
  paidOn: '2026-12-15',
  method: 'Simulated checkout',
  currency: 'CNY',
  gross: 30000,
  refunded: 6000,
  csrf: '',
  revision: '',
  billing: sampleBilling(
    {
      buyerRegion: 'outside_US',
      buyer: 'North Studio Ltd',
      buyerAddress: '24 Example Lane, London, United Kingdom',
      buyerTaxId: 'TEST-007',
    },
    '2026-12-15',
  ),
  papers: [
    { number, original: null, amount: 30000, date: '2026-12-15' },
    { number: 'CN-' + number + '-1', original: number, amount: 6000, date: '2026-12-18' },
  ],
}
const tabs = [...emails.map(([title]) => title), '商业账单', '贷项通知单']
const css = readFileSync('src/components/buyer-invoice.css', 'utf8')
const theme = `
*{box-sizing:border-box}body{margin:0;background:#f2f2f7;font:14px/1.5 system-ui,sans-serif;color:#292440}
main{max-width:820px;margin:32px auto;padding:0 12px;text-align:center}
main>h1{font-size:23px;margin:0 0 6px;letter-spacing:-.7px}
main>p{margin:0 0 16px;color:#736e85}
input{opacity:0;position:absolute;width:1px;height:1px}
label{cursor:pointer;display:inline-block;margin:4px 2px;padding:7px 12px;border:1px solid #d8d5e4;background:white;border-radius:20px;font-size:13px}
input:focus-visible+label{outline:2px solid #7763ac}
input:checked+label{background:#322565;color:white;border-color:#322565}
section{display:none;text-align:left}.example-mail{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",Arial,sans-serif;font-size:16px;line-height:normal;margin-inline:-12px}
.xs-invoice{margin:24px auto;text-align:left;max-width:580px;border:1px solid #dedbe8}
.xs-invoice :is(dd,dl,h2){margin-inline:0}
@media print{main{margin:0;padding:0;max-width:none} main>h1,label,input,main>p{display:none}.xs-invoice{max-width:none;border:none;margin:0 auto}}
${tabs.map((_, i) => '#t' + i + ':checked ~ #v' + i + '{display:block}').join('')}
`
const html = renderToStaticMarkup(
  <html lang="zh-CN">
    {/* eslint-disable-next-line @next/next/no-head-element -- Standalone HTML file rendered outside Next.js. */}
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{brand.name + ' · 通知与商业账单预览'}</title>
      <style>{css + theme}</style>
    </head>
    <body>
      <main>
        <h1>{brand.name} · 业务通知与账单</h1>
        <p>双语样张 · 虚构客户与订单 · 不会发信或扣款</p>
        {tabs.flatMap((name, i) => [
          <input
            type="radio"
            name="tab"
            id={'t' + i}
            defaultChecked={i === emails.length}
            key={'t' + i}
          />,
          <label key={name} htmlFor={'t' + i}>
            {name}
          </label>,
        ])}
        {emails.map(([name, template], i) => (
          <section id={'v' + i} key={name}>
            <div
              className="example-mail"
              dangerouslySetInnerHTML={{
                __html: renderMail({ id: 'example', time: 0, to: 'sample@example.invalid', template })
                  .html.split(/<body[^>]*>/)[1]
                  .split('</body>')[0]
                  .replaceAll(/href="[^"]*"/g, 'aria-disabled="true"'),
              }}
            />
          </section>
        ))}
        {data.papers.map((doc, i) => (
          <section key={doc.number} id={'v' + (emails.length + i)}>
            <InvoiceSheet data={data} doc={doc} />
          </section>
        ))}
      </main>
    </body>
  </html>,
)
mkdirSync('.local/billing/preview', { recursive: true })
writeFileSync('.local/billing/preview/index.html', '<!doctype html>' + html)
