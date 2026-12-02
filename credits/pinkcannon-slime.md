# Slime enemy (CC0 1.0)

- Original work: **FBX + Blend LowPoly animated slime**, PINKCANNON (2017-11-05).
- Original publication and explicit CC0 license: https://opengameart.org/content/fbx-blend-lowpoly-animated-slime
- Public domain dedication: https://creativecommons.org/publicdomain/zero/1.0/
- Retrieved converted source: https://github.com/oosawak/cc0-monsters/blob/2e7d7170f86916bacc5e4198728c406f4210c9ce/files/converted/fbx-blend-lowpoly-animated-slime/slime.glb
- Git blob SHA: ff9d155a70e04e74a9e280a60ebadbb64200e8ee (33,548 bytes).
- Included: `public/models/enemies/pinkcannon-slime.json`. The three material primitives of the original slime mesh (304 triangles) were extracted from the converted GLB, with positions quantized at 0.0001 original model units and normals quantized to signed 8-bit values. The unrelated plane is excluded. Vertex topology is preserved. FNV-1a checksums of all packed arrays are verified in `tests/enemy-combat.mjs` against those computed from the retrieved GLB.
- The converted GLB had no embedded texture images and its three materials were all gray. VERDANT assigns its own green body, ivory teeth and dark eye colors, applies a ground offset and scale, and animates it procedurally (hop, squash and stretch). Original skeletal clips are not bundled or played. No external network requests are needed at runtime.
