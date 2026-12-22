/** Third-person player model: one rigid-skinned mesh, animated procedurally. */
import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import type {WeaponId} from '../../shared/types';
import {buildWeapon,disposeWeapon,type WeaponMaterials,type WeaponModel} from './weapons';

const BONES=['hips','torso','head','upperL','foreL','upperR','foreR','thighL','shinL','thighR','shinR'] as const;
type Bone=typeof BONES[number];
const THIGH=.43,SHIN=.42,UPPER=.29,FORE=.27,HIP=.93;
/** Bind-pose joints. Limbs hang straight down. */
const JOINT:Record<Bone,[Bone|null,number,number,number]>={hips:[null,0,HIP,0],torso:['hips',0,.08,0],head:['torso',0,.55,-.01],upperL:['torso',-.215,.44,0],foreL:['upperL',0,-UPPER,0],upperR:['torso',.215,.44,0],foreR:['upperR',0,-UPPER,0],thighL:['hips',-.105,-.03,0],shinL:['thighL',0,-THIGH,0],thighR:['hips',.105,-.03,0],shinR:['thighR',0,-THIGH,0]};

const geometries=new Map<string,{body:THREE.BufferGeometry;visor:THREE.BufferGeometry}>();
function soldierGeometry(team:'red'|'blue'){
  const cached=geometries.get(team);if(cached)return cached;
  const parts:THREE.BufferGeometry[]=[],world:Partial<Record<Bone,THREE.Vector3>>={};
  for(const b of BONES){const [p,x,y,z]=JOINT[b];world[b]=new THREE.Vector3(x,y,z).add(p?world[p]!:new THREE.Vector3())}
  const c=(hex:number)=>new THREE.Color(hex),cloth=c(team==='red'?0x54483a:0x44505c),clothDark=c(team==='red'?0x3c332b:0x303a46),vest=c(team==='red'?0x96342e:0x2a66a0),gear=c(0x3a4044),boot=c(0x2a2d30),skin=c(0xb98a6c),shell=c(team==='red'?0x84352f:0x305e88),strap=c(0x5c5d54);
  const add=(bone:Bone,g:THREE.BufferGeometry,color:THREE.Color,x=0,y=0,z=0,rx=0,ry=0,rz=0)=>{const n=g.index?g.toNonIndexed():g;for(const a of Object.keys(n.attributes))if(a!=='position'&&a!=='normal')n.deleteAttribute(a);const o=world[bone]!;n.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx,ry,rz)).setPosition(o.x+x,o.y+y,o.z+z));
    const k=n.attributes.position.count,i=BONES.indexOf(bone),si=new Uint16Array(k*4),sw=new Float32Array(k*4),col=new Float32Array(k*3);for(let v=0;v<k;v++){si[v*4]=i;sw[v*4]=1;col[v*3]=color.r;col[v*3+1]=color.g;col[v*3+2]=color.b}
    n.setAttribute('skinIndex',new THREE.BufferAttribute(si,4));n.setAttribute('skinWeight',new THREE.BufferAttribute(sw,4));n.setAttribute('color',new THREE.BufferAttribute(col,3));parts.push(n)};
  const box=(x:number,y:number,z:number,r=.02)=>new RoundedBoxGeometry(x,y,z,2,Math.min(r,x/2.1,y/2.1,z/2.1)),limb=(top:number,bottom:number,len:number)=>{const g=new THREE.CapsuleGeometry(1,len,4,10),p=g.attributes.position;for(let i=0;i<p.count;i++){const y=p.getY(i),t=THREE.MathUtils.clamp(.5-y/len,0,1),r=top+(bottom-top)*t,over=Math.max(0,Math.abs(y)-len/2);p.setXYZ(i,p.getX(i)*r,Math.sign(y)*(Math.min(Math.abs(y),len/2)+over*r)-len/2,p.getZ(i)*r)}g.computeVertexNormals();return g};
  // Pelvis, belt and legs.
  add('hips',box(.33,.22,.23,.07),clothDark,0,.0,0);add('hips',box(.36,.065,.26,.02),gear,0,.075,0);for(const s of [-1,1]){add('hips',box(.09,.12,.07),strap,s*.13,.04,-.13);add('hips',box(.06,.13,.12),gear,s*.2,.02,.02)}
  for(const s of ['L','R'] as const){const k=s==='L'?-1:1;add(`thigh${s}`,limb(.092,.072,THIGH),cloth);add(`thigh${s}`,box(.05,.15,.13),strap,k*.085,-.16,0);add(`shin${s}`,limb(.07,.05,SHIN-.06),cloth);add(`shin${s}`,box(.11,.13,.07,.03),gear,0,-.02,-.055);add(`shin${s}`,box(.115,.2,.13,.04),boot,0,-.33,.0);add(`shin${s}`,box(.11,.09,.27,.035),boot,0,-.43,-.055)}
  // Chest rig.
  add('torso',box(.36,.5,.22,.09),cloth,0,.24,0);add('torso',box(.41,.36,.29,.05),vest,0,.3,0);add('torso',box(.36,.1,.27,.04),clothDark,0,.09,0);for(const x of [-.12,0,.12]){add('torso',box(.1,.15,.06,.015),gear,x,.17,-.165);add('torso',box(.09,.03,.065,.01),strap,x,.25,-.165)}
  add('torso',box(.24,.1,.03,.01),shell,0,.38,-.155);add('torso',box(.05,.12,.05,.01),gear,-.15,.41,-.15);add('torso',new THREE.CylinderGeometry(.005,.005,.2,5),gear,-.165,.55,-.13);add('torso',box(.3,.36,.15,.04),gear,0,.29,.2);add('torso',box(.24,.13,.06,.02),strap,0,.2,.29);add('torso',box(.33,.09,.1,.04),strap,0,.09,.2);for(const s of [-1,1])add('torso',box(.075,.06,.28,.02),strap,s*.13,.475,.01);add('torso',new THREE.CylinderGeometry(.062,.075,.12,10),clothDark,0,.52,0);
  // Head and helmet.
  add('head',new THREE.SphereGeometry(.105,14,12).scale(.92,1.12,1),skin,0,.12,-.005);add('head',box(.165,.1,.12,.04),gear,0,.06,-.055);add('head',new THREE.SphereGeometry(.142,18,12,0,Math.PI*2,0,Math.PI*.56).scale(.95,1,1.08),shell,0,.135,.005);add('head',box(.25,.03,.29,.014),shell,0,.12,-.01);for(const s of [-1,1])add('head',new THREE.CylinderGeometry(.045,.045,.045,12),gear,s*.125,.1,.01,0,0,Math.PI/2);add('head',box(.06,.05,.04,.01),gear,0,.235,-.12);
  // Arms.
  for(const s of ['L','R'] as const){const k=s==='L'?-1:1;add(`upper${s}`,limb(.066,.052,UPPER),cloth);add(`upper${s}`,box(.12,.14,.14,.04),vest,k*.018,-.045,0);add(`fore${s}`,limb(.05,.038,FORE-.03),cloth);add(`fore${s}`,box(.085,.06,.085,.03),gear,0,-.02,.012);add(`fore${s}`,box(.075,.1,.09,.03),boot,0,-FORE-.015,0)}
  const body=mergeGeometries(parts);parts.forEach(p=>p.dispose());
  const visor=new RoundedBoxGeometry(.185,.052,.06,2,.02);visor.translate(0,.128,-.112);
  const made={body,visor};geometries.set(team,made);return made;
}

