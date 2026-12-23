import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5'

export function publicAddress(address: string) {
  if (!isIP(address)) return false
  const ip = ipaddr.parse(address)
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3))
}
export function validateUrl(url: URL) {
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
    /(?:^|\.)(localhost|local|internal|lan|home|invalid|test|onion)$/i.test(url.hostname) ||
    url.href.length > 2048
  )
    throw Error('不支持的产品地址')
}
const excluded = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'nav',
  'footer',
  'iframe',
  'svg',
  'form',
])
const blocks = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'div',
  'br',
  'section',
  'article',
  'main',
])
function hidden(node: Html.Element) {
  return (
    excluded.has(node.tagName) ||
    node.attrs.some(
      ({ name, value }) =>
        name === 'hidden' ||
        (name === 'aria-hidden' && value.trim().toLowerCase() === 'true') ||
        (name === 'style' && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(value)),
    )
  )
}
export function extractText(html: string) {
  const title: string[] = [],
    main: string[] = [],
    body: string[] = []
  let hasMain = false
  // Explicit stack keeps the traversal independent of the depth of the HTML tree.
  type Entry = { node: Html.Node; target?: string[] } | { space: string[] }
  const stack: Entry[] = [{ node: parse(html) }]
  while (stack.length) {
    const entry = stack.pop()!
    if ('space' in entry) {
      entry.space.push(' ')
      continue
    }
    const { node } = entry
    let target = entry.target
    if ('value' in node) {
      target?.push(node.value)
      continue
    }
    if (!('childNodes' in node)) continue
    if ('tagName' in node) {
      if (hidden(node)) continue
      if (node.tagName === 'title') target = title
      if (node.tagName === 'body') target = body
      if (node.tagName === 'main') {
        target = main
        hasMain = true
      }
      if (target && blocks.has(node.tagName)) {
        target.push(' ')
        stack.push({ space: target })
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--)
      stack.push({ node: node.childNodes[i], target })
  }
  const result = (title.join('') + ' ' + (hasMain ? main : body).join(''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000)
  if (result.length < 20) throw Error('正文不足')
  return result
}
type Page = { redirect: string } | { html: string }
async function read(url: URL, ip: string, signal: AbortSignal): Promise<Page> {
  return new Promise((resolve, reject) => {
    // Connect to the validated IP. The original name is used for certificate checks, SNI and Host.
    const req = request(
      {
        hostname: ip,
        port: 443,
        path: url.pathname + url.search,
        servername: url.hostname,
        headers: {
          host: url.hostname,
          accept: 'text/html',
          'accept-encoding': 'identity',
          'user-agent': 'creator-hub product reader/1.0',
        },
        method: 'GET',
        agent: false,
        signal,
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode || 0) && res.headers.location) {
          res.destroy()
          return resolve({ redirect: res.headers.location })
        }
        const type = res.headers['content-type'] || ''
        if (
          res.statusCode !== 200 ||
          !/^text\/html(?:;|$)/i.test(type) ||
          !['identity', ''].includes(res.headers['content-encoding'] || '')
        ) {
          res.destroy()
          return reject(Error('仅接收 HTML'))
        }
        let size = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 1048576) {
            res.destroy()
            reject(Error('页面过大'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', reject)
        res.on('aborted', () => reject(Error('中断')))
      },
    )
    req.on('error', reject)
    req.end()
  })
}
export async function readProduct(
  url: string,
  resolveHost = async (host: string) => (await lookup(host, { all: true })).map((r) => r.address),
  get = read,
) {
  const signal = AbortSignal.timeout(5000)
  const timeout = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(Error('读取超时')), { once: true }),
  )
  let current = new URL(url)
  for (let i = 0; i < 3; i++) {
    validateUrl(current)
    const ips = await Promise.race([resolveHost(current.hostname), timeout])
    if (!ips.length || !ips.every(publicAddress)) throw Error('无法读取非公开地址')
    const response = await Promise.race([get(current, ips[0], signal), timeout])
    if ('html' in response) return extractText(response.html)
    current = new URL(response.redirect, current)
  }
  throw Error('跳转过多')
}
