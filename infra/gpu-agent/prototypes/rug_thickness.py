"""A flat product's thickness, drawn where it is seen (owner, 2026-11-30: "the thickness where it is visible; elsewhere the
volume shows through shadows"). No model - plain geometry on the finished frame:
  1. the side: below the product's lower outline in the frame (the faces turned to the camera) a strip as high as the
     thickness at that depth, in the colour of the edge just above it, darker (the side faces away from the light) and
     darker still towards the floor, with a soft fuzzy bottom;
  2. shadows: a soft contact shadow on the floor round the whole outline, as wide as the thickness (all faces), plus a
     tighter, deeper line right under the side.
Usage: rug_thickness.py frame.png room.png outline_alpha.png edge.txt out.png
env: SIDE 1 (0 = shadows only), SIDE_DARK 0.6 (side brightness at its top), SIDE_FADE 0.7 (extra at its bottom), SHADOW 0.14, SHADOW_K 0.5 (a wide, dark shadow read as a halo, 2026-11-30)"""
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

# 1. the side under the lower outline: for each column, the lowest product pixel; its height shrinks with depth.
# Not a box (owner, 2026-11-30: "a cube with a sharp edge"): the top rounds off into the side (it darkens over its last
# pixels), the pile's tufts hang over the side by an uneven amount, and the side's fibres hang down (blurred vertically).
cols = np.where(a.any(0))[0]
side = np.zeros((H, W), bool); Y = X.copy()
bottom = np.full(W, -1)
for x in cols:
    bottom[x] = np.nonzero(a[:, x])[0].max()
rng = np.random.default_rng(5)
hang = ndi.gaussian_filter(rng.random(W), 2.0); hang = (hang - hang.min()) / (np.ptp(hang) + 1e-6)   # 0..1, smooth along x
nmap = np.zeros(W)
for x in (cols if e("SIDE", 1) else []):                         # SIDE=0: only the shadows (the model drew the side)
    yb = bottom[x]
    depth = (yb - y_top) / max(1, y_near - y_top)                 # 0 far .. 1 near
    n = int(round(side_near * (0.35 + 0.65 * depth)))
    nmap[x] = n
    if n < 1: continue
    m = X[max(0, yb - 12):yb + 1, x].mean(0)
    over = int(round(n * 0.5 * hang[x]))                          # tufts of the top hanging over the side
    for i in range(1, n + 1):
        y = yb + i
        if y >= H or a[y, x]: break
        t = i / max(1, n)
        if i <= over:                                             # a tuft: the top's own pile, a little darker as it bends
            Y[y, x] = X[max(0, yb - 2 * i), x] * (0.85 - 0.15 * i / max(1, over))
        else:
            px = X[max(0, yb - 3 * i), x]
            Y[y, x] = (m + (px - m) * e("SIDE_CONTRAST", 0.5)) * e("SIDE_DARK", 0.6) * (1 - (1 - e("SIDE_FADE", 0.7)) * t)
        side[y, x] = True
# the side's fibres hang down: blurred along y, barely along x
Ys = ndi.gaussian_filter(Y, (max(0.8, side_near / 6), 0.6, 0)); Y = np.where(side[..., None], Ys, Y)
# the top rounds off into the side: it darkens over its last ~0.7 thickness above the lower outline
yy = np.arange(H)[:, None]; dist_up = (bottom[None, :] - yy).astype(float)
reachr = np.maximum(1.0, nmap[None, :] * 0.7)
roll = np.where(a & (dist_up >= 0) & (dist_up < reachr), 1 - 0.2 * (1 - dist_up / reachr) ** 2, 1.0)
Y = Y * roll[..., None]
# a soft, slightly ragged bottom of the side (pile), not a ruler line
soft = ndi.gaussian_filter(side.astype(float), 0.8)
noise = ndi.gaussian_filter(rng.normal(0, 1, (H, W)), 0.7)
soft = np.clip(soft + 0.25 * noise * soft * (1 - soft) * 4, 0, 1)[..., None]
Y = X * (1 - soft) * (roll[..., None]) + Y * soft
body = a | side

# 2. shadows on the floor: round the whole outline (as wide as the thickness) and a deeper line under the side
dist = ndi.distance_transform_edt(~body)
reach = max(2.0, side_near * e("SHADOW_K", 0.5))
sh = e("SHADOW", 0.14) * np.exp(-dist / reach) * (~body)
under = ndi.binary_dilation(side, iterations=2) & ~body
sh = np.maximum(sh, ndi.gaussian_filter(under.astype(float), 1.5) * e("SHADOW", 0.14) * 1.5 * (~body))
Y = Y * (1 - np.clip(sh, 0, 0.6))[..., None]
Image.fromarray(Y.clip(0, 255).astype(np.uint8)).save(out_p)
print("thickness: side %.0f px at the near edge, %d px of side drawn, contact shadow %.0f px" % (side_near, side.sum(), reach))
