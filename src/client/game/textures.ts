/** Procedural PBR surfaces: colour, normal and roughness/metalness maps generated once at load. */
import * as THREE from 'three';

const clamp01=(v:number)=>v<0?0:v>1?1:v;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const smooth=(a:number,b:number,v:number)=>{const t=clamp01((v-a)/(b-a));return t*t*(3-2*t)};

/* Tileable value noise over a precomputed lattice. */
const LATTICE=256,lattice=new Float32Array(LATTICE*LATTICE);
{let seed=1337;for(let i=0;i<lattice.length;i++){seed=(seed*1664525+1013904223)>>>0;lattice[i]=seed/2**32}}
const at=(x:number,y:number,p:number,o:number)=>lattice[((((y%p)+p)%p+o*37)&255)*LATTICE+((((x%p)+p)%p+o*91)&255)];
function noise(u:number,v:number,period:number,offset=0){
  const x=u*period,y=v*period,xi=Math.floor(x),yi=Math.floor(y),fx=x-xi,fy=y-yi,sx=fx*fx*(3-2*fx),sy=fy*fy*(3-2*fy);
  return mix(mix(at(xi,yi,period,offset),at(xi+1,yi,period,offset),sx),mix(at(xi,yi+1,period,offset),at(xi+1,yi+1,period,offset),sx),sy);
}
function fbm(u:number,v:number,period:number,octaves:number,offset=0){let sum=0,amp=.5,total=0;for(let o=0;o<octaves;o++){sum+=noise(u,v,period,offset+o)*amp;total+=amp;amp*=.5;period*=2}return sum/total}
const cell=(x:number,y:number,o=0)=>lattice[((y+o*57)&255)*LATTICE+((x+o*23)&255)];

type Texel={r:number;g:number;b:number;/** metres */h:number;rough:number;metal:number};
export type Surface={map:THREE.Texture;normalMap:THREE.Texture;ormMap:THREE.Texture};

function surface(size:number,metres:number,fn:(u:number,v:number,out:Texel)=>void,anisotropy:number):Surface{
  const color=new Uint8Array(size*size*4),orm=new Uint8Array(size*size*4),normal=new Uint8Array(size*size*4),height=new Float32Array(size*size),t:Texel={r:0,g:0,b:0,h:0,rough:1,metal:0};
  for(let y=0,i=0;y<size;y++)for(let x=0;x<size;x++,i++){
    t.metal=0;fn((x+.5)/size,(y+.5)/size,t);const o=i*4;
    color[o]=clamp01(t.r)*255;color[o+1]=clamp01(t.g)*255;color[o+2]=clamp01(t.b)*255;color[o+3]=255;
    orm[o]=255;orm[o+1]=clamp01(t.rough)*255;orm[o+2]=clamp01(t.metal)*255;orm[o+3]=255;height[i]=t.h;
  }
  const scale=size/metres/2;
  for(let y=0,i=0;y<size;y++)for(let x=0;x<size;x++,i++){
    const l=height[y*size+(x+size-1)%size],r=height[y*size+(x+1)%size],d=height[((y+size-1)%size)*size+x],u=height[((y+1)%size)*size+x];
    const nx=(l-r)*scale,ny=(d-u)*scale,k=1/Math.hypot(nx,ny,1),o=i*4;
    normal[o]=(nx*k*.5+.5)*255;normal[o+1]=(ny*k*.5+.5)*255;normal[o+2]=(k*.5+.5)*255;normal[o+3]=255;
  }
  const tex=(data:Uint8Array<ArrayBuffer>,srgb:boolean)=>{const m=new THREE.DataTexture(data,size,size);m.wrapS=m.wrapT=THREE.RepeatWrapping;m.magFilter=THREE.LinearFilter;m.minFilter=THREE.LinearMipmapLinearFilter;m.generateMipmaps=true;m.anisotropy=anisotropy;if(srgb)m.colorSpace=THREE.SRGBColorSpace;m.needsUpdate=true;return m};
  return{map:tex(color,true),normalMap:tex(normal,false),ormMap:tex(orm,false)};
}
const set=(t:Texel,r:number,g:number,b:number,k=1)=>{t.r=r*k;t.g=g*k;t.b=b*k};
/** Distance to the nearest line of a repeating grid, in the units of `spacing`. */
const gridDist=(v:number,spacing:number)=>{const m=((v%spacing)+spacing)%spacing;return Math.min(m,spacing-m)};

/* ------------------------------------------------------------------ Ironworks */

