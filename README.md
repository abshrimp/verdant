# VERDANT

**English** | [日本語](README.ja.md)

A demo of an open-world game built with WebGPU. It runs on a custom engine.

![Daytime meadow](docs/screenshots/day.jpg)

| Sunset | Night | Boss |
| --- | --- | --- |
| ![Sunset](docs/screenshots/sunset.jpg) | ![Night](docs/screenshots/night.jpg) | ![Attacking the dragon while it charges a cone attack](docs/screenshots/dragon.jpg) |

## Features

- **Custom WebGPU renderer**: terrain, grass, trees and ocean are each drawn on the GPU.
  - Terrain: CDLOD
  - Grass: GPU culling
  - Trees: GPU-driven, with LODs
  - Ocean: FFT
  - Also a baked terrain shadow pass and HDR output with an anime-landscape colour grade

## Requirements

- A browser with WebGPU: current Chrome or Edge on desktop/Android, or Safari with WebGPU on macOS / iOS.
- Node.js 22.12 or newer (24 recommended) to run from source.

## Getting started

```sh
git clone https://github.com/abshrimp/verdant.git
cd verdant
npm ci
npm run dev
```

Open the URL Vite prints, normally `http://localhost:5173`.

```sh
npm run build     # production build into dist/ (with a precaching service worker)
npm run preview   # serve the build locally
npm test          # CPU regression tests (no GPU needed)
```

The code is formatted with Prettier (settings in `.prettierrc.json`): `npx prettier@3 --write .`; the Python tools use Black (`black tools`).

To test on a phone, serve over HTTPS, for example with `cloudflared tunnel --url http://localhost:5173`. Vite already allows `*.trycloudflare.com`.

## Controls

| Desktop | Touch |
| --- | --- |
| Click the view, move the mouse to look | Drag to look |
| WASD to move, hold Z to walk slowly | Left stick |
| Shift to sprint | Sprint button |
| Space to jump | Jump button |
| X or a short click to attack | Attack button |
| Mouse wheel to zoom, Esc to release the pointer | Pinch to zoom |

The settings menu (top right) has graphics resolution, a frame-rate cap (60 / 30 / unlimited; 30 runs cooler; menus, idle time and sustained slowdowns drop to 30 automatically), FSR 1 upscaling (on by default on high-DPI screens), camera distance, time of day, audio volumes, HUD size, full screen / install, and a progress reset (ATK, max HP and the defeat count back to the start values and back to the start point, after a confirmation).

## URL parameters

| Parameter | Effect |
| --- | --- |
| `?quality=low` / `?quality=high` | Initial terrain and vegetation workload. Touch devices default to `low`. |
| `?water=lite` | Start with the lightweight water instead of FFT water. |
| `?enemy=1`, `2` or `3` | Place one Orc Raider, Frost Yeti or Crimson Dragon near the start, to try them out. |
| `?gpuTime` | Show GPU frame time next to the FPS counter (needs timestamp queries). |
| `?hdr=16` | Keep the 8-byte `rgba16float` HDR target instead of the compact `rg11b10ufloat` one, to compare. |
| `?prepass=0` | Turn off the leaf depth prepass, to compare. |
| `?gen=cpu` | Generate the island on the CPU (Web Workers) instead of the GPU, to compare. |

## Project structure

```
src/
  main.js            app start-up, HUD, settings, main loop
  engine/            renderer, environment and post-processing shaders, day/night,
                     avatar, sword combat, enemies, attack markers, monster skinning
  native/            WebGPU helpers, grass, trees (Nanite-style DAG cuts), world shaders
  world/             island generation (web workers), landmarks, paths
  controls/          keyboard/mouse/touch input and camera
  ui/                audio mixer, minimap, viewport/PWA handling, saved position
public/              models, animations, textures, audio, PWA manifest and service worker
tools/               PWA build plugin and the offline scripts that produced some assets
tests/               Node regression tests (npm test)
credits/             sources and licences of all third-party code and assets
```

Developer note: tree geometry is normally generated at start-up with ez-tree. To ship a build without the generator, open `?bakeTrees=1&quality=low`, use **Export tree assets** in the settings, put `trees.vtr` into `public/tree-assets/` and run `npm run build:native`.

## License

The code of this project is released under the [MIT License](LICENSE). Third-party code and assets keep their own licences, listed below and in [`credits/`](credits/).

## Credits

This project builds on open-source code and freely licensed assets. Full sources and licence texts are in [`credits/`](credits/).

- Code (MIT): [AMD FidelityFX Super Resolution 1](https://github.com/GPUOpen-Effects/FidelityFX-FSR), [web-ocean](https://github.com/Noniv/web-ocean), Inkwell WebGPU Grass, [threejs-nanites / Nanite Forest](https://github.com/VictorZakharov/threejs-nanites), Spark Engine, False Earth, [ez-tree](https://github.com/dgreenheck/ez-tree)
- Character: VRoid Project sample avatar (redistribution allowed, no credit required)
- Animations: *Human Basic Motions FREE* by Kevin Iglesias — [www.keviniglesias.com](https://www.keviniglesias.com); ACCAD motion capture; Quaternius *Universal Animation Library* 1 and 2 (CC0)
- Monsters and sword: Quaternius (CC0). Slime: PINKCANNON (CC0)
- Field music, ambience and other sound effects: Superpowers asset packs by Pixel-boy / Sparklin Labs (CC0)
- Footsteps and enemy-notice cue: [効果音ラボ](https://soundeffect-lab.info/)
- Battle and boss music: Grim Determination, Furious Battle by [ユーフルカ](https://youfulca.com/)
- Game-over jingle: ゲームオーバー8bit by [Howling-Indicator](https://howlingindicator.net/)
- UI fonts: Cinzel and Alegreya Sans (SIL OFL 1.1, loaded from Google Fonts)
