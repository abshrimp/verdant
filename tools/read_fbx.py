"""Minimal binary FBX reader for the animation baker. No runtime FBX dependency."""

import struct, zlib
import numpy as np


class Node:
    def __init__(self, name, props, children):
        self.name = name
        self.props = props
        self.children = children

    def all(self, n):
        return [x for x in self.children if x.name == n]

    def get(self, n):
        return next((x for x in self.children if x.name == n), None)

    def properties(self):
        p = self.get("Properties70")
        return {x.props[0]: x.props[4:] for x in p.all("P")} if p else {}


def read_fbx(data):
    assert data[:23] == b"Kaydara FBX Binary  \x00\x1a\x00"
    version = struct.unpack_from("<I", data, 23)[0]
    fmt = "<QQQB" if version >= 7500 else "<IIIB"
    size = struct.calcsize(fmt)

    def node(off):
        end, num, plen, nlen = struct.unpack_from(fmt, data, off)
        if not end:
            return None, off + size
        pos = off + size
        name = data[pos : pos + nlen].decode()
        pos += nlen
        props = []
        for _ in range(num):
            typ = chr(data[pos])
            pos += 1
            if typ in "YC IFDL".replace(" ", ""):
                f = {"Y": "h", "C": "?", "I": "i", "F": "f", "D": "d", "L": "q"}[typ]
                props.append(struct.unpack_from("<" + f, data, pos)[0])
                pos += struct.calcsize(f)
            elif typ in "SR":
                n = struct.unpack_from("<I", data, pos)[0]
                pos += 4
                v = data[pos : pos + n]
                pos += n
                props.append(v.decode("utf-8", "replace") if typ == "S" else v)
            elif typ in "fdlibc":
                n, enc, length = struct.unpack_from("<III", data, pos)
                pos += 12
                v = data[pos : pos + length]
                pos += length
                v = zlib.decompress(v) if enc else v
                props.append(
                    np.frombuffer(
                        v,
                        dtype={"f": "<f4", "d": "<f8", "l": "<i8", "i": "<i4", "b": "u1", "c": "u1"}[typ],
                        count=n,
                    )
                )
            else:
                raise ValueError(typ)
        assert pos == off + size + nlen + plen, (name, pos, off + size + nlen + plen)
        children = []
        while pos + size <= end:
            c, pos = node(pos)
            if c is None:
                break
            children.append(c)
        return Node(name, props, children), end

    out = []
    pos = 27
    while pos + size <= len(data):
        n, pos = node(pos)
        if n is None:
            break
        out.append(n)
    return Node("root", [], out)