/** Two-bone reach: rotates `upper`/`fore` so the limb's end lands on `target` (in the parent's space). */
const _d=new THREE.Vector3(),_axis=new THREE.Vector3(),_q=new THREE.Quaternion(),_down=new THREE.Vector3(0,-1,0),_pole=new THREE.Vector3(),_elbow=new THREE.Vector3(),_a=new THREE.Vector3();
function reach(upper:THREE.Bone,fore:THREE.Bone,target:THREE.Vector3,pole:THREE.Vector3,l1:number,l2:number){
  _d.copy(target).sub(upper.position);const dist=THREE.MathUtils.clamp(_d.length(),.08,l1+l2-.004);_d.normalize();
  const along=(l1*l1-l2*l2+dist*dist)/(2*dist),out=Math.sqrt(Math.max(0,l1*l1-along*along));
  _pole.copy(pole).addScaledVector(_d,-pole.dot(_d)).normalize();
  _elbow.copy(_d).multiplyScalar(along).addScaledVector(_pole,out);
  upper.quaternion.setFromUnitVectors(_down,_a.copy(_elbow).normalize());
  _axis.copy(_d).multiplyScalar(dist).sub(_elbow).normalize().applyQuaternion(_q.copy(upper.quaternion).invert());
  fore.quaternion.setFromUnitVectors(_down,_axis);
}

export type Pose={x:number;y:number;z:number;yaw:number;pitch:number;crouch:number;vx:number;vz:number;airborne:boolean;ads:boolean;reloading:boolean};
const damp=(a:number,b:number,k:number,dt:number)=>a+(b-a)*(1-Math.exp(-k*dt));
const poleL=new THREE.Vector3(-.7,-1,.2),poleR=new THREE.Vector3(.8,-1,.3);

