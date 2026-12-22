/** Procedural weapon models, shared by the first-person view and the other players. Barrels point along -Z. */
import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import type {WeaponId} from '../../shared/types';

export type WeaponMaterials={metal:THREE.Material;polymer:THREE.Material;accent:THREE.Material;glass:THREE.Material;/** Illuminated sight dot. */dot:THREE.Material};
export type WeaponModel={root:THREE.Group;/** Parts that move on their own. */mag:THREE.Group;bolt:THREE.Group;muzzle:THREE.Vector3;ejector:THREE.Vector3;/** Eye line when aiming. */sight:number;grip:THREE.Vector3;support:THREE.Vector3;length:number};

type Kind=keyof WeaponMaterials;type Pt=[number,number];
class Builder{
  private parts:Record<string,Partial<Record<Kind,THREE.BufferGeometry[]>>>={};part='root';
  private push(kind:Kind,g:THREE.BufferGeometry,shade:number){const n=g.index?g.toNonIndexed():g;n.deleteAttribute('uv');n.deleteAttribute('uv1');n.setAttribute('color',new THREE.BufferAttribute(new Float32Array(n.attributes.position.count*3).fill(shade),3));((this.parts[this.part]??={})[kind]??=[]).push(n)}
  /** Side profile in (forward, up) coordinates, extruded to `width` with bevelled edges. */
  profile(kind:Kind,pts:Pt[],width:number,{x=0,bevel=.003,shade=1}={}){const s=new THREE.Shape(pts.map(([f,y])=>new THREE.Vector2(f,y))),g=new THREE.ExtrudeGeometry(s,{depth:Math.max(.001,width-bevel*2),bevelEnabled:bevel>0,bevelSize:bevel,bevelThickness:bevel,bevelSegments:1,bevelOffset:-bevel,curveSegments:4});g.translate(0,0,-(width-bevel*2)/2);g.rotateY(Math.PI/2);g.translate(x,0,0);this.push(kind,g,shade);return this}
  box(kind:Kind,f0:number,f1:number,y0:number,y1:number,width:number,o:{x?:number;bevel?:number;shade?:number}={}){return this.profile(kind,[[f0,y0],[f1,y0],[f1,y1],[f0,y1]],width,{bevel:Math.min(.003,(y1-y0)/3,(f1-f0)/3,width/3),...o})}
  tube(kind:Kind,f0:number,f1:number,y:number,r0:number,r1=r0,{x=0,sides=14,shade=1}={}){const g=new THREE.CylinderGeometry(r1,r0,f1-f0,sides);g.rotateX(-Math.PI/2);g.translate(x,y,-(f0+f1)/2);this.push(kind,g,shade);return this}
  teeth(kind:Kind,f0:number,f1:number,y:number,width:number){for(let f=f0;f<f1-.006;f+=.0125)this.box(kind,f,f+.007,y,y+.0055,width,{bevel:0,shade:.8});return this}
  ring(kind:Kind,f0:number,f1:number,y:number,half:number,t:number){this.box(kind,f0,f1,y-half-t,y-half,half*2+t*2).box(kind,f0,f1,y+half,y+half+t,half*2+t*2);for(const s of [-1,1])this.box(kind,f0,f1,y-half,y+half,t,{x:s*(half+t/2)});return this}
  build(m:WeaponMaterials,parent:THREE.Group){const out:Record<string,THREE.Group>={};for(const [name,kinds] of Object.entries(this.parts)){const g=name==='root'?parent:new THREE.Group();if(g!==parent)parent.add(g);out[name]=g;for(const [k,list] of Object.entries(kinds)){const geo=mergeGeometries(list!);list!.forEach(x=>x.dispose());const mesh=new THREE.Mesh(geo,m[k as Kind]);mesh.frustumCulled=false;g.add(mesh)}}return out}
}

