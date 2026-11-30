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
#   CAST 0 - the room's light only brightens/darkens the rug, never tints it; DETAIL_SIG 8 - the pile up to 8 px from the photo,
#   only the larger light/volume from the model; the top-down cut should be at least as large as the rug in the frame
#   (rectify_place.py CANVAS=2400x3600).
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
$PY -I - "$CUT" $WK/room.png $WK/room_x2.png "$QUAD" $WK/cut_scene.png "$CUI/input/${NAME}_ref.png" <<'EOF'
import sys, numpy as np
from PIL import Image
from scipy.spatial import ConvexHull
cut_p, room_p, room2_p, quad, out_p, ref_p = sys.argv[1:7]
import os
c = Image.open(cut_p).convert("RGBA"); R = Image.open(room2_p); s = R.size[0] / Image.open(room_p).size[0]
TURN = {"1": Image.ROTATE_90, "90": Image.ROTATE_90, "180": Image.ROTATE_180, "270": Image.ROTATE_270}.get(os.environ.get("TURN", ""))
if TURN is not None: c = c.transpose(TURN)      # 90/270: long side into depth (e.g. along a sofa); 180: the other end near; s = R.size[0] / Image.open(room_p).size[0]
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
cc = c.crop(c.getbbox()); bg = Image.new("RGBA", cc.size, (255, 255, 255, 255)); bg.alpha_composite(cc)
bg.convert("RGB").save(ref_p); print("rug on corners", dst.round().astype(int).tolist(), "canvas", R.size)
EOF
REFS="${NAME}_ref.png"
if [ -n "$REF" ]; then $PY -I -c "from PIL import Image; Image.open('$REF').convert('RGB').save('$CUI/input/${NAME}_tex.png')"; REFS="$REFS ${NAME}_tex.png"; fi

echo "== 3. on the floor"
FIT=0 FILL=none CONTACT=0.12 CAST=${CAST:-0} ALPHA_OUT=$WK/alpha.png $PY -I "$P/place_on_placeholder.py" $WK/room_x2.png $WK/cut_scene.png $WK/placed.png | tail -1
$PY -I - "$WK" "$CUI/input" "$NAME" "$GEN" <<'EOF'
import sys, numpy as np
from PIL import Image
from scipy import ndimage as ndi
wk, inp, name, gen = sys.argv[1:5]; G = tuple(int(v) for v in gen.split("x"))
A = Image.open(wk + "/alpha.png"); a = np.asarray(A.resize(G)) > 128
yy, xx = np.mgrid[-14:15, -14:15]; S = (yy ** 2 + xx ** 2 <= 196) & (yy >= -1)   # not below the near edge: no thick side
m = ndi.binary_dilation(a, structure=S[::-1, ::-1])
Image.fromarray((m * 255).astype(np.uint8)).convert("RGB").save(f"{inp}/{name}_mask.png")
Image.open(wk + "/placed.png").resize(G, Image.LANCZOS).save(f"{inp}/{name}_placed.png")
c = Image.new("RGBA", A.size, (0, 0, 0, 0)); c.putalpha(A); c.save(wk + "/alpha_rgba.png")
EOF
if [ -n "$PREVIEW" ]; then echo "preview: $WK/placed.png"; exit 0; fi   # check the corners before the model runs

echo "== 4. re-render the rug ($GEN)"
sed "s/{THICK}/$THICK/" "$P/recipes/prompt_rug_rerender_scene_v1.txt" > $WK/p_rr.txt
MASK=${NAME}_mask.png START=4 STEPS=16 $PY -I "$P/wf_flux3.py" $WK/rug.json $SEED $WK/p_rr.txt $GEN $NAME/rug ${NAME}_placed.png $REFS >/dev/null
$PY -I "$P/comfy_run.py" $WK/rug.json | tail -1
free; $PY -I "$P/scene_up2x.py" $CUI/output/$NAME/rug_00001_.png $WK/rug_x2.png | tail -1
$PY -I -c "from PIL import Image; r=Image.open('$WK/rug_x2.png'); r.resize(Image.open('$WK/placed.png').size, Image.LANCZOS).save('$WK/rug_x2.png')"   # the scene's own size

echo "== 5. finish"
GMIN=0.85 EDGE_DOWN=2 FAR=B $PY -I "$P/rerender_finish.py" $WK/placed.png $WK/rug_x2.png $WK/alpha_rgba.png $WK/finished.png
ORIG=$WK/cut_scene.png DETAIL_SIG=${DETAIL_SIG:-8} CROP=${CROP:-0.88} $PY -I "$P/final_look.py" $WK/finished.png $WK/placed.png $WK/alpha.png $OUTD/${NAME}_${SEED}.png | grep -v "^pattern match"
mkdir -p $WK/raw; mv $CUI/output/$NAME/*_0000*.png $WK/raw/ 2>/dev/null || true
echo "done: $OUTD/${NAME}_${SEED}.png"
