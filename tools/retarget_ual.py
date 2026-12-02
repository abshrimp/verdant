#!/usr/bin/env python3
"""Bake Quaternius UAL GLTF animations into the fixed VRM 0.x rig.
Usage: python tools/retarget_ual.py AnimationLibrary_Godot_Standard.gltf <unpacked AvatarSample_D.vrm (gunzip public/models/AvatarSample_D.vrm.gz)> public/animations/avatar.json
Requires numpy and scipy; runtime requires neither the original mannequin nor Python.
"""

import sys, json, struct, math
from pathlib import Path
import numpy as np
from scipy.spatial.transform import Rotation as R, Slerp

src, vrm, out = map(Path, sys.argv[1:])
s = json.loads(src.read_text())
data = (src.parent / s["buffers"][0]["uri"]).read_bytes()
b = vrm.read_bytes()
t = json.loads(b[20 : 20 + struct.unpack_from("<I", b, 12)[0]])


def accessor(i):
    a = s["accessors"][i]
    v = s["bufferViews"][a["bufferView"]]
    assert a["componentType"] == 5126
    k = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a["type"]]
    return np.ndarray(
        (a["count"], k),
        dtype="<f4",
        buffer=data,
        offset=v.get("byteOffset", 0) + a.get("byteOffset", 0),
        strides=(v.get("byteStride", k * 4), 4),
    ).astype(float)


def rig(j):
    n = j["nodes"]
    parents = {c: i for i, node in enumerate(n) for c in node.get("children", [])}
    q = np.array([node.get("rotation", [0, 0, 0, 1]) for node in n], dtype=float)
    p = np.array([node.get("translation", [0, 0, 0]) for node in n], dtype=float)
    return n, parents, q, p


sn, sp, sq, st = rig(s)
tn, tp, tq, tt = rig(t)
# Both rigs are Y-up. UAL faces +Z, the VRM 0.x faces -Z (left arm points -X).
F = R.from_euler("y", np.pi)
sm = {n["name"]: i for i, n in enumerate(sn)}
tm = {h["bone"]: h["node"] for h in t["extensions"]["VRM"]["humanoid"]["humanBones"]}
mapping = {
    "hips": "DEF-hips",
    "spine": "DEF-spine.001",
    "chest": "DEF-spine.002",
    "upperChest": "DEF-spine.003",
    "neck": "DEF-neck",
    "head": "DEF-head",
}
for side, lr in [("left", "L"), ("right", "R")]:
    for dst, srcname in [
        ("Shoulder", "shoulder"),
        ("UpperArm", "upper_arm"),
        ("LowerArm", "forearm"),
        ("Hand", "hand"),
        ("UpperLeg", "thigh"),
        ("LowerLeg", "shin"),
        ("Foot", "foot"),
        ("Toes", "toe"),
    ]:
        mapping[side + dst] = f"DEF-{srcname}.{lr}"
    for dst, srcname in [
        ("Thumb", "thumb"),
        ("Index", "f_index"),
        ("Middle", "f_middle"),
        ("Ring", "f_ring"),
        ("Little", "f_pinky"),
    ]:
        for k, seg in enumerate(["Proximal", "Intermediate", "Distal"], 1):
            mapping[side + dst + seg] = f"DEF-{srcname}.{k:02d}.{lr}"


# Batched forward kinematics; shape (frames, joints, ...).
def fk(parents, q, p):
    n = q.shape[1]
    N = q.shape[0]
    gq = np.empty_like(q)
    gp = np.empty_like(p)
    done = set()

    def get(i):
        if i in done:
            return
        if i in parents:
            k = parents[i]
            get(k)
            pr = R.from_quat(gq[:, k])
            gq[:, i] = (pr * R.from_quat(q[:, i])).as_quat()
            gp[:, i] = gp[:, k] + pr.apply(p[:, i])
        else:
            gq[:, i] = q[:, i]
            gp[:, i] = p[:, i]
        done.add(i)

    for i in range(n):
        get(i)
    return gq, gp


