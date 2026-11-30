"""A flat product's thickness, drawn where it is seen (owner, 2026-11-30: "the thickness where it is visible; elsewhere the
volume shows through shadows"). No model - plain geometry on the finished frame:
  1. the side: below the product's lower outline in the frame (the faces turned to the camera) a strip as high as the
     thickness at that depth, in the colour of the edge just above it, darker (the side faces away from the light) and
     darker still towards the floor, with a soft fuzzy bottom;
  2. shadows: a soft contact shadow on the floor round the whole outline, as wide as the thickness (all faces), plus a
     tighter, deeper line right under the side.
Usage: rug_thickness.py frame.png room.png outline_alpha.png edge.txt out.png
env: SIDE_DARK 0.6 (side brightness at its top), SIDE_FADE 0.7 (extra at its bottom), SHADOW 0.22, SHADOW_K 1.4"""
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

fp, rp, ap, ep, out_p = sys.argv[1:6]
e = lambda k, d: float(os.environ.get(k, d))
X = np.asarray(Image.open(fp).convert("RGB")).astype(float); H, W = X.shape[:2]
a = np.asarray(Image.open(ap).convert("L").resize((W, H))) > 128
side_near = float(open(ep).read().split()[1]) / 1.2              # thickness in px at the near edge (edge.txt: down, out)
ys, xs = np.nonzero(a); y_top, y_near = ys.min(), ys.max()

# 1. the side under the lower outline: for each column, the lowest product pixel; its height shrinks with depth
cols = np.where(a.any(0))[0]
side = np.zeros((H, W), bool); Y = X.copy()
bottom = np.full(W, -1)
for x in cols:
    yb = np.nonzero(a[:, x])[0].max(); bottom[x] = yb
# skip the columns of the far/side corners where the lower outline is a side edge seen edge-on: there the next column's
# bottom jumps - such faces still get a side, scaled by depth, which is what perspective gives
for x in cols:
    yb = bottom[x]
    depth = (yb - y_top) / max(1, y_near - y_top)                 # 0 far .. 1 near
    h = side_near * (0.35 + 0.65 * depth)
    n = int(round(h))
    if n < 1: continue
    # the side's texture: the pile just above the edge, mirrored down (one pixel per column stretched down read as a
    # barcode, 2026-11-30) - the same fibres and colours, seen from the side
    for i in range(1, n + 1):
        y = yb + i
        if y >= H or a[y, x]: break
        t = i / max(1, n)
        # compressed (3 rows of the top per row of side) and with a third of its contrast: a mirror image at full contrast
        # read as a reflection in the floor (3 cm, 2026-11-30)
        px = X[max(0, yb - 3 * i), x]; m = X[max(0, yb - 12):yb + 1, x].mean(0)
        Y[y, x] = (m + (px - m) * e("SIDE_CONTRAST", 0.35)) * e("SIDE_DARK", 0.6) * (1 - (1 - e("SIDE_FADE", 0.7)) * t)
        side[y, x] = True
# the side a touch softer than the top (it is seen at a grazing angle)
Ys = ndi.gaussian_filter(Y, (0.6, 1.2, 0)); Y = np.where(side[..., None], Ys, Y)
# a soft, slightly ragged bottom of the side (pile), not a ruler line
soft = ndi.gaussian_filter(side.astype(float), 0.8)
noise = ndi.gaussian_filter(np.random.default_rng(5).normal(0, 1, (H, W)), 0.7)
soft = np.clip(soft + 0.25 * noise * soft * (1 - soft) * 4, 0, 1)[..., None]
Y = X * (1 - soft) + Y * soft
body = a | side

# 2. shadows on the floor: round the whole outline (as wide as the thickness) and a deeper line under the side
dist = ndi.distance_transform_edt(~body)
reach = max(2.0, side_near * e("SHADOW_K", 1.4))
sh = e("SHADOW", 0.22) * np.exp(-dist / reach) * (~body)
under = ndi.binary_dilation(side, iterations=2) & ~body
sh = np.maximum(sh, ndi.gaussian_filter(under.astype(float), 1.5) * e("SHADOW", 0.22) * 1.5 * (~body))
Y = Y * (1 - np.clip(sh, 0, 0.6))[..., None]
Image.fromarray(Y.clip(0, 255).astype(np.uint8)).save(out_p)
print("thickness: side %.0f px at the near edge, %d px of side drawn, contact shadow %.0f px" % (side_near, side.sum(), reach))
