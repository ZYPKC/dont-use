// Run as the driver on the dispatch PC. No credentials in arguments or logs.
const fs=require('node:fs'),path=require('node:path')
async function run(){
 const key=fs.readFileSync(path.join(process.env.LOCALAPPDATA,'ZYPKC','driverrider','credentials','Driver-access.txt'),'utf8').trim()
 const check=process.argv.includes('--check')
 const result=await fetch('https://zypkc.com/api',{method:'POST',headers:{'Content-Type':'application/json','X-Driver-Key':key},redirect:'error',body:JSON.stringify({op:check?'paymentHealth':'due'}),signal:AbortSignal.timeout(90000)})
 if(!result.ok)throw Error()
 const data=await result.json()
 if(check?!data.connected:(!Number.isInteger(data.done)||data.failed))throw Error()
}
run().catch(()=>{process.exitCode=1})
