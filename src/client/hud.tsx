import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {MAPS,atCell} from '../shared/maps';
import {WEAPONS,type Mode,type RoomPlayer,type Snapshot,type WeaponId} from '../shared/types';
import type {Game,Quality,Settings} from './game/engine';

export const modeName=(m:Mode)=>m==='tdm'?'TEAM DEATHMATCH':m==='ffa'?'FREE FOR ALL':'BREACH & DEFUSE';
export type FeedEvent={key:number;kind:'kill'|'notice';at:number;text?:string;killer?:string;victim?:string;killerId?:string;victimId?:string;weapon?:string;headshot?:boolean;team?:string};
const time=(n:number)=>{const x=Math.max(0,Math.ceil(n));return`${String(Math.floor(x/60)).padStart(2,'0')}:${String(x%60).padStart(2,'0')}`};
const SLOTS:[WeaponId,string][]=[['rifle','AR-4'],['sniper','M-90'],['pistol','P12'],['shotgun','B-12'],['smg','VX']];

/* ------------------------------------------------------------------ settings */

const DEFAULTS:Settings={sensitivity:1,fov:72,volume:.8,quality:'auto'};
export function loadSettings():Settings{try{const v={...DEFAULTS,...JSON.parse(localStorage.getItem('ll-settings')||'{}')};const n=(x:unknown,a:number,b:number,d:number)=>typeof x==='number'&&x>=a&&x<=b?x:d;return{sensitivity:n(v.sensitivity,.1,4,1),fov:n(v.fov,55,95,72),volume:n(v.volume,0,1,.8),quality:['auto','low','medium','high'].includes(v.quality)?v.quality:'auto'}}catch{return DEFAULTS}}
export const saveSettings=(s:Settings)=>localStorage.setItem('ll-settings',JSON.stringify(s));
export function SettingsFields({value:v,onChange}:{value:Settings;onChange:(s:Settings)=>void}){
  return <>
    <label>Mouse sensitivity <input type="range" min=".2" max="3" step=".05" value={v.sensitivity} onChange={e=>onChange({...v,sensitivity:+e.target.value})}/><b>{v.sensitivity.toFixed(2)}×</b></label>
    <label>Field of view <input type="range" min="60" max="90" step="1" value={v.fov} onChange={e=>onChange({...v,fov:+e.target.value})}/><b>{v.fov}°</b></label>
    <label>Volume <input type="range" min="0" max="1" step=".05" value={v.volume} onChange={e=>onChange({...v,volume:+e.target.value})}/><b>{Math.round(v.volume*100)}%</b></label>
    <label>Graphics <select value={v.quality} onChange={e=>onChange({...v,quality:e.target.value as Quality})}><option value="auto">Auto</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
  </>;
}

/* ------------------------------------------------------------------ game host */

