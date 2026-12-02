# Sword model

- Original artist: Quaternius, Animated Knight Pack (CC0 1.0). https://quaternius.com/
- Retrieved from the Warptracker repository, which identifies the sword as a Quaternius CC0 asset in [ASSETS.md](https://github.com/ilrein/warptracker/blob/main/ASSETS.md).
- Source: https://github.com/ilrein/warptracker/blob/main/public/models/sword.glb
- Git blob SHA: `d80d47cf6ac49ae72805ba992bccc2431dcfcbfc`.
- License: CC0 1.0 Universal, https://creativecommons.org/publicdomain/zero/1.0/
- Conversion: extracted indexed triangle positions and material RGB factors from the GLB. Positions quantized to 0.001 source units; coincident vertices deduplicated per material. Original four materials and 489 triangles retained. Normals rebuilt as flat triangle normals at load time; opacity set to opaque (upstream alpha factors are zero). Geometry is scaled and oriented in the original avatar's grip at runtime. The attack animations and VFX are original code authored for VERDANT.
