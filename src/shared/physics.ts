/**
 * Player movement, collision and ray casting shared by the browser and the server.
 *
 * Both sides run `stepPlayer` with the same fixed time step on the same input commands, so the
 * client can predict its own movement and only has to correct it when the server disagrees.
 */
import {COVER_HALF,COVER_HEIGHT,TILE,WALL_HEIGHT,atCell,type GameMap} from './maps';
import type {WeaponId} from './types';
import {WEAPONS} from './types';

export type Vec3={x:number;y:number;z:number};
export type MoveInput={forward:number;right:number;sprint:boolean;crouch:boolean;jump:boolean;ads:boolean;yaw:number};
export type MoveState={
  x:number;y:number;z:number;vx:number;vy:number;vz:number;
  grounded:boolean;
  /** 0 standing, 1 fully crouched. */
  crouch:number;
  crouchHeld:boolean;
  /** Seconds left in the current slide, and until another may begin. */
  slide:number;slideCooldown:number;
  /** Seconds since the player last stood on something (coyote time). */
  air:number;
};

export const STEP=1/60;
export const PLAYER_RADIUS=.38;
export const SPEED={walk:5.35,sprint:7.3,crouch:2.65,ads:3.5,slide:9.4};
const GRAVITY=20,JUMP=6.95,COYOTE=.09,SLIDE_TIME=.62,SLIDE_COOLDOWN=.75;
const HEADROOM=1.82;

export const EYE_STAND=1.6,EYE_CROUCH=1.12;
export const eyeHeight=(crouch:number)=>EYE_STAND+(EYE_CROUCH-EYE_STAND)*crouch;

export function newMoveState(x:number,z:number):MoveState{
  return{x,y:0,z,vx:0,vy:0,vz:0,grounded:true,crouch:0,crouchHeld:false,slide:0,slideCooldown:0,air:0};
}

/* ------------------------------------------------------------------ static world */

type Crate={x:number;z:number;gx:number;gz:number};
type World={w:number;h:number;solid:Uint8Array;crateAt:(Crate|undefined)[];crates:Crate[];roofed:boolean};
const worlds=new WeakMap<GameMap,World>();

/** Pre-computed lookup tables for a map. Crates authored inside a wall are dropped. */
export function worldOf(map:GameMap):World{
  let world=worlds.get(map);if(world)return world;
  const h=map.rows.length,w=map.rows[0].length,solid=new Uint8Array(w*h),crateAt:(Crate|undefined)[]=new Array(w*h),crates:Crate[]=[];
  for(let z=0;z<h;z++)for(let x=0;x<w;x++)solid[z*w+x]=map.rows[z][x]==='.'?0:1;
  for(const [gx,gz] of map.cover){if(solid[gz*w+gx])continue;const p=atCell(map,gx+.5,gz+.5),crate={x:p.x,z:p.z,gx,gz};crates.push(crate);crateAt[gz*w+gx]=crate}
  world={w,h,solid,crateAt,crates,roofed:map.roofed};worlds.set(map,world);return world;
}
export function solidCell(world:World,gx:number,gz:number){return gx<0||gz<0||gx>=world.w||gz>=world.h||world.solid[gz*world.w+gx]===1}

/** Height of whatever a circle at (x,z) would be standing on. */
export function groundHeight(map:GameMap,x:number,z:number,y:number,r=PLAYER_RADIUS){
  for(const c of worldOf(map).crates){
    const dx=Math.max(0,Math.abs(x-c.x)-COVER_HALF),dz=Math.max(0,Math.abs(z-c.z)-COVER_HALF);
    if(dx*dx+dz*dz<r*r&&y>=COVER_HEIGHT-.02)return COVER_HEIGHT;
  }
  return 0;
}

/* ------------------------------------------------------------------ movement */

