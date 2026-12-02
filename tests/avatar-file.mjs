// The avatar ships gzip-compressed (tools/optimize-avatar.py); tests read the unpacked GLB.
import fs from 'node:fs';
import zlib from 'node:zlib';
export const AVATAR_PATH = new URL('../public/models/AvatarSample_D.vrm.gz', import.meta.url);
export const readAvatar = () => zlib.gunzipSync(fs.readFileSync(AVATAR_PATH));
