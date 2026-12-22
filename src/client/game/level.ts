/** Builds the visible level: surfaces, props, lights, sky. Collision lives in shared/physics. */
import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {COVER_HALF,COVER_HEIGHT,TILE,WALL_HEIGHT,atCell,type GameMap} from '../../shared/maps';
import {worldOf} from '../../shared/physics';
import {bakeLighting,type Baked,type Face,type Lamp,type Skylight,type LightSetup} from './lightbake';
import {levelSurfaces} from './textures';
import {lit,probed,type Shared} from './materials';

export type Level={group:THREE.Group;sun:THREE.DirectionalLight;floor:THREE.Mesh;fog:THREE.FogExp2;sky:THREE.Object3D|null;exposure:number;grade:{lift:THREE.Color;gain:THREE.Color};update:(time:number,camera:THREE.Vector3)=>void;dispose:()=>void};
const bakes=new Map<string,Baked>();

const hash=(x:number,z:number,k=0)=>{let h=(x*374761393+z*668265263+k*2147483647)|0;h=(h^(h>>>13))*1274126177|0;return((h^(h>>>16))>>>0)/2**32};

/** Collects transformed pieces and merges them into one mesh per material. */
class Batch{
  private parts=new Map<THREE.Material,THREE.BufferGeometry[]>();
  add(material:THREE.Material,geometry:THREE.BufferGeometry,matrix:THREE.Matrix4,tint=1){
    const g=(geometry.index?geometry.toNonIndexed():geometry.clone()).applyMatrix4(matrix),n=g.attributes.position.count;
    for(const name of Object.keys(g.attributes))if(!['position','normal','uv'].includes(name))g.deleteAttribute(name);
    g.setAttribute('color',new THREE.BufferAttribute(new Float32Array(n*3).fill(tint),3));
    const list=this.parts.get(material);if(list)list.push(g);else this.parts.set(material,[g]);
  }
  build(group:THREE.Group,castShadow=true){for(const [m,list] of this.parts){const g=mergeGeometries(list);list.forEach(x=>x.dispose());const mesh=new THREE.Mesh(g,m);const solid=!(m as THREE.MeshBasicMaterial).isMeshBasicMaterial;mesh.castShadow=castShadow&&solid;mesh.receiveShadow=solid;mesh.matrixAutoUpdate=false;group.add(mesh)}}
}

export function layout(map:GameMap){
  const world=worldOf(map),{w,h}=world,heights=new Float32Array(w*h);
  for(let z=0;z<h;z++)for(let x=0;x<w;x++)if(world.solid[z*w+x]){const edge=x===0||z===0||x===w-1||z===h-1;heights[z*w+x]=map.roofed?WALL_HEIGHT+.2:edge?6.2+Math.floor(hash(x>>1,z>>1,4)*3)*.8:WALL_HEIGHT+Math.floor(hash(x>>1,z>>1,9)*3)*.75}
  const faces:Face[]=[];
  for(let z=0;z<h;z++)for(let x=0;x<w;x++){if(!world.solid[z*w+x])continue;
    for(const [nx,nz] of [[1,0],[-1,0],[0,1],[0,-1]]){const ax=x+nx,az=z+nz;if(ax<0||az<0||ax>=w||az>=h)continue;const own=heights[z*w+x],other=world.solid[az*w+ax]?heights[az*w+ax]:0;if(own>other+.01&&!(map.roofed&&other>0))faces.push({gx:x,gz:z,nx,nz,y0:other,height:own-other})}}
  return{world,heights,faces};
}

/** Greedy pick of positions at least `gap` metres apart, in a stable pseudo-random order. */
function spread<T>(items:T[],pos:(t:T)=>[number,number],gap:number,salt:number){const order=items.map((t,i)=>({t,k:hash(i,salt,3)})).sort((a,b)=>a.k-b.k),out:T[]=[];for(const {t} of order){const [x,z]=pos(t);if(out.every(o=>{const [a,b]=pos(o);return Math.hypot(a-x,b-z)>=gap}))out.push(t)}return out}