function concreteFloor(u:number,v:number,t:Texel){
  const x=u*4,y=v*4,grain=noise(u,v,256,3),blotch=fbm(u,v,5,5,11),stain=smooth(.52,.72,fbm(u,v,3,5,23)),puddle=smooth(.54,.64,fbm(u,v,2,4,41));
  const joint=Math.min(gridDist(x,2),gridDist(y,2)),gap=smooth(.018,.008,joint),edge=smooth(.09,.0,joint);
  const crackField=Math.abs(fbm(u,v,4,5,61)-.5),crack=smooth(.006,.001,crackField)*smooth(.45,.6,noise(u,v,4,9));
  let k=.44+blotch*.18+(grain-.5)*.05;k*=1-stain*.32;k*=1-edge*.18;k*=1-gap*.75;k*=1-crack*.6;k*=1-puddle*.35;
  set(t,k*.96,k*1.0,k*1.03);
  t.h=(grain*.0012+blotch*.003)*(1-puddle)-gap*.012-crack*.006;t.rough=mix(.62+blotch*.25-stain*.1,.07,puddle)+gap*.3;
}
function steelWall(u:number,v:number,t:Texel){
  const x=u*4,y=v*4.6,grain=noise(u,v,256,5),wear=fbm(u,v,6,5,13),drip=fbm(u,v*.12,48,3,17);
  const px=gridDist(x,1),band=y<1.25?0:y<3.3?1:2,seamY=Math.min(Math.abs(y-1.25),Math.abs(y-3.3),y,4.6-y);
  const seam=Math.min(px,seamY),gap=smooth(.014,.006,seam),lip=smooth(.05,.02,seam);
  const bx=Math.abs(gridDist(x,1)-.07),by=gridDist(y-.1,.42),bolt=smooth(.02,.012,Math.hypot(bx,by-.0));
  const chip=smooth(.6,.66,wear+smooth(.5,0,seam)*.09),rust=smooth(.55,.8,drip+smooth(.6,.0,seamY)*.22)*smooth(.35,.7,wear);
  // Corrugated upper panels; painted lower ones.
  const ribs=band===2?0:band===1?Math.abs(((x*5)%1+1)%1-.5)*2:0,rib=smooth(.25,.6,ribs);
  let r:number,g:number,b:number;
  if(band===0){r=.13;g=.3;b=.33}else if(band===1){r=.4;g=.45;b=.47}else{r=.25;g=.29;b=.31}
  const stripe=y>1.27&&y<1.42;if(stripe){const s=((x+y)*3.2%1+1)%1<.5;r=s?.82:.07;g=s?.6:.07;b=s?.1:.08}
  const steel=.42+grain*.08;r=mix(r,steel,chip*.8);g=mix(g,steel,chip*.8);b=mix(b,steel*1.02,chip*.8);
  r=mix(r,.36,rust*.75);g=mix(g,.19,rust*.75);b=mix(b,.1,rust*.75);
  const k=(.82+wear*.32+(grain-.5)*.05)*(1-gap*.8)*(1-smooth(.35,0,y)*.35)*(1-smooth(.2,0,ribs)*(band===1&&!stripe?.25:0));
  set(t,r,g,b,k);t.h=rib*.03*(band===1&&!stripe?1:0)-gap*.012+lip*.002+bolt*.008+grain*.0006-chip*.001;
  t.rough=mix(.5+wear*.2,.38,chip)+rust*.35;t.metal=mix(.12,.75,chip)*(1-rust);
}
function roofDeck(u:number,v:number,t:Texel){
  const x=u*4,wear=fbm(u,v,5,4,19),rib=smooth(.2,.5,Math.abs(((x*2.5)%1+1)%1-.5)*2),k=.36+wear*.14;
  set(t,k*.95,k,k*1.06,.75+rib*.35);t.h=rib*.05;t.rough=.65;t.metal=.3;
}
function containerSteel(u:number,v:number,t:Texel){
  const wear=fbm(u,v,5,5,29),grain=noise(u,v,256,7),frame=Math.min(u,1-u,v,1-v),isFrame=frame<.085,rib=smooth(.25,.55,Math.abs(((u*8)%1+1)%1-.5)*2);
  const seam=smooth(.012,.004,Math.abs(frame-.085)),chip=smooth(.58,.66,wear+smooth(.05,0,frame)*.16),steel=.5+grain*.08;
  let r=isFrame?.15:.11,g=isFrame?.2:.36,b=isFrame?.22:.38;
  const label=u>.56&&u<.82&&v>.6&&v<.74;if(label){r=.8;g=.8;b=.74;if((v>.64&&v<.655)||(v>.68&&v<.7&&u<.76)){r=g=b=.12}}
  const hazard=!isFrame&&v<.2;if(hazard){const s=(((u+v)*7)%1+1)%1<.5;r=s?.85:.08;g=s?.58:.08;b=s?.08:.08}
  r=mix(r,steel,chip*.75);g=mix(g,steel,chip*.75);b=mix(b,steel,chip*.75);
  set(t,r,g,b,(.8+wear*.35)*(1-seam*.7)*(isFrame||label?1:.8+rib*.25));
  t.h=(isFrame?.03:rib*.018)-seam*.01+(label?.004:0);t.rough=.45+wear*.2-chip*.1;t.metal=.2+chip*.55;
}

