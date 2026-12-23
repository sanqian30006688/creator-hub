import { brand } from './brand'

const host = new URL(brand.origin).host
// A complete, image-free document for mail clients that strip stylesheets or block remote assets.
export type MailContent = {
  title: string
  intro: string
  action: string
  href: string
  category: string
  note: string
  preheader: string
  settings: string
  code?: string
  orderNo?: string
}
const esc = (v: string) =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
export function mailLayout(c: MailContent) {
  const panel = c.code
    ? `<tr><td align="center" style="padding:22px 10px;border:1px solid #ded7fc;border-radius:14px;background-color:#f5f3ff">
<div style="font:700 36px/44px 'SFMono-Regular',Consolas,monospace;letter-spacing:6px;color:#3c276e" dir="ltr">${esc(c.code)}</div>
<div style="margin-top:6px;font-size:13px;color:#65548d">申请后 10 分钟内有效</div></td></tr>`
    : c.orderNo
      ? `<tr><td style="background-color:#f5f3ff;border-radius:10px;padding:14px 18px;color:#61577a;font-size:13px">订单号 &nbsp; <strong style="color:#261a48;letter-spacing:.4px">${esc(c.orderNo)}</strong></td></tr>`
      : ''
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(c.title)}</title></head>
<body style="margin:0;padding:0;background:#f2f2f7;color:#242034;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(c.preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f2f2f7"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="max-width:552px;border-radius:20px;border:1px solid #e3e2ec">
<tr><td bgcolor="#1c1734" style="border-radius:18px 18px 0 0;padding:22px 6%;color:white">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td style="font-size:21px;font-weight:bold;color:#ffffff">${esc(brand.name)}</td>
<td align="right" style="color:#e6ddff;font-size:13px;letter-spacing:1px">${esc(c.category)}</td>
</tr></table></td></tr>
<tr><td style="padding:32px 6% 26px">
<h1 style="font-size:23px;line-height:1.45;letter-spacing:-.3px;color:#211939;margin:0 0 12px">${esc(c.title)}</h1>
<p style="font-size:15px;line-height:1.8;color:#58556d;margin:0 0 22px">${esc(c.intro)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${panel}
<tr><td style="padding:22px 0 0">
<table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#6240c6" align="center" style="border-radius:9px;mso-padding-alt:13px 24px">
<a href="${esc(c.href)}" style="display:inline-block;padding:13px 24px;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;line-height:20px">${esc(c.action)} &nbsp; →</a></td></tr></table>
</td></tr></table>
<p style="font-size:13px;line-height:1.8;color:#68647c;margin:22px 0 0">${esc(c.note)}</p>
</td></tr>
<tr><td style="padding:18px 6%;border-top:1px solid #ebe9f4;font-size:12px;line-height:1.9;color:#716c84">
${c.code ? `仅在 ${host} 输入验证码。若非本人申请，请忽略本邮件。` : '你已订阅 ' + esc(brand.name) + ' 业务提醒。 &nbsp;<a href="' + esc(c.settings) + '" style="color:#5533ae;text-decoration:underline">管理或关闭通知</a>'}
</td></tr></table>
<div style="font-size:12px;color:#757189;padding:18px 0 0;letter-spacing:.4px">${esc(brand.name)} &nbsp; · &nbsp; ${host}</div>
</td></tr></table></body></html>`
}
