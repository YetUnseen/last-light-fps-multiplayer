/** Pooled visual effects: tracers, muzzle flashes, sparks, smoke, casings, debris and bullet holes. */
import * as THREE from 'three';
import type {GameMap} from '../../shared/maps';
import {castWorld,groundHeight,type RayHit,type Surface} from '../../shared/physics';
import {spriteTexture} from './textures';
import type {Shared} from './materials';

type Quad={alive:boolean;age:number;life:number;x:number;y:number;z:number;vx:number;vy:number;vz:number;gravity:number;drag:number;size:number;grow:number;r:number;g:number;b:number;a:number;/** 0 billboard, 1 stretched along velocity, 2 fixed axis (ax,ay,az). */mode:0|1|2;stretch:number;ax:number;ay:number;az:number;rot:number;spin:number;fade:number;bounce:boolean};
class QuadPool{
  readonly mesh:THREE.Mesh;private items:Quad[]=[];private next=0;private pos:THREE.InstancedBufferAttribute;private axis:THREE.InstancedBufferAttribute;private shape:THREE.InstancedBufferAttribute;private color:THREE.InstancedBufferAttribute;private geo=new THREE.InstancedBufferGeometry();
  constructor(texture:THREE.Texture,additive:boolean,private max:number,private map:GameMap,shared?:Shared){
    const plane=new THREE.PlaneGeometry(1,1);this.geo.index=plane.index;this.geo.setAttribute('position',plane.attributes.position);this.geo.setAttribute('uv',plane.attributes.uv);
    const attr=(name:string,n:number)=>{const a=new THREE.InstancedBufferAttribute(new Float32Array(max*n),n);a.setUsage(THREE.DynamicDrawUsage);this.geo.setAttribute(name,a);return a};this.pos=attr('iPos',3);this.axis=attr('iAxis',3);this.shape=attr('iShape',3);this.color=attr('iColor',4);this.geo.instanceCount=0;
    this.mesh=new THREE.Mesh(this.geo,new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:additive?THREE.AdditiveBlending:THREE.NormalBlending,defines:shared?{LIT:1}:{},uniforms:{map:{value:texture},...(shared?{llProbe:shared.probe,llProbeScale:shared.probeScale}:{})},
      vertexShader:`attribute vec3 iPos,iAxis,iShape;attribute vec4 iColor;varying vec2 vUv;varying vec4 vC;
#ifdef LIT
uniform sampler2D llProbe;uniform vec2 llProbeScale;
#endif
void main(){vUv=uv;vC=iColor;
#ifdef LIT
 vC.rgb*=clamp(texture2D(llProbe,iPos.xz*llProbeScale+.5).rgb*1.5,.04,2.);
#endif
 vec3 right,up;float len=length(iAxis);
 if(len>0.0001){up=iAxis/len;right=normalize(cross(up,cameraPosition-iPos));}
 else{float c=cos(iShape.z),s=sin(iShape.z);vec3 r=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]),u=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);right=r*c+u*s;up=u*c-r*s;}
 gl_Position=projectionMatrix*viewMatrix*vec4(iPos+right*position.x*iShape.x+up*position.y*iShape.y,1.);}`,
      fragmentShader:'uniform sampler2D map;varying vec2 vUv;varying vec4 vC;void main(){float a=texture2D(map,vUv).a*vC.a;if(a<.003)discard;gl_FragColor=vec4(vC.rgb,a);}'}));
    this.mesh.frustumCulled=false;this.mesh.renderOrder=additive?11:10;
    for(let i=0;i<max;i++)this.items.push({alive:false} as Quad);
  }
  add(q:Partial<Quad>&{x:number;y:number;z:number;life:number;size:number}){const it=this.items[this.next];this.next=(this.next+1)%this.max;Object.assign(it,{alive:true,age:0,vx:0,vy:0,vz:0,gravity:0,drag:0,grow:0,r:1,g:1,b:1,a:1,mode:0,stretch:1,ax:0,ay:0,az:0,rot:Math.random()*6.28,spin:0,fade:1,bounce:false},q)}
  update(dt:number){
    let n=0;for(const q of this.items){if(!q.alive)continue;q.age+=dt;if(q.age>=q.life){q.alive=false;continue}
      const drag=Math.exp(-q.drag*dt);q.vx*=drag;q.vz*=drag;q.vy=q.vy*drag-q.gravity*dt;q.x+=q.vx*dt;q.y+=q.vy*dt;q.z+=q.vz*dt;q.size+=q.grow*dt;q.rot+=q.spin*dt;
      if(q.bounce&&q.y<.01){const g=groundHeight(this.map,q.x,q.z,q.y,.01);if(q.y<g+.01){q.y=g+.01;q.vy=Math.abs(q.vy)*.4;q.vx*=.6;q.vz*=.6}}
      const t=q.age/q.life,a=q.a*Math.pow(1-t,q.fade);let sx=q.size,sy=q.size,ax=0,ay=0,az=0;
      if(q.mode===1){ax=q.vx;ay=q.vy;az=q.vz;sy=Math.max(q.size,Math.hypot(ax,ay,az)*q.stretch)}else if(q.mode===2){ax=q.ax;ay=q.ay;az=q.az;sy=q.stretch}
      this.pos.setXYZ(n,q.x,q.y,q.z);this.axis.setXYZ(n,ax,ay,az);this.shape.setXYZ(n,sx,sy,q.rot);this.color.setXYZW(n,q.r,q.g,q.b,a);n++}
    this.geo.instanceCount=n;this.mesh.visible=n>0;if(n)for(const a of [this.pos,this.axis,this.shape,this.color]){a.clearUpdateRanges();a.addUpdateRange(0,n*a.itemSize);a.needsUpdate=true}
  }
  dispose(){this.geo.dispose();(this.mesh.material as THREE.Material).dispose()}
}

