# Character and locomotion animations

## Character model
- `public/models/AvatarSample_D.vrm.gz` — VRoid Project sample avatar (pixiv). The VRM metadata grants use by everyone,
  commercial use, modification and redistribution, with no credit required
  (https://hub.vroid.com/license?allowed_to_use_user=everyone&characterization_allowed_user=everyone&corporate_commercial_use=allow&credit=unnecessary&modification=allow&personal_commercial_use=profit&redistribution=allow&sexual_expression=allow&version=1&violent_expression=allow).
  Optimized for download with `tools/optimize-avatar.py`: the base colour textures the game uses are
  re-encoded as WebP, the unused images (normal, matcap, outline and specular maps, thumbnail) are replaced by
  1×1 placeholders, and the file is gzip-compressed (16.9 MB → 2.0 MB). Geometry, morphs and metadata are
  unchanged. `tools/hair_pivots.py` adds a pivot joint at the scalp end of each hair strand's spring chain and
  hands the upper strand's head weight over to it gradually, so whole strands swing instead of only the tips. Original file SHA-256: `9adf1b44e959d2688d62c2dd558e74315d6aa40e3bf8d281390b7a85dc0df9b7`.

## Animations used by the game
- `public/animations/human-basic.json` (runtime set: idle, walk, jog, sprint):
  retargeted offline from **Human Basic Motions FREE** by Kevin Iglesias — [www.keviniglesias.com](https://www.keviniglesias.com)
  (pack: https://kevdev.itch.io/basic-motions-free). Credit with a link to the author's website, as the author's terms ask. Its jump/land clips were retargeted
  from the **ACCAD** motion-capture library (Female1), The Ohio State University
  Advanced Computing Center for the Arts and Design (https://accad.osu.edu/research/motion-lab/mocap-system-and-data).
- `public/animations/avatar.json` (regression tests only): Quaternius **Universal Animation Library** (CC0 1.0).
- Sword attacks: see `ual2-sword-animations.md` (Quaternius UAL2, CC0 1.0).
