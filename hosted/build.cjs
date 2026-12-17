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
