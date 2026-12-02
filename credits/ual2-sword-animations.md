# Sword attack animations

- Source: Quaternius, *Universal Animation Library 2* [Standard] (`Universal_Animation_Library_2Standard.zip`). https://quaternius.com/packs/universalanimationlibrary2.html
- License: CC0 1.0 Universal (public domain dedication), per the package's `License.txt`.
- Clips used: `Sword_Regular_A`, `Sword_Regular_A_Rec`, `Sword_Regular_B`, `Sword_Regular_B_Rec`, `Sword_Regular_C` from `UAL2_Standard.glb`; forward root travel from `UAL2_Standard_RM.glb`.
- Conversion: `tools/retarget_ual2_sword.py` (world-space rest-delta retarget of the UE-mannequin-named skeleton onto AvatarSample_D, hips scaled by leg length) and `tools/pack_ual2_sword_clips.py` (30 fps, int16 quaternions) → `src/engine/sword-clips.js`. The original GLB/FBX files are not redistributed.
