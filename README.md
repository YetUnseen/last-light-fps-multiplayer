# Last Light — multiplayer browser FPS

A compact tactical FPS for up to 10 real players per room. The client is React + TypeScript + Three.js. A single Node.js process hosts the site and the authoritative WebSocket game server; no browser installs are needed.

## Run locally

Requirements: Node.js 20 or newer.

```sh
npm install
npm run build
npm start
```

Open `http://localhost:3000`. To play across devices on the same network, open the host computer's LAN address on the other devices. To let classmates join from separate networks, deploy the Node service publicly and share that URL plus the room code.

For hot reload during development, run `npm start` in one terminal and `npm run dev` in another. Open the Vite URL printed by Vite; its `/ws` route proxies to the Node server on port 3000.

## Deploy to Railway

1. Push this project to a Git repository and create a Railway project from it.
2. Use the project root as the service root. `railway.json` supplies the build command, start command, health check, and one-replica setting.
3. Choose **Europe West · Amsterdam** in the service's region settings for this target audience, then generate a public domain.
4. Open the public HTTPS URL. The browser automatically upgrades its same-origin socket to WSS. Share the URL and private room code with the group.

Keep one server replica: room state is intentionally held in the authoritative process memory, so multiple replicas would split rooms. Room state is temporary and is cleared when the service restarts or deploys. A disconnecting player can rejoin the same room for 25 seconds using a private resume token stored in that browser.

## Controls

- **WASD** move · **Mouse** look · **Left click** fire · **Right click** aim down sights
- **Shift** sprint · **Space** jump, or vault a crate when moving into it · **C** crouch, or slide while sprinting (Ctrl also works, but Ctrl+W closes the tab in most browsers)
- **R** reload · **1–5** or **mouse wheel** switch rifle, sniper, pistol, shotgun, SMG · **Q** last weapon
- **E** plant or defuse in the Breach & Defuse mode
- **Tab** scoreboard · **Esc** release the mouse and open settings

Settings cover mouse sensitivity, field of view, volume and graphics quality, and are saved in the browser. If the game runs slowly, choose a lower graphics quality; it can be changed during a match.

The room host selects Team Deathmatch, Free for All, or Breach & Defuse; chooses Ironworks or Oldtown; adjusts match limits; starts the game; and can remove players from the lobby. Mobile browsers have drag-to-move/look and on-screen buttons, but desktop browsers are the intended competitive target.

## How it fits together

- `src/shared/physics.ts` — movement, collision and ray casts. The browser and the server run the same code, so the browser can move you instantly and the server still decides the result.
- `server/index.ts` — rooms, rules and hit checks. Shots are tested against where the target was on the shooter's screen, up to 350 ms back.
- `src/client/game/` — rendering, animation, effects and sound. Textures, models and sounds are generated in code; there are no asset files.
- `src/client/hud.tsx` — in-match HUD and settings.

## Verification

```sh
npm run build
npm run test:server
```

The server tests exercise real WebSocket clients for room creation/joining, host assignment, speed/damage validation, lag compensation, weapon cadence and ammunition, reload, hit detection and elimination, respawning, reconnect identity, team assignment, and planting/defusing. The physics tests cover collisions, sliding, vaulting, ray casts, and the browser and server agreeing on movement.
