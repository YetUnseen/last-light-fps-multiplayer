/**
 * Bakes lighting for a level on load: lamps with shadows, sky light and one bounce of everything,
 * including the sun. The result is stored in small HDR textures, so soft indirect light costs
 * nothing while playing. Direct sunlight is left out because it is rendered live with shadows.
 */
import * as THREE from 'three';
import {COVER_HALF,COVER_HEIGHT,TILE,type GameMap} from '../../shared/maps';
import {worldOf} from '../../shared/physics';

export type Lamp={x:number;y:number;z:number;color:THREE.Color;power:number;/** World-space facing; light falls off behind it. */dir?:[number,number,number]};
export type Skylight={x0:number;x1:number;z0:number;z1:number};
export type Face={gx:number;gz:number;nx:number;nz:number;/** Bottom edge and vertical extent. */y0:number;height:number};
export type LightSetup={lamps:Lamp[];skylights:Skylight[];sunDir:THREE.Vector3;sun:THREE.Color;sky:(y:number,x:number,z:number,out:THREE.Color)=>void;ambient:THREE.Color;heights:Float32Array;
  albedo:{floor:THREE.Color;wall:THREE.Color;ceiling:THREE.Color}};
export type Baked={floor:THREE.DataTexture;ceiling:THREE.DataTexture|null;walls:THREE.DataTexture;probe:THREE.DataTexture;
  /** Maps a face and its local 0..1 coordinates to the wall atlas. */
  faceUv:(face:number,u:number,v:number)=>[number,number]};

const PER_CELL=12,WALL_ROWS=14,PAD=1,RAYS=40;

