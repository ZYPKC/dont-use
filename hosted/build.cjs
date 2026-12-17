const fs = require('fs')
fs.mkdirSync('dist/server', { recursive: true })
fs.cpSync('.openai', 'dist/.openai', { recursive: true })
fs.cpSync('drizzle', 'dist/drizzle', { recursive: true })
const files = {}
for (const [name, mime] of Object.entries({
  'address.js': 'application/javascript',
  'account.js': 'application/javascript',
  'checkout.js': 'application/javascript',
  'book.js': 'application/javascript',
  privacy: 'text/html; charset=utf-8',
  terms: 'text/html; charset=utf-8',
  'index.html': 'text/html; charset=utf-8',
  'style.css': 'text/css',
  'ride.js': 'application/javascript',
  'brent.png': 'image/png',
}))
  files['/' + name] = [
    mime,
    fs.readFileSync(name, mime === 'image/png' ? 'base64' : 'utf8'),
  ]
// Keep the driver page isolated from rider login, booking and session scripts.
const index = files['/index.html']
const driver = index[1].match(
  /<template id="driverCheckout">([\s\S]*?)<\/template>/,
)
const fields = index[1].match(
  /<!-- shared-card-start -->([\s\S]*?)<!-- shared-card-end -->/,
)
if (!driver || !fields) throw Error('Missing checkout template')
index[1] = index[1].replace(driver[0], '')
files['/customer-checkout'] = [
  index[0],
  `<!doctype html><html lang="en"><head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>ZYPKC checkout</title>
    <link rel="stylesheet" href="/style.css">
    <script defer src="/checkout.js"></script>
  </head><body class="driverCheckout">${driver[1].replace('<!--fields-->', fields[1])}</body></html>`,
]
fs.writeFileSync(
  'dist/server/index.js',
  'const files=' +
    JSON.stringify(files) +
    ';\n' +
    fs.readFileSync('sms.mjs', 'utf8') +
    '\n' +
    fs.readFileSync('payments.mjs', 'utf8') +
    '\n' +
    fs.readFileSync('extras.mjs', 'utf8') +
    '\n' +
    fs.readFileSync('booking.mjs', 'utf8') +
    '\n' +
    fs.readFileSync('worker.mjs', 'utf8'),
)