/** Pushes a circle out of an axis-aligned box and removes the velocity going into it. */
function pushOut(s:MoveState,cx:number,cz:number,half:number,r:number){
  const dx=s.x-cx,dz=s.z-cz,nx=Math.max(-half,Math.min(half,dx)),nz=Math.max(-half,Math.min(half,dz));
  let ox=dx-nx,oz=dz-nz;const d2=ox*ox+oz*oz;
  if(d2>=r*r)return false;
  if(d2>1e-9){const d=Math.sqrt(d2);ox/=d;oz/=d;s.x=cx+nx+ox*r;s.z=cz+nz+oz*r}
  else if(half-Math.abs(dx)<half-Math.abs(dz)){ox=dx<0?-1:1;oz=0;s.x=cx+ox*(half+r)}
  else{ox=0;oz=dz<0?-1:1;s.z=cz+oz*(half+r)}
  const into=s.vx*ox+s.vz*oz;if(into<0){s.vx-=into*ox;s.vz-=into*oz}
  return true;
}

function collide(map:GameMap,s:MoveState,wishX:number,wishZ:number){
  const world=worldOf(map),r=PLAYER_RADIUS;
  for(let pass=0;pass<2;pass++){
    const gx=Math.floor(s.x/TILE+world.w/2),gz=Math.floor(s.z/TILE+world.h/2);let hit=false;
    // Edge neighbours first: resolving flat walls before corners stops players snagging on seams.
    for(const diagonal of [false,true])for(let oz=-1;oz<=1;oz++)for(let ox=-1;ox<=1;ox++){
      if((ox!==0&&oz!==0)!==diagonal||!solidCell(world,gx+ox,gz+oz))continue;
      hit=pushOut(s,(gx+ox+.5-world.w/2)*TILE,(gz+oz+.5-world.h/2)*TILE,TILE/2,r)||hit;
    }
    for(const c of world.crates){
      if(s.y>=COVER_HEIGHT-.001||Math.abs(s.x-c.x)>2||Math.abs(s.z-c.z)>2)continue;
      if(!pushOut(s,c.x,c.z,COVER_HALF,r))continue;
      hit=true;
      // Mantle: an airborne player pressing into a crate whose lip is within reach is lifted over it.
      const rise=COVER_HEIGHT-s.y+.06;
      if(!s.grounded&&rise<.95&&wishX*(c.x-s.x)+wishZ*(c.z-s.z)>0)s.vy=Math.max(s.vy,Math.sqrt(2*GRAVITY*rise));
    }
    if(!hit)break;
  }
}

export function stepPlayer(map:GameMap,s:MoveState,i:MoveInput,dt=STEP){
  const len=Math.hypot(i.forward,i.right),scale=len>1?1/len:1,f=i.forward*scale,r=i.right*scale;
  const sin=Math.sin(i.yaw),cos=Math.cos(i.yaw),wx=sin*f+cos*r,wz=-cos*f+sin*r;
  const sprinting=i.sprint&&!i.crouch&&!i.ads&&f>.1;

  // Slide: tapping crouch at sprint speed trades steering for a short burst.
  s.slideCooldown=Math.max(0,s.slideCooldown-dt);
  const speedNow=Math.hypot(s.vx,s.vz);
  if(i.crouch&&!s.crouchHeld&&i.sprint&&f>.1&&s.grounded&&s.slideCooldown===0&&speedNow>SPEED.walk+.6){
    s.slide=SLIDE_TIME;s.slideCooldown=SLIDE_TIME+SLIDE_COOLDOWN;const k=SPEED.slide/speedNow;s.vx*=k;s.vz*=k;
  }
  if(s.slide>0&&(!i.crouch||speedNow<SPEED.crouch))s.slide=0;
  s.slide=Math.max(0,s.slide-dt);
  s.crouchHeld=i.crouch;
  s.crouch=i.crouch?Math.min(1,s.crouch+dt*7.5):Math.max(0,s.crouch-dt*7.5);

  const target=i.crouch?SPEED.crouch:i.ads?SPEED.ads:sprinting?SPEED.sprint:SPEED.walk;
  if(s.slide>0){
    const drag=Math.exp(-1.15*dt);s.vx=s.vx*drag+wx*3.2*dt;s.vz=s.vz*drag+wz*3.2*dt;
  }else if(s.grounded){
    // Quick to start, slightly quicker to stop, and hard direction changes bite.
    const k=1-Math.exp(-(len>.01?13:18)*dt);s.vx+=(wx*target-s.vx)*k;s.vz+=(wz*target-s.vz)*k;
  }else if(len>.01){
    // Air control bends the jump but never adds speed beyond what the player left the ground with.
    const cap=Math.max(speedNow,target*.85),k=1-Math.exp(-3.2*dt);
    s.vx+=(wx*cap-s.vx)*k;s.vz+=(wz*cap-s.vz)*k;
  }

  s.air=s.grounded?0:s.air+dt;
  if(i.jump&&(s.grounded||(s.air<COYOTE&&s.vy<=0))){s.vy=JUMP;s.grounded=false;s.air=COYOTE;s.slide=0}

  s.x+=s.vx*dt;s.z+=s.vz*dt;
  collide(map,s,wx,wz);

  s.vy-=GRAVITY*dt;s.y+=s.vy*dt;
  if(map.roofed&&s.y>WALL_HEIGHT-HEADROOM){s.y=WALL_HEIGHT-HEADROOM;s.vy=Math.min(0,s.vy)}
  const ground=groundHeight(map,s.x,s.z,s.y-Math.min(0,s.vy*dt));
  if(s.y<=ground&&s.vy<=0){s.y=ground;s.vy=0;s.grounded=true}else s.grounded=false;
}

