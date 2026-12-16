const { DateTime } = require('luxon')
const zone = 'America/Chicago',
  local = (t) => DateTime.fromMillis(t, { zone })
const parse = (s) => DateTime.fromISO(s, { zone }).toMillis()
const day = (t) => local(t).toISODate()
const midnight = (t) => local(t).startOf('day').toMillis()
const minute = 60000,
  hour = 60 * minute
function check(ok, msg = 'Invalid request') {
  if (!ok) throw new Error(msg)
}
const defaults = [175, 163, 148, 140, 135, 120, 105]
function fare(distance, rates = defaults) {
  const miles = Math.ceil(distance)
  check(miles > 0 && miles < 10000, 'Check route distance')
  return (
    miles *
    rates[
      [10, 15, 20, 30, 40, 50, Infinity].findIndex((limit) => miles <= limit)
    ]
  )
}
const minutes = (ms) => Math.max(0, Math.ceil(ms / minute - 5))
const wait = (ms) => 100 * Math.min(10, minutes(ms))
const stop = (ms) => 50 * minutes(ms)
const late = (r) => !!r.arrived && r.arrived > r.time + 5 * minute
const cancelFee = (r, t) => (late(r) || r.time - t >= 24 * hour ? 0 : r.base)
const noShow = (r) => r.base + (late(r) ? 0 : 1000)
const active = (r) =>
  ['approved', 'enroute', 'arrived', 'riding'].includes(r.status)
const live = (r) =>
  ['pending', 'approved', 'enroute', 'arrived', 'riding'].includes(r.status)
const key = (a, b) =>
  JSON.stringify(
    [a, b].map((s) => s.trim().toLowerCase().replace(/\s+/g, ' ')).sort(),
  )
function validateTime(time, now, driver) {
  check(
    Number.isFinite(time) &&
      time >= now + (driver ? -minute : 20 * minute) &&
      time <= local(now).plus({ days: 600 }).toMillis(),
    'Choose a pickup within the booking window',
  )
}
function due(r, now) {
  return (
    r.status === 'approved' &&
    !r.atStart &&
    !r.failed &&
    !r.paid &&
    r.method === 'card' &&
    now >= midnight(r.time)
  )
}
module.exports = {
  local,
  parse,
  day,
  midnight,
  minute,
  hour,
  check,
  defaults,
  fare,
  wait,
  stop,
  late,
  cancelFee,
  noShow,
  active,
  live,
  key,
  validateTime,
  due,
}
