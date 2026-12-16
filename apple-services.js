const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

function createAppleServices(env = process.env, request = fetch) {
  const team = env.APPLE_TEAM_ID || '7GV3WPH5JN'
  const kid = env.APPLE_KEY_ID || '7B8C4SKP98'
  const root =
    env.LOCALAPPDATA &&
    path.join(env.LOCALAPPDATA, 'ZYPKC', 'driverrider', 'credentials')
  const file =
    env.APPLE_KEY_PATH || (root && path.join(root, 'AuthKey_' + kid + '.p8'))
  const auto =
    env.APPLE_SERVICES === 'on' ||
    !env.TEST_DATA ||
    env.TEST_DATA === 'data' ||
    env.TEST_DATA === 'data/wifi'
  const enabled = env.APPLE_SERVICES !== 'off' && auto
  const key =
    enabled && file && (env.APPLE_KEY_PATH || fs.existsSync(file))
      ? crypto.createPrivateKey(fs.readFileSync(file))
      : null
  if (
    key &&
    (key.asymmetricKeyDetails.namedCurve !== 'prime256v1' ||
      ![team, kid].every((x) => /^[A-Z0-9]{10}$/.test(x)))
  )
    throw Error('Check Apple signing settings')
  const encode = (x) => Buffer.from(JSON.stringify(x)).toString('base64url')
  function sign(service) {
    if (!key) throw Error('Apple service key unavailable')
    const iat = Math.floor(Date.now() / 1000) - 5
    const claims = { iss: team, iat }
    if (service !== 'push') claims.exp = iat + 1200
    const body = encode({ alg: 'ES256', kid }) + '.' + encode(claims)
    return (
      body +
      '.' +
      crypto
        .sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' })
        .toString('base64url')
    )
  }
  let cached,
    refreshAt = 0
  async function mapsToken() {
    if (env.MAPS_ACCESS_TOKEN) return env.MAPS_ACCESS_TOKEN
    if (cached && Date.now() < refreshAt) return cached
    const response = await request('https://maps-api.apple.com/v1/token', {
      headers: { Authorization: 'Bearer ' + sign('maps') },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok)
      throw Error('Apple Maps authorization failed (' + response.status + ')')
    const { accessToken, expiresInSeconds } = await response.json()
    if (!accessToken || !(expiresInSeconds > 0))
      throw Error('Invalid Apple Maps response')
    cached = accessToken
    refreshAt = Date.now() + Math.max(0, expiresInSeconds - 90) * 1000
    return cached
  }
  return {
    music: !!(env.MUSIC_TOKEN || key),
    maps: !!(env.MAPS_ACCESS_TOKEN || key),
    musicToken: () => env.MUSIC_TOKEN || sign('music'),
    mapsToken,
    pushToken: () => sign('push'),
  }
}
module.exports = { createAppleServices }
