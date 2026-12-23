import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { defaultTreeAdapter, parse, serialize } from 'parse5'

const site = new URL('../cloudflare/public/site/', import.meta.url)
const read = (name: string) => readFileSync(new URL(name, site), 'utf8')
// The canonical link states the public address. Everything else has to agree with it.
const home = /rel="canonical" href="(https:\/\/[^"/]+\/)"/.exec(read('index.html'))![1]

test('the sitemap lists only the public homepage and errors opt out of indexing', () => {
  assert.ok(read('robots.txt').includes('Sitemap: ' + home + 'sitemap.xml'))
  assert.deepEqual(read('sitemap.xml').match(/<loc>.*?<\/loc>/g), ['<loc>' + home + '</loc>'])
  assert.match(read('404.html'), /name="robots" content="noindex"/)
})

test('the static HTML head supplies a consistent preview without client JavaScript', () => {
  const html = parse(read('index.html')).childNodes.find(defaultTreeAdapter.isElementNode)!
  const head = html.childNodes
    .filter(defaultTreeAdapter.isElementNode)
    .find((el) => el.tagName === 'head')!
  const tags = head.childNodes.filter(defaultTreeAdapter.isElementNode)
  const attrs = tags.map((el) => Object.fromEntries(el.attrs.map(({ name, value }) => [name, value])))
  const meta = (name: string) => {
    const matches = attrs.filter((a) => a.name === name || a.property === name)
    assert.equal(matches.length, 1, name)
    assert.ok(matches[0].content, name)
    return matches[0].content
  }
  assert.equal(attrs.find((a) => a.rel === 'canonical')?.href, home)
  assert.ok(meta('description'))
  assert.doesNotMatch(meta('robots'), /noindex/i)
  assert.equal(meta('og:url'), home)
  assert.equal(meta('twitter:card'), 'summary_large_image')
  for (const field of ['title', 'description', 'image', 'image:alt']) {
    assert.equal(meta('og:' + field), meta('twitter:' + field))
  }
  const image = new URL(meta('og:image'))
  assert.equal(image.origin, new URL(home).origin)
  const bytes = readFileSync(new URL(image.pathname.slice(1), site))
  assert.equal(bytes.readUInt16BE(), 0xffd8)
  assert.equal(meta('og:image:type'), 'image/jpeg')
  const schema = JSON.parse(serialize(tags[attrs.findIndex((a) => a.type === 'application/ld+json')]))
  assert.equal(schema['@type'], 'WebSite')
  assert.equal(schema.url, home)
  assert.equal(schema.image, image.href)
  assert.equal(schema.name, meta('og:site_name'))
})

test('the public example follows creator-first pricing and separates managed orders', () => {
  const page = read('index.html').replace(/\s+/g, ' ')
  assert.match(page, /期望到手金额/)
  assert.match(page, /20%.*¥19.*\$3.*¥300.*¥60.*¥360/)
  assert.match(page, /正式托管项目单独报价/)
  assert.doesNotMatch(page, /模拟下单|模拟体验/)
  assert.match(page, /提交合作需求不会扣款/)
})

test('creator requirements are disclosed separately from brand registration', () => {
  const page = read('index.html').replace(/\s+/g, ' ')
  assert.match(page, /至少 500 位 X 粉丝.*满 90 天.*近 30 天内.*原创作品/)
  assert.match(page, /品牌注册和投放没有粉丝数要求/)
})
