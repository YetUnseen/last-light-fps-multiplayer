/** Runs a match on the client: input, prediction, interpolation, camera, effects and rendering. */
import * as THREE from 'three';
import {MAPS,atCell,type GameMap} from '../../shared/maps';
import {EQUIP_TIME,SPEED,STEP,BLOOM,eyeHeight,groundHeight,newMoveState,stepPlayer,weaponSpread,type MoveInput,type MoveState} from '../../shared/physics';
import {WEAPONS,type RoomPlayer,type ShotHit,type Snapshot,type WeaponId} from '../../shared/types';
import {GameAudio} from './audio';
import {Effects} from './effects';
import {buildEnvironment,buildLevel,prepareLighting,type Level} from './level';
import {newShared,probed,soldierSurface} from './materials';
import {Post} from './post';
import {Soldier} from './soldier';
import {levelSurfaces,spriteTexture} from './textures';
import {ViewModel} from './viewmodel';
import type {WeaponMaterials} from './weapons';

export type Quality='auto'|'low'|'medium'|'high';
export type Settings={sensitivity:number;fov:number;volume:number;quality:Quality};
type Preset={pixelRatio:number;samples:number;shadow:number;texture:number;bloom:boolean;effects:boolean;reflections:boolean};
const PRESETS:Record<Exclude<Quality,'auto'>,Preset>={
  low:{pixelRatio:1,samples:0,shadow:1024,texture:512,bloom:false,effects:false,reflections:false},
  medium:{pixelRatio:1.25,samples:2,shadow:1536,texture:1024,bloom:true,effects:true,reflections:false},
  high:{pixelRatio:1.5,samples:4,shadow:2048,texture:1024,bloom:true,effects:true,reflections:true},
};
/** Remote players are drawn this far in the past so there are always two updates to blend between. */
const INTERPOLATION_MS=110;
const ZOOM:Record<WeaponId,number>={rifle:1.42,sniper:4.4,pistol:1.22,shotgun:1.16,smg:1.3},ADS_SPEED:Record<WeaponId,number>={rifle:11,sniper:8,pistol:15,shotgun:12,smg:14};
/** View kick per shot in radians: up, and random sideways. */
const RECOIL:Record<WeaponId,[number,number]>={rifle:[.0098,.0042],sniper:[.05,.008],pistol:[.021,.006],shotgun:[.046,.012],smg:[.0068,.005]};
const ORDER:WeaponId[]=['rifle','sniper','pistol','shotgun','smg'];
const damp=(a:number,b:number,k:number,dt:number)=>a+(b-a)*(1-Math.exp(-k*dt)),clamp=THREE.MathUtils.clamp;
const round=(v:number,k:number)=>Math.round(v*k)/k;

type Sample={t:number;p:RoomPlayer};
type Remote={soldier:Soldier;samples:Sample[];life:number;alive:boolean;vx:number;vz:number;x:number;y:number;z:number;yaw:number;tag:THREE.Sprite|null;name:string};
/** Values the HUD reads every frame, outside React. */
export type HudState={spread:number;ads:number;scoped:boolean;hitAt:number;hitHead:boolean;killAt:number;hurt:{x:number;z:number;at:number}[];yaw:number;x:number;z:number;reloadStart:number;reloadTime:number;mag:number;weapon:WeaponId;fps:number;respawnAt:number;sprint:boolean};

export class Game{
  readonly hud:HudState={spread:0,ads:0,scoped:false,hitAt:-9e9,hitHead:false,killAt:-9e9,hurt:[],yaw:0,x:0,z:0,reloadStart:-1,reloadTime:1,mag:0,weapon:'rifle',fps:60,respawnAt:0,sprint:false};
  /** Called when the mouse is captured or released. */
  onLock:((locked:boolean)=>void)|null=null;
  private map:GameMap;private industrial:boolean;private renderer:THREE.WebGLRenderer;private scene=new THREE.Scene();private camera:THREE.PerspectiveCamera;private mirror=new THREE.PerspectiveCamera();private reflection:THREE.WebGLRenderTarget|null=null;private post:Post;private level:Level;private shared=newShared();private env:THREE.WebGLRenderTarget;private preset:Preset;private effects:Effects;private audio:GameAudio;private view:ViewModel;private viewRoot=new THREE.Group();
  private soldierMaterial:Record<'red'|'blue',THREE.MeshStandardMaterial>;private visor:Record<'red'|'blue',THREE.MeshBasicMaterial>;private gunMaterials:WeaponMaterials;private materials:THREE.Material[]=[];private blobs:THREE.InstancedMesh;private blobTexture:THREE.Texture;
  private remotes=new Map<string,Remote>();private snap:Snapshot;private me:RoomPlayer|null=null;private offset=-Infinity;private bomb:THREE.Group;private bombLight:THREE.Mesh;private bombState='carried';private nextBeep=0;
  private move:MoveState=newMoveState(0,0);private prev={x:0,y:0,z:0};private error=new THREE.Vector3();private seq=0;private pending:{seq:number;input:MoveInput}[]=[];private outgoing:number[][]=[];private acc=0;private life=-1;
  private yaw=0;private pitch=0;private recoil={pitch:0,yaw:0,toPitch:0,toYaw:0};private keys=new Set<string>();private fireHeld=false;private aimHeld=false;private locked=false;private touch=false;private weapon:WeaponId='rifle';private lastWeapon:WeaponId='pistol';private weaponPendingUntil=0;private equipUntil=0;private nextFire:Partial<Record<WeaponId,number>>={};private bloom=0;private shotsInFlight:number[]=[];private ads=0;private lastShot=-9;private emptyClick=0;
  private touchMove:{id:number;x:number;y:number;dx:number;dy:number}|null=null;private touchLook:{id:number;x:number;y:number}|null=null;private touchAim=false;private touchJump=false;
  private last=performance.now();private raf=0;private time=0;private stride=0;private bobAmp=0;private camRoll=0;private camDip=0;private camDipV=0;private fovKick=0;private eye=1.6;private yawRate=0;private pitchRate=0;private deadAt=0;private deadYaw=0;private damage=0;private shake=0;private wasSliding=false;
  private scale=1;private frameAvg=16;private slowFor=0;private fastFor=0;private raiseDelay=4;private frame=0;private shadowEvery=1;private disposed=false;
  private abort=new AbortController();private v1=new THREE.Vector3();private v2=new THREE.Vector3();private v3=new THREE.Vector3();

