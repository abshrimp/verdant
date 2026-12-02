// Format of the HDR scene target and bloom buffers.
//
// rg11b10ufloat stores a colour in 4 bytes instead of 8 (rgba16float), which
// halves the memory traffic of every pass that writes or reads the scene. It
// needs the optional 'rg11b10ufloat-renderable' feature; without it (or with
// ?hdr=16) the renderer keeps rgba16float. Nothing reads the scene alpha.
export let HDR_FORMAT = 'rgba16float';

export const HDR_FEATURE = 'rg11b10ufloat-renderable';

export function chooseHdrFormat(features, params) {
  return features.has(HDR_FEATURE) && params.get('hdr') !== '16' ? 'rg11b10ufloat' : 'rgba16float';
}

export function setHdrFormat(format) {
  HDR_FORMAT = format;
}
