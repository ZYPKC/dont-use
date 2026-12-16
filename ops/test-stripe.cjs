// Run locally with a sandbox key file only. No production DB or ride data.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const key = fs
  .readFileSync(process.argv[2], 'utf8')
  .match(/\bsk_test_[a-zA-Z0-9]+/)?.[0]
if (!key || !key.startsWith('sk_test_'))
  throw Error('Expected a Stripe sandbox secret')
const src = fs.readFileSync('hosted/payments.mjs', 'utf8')
assert(src.includes('result.livemode === true'))
const env = { STRIPE_SECRET: key }
async function sandbox(url, init) {
  assert(
    new URL(url).origin === 'https://api.stripe.com' &&
      init.headers.Authorization === 'Bearer ' + key,
  )
  const response = await fetch(url, init)
  const r = await response.clone().json()
  console.log(
    init.method || 'GET',
    new URL(url).pathname.split('/')[2],
    response.status,
    r.status || r.error?.code || r.error?.type || 'ok',
    r.error?.param || '',
  )
  if (response.ok)
    assert(
      r.livemode === false ||
        (r.object === 'refund' && r.livemode === undefined),
    )
  return response
}
const api = Function(
  'fetch',
  'guard',
  src.replace('result.livemode === true', 'result.livemode === false') +
    '\nreturn {stripe, checkout, confirmSetup, collect, refundCard, refundRide}',
)(sandbox, (ok, msg) => {
  if (!ok) throw Error(msg)
})
async function run(decline) {
  const t = {
    id: crypto.randomUUID(),
    name: 'ZYPKC sandbox',
    phone: '8165550100',
    email: 'sandbox@example.com',
    consent: true,
    fare: 1750,
    tip: 250,
  }
  const save = async () => {}
  await api.checkout(env, t)
  await api.stripe(
    env,
    'setup_intents/' + t.billing.setup + '/confirm',
    { payment_method: decline ? 'pm_card_chargeCustomerFail' : 'pm_card_visa' },
    t.id + '-verify',
  )
  await api.confirmSetup(env, t)
  if (decline) {
    await assert.rejects(api.collect(env, t, save), /Payment failed/)
    assert(!t.paid)
    console.log('Decline passed')
    return
  }
  await api.collect(env, t, save)
  await api.collect(env, t, save)
  const pi = await api.stripe(env, 'payment_intents/' + t.billing.intent)
  assert(
    pi.status === 'succeeded' &&
      pi.amount_received === 2000 &&
      pi.capture_method === 'manual',
  )
  await api.refundCard(env, t, 375, 0, save)
  await assert.rejects(api.refundCard(env, t, 375, 0, save))
  await api.refundRide(env, t, true, save)
  const charge = await api.stripe(env, 'charges/' + pi.latest_charge)
  assert(
    charge.amount_refunded === 2000 &&
      charge.refunded &&
      t.refunds.length === 2,
  )
  console.log(
    'Capture $20.00, partial $3.75, remaining $16.25 and retry checks passed',
  )
}
async function verifySandbox() {
  const response = await fetch('https://api.stripe.com/v1/account', {
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
  })
  if (!response.ok) throw Error('Stripe could not verify the sandbox key.')
  const account = await response.json()
  if (account.settings?.dashboard?.display_name?.trim().toLowerCase() !== 'zypkc sb test')
    throw Error('Wrong sandbox. No payment tests started.')
  console.log('Verified zypkc sb test')
}
verifySandbox()
  .then(() => run(false))
  .then(() => run(true))
  .catch((e) => {
    console.error(
      e.name,
      e.message.slice(0, 120).replace(/[a-zA-Z0-9_]{20,}/g, '[hidden]'),
    )
    process.exitCode = 1
  })
