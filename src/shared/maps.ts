export const TILE = 4;
/** Height of every wall, and of the roof on roofed maps. */
export const WALL_HEIGHT = 4.6;
/** Cover crates: half-width of the square footprint, and height. */
export const COVER_HALF = .88;
export const COVER_HEIGHT = 1.55;
export type GameMap = { id:string; title:string; subtitle:string; rows:string[]; spawns:{red:[number,number];blue:[number,number]}; sites:{a:[number,number];b:[number,number]}; cover:[number,number][]; roofed:boolean; palette:{wall:number;floor:number;accent:number;sky:number} };
export const MAPS:Record<string,GameMap>={
  industrial:{id:'industrial',title:'IRONWORKS',subtitle:'Industrial facility · 2 routes · tight rotations',rows:[
    '#################','#.....#.........#','#.###.#.#######.#','#.#...#.....#...#','#.#.#####.#.#.###','#.#.....#.#.....#','#.#####.#.#####.#','#.....#.#.....#.#','###.#.#.###.#.#.#','#...#.#.....#...#','#.#.#.#######.###','#.#.#.....#.....#','#.#.#####.#.###.#','#.#.....#.#...#.#','#.#####.#.###.#.#','#...............#','#################'],spawns:{red:[1.5,1.5],blue:[15.5,15.5]},sites:{a:[4.5,3.5],b:[12.5,13.5]},cover:[[1,3],[3,3],[11,3],[5,7],[13,7],[3,11],[10,13],[14,11],[8,15]],roofed:true,palette:{wall:0x263640,floor:0x171f25,accent:0x51f2d8,sky:0x080e17}},
  oldtown:{id:'oldtown',title:'OLDTOWN',subtitle:'Urban district · alleys · central courtyard',rows:[
    '#################','#....#.....#....#','#....#.....#....#','#....#.....#....#','###..#.###.#..###','#......#...#....#','#.##...#...#..#.#','#.#....#...#....#','#.#.####...####.#','#...#.........#.#','###.#.#####...#.#','#...#.....#...#.#','#.####.##.#.###.#','#......##.#.....#','#.#########.###.#','#...............#','#################'],spawns:{red:[1.5,1.5],blue:[15.5,15.5]},sites:{a:[4.5,5.5],b:[12.5,11.5]},cover:[[1,3],[3,2],[5,6],[12,5],[3,10],[9,10],[13,13],[8,15]],roofed:false,palette:{wall:0x37313a,floor:0x202027,accent:0xffb05b,sky:0x100d17}}
};
export const MAP_IDS=Object.keys(MAPS);
export function cellFor(map:GameMap,x:number,z:number){return{x:Math.floor(x/TILE+map.rows[0].length/2),z:Math.floor(z/TILE+map.rows.length/2)}}
export function atCell(map:GameMap,x:number,z:number){return{x:(x-map.rows[0].length/2)*TILE,z:(z-map.rows.length/2)*TILE}}
export function isSolid(map:GameMap,x:number,z:number){const c=cellFor(map,x,z);return c.x<0||c.z<0||c.z>=map.rows.length||c.x>=map.rows[0].length||map.rows[c.z][c.x]==='#'}
