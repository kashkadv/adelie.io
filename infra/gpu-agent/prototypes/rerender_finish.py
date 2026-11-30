"""Finish a rug re-rendered by the model (klein with a noise mask over the rug, the placed composite as image 1): the rug
itself - pile, volume, soft edge - comes from the model; the floor band around it, which the model also repainted at 1 MP
(soft 'soap' after the x2 upscale), comes back from the sharp composite with the model's brightness (its contact shadow
and sun stripes).
Usage: rerender_finish.py composite_B_x2.png rerendered_R_x2.png cutout_canvas.png out.png   env: EDGE 10 (px the model's
fluffy edge reaches beyond the rug outline), BAND 40 (px around the rug taken from B), SIG 6, GMIN 0.4, GMAX 1.3"""
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

B, R = (np.asarray(Image.open(p).convert("RGB")).astype(float) for p in sys.argv[1:3]); cut_p, out_p = sys.argv[3:5]
H, W = B.shape[:2]
EDGE = int(os.environ.get("EDGE", 10)); BAND = int(os.environ.get("BAND", 40)); SIG = float(os.environ.get("SIG", 6))
GMIN = float(os.environ.get("GMIN", 0.4)); GMAX = float(os.environ.get("GMAX", 1.3))
a = np.asarray(Image.open(cut_p).convert("RGBA").split()[3].resize((W, H))) > 128
# EDGE_DOWN: how far the model's rug may reach DOWN the frame. Below the near edge the model paints a thick side ("the rug is
# 2-3 cm thick" for a 4 mm rug, 2026-11-30): the fluffy edge stays on the sides and the far edge, the near edge keeps the outline.
ED = int(os.environ.get("EDGE_DOWN", EDGE))
yy, xx = np.mgrid[-EDGE:EDGE + 1, -EDGE:EDGE + 1]; S = (yy ** 2 + xx ** 2 <= EDGE ** 2) & (yy >= -ED)   # reaches up to ED px down
grown = ndi.binary_dilation(a, structure=S[::-1, ::-1])
if os.environ.get("ZONE"):      # where the model may draw beyond the outline anyway: the fringe strips (rug_in_scene.sh)
    z = np.asarray(Image.open(os.environ["ZONE"]).convert("L").resize((W, H))) > 64
    grown |= ndi.binary_dilation(z, iterations=3)
    a = a | z                    # the floor band reaches round the fringe too
rug = ndi.gaussian_filter(grown.astype(float), 3 if ED >= EDGE else 1.2)[..., None]       # model's rug + its edge
band = ndi.gaussian_filter(ndi.binary_dilation(a, iterations=EDGE + BAND).astype(float), BAND / 4)[..., None]
lum = lambda X: ndi.gaussian_filter(X.mean(2), SIG)
gain = np.clip((lum(R) + 1) / (lum(B) + 1), GMIN, GMAX)[..., None]
floor = np.clip(B * gain, 0, 255)                                      # sharp floor, the model's light and contact shadow
# take B only where it shows the same thing as R: where the model moved something (a throw lifted off the rug, a repainted
# patch) B would leave a ghost - there R stays (2026-11-25: torn throw fringe between the sofa and the rug)
AGREE = float(os.environ.get("AGREE", 14))
d = ndi.gaussian_filter(np.abs(floor - R).mean(2), 4)
agree = ndi.gaussian_filter((d < AGREE).astype(float), 3)[..., None]
band = band * agree
out = R * (1 - band) + floor * band                                   # far away: R (= B up to the model's light)
if os.environ.get("FAR") == "B":
    # a given room (library scene): beyond the band the model changed nothing, but its x2 upscale (Real-ESRGAN) invents
    # texture on plain surfaces (a mesh smudge on the sofa, 2026-11-30) - there the room itself
    out = out * band + B * (1 - band)
out = out * (1 - rug) + R * rug                                        # the rug: the model's
Image.fromarray(out.clip(0, 255).astype(np.uint8)).save(out_p)
print("rug from the model, %d px floor band from the composite, saved %s" % (BAND, out_p))