/* ------------------------------------------------------------------ rays */

export type Surface='wall'|'crate'|'floor'|'ceiling'|'none';
export type RayHit={distance:number;surface:Surface;nx:number;ny:number;nz:number;gx:number;gz:number};

/** Slab test. Returns the entry distance, or Infinity. Writes the entry axis to `boxAxis`. */
let boxAxis=0;
function rayBox(ox:number,oy:number,oz:number,dx:number,dy:number,dz:number,cx:number,cy:number,cz:number,hx:number,hy:number,hz:number){
  let near=-Infinity,far=Infinity,axis=0;
  for(let a=0;a<3;a++){
    const o=a===0?ox-cx:a===1?oy-cy:oz-cz,d=a===0?dx:a===1?dy:dz,h=a===0?hx:a===1?hy:hz;
    if(Math.abs(d)<1e-9){if(Math.abs(o)>h)return Infinity;continue}
    let t1=(-h-o)/d,t2=(h-o)/d;if(t1>t2){const t=t1;t1=t2;t2=t}
    if(t1>near){near=t1;axis=a}if(t2<far)far=t2;if(near>far)return Infinity;
  }
  if(near<0)return Infinity;boxAxis=axis;return near;
}

/** Exact cast against walls, crates, floor and roof. `d` must be normalised. Reuses `out`. */
export function castWorld(map:GameMap,o:Vec3,d:Vec3,max:number,out:RayHit={distance:0,surface:'none',nx:0,ny:0,nz:0,gx:0,gz:0}):RayHit{
  const world=worldOf(map);
  out.distance=max;out.surface='none';out.nx=out.ny=out.nz=0;
  let gx=Math.floor(o.x/TILE+world.w/2),gz=Math.floor(o.z/TILE+world.h/2);out.gx=gx;out.gz=gz;
  if(d.y<-1e-9){const t=-o.y/d.y;if(t<out.distance&&t>=0){out.distance=t;out.surface='floor';out.nx=out.nz=0;out.ny=1}}
  else if(world.roofed&&d.y>1e-9){const t=(WALL_HEIGHT-o.y)/d.y;if(t<out.distance&&t>=0){out.distance=t;out.surface='ceiling';out.nx=out.nz=0;out.ny=-1}}
  // Walk the grid cell by cell.
  const sx=d.x>0?1:-1,sz=d.z>0?1:-1,ix=Math.abs(d.x)>1e-9?TILE/Math.abs(d.x):Infinity,iz=Math.abs(d.z)>1e-9?TILE/Math.abs(d.z):Infinity;
  let tx=ix===Infinity?Infinity:((gx+(sx>0?1:0)-world.w/2)*TILE-o.x)/d.x,tz=iz===Infinity?Infinity:((gz+(sz>0?1:0)-world.h/2)*TILE-o.z)/d.z;
  for(let guard=0;guard<80;guard++){
    const crate=gx>=0&&gz>=0&&gx<world.w&&gz<world.h?world.crateAt[gz*world.w+gx]:undefined;
    if(crate){
      const t=rayBox(o.x,o.y,o.z,d.x,d.y,d.z,crate.x,COVER_HEIGHT/2,crate.z,COVER_HALF,COVER_HEIGHT/2,COVER_HALF);
      if(t<out.distance){out.distance=t;out.surface='crate';out.gx=gx;out.gz=gz;out.nx=boxAxis===0?-sx:0;out.ny=boxAxis===1?(d.y>0?-1:1):0;out.nz=boxAxis===2?-sz:0;return out}
    }
    const alongX=tx<tz,t=alongX?tx:tz;
    if(t>=out.distance){out.gx=gx;out.gz=gz;return out}
    if(alongX){gx+=sx;tx+=ix}else{gz+=sz;tz+=iz}
    if(solidCell(world,gx,gz)){out.distance=Math.max(0,t);out.surface='wall';out.gx=gx;out.gz=gz;out.nx=alongX?-sx:0;out.ny=0;out.nz=alongX?0:-sz;return out}
  }
  return out;
}