  constructor(private host:HTMLElement,snapshot:Snapshot,private selfId:string,private socket:WebSocket|null,private settings:Settings){
    this.snap=snapshot;this.map=MAPS[snapshot.map]||MAPS.industrial;this.industrial=this.map.id==='industrial';
    const renderer=this.renderer=new THREE.WebGLRenderer({antialias:false,powerPreference:'high-performance',stencil:false});this.preset=PRESETS[this.pickQuality()];
    renderer.toneMapping=THREE.NoToneMapping;renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFShadowMap;renderer.shadowMap.autoUpdate=false;renderer.setPixelRatio(1);host.prepend(renderer.domElement);
    this.camera=new THREE.PerspectiveCamera(settings.fov,1,.06,260);this.camera.rotation.order='YXZ';this.mirror.rotation.order='YXZ';this.camera.layers.enable(1);
    this.env=buildEnvironment(renderer,this.map.id);this.scene.environment=this.env.texture;
    this.level=buildLevel(this.map,this.shared,{textureSize:this.preset.texture,anisotropy:Math.min(8,renderer.capabilities.getMaxAnisotropy()),shadowMap:this.preset.shadow,effects:this.preset.effects});this.scene.add(this.level.group);this.scene.fog=this.level.fog;
    this.post=new Post(renderer,this.preset.samples,this.preset.bloom,this.level.exposure,this.level.grade);
    if(this.preset.reflections){this.reflection=new THREE.WebGLRenderTarget(4,4,{type:THREE.HalfFloatType,generateMipmaps:true,minFilter:THREE.LinearMipmapLinearFilter});this.shared.reflection.value=this.reflection.texture;this.shared.reflectionStrength.value=1}
    else{const black=new THREE.DataTexture(new Uint8Array([0,0,0,255]),1,1);black.needsUpdate=true;this.shared.reflection.value=black}

    const track=<T extends THREE.Material>(m:T)=>{this.materials.push(m);return m},gun=(view:boolean):WeaponMaterials=>{const accent=this.map.palette.accent;return{metal:track(probed(new THREE.MeshStandardMaterial({color:0x6a7377,metalness:.62,roughness:.36,vertexColors:true}),this.shared,view)),polymer:track(probed(new THREE.MeshStandardMaterial({color:0x3a4144,metalness:.05,roughness:.55,vertexColors:true}),this.shared,view)),accent:track(probed(new THREE.MeshStandardMaterial({color:accent,metalness:.3,roughness:.4,vertexColors:true,emissive:accent,emissiveIntensity:.18}),this.shared,view)),dot:track(probed(new THREE.MeshStandardMaterial({color:0,emissive:0xff2818,emissiveIntensity:9}),this.shared,view)),glass:track(probed(new THREE.MeshStandardMaterial({color:0x7fd8ff,metalness:0,roughness:.05,transparent:true,opacity:.16,depthWrite:false}),this.shared,view))}};
    this.gunMaterials=gun(false);const viewGun=gun(true),arm=track(probed(new THREE.MeshStandardMaterial({vertexColors:true,roughness:.8,metalness:.05}),this.shared,true));
    this.soldierMaterial={red:track(soldierSurface(0xb0402c,this.shared)),blue:track(soldierSurface(0x2f6cb0,this.shared))};
    this.visor={red:track(new THREE.MeshBasicMaterial({color:new THREE.Color(0xff4030).multiplyScalar(2.6)})),blue:track(new THREE.MeshBasicMaterial({color:new THREE.Color(0x3aa8ff).multiplyScalar(2.6)}))};
    this.view=new ViewModel(viewGun,arm);this.viewRoot.add(this.view.root);this.camera.add(this.viewRoot);this.viewRoot.traverse(o=>o.layers.set(1));this.scene.add(this.camera);
    this.audio=new GameAudio(this.industrial);this.audio.setVolume(settings.volume);
    const brass=track(probed(new THREE.MeshStandardMaterial({color:0xd9a441,metalness:.95,roughness:.28}),this.shared)),rubble=track(probed(new THREE.MeshStandardMaterial({color:0xffffff,roughness:.95}),this.shared));
    this.effects=new Effects(this.map,brass,rubble,p=>this.audio.play('casing',{gain:.14,at:p}),this.preset.effects,this.shared);this.scene.add(this.effects.group);
    this.blobTexture=spriteTexture('soft');this.blobs=new THREE.InstancedMesh(new THREE.PlaneGeometry(1.15,1.15).rotateX(-Math.PI/2),track(new THREE.MeshBasicMaterial({map:this.blobTexture,color:0,transparent:true,opacity:.75,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1})),12);this.blobs.frustumCulled=false;this.blobs.count=0;this.scene.add(this.blobs);
    this.bomb=new THREE.Group();{const m=(c:number,e=0)=>track(probed(new THREE.MeshStandardMaterial({color:c,roughness:.5,metalness:.4,emissive:c,emissiveIntensity:e}),this.shared)),part=(w:number,h:number,d:number,x:number,y:number,z:number,mat:THREE.Material)=>{const b=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);b.position.set(x,y,z);b.castShadow=true;this.bomb.add(b);return b};part(.5,.16,.34,0,.08,0,m(0x2a2f31));for(let i=0;i<3;i++)part(.12,.1,.3,-.15+i*.15,.2,0,m(0xa8783a));part(.2,.05,.14,0,.27,0,m(0x15181a));this.bombLight=part(.05,.03,.05,.05,.31,0,track(new THREE.MeshBasicMaterial({color:0xff2010})));this.bomb.visible=false;this.scene.add(this.bomb)}

