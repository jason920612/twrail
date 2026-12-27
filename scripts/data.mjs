import fs from 'node:fs'
import {fresh,observe} from '../src/model.js'
fs.mkdirSync('local',{recursive:true})
const rail=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const network=JSON.parse(fs.readFileSync('public/network.json'))
const read=(p,d)=>fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):d
const save=(p,v)=>{fs.writeFileSync(p+'.tmp',JSON.stringify(v));fs.renameSync(p+'.tmp',p)}
const model=read('local/model.json',fresh())
const date=(ms,h=8)=>new Date(ms+h*36e5).toISOString().slice(0,10).replaceAll('-','')
const ods='https://ods.railway.gov.tw'
async function get(url,opts){
 const res=await fetch(url,{signal:AbortSignal.timeout(15000),...opts})
 if(!res.ok)throw Error('HTTP '+res.status)
 return res
}
const seconds=s=>s.split(':').reduce((n,c)=>n*60+Number(c),0)
export async function schedule(day){
 const path='local/'+day+'.json'
 if(fs.existsSync(path))return read(path,[])
 const html=await(await get(ods+'/tra-ods-web/ods/download/dataResource/railway_schedule/JSON/list')).text()
 const link=[...html.matchAll(/href="(\/tra-ods-web\/ods\/download\/dataResource\/exceptionDataResource\/\w+)">([0-9]+).json/g)].find(m=>m[2]===day)
 if(!link)throw Error('無此日班表')
 const {TrainInfos}=await(await get(ods+link[1])).json()
 const trains=TrainInfos.map(t=>{
  let last=0,offset=0
  const calls=t.TimeInfos.filter(x=>network.stops[x.Station]).map(x=>{
   let a=seconds(x.ARRTime)+offset
   if(a<last-43200){offset+=86400;a+=86400}
   let b=seconds(x.DEPTime)+offset
   if(b<a-43200){offset+=86400;b+=86400}
   last=b
   return [x.Station,a,Math.max(a,b)]
  })
  return {id:t.Train,kind:({'1131':'區間','1132':'區間快','1130':'區間','1107':'普悠瑪','110K':'新自強','110G':'新自強','110A':'太魯閣','1110':'莒光'})[t.CarClass]||'自強',coast:t.Line==='2',calls}
 }).filter(t=>t.calls.length>1)
 if(!trains.length)throw Error('空班表')
 save(path,trains);return trains
}
let token,expire=0
async function tdx(){
 const {TDX_CLIENT_ID,TDX_CLIENT_SECRET}=process.env
 if(!TDX_CLIENT_ID||!TDX_CLIENT_SECRET)throw Error('未設定 TDX')
 if(Date.now()>expire){
 const credentials=await(await get('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token',{method:'POST',body:new URLSearchParams({grant_type:'client_credentials',client_id:TDX_CLIENT_ID,client_secret:TDX_CLIENT_SECRET})})).json()
 token=credentials.access_token;expire=Date.now()+(credentials.expires_in-60)*1000
 }
 const data=await(await get('https://tdx.transportdata.tw/api/basic/v3/Rail/TRA/TrainLiveBoard?$format=JSON',{headers:{Authorization:'Bearer '+token}})).json()
 return {at:Date.parse(data.UpdateTime),rows:data.TrainLiveBoards.map(t=>({id:t.TrainNo,kind:'TRA',station:t.StationID,delay:t.DelayTime||0}))}
}
async function japan(){
 const {update,trains}=await(await get('https://www.train-guide.westjr.co.jp/api/v3/kyoto.json')).json()
 const ids=network.lines['JR 京都線']
 return {at:Date.parse(update),rows:trains.map(t=>{
  const [a,b]=t.pos.split('_')
  return {id:t.no,station:b==='####'?a:null,a,b,dir:t.direction?1:-1,kind:t.displayType.includes('快速')?'快速':'普通',delay:t.delayMinutes,cars:t.numberOfCars,dest:t.dest.text}
 }).filter(t=>ids.includes(t.a)&&(t.station||ids.includes(t.b)))}
}
const latest={},busy={}
async function update(region){
 if(busy[region])return busy[region]
 busy[region]=(async()=>{
 try{
  const snap=await(region==='jp'?japan():tdx())
  if(!snap.at||Math.abs(Date.now()-snap.at)>300000)throw Error('來源已過期')
  if(latest[region]?.at>=snap.at)return
  observe(model,snap.rows,snap.at,rail)
  save('local/model.json',model)
  fs.appendFileSync('local/'+region+date(snap.at,region==='jp'?9:8)+'.jsonl',JSON.stringify(snap)+'\n')
  latest[region]=snap
 }catch(e){latest[region]={...latest[region],issue:e.message}}
 })()
 await busy[region];busy[region]=null
}
export function setup(server){
 const poll=()=>{for(const r of ['tw','jp'])update(r)}
 poll()
 const timer=setInterval(poll,60000);timer.unref()
 server.httpServer?.once('close',()=>clearInterval(timer))
 server.middlewares.use('/api/rail',async(req,res)=>{
  res.setHeader('Content-Type','application/json')
  res.setHeader('Cache-Control','no-store')
  const params=new URL(req.url,'http://localhost').searchParams
  const jp=params.get('region')==='jp',r=jp?'jp':'tw',h=jp?9:8
  const when=Number(params.get('at'))||Date.now()
  try{
   if(Math.abs(when-Date.now())>365*86400000)throw Error('日期超出範圍')
   const day=date(when,h)
   let snap
   if(when<Date.now()-90000){
    const p='local/'+r+day+'.jsonl'
    if(fs.existsSync(p))snap=fs.readFileSync(p,'utf8').trim().split('\n').reverse().map(x=>JSON.parse(x)).find(s=>s.at<=when&&when-s.at<300000)
   }else{await busy[r];snap=latest[r]}
   if(snap?.at && Date.now()-snap.at>300000 && when>=Date.now()-90000)snap={issue:'來源已過期'}
   const result={day,snap,model:{...model,last:undefined},trains:[]}
   if(!jp){
    const [today,yesterday]=await Promise.all([schedule(day),schedule(date(when-86400000)).catch(()=>[])])
    result.trains=[...today,...yesterday.filter(t=>t.calls.at(-1)[1]>=86400).map(t=>({...t,id:t.id+'⁻',calls:t.calls.map(([s,a,d])=>[s,a-86400,d-86400])}))]
   }
   res.end(JSON.stringify(result))
  }catch(e){res.statusCode=503;res.end(JSON.stringify({issue:e.message}))}
 })
}
