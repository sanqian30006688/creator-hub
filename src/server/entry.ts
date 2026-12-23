// The beta listener must stay on loopback. Only the local tunnel forwards requests.
export function appEntry() {
  const origin = process.env.APP_ORIGIN ?? ''
  if (process.env.ENABLE_HTTPS_BETA !== 'true') {
    const port = /^http:\/\/(?:localhost|127\.0\.0\.1):([1-9]\d{0,4})$/.exec(origin)?.[1]
    if (!port || Number(port) > 65535) return null
    const hosts = ['localhost:' + port, '127.0.0.1:' + port]
    return { hosts, origins: hosts.map((host) => 'http://' + host), secure: false }
  }
  if (process.env.APP_MODE !== 'direct' || origin.length > 261) return null
  // A single canonical HTTPS origin, without credentials, port, path or wildcards.
  const host = /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/.exec(origin)?.[1]
  if (!host || /\.(?:localhost|local|internal|lan|invalid|onion)$/.test(host)) return null
  return { hosts: [host], origins: [origin], secure: true }
}

export function allowedHost(headers: Headers) {
  const entry = appEntry()
  const host = headers.get('host')
  if (!entry || !host || !entry.hosts.includes(host)) return false
  if (!entry.secure) return true
  const forwardedHost = headers.get('x-forwarded-host')
  return (
    headers.get('x-forwarded-proto') === 'https' && (forwardedHost === null || forwardedHost === host)
  )
}

export function secureCookie(req: { nextUrl: URL }) {
  return process.env.APP_ORIGIN?.startsWith('https://') || req.nextUrl.protocol === 'https:'
}
