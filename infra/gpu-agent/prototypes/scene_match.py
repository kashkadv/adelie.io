"""The placed product takes the room's light and air, never its hue (owner, 2026-11-30: a kilim in a sunny chalet looked
stuck on - whiter, more contrasty and sharper than the soft room, evenly lit where the floor near the camera is in shade).
  1. light: the floor's own brightness under the product (the room around it, filled in across the product), relative to
     its middle -> the product darkens where the floor is in shade (strength LIGHT_K);
  2. air: the product's black and white levels brought to the room's (its darkest and brightest percentiles) - grey is
     added equally to all channels, so the hue stays;
  3. grain: the room's fine noise (measured on its flat areas) added to the product, no blur - the pile stays sharp.
Usage: scene_match.py frame.png room.png outline_alpha.png out.png
env: LIGHT_K 0.5, LIGHT_SIG 0.12, SHADE_MIN 0.75, SHADE_MAX 1.12 (share of the frame's short side), LEVELS 1, GRAIN 1"""
import os, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

fp, rp, ap, out_p = sys.argv[1:5]
e = lambda k, d: float(os.environ.get(k, d))
X = np.asarray(Image.open(fp).convert("RGB")).astype(float); H, W = X.shape[:2]
R = np.asarray(Image.open(rp).convert("RGB").resize((W, H), Image.LANCZOS)).astype(float)
a = np.asarray(Image.open(ap).convert("L").resize((W, H))) > 128
soft = ndi.gaussian_filter(a.astype(float), 2)[..., None]          # the product with its edge
L = R.mean(2)

# 1. the floor's light across the product: normalised convolution of the room's brightness around it
ring = ndi.binary_dilation(a, iterations=int(0.04 * min(W, H))) & ~ndi.binary_dilation(a, iterations=6)
sig = e("LIGHT_SIG", 0.12) * min(W, H)
fill = ndi.gaussian_filter(L * ring, sig) / (ndi.gaussian_filter(ring.astype(float), sig) + 1e-6)
mid = np.median(fill[a])
shade = np.clip((fill / mid) ** e("LIGHT_K", 0.5), e("SHADE_MIN", 0.75), e("SHADE_MAX", 1.12))
Y = X * np.where(a[..., None], shade[..., None], 1.0)
print("floor light under the product: %.2f..%.2f of its middle" % (shade[a].min(), shade[a].max()))

# 2. the room's black and white levels (luminance, equal on all channels)
if e("LEVELS", 1):
    room = ~ndi.binary_dilation(a, iterations=20)
    b, w = np.percentile(L[room], 0.5), np.percentile(L[room], 99.5)
    pb, pw = np.percentile(Y[a].mean(1), 0.5), np.percentile(Y[a].mean(1), 99.5)
    lo, hi = max(b, pb), min(w, pw)                # never darken the darks or brighten the whites beyond the product's own
    Z = lo + (Y - pb) * (hi - lo) / max(1.0, pw - pb)
    Y = np.where(a[..., None], Z, Y)
    print("levels: room %.0f..%.0f, product %.0f..%.0f -> %.0f..%.0f" % (b, w, pb, pw, lo, hi))

# 3. the room's grain
if e("GRAIN", 1):
    hp = L - ndi.gaussian_filter(L, 1.5)
    flat = (np.abs(ndi.gaussian_filter(L, 3) - ndi.gaussian_filter(L, 8)) < 2) & ~ndi.binary_dilation(a, iterations=20)
    g = float(np.std(hp[flat])) if flat.sum() > 1000 else 0.0
    n = ndi.gaussian_filter(np.random.default_rng(1).normal(0, 1, (H, W)), 0.6)
    n *= g / (n.std() + 1e-6)
    Y = Y + (n[..., None] * a[..., None])
    print("grain: %.1f (room's fine noise)" % g)

out = X * (1 - soft) + np.clip(Y, 0, 255) * soft
Image.fromarray(out.clip(0, 255).astype(np.uint8)).save(out_p)
print("saved", out_p)