export function bakeLighting(map:GameMap,faces:Face[],setup:LightSetup):Baked{
  const world=worldOf(map),{w,h}=world,{heights,skylights,lamps,sunDir}=setup,halfX=w*TILE/2,halfZ=h*TILE/2;
  const faceIndex=new Map<number,number>();const faceKey=(gx:number,gz:number,nx:number,nz:number)=>((gz*w+gx)*4)+(nx>0?0:nx<0?1:nz>0?2:3);
  faces.forEach((f,i)=>faceIndex.set(faceKey(f.gx,f.gz,f.nx,f.nz),i));
  let seed=99;const rnd=()=>(seed=(seed*1664525+1013904223)>>>0)/2**32;

  /* --- ray caster: result in module-local variables to avoid allocation --- */
  let hitKind=0,hitT=0,hitFace=-1,hitX=0,hitY=0,hitZ=0;// 0 sky, 1 floor, 2 wall, 3 ceiling, 4 crate
  const cast=(ox:number,oy:number,oz:number,dx:number,dy:number,dz:number,max:number)=>{
    hitKind=0;hitT=max;hitFace=-1;
    let gx=Math.floor((ox+halfX)/TILE),gz=Math.floor((oz+halfZ)/TILE);
    if(dy<-1e-6){const t=-oy/dy;if(t<hitT){hitT=t;hitKind=1}}
    else if(map.roofed&&dy>1e-6){const t=(4.6-oy)/dy;if(t<hitT){const x=ox+dx*t,z=oz+dz*t;let open=false;for(const s of skylights)if(x>s.x0&&x<s.x1&&z>s.z0&&z<s.z1){open=true;break}hitT=t;hitKind=open?0:3}}
    const sx=dx>0?1:-1,sz=dz>0?1:-1,ix=Math.abs(dx)>1e-9?TILE/Math.abs(dx):Infinity,iz=Math.abs(dz)>1e-9?TILE/Math.abs(dz):Infinity;
    let tx=ix===Infinity?Infinity:((gx+(sx>0?1:0))*TILE-halfX-ox)/dx,tz=iz===Infinity?Infinity:((gz+(sz>0?1:0))*TILE-halfZ-oz)/dz;
    for(let guard=0;guard<64;guard++){
      const crate=gx>=0&&gz>=0&&gx<w&&gz<h?world.crateAt[gz*w+gx]:undefined;
      if(crate){
        let near=0,far=hitT;const lo=[crate.x-COVER_HALF,0,crate.z-COVER_HALF],hi=[crate.x+COVER_HALF,COVER_HEIGHT,crate.z+COVER_HALF],o=[ox,oy,oz],d=[dx,dy,dz];let ok=true;
        for(let a=0;a<3&&ok;a++){if(Math.abs(d[a])<1e-9){if(o[a]<lo[a]||o[a]>hi[a])ok=false;continue}let a1=(lo[a]-o[a])/d[a],a2=(hi[a]-o[a])/d[a];if(a1>a2){const s=a1;a1=a2;a2=s}if(a1>near)near=a1;if(a2<far)far=a2;if(near>far)ok=false}
        if(ok&&near<hitT){hitT=near;hitKind=4;break}
      }
      const alongX=tx<tz,t=alongX?tx:tz;if(t>=hitT)break;
      if(alongX){gx+=sx;tx+=ix}else{gz+=sz;tz+=iz}
      if(gx<0||gz<0||gx>=w||gz>=h)break;
      if(world.solid[gz*w+gx]&&oy+dy*t<heights[gz*w+gx]){hitT=Math.max(0,t);hitKind=2;hitFace=faceIndex.get(faceKey(gx,gz,alongX?-sx:0,alongX?0:-sz))??-1;break}
    }
    hitX=ox+dx*hitT;hitY=oy+dy*hitT;hitZ=oz+dz*hitT;
  };

  /* --- direct lamp light --- */
  const lampLight=(x:number,y:number,z:number,nx:number,ny:number,nz:number,out:Float32Array,o:number)=>{
    for(const l of lamps){
      const dx=l.x-x,dy=l.y-y,dz=l.z-z,d2=dx*dx+dy*dy+dz*dz;if(d2>260)continue;
      const d=Math.sqrt(d2),inv=1/d;let cos=nx===0&&ny===0&&nz===0?.5:(dx*nx+dy*ny+dz*nz)*inv;if(cos<=0)continue;
      if(l.dir){const facing=-(dx*l.dir[0]+dy*l.dir[1]+dz*l.dir[2])*inv;cos*=facing<=-.1?0:.15+.85*Math.min(1,(facing+.1)/.8);if(cos<=0)continue}
      cast(x+nx*.02,y+ny*.02,z+nz*.02,dx*inv,dy*inv,dz*inv,d-.12);if(hitT<d-.13)continue;
      const window=Math.max(0,1-d2/260),e=l.power*cos*window*window/(d2+.5);out[o]+=l.color.r*e;out[o+1]+=l.color.g*e;out[o+2]+=l.color.b*e;
    }
  };
  const sunVisible=(x:number,y:number,z:number)=>{cast(x,y,z,sunDir.x,sunDir.y,sunDir.z,200);return hitKind===0};

  /* --- texel layouts --- */
  const fw=w*PER_CELL,fh=h*PER_CELL,step=TILE/PER_CELL;
  const planeDirect=[new Float32Array(fw*fh*3),new Float32Array(fw*fh*3)],planeIndirect=[new Float32Array(fw*fh*3),new Float32Array(fw*fh*3)],planeSun=new Float32Array(fw*fh);
  const open=new Uint8Array(fw*fh);for(let z=0;z<fh;z++)for(let x=0;x<fw;x++)open[z*fw+x]=world.solid[Math.floor(z/PER_CELL)*w+Math.floor(x/PER_CELL)]?0:1;
  const n=faces.length,texels=PER_CELL*WALL_ROWS,wallDirect=new Float32Array(n*texels*3),wallIndirect=new Float32Array(n*texels*3),wallSun=new Float32Array(n*texels);
  const facePoint=(f:Face,i:number,j:number):[number,number,number]=>{const u=(i+.5)/PER_CELL-.5,v=f.y0+(j+.5)/WALL_ROWS*f.height,cx=(f.gx+.5)*TILE-halfX,cz=(f.gz+.5)*TILE-halfZ;return[cx+f.nx*TILE/2+(f.nz!==0?f.nz*u*TILE:0),v,cz+f.nz*TILE/2+(f.nx!==0?-f.nx*u*TILE:0)]};

  const planes=map.roofed?2:1;
  for(let p=0;p<planes;p++)for(let z=0;z<fh;z++)for(let x=0;x<fw;x++){const i=z*fw+x;if(!open[i])continue;const wx=(x+.5)*step-halfX,wz=(z+.5)*step-halfZ;lampLight(wx,p?4.58:.02,wz,0,p?-1:1,0,planeDirect[p],i*3);if(!p&&sunVisible(wx,.03,wz))planeSun[i]=Math.max(0,sunDir.y)}
  faces.forEach((f,k)=>{for(let j=0;j<WALL_ROWS;j++)for(let i=0;i<PER_CELL;i++){const [x,y,z]=facePoint(f,i,j),t=k*texels+j*PER_CELL+i;lampLight(x+f.nx*.02,y,z+f.nz*.02,f.nx,0,f.nz,wallDirect,t*3);const cos=sunDir.x*f.nx+sunDir.z*f.nz;if(cos>0&&sunVisible(x+f.nx*.03,y,z+f.nz*.03))wallSun[t]=cos}});

  /* --- one gathered bounce --- */
  const {albedo,sun}=setup,sky=new THREE.Color();
  const gather=(x:number,y:number,z:number,nx:number,ny:number,nz:number,rays:number,out:Float32Array,o:number)=>{
    const sphere=nx===0&&ny===0&&nz===0;let r=0,g=0,b=0;const turn=rnd()*6.2832;
    for(let k=0;k<rays;k++){
      const a=turn+k*2.39996;let dx:number,dy:number,dz:number;
      if(sphere){dy=1-2*(k+.5)/rays;const s=Math.sqrt(1-dy*dy);dx=Math.cos(a)*s;dz=Math.sin(a)*s}
      else{const u=(k+.5)/rays,s=Math.sqrt(u),c=Math.sqrt(1-u),tx=Math.cos(a)*s,ty=Math.sin(a)*s;if(ny!==0){dx=tx;dy=ny*c;dz=ty}else if(nx!==0){dx=nx*c;dy=ty;dz=tx}else{dx=tx;dy=ty;dz=nz*c}}
      cast(x+nx*.03,y+ny*.03,z+nz*.03,dx,dy,dz,90);
      if(hitKind===0){setup.sky(dy,dx,dz,sky);r+=sky.r;g+=sky.g;b+=sky.b}
      else if(hitKind===1||hitKind===3){
        const p=hitKind===3?1:0,ix=Math.min(fw-1,Math.max(0,Math.floor((hitX+halfX)/step))),iz=Math.min(fh-1,Math.max(0,Math.floor((hitZ+halfZ)/step))),i=iz*fw+ix,c=p?albedo.ceiling:albedo.floor,s=p?0:planeSun[i];
        r+=(planeDirect[p][i*3]+s*sun.r+setup.ambient.r)*c.r;g+=(planeDirect[p][i*3+1]+s*sun.g+setup.ambient.g)*c.g;b+=(planeDirect[p][i*3+2]+s*sun.b+setup.ambient.b)*c.b;
      }else if(hitKind===2&&hitFace>=0){
        const f=faces[hitFace],cx=(f.gx+.5)*TILE-halfX,cz=(f.gz+.5)*TILE-halfZ,u=f.nz!==0?(hitX-cx)*f.nz/TILE+.5:-(hitZ-cz)*f.nx/TILE+.5,i=Math.min(PER_CELL-1,Math.max(0,Math.floor(u*PER_CELL))),j=Math.min(WALL_ROWS-1,Math.max(0,Math.floor((hitY-f.y0)/f.height*WALL_ROWS))),t=hitFace*texels+j*PER_CELL+i,c=albedo.wall,s=wallSun[t];
        r+=(wallDirect[t*3]+s*sun.r+setup.ambient.r)*c.r;g+=(wallDirect[t*3+1]+s*sun.g+setup.ambient.g)*c.g;b+=(wallDirect[t*3+2]+s*sun.b+setup.ambient.b)*c.b;
      }else if(hitKind===4){r+=setup.ambient.r*.3;g+=setup.ambient.g*.3;b+=setup.ambient.b*.3}
    }
    out[o]+=r/rays;out[o+1]+=g/rays;out[o+2]+=b/rays;
  };
  // Indirect light is smooth, so gather on every other texel of a checkerboard-free half grid and interpolate.
  for(let p=0;p<planes;p++){const buf=planeIndirect[p];for(let z=0;z<fh;z+=2)for(let x=0;x<fw;x+=2){const i=z*fw+x;if(!open[i])continue;gather((x+1)*step-halfX,p?4.58:.02,(z+1)*step-halfZ,0,p?-1:1,0,RAYS,buf,i*3);for(const o of [1,fw,fw+1])for(let c=0;c<3;c++)buf[(i+o)*3+c]=buf[i*3+c]}}
  faces.forEach((f,k)=>{for(let j=0;j<WALL_ROWS;j+=2)for(let i=0;i<PER_CELL;i+=2){const a=facePoint(f,i,j),b=facePoint(f,i+1,j+1),t=k*texels+j*PER_CELL+i;gather((a[0]+b[0])/2,(a[1]+b[1])/2,(a[2]+b[2])/2,f.nx,0,f.nz,RAYS,wallIndirect,t*3);for(const o of [1,PER_CELL,PER_CELL+1])for(let c=0;c<3;c++)wallIndirect[(t+o)*3+c]=wallIndirect[t*3+c]}});

  /* --- blur, dilate and pack --- */
  const blur=(buf:Float32Array,bw:number,bh:number,offset:number,valid:((x:number,y:number)=>boolean)|null)=>{const src=buf.slice(offset*3,(offset+bw*bh)*3);for(let y=0;y<bh;y++)for(let x=0;x<bw;x++){if(valid&&!valid(x,y))continue;let r=0,g=0,b=0,c=0;for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){const sx=x+ox,sy=y+oy;if(sx<0||sy<0||sx>=bw||sy>=bh||(valid&&!valid(sx,sy)))continue;const i=(sy*bw+sx)*3;r+=src[i];g+=src[i+1];b+=src[i+2];c++}const i=(offset+y*bw+x)*3;buf[i]=r/c;buf[i+1]=g/c;buf[i+2]=b/c}};
  const isOpen=(x:number,y:number)=>open[y*fw+x]===1;
  const half=THREE.DataUtils.toHalfFloat,texture=(data:Uint16Array<ArrayBuffer>,tw:number,th:number)=>{const t=new THREE.DataTexture(data,tw,th,THREE.RGBAFormat,THREE.HalfFloatType);t.magFilter=t.minFilter=THREE.LinearFilter;t.channel=1;t.needsUpdate=true;return t};
  const dilate=(buf:Float32Array,pw:number,ph:number,valid:(x:number,y:number)=>boolean)=>{const out=buf.slice();for(let y=0;y<ph;y++)for(let x=0;x<pw;x++){if(valid(x,y))continue;let r=0,g=0,b=0,c=0;for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){const sx=x+ox,sy=y+oy;if(sx<0||sy<0||sx>=pw||sy>=ph||!valid(sx,sy))continue;const i=(sy*pw+sx)*3;r+=buf[i];g+=buf[i+1];b+=buf[i+2];c++}if(c){const i=(y*pw+x)*3;out[i]=r/c;out[i+1]=g/c;out[i+2]=b/c}}return out};
  const plane=(p:number)=>{const ind=planeIndirect[p];blur(ind,fw,fh,0,isOpen);blur(ind,fw,fh,0,isOpen);const dir=planeDirect[p];blur(dir,fw,fh,0,isOpen);const sum=new Float32Array(fw*fh*3);for(let i=0;i<sum.length;i++)sum[i]=ind[i]+dir[i];const d=dilate(sum,fw,fh,isOpen),data=new Uint16Array(fw*fh*4);for(let i=0;i<fw*fh;i++){for(let c=0;c<3;c++)data[i*4+c]=half(d[i*3+c]);data[i*4+3]=half(1)}return texture(data,fw,fh)};
  const cols=Math.ceil(Math.sqrt(n)),tileW=PER_CELL+PAD*2,tileH=WALL_ROWS+PAD*2,aw=cols*tileW,ah=Math.ceil(n/cols)*tileH,atlas=new Uint16Array(aw*ah*4);
  for(let k=0;k<n;k++){blur(wallIndirect,PER_CELL,WALL_ROWS,k*texels,null);blur(wallIndirect,PER_CELL,WALL_ROWS,k*texels,null);
    const ax=(k%cols)*tileW,ay=Math.floor(k/cols)*tileH;for(let y=0;y<tileH;y++)for(let x=0;x<tileW;x++){const i=Math.min(PER_CELL-1,Math.max(0,x-PAD)),j=Math.min(WALL_ROWS-1,Math.max(0,y-PAD)),t=(k*texels+j*PER_CELL+i)*3,o=((ay+y)*aw+ax+x)*4;for(let c=0;c<3;c++)atlas[o+c]=half(wallDirect[t+c]+wallIndirect[t+c]);atlas[o+3]=half(1)}}
  const faceUv=(k:number,u:number,v:number):[number,number]=>[((k%cols)*tileW+PAD+u*PER_CELL)/aw,(Math.floor(k/cols)*tileH+PAD+v*WALL_ROWS)/ah];

  /* --- probe: average light at chest height, used by everything that is not a wall or floor --- */
  const per=4,pw=w*per,ph=h*per,pstep=TILE/per,probe=new Float32Array(pw*ph*3),popen=(x:number,y:number)=>world.solid[Math.floor(y/per)*w+Math.floor(x/per)]===0;
  for(let z=0;z<ph;z++)for(let x=0;x<pw;x++){if(!popen(x,z))continue;const wx=(x+.5)*pstep-halfX,wz=(z+.5)*pstep-halfZ,o=(z*pw+x)*3;for(const y of [.9,2.1]){lampLight(wx,y,wz,0,0,0,probe,o);gather(wx,y,wz,0,0,0,24,probe,o)}for(let c=0;c<3;c++)probe[o+c]*=.5}
  blur(probe,pw,ph,0,popen);const pd=dilate(probe,pw,ph,popen),pdata=new Uint16Array(pw*ph*4);for(let i=0;i<pw*ph;i++){for(let c=0;c<3;c++)pdata[i*4+c]=half(pd[i*3+c]);pdata[i*4+3]=half(1)}
  return{floor:plane(0),ceiling:map.roofed?plane(1):null,walls:texture(atlas,aw,ah),probe:texture(pdata,pw,ph),faceUv};
}
