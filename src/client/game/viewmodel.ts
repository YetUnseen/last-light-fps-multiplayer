/** First-person weapon and arms: sway, bob, recoil springs, aiming, reloads and weapon changes. */
import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {WEAPONS,type WeaponId} from '../../shared/types';
import {buildWeapon,disposeWeapon,type WeaponMaterials,type WeaponModel} from './weapons';

const clamp01=(v:number)=>v<0?0:v>1?1:v,smooth=(a:number,b:number,v:number)=>{const t=clamp01((v-a)/(b-a));return t*t*(3-2*t)};
const damp=(a:number,b:number,k:number,dt:number)=>a+(b-a)*(1-Math.exp(-k*dt));
/** Damped spring; frame-rate independent enough at the sub-steps used below. */
class Spring{v=0;x=0;constructor(private k:number,private c:number){}step(dt:number,target=0){for(let i=0;i<2;i++){const h=dt/2;this.v+=((target-this.x)*this.k-this.v*this.c)*h;this.x+=this.v*h}return this.x}}

type Feel={hip:[number,number,number];adsZ:number;kick:number;climb:number;roll:number};
const FEEL:Record<WeaponId,Feel>={
  rifle:{hip:[.118,-.158,-.36],adsZ:-.17,kick:1.5,climb:2.1,roll:1.6},sniper:{hip:[.122,-.162,-.37],adsZ:-.16,kick:4.6,climb:6.5,roll:2},
  pistol:{hip:[.105,-.125,-.43],adsZ:-.38,kick:1.9,climb:6.2,roll:2.2},shotgun:{hip:[.12,-.158,-.38],adsZ:-.29,kick:5,climb:7,roll:2.6},smg:{hip:[.115,-.165,-.34],adsZ:-.18,kick:1.25,climb:1.6,roll:1.7},
};
export type ViewState={dt:number;time:number;speed:number;grounded:boolean;sprinting:boolean;sliding:boolean;crouch:number;ads:number;yawRate:number;pitchRate:number;strafe:number;vy:number};

function armGeometry(){
  const parts:THREE.BufferGeometry[]=[],add=(g:THREE.BufferGeometry,hex:number,m:THREE.Matrix4)=>{const n=g.index?g.toNonIndexed():g;for(const a of Object.keys(n.attributes))if(a!=='position'&&a!=='normal')n.deleteAttribute(a);n.applyMatrix4(m);const c=new THREE.Color(hex),k=n.attributes.position.count,col=new Float32Array(k*3);for(let i=0;i<k;i++)col.set([c.r,c.g,c.b],i*3);n.setAttribute('color',new THREE.BufferAttribute(col,3));parts.push(n)};
  const m=(x:number,y:number,z:number,rx=0,ry=0,rz=0)=>new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx,ry,rz)).setPosition(x,y,z);
  // Hand at the origin, forearm running back along +Z.
  add(new RoundedBoxGeometry(.062,.034,.078,3,.015),0x1d2023,m(0,0,.01));add(new RoundedBoxGeometry(.056,.016,.05,2,.007),0x34393b,m(0,.018,.008));
  for(let i=0;i<4;i++){const x=-.0225+i*.015;add(new THREE.CapsuleGeometry(.0082,.026,3,8),0x24282b,m(x,.006,-.036,Math.PI/2-.35));add(new THREE.CapsuleGeometry(.0078,.022,3,8),0x1d2023,m(x,-.012,-.05,.35));add(new RoundedBoxGeometry(.012,.007,.016,1,.003),0x3c4245,m(x,.02,-.026,.35))}
  add(new THREE.CapsuleGeometry(.0095,.034,3,8),0x24282b,m(-.036,-.004,-.012,Math.PI/2-.2,.45));
  add(new THREE.CylinderGeometry(.031,.028,.05,12),0x15181a,m(0,-.001,.065,Math.PI/2));add(new RoundedBoxGeometry(.05,.012,.03,1,.004),0x3c4245,m(0,.028,.066));
  const sleeve=new THREE.CylinderGeometry(.052,.035,.34,14,6);{const p=sleeve.attributes.position;for(let i=0;i<p.count;i++){const y=p.getY(i),k=1+Math.sin(y*70+Math.atan2(p.getX(i),p.getZ(i))*2)*.025;p.setX(i,p.getX(i)*k);p.setZ(i,p.getZ(i)*k)}sleeve.computeVertexNormals()}
  add(sleeve,0x39444b,m(0,-.002,.25,Math.PI/2));add(new RoundedBoxGeometry(.03,.012,.07,1,.004),0x2a3338,m(0,.045,.24));
  const g=mergeGeometries(parts);parts.forEach(p=>p.dispose());return g;
}

