export type Mode='tdm'|'ffa'|'defusal';
export type WeaponId='rifle'|'sniper'|'pistol'|'shotgun'|'smg';
export const WEAPONS:Record<WeaponId,{name:string;mag:number;reserve:number;reload:number;delay:number;damage:number;range:number;pellets:number;spread:number}>= {
 rifle:{name:'AR-4 // RIFLE',mag:30,reserve:90,reload:1.85,delay:.105,damage:28,range:85,pellets:1,spread:.009},
 sniper:{name:'M-90 // MARKSMAN',mag:5,reserve:25,reload:2.35,delay:1.05,damage:94,range:120,pellets:1,spread:.001},
 pistol:{name:'P12 // SIDEARM',mag:15,reserve:60,reload:1.25,delay:.22,damage:34,range:55,pellets:1,spread:.012},
 shotgun:{name:'B-12 // BREACHER',mag:8,reserve:32,reload:2.05,delay:.78,damage:13,range:26,pellets:8,spread:.055},
 smg:{name:'VX // COMPACT',mag:32,reserve:96,reload:1.55,delay:.072,damage:21,range:48,pellets:1,spread:.02}
};
export type RoomPlayer={id:string;name:string;team:'red'|'blue';host:boolean;connected:boolean;kills:number;deaths:number;assists:number;score:number;health:number;armor:number;alive:boolean;respawnAt:number;position:{x:number;y:number;z:number};yaw:number;pitch:number;weapon:WeaponId;ammo:Record<WeaponId,{mag:number;reserve:number}>;crouched:boolean;ads:boolean;reloading:boolean;
 /** Goes up every time the player spawns, so clients can tell a respawn from movement. */
 life:number};
/** One pellet's impact: point, surface normal and what it struck. */
export type ShotHit={p:[number,number,number];n:[number,number,number];s:'player'|'wall'|'crate'|'floor'|'ceiling'|'none'};
export type SelfState={ack:number;move:import('./physics').MoveState};
export type Snapshot={type:'snapshot';
 /** Server clock when this was sent, in milliseconds. */
 t:number;
 /** Only present in the copy sent to that player. */
 self?:SelfState;players:RoomPlayer[];mode:Mode;map:string;status:'lobby'|'match'|'post';timeLeft:number;scores:{red:number;blue:number};killsToWin:number;killFeed:{killer:string;victim:string;weapon:string;headshot:boolean;at:number}[];bomb:{state:'carried'|'planted'|'defused'|'exploded';x:number;z:number;carrier:string|null;seconds:number;progress:number};round:{red:number;blue:number;number:number;phase:'live'|'buy'|'ended';timeLeft:number};host:string;settings:{duration:number;killsToWin:number;roundsToWin:number};winner:string|null};