function lighting(map:GameMap){
  const {world,heights,faces}=layout(map),{w,h}=world,industrial=map.id==='industrial';
  const cells:{gx:number;gz:number;x:number;z:number}[]=[];for(let gz=0;gz<h;gz++)for(let gx=0;gx<w;gx++)if(!world.solid[gz*w+gx]&&!world.crateAt[gz*w+gx]){const p=atCell(map,gx+.5,gz+.5);cells.push({gx,gz,x:p.x,z:p.z})}
  const sunDir=industrial?new THREE.Vector3(.38,1,.3).normalize():new THREE.Vector3(-.62,.72,.42).normalize();
  const lamps:Lamp[]=[],skylights:Skylight[]=[];let lamped:typeof cells=[],lampFaces:Face[]=[];
  if(industrial){
    const tops=spread(cells.filter(c=>c.gx%2===1||c.gz%2===1),c=>[c.x,c.z],15,5);
    for(const c of tops){const alongX=!world.solid[c.gz*w+c.gx+1]||!world.solid[c.gz*w+c.gx-1];const a=alongX?1.45:.95,b=alongX?.95:1.45;skylights.push({x0:c.x-a,x1:c.x+a,z0:c.z-b,z1:c.z+b})}
    lamped=spread(cells.filter(c=>!tops.includes(c)),c=>[c.x,c.z],5.6,8);
    lamped.forEach((c,i)=>{const warm=hash(c.gx,c.gz,21)<.3;lamps.push({x:c.x,y:4.16,z:c.z,color:new THREE.Color(warm?0xffb272:0xcfeaff),power:warm?30:27,dir:[0,-1,0]})});
    for(const [site,color] of [[map.sites.a,0x2ff0d0],[map.sites.b,0xff7a2c]] as const){const p=atCell(map,site[0],site[1]);lamps.push({x:p.x,y:2.6,z:p.z,color:new THREE.Color(color),power:8})}
  }else{
    lampFaces=spread(faces.filter(f=>f.y0===0),f=>[(f.gx+.5+f.nx*.5-w/2)*TILE,(f.gz+.5+f.nz*.5-h/2)*TILE],7.2,6);
    for(const f of lampFaces){const x=(f.gx+.5-w/2)*TILE+f.nx*(TILE/2+.42),z=(f.gz+.5-h/2)*TILE+f.nz*(TILE/2+.42);lamps.push({x,y:2.95,z,color:new THREE.Color(0xff9a45),power:9})}
    for(const [site,color] of [[map.sites.a,0x2ff0d0],[map.sites.b,0xff7a2c]] as const){const p=atCell(map,site[0],site[1]);lamps.push({x:p.x,y:2.6,z:p.z,color:new THREE.Color(color),power:4.5})}
  }
  const sunColor=new THREE.Color(industrial?0xdcebff:0xffb27c),sunPower=industrial?7.5:7;
  const zenith=new THREE.Color(industrial?0x9cc4e8:0x4a5a94),horizon=new THREE.Color(industrial?0xcfe0ee:0xe8875c),away=new THREE.Color(0x7a5a86);
  const setup:LightSetup={lamps,skylights,sunDir,sun:sunColor.clone().multiplyScalar(sunPower/Math.PI),heights,ambient:new THREE.Color(industrial?0x4a5a62:0x3a3642),
    sky:(y,x,z,out)=>{const toward=Math.max(0,(x*sunDir.x+z*sunDir.z)/Math.hypot(sunDir.x,sunDir.z));if(industrial)out.copy(horizon).lerp(zenith,Math.max(0,y)).multiplyScalar(3.2);else out.copy(away).lerp(horizon,toward).lerp(zenith,Math.min(1,Math.max(0,y)*1.5)).multiplyScalar(1.9)},
    albedo:industrial?{floor:new THREE.Color(.2,.21,.22),wall:new THREE.Color(.34,.39,.41),ceiling:new THREE.Color(.2,.2,.21)}:{floor:new THREE.Color(.22,.2,.19),wall:new THREE.Color(.42,.36,.3),ceiling:new THREE.Color(0,0,0)}};
  return{world,heights,faces,cells,lamps,skylights,lamped,lampFaces,setup,sunColor,sunPower};
}

/** Runs the bake ahead of time (for example while players wait in the lobby). */
export function prepareLighting(map:GameMap){let b=bakes.get(map.id);if(!b){const l=lighting(map);b=bakeLighting(map,l.faces,l.setup);bakes.set(map.id,b)}return b}

const additive=(color:THREE.ColorRepresentation,opacity:number)=>new THREE.MeshBasicMaterial({color,transparent:true,opacity,blending:THREE.AdditiveBlending,depthWrite:false,side:THREE.DoubleSide,fog:false});