export function GameView({snapshot,selfId,socket,settings,onSettings,onLeave,children}:{snapshot:Snapshot;selfId:string;socket:WebSocket|null;settings:Settings;onSettings:(s:Settings)=>void;onLeave:()=>void;children:(game:Game|null)=>ReactNode}){
  const host=useRef<HTMLDivElement>(null),[game,setGame]=useState<Game|null>(null),[locked,setLocked]=useState(false),[failed,setFailed]=useState(''),snap=useRef(snapshot),socketRef=useRef(socket),settingsRef=useRef(settings);
  snap.current=snapshot;socketRef.current=socket;settingsRef.current=settings;
  const touch=useMemo(()=>matchMedia('(pointer: coarse)').matches,[]);
  useEffect(()=>{
    let made:Game|null=null,gone=false;
    // Let the loading screen paint before the heavy work starts.
    const id=setTimeout(async()=>{try{const {Game}=await import('./game/engine');if(gone||!host.current)return;made=new Game(host.current,snap.current,selfId,socketRef.current,settingsRef.current);made.onLock=setLocked;setGame(made);if(import.meta.env.DEV)(window as any).__game=made}catch(e){console.error(e);if(!gone)setFailed('This browser could not start 3D graphics. Turn on hardware acceleration, or try another browser.')}},40);
    return()=>{gone=true;clearTimeout(id);made?.dispose();setGame(null);setLocked(false)};
  },[snapshot.map,selfId,settings.quality]);
  useEffect(()=>game?.setSocket(socket),[game,socket]);
  useEffect(()=>game?.setSettings(settings),[game,settings]);
  const live=snapshot.status==='match';
  // Ctrl+W closes a tab and Ctrl is crouch, so ask before leaving a running match.
  useEffect(()=>{if(!live)return;const stop=(e:BeforeUnloadEvent)=>e.preventDefault();addEventListener('beforeunload',stop);return()=>removeEventListener('beforeunload',stop)},[live]);
  useEffect(()=>{if(!live)document.exitPointerLock?.()},[live]);
  const hold=(name:'fire'|'aim'|'jump'|'reload'|'swap')=>({onPointerDown:(e:React.PointerEvent)=>{e.preventDefault();game?.touchButton(name,true)},onPointerUp:()=>game?.touchButton(name,false),onPointerCancel:()=>game?.touchButton(name,false),onPointerLeave:()=>game?.touchButton(name,false)});
  return <div className="gameview">
    <div className="stage" ref={host}/>
    {children(game)}
    {touch&&game&&<div className="touchPad"><button className="fire" {...hold('fire')}>FIRE</button><button className="aim" {...hold('aim')}>AIM</button><button className="jump" {...hold('jump')}>JUMP</button><button className="reload" {...hold('reload')}>RELOAD</button><button className="swap" {...hold('swap')}>SWAP</button></div>}
    {!game&&<div className="deploy"><div><small>{failed?'CANNOT DEPLOY':'DEPLOYING TO'}</small><strong>{failed||MAPS[snapshot.map]?.title}</strong>{!failed&&<i/>}</div></div>}
    {game&&live&&!locked&&!touch&&<div className="pause" onClick={e=>{if(e.target===e.currentTarget)game.capture()}}><div className="card pausecard">
      <div className="kicker"><i/> {modeName(snapshot.mode)} · {MAPS[snapshot.map]?.title}</div>
      <button className="primary" onClick={()=>game.capture()}>CLICK TO PLAY <b>↗</b></button>
      <div className="keys">{[['WASD','Move'],['SHIFT','Sprint'],['SPACE','Jump · vault'],['C','Crouch · slide'],['LMB','Fire'],['RMB','Aim'],['R','Reload'],['1–5 / WHEEL','Weapons'],['Q','Last weapon'],['E','Plant · defuse']].map(([k,v])=><span key={k}><b>{k}</b>{v}</span>)}</div>
      <div className="settings inline"><SettingsFields value={settings} onChange={onSettings}/></div>
      <button className="secondary" onClick={onLeave}>LEAVE MATCH</button>
    </div></div>}
  </div>;
}

/* ------------------------------------------------------------------ HUD */

