// Run with Node and osm-pbf-parser, passing Geofabrik .osm.pbf files.
// Kansas City metro extract © OpenStreetMap contributors, ODbL 1.0.
const fs = require('node:fs')
const parser = require('osm-pbf-parser')
const cells=new Map(), seen=new Set()
let segments=0,known=0
function segment(a,b,limit){
 const x1=Math.round(a[0]*1e6), y1=Math.round(a[1]*1e6)
 const x2=Math.round(b[0]*1e6), y2=Math.round(b[1]*1e6)
 if(x1===x2 && y1===y2)return
 segments++
 if(limit) known++
 const data=Buffer.alloc(17)
 ;[x1,y1,x2,y2].forEach((v,i)=>data.writeInt32LE(v,i*4))
 data[16]=limit
 for(let x=Math.floor((Math.min(x1,x2)-300)/2500); x<=Math.floor((Math.max(x1,x2)+300)/2500); x++){
  for(let y=Math.floor((Math.min(y1,y2)-300)/2500); y<=Math.floor((Math.max(y1,y2)+300)/2500); y++){
   const id=x*100000+y
   if(!cells.has(id))cells.set(id,[])
   cells.get(id).push(data)
  }
 }
}
async function read(file){
 const nodes=new Map()
 const stream=fs.createReadStream(file).pipe(parser())
 await new Promise((resolve,reject)=>{
 stream.on('error',reject).on('end',resolve).on('data',items=>{
  for(const t of items){
   if(t.type==='node'){
    if(t.lat>=38.52&&t.lat<=39.65&&t.lon>=-95.34&&t.lon<=-93.82)nodes.set(t.id,[t.lat,t.lon])
    continue
   }
   if(t.type!=='way'||seen.has(t.id)||!t.refs.some(x=>nodes.has(x)))continue
   const v=t.tags
   if(!/^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road|track)(_link)?$/.test(v.highway))continue
   seen.add(t.id)
   const m=/^([1-9]\d?) mph$/.exec(v.maxspeed)
   const limit=m&&+m[1]<=85&&!Object.keys(v).some(k=>/^maxspeed:(conditional|variable|forward|backward|lanes|school)/.test(k))?+m[1]:0
   let a
   for(const ref of t.refs){
    const b=nodes.get(ref)
    if(a&&b)segment(a,b,limit)
    a=b
   }
  }
 })
 })
 console.log(file,nodes.size,segments,known)
}
;(async()=>{
 for(const file of process.argv.slice(2))await read(file)
 if(known<10000)throw Error('Incomplete data')
 for(const [key,rows] of cells)if(!rows.some(row=>row[16]))cells.delete(key)
 const index=Buffer.alloc(4+cells.size*12)
 index.writeUInt32LE(cells.size)
 const parts=[index]
 let i=4,offset=index.length
 for(const [key,rows] of [...cells].sort((a,b)=>a[0]-b[0])){
  index.writeInt32LE(key,i)
  index.writeUInt32LE(offset,i+4)
  index.writeUInt32LE(rows.length,i+8)
  parts.push(Buffer.concat(rows))
  offset+=17*rows.length
  i+=12
 }
 fs.writeFileSync('ios/KCSpeed.bin',Buffer.concat(parts))
})()
