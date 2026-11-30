#!/bin/bash
# A flat rug into a scene from the library (step 6 "Product in scene", first test 2026-11-30). Unlike rug_lifestyle.sh the
# room is given and its floor geometry is unknown, so the owner marks where the rug lies: 4 floor corners.
#   1. the room x2 (scene_up2x.py)
#   2. the rug seen strictly from above (rectify_place.py ELEV=90; long side across) warped onto the 4 corners
#   3. on the floor with a contact line (place_on_placeholder.py, no fit, no fill)
#   4. klein re-renders only the rug (light of the room, real thickness), the photo as reference
#   5. sharp floor back, original pattern + fibres with the model's light (rerender_finish.py, final_look.py)
# Usage: rug_in_scene.sh <name> <room.png> <top-down cut RGBA> "<x,y x,y x,y x,y>" <thickness mm> [seed] [ref photo]
#   corners in the room's own pixels: far-left, far-right, near-right, near-left (the rug's long side along far/near;
#   TURN 90|180|270 - turn the rug; 90 or 270 put the long side into depth). PREVIEW=1 stops before the model.
# The product's colour is sacred (owner, 2026-11-30: the evening room turned the cream rug peach and the pile was the model's):
#   CAST 0 - the room's light only brightens/darkens the rug, never tints it; LIGHT_SIG 24 - only the room's broad light
#   from the model, every detail (pile, pattern) from the photo (DETAIL_SIG 8 left a dark 'embossed' shadow beside a
#   kilim's motifs: the model's own pattern sat a few px off); the top-down cut should be at least as large as the rug in the frame
#   (rectify_place.py CANVAS=2400x3600).
# Fringe (owner, 2026-11-30: the model drew a fringe all round a kilim that has it on 2 ends): FRINGE none|short|long,
#   FRINGE_CM, SIZE "<W>x<L>" (cm, for the scale). The model may go beyond the outline only where the fringe is, by its
#   length; the other edges keep the photo's outline. NOTES: the owner's wish in English, added to the prompt.
set -e
NAME=$1; ROOM=$2; CUT=$3; QUAD=$4; THICK=$5; SEED=${6:-904}; REF=$7
CUI=~/ComfyUI; P="$(cd "$(dirname "$0")" && pwd)"; PY=$CUI/venv/bin/python
WK=$CUI/work/$NAME; mkdir -p $WK; OUTD=$CUI/output/$NAME; mkdir -p $OUTD
free() { curl -s -X POST localhost:8188/free -H 'Content-Type: application/json' -d '{"unload_models":true,"free_memory":true}' >/dev/null; }
GEN=$($PY -I -c "from PIL import Image; w,h=Image.open('$ROOM').size; print('1248x832' if w > h else '832x1248')")

echo "== 1. room x2"; free
cp "$ROOM" $WK/room.png
# Library scenes are ~2 MP and already through the photo pass: Real-ESRGAN invented a mesh smudge on the sofa's plain fabric
# (2026-11-30), so the room is only resized; the rug's detail comes from its photo anyway. UPSCALE=esrgan - the old way.
if [ "${UPSCALE:-lanczos}" = "esrgan" ]; then $PY -I "$P/scene_up2x.py" $WK/room.png $WK/room_x2.png | tail -1
else $PY -I -c "from PIL import Image; r=Image.open('$WK/room.png').convert('RGB'); r.resize((r.width*2, r.height*2), Image.LANCZOS).save('$WK/room_x2.png')"; fi

