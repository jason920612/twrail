// Online per-section travel time estimator. Only consecutive observed station calls qualify.
export function observe(model,rows,at,rail) {
 for(const {id,station,kind} of rows){
  if(!station)continue
  const prev=model.last[id]
  if(prev && at<=prev.at)continue
  model.last[id]={station,at,kind}
  if(!prev||prev.station===station||prev.kind!==kind)continue
  const sec=Math.round((at-prev.at)/1000)
  if(sec<25||sec>1800)continue
  const key=kind+':'+prev.station+'-'+station
  const m=model.sections[key]??={value:sec,n:0,errors:[],history:[]}
  if(m.n){
   const err=rail.error(sec,m.value)
   m.errors.push(err);m.errors=m.errors.slice(-40)
   model.mae+=(err-model.mae)/++model.tests
  }
  // Score the previous candidate on a *new* observation before replacing production.
  if(m.pending!=null && rail.error(sec,m.pending)<rail.error(sec,m.value)){
   m.history=[m.value,...m.history].slice(0,10)
   m.value=m.pending;model.version++
  }
  m.pending=rail.learn(m.value,sec,Math.min(12,m.n+1))
  m.n++;model.samples++
 }
 for(const [id,p] of Object.entries(model.last))if(at-p.at>1800000)delete model.last[id]
 return model
}
export const fresh=()=>({last:{},sections:{},version:1,mae:0,tests:0,samples:0})