/** Small tumbling solids with real bounces: shell casings and chips of wall. */
type Chunk={alive:boolean;age:number;life:number;p:THREE.Vector3;v:THREE.Vector3;q:THREE.Quaternion;w:THREE.Vector3;scale:number;rest:boolean;clinked:boolean};
class ChunkPool{
  readonly mesh:THREE.InstancedMesh;private items:Chunk[]=[];private next=0;private m=new THREE.Matrix4();private s=new THREE.Vector3();private dq=new THREE.Quaternion();private d=new THREE.Vector3();private hit:RayHit={distance:0,surface:'none',nx:0,ny:0,nz:0,gx:0,gz:0};
  constructor(geometry:THREE.BufferGeometry,material:THREE.Material,private max:number,private map:GameMap,private onClink?:(p:THREE.Vector3)=>void){this.mesh=new THREE.InstancedMesh(geometry,material,max);this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);this.mesh.frustumCulled=false;this.mesh.count=0;for(let i=0;i<max;i++)this.items.push({alive:false,age:0,life:0,p:new THREE.Vector3(),v:new THREE.Vector3(),q:new THREE.Quaternion(),w:new THREE.Vector3(),scale:1,rest:false,clinked:false})}
  add(p:THREE.Vector3,v:THREE.Vector3,scale:number,life:number,color?:THREE.Color){const i=this.next,it=this.items[i];this.next=(i+1)%this.max;it.alive=true;it.age=0;it.life=life;it.p.copy(p);it.v.copy(v);it.q.random();it.w.set(Math.random()-.5,Math.random()-.5,Math.random()-.5).multiplyScalar(44);it.scale=scale;it.rest=false;it.clinked=false;if(color)this.mesh.setColorAt(i,color)}
  update(dt:number){let any=false;this.items.forEach((c,i)=>{if(!c.alive){this.mesh.setMatrixAt(i,this.m.makeScale(0,0,0));return}any=true;c.age+=dt;if(c.age>c.life){c.alive=false}
    if(!c.rest){c.v.y-=12*dt;const travel=c.v.length()*dt;if(travel>1e-5){this.d.copy(c.v).normalize();const h=castWorld(this.map,c.p,this.d,travel+.012,this.hit);if(h.surface!=='none'){c.p.addScaledVector(this.d,Math.max(0,h.distance-.012));const into=c.v.x*h.nx+c.v.y*h.ny+c.v.z*h.nz;c.v.x-=h.nx*into*1.42;c.v.y-=h.ny*into*1.42;c.v.z-=h.nz*into*1.42;c.v.multiplyScalar(.68);c.w.multiplyScalar(.6);if(!c.clinked&&h.surface==='floor'){c.clinked=true;this.onClink?.(c.p)}if(h.ny>.5&&c.v.lengthSq()<.12){c.rest=true}}else c.p.addScaledVector(this.d,travel)}
      this.dq.set(c.w.x*dt*.5,c.w.y*dt*.5,c.w.z*dt*.5,1).normalize();c.q.premultiply(this.dq)}
    const k=c.scale*Math.min(1,(c.life-c.age)*2);this.mesh.setMatrixAt(i,this.m.compose(c.p,c.q,this.s.setScalar(Math.max(0,k))))});
    this.mesh.count=any?this.max:0;this.mesh.instanceMatrix.needsUpdate=any;if(this.mesh.instanceColor)this.mesh.instanceColor.needsUpdate=true}
}