export function buildLevel(map:GameMap,shared:Shared,options:{textureSize:number;anisotropy:number;shadowMap:number;effects:boolean}):Level{
  const {world,heights,faces,cells,skylights,lamped,lampFaces,setup,sunColor,sunPower}=lighting(map),baked=prepareLighting(map),{w,h}=world,W=w*TILE,H=h*TILE,industrial=map.id==='industrial';
  const surfaces=levelSurfaces(map.id,options.textureSize,options.anisotropy),group=new THREE.Group(),own:{dispose():void}[]=[],keep=<T extends {dispose():void}>(d:T)=>{own.push(d);return d};
  shared.probe.value=baked.probe;shared.probeScale.value.set(1/W,1/H);
  const std=(s:typeof surfaces.floor,extra:THREE.MeshStandardMaterialParameters={})=>keep(new THREE.MeshStandardMaterial({map:s.map,normalMap:s.normalMap,roughnessMap:s.ormMap,metalnessMap:s.ormMap,roughness:1,metalness:1,...extra}));

  /* ---- floor, ceiling, walls ---- */
  const plane=(up:boolean)=>{const g=new THREE.PlaneGeometry(W,H);g.rotateX(up?-Math.PI/2:Math.PI/2);const p=g.attributes.position,uv=g.attributes.uv as THREE.BufferAttribute,uv1=new Float32Array(p.count*2);for(let i=0;i<p.count;i++){const x=p.getX(i),z=p.getZ(i);uv.setXY(i,x/TILE+.5,z/TILE+.5);uv1[i*2]=x/W+.5;uv1[i*2+1]=z/H+.5}g.setAttribute('uv1',new THREE.BufferAttribute(uv1,2));return keep(g)};
  // The floor's texture axes run +x and +z, so its bitangent is flipped relative to the plane's own.
  const floor=new THREE.Mesh(plane(true),lit(std(surfaces.floor,{lightMap:baked.floor,normalScale:new THREE.Vector2(1,-1)}),shared,true));floor.receiveShadow=true;group.add(floor);

  const pos:number[]=[],nor:number[]=[],uv:number[]=[],uv1:number[]=[],col:number[]=[];
  const quad=(pts:number[][],n:number[],uvs:number[][],lm:number[][],c:number[])=>{for(const i of [0,1,2,0,2,3]){pos.push(...pts[i]);nor.push(...n);uv.push(...uvs[i]);uv1.push(...lm[i]);col.push(...c)}};
  const finish=(material:THREE.Material)=>{const g=keep(new THREE.BufferGeometry());g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(nor,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setAttribute('uv1',new THREE.Float32BufferAttribute(uv1,2));g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));pos.length=nor.length=uv.length=uv1.length=col.length=0;const m=new THREE.Mesh(g,material);m.receiveShadow=true;group.add(m);return m};
  const tones=industrial?[[1,1,1]]:[[1,.86,.68],[.95,.72,.58],[.78,.84,.86],[1,.93,.82],[.86,.68,.62],[.72,.78,.7]];
  faces.forEach((f,k)=>{
    const cx=(f.gx+.5)*TILE-W/2+f.nx*TILE/2,cz=(f.gz+.5)*TILE-H/2+f.nz*TILE/2,tx=f.nz!==0?f.nz:0,tz=f.nx!==0?-f.nx:0,p=(u:number,v:number)=>[cx+tx*(u-.5)*TILE,f.y0+v*f.height,cz+tz*(u-.5)*TILE];
    const tile=(u:number,v:number)=>[u+(industrial?0:Math.floor(hash(f.gx,f.gz,31)*4)*.25),(f.y0+v*f.height)/WALL_HEIGHT],c=[[0,0],[1,0],[1,1],[0,1]];
    quad(c.map(([u,v])=>p(u,v)),[f.nx,0,f.nz],c.map(([u,v])=>tile(u,v)),c.map(([u,v])=>baked.faceUv(k,u,v)),tones[Math.floor(hash(f.gx>>1,f.gz>>1,12)*tones.length)]);
  });
  finish(lit(std(surfaces.wall,{lightMap:baked.walls,vertexColors:true}),shared));
  // Solid blocks that only exist in the shadow map.
  const caster=keep(new THREE.MeshBasicMaterial({colorWrite:false,depthWrite:false})),blocks=new Batch(),unit=new THREE.BoxGeometry(1,1,1),m4=new THREE.Matrix4();
  for(let z=0;z<h;z++)for(let x=0;x<w;x++)if(world.solid[z*w+x]){const y=heights[z*w+x];blocks.add(caster,unit,m4.clone().makeScale(TILE,y,TILE).setPosition((x+.5)*TILE-W/2,y/2,(z+.5)*TILE-H/2))}
  const shade=new THREE.Group();blocks.build(shade);shade.children.forEach(c=>{c.castShadow=true;c.receiveShadow=false;c.layers.set(0)});group.add(shade);

  if(industrial){
    for(const c of cells.concat(world.crates.map(k=>({gx:k.gx,gz:k.gz,x:k.x,z:k.z})))){
      const x0=c.x-TILE/2,x1=c.x+TILE/2,z0=c.z-TILE/2,z1=c.z+TILE/2,s=skylights.find(k=>k.x0>x0&&k.x1<x1&&k.z0>z0&&k.z1<z1),y=WALL_HEIGHT;
      const piece=(a:number,b:number,d:number,e:number)=>{const pts=[[a,y,d],[b,y,d],[b,y,e],[a,y,e]];quad(pts,[0,-1,0],pts.map(q=>[q[0]/TILE+.5,q[2]/TILE+.5]),pts.map(q=>[q[0]/W+.5,q[2]/H+.5]),[1,1,1])};
      if(!s)piece(x0,x1,z0,z1);else{piece(x0,x1,z0,s.z0);piece(x0,x1,s.z1,z1);piece(x0,s.x0,s.z0,s.z1);piece(s.x1,x1,s.z0,s.z1)}
    }
    const ceiling=finish(lit(std(surfaces.roof,{lightMap:baked.ceiling,vertexColors:true}),shared));ceiling.castShadow=true;(ceiling.material as THREE.Material).shadowSide=THREE.DoubleSide;
  }

  /* ---- props ---- */
  const batch=new Batch(),glow=new Batch(),box=options.effects?new RoundedBoxGeometry(1,1,1,1,.04):new THREE.BoxGeometry(1,1,1),cyl=new THREE.CylinderGeometry(1,1,1,12),hard=new THREE.BoxGeometry(1,1,1);
  const metal=(color:number,rough=.45,metalness=.7)=>keep(probed(new THREE.MeshStandardMaterial({color,roughness:rough,metalness,vertexColors:true}),shared));
  const bright=(color:THREE.ColorRepresentation,k:number)=>{const m=keep(new THREE.MeshBasicMaterial({color:new THREE.Color(color).multiplyScalar(k)}));return m};
  const q=new THREE.Quaternion(),e=new THREE.Euler(),at=(x:number,y:number,z:number,sx:number,sy:number,sz:number,rx=0,ry=0,rz=0)=>new THREE.Matrix4().compose(new THREE.Vector3(x,y,z),q.setFromEuler(e.set(rx,ry,rz)),new THREE.Vector3(sx,sy,sz));
  /** Placement relative to a wall face: `u` along it, `y` up, `d` outwards. */
  const on=(f:Face,u:number,y:number,d:number,sx:number,sy:number,sz:number,rx=0,rz=0)=>{const ry=Math.atan2(f.nx,f.nz),x=(f.gx+.5)*TILE-W/2+f.nx*(TILE/2+d)+Math.cos(ry)*u,z=(f.gz+.5)*TILE-H/2+f.nz*(TILE/2+d)-Math.sin(ry)*u;return new THREE.Matrix4().compose(new THREE.Vector3(x,y,z),new THREE.Quaternion().setFromEuler(new THREE.Euler(0,ry,0)).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx,0,rz))),new THREE.Vector3(sx,sy,sz))};
  const street=faces.filter(f=>f.y0===0),crateMat=keep(probed(std(surfaces.crate,{vertexColors:true}),shared)),crateGeo=new RoundedBoxGeometry(COVER_HALF*2,COVER_HEIGHT,COVER_HALF*2,2,.035);
  for(const c of world.crates)batch.add(crateMat,crateGeo,at(c.x,COVER_HEIGHT/2,c.z,1,1,1,0,Math.floor(hash(c.gx,c.gz)*4)*Math.PI/2),.9+hash(c.gz,c.gx)*.25);

  if(industrial){
    const steel=metal(0x4a565c),dark=metal(0x1d2428,.55,.5),pipeA=metal(0x9a5a2c,.5,.35),pipeB=metal(0x5e7278,.38,.75),grille=metal(0x2c3539,.6,.6),cool=bright(0xcdeeff,7),warm=bright(0xffb060,7),cyan=bright(0x2ff0d0,3.2),red=bright(0xff3020,4);
    for(const c of cells){
      const alongX=!world.solid[c.gz*w+c.gx+1]&&!world.solid[c.gz*w+c.gx-1];
      // Roof beams span the corridor at each cell edge.
      if(alongX||!world.solid[(c.gz+1)*w+c.gx]){const bx=alongX?c.x+TILE/2:c.x,bz=alongX?c.z:c.z+TILE/2,sx=alongX?.16:TILE,sz=alongX?TILE:.16;batch.add(steel,hard,at(bx,4.44,bz,sx,.3,sz));batch.add(steel,hard,at(bx,4.28,bz,alongX?.34:TILE,.04,alongX?TILE:.34))}
    }
    lamped.forEach(c=>{const alongX=!world.solid[c.gz*w+c.gx+1]||!world.solid[c.gz*w+c.gx-1],isWarm=hash(c.gx,c.gz,21)<.3,l=1.5;
      batch.add(dark,box,at(c.x,4.3,c.z,alongX?l:.34,.12,alongX?.34:l));glow.add(isWarm?warm:cool,hard,at(c.x,4.225,c.z,alongX?l-.16:.2,.04,alongX?.2:l-.16));for(const s of [-1,1])batch.add(dark,cyl,at(c.x+(alongX?s*.55:0),4.46,c.z+(alongX?0:s*.55),.02,.3,.02))});
    for(const s of skylights){const cx=(s.x0+s.x1)/2,cz=(s.z0+s.z1)/2,a=s.x1-s.x0,b=s.z1-s.z0;for(const [x,z,sx,sz] of [[cx,s.z0,a+.16,.1],[cx,s.z1,a+.16,.1],[s.x0,cz,.1,b],[s.x1,cz,.1,b]])batch.add(steel,hard,at(x,4.66,z,sx,.26,sz));for(let i=1;i<3;i++)batch.add(steel,hard,at(s.x0+a*i/3,4.7,cz,.05,.06,b));batch.add(steel,hard,at(cx,4.7,cz,a,.06,.05))}
    for(const f of street){
      const r=hash(f.gx*3+f.nx,f.gz*3+f.nz,2),lane=hash(f.nx!==0?f.gx:99,f.nx!==0?99:f.gz,6+f.nx+f.nz*2);
      if(lane<.62){batch.add(pipeA,cyl,on(f,0,3.86,.17,.085,TILE,.085,0,Math.PI/2));batch.add(pipeB,cyl,on(f,0,3.62,.13,.05,TILE,.05,0,Math.PI/2));batch.add(dark,hard,on(f,-1.2,3.76,.12,.06,.42,.24));batch.add(pipeA,cyl,on(f,1.6,3.86,.17,.115,.09,.115,0,Math.PI/2))}
      else batch.add(dark,hard,on(f,0,3.8,.14,TILE,.07,.26));
      batch.add(dark,hard,on(f,0,.08,.03,TILE,.16,.06));
      if(r<.12){batch.add(grille,box,on(f,0,2.2,.05,1.5,.9,.1));for(let i=0;i<6;i++)batch.add(steel,hard,on(f,0,1.87+i*.13,.11,1.34,.05,.03,.5))}
      else if(r<.22){batch.add(steel,box,on(f,-.7,1.7,.07,.7,1.1,.14));batch.add(dark,hard,on(f,-.7,1.85,.145,.5,.36,.01));glow.add(cyan,hard,on(f,-.82,1.93,.152,.18,.03,.01));glow.add(cyan,hard,on(f,-.77,1.84,.152,.28,.03,.01));glow.add(red,hard,on(f,-.5,1.42,.15,.05,.05,.02));batch.add(pipeB,cyl,on(f,-.7,3,.06,.035,1.5,.035))}
      else if(r<.32){batch.add(dark,hard,on(f,0,1.18,.02,1.7,2.36,.04));batch.add(steel,box,on(f,0,1.15,.05,1.5,2.2,.08));batch.add(dark,hard,on(f,0,1.72,.095,.9,.3,.01));batch.add(pipeB,cyl,on(f,.5,1.05,.13,.02,.5,.02));glow.add(r<.27?red:cyan,hard,on(f,0,2.5,.05,.5,.07,.06))}
      else if(r<.42)for(const u of [-1.3,1.3])batch.add(steel,box,on(f,u,2.3,.06,.22,4.5,.12));
    }
  }else{
    const timber=metal(0x4a3424,.85,0),iron=metal(0x23211f,.5,.7),tile=keep(probed(std(surfaces.roof,{vertexColors:true}),shared)),stone=metal(0x8d8274,.9,0),cloth=metal(0x9c3b2e,.95,0),leaf=metal(0x3f5a2c,.95,0),window=bright(0xffb765,2.4),dim=keep(probed(new THREE.MeshStandardMaterial({color:0x1b2430,roughness:.12,metalness:.6,vertexColors:true}),shared)),lamp=bright(0xffab55,9),sheet=metal(0xb9b2a6,.95,0),doors=[metal(0x2f5a57,.7,0),metal(0x6a2f26,.7,0),metal(0x39466b,.7,0)];
    for(const f of faces){const top=f.y0+f.height;batch.add(tile,hard,on(f,0,top+.06,.16,TILE+.6,.1,.62,.22));batch.add(timber,hard,on(f,0,top-.1,.05,TILE,.18,.1));for(let i=0;i<4;i++)batch.add(timber,hard,on(f,-1.5+i,top-.07,.2,.1,.1,.38))}
    for(const f of street){
      const r=hash(f.gx*3+f.nx,f.gz*3+f.nz,2),r2=hash(f.gx*5+f.nx,f.gz*5+f.nz,8),lampHere=lampFaces.includes(f);
      if(lampHere){batch.add(iron,box,on(f,0,3.05,.04,.14,.42,.07));batch.add(iron,hard,on(f,0,3.24,.24,.035,.035,.42));batch.add(iron,cyl,on(f,0,3.2,.42,.13,.05,.13));batch.add(iron,cyl,on(f,0,2.8,.42,.09,.03,.09));glow.add(lamp,cyl,on(f,0,2.99,.42,.075,.32,.075))}
      const win=(u:number,y:number)=>{const on_=hash(f.gx+u*7,f.gz+y*3,14+f.nx*2+f.nz)<.5;batch.add(timber,hard,on(f,u,y,.03,.98,1.28,.06));(on_?glow:batch).add(on_?window:dim,hard,on(f,u,y,.064,.8,1.1,.01));batch.add(timber,hard,on(f,u,y,.075,.05,1.1,.02));batch.add(timber,hard,on(f,u,y+.12,.075,.8,.05,.02));batch.add(stone,box,on(f,u,y-.7,.1,1.16,.11,.22));for(const s of [-1,1])batch.add(doors[Math.floor(r2*3)],box,on(f,u+s*.72,y,.045,.42,1.24,.06))};
      if(r<.2){batch.add(stone,hard,on(f,0,1.2,.03,1.45,2.42,.07));batch.add(doors[Math.floor(r2*3)],box,on(f,0,1.13,.05,1.12,2.2,.08));for(let i=0;i<3;i++)batch.add(iron,hard,on(f,0,.5+i*.65,.095,1.0,.05,.01));batch.add(iron,cyl,on(f,.4,1.1,.12,.035,.05,.035,Math.PI/2));if(!lampHere&&r<.12){batch.add(cloth,hard,on(f,0,2.68,.5,1.9,.03,1.0,.32));for(const s of [-1,1])batch.add(iron,hard,on(f,s*.85,2.56,.42,.025,.025,.86,.0))}}
      else if(r<.62){if(!lampHere)win(0,2.35);if(r<.34)for(let i=0;i<7;i++)batch.add(leaf,box,on(f,-.45+i*.15,1.72+hash(i,f.gx,f.gz)*.08,.17,.16,.2,.18,hash(i,3)*2,hash(i,9)*2))}
      else if(r<.74&&!lampHere){win(-.95,2.35);win(.95,2.35)}
      else if(r<.86){for(const u of [-1.6,1.6])batch.add(timber,box,on(f,u,2.3,.05,.2,4.5,.1));batch.add(timber,box,on(f,0,2.9,.05,3.4,.2,.1))}
      if(f.height>5.4)win(r2<.5?-.9:.9,4.9);
    }
    // Lines strung across the alleys: bulbs or washing.
    for(const c of cells){const ns=world.solid[(c.gz-1)*w+c.gx]&&world.solid[(c.gz+1)*w+c.gx],r=hash(c.gx,c.gz,18);if(!ns||r>.42)continue;const n=9,y=(t:number)=>4.15-.55*(1-(t*2-1)**2);for(let i=0;i<n;i++){const t=(i+.5)/n,z=c.z-TILE/2+t*TILE,slope=Math.atan2(y(t+.05)-y(t-.05),.1*TILE);batch.add(iron,hard,at(c.x,y(t),z,.018,.018,TILE/n+.03,-slope));if(r<.25)glow.add(lamp,cyl,at(c.x,y(t)-.07,z,.03,.07,.03));else if(i%2){batch.add(i%4===1?sheet:cloth,hard,at(c.x,y(t)-.36,z,.015,.7,.5,0,0,.04))}}}
    // Chimneys and skyline.
    for(let z=0;z<h;z++)for(let x=0;x<w;x++)if(world.solid[z*w+x]&&hash(x,z,41)<.3){const y=heights[z*w+x],p=atCell(map,x+.5,z+.5);batch.add(stone,box,at(p.x,y+.7,p.z,.7,1.8,.7),.8);batch.add(stone,box,at(p.x,y+1.62,p.z,.86,.14,.86));batch.add(iron,cyl,at(p.x,y+1.85,p.z,.13,.4,.13))}
  }
  batch.build(group);glow.build(group,false);for(const g of [box,cyl,hard,crateGeo,unit])g.dispose();

  /* ---- objective sites ---- */
  const beams:THREE.Mesh[]=[];
  for(const [label,site,color] of [['A',map.sites.a,0x2ff0d0],['B',map.sites.b,0xff7a2c]] as const){
    const p=atCell(map,site[0],site[1]),canvas=document.createElement('canvas');canvas.width=canvas.height=512;const g=canvas.getContext('2d')!;g.strokeStyle=g.fillStyle='#fff';g.lineWidth=16;g.beginPath();g.arc(256,256,232,0,7);g.stroke();g.lineWidth=5;g.beginPath();g.arc(256,256,200,0,7);g.stroke();for(let i=0;i<24;i++){g.save();g.translate(256,256);g.rotate(i*Math.PI/12);g.fillRect(-3,-190,6,i%6?14:34);g.restore()}g.font='900 230px "Barlow Condensed",Impact,sans-serif';g.textAlign='center';g.textBaseline='middle';g.fillText(label,256,270);
    for(let i=0;i<900;i++){g.clearRect(hash(i,1)*512,hash(i,2)*512,hash(i,3)*7,hash(i,4)*5)}
    const tex=keep(new THREE.CanvasTexture(canvas));tex.anisotropy=options.anisotropy;
    const paint=new THREE.Mesh(keep(new THREE.PlaneGeometry(3.2,3.2)),keep(new THREE.MeshBasicMaterial({map:tex,color:new THREE.Color(color).multiplyScalar(.9),transparent:true,opacity:.8,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2})));paint.rotation.x=-Math.PI/2;paint.position.set(p.x,.012,p.z);group.add(paint);
    const beam=new THREE.Mesh(keep(new THREE.CylinderGeometry(1.5,1.5,3.6,40,1,true)),keep(new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,uniforms:{color:{value:new THREE.Color(color)},time:shared.time},vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 vUv;uniform vec3 color;uniform float time;void main(){float f=pow(1.-vUv.y,3.);float l=.65+.35*sin(vUv.y*46.-time*2.2);gl_FragColor=vec4(color*f*l*.34,1.);}'})));beam.position.set(p.x,1.8,p.z);group.add(beam);beams.push(beam);
  }

  /* ---- volumetrics ---- */
  if(options.effects&&industrial){
    const cone=(top:number,bottom:number,height:number)=>new THREE.CylinderGeometry(top,bottom,height,20,1,true);
    const shaft=(color:number,strength:number)=>keep(new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,uniforms:{color:{value:new THREE.Color(color).multiplyScalar(strength)},time:shared.time},
      vertexShader:'varying vec2 vUv;varying vec3 vN,vV,vW;void main(){vUv=uv;vec4 w=modelMatrix*vec4(position,1.);vW=w.xyz;vN=normalize(mat3(modelMatrix)*normal);vV=normalize(cameraPosition-w.xyz);gl_Position=projectionMatrix*viewMatrix*w;}',
      fragmentShader:'varying vec2 vUv;varying vec3 vN,vV,vW;uniform vec3 color;uniform float time;void main(){float edge=pow(abs(dot(normalize(vN),normalize(vV))),1.6);float fall=smoothstep(0.,.45,vUv.y)*(.35+.65*vUv.y);float near=smoothstep(.4,2.2,distance(cameraPosition,vW));float drift=.8+.2*sin(vW.x*1.7+vW.y*2.3+time*.35)*sin(vW.z*1.9-time*.27);gl_FragColor=vec4(color*edge*fall*near*drift,1.);}'}));
    const cool=shaft(0xaedcff,.075),warm=shaft(0xffb878,.08),day=shaft(0xdcecff,.2),parts=new Map<THREE.Material,THREE.BufferGeometry[]>([[cool,[]],[warm,[]],[day,[]]]);
    for(const c of lamped)parts.get(hash(c.gx,c.gz,21)<.3?warm:cool)!.push(cone(.35,1.65,4.1).translate(c.x,2.13,c.z));
    const d=setup.sunDir;for(const s of skylights){const g=new THREE.BoxGeometry(s.x1-s.x0,WALL_HEIGHT,s.z1-s.z0,1,1,1),p=g.attributes.position;for(let i=0;i<p.count;i++){const drop=WALL_HEIGHT/2-p.getY(i);p.setX(i,p.getX(i)-d.x/d.y*drop);p.setZ(i,p.getZ(i)-d.z/d.y*drop)}g.translate((s.x0+s.x1)/2,WALL_HEIGHT/2,(s.z0+s.z1)/2);g.setIndex([...g.index!.array].filter((_,i)=>i<12||i>=24));parts.get(day)!.push(g.toNonIndexed() as THREE.BufferGeometry)}
    for(const [m,list] of parts){if(!list.length)continue;const mesh=new THREE.Mesh(keep(mergeGeometries(list)),m);mesh.renderOrder=5;group.add(mesh)}
  }
  let dust:THREE.Points|null=null;
  if(options.effects){const n=520,p=new Float32Array(n*3);for(let i=0;i<n*3;i++)p[i]=hash(i,7,7);const g=keep(new THREE.BufferGeometry());g.setAttribute('position',new THREE.BufferAttribute(p,3));
    dust=new THREE.Points(g,keep(new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,uniforms:{time:shared.time,llProbe:shared.probe,llProbeScale:shared.probeScale,scale:{value:industrial?1:1.3}},
      vertexShader:'uniform float time,scale;uniform sampler2D llProbe;uniform vec2 llProbeScale;varying vec3 vC;void main(){vec3 span=vec3(18.,4.4,18.);vec3 p=position*span+vec3(sin(time*.21+position.y*40.),time*.05*(position.x-.4),cos(time*.17+position.x*50.))*.6;p=mod(p-vec3(cameraPosition.x,0.,cameraPosition.z)+span*.5,span)-span*.5+vec3(cameraPosition.x,span.y*.5,cameraPosition.z);vec4 v=viewMatrix*vec4(p,1.);gl_Position=projectionMatrix*v;float d=-v.z;gl_PointSize=clamp(26.*scale/d,1.,7.);vC=texture2D(llProbe,p.xz*llProbeScale+.5).rgb*smoothstep(.5,1.6,d)*smoothstep(9.,5.,d)*.16;}',
      fragmentShader:'varying vec3 vC;void main(){float a=smoothstep(.5,.0,length(gl_PointCoord-.5));gl_FragColor=vec4(vC*a*a,1.);}'})));dust.frustumCulled=false;group.add(dust)}

  /* ---- sky and sun ---- */
  const sky=buildSky(industrial,setup.sunDir,shared,keep);group.add(sky);
  const sun=new THREE.DirectionalLight(sunColor,sunPower);sun.castShadow=options.shadowMap>0;const reach=24;Object.assign(sun.shadow.camera,{left:-reach,right:reach,top:reach,bottom:-reach,near:1,far:90});sun.shadow.mapSize.setScalar(options.shadowMap||512);sun.shadow.bias=-.0004;sun.shadow.normalBias=.035;sun.shadow.radius=2.2;group.add(sun,sun.target);
  const right=new THREE.Vector3(0,1,0).cross(setup.sunDir).normalize(),up=setup.sunDir.clone().cross(right),texel=reach*2/(options.shadowMap||512),anchor=new THREE.Vector3();
  const update=(_time:number,camera:THREE.Vector3)=>{
    // Snap the shadow camera to whole texels so shadow edges do not crawl while moving.
    const a=Math.round(camera.dot(right)/texel)*texel,b=Math.round(camera.dot(up)/texel)*texel,c=camera.dot(setup.sunDir);anchor.set(0,0,0).addScaledVector(right,a).addScaledVector(up,b).addScaledVector(setup.sunDir,c);
    sun.target.position.copy(anchor);sun.position.copy(anchor).addScaledVector(setup.sunDir,45);sun.target.updateMatrixWorld();sky.position.set(camera.x,0,camera.z);
  };
  const fog=new THREE.FogExp2(industrial?0x141f26:0x4a3040,industrial?.017:.0125);
  return{group,sun,floor,fog,sky,exposure:industrial?1.15:1.0,grade:industrial?{lift:new THREE.Color(.0,.006,.012),gain:new THREE.Color(.97,1.01,1.04)}:{lift:new THREE.Color(.01,.002,.012),gain:new THREE.Color(1.05,1,.95)},update,dispose:()=>{own.forEach(d=>d.dispose());group.traverse(o=>{(o as THREE.Mesh).geometry?.dispose()});sun.dispose()}};
}

