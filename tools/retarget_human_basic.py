#!/usr/bin/env python3
"""Offline bake of Human Basic Motions FREE female FBX. Python+NumPy+SciPy.
No FBX parser/Three.js needed by the game. Read only the supplied archive.
"""

import gzip
import sys, zipfile, json, struct
from pathlib import Path
import numpy as np
from scipy.spatial.transform import Rotation as R
from scipy.ndimage import gaussian_filter1d
from read_fbx import read_fbx

ROOT = Path(__file__).resolve().parents[1]
# Shared target FK and shoe geometry helpers, with no procedural pose generation.
raw = gzip.decompress((ROOT / "public/models/AvatarSample_D.vrm.gz").read_bytes())
n = struct.unpack_from("<I", raw, 12)[0]
j = json.loads(raw[20 : 20 + n])
binary = raw[28 + n :]
ns = j["nodes"]
par = {c: i for i, node in enumerate(ns) for c in node.get("children", [])}
ids = {x["bone"]: x["node"] for x in j["extensions"]["VRM"]["humanoid"]["humanBones"]}
restq = np.array([x.get("rotation", [0, 0, 0, 1]) for x in ns], float)
restt = np.array([x.get("translation", [0, 0, 0]) for x in ns], float)
assert np.allclose(restq, [0, 0, 0, 1]) and all(np.allclose(x.get("scale", [1, 1, 1]), 1) for x in ns)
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


def acc(i):
    a = j["accessors"][i]
    v = j["bufferViews"][a["bufferView"]]
    dt = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}[a["componentType"]]
    s = np.dtype(dt).itemsize
    k = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
    return np.ndarray(
        (a["count"], k),
        dtype=dt,
        buffer=binary,
        offset=v.get("byteOffset", 0) + a.get("byteOffset", 0),
        strides=(v.get("byteStride", k * s), s),
    )