const HOLES=96;
export class Effects{
  readonly group=new THREE.Group();private glow:QuadPool;private flash:QuadPool;private smoke:QuadPool;private shells:ChunkPool;private chips:ChunkPool;private holes:THREE.InstancedMesh;private holeNext=0;private lights:{light:THREE.PointLight;life:number;age:number;power:number}[]=[];private textures:THREE.Texture[];
  private a=new THREE.Vector3();private b=new THREE.Vector3();private c=new THREE.Vector3();private m=new THREE.Matrix4();
  constructor(private map:GameMap,brass:THREE.Material,rubble:THREE.Material,onClink:(p:THREE.Vector3)=>void,private rich:boolean,shared:Shared){
    const soft=spriteTexture('soft'),puff=spriteTexture('smoke'),burst=spriteTexture('flash'),hole=spriteTexture('hole');this.textures=[soft,puff,burst,hole];
    this.glow=new QuadPool(soft,true,420,map);this.flash=new QuadPool(burst,true,24,map);this.smoke=new QuadPool(puff,false,140,map,shared);
    this.shells=new ChunkPool(new THREE.CylinderGeometry(.0065,.0075,.032,8),brass,40,map,onClink);this.chips=new ChunkPool(new THREE.TetrahedronGeometry(.02),rubble,70,map);
    this.holes=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({map:hole,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-3,color:0x8a8a8a}),HOLES);this.holes.frustumCulled=false;for(let i=0;i<HOLES;i++)this.holes.setMatrixAt(i,this.m.makeScale(0,0,0));
    for(let i=0;i<3;i++){const light=new THREE.PointLight(0xffb060,0,13,1.7);this.lights.push({light,life:.07,age:9,power:0});this.group.add(light)}
    this.group.add(this.holes,this.glow.mesh,this.flash.mesh,this.smoke.mesh,this.shells.mesh,this.chips.mesh);
  }
  private light(p:THREE.Vector3,power:number,life:number,color=0xffb060){const l=this.lights.reduce((a,b)=>b.age/b.life>a.age/a.life?b:a);l.light.position.copy(p);l.light.color.set(color);l.age=0;l.life=life;l.power=power}
  muzzleFlash(p:THREE.Vector3,dir:THREE.Vector3,scale:number,firstPerson:boolean){
    const q=firstPerson?scale*.6:scale;this.flash.add({...xyz(p),life:.045,size:.34*q,r:9,g:5.6,b:2.6,fade:.6});this.flash.add({...xyz(p),life:.04,size:.5*q,mode:2,ax:dir.x,ay:dir.y,az:dir.z,stretch:.62*q,x:p.x+dir.x*.2*q,y:p.y+dir.y*.2*q,z:p.z+dir.z*.2*q,r:7,g:3.8,b:1.5,fade:.7});
    this.glow.add({...xyz(p),life:.06,size:1.1*q,r:1.6,g:.8,b:.3,a:.5});this.light(p,16*scale,.075);
    const n=this.rich?3:1;for(let i=0;i<n;i++){const k=.6+Math.random()*1.6;this.smoke.add({x:p.x+dir.x*.08,y:p.y+dir.y*.08,z:p.z+dir.z*.08,vx:dir.x*k+(Math.random()-.5)*.3,vy:dir.y*k+.25,vz:dir.z*k+(Math.random()-.5)*.3,drag:3.5,life:.55+Math.random()*.5,size:.07*scale,grow:.42,r:.42,g:.42,b:.44,a:firstPerson?.1:.18,spin:Math.random()-.5,fade:1.5})}
  }
  tracer(from:THREE.Vector3,to:THREE.Vector3,strong:boolean){
    const d=this.a.copy(to).sub(from),len=d.length();if(len<1.5)return;d.divideScalar(len);
    const speed=strong?320:210,seg=Math.min(len*.6,strong?9:4.5);this.glow.add({x:from.x+d.x*seg*.5,y:from.y+d.y*seg*.5,z:from.z+d.z*seg*.5,vx:d.x*speed,vy:d.y*speed,vz:d.z*speed,life:Math.max(.016,(len-seg)/speed),mode:2,ax:d.x,ay:d.y,az:d.z,stretch:seg,size:strong?.05:.028,r:5,g:3.4,b:1.6,a:1,fade:.15});
    if(strong)this.glow.add({x:(from.x+to.x)/2,y:(from.y+to.y)/2,z:(from.z+to.z)/2,life:.42,mode:2,ax:d.x,ay:d.y,az:d.z,stretch:len,size:.05,grow:.09,r:.5,g:.55,b:.62,a:.5,fade:1.6});
  }
  casing(p:THREE.Vector3,right:THREE.Vector3,velocity:THREE.Vector3,scale:number){this.c.copy(right).multiplyScalar(1.5+Math.random()*.9);this.c.y+=1.5+Math.random()*.7;this.c.add(velocity);this.c.x+=(Math.random()-.5)*.4;this.c.z+=(Math.random()-.5)*.4;this.shells.add(p,this.c,scale,5)}
  impact(p:THREE.Vector3,n:THREE.Vector3,surface:Surface|'player',industrial:boolean){
    if(surface==='none')return;const rnd=()=>Math.random()-.5,spray=(k:number,s:number)=>this.b.set(n.x*k+rnd()*s,n.y*k+rnd()*s+.4,n.z*k+rnd()*s);
    if(surface==='player'){
      for(let i=0;i<(this.rich?9:5);i++){const v=spray(1.6,3.4);this.smoke.add({...xyz(p),vx:v.x,vy:v.y,vz:v.z,gravity:7,drag:2,life:.28+Math.random()*.22,size:.035+Math.random()*.05,grow:.16,r:.3,g:.02,b:.025,a:.75,fade:1})}return;
    }
    const metal=industrial&&surface!=='floor',sparks=(metal?11:5)*(this.rich?1:.5);
    for(let i=0;i<sparks;i++){const v=spray(metal?3.4:2.2,metal?7:5);this.glow.add({...xyz(p),vx:v.x,vy:v.y+.8,vz:v.z,gravity:11,drag:1.2,life:.14+Math.random()*.36,mode:1,stretch:.022,size:.011+Math.random()*.008,r:6,g:3.1,b:1,fade:.7,bounce:true})}
    this.glow.add({x:p.x+n.x*.03,y:p.y+n.y*.03,z:p.z+n.z*.03,life:.07,size:.34,r:3.4,g:2,b:.9,a:.9});
    const tone=industrial?[.4,.42,.44]:surface==='crate'?[.42,.31,.2]:[.58,.5,.42];
    for(let i=0;i<(this.rich?4:2);i++){const v=spray(1.1,.8);this.smoke.add({x:p.x+n.x*.04,y:p.y+n.y*.04,z:p.z+n.z*.04,vx:v.x,vy:v.y*.6,vz:v.z,drag:3.2,gravity:-.15,life:.6+Math.random()*.6,size:.07+Math.random()*.06,grow:.5,r:tone[0],g:tone[1],b:tone[2],a:.4,spin:rnd(),fade:1.6})}
    for(let i=0;i<(this.rich?4:1);i++){const v=spray(2.1,3);this.chips.add(this.c.copy(p).addScaledVector(n,.03),v,.4+Math.random()*.9,2.4,new THREE.Color(tone[0]*.7,tone[1]*.7,tone[2]*.7))}
    const s=.09+Math.random()*.05,z=this.a.copy(n),x=this.b.set(Math.abs(n.y)>.5?1:0,Math.abs(n.y)>.5?0:1,0).cross(z).normalize(),y=this.c.copy(z).cross(x),t=Math.random()*6.28,cx=Math.cos(t),sx=Math.sin(t);
    this.m.set(x.x*cx+y.x*sx,y.x*cx-x.x*sx,z.x,p.x+n.x*.004,x.y*cx+y.y*sx,y.y*cx-x.y*sx,z.y,p.y+n.y*.004,x.z*cx+y.z*sx,y.z*cx-x.z*sx,z.z,p.z+n.z*.004,0,0,0,1).scale(new THREE.Vector3(s,s,s));this.holes.setMatrixAt(this.holeNext,this.m);this.holeNext=(this.holeNext+1)%HOLES;this.holes.instanceMatrix.needsUpdate=true;
  }
  /** Dust kicked up by landings and slides. */
  dust(x:number,y:number,z:number,amount:number,industrial:boolean){const k=industrial?.42:.5;for(let i=0;i<amount;i++){const a=Math.random()*6.28,s=.5+Math.random()*1.1;this.smoke.add({x:x+Math.cos(a)*.15,y:y+.05,z:z+Math.sin(a)*.15,vx:Math.cos(a)*s,vy:.2+Math.random()*.2,vz:Math.sin(a)*s,drag:3,life:.6+Math.random()*.4,size:.12,grow:.55,r:k,g:k*.95,b:k*.9,a:.16,fade:1.4})}}
  explosion(x:number,z:number){const p=new THREE.Vector3(x,1,z);this.light(p,420,.9,0xff8a3a);for(let i=0;i<70;i++){const a=Math.random()*6.28,u=Math.random(),s=5+Math.random()*13;this.glow.add({x,y:.6,z,vx:Math.cos(a)*s,vy:u*11,vz:Math.sin(a)*s,gravity:9,drag:1.4,life:.6+Math.random()*1,mode:1,stretch:.03,size:.035,r:8,g:3.6,b:1,bounce:true})}
    for(let i=0;i<26;i++){const a=Math.random()*6.28,s=1+Math.random()*5;this.glow.add({x,y:.8,z,vx:Math.cos(a)*s,vy:Math.random()*5,vz:Math.sin(a)*s,drag:3,life:.35+Math.random()*.4,size:.9,grow:4,r:3.4,g:1.4,b:.35,a:.8});this.smoke.add({x,y:.8,z,vx:Math.cos(a)*s*1.2,vy:1+Math.random()*3,vz:Math.sin(a)*s*1.2,drag:1.9,life:1.6+Math.random()*1.8,size:.8,grow:1.7,r:.09,g:.085,b:.08,a:.75,spin:Math.random()-.5,fade:1.2})}}
  update(dt:number){this.glow.update(dt);this.flash.update(dt);this.smoke.update(dt);this.shells.update(dt);this.chips.update(dt);for(const l of this.lights){l.age+=dt;const k=1-l.age/l.life;l.light.intensity=k>0?l.power*k*k:0}}
  dispose(){for(const p of [this.glow,this.flash,this.smoke])p.dispose();for(const p of [this.shells,this.chips]){p.mesh.geometry.dispose();p.mesh.dispose()}this.holes.geometry.dispose();(this.holes.material as THREE.Material).dispose();this.holes.dispose();this.textures.forEach(t=>t.dispose());this.lights.forEach(l=>l.light.dispose())}
}
const xyz=(p:THREE.Vector3)=>({x:p.x,y:p.y,z:p.z});
