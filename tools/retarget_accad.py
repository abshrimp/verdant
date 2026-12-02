#!/usr/bin/env python3
"""Bake ACCAD Female1 BVH recordings onto the fixed VRM, offline.
Usage: python tools/retarget_accad.py /path/to/Female1_bvh.zip
Dependencies: numpy, scipy. The BVH root translations are absolute (cm),
rotation channels are intrinsic ZXY, +Z forward. VRM 0.x faces -Z.
"""

import gzip
import sys, json, struct, zipfile, re
from pathlib import Path
import numpy as np
from scipy.spatial.transform import Rotation as R
from scipy.ndimage import gaussian_filter1d

ROOT = Path(__file__).resolve().parents[1]
raw = gzip.decompress((ROOT / "public/models/AvatarSample_D.vrm.gz").read_bytes())
n = struct.unpack_from("<I", raw, 12)[0]
j = json.loads(raw[20 : 20 + n])
binary = raw[28 + n :]
ns = j["nodes"]
par = {c: i for i, node in enumerate(ns) for c in node.get("children", [])}
ids = {x["bone"]: x["node"] for x in j["extensions"]["VRM"]["humanoid"]["humanBones"]}
restq = np.array([x.get("rotation", [0, 0, 0, 1]) for x in ns], float)
restt = np.array([x.get("translation", [0, 0, 0]) for x in ns], float)
assert np.allclose(restq, [0, 0, 0, 1])
assert all(np.allclose(x.get("scale", [1, 1, 1]), 1) for x in ns)
order = []


def visit(i):
    if i in order:
        return
    if i in par:
        visit(par[i])
    order.append(i)


for i in range(len(ns)):
    visit(i)


def fk(q, t):
    N, K = q.shape[:2]
    gq = np.empty_like(q)
    p = np.empty_like(t)
    for i in order:
        k = par.get(i)
        if k is None:
            gq[:, i], p[:, i] = q[:, i], t[:, i]
        else:
            r = R.from_quat(gq[:, k])
            gq[:, i] = (r * R.from_quat(q[:, i])).as_quat()
            p[:, i] = p[:, k] + r.apply(t[:, i])
    return gq, p


_, rp = fk(restq[None], restt[None])
rp = rp[0]
scale = 1.78 / (
    max(j["accessors"][p["attributes"]["POSITION"]]["max"][1] for m in j["meshes"] for p in m["primitives"])
    - min(j["accessors"][p["attributes"]["POSITION"]]["min"][1] for m in j["meshes"] for p in m["primitives"])
)
offset = (
    -min(j["accessors"][p["attributes"]["POSITION"]]["min"][1] for m in j["meshes"] for p in m["primitives"])
    * scale
)


def load(z, name):
    text = z.read(name + ".bvh").decode()
    h, m = text.split("MOTION")
    names = []
    parents = []
    offsets = []
    channels = []
    stack = []
    pending = None
    end = False
    for line in h.splitlines():
        a = line.split()
        if not a:
            continue
        if a[0] in ("ROOT", "JOINT"):
            pending = len(names)
            names.append(a[1])
            parents.append(stack[-1] if stack else -1)
            offsets.append(None)
            channels.append([])
        elif a[0] == "End":
            pending = -1
        elif a[0] == "{":
            stack.append(pending)
        elif a[0] == "}":
            stack.pop()
        elif a[0] == "OFFSET" and stack[-1] >= 0:
            offsets[stack[-1]] = np.array(list(map(float, a[1:])))
        elif a[0] == "CHANNELS":
            channels[stack[-1]] = a[2:]
    lines = m.strip().splitlines()
    N = int(lines[0].split(":")[1])
    dt = float(lines[1].split(":")[1])
    v = np.array([list(map(float, l.split())) for l in lines[2:] if l.strip()])
    assert v.shape == (N, sum(map(len, channels)))
    gq = np.empty((N, len(names), 4))
    gp = np.empty((N, len(names), 3))
    local = np.empty_like(gq)
    p = 0
    for i, c in enumerate(channels):
        a = v[:, p : p + len(c)]
        p += len(c)
        rot = [k for k, x in enumerate(c) if x.endswith("rotation")]
        r = R.from_euler("".join(c[k][0] for k in rot), a[:, rot], degrees=True)
        local[:, i] = r.as_quat()
        parent = parents[i]
        if parent < 0:
            gq[:, i] = r.as_quat()
            gp[:, i] = a[:, :3]
        else:
            g = R.from_quat(gq[:, parent])
            gq[:, i] = (g * r).as_quat()
            gp[:, i] = gp[:, parent] + g.apply(np.tile(offsets[i], (N, 1)))
    return dict(
        name=name, names=names, parents=parents, offsets=np.array(offsets), dt=dt, gq=gq, gp=gp, local=local
    )