body = next(n for n in ns if n["name"] == "Body")
prim = next(
    p for p in j["meshes"][body["mesh"]]["primitives"] if "Shoes" in j["materials"][p["material"]]["name"]
)
a = prim["attributes"]
verts = np.unique(acc(prim["indices"]).ravel())
pos = acc(a["POSITION"])[verts]
joints = np.array(j["skins"][body["skin"]]["joints"])[acc(a["JOINTS_0"])[verts]]
weights = acc(a["WEIGHTS_0"])[verts]
inv = acc(j["skins"][body["skin"]]["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
invmap = {i: inv[k] for k, i in enumerate(j["skins"][body["skin"]]["joints"])}
local = np.array([[(invmap[b] @ np.r_[p, 1])[:3] for b in ji] for p, ji in zip(pos, joints)])
markers = []
for side in [-1, 1]:
    ix = np.where(pos[:, 0] * side > 0)[0]
    bottom = ix[pos[ix, 1] < pos[ix, 1].min() + 0.018]
    bottom = bottom[np.argsort(pos[bottom, 2])]
    n = max(1, round(len(bottom) * 0.15))
    markers.extend([bottom[:n], bottom[-n:]])


def shoes(q, p):
    out = np.zeros((len(q), len(pos), 3))
    for k in range(4):
        i = joints[:, k]
        v = local[:, k]
        w = weights[:, k]
        out += w[None, :, None] * (
            R.from_quat(q[:, i].reshape(-1, 4))
            .apply(np.broadcast_to(v, (len(q), len(v), 3)).reshape(-1, 3))
            .reshape(len(q), len(v), 3)
            + p[:, i]
        )
    return out * scale + np.array([0, offset, 0])


F = R.from_euler("y", 180, degrees=True) * R.from_euler("x", -90, degrees=True)
# FBX is Z-up, centimeters, +X = left, -Y = forward. VRM0 is Y-up, -X left, -Z forward.
MP = {"hips": "B-hips", "spine": "B-spine", "chest": "B-chest", "neck": "B-neck", "head": "B-head"}
for side, lr in [("left", "L"), ("right", "R")]:
    for a, b in [
        ("Shoulder", "shoulder"),
        ("UpperArm", "upperArm"),
        ("LowerArm", "forearm"),
        ("Hand", "hand"),
        ("UpperLeg", "thigh"),
        ("LowerLeg", "shin"),
        ("Foot", "foot"),
        ("Toes", "toe"),
    ]:
        MP[side + a] = "B-" + b + "." + lr
    for a, b in [
        ("Thumb", "thumb"),
        ("Index", "indexFinger"),
        ("Middle", "middleFinger"),
        ("Ring", "ringFinger"),
        ("Little", "pinky"),
    ]:
        for i, c in enumerate(["Proximal", "Intermediate", "Distal"], 1):
            MP[side + a + c] = f"B-{b}{i:02d}.{lr}"
MP = {k: v for k, v in MP.items() if k in ids}


def load_fbx(data):
    root = read_fbx(data)
    o = root.get("Objects")
    models = {n.props[0]: n for n in o.all("Model")}
    con = [n.props for n in root.get("Connections").children]
    pa = {a[1]: a[2] for a in con if a[0] == "OO" and a[1] in models and a[2] in models}
    names = {n.props[1].split("\0")[0]: i for i, n in models.items()}
    props = {i: n.properties() for i, n in models.items()}
    cs = {n.props[0]: n for n in o.all("AnimationCurve")}
    cn = {n.props[0]: n for n in o.all("AnimationCurveNode")}
    links = {a[1]: (a[2], a[3]) for a in con if a[0] == "OP" and a[1] in cn and a[2] in models}
    curves = {}
    assert root.get("GlobalSettings").properties()["UpAxis"] == [2]
    for a in con:
        if a[0] == "OP" and a[1] in cs and a[2] in links:
            c = cs[a[1]]
            curves[(*links[a[2]], "XYZ".index(a[3][-1]))] = (
                c.get("KeyTime").props[0] / 46186158000,
                c.get("KeyValueFloat").props[0],
            )
    # The supplied FBX clips are baked 30 fps. Use every original key, no Euler resampling.
    times = np.unique(np.concatenate([a[0] for a in curves.values()])) if curves else np.array([0.0])
    N = len(times)
    gq = {}
    gp = {}
    rq = {}
    rp = {}

    def go(i):
        if i in gq:
            return
        p = props[i]
        assert not any(
            k in p
            for k in [
                "PreRotation",
                "PostRotation",
                "RotationPivot",
                "RotationOffset",
                "ScalingPivot",
                "RotationOrder",
            ]
        )
        t = np.array(p.get("Lcl Translation", [0, 0, 0]))
        e = np.array(p.get("Lcl Rotation", [0, 0, 0]))
        r = R.from_euler("xyz", e, degrees=True)
        rt = np.tile(t, (N, 1))
        re = np.tile(e, (N, 1))
        s = np.array(p.get("Lcl Scaling", [1, 1, 1]))
        assert np.allclose(s, 1, atol=1e-4)
        for prop, a in [("Lcl Translation", rt), ("Lcl Rotation", re)]:
            for k in range(3):
                c = curves.get((i, prop, k))
                if c is not None:
                    a[:, k] = np.interp(times, *c)
        ar = R.from_euler("xyz", re, degrees=True)
        k = pa.get(i)
        if k is None:
            rq[i] = r
            rp[i] = t
            gq[i] = ar
            gp[i] = rt
        else:
            go(k)
            rq[i] = rq[k] * r
            rp[i] = rp[k] + rq[k].apply(t)
            gq[i] = gq[k] * ar
            gp[i] = gp[k] + gq[k].apply(rt)

    for i in names.values():
        go(i)
    return times - times[0], names, gq, gp, rq, rp


def between(a, b):
    a = a / np.linalg.norm(a)
    b = b / np.linalg.norm(b)
    return R.from_quat(np.r_[np.cross(a, b), 1 + np.dot(a, b)])


def bake(path, key):
    times, names, gq, gp, srq, srp = load_fbx(z.read(path))
    N = len(times)
    q = np.tile(restq, (N, 1, 1))
    t = np.tile(restt, (N, 1, 1))
    mapped = {ids[k]: k for k in MP}
    g = {}
    hip = ids["hips"]
    sh = names["B-hips"]
    root = names["B-root"]
    ratio = sum(
        np.linalg.norm(rp[ids["left" + a]] - rp[ids["left" + b]])
        for a, b in [("UpperLeg", "LowerLeg"), ("LowerLeg", "Foot")]
    ) / sum(
        np.linalg.norm(srp[names[MP["left" + a]]] - srp[names[MP["left" + b]]])
        for a, b in [("UpperLeg", "LowerLeg"), ("LowerLeg", "Foot")]
    )
    delta = F.apply(gp[sh] - srp[sh]) * ratio
    travel = F.apply(gp[root] - srp[root]) * ratio
    # Remove horizontal root motion; retain original authored pelvis sway and bounce.
    delta[:, [0, 2]] -= travel[:, [0, 2]]
    t[:, hip] += delta
    # Rest axis matching for arm/leg segments. The source skeleton is nearly T-pose;
    # correcting the remaining axis differences avoids accumulated rest-pose bias.
    corrections = {}
    for side in ["left", "right"]:
        for a, b in [
            ("UpperArm", "LowerArm"),
            ("LowerArm", "Hand"),
            ("UpperLeg", "LowerLeg"),
            ("LowerLeg", "Foot"),
        ]:
            name = side + a
            child = side + b
            i = ids[name]
            k = names[MP[name]]
            v = rp[ids[child]] - rp[i]
            w = F.apply(srp[names[MP[child]]] - srp[k])
            corrections[name] = between(v, w)
    for i in order:
        p = par.get(i)
        parent = g.get(p)
        name = mapped.get(i)
        if name:
            k = names[MP[name]]
            target = F * gq[k] * srq[k].inv() * F.inv()
            target = target * corrections.get(name, R.identity())
            q[:, i] = (parent.inv() * target if parent is not None else target).as_quat()
            g[i] = target
        else:
            g[i] = parent * R.from_quat(q[:, i]) if parent is not None else R.from_quat(q[:, i])
    # Correct ground reference with one constant per clip, not a frame-by-frame gait solver.
    wq, wp = fk(q, t)
    shoe = shoes(wq, wp)
    low = shoe[:, :, 1].min(axis=1)
    isloop = key in ["idle", "walk", "jog", "sprint"]
    base = np.quantile(low, 0.15) if isloop else low[0]
    t[:, hip, 1] -= base / scale
    if key in ["walk", "jog", "sprint"]:
        # Align all cycles on the same foot's forward reach to preserve blend phase.
        d = wp[:, ids["leftFoot"], 2] - wp[:, ids["rightFoot"], 2]
        phase = int(np.argmin(d[:-1]))
        idx = np.r_[np.arange(phase, N - 1), np.arange(phase), phase]
        q = q[idx]
        t = t[idx]
    elif isloop:
        # The idle has a true loop endpoint (checked before writing).
        pass
    if isloop:
        seam = np.max((R.from_quat(q[0]).inv() * R.from_quat(q[-1])).magnitude())
        print("seam", key, round(np.degrees(seam), 3))
        q[-1] = q[0]
        t[-1] = t[0]
    # Keep quaternion signs continuous. Do not attenuate any authored joint motion.
    for i in range(1, N):
        q[i, np.sum(q[i - 1] * q[i], axis=1) < 0] *= -1
    wq, wp = fk(q, t)
    shoe = shoes(wq, wp)
    m = np.stack([shoe[:, i].mean(axis=1) for i in markers], axis=1)
    dur = float(times[-1])
    distance = float(abs(travel[-1, 2] - travel[0, 2]) * scale)
    source_speed = distance / dur if dur else 0
    if key in ["walk", "jog", "sprint"]:
        # Measure contact velocity on the retargeted shoes; use root-motion distance as
        # a regularizing prior, not the old artificially shortened strides.
        y = m[:-1, :, 1]
        v = (np.roll(m[:-1, :, 2], -1, axis=0) - np.roll(m[:-1, :, 2], 1, axis=0)) * ((N - 1) / (2 * dur))
        wy = np.exp(-np.maximum(y - 0.012, 0) ** 2 / 0.038**2)
        w = wy * (v > 0.10)
        valid = (w > 0.4) & (v > 0.10)
        measured = float(np.median(v[valid]))
        vv = np.sum(w * v, axis=1) / np.maximum(w.sum(axis=1), 1e-8)
        vv = np.where(w.sum(axis=1) > 0.25, vv, measured)
        vv = gaussian_filter1d(np.clip(vv, measured * 0.75, measured * 1.25), 1.0, mode="wrap")
        vv = vv * 0.45 + measured * 0.55
        distance = measured * dur
        curve = np.r_[0, np.cumsum((vv + np.roll(vv, -1)) * 0.5)]
        curve = curve / curve[-1] * distance
    else:
        measured = 0
        curve = np.zeros(N)
        distance = 0
    print(
        key,
        "duration",
        round(dur, 4),
        "source scaled speed",
        round(source_speed, 3),
        "contact speed",
        round(measured, 3),
        "sole range",
        np.round([shoe[:, :, 1].min(), np.max(shoe[:, :, 1].min(axis=1))], 3),
        "hands range",
        np.round(wp[:, ids["leftHand"], :].min(0), 3),
        np.round(wp[:, ids["leftHand"], :].max(0), 3),
    )
    return {
        "source": "Human Basic Motions FREE / " + Path(path).name,
        "sourceRootSpeed": round(source_speed, 6),
        "duration": round(dur, 6),
        "times": times.round(6).tolist(),
        "rotations": {name: q[:, ids[name]].round(7).ravel().tolist() for name in MP},
        "hips": t[:, hip].round(7).ravel().tolist(),
        "strideMeters": round(distance, 6),
        "distanceCurve": curve.round(6).tolist(),
        "strideSpeed": round(measured, 6),
    }


z = zipfile.ZipFile(sys.argv[1])
prefix = "Animations/Female/"
clips = {}
for key, path in [
    ("idle", "Idles/HumanF@Idle01.fbx"),
    ("walk", "Movement/Walk/RootMotion/HumanF@Walk01_Forward [RM].fbx"),
    ("jog", "Movement/Run/RootMotion/HumanF@Run01_Forward [RM].fbx"),
    ("sprint", "Movement/Sprint/RootMotion/HumanF@Sprint01_Forward [RM].fbx"),
]:
    clips[key] = bake(prefix + path, key)
# Keep the already synchronized jump as the default initially, and add the
# pack's jump separately for comparison. The pack's jump is not a moving jump.
old = json.loads((ROOT / "public/animations/hybrid.json").read_text())
clips.update({k: v for k, v in old["clips"].items() if k not in clips})
# Use authored speeds adapted to this character's leg scale, then match actual
# distance to the shoe-calibrated phase. No synthetic walk/run cycle.
result = {
    "source": "Human Basic Motions FREE female game animations; recorded jumps",
    "rig": "AvatarSample_D.vrm",
    "gaitSpeeds": {
        "walk": round(clips["walk"]["sourceRootSpeed"], 2),
        "jog": round(clips["jog"]["sourceRootSpeed"], 2),
        "sprint": round(clips["sprint"]["sourceRootSpeed"], 2),
    },
    "airTiming": old["airTiming"],
    "clips": clips,
}
print("gaitSpeeds", result["gaitSpeeds"])
(ROOT / "public/animations/human-basic.json").write_text(json.dumps(result, separators=(",", ":")) + "\n")