/* ------------------------------------------------------------------ Oldtown */

function cobbles(u:number,v:number,t:Texel){
  const rows=16,y=v*rows,row=Math.floor(y),cols=10+(cell(row,3)>.5?0:2),x=u*cols+cell(row,1)*.8,col=Math.floor(x)%cols,wob=(noise(u,v,40,31)-.5)*.16;
  const fx=x-Math.floor(x)-.5+wob,fy=y-row-.5+wob*.7,id=cell(col,row,5),d=Math.max(Math.abs(fx)*1.0,Math.abs(fy)*1.02);
  const round=Math.hypot(Math.max(0,Math.abs(fx)-.26),Math.max(0,Math.abs(fy)-.24)),dome=1-smooth(.05,.23,round),mortar=1-smooth(.12,.22,round);
  const grain=fbm(u,v,64,3,33),wear=fbm(u,v,4,4,35),puddle=smooth(.55,.66,fbm(u,v,2,4,37));
  const k=(.25+id*.17+grain*.12)*(.45+mortar*.55)*(1-puddle*.42)*(.85+wear*.25),warm=cell(col,row,8);
  set(t,k*(1.04+warm*.1),k*(1+warm*.03),k*(1.02-warm*.08));t.h=(dome*.03+id*.006+grain*.004-d*.004)*(1-puddle*.75);t.rough=mix(.5+grain*.3,.06,puddle*(1.15-dome*.35));
}
function brickInto(u:number,v:number,t:Texel){
  const rows=44,y=v*rows,row=Math.floor(y),cols=16,x=u*cols+(row&1)*.5,col=Math.floor(x)%cols,fx=x-Math.floor(x),fy=y-row,id=cell(col,row,12),grain=fbm(u,v,96,2,43);
  const m=Math.min(Math.min(fx,1-fx)*.25,Math.min(fy,1-fy)*.105),face=smooth(.005,.012,m),k=.75+id*.4+(grain-.5)*.35;
  set(t,mix(.4,.46*k,face),mix(.37,.29*k,face),mix(.33,.23*k,face));t.h=face*.012+grain*.003;t.rough=.88;
}
function plasterWall(u:number,v:number,t:Texel){
  const y=v*4.6,wear=fbm(u,v,4,5,47),grain=fbm(u,v,96,3,49),streak=fbm(u,v*.1,40,3,51);
  // Plaster fallen away in patches shows the brick beneath.
  const bare=smooth(.635,.655,wear+smooth(1.9,.6,y)*.07+(grain-.5)*.05),rim=smooth(.605,.635,wear+smooth(1.9,.6,y)*.07+(grain-.5)*.05)*(1-bare);
  brickInto(u,v,t);const br=t.r,bg=t.g,bb=t.b,bh=t.h;
  const k=.72+(grain-.5)*.18+(wear-.5)*.2-streak*.12*smooth(4.6,2,y);
  t.r=mix(k*.98,br,bare)*(1-rim*.18);t.g=mix(k*.92,bg,bare)*(1-rim*.18);t.b=mix(k*.84,bb,bare)*(1-rim*.18);
  t.h=mix(.024+grain*.004+wear*.004,bh,bare);t.rough=.9;
  if(y<.72){// Dressed stone plinth.
    const bx=u*5+(y>.36?.5:0),fx=bx-Math.floor(bx),fy=(y%.36)/.36,m=Math.min(Math.min(fx,1-fx)*.8,Math.min(fy,1-fy)*.36,Math.abs(.72-y)),face=smooth(.006,.02,m),id=cell(Math.floor(bx)%5,Math.floor(y/.36),14),s=(.34+id*.1+(grain-.5)*.22)*(.5+face*.5)*(.72+y*.4);
    set(t,s*1.02,s,s*.96);t.h=.03+face*.016+grain*.006;t.rough=.8;
  }
  const grime=1-smooth(1.3,0,y)*.3;t.r*=grime;t.g*=grime;t.b*=grime;
}
function woodCrate(u:number,v:number,t:Texel){
  const frame=Math.min(u,1-u,v,1-v),isFrame=frame<.12,diag=!isFrame&&Math.abs(u-v)<.075,along=isFrame?(Math.min(u,1-u)<Math.min(v,1-v)?v:u):diag?u+v:v,across=isFrame?frame*8:diag?(u-v)*7+3:u*6;
  const plank=Math.floor(across),id=cell(plank,isFrame?2:diag?5:9,17),g=fbm(across*.21+id,along*.13,24,4,53),ring=Math.abs(Math.sin((across*3+g*7)*3)),gap=isFrame||diag?0:smooth(.05,.0,Math.min(across-plank,1-across+plank));
  const edge=smooth(.012,.0,Math.abs(frame-.12))+(isFrame?0:smooth(.012,0,Math.abs(Math.abs(u-v)-.075))),k=(.62+id*.3+ring*.1+(g-.5)*.4)*(isFrame||diag?1.08:.82)*(1-gap*.7)*(1-Math.min(1,edge)*.55);
  const nail=isFrame&&Math.hypot(gridDist(u,.5)-.06,gridDist(v,.5)-.06)<.012;
  if(nail)set(t,.3,.3,.32);else set(t,.6*k,.4*k,.23*k);
  t.h=(isFrame?.035:diag?.028:.006)-gap*.01+ring*.0015+(nail?.004:0);t.rough=nail?.4:.78;t.metal=nail?.8:0;
}
function roofTiles(u:number,v:number,t:Texel){
  const y=v*12,row=Math.floor(y),x=u*14+(row&1)*.5,fx=x-Math.floor(x)-.5,fy=y-row,id=cell(Math.floor(x)%14,row,19),k=(.7+id*.45)*(.55+fy*.5);
  set(t,.42*k,.2*k,.15*k);t.h=(1-fx*fx*4)*.03+fy*.03;t.rough=.85;
}

