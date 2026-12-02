# web-ocean

- Upstream: https://github.com/Noniv/web-ocean
- License: MIT, Copyright (c) 2026 Maksymilian Dendura. See `web-ocean-LICENSE`.
- Source inspected: `js/wgsl/sim.js` (spectrum, evolve, packed inverse FFT, displacement/slope moments and mipmaps), `js/wgsl/ocean.js` (SHA 864ae330a28932e3646f41a48df20612db4c6a68; fresnelWater, lambdaSmith, slope covariance, sun glitter, reflection direction, Jacobian and foam coverage). 
- Adaptations: `src/engine/ocean-sim.js`, `src/engine/Ocean.js`, WATER in `src/engine/environment-shaders.js`.
- The smaller two-band simulation and the existing island sky, shore foam, grid, and render passes are VERDANT adaptations, not a verbatim port of the full demo.

## Upstream comparison

Source retrieved through GitHub at commit `a07c7fd522ef0a897601c114f927a49d93d95520` (MIT). Direct checkout was unavailable in the execution environment. Reviewed the original WGSL source ranges and license:

- https://github.com/Noniv/web-ocean/blob/a07c7fd522ef0a897601c114f927a49d93d95520/js/wgsl/ocean.js
- https://github.com/Noniv/web-ocean/blob/a07c7fd522ef0a897601c114f927a49d93d95520/js/wgsl/sim.js
- https://github.com/Noniv/web-ocean/blob/a07c7fd522ef0a897601c114f927a49d93d95520/js/wgsl/sky.js

VERDANT implements packed FFT, slope moments, covariance, Smith masking and anisotropic sun reflection, and adds gust modulation of the short cascade, transformed slope covariance, analytic filtered sky reflection, thin-crest backlighting, and a simplified semi-Lagrangian whitecap history inspired by `FOAM_UPDATE`. The 128² periodic history, analytic sky filter and independent shoreline are VERDANT adaptations. Upstream's six 256² cascades, 1024² foam clipmaps, sky cube and atmospheric LUTs were deliberately not imported. Original license remains in `web-ocean-LICENSE`.