export function HUD({snapshot:s,selfId,events,tab,game}:{snapshot:Snapshot;selfId:string;events:FeedEvent[];tab:boolean;game:Game|null}){
  const me=s.players.find(p=>p.id===selfId);if(!me||!game)return null;
  const now=Date.now(),feed=events.filter(e=>now-e.at<6000).slice(-5),w=WEAPONS[me.weapon],ammo=me.ammo[me.weapon],lead=[...s.players].sort((a,b)=>b.kills-a.kills),mine=[...events].reverse().find(e=>e.kind==='kill'&&e.killerId===selfId&&now-e.at<2200),killer=!me.alive?[...events].reverse().find(e=>e.kind==='kill'&&e.victimId===selfId):undefined,low=ammo.mag<=Math.ceil(w.mag*.25);
  return <div className={'gameui'+(s.status==='post'?' faded':'')}>
    <Reticle game={game} alive={me.alive}/>
    {me.alive&&me.health<=35&&<div className="critical">CRITICAL</div>}
    {!me.alive&&<div className="deadOverlay">ELIMINATED<small>{killer?<>BY <b>{killer.killer}</b> · {killer.weapon}{killer.headshot?' · HEADSHOT':''}</>:null}</small><small>{s.mode==='defusal'?'WAITING FOR THE NEXT ROUND':`REDEPLOYING IN ${Math.max(1,Math.ceil((me.respawnAt-s.t)/1000))}`}</small></div>}
    {mine&&<div className="killBanner" key={mine.key}>{mine.headshot?'HEADSHOT':'ELIMINATED'} <b>{mine.victim}</b><small>+{mine.headshot?120:100}</small></div>}
    <div className="gameTop"><div className="brand">LL <small>{MAPS[s.map]?.title} · {modeName(s.mode)}</small></div>
      <div className="roundinfo">{s.mode==='ffa'?null:<span className="side red">{s.mode==='defusal'?s.round.red:s.scores.red}</span>}<div><b>{s.mode==='defusal'?time(s.bomb.state==='planted'?s.bomb.seconds:s.round.timeLeft):time(s.timeLeft)}</b><small>{s.mode==='defusal'?`ROUND ${s.round.number}`:`FIRST TO ${s.killsToWin}`}</small></div>{s.mode==='ffa'?null:<span className="side blue">{s.mode==='defusal'?s.round.blue:s.scores.blue}</span>}</div>
      <div className="teamscore">{s.mode==='ffa'?<><span>YOU</span><b>{me.kills}</b><span>LEAD</span><b>{lead[0]?.kills||0}</b></>:<><span>K</span><b>{me.kills}</b><span>D</span><b>{me.deaths}</b></>}</div></div>
    <div className="feed">{feed.map(e=><div key={e.key} className={e.kind==='kill'?'killfeed'+(e.killerId===selfId||e.victimId===selfId?' own':''):''}>{e.kind==='kill'?<><b className={s.mode==='ffa'?'':e.team}>{e.killer}</b><i>{e.weapon}{e.headshot?' ✦':''}</i><b>{e.victim}</b></>:e.text}</div>)}</div>
    <div className="gameBottom">
      <div className="vitals"><div><strong className={me.health<=35?'hurt':''}>{me.health}</strong><small>HEALTH</small><strong className="armor">{Math.round(me.armor)}</strong><small>ARMOR</small></div><div className="bar"><i style={{width:me.health+'%'}} className={me.health<=35?'hurt':''}/></div><div className="bar thin"><i style={{width:me.armor*2+'%'}}/></div></div>
      <div className="ammoBox"><small>{w.name}</small><strong className={low?'low':''}>{ammo.mag}<em>/ {ammo.reserve}</em></strong><div className="mag">{Array.from({length:Math.min(w.mag,32)},(_,i)=><i key={i} className={i<ammo.mag?'':'spent'}/>)}</div><div className="slots">{SLOTS.map(([id,label],i)=><span key={id} className={id===me.weapon?'on':''}><b>{i+1}</b>{label}</span>)}</div></div>
    </div>
    <MiniMap s={s} me={me} game={game}/>
    {s.mode==='defusal'&&<Objective s={s} me={me}/>}
    {tab&&<Scoreboard s={s} selfId={selfId}/>}
  </div>;
}

