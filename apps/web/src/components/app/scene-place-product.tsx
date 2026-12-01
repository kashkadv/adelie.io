'use client';

import { Check, ImagePlus, RefreshCw, RotateCcw, Undo2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { api, ApiError } from '@/lib/api';
import { apiUrl } from '@/lib/auth-client';
import { InfoTip } from '../ui/info-tip';
import { Switch } from '../ui/switch';
import { Select } from '../ui/select';

type P = [number, number];
type Photo = { url: string } | { assetId: string };

/** Where a new product lies: in front of the camera, in the lower middle of the frame (shares of the frame). */
const START: P[] = [
  [0.36, 0.66],
  [0.64, 0.66],
  [0.72, 0.86],
  [0.28, 0.86],
];

/** The homography taking 4 source points to 4 target points (Gaussian elimination on the 8x8 system). */
function homography(src: P[], dst: P[]): number[] | null {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!;
    const [u, v] = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let best = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[best]![c]!)) best = r;
    if (Math.abs(A[best]![c]!) < 1e-12) return null;
    [A[c], A[best]] = [A[best]!, A[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let k = c; k < 9; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return A.map((row, i) => row[8]! / row[i]!);
}

const photoKey = (p: Photo) => ('url' in p ? p.url : p.assetId);

/**
 * "Place a product" (ADR-0043): a catalogue product onto the floor of a library scene. The owner picks the product and
 * one of its photos, types its real size and drags its 4 corners on the floor (the photo follows in perspective, turned
 * as asked); the PC cuts the product out, places it at its real size and re-lights it with the room's light.
 */
export function PlaceProduct({
  base,
  sceneId,
  src,
  title,
  onClose,
  onQueued,
}: {
  base: string;
  sceneId: string;
  src: string;
  title: string;
  onClose: () => void;
  onQueued: () => void;
}) {
  const t = useTranslations('Scenes');
  const stage = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const [corners, setCorners] = useState<P[]>(START);
  const [drag, setDrag] = useState<{ i: number; from: P; start: P[]; vp?: P } | null>(null);
  /**
   * The floor's vanishing point of this scene (ADR-0044), as shares: the grid's rays meet there and the zone's sides
   * should follow them. Read by a vision model once per scene; the owner may drag it. undefined while loading.
   */
  const [vp, setVp] = useState<P | null | undefined>(undefined);
  const [grid, setGrid] = useState(true);
  const [catalogue, setCatalogue] = useState<{ id: string; title: string; channel: string }[]>([]);
  const [productId, setProductId] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [photoSize, setPhotoSize] = useState<{ w: number; h: number } | null>(null);
  /**
   * Where the product is on the photo (its backdrop trimmed off by the server), as shares: only that part lies on the
   * corners, as in the mock-up the model gets (owner, 2026-12-01: the whole photo with its white backdrop was shown,
   * so the corners went round the backdrop and the product came out larger).
   */
  const [cutOf, setCutOf] = useState<{
    key: string;
    box: { x: number; y: number; w: number; h: number };
  } | null>(null);
  const [width, setWidth] = useState('');
  const [length, setLength] = useState('');
  const [baseMm, setBaseMm] = useState('5');
  /** The pile above the base, mm; 0 = a flat weave (owner, 2026-12-01). */
  const [pile, setPile] = useState('0');
  const [turn, setTurn] = useState(0);
  const [fringe, setFringe] = useState<'none' | 'short' | 'long'>('none');
  const [fringeCm, setFringeCm] = useState('5');
  const [notes, setNotes] = useState('');
  const [count, setCount] = useState('1');
  /** Nano Banana in the cloud (ADR-0044) when the server has it, else the PC. */
  const [cloud, setCloud] = useState(false);
  const [maxRefs, setMaxRefs] = useState(5);
  const [executor, setExecutor] = useState<'cloud' | 'pc'>('pc');
  /** More photos of the product as references (the cloud only), by key. */
  const [refs, setRefs] = useState<string[]>([]);
  /** One more request when the rug left the zone (ADR-0044) - off unless the owner turns it on. */
  const [sizeRetry, setSizeRetry] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ products: { id: string; title: string; channel: string }[] }>(
      `${base}/links/products`,
    ).then(
      (r) => !cancelled && setCatalogue(r.products),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [base]);

  /** The product's photos (newest own upload first) and the size it was placed at last time. */
  const loadPhotos = async (id: string, pick?: Photo) => {
    const r = await api<{
      cloud?: boolean;
      maxRefs?: number;
      photos: Photo[];
      last: {
        widthCm?: number;
        lengthCm?: number;
        baseMm?: number;
        pileMm?: number;
        fringe?: 'none' | 'short' | 'long' | null;
        fringeCm?: number | null;
      } | null;
    }>(`${base}/products/${id}/photos`).catch(() => null);
    if (!r) return;
    if (!pick) {
      // the first product: Nano Banana when the server has it; later products keep the owner's choice
      setExecutor((v) => (!r.cloud ? 'pc' : cloud ? v : 'cloud'));
      setCloud(!!r.cloud);
      setMaxRefs(r.maxRefs ?? 5);
      setRefs([]);
    }
    setPhotos(r.photos);
    setPhoto(pick ?? r.photos[0] ?? null);
    if (!pick && r.last) {
      if (r.last.widthCm) setWidth(String(r.last.widthCm));
      if (r.last.lengthCm) setLength(String(r.last.lengthCm));
      if (r.last.baseMm) setBaseMm(String(r.last.baseMm));
      if (r.last.pileMm !== undefined) setPile(String(r.last.pileMm));
      if (r.last.fringe) setFringe(r.last.fringe);
      if (r.last.fringeCm) setFringeCm(String(r.last.fringeCm));
    }
  };

  // the stage's size on screen: the handles and the photo overlay are placed in its pixels
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  useEffect(() => {
    if (!productId || !photo) return;
    let cancelled = false;
    const key = photoKey(photo);
    api<{ box: { x: number; y: number; w: number; h: number } }>(
      `${base}/products/${productId}/photo-box`,
      { method: 'POST', json: { photo } },
    ).then(
      (r) => !cancelled && setCutOf({ key, box: r.box }),
      // without the server's answer the whole photo, as before
      () => !cancelled && setCutOf({ key, box: { x: 0, y: 0, w: 1, h: 1 } }),
    );
    return () => {
      cancelled = true;
    };
  }, [base, productId, photo]);

  // the box of the photo shown now (a box of the previous photo does not count)
  const cut = photo && cutOf?.key === photoKey(photo) ? cutOf.box : null;

  const photoSrc = (p: Photo) => ('url' in p ? p.url : `${apiUrl}${base}/assets/${p.assetId}`);

  // The product (its part of the photo) in perspective on the 4 corners: its top edge is the far edge; each turn moves
  // its corners one place on (as the PC turns it: counter-clockwise).
  const transform = useMemo(() => {
    if (!box || !photoSize || !cut) return null;
    const k = turn / 90;
    const x0 = cut.x * photoSize.w;
    const y0 = cut.y * photoSize.h;
    const x1 = (cut.x + cut.w) * photoSize.w;
    const y1 = (cut.y + cut.h) * photoSize.h;
    const src: P[] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    const dst = src.map((_, i) => {
      const [x, y] = corners[(i + 3 * k) % 4]!;
      return [x * box.w, y * box.h] as P;
    });
    const h = homography(src, dst);
    if (!h) return null;
    const [a, b, c, d, e, f, g, i] = h as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    return {
      transform: `matrix3d(${a},${d},0,${g},${b},${e},0,${i},0,0,1,0,${c},${f},0,1)`,
      // the backdrop around the product is not shown
      clipPath: `inset(${y0}px ${photoSize.w - x1}px ${photoSize.h - y1}px ${x0}px)`,
    };
  }, [box, photoSize, cut, corners, turn]);

  /** The pointer as shares of the stage (the element marked data-stage around the target). */
  const at = (e: PointerEvent<Element>): P => {
    const el = e.currentTarget.closest('[data-stage]') ?? e.currentTarget;
    const r = el.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const clamp = (v: number) => Math.min(1.1, Math.max(-0.1, v));
  useEffect(() => {
    let cancelled = false;
    api<{ floor: { vp: P } | null }>(`${base}/scenes/${sceneId}/floor`).then(
      (r) => !cancelled && setVp(r.floor?.vp ?? null),
      () => !cancelled && setVp(null),
    );
    return () => {
      cancelled = true;
    };
  }, [base, sceneId]);

  /** data-i = 0..3: one corner; 4: the whole product; 5: the floor's vanishing point. */
  const grab = (e: PointerEvent<Element>) => {
    if (busy) return;
    e.preventDefault();
    e.stopPropagation();
    const i = Number((e.currentTarget as HTMLElement | SVGElement).dataset['i']);
    e.currentTarget.closest('[data-stage]')?.setPointerCapture(e.pointerId);
    setDrag({ i, from: at(e), start: corners, vp: vp ?? undefined });
  };
  const move = (e: PointerEvent<Element>) => {
    if (!drag) return;
    const [x, y] = at(e);
    const dx = x - drag.from[0];
    const dy = y - drag.from[1];
    if (drag.i === 5 && drag.vp) {
      setVp([drag.vp[0] + dx, drag.vp[1] + dy]);
      return;
    }
    setCorners(
      drag.start.map(([cx, cy], j) =>
        drag.i === 4 || drag.i === j ? [clamp(cx + dx), clamp(cy + dy)] : [cx, cy],
      ),
    );
  };

  async function upload(f: File) {
    if (!productId) return;
    setError(null);
    const res = await fetch(`${apiUrl}${base}/products/${productId}/photos`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': f.type },
      body: f,
    }).catch(() => null);
    if (!res?.ok) {
      setError(t('errors.photo'));
      return;
    }
    const { assetId } = (await res.json()) as { assetId: string };
    await loadPhotos(productId, { assetId });
  }

  const ready = !!productId && !!photo && !!width && !!length;
  async function submit() {
    if (busy || !ready || !photo) return;
    setBusy(true);
    setError(null);
    try {
      await api(`${base}/scenes/${sceneId}/place-product`, {
        method: 'POST',
        json: {
          productId,
          photo,
          widthCm: Number(width),
          lengthCm: Number(length),
          baseMm: Number(baseMm),
          pileMm: Number(pile || 0),
          corners,
          turn,
          fringe,
          fringeCm: fringe === 'none' ? 0 : Number(fringeCm),
          notes: notes.trim(),
          count: Number(count),
          executor,
          sizeRetry: executor === 'cloud' && sizeRetry,
          refs:
            executor === 'cloud'
              ? photos.filter((p) => refs.includes(photoKey(p)) && photoKey(p) !== photoKey(photo))
              : [],
        },
      });
      onQueued();
    } catch (e) {
      const errors = ((e instanceof ApiError ? e.body : null) as { errors?: object } | null)
        ?.errors;
      const field = errors ? Object.keys(errors)[0] : '';
      setError(
        field === 'photo'
          ? t('errors.photo')
          : field === 'corners'
            ? t('errors.corners')
            : field === 'executor'
              ? t('errors.executor')
              : field === 'refs'
                ? t('errors.refs')
                : field === 'fringeCm'
                  ? t('errors.fringe')
                  : field && /Cm|Mm$/.test(field)
                    ? t('errors.size')
                    : t('errors.failed'),
      );
      setBusy(false);
    }
  }

  const withRefs = cloud && executor === 'cloud';
  const refsChosen = refs.filter((k) => !photo || k !== photoKey(photo)).length;
  const digits = (v: string) => v.replace(/[^\d]/g, '').slice(0, 3);
  const topEdge = (3 * (turn / 90)) % 4;

  // The grid's rays: from the vanishing point down to the frame's foot, spread wide (they cross the floor).
  const rays = useMemo(
    () => (vp ? Array.from({ length: 31 }, (_, i) => [-1.5 + i * 0.13, 1.05] as P) : []),
    [vp],
  );

  // Whether the zone's sides run along the floor's lines (owner, 2026-12-01: a zone whose sides spread faster than
  // the floor boards is no rectangle on that floor - the model then makes a rug of its own size), and "Fit": the near
  // corners put on the rays from the far ones, the far edge kept.
  const along = useMemo(() => {
    if (!vp || !box) return null;
    const px = (p: P): P => [p[0] * box.w, p[1] * box.h];
    const [fl, fr, nr, nl] = corners.map(px) as [P, P, P, P];
    const v = px(vp);
    const off = (far: P, near: P) => {
      const a = Math.atan2(near[1] - far[1], near[0] - far[0]);
      const b = Math.atan2(far[1] - v[1], far[0] - v[0]);
      let d = Math.abs(a - b) % (2 * Math.PI);
      if (d > Math.PI) d = 2 * Math.PI - d;
      return (d * 180) / Math.PI;
    };
    const ok = off(fl, nl) <= 2.5 && off(fr, nr) <= 2.5;
    const fit = () => {
      // near-left: the old one moved onto the ray through the far-left corner
      const dir: P = [fl[0] - v[0], fl[1] - v[1]];
      const len2 = dir[0] ** 2 + dir[1] ** 2;
      const t = ((nl[0] - v[0]) * dir[0] + (nl[1] - v[1]) * dir[1]) / len2;
      const nl2: P = [v[0] + dir[0] * t, v[1] + dir[1] * t];
      // near-right: where the ray through the far-right corner meets the near edge, run parallel to the far edge
      const e: P = [fr[0] - fl[0], fr[1] - fl[1]];
      const r: P = [fr[0] - v[0], fr[1] - v[1]];
      const den = e[0] * r[1] - e[1] * r[0];
      if (Math.abs(den) < 1e-9) return;
      const s2 = ((v[0] - nl2[0]) * r[1] - (v[1] - nl2[1]) * r[0]) / den;
      const nr2: P = [nl2[0] + e[0] * s2, nl2[1] + e[1] * s2];
      const back = ([x, y]: P): P => [clamp(x / box.w), clamp(y / box.h)];
      setCorners([corners[0]!, corners[1]!, back(nr2), back(nl2)]);
    };
    return { ok, fit };
  }, [vp, box, corners]);

  const poly = corners.map(([x, y]) => `${x},${y}`).join(' ');

  // Where the fringe goes, drawn as strands on those edges (owner, 2026-11-30: "short / long edges" alone was a puzzle
  // once the product was turned). The product's long side is the photo's longer side (as the PC cuts it); photo edge i
  // (top, right, bottom, left) lands on edge (i + 3·turn) of the corners, as the overlay does.
  const strands = useMemo(() => {
    if (fringe === 'none' || !box || !photoSize) return [];
    const cm = Number(fringeCm);
    const w = Number(width);
    const l = Number(length);
    if (!cm || !w || !l) return [];
    // the product's own sides (not the backdrop's) decide which are long
    const c = cut ?? { w: 1, h: 1 };
    const longAcross = c.w * photoSize.w >= c.h * photoSize.h;
    const photoEdges = (fringe === 'long') === longAcross ? [0, 2] : [1, 3];
    const edgeCm = fringe === 'long' ? Math.max(w, l) : Math.min(w, l);
    const px = corners.map(([x, y]) => [x * box.w, y * box.h] as P);
    const cx = px.reduce((s, p) => s + p[0], 0) / 4;
    const cy = px.reduce((s, p) => s + p[1], 0) / 4;
    const out: [P, P][] = [];
    for (const pe of photoEdges) {
      const e = (pe + 3 * (turn / 90)) % 4;
      const [ax, ay] = px[e]!;
      const [bx, by] = px[(e + 1) % 4]!;
      const len = Math.hypot(bx - ax, by - ay);
      let nx = -(by - ay) / len;
      let ny = (bx - ax) / len;
      // outwards: away from the middle of the product
      if (nx * ((ax + bx) / 2 - cx) + ny * ((ay + by) / 2 - cy) < 0) [nx, ny] = [-nx, -ny];
      const reach = (len * cm) / edgeCm;
      const n = Math.max(8, Math.round(len / 9));
      for (let i = 0; i <= n; i++) {
        const t = (i + 0.5) / (n + 1);
        const x = ax + (bx - ax) * t;
        const y = ay + (by - ay) * t;
        out.push([
          [x / box.w, y / box.h],
          [(x + nx * reach) / box.w, (y + ny * reach) / box.h],
        ]);
      }
    }
    return out;
  }, [fringe, fringeCm, width, length, box, photoSize, cut, corners, turn]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('placeTitle', { scene: title })}
      className="fixed inset-0 z-[90] flex flex-col overflow-y-auto bg-black/85 backdrop-blur-sm lg:flex-row lg:overflow-hidden"
    >
      {/* the room: as large as the screen allows, the actions on the corners under it (owner, 2026-12-01: the form
          under the photo covered the floor; then the form floated beside it and looked untidy) */}
      <div className="flex min-w-0 flex-col px-4 pt-3 pb-4 lg:min-h-0 lg:flex-1">
        <div className="mb-3 min-w-0 text-white">
          <p className="truncate font-medium">{t('placeTitle', { scene: title })}</p>
          <p className="truncate text-xs text-white/70">{t('placeLead')}</p>
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
          <div
            ref={stage}
            data-stage
            className="relative max-w-full touch-none overflow-hidden select-none"
            onPointerMove={move}
            onPointerUp={() => {
              // the owner's own point is kept for the scene
              if (drag?.i === 5 && vp) {
                void api(`${base}/scenes/${sceneId}/floor`, { method: 'PUT', json: { vp } }).catch(
                  () => undefined,
                );
              }
              setDrag(null);
            }}
            onPointerCancel={() => setDrag(null)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- served by the API with the session cookie */}
            <img
              src={src}
              alt={title}
              draggable={false}
              className="block h-auto max-h-[55dvh] w-auto max-w-full lg:max-h-[calc(100dvh-9.5rem)]"
            />
            {photo && (
              // eslint-disable-next-line @next/next/no-img-element -- the product's own photo (its shop's CDN or the API)
              <img
                key={photoKey(photo)}
                src={photoSrc(photo)}
                alt=""
                draggable={false}
                onLoad={(e) =>
                  setPhotoSize({
                    w: e.currentTarget.naturalWidth,
                    h: e.currentTarget.naturalHeight,
                  })
                }
                className="pointer-events-none absolute top-0 left-0 max-w-none origin-top-left opacity-80"
                style={
                  transform && photoSize
                    ? { width: photoSize.w, height: photoSize.h, ...transform }
                    : { visibility: 'hidden' }
                }
              />
            )}
            <svg
              viewBox="0 0 1 1"
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full overflow-visible"
            >
              {grid &&
                vp &&
                rays.map(([x, y], i) => (
                  <line
                    key={`r${i}`}
                    x1={vp[0]}
                    y1={vp[1]}
                    x2={x}
                    y2={y}
                    stroke="#ef4444"
                    strokeOpacity={0.75}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                ))}
              <polygon
                points={poly}
                data-i={4}
                onPointerDown={grab}
                className="cursor-move"
                fill="transparent"
                stroke="white"
                strokeWidth={1.5}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
              {/* the edge where the photo's top lies - it moves with "Turn" (the model is shown the same edge) */}
              <line
                x1={corners[topEdge]![0]}
                y1={corners[topEdge]![1]}
                x2={corners[(topEdge + 1) % 4]![0]}
                y2={corners[(topEdge + 1) % 4]![1]}
                stroke="var(--mask)"
                strokeWidth={3}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
              {strands.map(([[x1, y1], [x2, y2]], i) => (
                <line
                  key={i}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="white"
                  strokeWidth={1.5}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              ))}
            </svg>
            {corners.map(([x, y], i) => (
              <button
                key={i}
                type="button"
                aria-label={`${i + 1}`}
                data-i={i}
                onPointerDown={grab}
                className="absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-white bg-black/50 shadow-md active:cursor-grabbing"
                style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
              />
            ))}
            {grid && vp && (
              <button
                type="button"
                aria-label={t('placeGridPoint')}
                title={t('placeGridPoint')}
                data-i={5}
                onPointerDown={grab}
                className="absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-amber-300 bg-amber-300/40 shadow-md active:cursor-grabbing"
                style={{ left: `${vp[0] * 100}%`, top: `${vp[1] * 100}%` }}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <div className="flex items-center gap-2 rounded-full bg-white/10 py-1 pr-1 pl-3.5 text-sm text-white">
              {vp === undefined ? (
                <span className="text-white/70">{t('placeGridLoading')}</span>
              ) : vp === null ? (
                <span className="text-white/70">{t('placeGridNone')}</span>
              ) : (
                along && (
                  <>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${along.ok ? 'bg-emerald-400' : 'bg-amber-400'}`}
                    />
                    <span>{t(along.ok ? 'placeAligned' : 'placeNotAligned')}</span>
                  </>
                )
              )}
              <InfoTip text={t('placeGridHint')} />
              {vp && along && !along.ok && (
                <button
                  type="button"
                  onClick={along.fit}
                  className="flex h-8 items-center rounded-full bg-white/15 px-3 hover:bg-white/25"
                >
                  {t('placeFit')}
                </button>
              )}
              {vp && (
                <button
                  type="button"
                  onClick={() => setGrid((g) => !g)}
                  aria-pressed={grid}
                  className="flex h-8 items-center rounded-full px-3 hover:bg-white/15"
                >
                  {t('placeGrid')}
                </button>
              )}
            </div>
            <div className="flex items-center gap-1 rounded-full bg-white/10 p-1 text-sm text-white">
              <button
                type="button"
                onClick={() => setTurn((v) => (v + 90) % 360)}
                className="flex h-9 items-center gap-1.5 rounded-full px-3.5 hover:bg-white/15"
              >
                <RotateCcw size={15} aria-hidden="true" />
                {t('placeTurn')}
              </button>
              <button
                type="button"
                onClick={() => setCorners(START)}
                className="flex h-9 items-center gap-1.5 rounded-full px-3.5 hover:bg-white/15"
              >
                <Undo2 size={15} aria-hidden="true" />
                {t('placeReset')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* the form: a panel the height of the screen, its fields scroll, "Place" always at its foot */}
      <aside className="glass glass-strong mx-4 mb-4 flex shrink-0 flex-col rounded-[28px] lg:my-3 lg:mr-3 lg:ml-0 lg:w-[400px]">
        <div className="flex justify-end px-3 pt-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t('close')}
            className="flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-foreground"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto px-4 pt-2 pb-4">
          <section className="grid gap-3">
            <h3 className="px-3.5 text-xs font-medium tracking-wide text-muted uppercase">
              {t('placeSecProduct')}
            </h3>
            <div>
              <Select
                ariaLabel={t('placeProduct')}
                value={productId}
                onChange={(id) => {
                  setProductId(id);
                  setPhotos([]);
                  setPhoto(null);
                  setPhotoSize(null);
                  void loadPhotos(id);
                }}
                placeholder={t('placeProduct')}
                searchable
                searchPlaceholder={t('placeProductSearch')}
                emptyText={t('placeNone')}
                options={catalogue.map((c) => ({ value: c.id, label: c.title, hint: c.channel }))}
              />
            </div>
            {productId && (
              <div className="grid gap-2">
                <span className="flex items-center gap-1.5 px-3.5 text-sm text-muted">
                  {t('placePhoto')}
                  <InfoTip text={t(withRefs ? 'placeRefsHint' : 'placePhotoHint')} />
                  {withRefs && photos.length > 1 && (
                    <span className="ml-auto text-xs">
                      {t('placeRefs', { count: refsChosen, max: maxRefs })}
                    </span>
                  )}
                </span>
                <div className="grid grid-cols-6 gap-2 px-1">
                  {photos.map((p) => {
                    const key = photoKey(p);
                    const main = !!photo && photoKey(photo) === key;
                    const ref = refs.includes(key);
                    return (
                      <div key={key} className="relative">
                        <button
                          type="button"
                          onClick={() => {
                            setPhoto(p);
                            setPhotoSize(null);
                          }}
                          aria-pressed={main}
                          className={`block aspect-square w-full overflow-hidden rounded-xl border-2 ${
                            main ? 'border-accent' : ref ? 'border-line' : 'border-transparent'
                          }`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- the product's own photo */}
                          <img src={photoSrc(p)} alt="" className="h-full w-full object-cover" />
                        </button>
                        {withRefs && !main && (
                          <button
                            type="button"
                            aria-label={t('placeRefToggle')}
                            aria-pressed={ref}
                            disabled={!ref && refsChosen >= maxRefs}
                            onClick={() =>
                              setRefs((r) => (ref ? r.filter((k) => k !== key) : [...r, key]))
                            }
                            className={`absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border shadow-sm ${
                              ref
                                ? 'border-accent bg-accent text-accent-foreground'
                                : 'glass border-line text-transparent hover:text-muted'
                            }`}
                          >
                            <Check size={12} strokeWidth={3} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {photos.length === 0 && (
                    <span className="col-span-5 self-center px-1.5 text-xs text-muted">
                      {t('placeNoPhotos')}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => file.current?.click()}
                    aria-label={t('placeUpload')}
                    title={t('placeUpload')}
                    className="flex aspect-square w-full items-center justify-center rounded-xl border border-dashed border-line text-muted hover:text-foreground"
                  >
                    <ImagePlus size={18} aria-hidden="true" />
                  </button>
                </div>
                <input
                  ref={file}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void upload(f);
                  }}
                />
              </div>
            )}
          </section>

          <section className="grid gap-3">
            <h3 className="px-3.5 text-xs font-medium tracking-wide text-muted uppercase">
              {t('placeSecSize')}
            </h3>
            <div className="grid grid-cols-2 items-end gap-3">
              <label className="block">
                <span className="mb-1.5 flex items-center gap-1.5 px-3.5 text-sm whitespace-nowrap text-muted">
                  {t('placeWidth')}
                  <InfoTip text={t('placeSizeHint')} />
                </span>
                <input
                  className="field"
                  inputMode="numeric"
                  value={width}
                  onChange={(e) => setWidth(digits(e.target.value))}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 flex px-3.5 text-sm whitespace-nowrap text-muted">
                  {t('placeLength')}
                </span>
                <input
                  className="field"
                  inputMode="numeric"
                  value={length}
                  onChange={(e) => setLength(digits(e.target.value))}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 flex items-center gap-1.5 px-3.5 text-sm whitespace-nowrap text-muted">
                  {t('placeBase')}
                  <InfoTip text={t('placeBaseHint')} />
                </span>
                <input
                  className="field"
                  inputMode="numeric"
                  value={baseMm}
                  onChange={(e) => setBaseMm(digits(e.target.value))}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 flex items-center gap-1.5 px-3.5 text-sm whitespace-nowrap text-muted">
                  {t('placePile')}
                  <InfoTip text={t('placePileHint')} />
                </span>
                <input
                  className="field"
                  inputMode="numeric"
                  value={pile}
                  onChange={(e) => setPile(digits(e.target.value))}
                />
              </label>
            </div>
          </section>

          <section className="grid gap-3">
            <h3 className="px-3.5 text-xs font-medium tracking-wide text-muted uppercase">
              {t('placeSecDetails')}
            </h3>
            <div className="grid grid-cols-2 items-end gap-3">
              <div>
                <span className="mb-1.5 flex items-center gap-1.5 px-3.5 text-sm text-muted">
                  {t('placeFringe')}
                  <InfoTip text={t('placeFringeHint')} />
                </span>
                <Select
                  ariaLabel={t('placeFringe')}
                  value={fringe}
                  onChange={(v) => setFringe(v as 'none' | 'short' | 'long')}
                  options={(['none', 'short', 'long'] as const).map((v) => ({
                    value: v,
                    label: t(`fringes.${v}`),
                  }))}
                />
              </div>
              {fringe !== 'none' && (
                <label className="block">
                  <span className="mb-1.5 flex px-3.5 text-sm whitespace-nowrap text-muted">
                    {t('placeFringeCm')}
                  </span>
                  <input
                    className="field"
                    inputMode="numeric"
                    value={fringeCm}
                    onChange={(e) => setFringeCm(digits(e.target.value).slice(0, 2))}
                  />
                </label>
              )}
              <label className="col-span-2 block">
                <span className="mb-1.5 flex items-center gap-1.5 px-3.5 text-sm text-muted">
                  {t('placeNotes')}
                  <InfoTip text={t('placeNotesHint')} />
                </span>
                <input
                  className="field"
                  maxLength={300}
                  placeholder={t('placeNotesPlaceholder')}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
            </div>
          </section>

          <section className="grid gap-3">
            <h3 className="px-3.5 text-xs font-medium tracking-wide text-muted uppercase">
              {t('placeSecRun')}
            </h3>
            <div className="grid grid-cols-2 items-end gap-3">
              {cloud && (
                <div>
                  <span className="mb-1.5 flex items-center gap-1.5 px-3.5 text-sm whitespace-nowrap text-muted">
                    {t('placeExecutor')}
                    <InfoTip text={t('placeExecutorHint')} />
                  </span>
                  <Select
                    ariaLabel={t('placeExecutor')}
                    value={executor}
                    onChange={(v) => setExecutor(v as 'cloud' | 'pc')}
                    options={(['cloud', 'pc'] as const).map((v) => ({
                      value: v,
                      label: t(`executors.${v}`),
                    }))}
                  />
                </div>
              )}
              <div>
                <span className="mb-1.5 flex px-3.5 text-sm whitespace-nowrap text-muted">
                  {t('refineCount')}
                </span>
                <Select
                  ariaLabel={t('refineCount')}
                  value={count}
                  onChange={setCount}
                  options={['1', '2', '4'].map((v) => ({ value: v, label: v }))}
                />
              </div>
            </div>
            {withRefs && (
              <div className="flex items-center gap-1.5 px-3.5">
                <Switch checked={sizeRetry} onChange={setSizeRetry} label={t('placeRetry')} />
                <InfoTip text={t('placeRetryHint')} />
              </div>
            )}
          </section>
        </div>
        <div className="grid gap-2 border-t border-line px-4 pt-3 pb-4">
          {error ? (
            <p role="alert" className="px-3.5 text-xs text-rose-600 dark:text-rose-400">
              {error}
            </p>
          ) : (
            !ready && <p className="px-3.5 text-xs text-muted">{t('placeChoose')}</p>
          )}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || !ready}
            aria-busy={busy}
            className="btn-primary flex items-center justify-center gap-2"
          >
            {busy && <RefreshCw size={15} className="animate-spin" aria-hidden="true" />}
            {t('placeSubmit')}
          </button>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
