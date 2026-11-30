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
Image.fromarray((F * (1 - w) + M * w).clip(0, 255).astype(np.uint8)).save(fp)
print("edges from the model: a band of %d px inside, %d px out" % (round(side * 1.5), eg))