/** Crosshair, scope, hit marker, reload ring and damage arrows, updated every frame without React. */
function Reticle({game,alive}:{game:Game;alive:boolean}){
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{let raf=0;const q=<T extends Element=HTMLElement>(s:string)=>root.current!.querySelector<T>(s)!,cross=q('.crosshair'),scope=q('.scope'),marker=q('.marker'),ring=q<SVGCircleElement>('.reload circle:last-child'),reload=q('.reload'),arrows=[...root.current!.querySelectorAll<HTMLElement>('.hurtArrow')];
    const tick=()=>{raf=requestAnimationFrame(tick);const h=game.hud,now=performance.now();
      cross.style.setProperty('--gap',Math.min(90,3+h.spread*1.1).toFixed(1)+'px');cross.style.opacity=h.weapon==='sniper'?'0':String(Math.max(0,1-h.ads*1.6)*(h.sprint?.35:1));
      scope.style.opacity=h.scoped?'1':'0';
      const hit=now-h.hitAt,kill=now-h.killAt<340;marker.style.opacity=String(Math.max(0,1-hit/(kill?340:210)));marker.className='marker'+(kill?' kill':h.hitHead?' head':'');marker.style.transform=`translate(-50%,-50%) scale(${(1+Math.max(0,1-hit/90)*.45).toFixed(2)})`;
      const t=h.reloadStart<0?1:(now-h.reloadStart)/(h.reloadTime*1000);reload.style.opacity=t<1?'1':'0';if(t<1)ring.style.strokeDashoffset=String(100*(1-t));
      arrows.forEach((a,i)=>{const d=h.hurt[i],k=d?1-(now-d.at)/1300:0;a.style.opacity=String(Math.max(0,k));if(k>0)a.style.transform=`rotate(${Math.atan2(d.x-h.x,-(d.z-h.z))-h.yaw}rad)`});
    };tick();return()=>cancelAnimationFrame(raf)},[game]);
  return <div ref={root} className="reticle" style={{visibility:alive?'visible':'hidden'}}>
    <div className="scope"><i/><b/><em/></div>
    <div className="crosshair"><i/><i/><i/><i/><b/></div>
    <div className="marker"><i/><i/><i/><i/></div>
    <svg className="reload" viewBox="0 0 36 36"><circle cx="18" cy="18" r="15.9"/><circle cx="18" cy="18" r="15.9" pathLength="100"/></svg>
    {[0,1,2,3].map(i=><div className="hurtArrow" key={i}><i/></div>)}
  </div>;
}

/** Rotating radar centred on the player. */
function MiniMap({s,me,game}:{s:Snapshot;me:RoomPlayer;game:Game}){
  const canvas=useRef<HTMLCanvasElement>(null),latest=useRef({s,me});latest.current={s,me};
  useEffect(()=>{const map=MAPS[s.map],size=168,scale=devicePixelRatio>1?2:1,c=canvas.current!,g=c.getContext('2d')!;c.width=c.height=size*scale;const cell=15,base=document.createElement('canvas');base.width=map.rows[0].length*cell*scale;base.height=map.rows.length*cell*scale;
    const b=base.getContext('2d')!;b.scale(scale,scale);b.fillStyle='#8fb3b8';map.rows.forEach((row,z)=>[...row].forEach((ch,x)=>{if(ch!=='#'){b.globalAlpha=.2;b.fillRect(x*cell,z*cell,cell+.5,cell+.5);b.globalAlpha=.95;for(const [dx,dz,ax,az,w,h] of [[1,0,cell-1,0,1.5,cell],[-1,0,0,0,1.5,cell],[0,1,0,cell-1,cell,1.5],[0,-1,0,0,cell,1.5]])if(map.rows[z+dz]?.[x+dx]==='#')b.fillRect(x*cell+ax,z*cell+az,w,h)}}));b.globalAlpha=.75;for(const [x,z] of map.cover)if(map.rows[z][x]!=='#')b.fillRect((x+.28)*cell,(z+.28)*cell,cell*.44,cell*.44);
    b.globalAlpha=1;b.font='800 13px "Barlow Condensed",sans-serif';b.textAlign='center';b.textBaseline='middle';
    let raf=0;const px=(x:number,z:number)=>[(x/4+map.rows[0].length/2)*cell,(z/4+map.rows.length/2)*cell];
    const draw=()=>{raf=requestAnimationFrame(draw);const {s,me}=latest.current,h=game.hud,[cx,cz]=px(h.x,h.z);g.setTransform(scale,0,0,scale,0,0);g.clearRect(0,0,size,size);g.save();g.beginPath();g.arc(size/2,size/2,size/2-2,0,7);g.fillStyle='#071016c4';g.fill();g.clip();g.translate(size/2,size/2);g.rotate(-h.yaw);g.translate(-cx,-cz);g.drawImage(base,0,0,base.width/scale,base.height/scale);
      const dot=(x:number,z:number,color:string,r:number)=>{const [a,b]=px(x,z);g.fillStyle=color;g.beginPath();g.arc(a,b,r,0,7);g.fill()};
      if(s.mode==='defusal')for(const [label,site,color] of [['A',map.sites.a,'#54e9d0'],['B',map.sites.b,'#ffa45c']] as const){const p=atCell(map,site[0],site[1]),[a,b]=px(p.x,p.z);g.save();g.translate(a,b);g.rotate(h.yaw);g.fillStyle=color;g.font='800 13px "Barlow Condensed",sans-serif';g.textAlign='center';g.textBaseline='middle';g.fillText(label,0,0);g.restore()}
      for(const p of s.players)if(p.id!==me.id&&p.alive&&s.mode!=='ffa'&&p.team===me.team)dot(p.position.x,p.position.z,p.team==='red'?'#ff6770':'#6bc5ff',3.2);
      if(s.bomb.state==='planted')dot(s.bomb.x,s.bomb.z,Date.now()%600<300?'#ffd06f':'#ff5030',4);
      g.restore();g.save();g.translate(size/2,size/2);g.fillStyle='#fff';g.beginPath();g.moveTo(0,-6);g.lineTo(4.4,5);g.lineTo(0,2.6);g.lineTo(-4.4,5);g.fill();g.restore();g.strokeStyle='#bbede040';g.lineWidth=1.5;g.beginPath();g.arc(size/2,size/2,size/2-1.5,0,7);g.stroke()};
    draw();return()=>cancelAnimationFrame(raf)},[game,s.map]);
  return <canvas className="minimap" ref={canvas}/>;
}