sr, sg = fk(sp, sq[None], st[None])
tr, tg = fk(tp, tq[None], tt[None])
sr, sg, tr, tg = sr[0], sg[0], tr[0], tg[0]
# Leg length ratio scales pelvic translations without inheriting source scale or root motion.
ratio = sum(
    np.linalg.norm(tg[tm["left" + a]] - tg[tm["left" + b]])
    for a, b in [("UpperLeg", "LowerLeg"), ("LowerLeg", "Foot")]
) / sum(
    np.linalg.norm(sg[sm[a]] - sg[sm[b]])
    for a, b in [("DEF-thigh.L", "DEF-shin.L"), ("DEF-shin.L", "DEF-foot.L")]
)
# Retarget by world-space rest-rotation deltas, then recompute target local rotations
# relative to the animated target parent. This avoids applying UAL local bone axes directly.
by_target = {tm[k]: (k, sm[v]) for k, v in mapping.items()}
clips = {}
names = {
    "idle": "Idle_Loop",
    "walk": "Walk_Loop",
    "jog": "Jog_Fwd_Loop",
    "sprint": "Sprint_Loop",
    "jump": "Jump_Loop",
    "land": "Jump_Land",
}
for key, name in names.items():
    anim = next(a for a in s["animations"] if a["name"] == name)
    dur = max(accessor(a["input"])[-1, 0] for a in anim["samplers"])
    times = np.linspace(0, dur, round(dur * 30) + 1)
    N = len(times)
    qs = np.repeat(sq[None], N, axis=0)
    ps = np.repeat(st[None], N, axis=0)
    for ch in anim["channels"]:
        k = ch["target"]["node"]
        prop = ch["target"]["path"]
        sam = anim["samplers"][ch["sampler"]]
        x = accessor(sam["input"])[:, 0]
        y = accessor(sam["output"])
        query = np.clip(times, x[0], x[-1])
        if prop == "rotation":
            qs[:, k] = (
                Slerp(x, R.from_quat(y))(query).as_quat()
                if len(x) > 1 and sam.get("interpolation") != "STEP"
                else y[np.maximum(0, np.searchsorted(x, query, side="right") - 1)]
            )
        if prop == "translation":
            ps[:, k] = (
                np.stack([np.interp(query, x, y[:, d]) for d in range(3)], axis=1)
                if sam.get("interpolation") != "STEP"
                else y[np.maximum(0, np.searchsorted(x, query, side="right") - 1)]
            )
    gq, gp = fk(sp, qs, ps)
    qt = np.repeat(tq[None], N, axis=0)
    pt = np.repeat(tt[None], N, axis=0)
    gqt = np.empty_like(qt)
    done = set()

    def retarget(i):
        if i in done:
            return
        parent = tp.get(i)
        pr = None
        if parent is not None:
            retarget(parent)
            pr = R.from_quat(gqt[:, parent])
        if i in by_target:
            _, j = by_target[i]
            world = F * R.from_quat(gq[:, j]) * R.from_quat(sr[j]).inv() * F.inv() * R.from_quat(tr[i])
            qt[:, i] = (pr.inv() * world if pr is not None else world).as_quat()
            gqt[:, i] = world.as_quat()
        else:
            gqt[:, i] = (pr * R.from_quat(qt[:, i])).as_quat() if pr is not None else qt[:, i]
        done.add(i)

    for i in range(len(tn)):
        retarget(i)
    hips = tm["hips"]
    sh = sm["DEF-hips"]
    delta = F.apply(gp[:, sh] - sg[sh]) * ratio
    pt[:, hips] += delta
    # On ground clips, keep the lowest foot support proxy at the original floor.
    # Ankle and toe proxies are evaluated in the transformed bone frames, not just joint Y.
    if key != "jump":
        gq2, gp2 = fk(tp, qt, pt)
        supports = []
        for side in ["left", "right"]:
            for bone, offset in [("Foot", [0, 0, 0.045]), ("Toes", [0, 0, -0.035])]:
                i = tm[side + bone]
                rest = R.from_quat(tr[i])
                anchor = np.array(offset)
                anchor[1] = -tg[i, 1]
                local = rest.inv().apply(anchor)
                supports.append((gp2[:, i] + R.from_quat(gq2[:, i]).apply(local))[:, 1])
        floor = np.min(supports, axis=0)
        pt[:, hips, 1] -= floor
    # Keep quaternion hemisphere consistent for interpolated tracks.
    tracks = {}
    for i, (bone, _) in by_target.items():
        v = qt[:, i].copy()
        for frame in range(1, N):
            if np.dot(v[frame - 1], v[frame]) < 0:
                v[frame] *= -1
        if key != "land":
            v[-1] = v[0]
        tracks[bone] = np.round(v, 6).ravel().tolist()
    hp = pt[:, hips].copy()
    if key != "land":
        hp[-1] = hp[0]
    # Estimate source stride from stance (lower foot), for matching playback speed.
    # Use target foot position velocity along forward direction and a robust median.
    if key in ("walk", "jog", "sprint"):
        _, gpt = fk(tp, qt, pt)
        left = gpt[:, tm["leftFoot"]]
        right = gpt[:, tm["rightFoot"]]
        selection = np.where((left[:, 1] < right[:, 1])[:, None], left, right)
        vels = []
        for foot in (left, right):
            dy = np.abs(np.diff(foot[:, 1]) / np.diff(times))
            dz = np.diff(foot[:, 2]) / np.diff(times)
            mask = (dy < 0.9) & (dz > 0.25)
            vels.extend(dz[mask])
        stride = float(np.median(vels)) if vels else {"walk": 1.5, "jog": 3.1, "sprint": 5.0}[key]
    else:
        stride = 0
    clips[key] = {
        "source": name,
        "duration": round(float(dur), 6),
        "times": np.round(times, 6).tolist(),
        "rotations": tracks,
        "hips": np.round(hp, 6).ravel().tolist(),
        "strideSpeed": round(stride, 4),
    }
    print(key, N, "hip Y", hp[:, 1].min().round(3), hp[:, 1].max().round(3), "stride", round(stride, 2))
Path(out).write_text(
    json.dumps(
        {
            "source": "Quaternius Universal Animation Library (standard free CC0, supplied Spark Engine reference)",
            "rig": "AvatarSample_D.vrm",
            "clips": clips,
        },
        separators=(",", ":"),
    )
    + "\n"
)