export class Soldier{
  readonly root=new THREE.Group();
  private mesh:THREE.SkinnedMesh;private visor:THREE.Mesh;private bone={} as Record<Bone,THREE.Bone>;private gun:WeaponModel|null=null;private gunId:WeaponId|null=null;private gunHold=new THREE.Group();private skeleton:THREE.Skeleton;
  private stride=0;private speed=0;private lean=0;private leanF=0;private kick=0;private air=0;private crouch=0;private reload=0;private ads=0;private twist=0;
  private fall=-1;private fallAxis=new THREE.Vector3(1,0,0);private fallYaw=0;private spin=0;private tmp=new THREE.Vector3();private tmp2=new THREE.Vector3();
  /** Fires with each foot plant so the caller can play a positioned sound. */
  onStep:(()=>void)|null=null;

  constructor(readonly team:'red'|'blue',material:THREE.Material,visorMaterial:THREE.Material,private weaponMaterials:WeaponMaterials){
    const g=soldierGeometry(team);for(const b of BONES){const [p,x,y,z]=JOINT[b],bone=new THREE.Bone();bone.position.set(x,y,z);this.bone[b]=bone;if(p)this.bone[p].add(bone)}
    this.mesh=new THREE.SkinnedMesh(g.body,material);this.mesh.add(this.bone.hips);this.root.add(this.mesh);this.mesh.updateMatrixWorld(true);this.skeleton=new THREE.Skeleton(BONES.map(b=>this.bone[b]));this.mesh.bind(this.skeleton,new THREE.Matrix4());
    this.mesh.castShadow=this.mesh.receiveShadow=true;this.mesh.boundingSphere=new THREE.Sphere(new THREE.Vector3(0,.9,0),1.7);
    this.visor=new THREE.Mesh(g.visor,visorMaterial);this.bone.head.add(this.visor);this.bone.torso.add(this.gunHold);
  }
  setWeapon(id:WeaponId){if(this.gunId===id)return;if(this.gun){this.gunHold.remove(this.gun.root);disposeWeapon(this.gun)}this.gunId=id;this.gun=buildWeapon(id,this.weaponMaterials);this.gun.root.traverse(o=>{o.castShadow=true});this.gunHold.add(this.gun.root)}
  shoot(){this.kick=1}
  /** World position of the muzzle, for flashes and tracers. */
  muzzle(out:THREE.Vector3){return this.gun?this.gun.root.localToWorld(out.copy(this.gun.muzzle)):out.copy(this.root.position).setY(this.root.position.y+1.4)}
  die(dx:number,dz:number){this.fall=0;this.fallYaw=this.root.rotation.y;const len=Math.hypot(dx,dz)||1;this.fallAxis.set(dz/len,0,-dx/len).applyAxisAngle(new THREE.Vector3(0,1,0),-this.fallYaw);this.spin=(Math.random()-.5)*.9}
  revive(){this.fall=-1;this.mesh.position.set(0,0,0);this.mesh.quaternion.identity();this.gunHold.visible=true}
  get dead(){return this.fall>=0}

