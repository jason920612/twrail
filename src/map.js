import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import * as THREE from 'three'
import {distance} from './engine.js'
export const color=t=>t.kind.startsWith('區')||t.kind==='普通'?'#55ddff':t.kind==='莒光'||t.kind==='快速'?'#ffbd64':t.kind==='沙盒'?'#bb96ff':'#ff795e'
const geo=features=>({type:'FeatureCollection',features})
const feature=(type,coordinates,properties={})=>({type:'Feature',geometry:{type,coordinates},properties})
const lerp=(z,a,b)=>['interpolate',['linear'],['zoom'],z,a,18,b]
const vector=(id,type,layer,paint,filter)=>({id,type,source:'base','source-layer':layer,paint,...filter&&{filter}})
const base=[
 {id:'bg',type:'background',paint:{'background-color':'#172431'}},
 vector('wood','fill','landcover',{'fill-color':'#173536'}),
 vector('park','fill','park',{'fill-color':'#1c3c3d'}),
 vector('water','fill','water',{'fill-color':'#0a1526'}),
 vector('river','line','waterway',{'line-color':'#0a1526','line-width':lerp(8,1,6)}),
 vector('streets','line','transportation',{'line-color':'#293a4b','line-width':lerp(10,.45,5)}),
 vector('major','line','transportation',{'line-color':'#425166','line-width':lerp(10,.75,8)},['in','class','motorway','trunk','primary']),
 {...vector('buildings','fill-extrusion','building',{'fill-extrusion-color':'#354958','fill-extrusion-height':['coalesce',['get','render_height'],8],'fill-extrusion-opacity':.8}),minzoom:14},
 {...vector('place','symbol','place',{'text-color':'#9eafbf','text-halo-color':'#132130','text-halo-width':1}),layout:{'text-field':['get','name'],'text-font':['Noto Sans Regular'],'text-size':13,'text-letter-spacing':.06},filter:['in','class','city','town','suburb']}
]
export function createMap(click){
 const map=new maplibregl.Map({container:'map',center:[121.48,25.045],zoom:11.9,pitch:44,bearing:-12,maxPitch:82,maxZoom:21,attributionControl:false,canvasContextAttributes:{antialias:true},style:{version:8,glyphs:'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',sources:{base:{type:'vector',url:'https://tiles.openfreemap.org/planet'},rails:{type:'geojson',data:geo([])},stops:{type:'geojson',data:geo([])},selected:{type:'geojson',data:geo([])}},layers:[...base,
 {id:'glow',type:'line',source:'rails',paint:{'line-color':'#0d111b','line-width':lerp(9,4,14)}},
 {id:'track',type:'line',source:'rails',paint:{'line-color':'#4bdac1','line-width':lerp(9,1.4,5)}},
 {id:'chosen',type:'line',source:'selected',paint:{'line-color':'#fff7d3','line-width':4,'line-dasharray':[2,1]}},
 {id:'station',type:'circle',source:'stops',paint:{'circle-radius':lerp(8,2,7),'circle-color':'#101d26','circle-stroke-width':2,'circle-stroke-color':'#a0f9e4'}},
 {id:'names',type:'symbol',source:'stops',layout:{'text-field':['get','name'],'text-size':13,'text-font':['Noto Sans Regular'],'text-offset':[0,1.3],'text-anchor':'top'},paint:{'text-color':'#edfaff','text-halo-width':2,'text-halo-color':'#111d2a'}}
 ]}})
 map.addControl(new maplibregl.AttributionControl({compact:true,customAttribution:'<a href="https://openfreemap.org">OpenFreeMap</a> · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>'}))
 const layer=trainsLayer()
 let net,ready=false,poses=[],focus,follow='',lastLine='',currentLine
 const markers=new Map()
 function update(){
  if(!ready||!net)return
  map.getSource('rails').setData(geo(Object.values(net.edges).map(p=>feature('LineString',p))))
  map.getSource('stops').setData(geo(Object.entries(net.stops).map(([id,{p,name}])=>feature('Point',p,{id,name}))))
  layer.net=net
 }
 map.on('load',()=>{map.addLayer(layer);ready=true;update();draw()})
 map.on('click',e=>{
  const s=map.queryRenderedFeatures(e.point,{layers:['station','names']})[0]
  if(s)click('station',s.properties.id)
  else click('ground',[e.lngLat.lng,e.lngLat.lat])
 })
 function draw(){
  if(!ready)return
  const active=new Set(),z=map.getZoom(),bounds=map.getBounds()
  layer.poses=poses.filter(v=>bounds.contains(v.p))
  layer.focus=focus
  for(const v of layer.poses){
   const {t,p,bearing}=v
   if(z>=16.5&&t.id!==focus||follow==='cab'||follow==='window')continue
   active.add(t.id)
   let marker=markers.get(t.id)
   if(!marker){
    const el=document.createElement('button')
    el.className='train'
    el.innerHTML='<i></i><b></b>';el.lastChild.textContent=t.id
    el.title=t.kind+' '+t.id
    el.onclick=e=>{e.stopPropagation();click('train',t.id)}
    marker=new maplibregl.Marker({element:el,anchor:'center'}).setLngLat(p).addTo(map)
    markers.set(t.id,marker)
   }
   const el=marker.getElement()
   el.className='train'+(focus===t.id?' picked':'')+(z<10?' mini':'')+(z>16?' high':'')
   el.style.setProperty('--t',color(t))
   el.firstChild.style.transform='rotate('+(bearing-map.getBearing())+'deg)'
   marker.setLngLat(p)
  }
  for(const [k,m] of markers)if(!active.has(k)){m.remove();markers.delete(k)}
  if(z>=14)map.triggerRepaint()
 }
 map.on('moveend',draw)
 map.on('dragstart',()=>{follow=''})
 return {map,setNet(n){net=n;update()},show(list,id,mode){
  poses=list;focus=id
  const v=poses.find(v=>v.t.id===focus)
  if(mode!==undefined)follow=mode
  const line=v?.a+'-'+v?.b
  if(ready&&lastLine!==line){
   lastLine=line;map.getSource('selected').setData(geo(v?[feature('LineString',v.path.points)]:[]))
  }
  if(v&&follow){
   const cab=follow==='cab'||follow==='window'
   map.jumpTo({center:cab?v.sample(50):v.p,pitch:cab?81:64,zoom:cab?20:17.8,bearing:v.bearing+(follow==='window'?85:follow==='cab'?0:32)})
  }
  draw()
 },view(mode){
  for(const item of base.slice(1))map.setLayoutProperty(item.id,'visibility',mode==='rail'?'none':'visible')
  map.easeTo({pitch:mode==='3d'?55:0,bearing:0})
 },fly(p,zoom=13,pitch=48){follow='';map.flyTo({center:p,zoom,pitch,duration:1000,offset:innerWidth>800?[170,0]:[0,-100]})},stop(){follow=''}}
}
function trainsLayer(){
 const scene=new THREE.Scene(),cam=new THREE.Camera()
 const cube=new THREE.BoxGeometry(),material=new THREE.MeshLambertMaterial()
 const mesh=new THREE.InstancedMesh(cube,material,28000)
 mesh.frustumCulled=false
 const sun=new THREE.DirectionalLight(0xffffff,2.3);sun.position.set(-1,-2,5)
 scene.add(mesh,new THREE.AmbientLight(0xeaffff,1.7),sun)
 let renderer,map
 const dummy=new THREE.Object3D(),tint=new THREE.Color()
 return {id:'rolling-stock',type:'custom',renderingMode:'3d',poses:[],
 onAdd(m,gl){map=m;renderer=new THREE.WebGLRenderer({canvas:m.getCanvas(),context:gl});renderer.autoClear=false},
 render(gl,args){
  if(map.getZoom()<14||!this.net)return
  const origin=maplibregl.MercatorCoordinate.fromLngLat(map.getCenter())
  const scale=origin.meterInMercatorCoordinateUnits()
  const xy=p=>{const q=maplibregl.MercatorCoordinate.fromLngLat(p);return [(q.x-origin.x)/scale,(origin.y-q.y)/scale]}
  cam.projectionMatrix.fromArray(args.defaultProjectionData.mainMatrix).multiply(new THREE.Matrix4().makeTranslation(origin.x,origin.y,0).scale(new THREE.Vector3(scale,-scale,scale)))
  let n=0
  function box(x,y,z,l,w,h,angle,c){
   if(n>=28000)return
   dummy.position.set(x,y,z);dummy.scale.set(l,w,h);dummy.rotation.z=angle;dummy.updateMatrix()
   mesh.setMatrixAt(n,dummy.matrix);mesh.setColorAt(n++,tint.set(c))
  }
  const radius=map.getZoom()<16?3500:1300
  for(const path of Object.values(this.net.edges)){
   if(distance(path[0],map.getCenter().toArray())>35000)continue
   for(let i=1;i<path.length;i++){
    const [x,y]=xy(path[i])
    if(Math.abs(x)>radius||Math.abs(y)>radius)continue
    const [u,v]=xy(path[i-1]),l=Math.hypot(x-u,y-v),r=Math.atan2(y-v,x-u)
    box((x+u)/2,(y+v)/2,.16,l+.25,4,.32,r,0x48505b)
    for(const off of [-.65,.65])box((x+u)/2-off*Math.sin(r),(y+v)/2+off*Math.cos(r),.4,l,.14,.18,r,0xb4c3cb)
    if(i===1&&l>0)box(x-6*Math.sin(r),y+6*Math.cos(r),.65,90,6,1.3,r,0x98aaba)
   }
  }
  for(const v of this.poses){
   const {t,sample}=v
   for(let j=0;j<Math.min(20,t.cars||8);j++){
    const [x,y]=xy(sample(-j*20-1)),[u,w]=xy(sample(-j*20-20))
    const r=Math.atan2(y-w,x-u),c=Math.cos(r),s=Math.sin(r)
    if(Math.hypot(y-w,x-u)<1)continue
    function car(dx,dy,z,l,b,h,col){box((x+u)/2+dx*c-dy*s,(y+w)/2+dx*s+dy*c,z,l,b,h,r,col)}
    car(0,0,2.63,19,2.95,3.12,0xe2e8ec)
    car(0,0,2.18,19.04,3,.38,color(t))
    car(0,0,4.28,18.5,2.75,.19,0xb8c6ce)
    for(const dx of [-6,6]){car(dx,0,4.5,3,1.8,.3,0x738596);car(dx,0,.85,3,2.5,.75,0x202735)}
    for(let dx=-8;dx<=8;dx+=2)car(dx,0,3.08,1.5,3.01,1,0x152d44)
    if(!j){car(9.55,0,3.1,.22,2.8,1.6,0x163347);for(const y of [-1,1])car(9.7,y,1.95,.3,.45,.32,0xffffb3)}
   }
  }
  mesh.count=n;mesh.instanceMatrix.needsUpdate=true;if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true
  renderer.resetState();renderer.render(scene,cam)
 }}
}
