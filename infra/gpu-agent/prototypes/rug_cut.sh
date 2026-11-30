#!/bin/bash
# A flat product's photo -> the product seen strictly from above at its real proportions (ADR-0043), for rug_in_scene.sh.
#   1. cut-out (GroundingDINO+SAM2, BiRefNet matting, edge clean-up) - as rug_lifestyle.sh step 1; kept, so the same photo
#      is cut once
#   2. the woven body only (a fringe is not part of the size)
#   3. straightened to its real size, seen from above, the long side across (rectify_place.py ELEV=90), large enough not
#      to blur the pile in the frame (CANVAS 2400x3600)
# Usage: rug_cut.sh <name> <photo> <W>x<L cm>    -> ~/ComfyUI/work/<name>/cut_top_hr.png   env: PROMPT "a rug."
set -e
NAME=$1; PHOTO=$2; SIZE=$3
CUI=~/ComfyUI; P="$(cd "$(dirname "$0")" && pwd)"; PY=$CUI/venv/bin/python; PYM=~/birefnet-test/bin/python
WK=$CUI/work/$NAME; mkdir -p $WK
if [ ! -f $WK/cut.png ]; then
  echo "== 1. cut-out"
  curl -s -X POST localhost:8188/free -H 'Content-Type: application/json' -d '{"unload_models":true,"free_memory":true}' >/dev/null || true
  mkdir -p $CUI/input/gushka $CUI/output/etap0
  $PY -I -c "from PIL import Image, ImageOps; ImageOps.exif_transpose(Image.open('$PHOTO')).convert('RGB').save('$CUI/input/gushka/$NAME.jpg', quality=97)"
  (cd "$P" && $PY -I sam_stage1.py "$NAME=${PROMPT:-a rug.}" | tail -1)
  (cd "$P" && MASKS=$CUI/output/etap0 CORE=10 TAG=_solid $PYM -I pipeline_full.py $NAME | tail -1)
  mv $CUI/output/etap0/${NAME}_* $WK/
  $PY -I -c "from PIL import Image; Image.open('$CUI/input/gushka/$NAME.jpg').save('$WK/photo.png')"
  rm -f $CUI/input/gushka/$NAME.jpg
  $PY -I "$P/dehaze_alpha.py" $WK/${NAME}_solid_cutout.png $WK/cut_dh.png | tail -1
  $PY -I "$P/decontaminate_edge.py" $WK/photo.png $WK/cut_dh.png $WK/cut.png | tail -1
fi
echo "== 2. woven body only"
$PY -I - $WK/cut.png $WK/cut_body.png <<'EOF'
import sys, numpy as np
from PIL import Image
c = Image.open(sys.argv[1]).convert("RGBA"); a = np.asarray(c.split()[3]) / 255.
r = np.nonzero(a.sum(1) > 0.9 * a.sum(1).max())[0]; k = np.nonzero(a.sum(0) > 0.9 * a.sum(0).max())[0]
m = np.zeros_like(a); m[r.min():r.max() + 1, k.min():k.max() + 1] = 1
A = (a * m * 255).astype(np.uint8); c.putalpha(Image.fromarray(A)); c.save(sys.argv[2])
EOF
echo "== 3. from above at its real size, as it lies on the photo (the photo's top = the far edge; turns are rug_in_scene's)"
# the longer centimetres go to the longer side on the photo, whichever way the owner typed them
SIZE=$($PY -I -c "
from PIL import Image
w, h = map(float, '$SIZE'.split('x')); b = Image.open('$WK/cut_body.png').split()[3].getbbox()
long_across = (b[2] - b[0]) >= (b[3] - b[1])
print('%gx%g' % ((max(w, h), min(w, h)) if long_across else (min(w, h), max(w, h))))")
echo "   size across x along the photo: $SIZE cm"
FULL_CUT=$WK/cut.png FULL_OUT=$WK/cut_top_full_hr.png SIZE=$SIZE ROT=0 ELEV=90 ROOM_CM=380 CY=0.5 CANVAS=2400x3600 $PY -I "$P/rectify_place.py" $WK/photo.png $WK/cut_body.png $WK/photo_c_hr.png $WK/cut_top_hr.png | tail -1
echo "done: $WK/cut_top_hr.png"