export class ViewModel{
  readonly root=new THREE.Group();private rig=new THREE.Group();private gun!:WeaponModel;private handL:THREE.Mesh;private handR:THREE.Mesh;private armGeo=armGeometry();
  id:WeaponId='rifle';private pending:WeaponId|null=null;private draw=0;
  private back=new Spring(260,22);private climb=new Spring(210,19);private roll=new Spring(180,15);private dip=new Spring(120,14);private swayX=0;private swayY=0;private tiltZ=0;private bob=0;private bobAmp=0;private run=0;private slide=0;private reloadStart=-1;private reloadTime=1;private boltAt=-1;private fidget=0;
  constructor(private materials:WeaponMaterials,arm:THREE.Material){this.root.add(this.rig);this.handL=new THREE.Mesh(this.armGeo,arm);this.handR=new THREE.Mesh(this.armGeo,arm);this.handR.scale.x=1;this.handL.scale.x=1;for(const h of [this.handL,this.handR]){h.frustumCulled=false;h.receiveShadow=true;this.rig.add(h)}this.equip('rifle')}
  private equip(id:WeaponId){if(this.gun){this.rig.remove(this.gun.root);disposeWeapon(this.gun)}this.id=id;this.gun=buildWeapon(id,this.materials);this.gun.root.traverse(o=>{(o as THREE.Mesh).receiveShadow=true});this.rig.add(this.gun.root)}
  select(id:WeaponId){if(id===(this.pending??this.id))return;this.pending=id;this.reloadStart=-1}
  /** Skips the animation, for respawns. */
  reset(id:WeaponId){this.pending=null;if(id!==this.id)this.equip(id);this.draw=0;this.reloadStart=-1;this.boltAt=-1}
  reload(time:number){this.reloadStart=time;this.reloadTime=WEAPONS[this.id].reload}
  cancelReload(){this.reloadStart=-1}
  get reloading(){return this.reloadStart>=0}
  fire(time:number,ads:number){const f=FEEL[this.id],k=1-ads*.45;this.back.v+=f.kick*k;this.climb.v+=f.climb*k*(this.id==='pistol'||this.id==='shotgun'||this.id==='sniper'?1:.8+Math.random()*.4);this.roll.v+=(Math.random()-.5)*2*f.roll*k;this.boltAt=time;this.reloadStart=-1}
  land(force:number){this.dip.v-=Math.min(2.2,force*.24)}
  jump(){this.dip.v-=.5}
  /** Muzzle position in the space of `root`'s parent (the camera). */
  muzzle(out:THREE.Vector3){return out.copy(this.gun.muzzle).applyMatrix4(this.gun.root.matrix).applyMatrix4(this.rig.matrix)}
  ejector(out:THREE.Vector3){return out.copy(this.gun.ejector).applyMatrix4(this.gun.root.matrix).applyMatrix4(this.rig.matrix)}