export function buildWeapon(id:WeaponId,m:WeaponMaterials):WeaponModel{
  const b=new Builder(),root=new THREE.Group();let muzzle=0,barrelY=.055,sight=.12,support:[number,number]=[.27,.0],eject=.06;
  if(id==='rifle'){
    b.box('metal',-.09,.17,.034,.086,.046).profile('metal',[[-.09,.036],[.112,.036],[.112,-.02],[.045,-.024],[.03,-.006],[-.05,-.004],[-.09,.012]],.04,{shade:.8})
     .profile('polymer',[[-.04,.0],[.016,-.002],[-.004,-.1],[-.054,-.094]],.034,{bevel:.006}).box('metal',.015,.048,-.034,-.03,.01).box('metal',.02,.026,-.026,-.004,.006,{shade:1.3})
     .profile('polymer',[[.17,.03],[.182,.022],[.41,.022],[.42,.03],[.42,.078],[.41,.086],[.17,.086]],.052,{bevel:.007});
    for(let i=0;i<5;i++)for(const s of [-1,1])b.box('metal',.198+i*.043,.226+i*.043,.044,.064,.004,{x:s*.0265,shade:.35});
    b.box('metal',-.085,.42,.086,.092,.02).teeth('metal',-.082,.42,.092,.021)
     .tube('metal',.42,.55,.055,.0085).tube('metal',.545,.605,.055,.0135,.0125,{sides:10}).box('metal',.555,.592,.052,.058,.03,{shade:.3}).box('metal',.41,.428,.05,.1,.018)
     .tube('metal',-.2,-.09,.058,.0135).profile('polymer',[[-.3,.08],[-.165,.076],[-.165,.04],[-.2,.034],[-.262,-.048],[-.3,-.052]],.036,{bevel:.006}).box('polymer',-.308,-.298,-.055,.083,.04,{shade:.6})
     .box('accent',.02,.105,.066,.0705,.0475).box('metal',.03,.09,.052,.066,.004,{x:.0235,shade:.3})
     .box('metal',-.005,.062,.098,.108,.03).ring('metal',.0,.06,.136,.0165,.0045).box('glass',.05,.051,.12,.152,.031,{bevel:0}).box('dot',.052,.0522,.1355,.1365,.001,{bevel:0});
    b.part='mag';b.profile('polymer',[[.05,-.018],[.106,-.018],[.114,-.09],[.132,-.168],[.08,-.18],[.06,-.095]],.026,{bevel:.004,shade:1.15}).profile('metal',[[.077,-.176],[.135,-.163],[.137,-.172],[.079,-.187]],.031);
    b.part='bolt';b.box('metal',-.1,-.075,.072,.082,.05,{shade:1.4});muzzle=.61;sight=.136;support=[.29,.012];
  }else if(id==='sniper'){
    b.profile('polymer',[[-.33,.062],[-.12,.05],[-.075,.028],[.2,.03],[.42,.034],[.42,.012],[.18,-.006],[.02,-.01],[-.03,-.012],[-.055,-.09],[-.1,-.086],[-.09,-.01],[-.14,-.006],[-.2,-.05],[-.33,-.055]],.044,{bevel:.007,shade:1.1})
     .box('polymer',-.342,-.33,-.058,.066,.042,{shade:.5}).box('polymer',-.27,-.13,.062,.082,.032).tube('metal',-.1,.17,.05,.0185,.0185,{sides:10}).tube('metal',.17,.36,.05,.0155,.012).tube('metal',.36,.69,.05,.012,.0095)
     .tube('metal',.68,.755,.05,.0165,.0165,{sides:8}).box('metal',.695,.705,.045,.055,.036,{shade:.3}).box('metal',.72,.73,.045,.055,.036,{shade:.3})
     .box('metal',-.06,.13,.066,.074,.022).tube('metal',-.09,.14,.108,.0155).tube('metal',.13,.215,.108,.0165,.027).tube('metal',.21,.222,.108,.029).tube('metal',-.135,-.085,.108,.021,.0165).tube('glass',.221,.2225,.108,.026).tube('glass',-.1365,-.135,.108,.018)
     .box('metal',-.045,-.02,.072,.098,.024).box('metal',.085,.11,.072,.098,.024).tube('metal',.02,.045,.133,.011).box('metal',.018,.05,.12,.142,.014).box('metal',.02,.045,.1,.116,.052)
     .box('metal',.02,.055,-.034,-.03,.01).box('accent',.24,.38,.017,.022,.0455);
    for(const s of [-1,1])b.tube('metal',.2,.4,.004,.0055,.0055,{x:s*.017,sides:8}).box('polymer',.19,.205,-.004,.012,.014,{x:s*.017});
    b.part='mag';b.box('metal',.052,.118,-.06,.0,.028,{shade:.9});
    b.part='bolt';b.tube('metal',-.085,-.06,.05,.012).profile('metal',[[-.075,.045],[-.062,.045],[-.062,.055],[-.075,.055]],.05,{x:.032,shade:1.5}).tube('metal',-.082,-.055,.045,.011,.011,{x:.06,shade:.7});muzzle=.76;barrelY=.05;sight=.108;support=[.3,-.008];eject=.05;
  }else if(id==='pistol'){
    b.profile('polymer',[[-.05,.022],[.115,.022],[.115,.006],[.045,.0],[.02,-.004],[-.004,-.105],[-.056,-.1],[-.036,-.004],[-.052,.01]],.028,{bevel:.005}).box('polymer',.024,.062,-.034,-.029,.01).box('polymer',.058,.064,-.032,.002,.01).box('metal',.03,.036,-.022,.0,.006,{shade:1.3})
     .box('metal',.055,.11,-.012,.004,.022,{shade:.7}).box('accent',.06,.105,-.007,-.003,.0235).tube('metal',.115,.135,.04,.0075);
    b.part='bolt';b.profile('metal',[[-.058,.024],[.122,.024],[.122,.05],[.114,.058],[-.05,.058],[-.058,.05]],.027,{bevel:.003,shade:1.1});for(let i=0;i<6;i++)b.box('metal',-.05+i*.008,-.046+i*.008,.028,.054,.0282,{bevel:0,shade:.4});b.box('metal',.028,.06,.044,.0585,.012,{x:.009,shade:.3}).box('metal',-.05,-.043,.058,.066,.016).box('metal',.108,.113,.058,.066,.004).box('accent',.107,.108,.0615,.0655,.004,{bevel:0});
    b.part='mag';b.profile('metal',[[-.047,-.098],[.0,-.103],[-.001,-.112],[-.05,-.107]],.027);muzzle=.14;barrelY=.04;sight=.068;support=[.005,-.06];eject=.045;
  }else if(id==='shotgun'){
    b.profile('metal',[[-.1,.074],[.13,.074],[.14,.066],[.14,.0],[.02,-.008],[-.07,-.004],[-.1,.02]],.042,{bevel:.006}).profile('polymer',[[-.34,.052],[-.1,.066],[-.1,.016],[-.075,-.002],[-.05,-.088],[-.095,-.092],[-.13,-.012],[-.34,-.065]],.038,{bevel:.007,shade:1.1}).box('polymer',-.352,-.34,-.068,.055,.036,{shade:.4})
     .tube('metal',.13,.6,.055,.0125).tube('metal',.13,.53,.02,.0125,.0125,{shade:.85}).tube('metal',.525,.545,.02,.0145).box('metal',.5,.52,.008,.066,.02).box('metal',.15,.6,.069,.074,.007).box('metal',.585,.592,.074,.1,.003).box('dot',.584,.5845,.0965,.1005,.004,{bevel:0}).box('metal',-.0,.012,.08,.094,.004,{x:-.009}).box('metal',-.0,.012,.08,.094,.004,{x:.009})
     .box('metal',-.02,.05,.074,.08,.018).box('metal',.018,.026,-.026,-.006,.006,{shade:1.3}).box('metal',.0,.045,-.034,-.03,.01).box('metal',.02,.09,.035,.058,.004,{x:.0215,shade:.3});
    for(let i=0;i<4;i++)b.tube('accent',-.055+i*.03,-.031+i*.03,.035,.0085,.0085,{x:-.03,sides:10}).tube('metal',-.031+i*.03,-.027+i*.03,.035,.0092,.0092,{x:-.03,sides:10,shade:1.6});
    b.part='bolt';b.tube('polymer',.22,.38,.02,.0245,.0245,{sides:10});for(let i=0;i<7;i++)b.tube('polymer',.232+i*.02,.24+i*.02,.02,.027,.027,{sides:10,shade:.7});
    b.part='mag';b.tube('accent',.02,.07,-.012,.0085,.0085,{sides:10});muzzle=.61;sight=.0985;support=[.3,-.008];eject=.05;
  }else{
    b.profile('polymer',[[-.13,.088],[.2,.088],[.214,.078],[.214,.028],[.16,.016],[.06,.012],[.02,.002],[-.05,.004],[-.13,.03]],.044,{bevel:.008}).profile('polymer',[[-.036,.006],[.018,.004],[.004,-.095],[-.046,-.09]],.034,{bevel:.006}).box('polymer',.018,.056,-.032,-.027,.01).box('metal',.022,.028,-.022,.004,.006,{shade:1.3})
     .box('metal',-.12,.2,.088,.094,.02).teeth('metal',-.118,.2,.094,.021).tube('metal',.21,.245,.055,.0095).tube('metal',.24,.335,.055,.0185,.0185,{sides:12}).box('polymer',.15,.2,-.03,.018,.026,{shade:.9})
     .box('metal',-.26,-.13,.074,.082,.03).box('metal',-.25,-.13,.03,.038,.012).box('polymer',-.272,-.255,-.03,.088,.034,{shade:.7})
     .box('accent',.06,.17,.066,.07,.0455).box('metal',.03,.085,.05,.066,.004,{x:.0225,shade:.3})
     .box('metal',-.01,.045,.099,.106,.026).ring('metal',-.005,.04,.13,.0145,.004).box('glass',.03,.031,.115,.145,.028,{bevel:0}).box('dot',.032,.0322,.1295,.1305,.001,{bevel:0});
    b.part='mag';b.profile('metal',[[.055,.01],[.093,.01],[.1,-.09],[.108,-.165],[.07,-.17],[.062,-.09]],.022,{bevel:.003,shade:.9});
    b.part='bolt';b.box('metal',.1,.118,.07,.082,.018,{x:-.028,shade:1.3});muzzle=.34;sight=.13;support=[.175,-.018];
  }
  const parts=b.build(m,root);
  return{root,mag:parts.mag,bolt:parts.bolt,muzzle:new THREE.Vector3(0,barrelY,-muzzle),ejector:new THREE.Vector3(.03,barrelY+.005,-eject),sight,grip:new THREE.Vector3(0,-.045,.018),support:new THREE.Vector3(0,support[1],-support[0]),length:muzzle};
}

export function disposeWeapon(w:WeaponModel){w.root.traverse(o=>(o as THREE.Mesh).geometry?.dispose())}