function Objective({s,me}:{s:Snapshot;me:RoomPlayer}){
  const b=s.bomb,carrying=b.carrier===me.id&&b.state==='carried',near=b.state==='planted'&&Math.hypot(me.position.x-b.x,me.position.z-b.z)<2.8;
  const text=b.state==='planted'?(me.team==='blue'?(near?'HOLD E TO DEFUSE':'DEVICE PLANTED · FIND AND DEFUSE IT'):'DEVICE PLANTED · DEFEND IT'):b.state==='defused'?'DEVICE DEFUSED':b.state==='exploded'?'DEVICE DETONATED':carrying?'YOU HAVE THE DEVICE · PRESS E AT SITE A OR B':me.team==='red'?'ESCORT THE DEVICE TO A SITE':'DEFEND THE SITES';
  return <div className={'bombHud '+b.state}>{text}{b.progress>0&&b.state==='planted'&&<div className="bar"><i style={{width:Math.min(100,b.progress/5*100)+'%'}}/></div>}</div>;
}

function Scoreboard({s,selfId}:{s:Snapshot;selfId:string}){
  const sorted=[...s.players].sort((a,b)=>b.score-a.score||b.kills-a.kills),groups=s.mode==='ffa'?[['',sorted]] as const:([['red',sorted.filter(p=>p.team==='red')],['blue',sorted.filter(p=>p.team==='blue')]] as const);
  return <div className="scoreboard card"><div className="sectionlabel">{modeName(s.mode)} <b>{MAPS[s.map]?.title}</b></div>{groups.map(([team,list])=><div key={team} className={'group '+team}><div className="stathead"><span>{team?`${team.toUpperCase()} TEAM`:'OPERATOR'}</span><span>SCORE</span><span>K</span><span>D</span><span>A</span></div>{list.map(p=><div className={'statrow'+(p.id===selfId?' own':'')+(p.alive?'':' out')} key={p.id}><span>{p.name}{p.connected?'':' · RECONNECTING'}</span><span>{p.score}</span><span>{p.kills}</span><span>{p.deaths}</span><span>{p.assists}</span></div>)}</div>)}</div>;
}
