# Strong enemy models

| Tier | Enemy | File | Source model |
| --- | --- | --- | --- |
| 1 | **Orc** (game name: "Orc Raider") | `public/models/enemies/orc.glb` | Quaternius, Ultimate Monsters — Orc (https://poly.pizza/m/5vO2YJsPEf) |
| 2 | **Yeti** (game name: "Frost Yeti") | `public/models/enemies/yeti.glb` | Quaternius, Ultimate Monsters — Yeti (https://poly.pizza/m/ceRHrn8HHE) |
| 3 | **Dragon** (game name: "Crimson Dragon") | `public/models/enemies/dragon-evolved.glb` | Quaternius, Ultimate Monsters — Dragon Evolved (https://poly.pizza/m/LlwD0QNUPj) |

- Author: Quaternius — https://quaternius.com/packs/ultimatemonsters.html
- License: **CC0 1.0** (public domain; attribution not required, kept for provenance).
- The GLB files are unmodified copies, obtained from the CC0-documented vendored copies in
  https://github.com/z23861201z/casual-samegame (`games/gate-runner/assets/gltf/`, see its ATTRIBUTION.md).
- Animations used: Idle / Walk / Run / Punch / Weapon / Jump / HitReact / Death (orc, yeti) and
  Flying_Idle / Fast_Flying / Punch / Headbutt / HitReact / Death (dragon). Skinning and clip blending run in
  `src/engine/monster-model.js`.
