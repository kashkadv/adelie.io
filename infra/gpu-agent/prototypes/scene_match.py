"""The placed product takes the room's light and air, never its hue (owner, 2026-11-30: a kilim in a sunny chalet looked
stuck on - whiter, more contrasty and sharper than the soft room, evenly lit where the floor near the camera is in shade).
  1. light: the floor's own brightness under the product (the room around it, filled in across the product), relative to
     its middle -> the product darkens where the floor is in shade (strength LIGHT_K);
  2. air: the product's black and white levels brought to the room's (its darkest and brightest percentiles) - grey is
     added equally to all channels, so the hue stays;
  3. grain: the room's fine noise (measured on its flat areas) added to the product, no blur - the pile stays sharp.
Usage: scene_match.py frame.png room.png outline_alpha.png out.png
env: SHADE 1 (SHADE_DIM 0.12, SHADE_SOFT 0.12), EXPOSE 1 (REF_PCT 50, REF_K 1.0, EXPOSE_MIN 0.6, EXPOSE_MAX 1.05), LIGHT_K 0.5, LIGHT_SIG 0.12, SHADE_MIN 0.75, SHADE_MAX 1.12 (share of the frame's short side), LEVELS 1, GRAIN 1"""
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

# 1b. where direct light falls (owner, 2026-11-30): the empty room shows the floor under the product - where it is clearly
# brighter than the room's floor in general (a sun patch, a stripe of window light) the product stays as bright and crisp
# as it is; the exposure, dimming and softening below act by the share of it in the shade.
lower = np.zeros_like(a); lower[int(H * 0.55):] = True
base_floor = np.median(L[lower & ~ndi.binary_dilation(a, iterations=30)])
under = ndi.gaussian_filter(L, 0.01 * min(W, H))
lit = np.clip((under / max(1.0, base_floor) - 1.15) / 0.35, 0, 1) if e("SHADE", 1) else np.zeros_like(L)
lit = ndi.gaussian_filter(lit, 0.02 * min(W, H))
# one share for the whole product: a per-pixel split put a hard grey corner where a sun patch ended (2026-11-30); the light's
# change across the product comes from step 1
shade_w = (1 - float(lit[a].mean())) * a
print("direct light on the product: %.0f%% of it (floor %.0f)" % (100 * lit[a].mean(), base_floor))

# 1c. exposure (owner, 2026-11-30: "brighter than it should be"): the product's light base no brighter than the room's own
# light fabrics in the same light - the brightest low-saturation things in the lower part of the frame (sofa, throw, vase),
# not the window or the fire. Equal on all channels: the hue stays.
if e("EXPOSE", 1):
    sat = (R.max(2) - R.min(2)) / (R.max(2) + 1)
    # light fabrics at the product's own depth (the rows it spans): the same distance from the light and the camera
    ys_ = np.nonzero(a)[0]; band_ = np.zeros_like(a); band_[ys_.min():ys_.max() + 1] = True
    refm = band_ & ~ndi.binary_dilation(a, iterations=30) & (sat < 0.15) & (L < 245)
    Ly = Y.mean(2); sy = (Y.max(2) - Y.min(2)) / (Y.max(2) + 1)
    base = a & (sy < 0.15) & (Ly > np.percentile(Ly[a], 40))
    if refm.sum() > 2000 and base.sum() > 500:
        ref = np.percentile(L[refm], e("REF_PCT", 50)); cur = np.median(Ly[base])
        k = float(np.clip(ref * e("REF_K", 1.0) / cur, e("EXPOSE_MIN", 0.6), e("EXPOSE_MAX", 1.05)))
        Y = Y * (1 + (k - 1) * shade_w)[..., None]
        print("exposure: room's light fabrics %.0f, product base %.0f -> x%.2f" % (ref, cur, k))

# 1d. in the shade: a little darker than the fabrics on the furniture (SHADE_DIM) and as soft as the room (SHADE_SOFT: less
# contrast round the product's own middle, equal on all channels - the hues stay)
if e("SHADE", 1):
    dim = 1 - e("SHADE_DIM", 0.12) * shade_w
    soften = e("SHADE_SOFT", 0.12) * shade_w
    m = np.median(Y[a].mean(1))
    Y = (m + (Y - m) * (1 - soften[..., None])) * dim[..., None]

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