export type LevelSurfaces={floor:Surface;wall:Surface;roof:Surface;crate:Surface};
const cache=new Map<string,LevelSurfaces>();
export function levelSurfaces(mapId:string,size:number,anisotropy:number):LevelSurfaces{
  const key=mapId+size;let s=cache.get(key);if(s)return s;
  const small=Math.min(512,size);
  s=mapId==='industrial'
    ?{floor:surface(size,4,concreteFloor,anisotropy),wall:surface(size,4,steelWall,anisotropy),roof:surface(small/2,4,roofDeck,anisotropy),crate:surface(small,1.76,containerSteel,anisotropy)}
    :{floor:surface(size,4,cobbles,anisotropy),wall:surface(size,4,plasterWall,anisotropy),roof:surface(small/2,2,roofTiles,anisotropy),crate:surface(small,1.76,woodCrate,anisotropy)};
  cache.set(key,s);return s;
}

/** Soft round sprite, and a turbulent puff, both white with alpha. */
export function spriteTexture(kind:'soft'|'smoke'|'flash'|'hole'){
  const size=128,data=new Uint8Array(size*size*4);
  for(let y=0,i=0;y<size;y++)for(let x=0;x<size;x++,i+=4){
    const u=(x+.5)/size,v=(y+.5)/size,dx=u*2-1,dy=v*2-1,d=Math.hypot(dx,dy),a=Math.atan2(dy,dx);let alpha:number,c=255;
    if(kind==='soft')alpha=Math.pow(clamp01(1-d),2.2);
    else if(kind==='smoke')alpha=clamp01(1-d)*smooth(.25,.75,fbm(u,v,4,5,71)+(1-d)*.25);
    else if(kind==='flash'){const spikes=.35+.65*Math.pow(Math.abs(Math.cos(a*2.5+.6)),5)*(.6+.4*noise(a/6.283+.5,.5,16,73));alpha=clamp01(Math.pow(clamp01(1-d/spikes),1.3)*1.6+Math.pow(clamp01(1-d*2.6),2))}
    else{const n=fbm(u,v,12,3,77);const core=smooth(.3,.2,d+(n-.5)*.15),ring=smooth(.95,.3,d+(n-.5)*.5);alpha=Math.max(core,ring*.55);c=core>.5?8:40}
    data[i]=data[i+1]=data[i+2]=c;data[i+3]=clamp01(alpha)*255;
  }
  const t=new THREE.DataTexture(data,size,size);t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.generateMipmaps=true;t.needsUpdate=true;return t;
}