export type HitZone='head'|'body'|'legs';
function raySphere(o:Vec3,d:Vec3,cx:number,cy:number,cz:number,rad:number){
  const ox=o.x-cx,oy=o.y-cy,oz=o.z-cz,b=ox*d.x+oy*d.y+oz*d.z,disc=b*b-(ox*ox+oy*oy+oz*oz-rad*rad);
  if(disc<0)return Infinity;const t=-b-Math.sqrt(disc);return t>0?t:Infinity;
}
/** Vertical capsule: an upright cylinder between y0 and y1 with rounded ends. */
function rayCapsule(o:Vec3,d:Vec3,cx:number,cz:number,y0:number,y1:number,rad:number){
  let best=Math.min(raySphere(o,d,cx,y0,cz,rad),raySphere(o,d,cx,y1,cz,rad));
  const ox=o.x-cx,oz=o.z-cz,a=d.x*d.x+d.z*d.z;
  if(a>1e-9){const b=ox*d.x+oz*d.z,disc=b*b-a*(ox*ox+oz*oz-rad*rad);if(disc>=0){const t=(-b-Math.sqrt(disc))/a,y=o.y+d.y*t;if(t>0&&y>=y0&&y<=y1&&t<best)best=t}}
  return best;
}
/** Casts against a player standing at `p`. The volumes match the visible model. */
export function castPlayer(o:Vec3,d:Vec3,p:Vec3,crouch:number):{distance:number;zone:HitZone}{
  const lerp=(a:number,b:number)=>p.y+a+(b-a)*crouch;
  const head=raySphere(o,d,p.x,lerp(1.68,1.2),p.z,.2);
  const body=rayCapsule(o,d,p.x,p.z,lerp(1.02,.68),lerp(1.3,.9),.32);
  const legs=rayCapsule(o,d,p.x,p.z,lerp(.22,.22),lerp(.75,.42),.25);
  if(head<=body&&head<=legs)return{distance:head,zone:'head'};
  return body<=legs?{distance:body,zone:'body'}:{distance:legs,zone:'legs'};
}

/* ------------------------------------------------------------------ weapon handling */

/** Seconds before a freshly drawn weapon can fire. */
export const EQUIP_TIME=.3;
export const ADS_SPREAD:Record<WeaponId,number>={rifle:.28,sniper:.15,pistol:.4,shotgun:.72,smg:.42};
/** Extra cone added per shot, and how quickly it closes again (radians, radians per second). */
export const BLOOM:Record<WeaponId,{add:number;max:number;decay:number}>={
  rifle:{add:.0022,max:.018,decay:.045},sniper:{add:.02,max:.02,decay:.03},pistol:{add:.006,max:.022,decay:.05},
  shotgun:{add:.004,max:.01,decay:.03},smg:{add:.0022,max:.022,decay:.055},
};
export function weaponSpread(id:WeaponId,s:{vx:number;vz:number;grounded:boolean;crouch:number},ads:boolean,bloom:number){
  const speed=Math.hypot(s.vx,s.vz),base=WEAPONS[id].spread;
  let spread=base+Math.min(1,speed/SPEED.walk)*.014+Math.max(0,speed-SPEED.walk)/(SPEED.sprint-SPEED.walk)*.021+bloom;
  if(!s.grounded)spread+=.03;
  spread-=s.crouch*.004;
  return Math.max(base*.5,ads?spread*ADS_SPREAD[id]:spread);
}
