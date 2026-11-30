"""A thick product's edges from the model's frame (rug_in_scene.sh, owner 2026-11-30: "volume means the edges"): a band
along the outline - ~1.5x the thickness inside, out to the pile's reach and the side below the near edge - is taken from the
model (fluffy tufts over the edge, the pile's thickness); the surface inside stays true to the photo.
Usage: edge_band.py final.png model_frame.png outline_alpha.png edge.txt   (final.png is rewritten)"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

fp, mp, ap, ep = sys.argv[1:5]
F = np.asarray(Image.open(fp).convert("RGB")).astype(float); M = np.asarray(Image.open(mp).convert("RGB")).astype(float)
a = np.asarray(Image.open(ap).convert("L").resize(F.shape[1::-1])) > 128
ed, eg = map(int, open(ep).read().split()); side = eg / 1.2
inner = ndi.binary_erosion(a, iterations=max(2, int(round(side * 1.5))))
yy, xx = np.mgrid[-eg:eg + 1, -eg:eg + 1]; S = (yy ** 2 + xx ** 2 <= eg * eg) & (yy >= -max(ed, eg))
w = ndi.gaussian_filter((ndi.binary_dilation(a, structure=S[::-1, ::-1]) & ~inner).astype(float), 3)[..., None]
# The model's tufts in the product's own colour (2026-11-30: the band read as a lighter frame): the colour gain between the
# final surface and the model, measured in a ring just inside the outline and spread outwards, is applied to the model
ring = a & ~ndi.binary_erosion(a, iterations=max(3, int(round(side * 2))))
sg = max(4.0, side)
gain = np.stack([ndi.gaussian_filter(F[..., k] * ring, sg) / (ndi.gaussian_filter(M[..., k] * ring, sg) + 1e-3)
                 for k in range(3)], 2)
reach = ndi.gaussian_filter(ring.astype(float), sg)[..., None]
gain = np.clip(np.where(reach > 1e-3, gain, 1.0), 0.6, 1.6)
M = M * gain
# outside the outline only the model's tufts (pixels clearly unlike the floor there), never the floor itself - the colour gain
# spread onto the floor made it glow round the rug (2026-11-30)
tuft = ndi.binary_opening(np.abs(M / gain - F).max(2) > 30, iterations=1) | a
w = w * ndi.gaussian_filter(tuft.astype(float), 1.0)[..., None]
# Inside the outline only the model's pile texture (its brightness against its own local mean), on the surface's own
# colour and brightness: one colour gain for a ring mixing black and beige stripes lit up the black tufts at the edge
# ("bald patches", 2026-11-30). Outside (tufts over the edge, the side) - the model with the gain, as above.
lum = lambda Z: Z.mean(2) + 1
s_ = 2.0       # only the finest pile: at a stripe's scale its black/beige boundary lit up 'glitter' (2026-11-30)
M0 = M / gain                                                         # the model's own frame
Lm, Lf = lum(M0), lum(F)
# inside: the surface with its own texture swapped for the model's (local brightness ratios) - colours and stripe edges stay
tex_m = np.clip(Lm / ndi.gaussian_filter(Lm, s_), 0.55, 1.6)
tex_f = np.clip(Lf / ndi.gaussian_filter(Lf, s_), 0.55, 1.6)
inside = F * np.clip(tex_m / tex_f, 0.8, 1.25)[..., None]
# outside (tufts, the side): the colour of the nearest point of the product (a black tuft from a black stripe), the model's
# light and shade relative to its own frame at that point (the side darker, each tuft its own)
_, (iy, ix) = ndi.distance_transform_edt(~a, return_indices=True)
Fn = F[iy, ix]; Ln = ndi.gaussian_filter(Lm, 1.0)[iy, ix]
outside = Fn * np.clip(Lm / Ln, 0.3, 1.3)[..., None]
M = np.where(a[..., None], inside, outside)
Image.fromarray((F * (1 - w) + M * w).clip(0, 255).astype(np.uint8)).save(fp)
print("edges from the model: a band of %d px inside, %d px out" % (round(side * 1.5), eg))
