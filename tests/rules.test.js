const test = require('node:test'),
  assert = require('node:assert/strict')
const {
  fare,
  wait,
  stop,
  cancelFee,
  noShow,
  minute,
  hour,
  parse,
  day,
  key,
  due,
  validateTime,
} = require('../rules')
test('whole-mile tier, no minimum, including price drop', () => {
  for (const [dist, cents] of [
    [0.1, 175],
    [10, 1750],
    [10.01, 1793],
    [15, 2445],
    [16, 2368],
    [21, 2940],
    [31, 4185],
    [41, 4920],
    [50, 6000],
    [50.01, 5355],
  ])
    assert.equal(fare(dist), cents)
})
test('wait and stop boundaries', () => {
  assert.equal(wait(5 * minute), 0)
  assert.equal(wait(5 * minute + 1), 100)
  assert.equal(wait(30 * minute), 1000)
  assert.equal(stop(5 * minute + 1), 50)
  assert.equal(stop(6 * minute + 1), 100)
})
test('cancellation and driver lateness boundaries', () => {
  const r = { base: 4000, time: 30 * hour }
  assert.equal(cancelFee(r, 6 * hour), 0)
  assert.equal(cancelFee(r, 6 * hour + 1), 4000)
  r.arrived = r.time + 5 * minute
  assert.equal(noShow(r), 5000)
  r.arrived++
  assert.equal(noShow(r), 4000)
  assert.equal(cancelFee(r, r.arrived), 0)
})
test('local midnight, daylight time and same day exceptions', () => {
  const r = {
    time: parse('2027-03-14T09:00'),
    method: 'card',
    status: 'approved',
  }
  assert.equal(due(r, parse('2027-03-13T23:59')), false)
  assert.equal(due(r, parse('2027-03-14T00:00')), true)
  r.atStart = true
  assert.equal(due(r, r.time), false)
  assert.equal(day(parse('2027-03-14T23:59')), '2027-03-14')
})
test('customer address pair and booking limits', () => {
  assert.equal(key(' A ', 'B'), key('b', 'a'))
  assert.throws(() => validateTime(19 * minute, 0, false))
  validateTime(20 * minute, 0, false)
})