    this.applySnapshot(snapshot);this.bindInput();this.setSocket(socket);this.resize();this.warmUp();
    this.raf=requestAnimationFrame(this.loop);
  }

  private pickQuality():Exclude<Quality,'auto'>{
    if(this.settings.quality!=='auto')return this.settings.quality;
    const gl=this.renderer.getContext(),info=gl.getExtension('WEBGL_debug_renderer_info'),gpu=String(info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):'');
    if(/swiftshader|llvmpipe|software|basic render/i.test(gpu))return'low';
    if(matchMedia('(pointer: coarse)').matches||(navigator.hardwareConcurrency||8)<=4||/intel.*(hd|uhd) graphics|mali|adreno [1-5]/i.test(gpu))return'medium';
    return'high';
  }
  /** Compiles every shader before the first frame so the opening seconds do not stutter. */
  private warmUp(){const dummy=new Soldier('red',this.soldierMaterial.red,this.visor.red,this.gunMaterials);dummy.setWeapon('rifle');this.scene.add(dummy.root);this.camera.updateMatrixWorld(true);this.renderer.compile(this.scene,this.camera);this.scene.remove(dummy.root);dummy.dispose()}

  /* ================================================================ network */

  setSocket(socket:WebSocket|null){this.socket?.removeEventListener('message',this.onMessage);this.socket=socket;socket?.addEventListener('message',this.onMessage);this.pending=[];this.outgoing=[]}
  setSettings(s:Settings){this.settings=s;this.audio.setVolume(s.volume)}
  private send(m:unknown){if(this.socket?.readyState===WebSocket.OPEN)this.socket.send(JSON.stringify(m))}
  private onMessage=(e:MessageEvent)=>{let m:any;try{m=JSON.parse(e.data)}catch{return}if(m.type==='snapshot')this.applySnapshot(m);else if(m.type==='event')this.onEvent(m.event)};

  private applySnapshot(s:Snapshot){
    const now=performance.now(),sample=s.t-now;
    // Track the least-delayed update; drift down slowly in case the route gets longer.
    this.offset=this.offset===-Infinity||Math.abs(sample-this.offset)>1500?sample:Math.max(sample,this.offset-.12);
    this.snap=s;const me=this.me=s.players.find(p=>p.id===this.selfId)??null;
    if(me){
      if(me.life!==this.life)this.spawn(me,s);
      else if(s.self&&me.alive)this.reconcile(s.self.ack,s.self.move);
      if(me.weapon!==this.weapon&&now>this.weaponPendingUntil){this.weapon=me.weapon;this.view.select(me.weapon)}
      if(!me.alive&&!this.deadAt){this.deadAt=this.time;this.deadYaw=this.yaw;this.hud.respawnAt=me.respawnAt}
      if(!me.reloading&&this.view.reloading&&now-this.hud.reloadStart>400&&me.ammo[this.weapon].mag===WEAPONS[this.weapon].mag)this.hud.reloadStart=-1;
    }
    const seen=new Set<string>();
    for(const p of s.players){if(p.id===this.selfId)continue;seen.add(p.id);let r=this.remotes.get(p.id);
      if(r&&(r.soldier.team!==p.team)){this.dropRemote(p.id);r=undefined}
      if(!r){const soldier=new Soldier(p.team,this.soldierMaterial[p.team],this.visor[p.team],this.gunMaterials);this.scene.add(soldier.root);const entry:Remote={soldier,samples:[],life:p.life,alive:p.alive,vx:0,vz:0,...p.position,yaw:p.yaw,tag:null,name:p.name};r=entry;soldier.onStep=()=>{const near=Math.hypot(entry.x-this.move.x,entry.z-this.move.z);if(near<22)this.audio.step({x:entry.x,y:entry.y+.1,z:entry.z},Math.hypot(entry.vx,entry.vz)>6?1:Math.hypot(entry.vx,entry.vz)<3.2?.22:.6)};this.remotes.set(p.id,r);if(!p.alive)soldier.die(0,1)}
      if(p.life!==r.life){r.life=p.life;r.samples=[];r.soldier.revive()}
      if(!p.alive&&!r.soldier.dead)r.soldier.die(Math.sin(p.yaw+Math.PI),-Math.cos(p.yaw+Math.PI));
      r.alive=p.alive;r.soldier.setWeapon(p.weapon);r.samples.push({t:s.t,p});if(r.samples.length>24)r.samples.shift();
      const ally=s.mode!=='ffa'&&me?.team===p.team;if(ally&&!r.tag)r.soldier.root.add(r.tag=this.nameTag(p.name,p.team));else if(!ally&&r.tag){this.disposeTag(r.tag);r.tag=null}
    }
    for(const id of [...this.remotes.keys()])if(!seen.has(id))this.dropRemote(id);
    const b=s.bomb;if(b.state!==this.bombState){if(b.state==='exploded'){this.effects.explosion(b.x,b.z);this.audio.play('boom',{gain:1.6,at:{x:b.x,y:1,z:b.z},wet:.8});this.shake=Math.max(0,1.4-Math.hypot(b.x-this.move.x,b.z-this.move.z)/28)}this.bombState=b.state}
    this.bomb.visible=s.mode==='defusal'&&(b.state==='planted'||b.state==='defused');if(this.bomb.visible)this.bomb.position.set(b.x,0,b.z);
  }
  private disposeTag(t:THREE.Sprite){t.material.map?.dispose();t.material.dispose();t.removeFromParent()}
  private dropRemote(id:string){const r=this.remotes.get(id);if(!r)return;if(r.tag)this.disposeTag(r.tag);r.soldier.dispose();this.remotes.delete(id)}
  private nameTag(name:string,team:'red'|'blue'){const c=document.createElement('canvas');c.width=256;c.height=48;const g=c.getContext('2d')!;g.font='700 30px "Barlow Condensed",sans-serif';g.textAlign='center';g.textBaseline='middle';g.shadowColor='#000';g.shadowBlur=6;g.fillStyle=team==='red'?'#ff9a93':'#9bd6ff';g.fillText(name.toUpperCase(),128,24);const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;const s=new THREE.Sprite(new THREE.SpriteMaterial({map:t,transparent:true,depthTest:false,depthWrite:false,fog:false,sizeAttenuation:false}));s.scale.set(.16,.03,1);s.position.y=2.12;s.renderOrder=20;return s}

  private spawn(me:RoomPlayer,s:Snapshot){
    // The server remembers the last command it ran, so a freshly created game must count on from there.
    if(s.self&&this.seq<=s.self.ack)this.seq=s.self.ack+1000;
    this.life=me.life;this.move={...(s.self?.move??newMoveState(me.position.x,me.position.z))};this.prev={x:this.move.x,y:this.move.y,z:this.move.z};this.error.set(0,0,0);this.pending=[];this.outgoing=[];this.acc=0;this.yaw=me.yaw;this.pitch=me.pitch;Object.assign(this.recoil,{pitch:0,yaw:0,toPitch:0,toYaw:0});
    this.deadAt=me.alive?0:this.time;this.weapon=me.weapon;this.view.reset(me.weapon);this.shotsInFlight=[];this.nextFire={};this.bloom=0;this.damage=0;this.hud.hurt=[];this.hud.reloadStart=-1;this.eye=eyeHeight(0);this.ads=0;
  }
  /** Rebuilds the predicted state from the server's answer plus the inputs it has not seen yet. */
  private reconcile(ack:number,state:MoveState){
    let drop=0;while(drop<this.pending.length&&this.pending[drop].seq<=ack)drop++;if(drop)this.pending.splice(0,drop);
    const next={...state};for(const c of this.pending)stepPlayer(this.map,next,c.input);
    const dx=this.move.x-next.x,dy=this.move.y-next.y,dz=this.move.z-next.z,off=Math.hypot(dx,dy,dz);
    if(off>1e-5){this.prev.x-=dx;this.prev.y-=dy;this.prev.z-=dz;if(off<2.5)this.error.add(this.v1.set(dx,dy,dz));else this.error.set(0,0,0)}
    this.move=next;
  }

  private onEvent(e:any){
    if(e.kind==='shot')this.onShot(e);
    else if(e.kind==='hurt'){this.damage=Math.min(1,this.damage+.25+e.amount/110);this.hud.hurt=[...this.hud.hurt.slice(-3),{x:e.from[0],z:e.from[2],at:performance.now()}];this.audio.play('hurt',{gain:.7});this.camDipV-=.35;this.recoil.toYaw+=(Math.random()-.5)*.012}
    else if(e.kind==='reload'){if(e.playerId===this.selfId)return;const r=this.remotes.get(e.playerId);if(r)this.audio.reload(e.weapon,WEAPONS[e.weapon as WeaponId].reload,{x:r.x,y:r.y+1.2,z:r.z})}
    else if(e.kind==='kill'){
      const killer=e.killerId===this.selfId?this.move:this.remotes.get(e.killerId),victim=this.remotes.get(e.victimId);
      if(victim){victim.alive=false;victim.soldier.die(killer?victim.x-killer.x:0,killer?victim.z-killer.z:1)}
      if(e.killerId===this.selfId){this.hud.killAt=performance.now();this.audio.play('kill',{gain:.4})}
      if(e.victimId===this.selfId&&killer){this.deadAt=this.time;this.deadYaw=Math.atan2(killer.x-this.move.x,-(killer.z-this.move.z))}
    }
  }
  private onShot(e:{playerId:string;weapon:WeaponId;from:[number,number,number];hits:ShotHit[];hit:boolean;headshot:boolean}){
    const mine=e.playerId===this.selfId,start=this.v1,end=this.v2,n=this.v3,remote=this.remotes.get(e.playerId);
    if(mine){this.shotsInFlight.shift();const ammo=this.me?.ammo[e.weapon];if(ammo)ammo.mag=Math.max(0,ammo.mag-1);this.viewToWorld(this.view.muzzle(start));
      if(e.hit){this.hud.hitAt=performance.now();this.hud.hitHead=e.headshot;this.audio.play(e.headshot?'hit-head':'hit',{gain:.42})}}
    else if(remote?.alive){remote.soldier.shoot();remote.soldier.muzzle(start);const dir=n.set(...e.hits[0].p).sub(start).normalize();this.effects.muzzleFlash(start,dir,e.weapon==='sniper'||e.weapon==='shotgun'?1.3:.9,false);this.audio.shot(e.weapon,{x:start.x,y:start.y,z:start.z},this.occluded(start));this.effects.casing(this.v3.copy(start).addScaledVector(dir,-.4),new THREE.Vector3(Math.cos(remote.yaw),0,Math.sin(remote.yaw)),new THREE.Vector3(remote.vx,0,remote.vz),1.3)}
    else start.set(...e.from);
    e.hits.forEach((h,i)=>{end.set(...h.p);this.effects.tracer(start,end,e.weapon==='sniper');n.set(...h.n);this.effects.impact(end,n,h.s,this.industrial);
      if(i===0||i===4){const near=end.distanceTo(this.camera.position)<26;if(near&&h.s!=='none')this.audio.play(h.s==='player'?'flesh':this.industrial?'ric-metal':'ric-stone',{gain:h.s==='player'?.8:.5,at:end,wet:.2})}});
    // A close miss is heard as it goes past.
    if(!mine){end.set(...e.hits[0].p);const line=this.v3.copy(end).sub(start),len=line.length();line.divideScalar(len||1);const t=clamp(this.camera.position.clone().sub(start).dot(line),0,len),gap=start.clone().addScaledVector(line,t).distanceTo(this.camera.position);if(t>1&&t<len-.4&&gap<1.4)this.audio.play('whizz',{gain:.5,rate:1.2})}
  }
  private occluded(p:THREE.Vector3){const d=p.distanceTo(this.camera.position);if(d<6)return false;const cx=this.camera.position.x,cz=this.camera.position.z;for(let i=1;i<8;i++){const t=i/8,x=cx+(p.x-cx)*t,z=cz+(p.z-cz)*t,g=this.map.rows[Math.floor(z/4+this.map.rows.length/2)]?.[Math.floor(x/4+this.map.rows[0].length/2)];if(g==='#')return true}return false}

  /* ================================================================ input */

  private bindInput(){
    const o={signal:this.abort.signal},el=this.renderer.domElement;
    document.addEventListener('pointerlockchange',()=>{this.locked=document.pointerLockElement===el;if(!this.locked){this.keys.clear();this.fireHeld=this.aimHeld=false}this.onLock?.(this.locked)},o);
    document.addEventListener('mousemove',e=>{if(!this.locked)return;this.look(e.movementX*.0022,e.movementY*.0022)},o);
    el.addEventListener('mousedown',e=>{this.audio.wake();if(!this.locked){this.capture();return}if(e.button===0)this.fireHeld=true;if(e.button===2)this.aimHeld=true},o);
    document.addEventListener('mouseup',e=>{if(e.button===0)this.fireHeld=false;if(e.button===2)this.aimHeld=false},o);
    el.addEventListener('contextmenu',e=>e.preventDefault(),o);
    el.addEventListener('wheel',e=>{if(this.locked)this.select(ORDER[(ORDER.indexOf(this.weapon)+(e.deltaY>0?1:4))%5])},{...o,passive:true});
    document.addEventListener('keydown',e=>{
      if((e.target as HTMLElement)?.tagName==='INPUT'||!this.locked)return;if(e.code!=='F5'&&e.code!=='F11'&&e.code!=='F12')e.preventDefault();if(e.repeat)return;this.keys.add(e.code);
      if(e.code==='KeyR')this.reload();else if(/^Digit[1-5]$/.test(e.code))this.select(ORDER[+e.code[5]-1]);else if(e.code==='KeyQ')this.select(this.lastWeapon);else if(e.code==='KeyE')this.send({type:'interact',active:true});
    },o);
    document.addEventListener('keyup',e=>{this.keys.delete(e.code);if(e.code==='KeyE')this.send({type:'interact',active:false})},o);
    window.addEventListener('blur',()=>{this.keys.clear();this.fireHeld=this.aimHeld=false},o);window.addEventListener('resize',()=>this.resize(),o);
    el.addEventListener('touchstart',e=>{this.touch=true;this.audio.wake();for(const t of Array.from(e.changedTouches)){if(t.clientX<innerWidth*.45&&!this.touchMove)this.touchMove={id:t.identifier,x:t.clientX,y:t.clientY,dx:0,dy:0};else if(!this.touchLook)this.touchLook={id:t.identifier,x:t.clientX,y:t.clientY}}},{...o,passive:true});
    el.addEventListener('touchmove',e=>{for(const t of Array.from(e.changedTouches)){if(this.touchLook?.id===t.identifier){this.look((t.clientX-this.touchLook.x)*.005,(t.clientY-this.touchLook.y)*.004);this.touchLook.x=t.clientX;this.touchLook.y=t.clientY}if(this.touchMove?.id===t.identifier){this.touchMove.dx=clamp((t.clientX-this.touchMove.x)/48,-1,1);this.touchMove.dy=clamp((this.touchMove.y-t.clientY)/48,-1,1)}}},{...o,passive:true});
    for(const name of ['touchend','touchcancel'] as const)el.addEventListener(name,e=>{for(const t of Array.from(e.changedTouches)){if(this.touchLook?.id===t.identifier)this.touchLook=null;if(this.touchMove?.id===t.identifier)this.touchMove=null}},o);
  }
  /** Asks for raw mouse input (no system acceleration) and falls back to the ordinary kind where that is missing. */
  capture(){
    this.audio.wake();const el=this.renderer.domElement,lock=(options?:{unadjustedMovement:boolean})=>{try{return(el.requestPointerLock as (o?:object)=>Promise<void>|undefined).call(el,options)}catch{return undefined/* not available, e.g. on touch devices */}};
    lock({unadjustedMovement:true})?.catch?.((e:Error)=>{if(e.name==='NotSupportedError')lock()?.catch?.(()=>{})});
  }
  /** On-screen buttons for touch devices. */
  touchButton(name:'fire'|'aim'|'jump'|'reload'|'swap',down:boolean){this.touch=true;this.audio.wake();if(name==='fire')this.fireHeld=down;else if(name==='jump')this.touchJump=down;else if(name==='aim'){if(down)this.touchAim=!this.touchAim}else if(down){if(name==='reload')this.reload();else this.select(ORDER[(ORDER.indexOf(this.weapon)+1)%5])}}
  private look(dx:number,dy:number){
    const zoom=Math.tan(this.camera.fov*Math.PI/360)/Math.tan(this.settings.fov*Math.PI/360),k=this.settings.sensitivity*Math.min(1,zoom);dx*=k;dy*=k;
    this.yaw+=dx;this.yawRate+=dx;this.pitchRate+=-dy;
    // Pulling down first cancels recoil, so the view does not sink when the spray stops.
    if(dy>0&&this.recoil.toPitch>0){const use=Math.min(dy,this.recoil.toPitch);this.recoil.toPitch-=use;this.recoil.pitch=Math.max(0,this.recoil.pitch-use);dy-=use}
    this.pitch=clamp(this.pitch-dy,-1.45,1.45);
  }
  private select(id:WeaponId){if(id===this.weapon||!this.me?.alive)return;this.lastWeapon=this.weapon;this.weapon=id;const now=performance.now();this.weaponPendingUntil=now+600;this.equipUntil=now+EQUIP_TIME*1000;this.bloom=0;this.hud.reloadStart=-1;this.shotsInFlight=[];this.view.select(id);this.audio.play('swap',{gain:.3});this.send({type:'weapon',weapon:id})}
  private magazine(){const now=performance.now();this.shotsInFlight=this.shotsInFlight.filter(t=>now-t<700);return Math.max(0,(this.me?.ammo[this.weapon].mag??0)-this.shotsInFlight.length)}
  private get reloading(){return this.hud.reloadStart>=0&&performance.now()-this.hud.reloadStart<this.hud.reloadTime*1000}
  private reload(){const a=this.me?.ammo[this.weapon];if(!a||!this.me?.alive||this.reloading||a.reserve<=0||this.magazine()>=WEAPONS[this.weapon].mag)return;this.hud.reloadStart=performance.now();this.hud.reloadTime=WEAPONS[this.weapon].reload;this.view.reload(this.time);this.audio.reload(this.weapon,this.hud.reloadTime,null);this.send({type:'reload'})}

  private readInput():MoveInput{
    const k=this.keys,on=(...c:string[])=>c.some(x=>k.has(x))?1:0,firing=this.fireHeld||this.time-this.lastShot<.22;
    const forward=clamp(on('KeyW','ArrowUp')-on('KeyS','ArrowDown')+(this.touchMove?.dy??0),-1,1),right=clamp(on('KeyD','ArrowRight')-on('KeyA','ArrowLeft')+(this.touchMove?.dx??0),-1,1);
    return{forward:round(forward,100),right:round(right,100),sprint:(!!on('ShiftLeft','ShiftRight')||(this.touchMove?.dy??0)>.95)&&!firing,crouch:!!on('KeyC','ControlLeft'),jump:!!on('Space')||this.touchJump,ads:(this.aimHeld||this.touchAim)&&!this.reloading,yaw:round(Math.atan2(Math.sin(this.yaw+this.recoil.yaw),Math.cos(this.yaw+this.recoil.yaw)),1e4)};
  }
  private aimPitch(){return clamp(this.pitch+this.recoil.pitch,-1.45,1.45)}
  private flush(){if(!this.outgoing.length)return;this.send({type:'input',life:this.life,seq:this.seq,cmds:this.outgoing});this.outgoing=[]}

  /* ================================================================ simulation */

  private simulate(input:MoveInput){
    const m=this.move,grounded=m.grounded,vy=m.vy;this.prev.x=m.x;this.prev.y=m.y;this.prev.z=m.z;stepPlayer(this.map,m,input);
    this.pending.push({seq:++this.seq,input});if(this.pending.length>120)this.pending.shift();
    this.outgoing.push([input.forward,input.right,(input.jump?1:0)|(input.crouch?2:0)|(input.sprint?4:0)|(input.ads?8:0),input.yaw,round(this.aimPitch(),1e4)]);if(this.outgoing.length>=2)this.flush();
    if(grounded&&!m.grounded&&m.vy>4){this.view.jump();this.audio.step(null,.8)}
    if(!grounded&&m.grounded&&vy<-2){const force=-vy;this.camDipV-=Math.min(2.4,force*.2);this.view.land(force);this.audio.play('land',{gain:Math.min(.5,force*.05)});if(force>5)this.effects.dust(m.x,m.y,m.z,6,this.industrial)}
    const sliding=m.slide>0;if(sliding&&!this.wasSliding){this.audio.play('slide',{gain:.5});this.effects.dust(m.x,m.y,m.z,8,this.industrial)}this.wasSliding=sliding;
  }
  private tryFire(){
    const now=performance.now(),id=this.weapon,w=WEAPONS[id];if(!this.fireHeld||!this.me?.alive||this.snap.status!=='match'||this.reloading||now<this.equipUntil||now<(this.nextFire[id]??0))return;
    if(this.magazine()<=0){if(now>this.emptyClick){this.emptyClick=now+320;this.audio.play('empty',{gain:.35});this.reload()}return}
    this.nextFire[id]=Math.max(now-12,this.nextFire[id]??0)+w.delay*1000;this.lastShot=this.time;this.shotsInFlight.push(now);this.hud.reloadStart=-1;
    this.flush();const pitch=round(this.aimPitch(),1e4),yaw=round(this.yaw+this.recoil.yaw,1e4);this.send({type:'shoot',weapon:id,life:this.life,yaw,pitch,t:Math.round(this.renderTime())});
    // Everything below is felt immediately; the hit itself is decided by the server.
    const b=BLOOM[id];this.bloom=Math.min(b.max,this.bloom+b.add);const [up,side]=RECOIL[id],calm=(1-this.ads*.22)*(1-this.move.crouch*.15);this.recoil.toPitch+=up*calm*(.85+Math.random()*.3);this.recoil.toYaw+=(Math.random()-.5)*2*side*calm;this.shake=Math.max(this.shake,id==='sniper'||id==='shotgun'?.22:.07);
    this.view.fire(this.time,this.ads);this.audio.shot(id,null);
    const dir=this.camera.getWorldDirection(new THREE.Vector3()),muzzle=this.viewToWorld(this.view.muzzle(new THREE.Vector3()));if(!(id==='sniper'&&this.ads>.9))this.effects.muzzleFlash(muzzle,dir,id==='sniper'||id==='shotgun'?1.25:id==='smg'?.75:.9,true);
    if(id!=='sniper'&&id!=='shotgun')this.eject();else setTimeout(()=>{if(!this.disposed)this.eject()},id==='sniper'?380:300);
  }
  private eject(){const right=new THREE.Vector3(Math.cos(this.yaw),0,Math.sin(this.yaw)),p=this.viewToWorld(this.view.ejector(new THREE.Vector3()));if(this.weapon!=='sniper'||this.ads<.9)this.effects.casing(p,right,new THREE.Vector3(this.move.vx*.8,0,this.move.vz*.8),this.weapon==='sniper'?1.5:this.weapon==='shotgun'?1.7:1)}
  /** The weapon is drawn with its own field of view; this finds the matching point in the world. */
  private viewToWorld(p:THREE.Vector3){const k=Math.tan(this.camera.fov*Math.PI/360)/Math.tan(VIEW_FOV*Math.PI/360);p.x*=k;p.y*=k;return p.applyMatrix4(this.camera.matrixWorld)}
  /** Server time currently shown for other players. */
  private renderTime(){return performance.now()+this.offset-INTERPOLATION_MS}

  private updateRemotes(dt:number){
    const t=this.renderTime();let blob=0;const m=new THREE.Matrix4();
    for(const r of this.remotes.values()){
      const s=r.samples;let i=s.length-1;while(i>0&&s[i].t>t)i--;const a=s[i],b=s[i+1];if(!a)continue;let x=a.p.position.x,y=a.p.position.y,z=a.p.position.z,yaw=a.p.yaw,pitch=a.p.pitch,tvx=0,tvz=0;
      if(b){const span=b.t-a.t||1,k=clamp((t-a.t)/span,0,1);x+=(b.p.position.x-x)*k;y+=(b.p.position.y-y)*k;z+=(b.p.position.z-z)*k;yaw+=Math.atan2(Math.sin(b.p.yaw-yaw),Math.cos(b.p.yaw-yaw))*k;pitch+=(b.p.pitch-pitch)*k;tvx=(b.p.position.x-a.p.position.x)/span*1000;tvz=(b.p.position.z-a.p.position.z)/span*1000}
      else if(t>a.t){const ahead=Math.min(.1,(t-a.t)/1000);x+=r.vx*ahead;z+=r.vz*ahead;tvx=t-a.t<150?r.vx:0;tvz=t-a.t<150?r.vz:0}
      if(r.alive){r.x=x;r.y=y;r.z=z;r.yaw=yaw;r.vx=damp(r.vx,tvx,14,dt);r.vz=damp(r.vz,tvz,14,dt)}
      const ground=groundHeight(this.map,x,z,y);r.soldier.update({x,y,z,yaw,pitch,crouch:a.p.crouched?1:0,vx:r.vx,vz:r.vz,airborne:y>ground+.12,ads:a.p.ads,reloading:a.p.reloading},dt,this.time);
      if(r.tag)r.tag.visible=r.alive;
      if(blob<12){const k=r.alive?Math.max(.2,1-(y-ground)*.7):1.35;this.blobs.setMatrixAt(blob++,m.makeScale(k,1,k).setPosition(r.x,ground+.014,r.z))}
    }
    this.blobs.count=blob;this.blobs.instanceMatrix.needsUpdate=true;
  }

  private updateCamera(dt:number){
    const m=this.move,c=this.camera,alpha=this.acc/STEP,x=this.prev.x+(m.x-this.prev.x)*alpha,y=this.prev.y+(m.y-this.prev.y)*alpha,z=this.prev.z+(m.z-this.prev.z)*alpha,alive=!!this.me?.alive;
    this.error.multiplyScalar(Math.exp(-14*dt));
    const speed=Math.hypot(m.vx,m.vz),sin=Math.sin(this.yaw),cos=Math.cos(this.yaw),strafe=m.vx*cos+m.vz*sin,moving=m.grounded&&m.slide<=0?Math.min(1,speed/SPEED.walk):0,sprinting=speed>SPEED.walk+.7&&m.grounded&&m.slide<=0;
    this.bobAmp=damp(this.bobAmp,moving*(1-this.ads*.8),9,dt);const before=this.stride;this.stride+=dt*(4.6+speed*.92);if(Math.floor(before/Math.PI)!==Math.floor(this.stride/Math.PI)&&moving>.25&&alive)this.audio.step(null,m.crouch>.5?.3:sprinting?1.1:.75);
    this.eye=damp(this.eye,eyeHeight(m.crouch),22,dt);this.camDipV+=(-this.camDip*150-this.camDipV*17)*dt;this.camDip+=this.camDipV*dt;this.camRoll=damp(this.camRoll,-strafe*.0028+(m.slide>0?.035:0),9,dt);this.shake=damp(this.shake,0,9,dt);
    const r=this.recoil,settle=this.time-this.lastShot>.09?1-Math.exp(-8.5*dt):0;r.toPitch-=r.toPitch*settle;r.toYaw-=r.toYaw*settle;r.pitch=damp(r.pitch,r.toPitch,38,dt);r.yaw=damp(r.yaw,r.toYaw,38,dt);
    const zoom=1+(ZOOM[this.weapon]-1)*this.ads;this.fovKick=damp(this.fovKick,alive?(sprinting?5:0)+(m.slide>0?8:0):0,8,dt);const half=Math.tan((this.settings.fov+this.fovKick*(1-this.ads))*Math.PI/360)/zoom,fov=Math.atan(half)*360/Math.PI;if(Math.abs(c.fov-fov)>.01){c.fov=fov;c.updateProjectionMatrix()}
    const bobY=-Math.abs(Math.sin(this.stride))*.034*this.bobAmp*(sprinting?1.35:1),bobX=Math.cos(this.stride)*.016*this.bobAmp,jx=(Math.random()-.5)*this.shake*.05,jy=(Math.random()-.5)*this.shake*.05;
    if(alive||!this.deadAt){
      c.position.set(x+this.error.x+cos*bobX,y+this.error.y+this.eye+bobY+this.camDip*.09,z+this.error.z+sin*bobX);
      c.rotation.set(this.aimPitch()+this.camDip*.03+jx,-(this.yaw+r.yaw)+jy,this.camRoll+bobX*.12);
    }else{
      // Killed: sink to the ground while turning towards whoever did it.
      const t=this.time-this.deadAt,k=1-Math.pow(1-Math.min(1,t/.75),2),turn=Math.atan2(Math.sin(this.deadYaw-this.yaw),Math.cos(this.deadYaw-this.yaw))*Math.min(1,t/1.1);
      const back=.0;c.position.set(m.x-Math.sin(this.yaw)*back,m.y+this.eye+(.34-this.eye)*k+Math.abs(Math.sin(t*9))*Math.exp(-t*5)*.08,m.z);c.rotation.set(this.pitch*(1-k)+.16*k,-(this.yaw+turn),.42*k);
    }
    c.updateMatrixWorld();
    const p=c.projectionMatrix;this.shared.viewProjection.value.copy(p);const f=1/Math.tan(VIEW_FOV*Math.PI/360);this.shared.viewProjection.value.elements[0]=f/c.aspect;this.shared.viewProjection.value.elements[5]=f;
    this.view.update({dt,time:this.time,speed,grounded:m.grounded,sprinting,sliding:m.slide>0,crouch:m.crouch,ads:this.ads,yawRate:this.yawRate/dt,pitchRate:this.pitchRate/dt,strafe,vy:m.vy});this.yawRate=this.pitchRate=0;
    this.hud.scoped=this.weapon==='sniper'&&this.ads>.86&&alive;this.viewRoot.visible=alive&&!this.hud.scoped;
    this.audio.listener(c.position,this.yaw);this.hud.sprint=sprinting;
  }

  private loop=(now:number)=>{
    if(this.disposed)return;this.raf=requestAnimationFrame(this.loop);
    const raw=(now-this.last)/1000;this.last=now;if(raw<=0)return;const dt=Math.min(.05,raw);this.time+=dt;this.frame++;this.shared.time.value=this.time;
    this.adapt(raw);
    const alive=!!this.me?.alive&&this.snap.status==='match';
    // Aim progress is linear with an eased feel from the weapon's own spring.
    const wantAds=alive&&(this.aimHeld||this.touchAim)&&!this.reloading&&performance.now()>this.equipUntil-120;this.ads=clamp(damp(this.ads,wantAds?1.04:-.04,ADS_SPEED[this.weapon],dt),0,1);
    if(alive){this.acc=Math.min(.25,this.acc+raw);while(this.acc>=STEP){this.acc-=STEP;this.simulate(this.readInput())}}else this.acc=0;
    this.bloom=Math.max(0,this.bloom-BLOOM[this.weapon].decay*dt);
    this.updateCamera(dt);this.tryFire();this.updateRemotes(dt);this.effects.update(dt);this.level.update(this.time,this.camera.position);
    this.damage=damp(this.damage,0,2.6,dt);
    if(this.bomb.visible){const left=this.snap.bomb.seconds,active=this.snap.bomb.state==='planted';if(active&&this.time>this.nextBeep){this.nextBeep=this.time+clamp(left/36,.14,1);this.audio.play('beep',{gain:.8,at:this.bomb.position,wet:.2})}const on=active&&this.nextBeep-this.time>clamp(left/36,.14,1)*.6;(this.bombLight.material as THREE.MeshBasicMaterial).color.setRGB(on?14:.3,on?1:.02,on?.5:active?.02:.02)}
    const h=this.hud,spread=weaponSpread(this.weapon,this.move,this.ads>.7,this.bloom);h.spread=damp(h.spread,spread/Math.tan(this.camera.fov*Math.PI/360)*innerHeight/2,20,dt);h.ads=this.ads;h.yaw=this.yaw;h.x=this.move.x;h.z=this.move.z;h.mag=this.magazine();h.weapon=this.weapon;
    this.render();
  };

  /* ================================================================ rendering */

  /** Lowers the internal resolution, then optional effects, until the frame rate holds. */
  private adapt(raw:number){
    if(raw>.4||document.hidden)return;this.frameAvg+=(raw*1000-this.frameAvg)*.05;this.hud.fps=1000/this.frameAvg;if(this.frame<90)return;
    if(this.frameAvg>20.5){this.slowFor+=raw;this.fastFor=0}else if(this.frameAvg<17.6){this.fastFor+=raw;this.slowFor=0}else this.slowFor=this.fastFor=0;
    if(this.slowFor>1.2){this.slowFor=0;
      if(this.scale>.62){this.scale=Math.max(.6,this.scale-.12);this.raiseDelay=Math.min(60,this.raiseDelay*2);this.resize()}
      else if(this.settings.quality==='auto'){if(this.shared.reflectionStrength.value>0)this.shared.reflectionStrength.value=0;else this.shadowEvery=3}}
    if(this.fastFor>this.raiseDelay&&this.scale<1){this.fastFor=0;this.scale=Math.min(1,this.scale+.08);this.resize()}
  }
  private resize(){
    const w=this.host.clientWidth||innerWidth,h=this.host.clientHeight||innerHeight,k=Math.min(devicePixelRatio||1,this.preset.pixelRatio)*this.scale,pw=Math.max(2,Math.round(w*k)),ph=Math.max(2,Math.round(h*k));
    this.renderer.setSize(pw,ph,false);this.camera.aspect=w/h;this.camera.updateProjectionMatrix();this.post.resize(pw,ph);this.reflection?.setSize(Math.max(2,pw>>1),Math.max(2,ph>>1));
  }
  private render(){
    const r=this.renderer,c=this.camera;r.shadowMap.needsUpdate=this.frame%this.shadowEvery===0;
    if(this.reflection&&this.shared.reflectionStrength.value>0){
      const v=this.mirror;v.projectionMatrix.copy(c.projectionMatrix);v.projectionMatrixInverse.copy(c.projectionMatrixInverse);v.position.set(c.position.x,-c.position.y,c.position.z);v.rotation.set(-c.rotation.x,c.rotation.y,-c.rotation.z);v.updateMatrixWorld();
      this.shared.reflectionMatrix.value.set(.5,0,0,.5,0,.5,0,.5,0,0,.5,.5,0,0,0,1).multiply(v.projectionMatrix).multiply(v.matrixWorldInverse);
      this.level.floor.visible=this.blobs.visible=false;r.setRenderTarget(this.reflection);r.render(this.scene,v);this.level.floor.visible=this.blobs.visible=true;
    }
    r.setRenderTarget(this.post.target);r.render(this.scene,c);
    const u=this.post.uniforms,health=this.me?.health??100;u.time.value=this.time;u.damage.value=this.damage;u.low.value=damp(u.low.value,this.me?.alive&&health<35?1-health/35:0,4,.016);u.dead.value=damp(u.dead.value,this.me&&!this.me.alive?1:0,3,.016);u.scope.value=this.hud.scoped?1:0;
    this.post.present();
  }
  /** Site direction for the HUD compass. */
  sites(){return[['A',atCell(this.map,...this.map.sites.a)],['B',atCell(this.map,...this.map.sites.b)]] as const}
  get info(){return this.renderer.info}

  dispose(){
    this.disposed=true;cancelAnimationFrame(this.raf);this.abort.abort();if(document.pointerLockElement===this.renderer.domElement)document.exitPointerLock();this.socket?.removeEventListener('message',this.onMessage);
    for(const id of [...this.remotes.keys()])this.dropRemote(id);this.view.dispose();this.effects.dispose();this.audio.dispose();this.level.dispose();this.post.dispose();this.env.dispose();this.reflection?.dispose();this.blobs.geometry.dispose();this.blobs.dispose();this.blobTexture.dispose();this.bomb.traverse(o=>(o as THREE.Mesh).geometry?.dispose());this.materials.forEach(m=>m.dispose());
    this.renderer.dispose();this.renderer.domElement.remove();
  }
}
const VIEW_FOV=56;
/** Bakes lighting and generates textures ahead of the match. */
export function preload(mapId:string){const map=MAPS[mapId];if(!map)return;prepareLighting(map);setTimeout(()=>levelSurfaces(map.id,1024,8),50)}
