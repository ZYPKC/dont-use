// Only the retired headrest URL uses this build. Preserve its hosting bindings.
const fs=require('node:fs')
fs.mkdirSync('dist/server',{recursive:true})
fs.cpSync('.openai','dist/.openai',{recursive:true})
fs.writeFileSync('dist/server/index.js',`export default {
 fetch(request) {
  if (!['GET','HEAD'].includes(request.method))return new Response('This rider site has moved.',{status:410})
  return new Response(null,{status:302,headers:{Location:'https://zypkc.com/scan','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}})
 }
}`)