  update(p:Pose,dt:number,time:number){
    const B=this.bone,sin=Math.sin(p.yaw),cos=Math.cos(p.yaw),fwd=p.vx*sin-p.vz*cos,side=p.vx*cos+p.vz*sin,speed=Math.hypot(p.vx,p.vz);
    if(this.fall>=0){this.updateFall(dt);return}
    this.root.position.set(p.x,p.y,p.z);this.root.rotation.y=-p.yaw;
    this.speed=damp(this.speed,speed,12,dt);this.crouch=damp(this.crouch,p.crouch,16,dt);this.air=damp(this.air,p.airborne?1:0,12,dt);this.ads=damp(this.ads,p.ads?1:0,12,dt);this.reload=damp(this.reload,p.reloading?1:0,9,dt);this.kick=damp(this.kick,0,16,dt);this.lean=damp(this.lean,side*.02,8,dt);this.leanF=damp(this.leanF,fwd*.022,8,dt);
    const move=Math.min(1,this.speed/2),run=THREE.MathUtils.clamp((this.speed-4)/3.3,0,1),before=this.stride;
    // Legs follow the direction of travel; running backwards plays the cycle in reverse.
    const back=fwd<-.3?-1:1;this.stride+=dt*back*this.speed*(2.35-run*.45);if(Math.floor(before/Math.PI)!==Math.floor(this.stride/Math.PI)&&move>.4&&this.air<.3)this.onStep?.();
    const travel=move>.05?Math.atan2(side*back,Math.abs(fwd)+.001):0;this.twist=damp(this.twist,THREE.MathUtils.clamp(travel,-1.1,1.1),10,dt);
    const c=this.crouch,swing=(.42+run*.36)*move*(1-c*.35)*(1-this.air),bob=Math.abs(Math.cos(this.stride))*.035*move*(1-this.air),breathe=Math.sin(time*1.7)*.006;
    // Crouching drops the hips; the knees are solved so the feet stay planted.
    const drop=c*.38+bob*.7+run*.02,reachDown=THIGH+SHIN-.0;B.hips.position.y=HIP-drop+this.air*.04;B.hips.position.z=c*.06;
    B.hips.rotation.set(-this.leanF*.5,-this.twist*.75,-this.lean*.6);
    for(const s of ['L','R'] as const){const ph=this.stride+(s==='L'?0:Math.PI),fz=-Math.sin(ph)*swing*.72,lift=Math.max(0,Math.cos(ph))*(.09+run*.14)*move*(1-this.air);
      const down=reachDown-drop-lift-this.air*(s==='L'?.24:.1),fore=-fz+(c*(s==='L'?.2:-.16))+this.air*(s==='L'?.14:-.16),len=Math.min(THIGH+SHIN-.002,Math.hypot(down,fore)),base=Math.atan2(fore,down),k=Math.acos(THREE.MathUtils.clamp((THIGH*THIGH+len*len-SHIN*SHIN)/(2*THIGH*len),-1,1)),bend=Math.PI-Math.acos(THREE.MathUtils.clamp((THIGH*THIGH+SHIN*SHIN-len*len)/(2*THIGH*SHIN),-1,1));
      B[`thigh${s}`].rotation.set(base+k,0,(s==='L'?-1:1)*(.05+c*.12));B[`shin${s}`].rotation.x=-bend}
    B.torso.rotation.set(-p.pitch*-.35-c*.3-run*.16-this.leanF*.4,this.twist*.75+(1-this.ads*.4)*-.22,this.lean*.9);B.torso.position.y=.08+breathe;
    B.head.rotation.set(p.pitch*.55+c*.3+run*.14,.18,-this.lean);
    // Weapon sits in the shoulder and follows the aim; hands are then solved onto it.
    const tilt=this.reload,low=run*(1-this.ads)*(p.reloading?0:1);
    this.gunHold.position.set(.12-this.ads*.05,.36+this.ads*.06-low*.09-tilt*.04,-.2+this.kick*.05+low*.02);
    this.gunHold.rotation.set(p.pitch*.72+c*.3+run*.15+this.kick*.09-low*.5+tilt*.28,.22*(1-this.ads*.4)+low*.75,tilt*.35+low*.1);
    if(this.gun){const g=this.gun;if(this.gunId==='pistol')this.gunHold.position.z-=.2;g.mag.position.y=-tilt*Math.max(0,Math.sin(time*5))*.12;this.gunHold.updateMatrix();
      reach(B.upperR,B.foreR,this.tmp.copy(g.grip).applyMatrix4(this.gunHold.matrix),poleR,UPPER,FORE+.02);
      this.tmp2.copy(g.support);if(tilt>.05)this.tmp2.lerp(this.tmp.set(-.02,-.16-Math.max(0,Math.sin(time*5))*.12,-.09),tilt);reach(B.upperL,B.foreL,this.tmp2.applyMatrix4(this.gunHold.matrix),poleL,UPPER,FORE+.02)}
  }
  private updateFall(dt:number){
    this.fall+=dt;const B=this.bone,t=Math.min(1,this.fall/.62),fall=t*t*(1.0+.0*t),bounce=this.fall>.62?Math.exp(-(this.fall-.62)*9)*Math.abs(Math.sin((this.fall-.62)*16))*.07:0,angle=(fall-bounce)*1.5,ease=Math.min(1,this.fall/.45);
    // Tip about the feet in the direction of the shot while the joints go slack.
    this.mesh.quaternion.setFromAxisAngle(this.fallAxis,angle);this.mesh.rotateY(this.spin*t);this.mesh.position.set(0,.12*t-.04*Math.sin(t*Math.PI),0);this.root.position.y=damp(this.root.position.y,0,this.fall>.1?7:0,dt);
    const k=1-Math.exp(-dt*7),lerp=(b:THREE.Bone,x:number,z:number)=>{b.quaternion.slerp(_q.setFromEuler(new THREE.Euler(x,0,z)),k)};
    lerp(B.thighL,.55*ease,-.16);lerp(B.shinL,-.9*ease,0);lerp(B.thighR,.12,.22);lerp(B.shinR,-.35*ease,0);lerp(B.torso,-.1,.1);lerp(B.head,.35,.3);lerp(B.upperL,.5,-1.0);lerp(B.foreL,.6,0);lerp(B.upperR,-.3,1.15);lerp(B.foreR,.5,0);B.hips.position.y=damp(B.hips.position.y,HIP-.1,5,dt);
    this.gunHold.position.y=damp(this.gunHold.position.y,.05,5,dt);
  }
  dispose(){if(this.gun)disposeWeapon(this.gun);this.skeleton.dispose();this.root.removeFromParent()}
}