function buildSky(industrial:boolean,sunDir:THREE.Vector3,shared:Shared,keep:<T extends {dispose():void}>(d:T)=>T){
  const sky=new THREE.Group(),dome=new THREE.Mesh(keep(new THREE.SphereGeometry(190,32,20)),keep(new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,fog:false,uniforms:{sun:{value:sunDir},time:shared.time,day:{value:industrial?1:0}},vertexShader:'varying vec3 vD;void main(){vD=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:`varying vec3 vD;uniform vec3 sun;uniform float time,day;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=n(p)*a;p=p*2.03+7.1;a*=.5;}return s;}
void main(){vec3 d=normalize(vD);float up=max(d.y,0.);
 if(day>.5){gl_FragColor=vec4(mix(vec3(1.5,1.75,1.95),vec3(.7,1.1,1.6),up)*1.6,1.);return;}
 float toward=max(0.,dot(normalize(d.xz+1e-5),normalize(sun.xz)))*.5+.5*smoothstep(-.6,1.,dot(normalize(d.xz+1e-5),normalize(sun.xz)));
 vec3 low=mix(vec3(.3,.15,.27),vec3(1.5,.52,.2),toward),mid=mix(vec3(.14,.11,.26),vec3(.6,.27,.3),toward),top=vec3(.045,.065,.17);
 vec3 c=mix(low,mid,smoothstep(0.,.26,up));c=mix(c,top,smoothstep(.16,.85,up));
 float s=max(dot(d,sun),0.);c+=vec3(1.6,.75,.3)*pow(s,24.)*.55+vec3(12.,6.5,3.)*smoothstep(.9988,.9994,s);
 vec2 q=d.xz/(d.y+.18)*1.4+time*.004;float cl=smoothstep(.46,.85,fbm(q)+.12*fbm(q*3.1)),rim=smoothstep(.44,.66,fbm(q+sun.xz*.12));
 vec3 cc=mix(vec3(1.3,.5,.3)*(.35+toward),vec3(.16,.1,.2),rim*.8);c=mix(c,cc,cl*.75*smoothstep(.02,.2,d.y));
 vec2 st=floor(d.xz/(d.y+.3)*150.);float star=step(.9975,h(st))*h(st+3.);c+=star*smoothstep(.35,.8,up)*(1.-cl)*.9;
 gl_FragColor=vec4(c,1.);}`})));
  dome.renderOrder=-10;dome.frustumCulled=false;sky.add(dome);
  if(!industrial){
    // Distant rooftops with lit windows.
    const geo=new THREE.BoxGeometry(1,1,1),list:THREE.BufferGeometry[]=[],lights:THREE.BufferGeometry[]=[],m=new THREE.Matrix4();
    for(let i=0;i<70;i++){const a=i/70*Math.PI*2+hash(i,1)*.06,r=78+hash(i,2)*60,tall=9+hash(i,3)*13+(hash(i,4)<.1?14:0),wd=6+hash(i,5)*8,x=Math.cos(a)*r,z=Math.sin(a)*r;m.makeRotationY(-a).scale(new THREE.Vector3(wd,tall,wd)).setPosition(x,tall/2,z);list.push(geo.clone().applyMatrix4(m));
      if(hash(i,6)<.6){const roof=new THREE.ConeGeometry(wd*.72,3+hash(i,7)*4,4).rotateY(Math.PI/4-a).translate(x,tall+1.5+hash(i,7)*2,z);list.push(roof)}
      for(let k=0;k<7;k++)if(hash(i*7+k,8)<.4){const rr=r-wd/2-.1;m.makeRotationY(-a-Math.PI/2).setPosition(Math.cos(a)*rr-Math.sin(a)*(hash(i,k+20)-.5)*wd*.7,tall*(.55+hash(i,k+40)*.38),Math.sin(a)*rr+Math.cos(a)*(hash(i,k+20)-.5)*wd*.7);lights.push(new THREE.PlaneGeometry(.55,.8).applyMatrix4(m))}}
    const city=new THREE.Mesh(keep(mergeGeometries(list.map(g=>{const n=g.toNonIndexed();return n}))),keep(new THREE.MeshBasicMaterial({color:0x2b1d30,fog:false}))),win=new THREE.Mesh(keep(mergeGeometries(lights)),keep(new THREE.MeshBasicMaterial({color:new THREE.Color(0xffa850).multiplyScalar(1.4),side:THREE.DoubleSide,fog:false})));sky.add(city,win);
  }
  return sky;
}

/** Blurred surroundings for metal reflections. */
export function buildEnvironment(renderer:THREE.WebGLRenderer,mapId:string){
  const scene=new THREE.Scene(),industrial=mapId==='industrial',room=new THREE.Mesh(new THREE.BoxGeometry(12,6,12),new THREE.MeshBasicMaterial({side:THREE.BackSide,vertexColors:true}));
  const c=room.geometry.attributes.position,colors=new Float32Array(c.count*3),lowC=new THREE.Color(industrial?0x20282c:0x3a2a30),highC=new THREE.Color(industrial?0x54666e:0xa86a5a);for(let i=0;i<c.count;i++){const k=c.getY(i)>0?highC:lowC;colors.set([k.r,k.g,k.b],i*3)}room.geometry.setAttribute('color',new THREE.BufferAttribute(colors,3));scene.add(room);
  const panel=(x:number,y:number,z:number,w:number,h:number,d:number,color:number,k:number)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),new THREE.MeshBasicMaterial({color:new THREE.Color(color).multiplyScalar(k)}));m.position.set(x,y,z);scene.add(m)};
  if(industrial){panel(-2,2.9,-1,.5,.1,5,0xd8f0ff,14);panel(3,2.9,2,.5,.1,5,0xd8f0ff,14);panel(5.8,.5,-2,.1,2.5,1.2,0x2ff0d0,3);panel(-5.8,.6,3,.1,2,1.5,0xff9040,5)}
  else{panel(-5.8,1.4,2,.1,2.2,8,0xff8a4a,8);panel(0,2.9,0,11,.1,11,0x55609a,1.4);panel(5.8,.2,-3,.1,1,.8,0xffb060,12);panel(1,.2,-5.8,1,1,.1,0xffb060,10)}
  const pmrem=new THREE.PMREMGenerator(renderer),target=pmrem.fromScene(scene,.03);pmrem.dispose();scene.traverse(o=>{const m=o as THREE.Mesh;m.geometry?.dispose();(m.material as THREE.Material)?.dispose()});return target;
}