echo "== 2. rug onto the marked corners"
THICK_MM=$THICK $PY -I - "$CUT" $WK/room.png $WK/room_x2.png "$QUAD" $WK/cut_scene.png "$CUI/input/${NAME}_ref.png" <<'EOF'
import sys, numpy as np
from PIL import Image
from scipy.spatial import ConvexHull
cut_p, room_p, room2_p, quad, out_p, ref_p = sys.argv[1:7]
import os
c = Image.open(cut_p).convert("RGBA"); R = Image.open(room2_p); s = R.size[0] / Image.open(room_p).size[0]
TURN = {"1": Image.ROTATE_90, "90": Image.ROTATE_90, "180": Image.ROTATE_180, "270": Image.ROTATE_270}.get(os.environ.get("TURN", ""))
if TURN is not None: c = c.transpose(TURN)      # 90/270: long side into depth (e.g. along a sofa); 180: the other end near; s = R.size[0] / Image.open(room_p).size[0]
if os.environ.get("TEXTURE"):
    # The close-up's fine texture woven into the whole product at its real scale (C, 2026-11-30): its plain areas give a
    # detail map (brightness / its blur), tiled with random offsets; the product's own colour and larger shapes stay.
    from scipy import ndimage as ndi
    tex = np.asarray(Image.open(os.environ["TEXTURE"]).convert("RGB")).astype(float)
    k_ = (float(os.environ.get("TEX_CM", 40)) * (np.asarray(c.split()[3]) > 128).any(0).sum() /
          float(os.environ.get("SIZE_ACROSS", 150))) / tex.shape[1]        # close-up width in cut px / its own px
    tex = np.asarray(Image.fromarray(tex.astype(np.uint8)).resize((max(8, int(tex.shape[1] * k_)), max(8, int(tex.shape[0] * k_))), Image.LANCZOS)).astype(float)
    tl = tex.mean(2); det = tl / (ndi.gaussian_filter(tl, 4) + 1)
    det = np.clip(det, 0.4, 1.8)
    th, tw = det.shape; Hc, Wc = c.size[1], c.size[0]; rng = np.random.default_rng(3)
    big = np.ones((Hc, Wc))
    for yy in range(0, Hc, th // 2):
        for xx in range(0, Wc, tw // 2):
            oy, ox = rng.integers(0, th // 2), rng.integers(0, tw // 2)
            patch = det[oy:oy + th // 2, ox:ox + tw // 2]; ph_, pw_ = patch.shape
            big[yy:yy + ph_, xx:xx + pw_] = patch[:min(ph_, Hc - yy), :min(pw_, Wc - xx)]
    big = ndi.gaussian_filter(big, 0.6)
    arr = np.asarray(c).astype(float); L0 = arr[..., :3].mean(2) + 1
    base = ndi.gaussian_filter(L0, 3)
    gain = (base * big / L0)[..., None]
    arr[..., :3] = np.clip(arr[..., :3] * gain, 0, 255)
    c = Image.fromarray(arr.astype(np.uint8), "RGBA")
    print("texture from the close-up: %dx%d px tile in the cut" % (tw, th))
a = np.asarray(c.split()[3]) > 128; ys, xs = np.nonzero(a); pts = np.stack([xs, ys], 1).astype(float)
q = pts[ConvexHull(pts).vertices]
ar = lambda p: 0.5 * abs(np.dot(p[:, 0], np.roll(p[:, 1], 1)) - np.dot(p[:, 1], np.roll(p[:, 0], 1)))
while len(q) > 4: q = np.delete(q, int(np.argmin([ar(q) - ar(np.delete(q, i, 0)) for i in range(len(q))])), 0)
m = q.mean(0); q = q[np.argsort(np.arctan2(q[:, 1] - m[1], q[:, 0] - m[0]))]; src = np.roll(q, -int(np.argmin(q.sum(1))), 0)
dst = np.array([[float(v) for v in p.split(",")] for p in quad.split()]) * s      # TL TR BR BL
def H(src, dst):
    A = []
    for (x, y), (u, v) in zip(src, dst): A += [[x, y, 1, 0, 0, 0, -u * x, -u * y, -u], [0, 0, 0, x, y, 1, -v * x, -v * y, -v]]
    return np.linalg.svd(np.array(A))[2][-1].reshape(3, 3)
Hi = H(dst, src); Hi /= Hi[2, 2]                                      # output -> source, as PIL wants
w = c.transform(R.size, Image.PERSPECTIVE, tuple(Hi.flatten()[:8]), Image.BICUBIC); w.save(out_p)
# How far the product may show its side below the near edge and its pile beyond the outline (owner, 2026-11-30: a 1 cm
# shaggy rug came out flat as a sticker - the limit of 2 px was meant for a 5 mm kilim): its thickness at the near edge's
# scale in the frame (x2 canvas px)
if os.environ.get("SIZE") and os.environ.get("THICK_MM"):
    bw_, bh_ = (xs.max() - xs.min() + 1), (ys.max() - ys.min() + 1)
    cms = sorted(float(v) for v in os.environ["SIZE"].split("x"))
    near_cm = cms[1] if bw_ >= bh_ else cms[0]                            # the near edge is the cut's bottom edge
    ppc = np.linalg.norm(dst[2] - dst[3]) / near_cm
    side = float(os.environ["THICK_MM"]) / 10 * ppc
    open(os.path.join(os.path.dirname(out_p), "edge.txt"), "w").write("%d %d\n" % (max(2, round(side * 0.9)), max(4, round(side * 1.2))))
    print("thickness %s mm = %.1f px at the near edge" % (os.environ["THICK_MM"], side))
# where the fringe may be drawn: strips beyond the chosen ends, in the cut's own space, warped the same way
fr = os.environ.get("FRINGE", "none"); fcm = float(os.environ.get("FRINGE_CM") or 0)
z = np.zeros(a.shape, np.uint8)
if fr in ("short", "long") and fcm > 0 and os.environ.get("SIZE"):
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max(); bw, bh = x1 - x0 + 1, y1 - y0 + 1
    short_cm = min(float(v) for v in os.environ["SIZE"].split("x")); k = int(round(fcm * min(bw, bh) / short_cm))
    tb = (fr == "short") == (bw < bh)                                   # top and bottom edges, else left and right
    if tb:
        z[max(0, y0 - k):y0, x0:x1 + 1] = 255; z[y1 + 1:y1 + 1 + k, x0:x1 + 1] = 255
    else:
        z[y0:y1 + 1, max(0, x0 - k):x0] = 255; z[y0:y1 + 1, x1 + 1:x1 + 1 + k] = 255
    # The real fringe from the product photo (owner, 2026-11-30: a drawn fringe did not look one with the rug): the cut-out
    # WITH its fringe, turned and warped like the body, taken only beyond the chosen ends; it becomes part of the product.
    full_p = os.path.join(os.path.dirname(cut_p), "cut_top_full_hr.png"); real = 0
    if os.path.exists(full_p):
        fc = Image.open(full_p).convert("RGBA")
        if TURN is not None: fc = fc.transpose(TURN)
        fa = np.asarray(fc.split()[3]).astype(float)
        reach = np.zeros(a.shape, bool); K = 3 * k                           # the photo's own fringe may be longer
        if tb: reach[max(0, y0 - K):y0, x0:x1 + 1] = True; reach[y1 + 1:y1 + 1 + K, x0:x1 + 1] = True
        else: reach[y0:y1 + 1, max(0, x0 - K):x0] = True; reach[y0:y1 + 1, x1 + 1:x1 + 1 + K] = True
        fr_a = np.where(reach, fa, 0); real = int((fr_a > 128).sum())
        if real > 0.15 * (2 * (bw if tb else bh)) * k:
            body = np.asarray(c).astype(float); fr_rgb = np.asarray(fc.convert("RGB")).astype(float)
            al = np.maximum(body[..., 3], fr_a)
            rgb = np.where((fr_a > body[..., 3])[..., None], fr_rgb, body[..., :3])
            c = Image.fromarray(np.dstack([rgb, al]).clip(0, 255).astype(np.uint8), "RGBA")
            z = np.where(fr_a > 20, 255, 0).astype(np.uint8)
            w = c.transform(R.size, Image.PERSPECTIVE, tuple(Hi.flatten()[:8]), Image.BICUBIC); w.save(out_p)
            print("real fringe from the photo: %d px" % real)
        else:
            real = 0
    if real == 0:
        # a sketch of the fringe for the model (tested 2026-11-30: from bare floor it drew none): bundles of strands in the
        # rug's edge colour, ~1 cm apart, of slightly uneven length; the model turns them into real wool
        from PIL import ImageDraw
        rgb = np.asarray(c.convert("RGB")).astype(float); edge = a & ~__import__("scipy.ndimage", fromlist=["x"]).binary_erosion(a, iterations=max(3, k // 3))
        col = np.median(rgb[edge & (rgb.mean(2) > np.percentile(rgb[edge].mean(1), 60))], 0)
        ppc = k / fcm; rng = np.random.default_rng(7); fl = Image.new("RGBA", c.size, (0, 0, 0, 0)); d = ImageDraw.Draw(fl)
        # thin wavy strands, ~0.5 cm apart, uneven length and tone, softened - a hint the model re-draws, not a drawing
        # it keeps (first try: straight even sticks stayed sticks)
        lw = max(2, int(round(0.32 * ppc))); step = max(2, int(round(0.45 * ppc)))
        span = (x0, x1) if tb else (y0, y1)
        for t in range(span[0] + step // 2, span[1], step):
            for side in (0, 1):
                L = k * rng.uniform(0.7, 1.0); sh = rng.uniform(0.92, 1.08); amp = rng.uniform(0.05, 0.25) * ppc
                cc = tuple(int(min(255, v * sh)) for v in col) + (int(rng.uniform(215, 255)),)
                ph = rng.uniform(0, 6.3); pts = []
                for u in np.linspace(0, 1, 6):
                    off = t + amp * np.sin(ph + u * 4) * u                        # the strand bends more towards its tip
                    dist = u * L
                    if tb: pts.append((off, y0 - dist) if side == 0 else (off, y1 + dist))
                    else: pts.append((x0 - dist, off) if side == 0 else (x1 + dist, off))
                d.line(pts, fill=cc, width=lw, joint="curve")
        from PIL import ImageFilter
        fl = fl.filter(ImageFilter.GaussianBlur(max(1, lw / 4)))
        fl.transform(R.size, Image.PERSPECTIVE, tuple(Hi.flatten()[:8]), Image.BICUBIC).save(
            os.path.join(os.path.dirname(out_p), "fringe_sketch.png"))
    print("fringe zone: %s ends, %g cm = %d px" % (fr, fcm, k))
Image.fromarray(z).transform(R.size, Image.PERSPECTIVE, tuple(Hi.flatten()[:8]), Image.BILINEAR).save(
    os.path.join(os.path.dirname(out_p), "fringe_zone.png"))
cc = c.crop(c.getbbox()); bg = Image.new("RGBA", cc.size, (255, 255, 255, 255)); bg.alpha_composite(cc)
bg = bg.convert("RGB"); bg.thumbnail((1024, 1024)); bg.save(ref_p); print("rug on corners", dst.round().astype(int).tolist(), "canvas", R.size)
EOF
REFS="${NAME}_ref.png"
# a texture close-up as the model's reference, at ~1 MP (a 2000x2500 photo ran the 8 GB card out of memory, 2026-11-30)
if [ -n "$REF" ]; then $PY -I -c "from PIL import Image; im=Image.open('$REF').convert('RGB'); im.thumbnail((1024, 1024)); im.save('$CUI/input/${NAME}_tex.png')"; REFS="${NAME}_tex.png"; fi
# with a close-up the model gets it INSTEAD of the product's own picture (the model and 3 pictures do not fit in 8 GB; the
# pattern comes from the photo anyway - from the model only the texture is taken)

echo "== 3. on the floor"
# GMIN=GMAX=1: no light from the floor under the product here - it carried the concrete's blotches and reflections onto
# the rug (2026-11-30: the photo's cream varies 6%, the placed rug's 80%); the room's light comes from scene_match.py
FIT=0 FILL=none CONTACT=0.12 CAST=${CAST:-0} GMIN=1 GMAX=1 ALPHA_OUT=$WK/alpha.png $PY -I "$P/place_on_placeholder.py" $WK/room_x2.png $WK/cut_scene.png $WK/placed.png | tail -1
if [ -f $WK/fringe_sketch.png ]; then   # the fringe sketch on the floor, for the model only (not part of the rug's outline)
  $PY -I -c "from PIL import Image; b=Image.open('$WK/placed.png').convert('RGBA'); b.alpha_composite(Image.open('$WK/fringe_sketch.png')); b.convert('RGB').save('$WK/placed_model.png')"
else cp $WK/placed.png $WK/placed_model.png; fi
# a sketch of the visible side (the faces turned to the camera) for the model to turn into real hanging pile - drawn by
# geometry alone it read as a cube with a sharp edge (owner, 2026-11-30); a thick product only
if [ "${THICK:-5}" -ge 8 ] && [ -f $WK/edge.txt ]; then
  SHADOW=0 $PY -I "$P/rug_thickness.py" $WK/placed_model.png $WK/room_x2.png $WK/alpha.png $WK/edge.txt $WK/placed_model.png | sed 's/^/   side sketch: /'
fi
$PY -I - "$WK" "$CUI/input" "$NAME" "$GEN" <<'EOF'
import sys, numpy as np
from PIL import Image
from scipy import ndimage as ndi
wk, inp, name, gen = sys.argv[1:5]; G = tuple(int(v) for v in gen.split("x"))
A = Image.open(wk + "/alpha.png"); a = np.asarray(A.resize(G)) > 128
# a thin band round the outline (soft wool edge), never below the near edge (no thick side), plus the fringe strips
import os
ed, eg = (map(int, open(wk + "/edge.txt").read().split()) if os.path.exists(wk + "/edge.txt") else (2, 8))
k = G[0] / Image.open(wk + "/alpha.png").size[0]                     # x2 canvas -> generation size
r = max(4, round(eg * k)); d_ = max(1, round(ed * k))
yy, xx = np.mgrid[-r:r + 1, -r:r + 1]; S = (yy ** 2 + xx ** 2 <= r * r) & (yy >= -d_)
z = np.asarray(Image.open(wk + "/fringe_zone.png").convert("L").resize(G)) > 64
m = ndi.binary_dilation(a, structure=S[::-1, ::-1]) | ndi.binary_dilation(z, iterations=2)
Image.fromarray((m * 255).astype(np.uint8)).convert("RGB").save(f"{inp}/{name}_mask.png")
Image.open(wk + "/placed_model.png").resize(G, Image.LANCZOS).save(f"{inp}/{name}_placed.png")
c = Image.new("RGBA", A.size, (0, 0, 0, 0)); c.putalpha(A); c.save(wk + "/alpha_rgba.png")
EOF
if [ -n "$PREVIEW" ]; then echo "preview: $WK/placed.png"; exit 0; fi   # check the corners before the model runs

echo "== 4. re-render the rug ($GEN)"
rm -f $CUI/output/$NAME/rug_*.png   # a frame left from an earlier run must not be taken for this one
sed "s/{THICK}/$THICK/" "$P/recipes/prompt_rug_rerender_scene_v1.txt" > $WK/p_rr.txt
if [ -n "$REF" ]; then sed -i "s|image 2 shows the same rug|image 2 is a close-up of this very rug's texture and pile - give the rug exactly this texture|" $WK/p_rr.txt; fi
if [ "${THICK:-5}" -ge 8 ]; then   # a thick or shaggy product shows its pile at the edges (it came out flat, 2026-11-30)
  sed -i "s|The rug is thin, only about $THICK mm: it lies completely flat on the floor with no visible side or thickness.|The rug is about $THICK mm thick with a soft deep pile: it lies flat on the floor, its near edge shows the soft thickness of the pile and the fibres overhang its edges a little, exactly as in image 2.|" $WK/p_rr.txt
fi
case "${FRINGE:-none}" in
  short) FR="Only its two short ends have a soft natural wool fringe about ${FRINGE_CM} cm long lying loosely on the floor; its two long edges are straight and neat with no fringe." ;;
  long)  FR="Only its two long edges have a soft natural wool fringe about ${FRINGE_CM} cm long lying loosely on the floor; its two short ends are straight and neat with no fringe." ;;
  *)     FR="The rug has no fringe at all: every edge is straight and neat exactly as in image 2." ;;
esac
sed -i "s|Nothing lies on the rug|$FR Nothing lies on the rug|" $WK/p_rr.txt
if [ -n "$NOTES" ]; then printf ' %s' "$NOTES" >> $WK/p_rr.txt; fi
# a thick product (8 mm and more): the model gets more freedom (2 of 16 steps skipped, not 4) - but only its edges are
# used (step 5); its surface relief is not (owner, 2026-11-30: the stripes of a tiger shag turned into carved ridges)
THICKP=$([ "${THICK:-5}" -ge 8 ] && echo 1 || echo 0)
MASK=${NAME}_mask.png START=${RR_START:-$([ $THICKP = 1 ] && echo 2 || echo 4)} STEPS=16 $PY -I "$P/wf_flux3.py" $WK/rug.json $SEED $WK/p_rr.txt $GEN $NAME/rug ${NAME}_placed.png $REFS >/dev/null
$PY -I "$P/comfy_run.py" $WK/rug.json | tail -1
free; $PY -I "$P/scene_up2x.py" $CUI/output/$NAME/rug_00001_.png $WK/rug_x2.png | tail -1
$PY -I -c "from PIL import Image; r=Image.open('$WK/rug_x2.png'); r.resize(Image.open('$WK/placed.png').size, Image.LANCZOS).save('$WK/rug_x2.png')"   # the scene's own size

echo "== 5. finish"
# GMIN=GMAX=1: the floor round the product stays the room's - the model's light on it made a pale halo (2026-11-30); the
# contact shadow is rug_thickness.py's
read ED EG < <(cat $WK/edge.txt 2>/dev/null || echo "2 8") || true
GMIN=1 GMAX=1 EDGE=$(( EG / 2 > 4 ? EG / 2 : 4 )) EDGE_DOWN=$ED FAR=B ZONE=$WK/fringe_zone.png $PY -I "$P/rerender_finish.py" $WK/placed.png $WK/rug_x2.png $WK/alpha_rgba.png $WK/finished.png
GRADE=${GRADE:-0} EDGE_IN=${EDGE_IN:-2} ORIG=$WK/cut_scene.png FINE_SIG=${FINE_SIG:-} LIGHT_SIG=${LIGHT_SIG:-120} CROP=${CROP:-0.88} $PY -I "$P/final_look.py" $WK/finished.png $WK/placed.png $WK/alpha.png $OUTD/${NAME}_${SEED}.png | grep -v "^pattern match"
# A thick product's edges from the model (owner: "volume means the edges"): a band along the outline - about 1.5x the
# thickness inside, out to the pile's reach outside and the side below the near edge - comes from the model's frame
# (fluffy tufts over the edge, the pile's thickness); the surface inside stays as above, true to the photo
if [ $THICKP = 1 ] && [ "${EDGE_BAND:-1}" = "1" ] && [ "${CROP:-0.88}" = "1" ]; then
  $PY -I "$P/edge_band.py" $OUTD/${NAME}_${SEED}.png $WK/finished.png $WK/alpha.png $WK/edge.txt
fi
# the room's light, levels and grain on the product, never its hue (owner, 2026-11-30: "looks stuck on"); the frame must
# not be cropped for it (the room and the outline line up only at CROP=1, as the agent runs it)
if [ "${SCENE_MATCH:-1}" = "1" ] && [ "${CROP:-0.88}" = "1" ]; then
  $PY -I "$P/scene_match.py" $OUTD/${NAME}_${SEED}.png $WK/room_x2.png $WK/alpha.png $OUTD/${NAME}_${SEED}.png | grep -v "^saved"
fi
# the thickness where it is seen - a side under the lower outline - and elsewhere through contact shadows (owner, 2026-11-30)
if [ "${DRAW_THICK:-1}" = "1" ] && [ "${CROP:-0.88}" = "1" ] && [ -f $WK/edge.txt ]; then
  # a thick product's side is the model's (from its sketch, taken with the edge band) - here only the shadows
  SIDE=$([ "${THICK:-5}" -ge 8 ] && echo 0 || echo 1) $PY -I "$P/rug_thickness.py" $OUTD/${NAME}_${SEED}.png $WK/room_x2.png $WK/alpha.png $WK/edge.txt $OUTD/${NAME}_${SEED}.png
fi
mkdir -p $WK/raw; mv $CUI/output/$NAME/*_0000*.png $WK/raw/ 2>/dev/null || true
echo "done: $OUTD/${NAME}_${SEED}.png"