def diagnostics(z):
    for name in [
        "Female1_A01_Stand",
        "Female1_A02_Sway",
        "Female1_B03_Walk1",
        "Female1_C03_Run",
        "Female1_C04_RunToWalk1",
        "Female1_C05_WalkToRun",
        "Female1_C20_RunToJumpToWalk",
    ]:
        c = load(z, name)
        p = c["gp"][:, 0]
        dt = c["dt"]
        vel = np.gradient(p, dt, axis=0)
        v = np.linalg.norm(vel[:, [0, 2]], axis=1) * 0.01
        f = R.from_quat(c["gq"][:, 0]).apply([0, 0, 1])
        heading = np.degrees(np.arctan2(f[:, 0], f[:, 2]))
        print(
            name,
            len(p),
            "speed",
            np.round(np.quantile(v, [0, 0.25, 0.5, 0.75, 1]), 2),
            "heading",
            np.round(heading[:: max(1, len(p) // 10)], 1),
            "height",
            np.round(p[:: max(1, len(p) // 10), 1], 1),
        )
        for i in range(0, len(p), max(1, round(0.25 / dt))):
            feet = [c["gp"][i, c["names"].index(s + "ToeBase")] for s in ["Left", "Right"]]
            print(i, round(v[i], 2), round(p[i, 1], 1), np.round([a[1] for a in feet], 1), end="; ")
        print()


if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[2] == "--inspect":
    with zipfile.ZipFile(sys.argv[1]) as z:
        diagnostics(z)


# Ground markers from actual shoe geometry. Rotations are transferred globally
# into the fixed rig's bind frame, then made local relative to its parents.
def accessor(i):
    a = j["accessors"][i]
    v = j["bufferViews"][a["bufferView"]]
    dt = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}[a["componentType"]]
    s = np.dtype(dt).itemsize
    k = {"SCALAR": 1, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
    return np.ndarray(
        (a["count"], k),
        dtype=dt,
        buffer=binary,
        offset=v.get("byteOffset", 0) + a.get("byteOffset", 0),
        strides=(v.get("byteStride", k * s), s),
    )


shoe = [[], []]
for m in j["meshes"]:
    for prim in m["primitives"]:
        if "Shoes" in j["materials"][prim["material"]]["name"]:
            pos = accessor(prim["attributes"]["POSITION"])[np.unique(accessor(prim["indices"]))]
            shoe[0].extend(pos[pos[:, 0] < 0])
            shoe[1].extend(pos[pos[:, 0] > 0])
feet = [ids[s + "Foot"] for s in ["left", "right"]]
shoes = [np.array(s) - rp[i] for s, i in zip(shoe, feet)]
markers = []
for pts in shoes:
    bottom = pts[pts[:, 1] < pts[:, 1].min() + 0.018]
    z = bottom[:, 2]
    markers.append(
        np.array(
            [bottom[z >= np.quantile(z, 0.85)].mean(axis=0), bottom[z <= np.quantile(z, 0.15)].mean(axis=0)]
        )
    )
mp = {
    "hips": "Hips",
    "spine": "Spine",
    "chest": "Spine1",
    "upperChest": "Spine1",
    "neck": "Neck",
    "head": "Head",
}
for s, S in [("left", "Left"), ("right", "Right")]:
    for a, b in [
        ("Shoulder", "Shoulder"),
        ("UpperArm", "Arm"),
        ("LowerArm", "ForeArm"),
        ("Hand", "Hand"),
        ("UpperLeg", "UpLeg"),
        ("LowerLeg", "Leg"),
        ("Foot", "Foot"),
        ("Toes", "ToeBase"),
    ]:
        mp[s + a] = S + b
F = R.from_euler("y", np.pi)
from scipy.spatial.transform import Slerp


def bake(c, start, end, loop=True, locomotion=True):
    N = end - start + 1
    duration = (N - 1) * c["dt"]
    names = c["names"]
    p = c["gp"][start : end + 1, 0].copy()
    g = c["gq"][start : end + 1]
    delta = p[-1] - p[0]
    if locomotion:
        ang = np.arctan2(delta[0], delta[2])
    else:
        f = R.from_quat(g[:, 0]).apply([0, 0, 1]).mean(axis=0)
        ang = np.arctan2(f[0], f[2])
    turn = R.from_euler("y", -ang)
    basis = F * turn
    # Convert source centimetres to target skeleton units using leg length ratio.
    ratio = sum(np.linalg.norm(restt[ids["left" + s]]) for s in ["LowerLeg", "Foot"]) / sum(
        np.linalg.norm(c["offsets"][names.index("Left" + s)]) for s in ["Leg", "Foot"]
    )
    q = np.repeat(restq[None], N, axis=0)
    t = np.repeat(restt[None], N, axis=0)
    gqt = np.empty_like(q)
    by = {ids[k]: names.index(v) for k, v in mp.items()}
    h = ids["hips"]
    for i in order:
        pa = par.get(i)
        pr = R.from_quat(gqt[:, pa]) if pa is not None else None
        if i in by:
            w = basis * R.from_quat(g[:, by[i]]) * F.inv()
            q[:, i] = (pr.inv() * w if pr is not None else w).as_quat()
            gqt[:, i] = w.as_quat()
        else:
            gqt[:, i] = (pr * R.from_quat(q[:, i])).as_quat() if pr is not None else q[:, i]
    # Map pelvis translation, remove global travel and capture-space lateral drift.
    local = basis.apply(p - p[0]) * ratio
    travel = -local[:, 2] * scale
    if locomotion:
        # Recorded forward displacement, preserved as a monotonically increasing
        # root-distance curve. Use actual world displacement to traverse this curve.
        travel = np.maximum.accumulate(travel)
        travel[0] = 0
        local[:, 2] = 0
        local[:, 0] -= np.linspace(local[0, 0], local[-1, 0], N)
    else:
        local[:, [0, 2]] -= np.linspace(local[0, [0, 2]], local[-1, [0, 2]], N) if loop else local[0, [0, 2]]
    t[:, h] += local
    # A small fixed finger curl; the ACCAD BVH has no individual finger channels.
    # Borrow only neutral finger pose from the existing recorded idle, not its gait.
    old = json.loads((ROOT / "public/animations/recorded.json").read_text())["clips"]["idle"]["rotations"]
    for k, v in old.items():
        if any(s in k for s in ["Thumb", "Index", "Middle", "Ring", "Little"]):
            q[:, ids[k]] = np.array(v[:4])
    # Smooth loop closure, distributing the endpoint correction on both sides.
    # Keep the recording's timing, limb rotations and natural pelvis motion.
    if loop:
        for i in by:
            a = R.from_quat(q[0, i])
            b = R.from_quat(q[-1, i])
            mid = a * R.from_rotvec((a.inv() * b).as_rotvec() * 0.5)
            w = min(max(3, round((N - 1) * 0.18)), (N - 1) // 2)
            for f in range(w + 1):
                amount = 0.5 + 0.5 * np.cos(np.pi * f / w)
                q[f, i] = (
                    R.from_rotvec((mid * a.inv()).as_rotvec() * amount) * R.from_quat(q[f, i])
                ).as_quat()
                q[-1 - f, i] = (
                    R.from_rotvec((mid * b.inv()).as_rotvec() * amount) * R.from_quat(q[-1 - f, i])
                ).as_quat()
        diff = (t[-1, h] - t[0, h]) * 0.5
        w = min(max(3, round((N - 1) * 0.18)), (N - 1) // 2)
        for f in range(w + 1):
            a = 0.5 + 0.5 * np.cos(np.pi * f / w)
            t[f, h] += diff * a
            t[-1 - f, h] -= diff * a
        q[-1] = q[0]
        t[-1, h] = t[0, h]
    # One ground offset per clip, preserving the recorded vertical dynamics.
    gq, gp = fk(q, t)
    sole = np.array(
        [
            np.min(gp[:, i, 1, None] + R.from_quat(gq[:, i]).as_matrix()[:, 1, :] @ shoes[k].T, axis=1)
            for k, i in enumerate(feet)
        ]
    ).T
    floor = np.quantile(sole.min(axis=1), 0.15)
    t[:, h, 1] -= floor + offset / scale
    for f in range(1, N):
        q[f, np.sum(q[f - 1] * q[f], axis=1) < 0] *= -1
    gq, gp = fk(q, t)
    sole = (
        np.array(
            [
                np.min(gp[:, i, 1, None] + R.from_quat(gq[:, i]).as_matrix()[:, 1, :] @ shoes[k].T, axis=1)
                for k, i in enumerate(feet)
            ]
        ).T
        * scale
        + offset
    )
    # Correct modest differences in the source and target leg proportions by
    # measuring real retargeted heel/toe velocities near the ground. Blend the
    # measured correction with the original capture's root trajectory.
    rootTravel = travel.copy()
    if locomotion and loop:
        m = (
            np.array(
                [
                    gp[:, i, None, :]
                    + np.einsum("fij,kj->fki", R.from_quat(gq[:, i]).as_matrix(), markers[k])
                    for k, i in enumerate(feet)
                ]
            ).transpose(1, 0, 2, 3)
            * scale
        )
        m[:, :, :, 1] += offset
        vel = (np.roll(m[:-1, :, :, 2], -1, axis=0) - np.roll(m[:-1, :, :, 2], 1, axis=0)) / (2 * c["dt"])
        height = m[:-1, :, :, 1]
        median = travel[-1] / duration
        wt = np.exp(-np.maximum(height - 0.018, 0) ** 2 / 0.045**2) * (vel > 0.1)
        v = np.sum(wt * vel, axis=(1, 2)) / np.maximum(wt.sum(axis=(1, 2)), 1e-8)
        v = np.where(wt.sum(axis=(1, 2)) > 0.25, v, median)
        v = np.clip(v, 0.60 * median, 1.45 * median)
        v = gaussian_filter1d(v, 0.7, mode="wrap")
        base = np.diff(travel) / c["dt"]
        base = np.clip(base, 0.60 * median, 1.45 * median)
        v = 0.65 * base + 0.35 * v
        travel = np.r_[0, np.cumsum(v) * c["dt"]]
    else:
        travel = np.zeros(N)
    keys = list(mp) + [k for k in old if any(s in k for s in ["Thumb", "Index", "Middle", "Ring", "Little"])]
    return {
        "source": "ACCAD " + c["name"] + ".bvh",
        "sourceFrames": [start, end],
        "sourceFrameTime": c["dt"],
        "duration": round(duration, 6),
        "times": np.linspace(0, duration, N).round(6).tolist(),
        "rotations": {k: q[:, ids[k]].round(7).ravel().tolist() for k in keys},
        "hips": t[:, h].round(7).ravel().tolist(),
        "strideMeters": round(float(travel[-1]), 6),
        "distanceCurve": travel.round(6).tolist(),
        "strideSpeed": round(float(travel[-1] / duration), 6),
        "captureTravelMeters": round(float(rootTravel[-1]), 6),
        "sourceFloorQuantile": 0.15,
    }, sole


def main():
    # The jog is a cycle from the accelerating recording, not an independently
    # labelled steady jog. Sprint is a full cycle from the dedicated run recording.
    selected = {
        "idle": ("Female1_A01_Stand", 0, 90, True, False),
        "walk": ("Female1_B03_Walk1", 131, 168, True, True),
        "jog": ("Female1_C05_WalkToRun", 125, 150, True, True),
        "sprint": ("Female1_C03_Run", 4, 26, True, True),
    }
    source = json.loads((ROOT / "public/animations/locomotion.json").read_text())
    out = {
        "source": "ACCAD Female1 supplied BVH, native VRM offline retarget; original UAL jump/land retained",
        "rig": "AvatarSample_D.vrm",
        "clips": {},
    }
    with zipfile.ZipFile(sys.argv[1]) as z:
        for k, (name, i, e, loop, locomotion) in selected.items():
            out["clips"][k], sole = bake(load(z, name), i, e, loop, locomotion)
            c = out["clips"][k]
            print(
                k,
                name,
                i,
                e,
                "duration",
                c["duration"],
                "capture distance",
                c["captureTravelMeters"],
                "stride",
                c["strideMeters"],
                "speed",
                c["strideSpeed"],
                "sole min/max",
                sole.min().round(3),
                sole.max().round(3),
            )
    for key in ["jump", "land"]:
        out["clips"][key] = source["clips"][key]
    (ROOT / "public/animations/female1.json").write_text(json.dumps(out, separators=(",", ":")) + "\n")


if __name__ == "__main__" and len(sys.argv) == 2:
    main()
