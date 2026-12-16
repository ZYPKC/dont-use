const { chromium } = require('playwright-core'),
  { spawn } = require('child_process')
const server = spawn(process.execPath, ['server.js'], {
  env: {
    ...process.env,
    PORT: 4367,
    TEST_DATA: require('path').join(
      require('os').tmpdir(),
      'zy-browser-' + Date.now(),
    ),
    DRIVER_PIN: '12345678',
  },
  stdio: 'inherit',
})
;(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } }),
      d = await browser.newPage({ viewport: { width: 1120, height: 830 } })
    for (const t of [p, d]) {
      t.setDefaultTimeout(3500)
      t.on('pageerror', (e) => console.log(e.message))
      t.on('console', (e) => {
        if (e.type() === 'error') console.log(e.text())
      })
    }
    const button = (t, s) =>
        t.getByRole('button', { name: s, exact: true }).first().click(),
      field = (t, s, v) => t.locator('[name="' + s + '"]').fill(v)
    await p.goto('http://127.0.0.1:4367')
    await d.goto('http://127.0.0.1:4367/#driver')
    await field(d, 'pin', '12345678')
    await button(d, 'Open driver app')
    await button(d, 'Start service')
    await p.screenshot({ path: '.tools/rider.png' })
    await d.screenshot({ path: '.tools/driver.png' })
    await button(p, 'In the car? Join')
    await button(p, 'Search songs')
    await button(p, 'Play')
    await p.getByRole('button', { name: 'Pause' }).waitFor()
    await button(p, 'Pause')
    await button(d, 'End ride')
    await button(p, 'Home')
    await button(p, 'Log in or create an account')
    await p.locator('dialog [data-act=register]').click()
    for (const [k, v] of Object.entries({
      name: 'Demo Rider',
      phone: '5551234567',
      email: 'demo@example.org',
      password: 'password',
    }))
      await field(p, k, v)
    await button(p, 'Verify phone and email')
    await p.locator('[name=code]').waitFor()
    const codes = await p.locator('#panel b').allTextContents()
    await field(p, 'code', codes[0])
    await field(p, 'emailCode', codes[1])
    await button(p, 'Verify')
    await button(p, 'Account')
    await button(p, 'Add approved card')
    await p.getByText(/Default/).waitFor()
    await button(p, 'Rides')
    await button(p, 'New ride')
    await field(p, 'from', 'A')
    await field(p, 'to', 'B')
    await field(
      p,
      'first',
      new Date(Date.now() + 86400000).toISOString().slice(0, 16),
    )
    await button(p, 'Get estimate')
    await p.locator('[name=agree]').check()
    await button(p, 'Request ride')
    await button(p, 'Ride details')
    await button(d, 'Ride details')
    await button(d, 'Approve')
    await button(d, 'Approve')
    await button(d, 'Ride details')
    await button(d, 'Head to pickup')
    await button(d, 'Arrived')
    await button(d, 'Start ride')
    await d.locator('dialog [data-act=finish]').click()
    await button(d, 'End ride & settle')
    await d.getByText('No rides here yet.').waitFor()
    console.log('Passed driver and mobile rider lifecycle')
  } finally {
    await browser.close()
  }
})()
  .catch((e) => {
    console.log(e)
    process.exitCode = 1
  })
  .finally(() => server.kill())