  update(s:ViewState){
    const {dt,time}=s,f=FEEL[this.id],g=this.gun,ads=s.ads,still=1-ads*.82;
    // Weapon swap: lower the old one, raise the new one.
    if(this.pending){this.draw=Math.min(1,this.draw+dt*9);if(this.draw>=1){this.equip(this.pending);this.pending=null}}else this.draw=Math.max(0,this.draw-dt*5.2);
    const lowered=smooth(0,1,this.draw);
    this.swayX=damp(this.swayX,THREE.MathUtils.clamp(-s.yawRate*.0105,-.06,.06),11,dt);this.swayY=damp(this.swayY,THREE.MathUtils.clamp(s.pitchRate*.009,-.045,.045),11,dt);this.tiltZ=damp(this.tiltZ,-s.strafe*.011,8,dt);
    const moving=s.grounded&&!s.sliding?Math.min(1,s.speed/5):0;this.bobAmp=damp(this.bobAmp,moving,9,dt);this.bob+=dt*(4.6+s.speed*.92);this.run=damp(this.run,s.sprinting&&s.speed>5.6&&!this.reloading&&this.draw===0?1:0,9,dt);this.slide=damp(this.slide,s.sliding?1:0,10,dt);
    const bx=Math.cos(this.bob)*this.bobAmp*still*(1+this.run*1.4),by=-Math.abs(Math.sin(this.bob))*this.bobAmp*still*(1+this.run*.8),breatheX=Math.sin(time*.9)*.0012*still,breatheY=Math.sin(time*1.55)*.0018*still;
    const back=this.back.step(dt),climb=this.climb.step(dt),roll=this.roll.step(dt),dip=this.dip.step(dt),fall=s.grounded?0:THREE.MathUtils.clamp(-s.vy*.0032,-.02,.03);this.fidget=damp(this.fidget,fall,8,dt);
    const p=this.rig.position,r=this.rig.rotation,crouch=s.crouch*(1-ads);
    p.set(THREE.MathUtils.lerp(f.hip[0],0,ads),THREE.MathUtils.lerp(f.hip[1],-g.sight,ads),THREE.MathUtils.lerp(f.hip[2],f.adsZ,ads));
    p.x+=bx*.0095+this.swayX*.42*still+breatheX+this.run*-.02-crouch*.008;p.y+=by*.0105+this.swayY*.42*still+breatheY+dip*.05*still+this.fidget*still-this.run*.028-lowered*.24-this.slide*.02;p.z+=back*(.62-ads*.2)+this.run*.03;
    r.set(climb*(1-ads*.55)*.62+this.swayY*1.1*still-this.run*.32+by*.012-lowered*.85+dip*.12*still,-this.swayX*1.2*still+this.run*.62+bx*.012+lowered*.2,this.tiltZ*still+roll*(1-ads*.5)*.35+this.run*.12+crouch*.07+this.slide*.24+bx*.008);

    // Hands, magazine and bolt.
    const gun=g.root;gun.position.set(0,0,0);gun.rotation.set(0,0,0);g.mag.position.set(0,0,0);g.mag.rotation.set(0,0,0);g.mag.visible=true;g.bolt.position.set(0,0,0);g.bolt.rotation.set(0,0,0);
    const L=this.handL,R=this.handR,pistol=this.id==='pistol';
    R.position.set(.004,g.grip.y-.004,g.grip.z+.018);R.rotation.set(1.02,-.18,-1.45);
    L.position.copy(g.support);L.rotation.set(pistol?.75:.32,pistol?.55:.62,pistol?1.3:Math.PI-.5);if(pistol)L.position.x-=.016;else{L.position.y-=.014;L.position.x-=.012}
    const since=this.boltAt<0?99:time-this.boltAt;
    if(this.id==='sniper'&&since<.95){const pull=smooth(.22,.4,since)-smooth(.55,.72,since),turn=smooth(.14,.24,since)-smooth(.7,.8,since),hand=smooth(.06,.2,since)-smooth(.78,.93,since);g.bolt.position.z=pull*.075;g.bolt.rotation.z=turn*.9;gun.rotation.z=hand*.14;gun.rotation.x=-hand*.03;R.position.lerp(new THREE.Vector3(.07,.06,.07+pull*.075),hand)}
    else if(this.id==='shotgun'&&since<.7){const pump=smooth(.2,.34,since)-smooth(.4,.56,since);g.bolt.position.z=pump*.085;L.position.z+=pump*.085;gun.rotation.x=pump*.05;gun.rotation.z=-pump*.06}
    else if(since<.09)g.bolt.position.z=(1-since/.09)*(pistol?.034:.022);

    if(this.reloadStart>=0){
      const t=(time-this.reloadStart)/this.reloadTime;if(t>=1){this.reloadStart=-1}
      else if(this.id==='shotgun'){
        const tilt=smooth(0,.12,t)-smooth(.84,.98,t);gun.rotation.z=tilt*-.55;gun.rotation.x=tilt*.2;gun.position.y=tilt*.02;const loop=clamp01((t-.12)/.68)*4,k=loop%1,feed=t>.12&&t<.8?smooth(0,.55,k)-smooth(.7,1,k):0,hand=tilt;
        L.position.lerp(new THREE.Vector3(-.03,-.17+feed*.135,.02-feed*.06),hand);g.mag.visible=t>.12&&t<.8&&k<.72;g.mag.position.set(L.position.x+.012,L.position.y+.055,.0);const rack=smooth(.86,.91,t)-smooth(.92,.97,t);g.bolt.position.z=rack*.085;
      }else{
        const tilt=smooth(0,.16,t)-smooth(.8,.97,t),out=smooth(.14,.28,t),inn=smooth(.44,.62,t),slap=smooth(.6,.64,t)-smooth(.64,.74,t),rack=smooth(.76,.83,t)-smooth(.86,.9,t),toMag=smooth(.04,.16,t)-smooth(.68,.78,t);
        gun.rotation.z=tilt*(pistol?.3:.42)-slap*.05;gun.rotation.x=tilt*.17+slap*.05;gun.rotation.y=tilt*.12;gun.position.set(-tilt*.035,tilt*.062+slap*.012,tilt*.015);
        const away=out-inn;g.mag.position.set(-away*.05,-away*.24,away*.05);g.mag.rotation.set(away*.5,0,-away*.5);g.mag.visible=away<.97;
        L.position.lerp(new THREE.Vector3(-.006,(pistol?-.115:-.17)-away*.24,pistol?.03:-.09+away*.05),toMag);L.rotation.z+=toMag*.3;
        if(this.id==='sniper'){g.bolt.position.z=rack*.075;g.bolt.rotation.z=rack*.9;R.position.lerp(new THREE.Vector3(.07,.06,.07+rack*.075),smooth(.72,.78,t)-smooth(.9,.96,t))}else{g.bolt.position.z=rack*(pistol?.034:.04);gun.rotation.z-=rack*.12}
      }
    }
    // Hands follow the gun's own rotation.
    gun.updateMatrix();for(const h of [L,R])h.position.applyMatrix4(gun.matrix);
    this.rig.updateMatrix();
  }
  dispose(){disposeWeapon(this.gun);this.armGeo.dispose()}
}
