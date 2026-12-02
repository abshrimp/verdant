#!/usr/bin/env python3
# Usage: python tools/retarget_ual2_sword.py UAL2_Standard.glb UAL2_Standard_RM.glb <unpacked AvatarSample_D.vrm> /tmp/sword-ual2.json
#        python tools/pack_ual2_sword_clips.py /tmp/sword-ual2.json src/engine/sword-clips.js
"""Retarget Quaternius UAL2 sword clips (UE-mannequin naming) onto AvatarSample_D.
Usage: python retarget_ual2.py UAL2_Standard.glb UAL2_Standard_RM.glb AvatarSample_D.vrm out.json
World-space rest-delta retarget (both rigs are T-posed at bind), hips translation scaled by
leg length, root travel taken from the root-motion export."""

import sys, json, struct
import numpy as np
from scipy.spatial.transform import Rotation as R

sys.path.insert(0, __import__("os").path.dirname(__file__))
from ual2_glb import GLB

src_path, rm_path, vrm_path, out_path = sys.argv[1:5]
s = GLB(src_path)
rm = GLB(rm_path)
t = GLB(vrm_path)
F = R.from_euler("y", np.pi)  # UAL faces +Z, the VRM 0.x faces -Z
human = {h["bone"]: h["node"] for h in t.j["extensions"]["VRM"]["humanoid"]["humanBones"]}
mapping = {
    "hips": "pelvis",
    "spine": "spine_01",
    "chest": "spine_02",
    "upperChest": "spine_03",
    "neck": "neck_01",
    "head": "Head",
}
for side, c in [("left", "l"), ("right", "r")]:
    for dst, sn in [
        ("Shoulder", "clavicle"),
        ("UpperArm", "upperarm"),
        ("LowerArm", "lowerarm"),
        ("Hand", "hand"),
        ("UpperLeg", "thigh"),
        ("LowerLeg", "calf"),
        ("Foot", "foot"),
        ("Toes", "ball"),
    ]:
        mapping[side + dst] = f"{sn}_{c}"
    for dst, sn in [
        ("Thumb", "thumb"),
        ("Index", "index"),
        ("Middle", "middle"),
        ("Ring", "ring"),
        ("Little", "pinky"),
    ]:
        for k, seg in enumerate(["Proximal", "Intermediate", "Distal"], 1):
            mapping[side + dst + seg] = f"{sn}_{k:02d}_{c}"
mapping = {k: v for k, v in mapping.items() if k in human and v in s.idx}
srq, srp = s.fk(s.q[None], s.t[None])
srq, srp = srq[0], srp[0]
trq, trp = t.fk(t.q[None], t.t[None])
trq, trp = trq[0], trp[0]
leg = lambda gp, a, b, c: np.linalg.norm(gp[a] - gp[b]) + np.linalg.norm(gp[b] - gp[c])
ratio = leg(trp, human["leftUpperLeg"], human["leftLowerLeg"], human["leftFoot"]) / leg(
    srp, s.idx["thigh_l"], s.idx["calf_l"], s.idx["foot_l"]
)
by_target = {human[k]: (k, s.idx[v]) for k, v in mapping.items()}
names = (
    sys.argv[5].split(",")
    if len(sys.argv) > 5
    else [
        "Sword_Regular_A",
        "Sword_Regular_A_Rec",
        "Sword_Regular_B",
        "Sword_Regular_B_Rec",
        "Sword_Regular_C",
        "Sword_Block",
        "Sword_Regular_Combo",
    ]
)
out = {
    "source": "Quaternius Universal Animation Library 2 [Standard] (CC0 1.0), UAL2_Standard.glb / UAL2_Standard_RM.glb",
    "rig": "AvatarSample_D.vrm",
    "legRatio": ratio,
    "clips": {},
}
H = human["hips"]
hipRest = trp[H]
for name in names:
    times, q, p = s.anim(name)
    gq, gp = s.fk(q, p)
    N = len(times)
    qt = np.repeat(t.q[None], N, 0)
    pt = np.repeat(t.t[None], N, 0)
    gqt = np.zeros_like(qt)
    done = set()

    def ret(i):
        if i in done:
            return
        par = t.parents.get(i)
        pr = None
        if par is not None:
            ret(par)
            pr = R.from_quat(gqt[:, par])
        if i in by_target:
            _, j = by_target[i]
            world = F * R.from_quat(gq[:, j]) * R.from_quat(srq[j]).inv() * F.inv() * R.from_quat(trq[i])
            qt[:, i] = (pr.inv() * world if pr is not None else world).as_quat()
            gqt[:, i] = world.as_quat()
        else:
            gqt[:, i] = (pr * R.from_quat(qt[:, i])).as_quat() if pr is not None else qt[:, i]
        done.add(i)

    for i in range(len(t.nodes)):
        ret(i)
    ph = s.idx["pelvis"]
    delta = F.apply(gp[:, ph] - srp[ph]) * ratio
    hips = hipRest + delta
    # root travel (forward, model units after flip: avatar forward is -Z) from the RM export
    _, rq, rp = rm.anim(name)
    _, rgp = rm.fk(rq, rp)
    root = F.apply(rgp[:, rm.idx["root"]] - rgp[0, rm.idx["root"]]) * ratio
    # hips are in-place in the non-RM file; keep travel separate
    tr = {k: np.round(qt[:, human[k]], 5) for k in mapping}
    for k, v in tr.items():
        for f in range(1, N):
            if np.dot(v[f - 1], v[f]) < 0:
                v[f] *= -1
    out["clips"][name] = {
        "duration": float(times[-1]),
        "times": np.round(times, 5).tolist(),
        "rotations": {k: v.ravel().tolist() for k, v in tr.items()},
        "hips": np.round(hips, 5).ravel().tolist(),
        "travel": np.round(-root[:, 2], 5).tolist(),
        "side": np.round(root[:, 0], 5).tolist(),
    }
    # parent of hips in the VRM must be identity for 'hips' translation to be model space
    print(name, N, "frames hipsY %.3f..%.3f travel %.3f" % (hips[:, 1].min(), hips[:, 1].max(), -root[-1, 2]))
open(out_path, "w").write(json.dumps(out, separators=(",", ":")))
