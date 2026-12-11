'use client';

import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { ArrowLeft, Check, Images, Info, Link2, Link2Off, Save, Trash2, Upload, X } from 'lucide-react';
import { useProductStore } from '@/src/store/useProductStore';
import { compressImageFileToDataUrl } from '@/src/utils/imageCompression';
import MockupAreaPicker from '@/components/admin/MockupAreaPicker';
import type { PrintAreaPercent, ReviewGalleryImage, SafeAreaPoint, SafeAreaShape } from '@/src/config/products';
import { safeAreaPolygonSignature } from '@/src/utils/safeAreaPolygon';
import { notify } from '@/src/utils/notifications';
import {
  percentToPickableArea,
  pickableAreaToPercent,
  resolveMasterPrintArea,
  resolveReviewImagePrintArea,
  titleFromFileName,
  viewPrintAreaToPercent,
} from '@/src/utils/reviewGallery';

/** Fotos lifestyle grandes: se comprimen para no agotar la cuota de localStorage. */
const REVIEW_IMAGE_MAX_DIM = 1000;
const REVIEW_IMAGE_QUALITY = 0.82;
const DEFAULT_SCENE_3D_PLACEMENT = { x: 0, y: 0, scale: 1 };
const DEFAULT_SCENE_LIGHTING = { ambient: 1.05, key: 2, fill: 0.7, shadow: 0.12, softness: 4, azimuth: 37, height: 5 };
const Product3DViewer = dynamic(() => import('@/components/editor/Product3DViewer'), { ssr: false });

/**
 * Deriva de la zona maestra respecto a la zona real del editor. Compara también
 * la forma (rect/rounded/ellipse, su radio y los nodos del polígono libre): un
 * óvalo convertido en rectángulo en el editor es una deriva aunque la caja
 * coincida.
 */
const areasAreEqual = (a: PrintAreaPercent, b: PrintAreaPercent) =>
  Math.abs(a.xPercent - b.xPercent) < 0.5 &&
  Math.abs(a.yPercent - b.yPercent) < 0.5 &&
  Math.abs(a.widthPercent - b.widthPercent) < 0.5 &&
  Math.abs(a.heightPercent - b.heightPercent) < 0.5 &&
  (a.shape ?? 'rect') === (b.shape ?? 'rect') &&
  Math.abs((a.radius ?? 0) - (b.radius ?? 0)) < 0.5 &&
  safeAreaPolygonSignature(a.polygon) === safeAreaPolygonSignature(b.polygon);

export default function AdminReviewGallery({ productId }: { productId: string }) {
  const products = useProductStore((state) => state.products);
  const updateProduct = useProductStore((state) => state.updateProduct);

  const product = useMemo(() => products.find((item) => item.id === productId), [products, productId]);

  // El catálogo vive en localStorage: sin hidratar, el SSR pintaría los mocks
  // y provocaría un mismatch de hidratación con las fotos reales.
  const [hydrated, setHydrated] = useState(false);
  const [masterViewId, setMasterViewId] = useState('');
  const [sceneViewId, setSceneViewId] = useState('');
  const [masterArea, setMasterArea] = useState<PrintAreaPercent | null>(null);
  const [items, setItems] = useState<ReviewGalleryImage[]>([]);
  const [sceneBackgrounds, setSceneBackgrounds] = useState<Record<string, string>>({});
  const [scenePlacements, setScenePlacements] = useState<Record<string, { x: number; y: number; scale: number }>>({});
  const [sceneForegrounds, setSceneForegrounds] = useState<Record<string, string>>({});
  const [sceneForegroundPlacements, setSceneForegroundPlacements] = useState<Record<string, { x: number; y: number; scale: number }>>({});
  const [sceneLightings, setSceneLightings] = useState<Record<string, typeof DEFAULT_SCENE_LIGHTING>>({});
  const [sceneCameraOffsets, setSceneCameraOffsets] = useState<Record<string, number>>({});
  const [aspectRatios, setAspectRatios] = useState<Record<string, number>>({});
  const [isUploading, setIsUploading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sceneBackgroundInputRef = useRef<HTMLInputElement>(null);
  const sceneForegroundInputRef = useRef<HTMLInputElement>(null);
  const sceneViewerRef = useRef<HTMLDivElement>(null);
  const placementDebugRef = useRef<{
    awaitingPointerMove: boolean;
    awaitingScroll: boolean;
    releasedAt: number;
    control: 'x' | 'y' | 'scale' | null;
    value: number | null;
    viewId: string;
    placement: { x: number; y: number; scale: number };
  }>({ awaitingPointerMove: false, awaitingScroll: false, releasedAt: 0, control: null, value: null, viewId: '', placement: DEFAULT_SCENE_3D_PLACEMENT });
  const latestPlacementRef = useRef({ viewId: '', placement: DEFAULT_SCENE_3D_PLACEMENT });

  useEffect(() => setHydrated(true), []);

  // Avvisa si localStorage quedó sin cuota al guardar base64 de las fotos.
  useEffect(() => {
    const onQuotaError = () => {
      setStorageBlocked(true);
      notify({ type: 'error', title: 'Almacenamiento lleno', message: 'No se guardaron los cambios. Reduce el tamaño de las imágenes e inténtalo de nuevo.' });
    };
    window.addEventListener('editor:storage-quota-error', onQuotaError);
    return () => window.removeEventListener('editor:storage-quota-error', onQuotaError);
  }, []);

  // Carga inicial: una sola vez, cuando el producto ya está disponible.
  useEffect(() => {
    if (!hydrated || !product || masterArea) return;
    const viewId = product.masterPrintArea?.viewId ?? product.views[0]?.id ?? '';
    setMasterViewId(viewId);
    setSceneViewId(viewId);
    setMasterArea(resolveMasterPrintArea(product, viewId));
    setItems(product.reviewGallery ?? []);
    setSceneBackgrounds(product.views.reduce<Record<string, string>>((backgrounds, view) => {
      if (view.sceneBackgroundUrl) backgrounds[view.id] = view.sceneBackgroundUrl;
      return backgrounds;
    }, {}));
    setScenePlacements(product.views.reduce<Record<string, { x: number; y: number; scale: number }>>((placements, view) => {
      if (view.scene3DPlacement) placements[view.id] = view.scene3DPlacement;
      return placements;
    }, {}));
    setSceneForegrounds(product.views.reduce<Record<string, string>>((foregrounds, view) => {
      if (view.sceneForegroundUrl) foregrounds[view.id] = view.sceneForegroundUrl;
      return foregrounds;
    }, {}));
    setSceneForegroundPlacements(product.views.reduce<Record<string, { x: number; y: number; scale: number }>>((placements, view) => {
      if (view.sceneForegroundPlacement) placements[view.id] = view.sceneForegroundPlacement;
      return placements;
    }, {}));
    setSceneLightings(product.views.reduce<Record<string, typeof DEFAULT_SCENE_LIGHTING>>((lightings, view) => {
      if (view.sceneLighting) lightings[view.id] = { ...DEFAULT_SCENE_LIGHTING, ...view.sceneLighting };
      return lightings;
    }, {}));
    setSceneCameraOffsets(product.views.reduce<Record<string, number>>((offsets, view) => {
      if (Number.isFinite(view.sceneCameraOffset)) offsets[view.id] = view.sceneCameraOffset!;
      return offsets;
    }, {}));
  }, [hydrated, product, masterArea]);

  const activeMasterView = useMemo(
    () => product?.views.find((view) => view.id === masterViewId) ?? product?.views[0],
    [product, masterViewId],
  );

  const activeSceneView = useMemo(
    () => product?.views.find((view) => view.id === sceneViewId) ?? product?.views[0],
    [product, sceneViewId],
  );

  const activeSceneArea = useMemo(
    () => viewPrintAreaToPercent(activeSceneView, product?.canvasWidth, product?.canvasHeight),
    [activeSceneView, product?.canvasWidth, product?.canvasHeight],
  );
  const activeScenePlacement = scenePlacements[sceneViewId] ?? DEFAULT_SCENE_3D_PLACEMENT;
  const activeSceneLighting = sceneLightings[sceneViewId] ?? DEFAULT_SCENE_LIGHTING;
  const activeSceneViewIndex = Math.max(0, product?.views.findIndex((view) => view.id === sceneViewId) ?? 0);
  latestPlacementRef.current = { viewId: sceneViewId, placement: activeScenePlacement };
  useEffect(() => {
    const handlePointerMoveAfterRelease = (event: PointerEvent) => {
      const pending = placementDebugRef.current;
      if (!pending.awaitingPointerMove) return;
      pending.awaitingPointerMove = false;
      const canvas = sceneViewerRef.current?.querySelector('canvas') ?? null;
      const canvasRect = canvas?.getBoundingClientRect();
      const canvasWrapper = canvas?.parentElement;
      console.log('[scene-3d-debug] encuadre:primer-movimiento-tras-soltar', {
        productId,
        releasedControl: pending.control,
        releasedValue: pending.value,
        releasedViewId: pending.viewId,
        releasedPlacement: pending.placement,
        currentViewId: latestPlacementRef.current.viewId,
        currentPlacement: latestPlacementRef.current.placement,
        pointer: { x: event.clientX, y: event.clientY },
        elapsedMs: Math.round(performance.now() - pending.releasedAt),
        pageCanvasCount: document.querySelectorAll('canvas').length,
        viewerCanvasCount: sceneViewerRef.current?.querySelectorAll('canvas').length ?? 0,
        canvas: canvas && canvasRect ? {
          width: canvas.width,
          height: canvas.height,
          displayedWidth: Math.round(canvasRect.width),
          displayedHeight: Math.round(canvasRect.height),
          transform: canvasWrapper ? getComputedStyle(canvasWrapper).transform : null,
        } : null,
      });
    };
    const handleWebGLContextLost = (event: Event) => {
      console.error('[scene-3d-debug] encuadre:contexto-perdido-tras-soltar', {
        productId,
        awaitingPointerMove: placementDebugRef.current.awaitingPointerMove,
        releasedControl: placementDebugRef.current.control,
        releasedValue: placementDebugRef.current.value,
        releasedPlacement: placementDebugRef.current.placement,
        currentPlacement: latestPlacementRef.current.placement,
        canvasCount: document.querySelectorAll('canvas').length,
        canvas: event.target instanceof HTMLCanvasElement ? { width: event.target.width, height: event.target.height } : null,
      });
    };
    const handleScrollAfterRelease = (event: Event) => {
      const pending = placementDebugRef.current;
      if (!pending.awaitingScroll) return;
      pending.awaitingScroll = false;
      const frame = sceneViewerRef.current;
      const frameRect = frame?.getBoundingClientRect();
      const canvas = frame?.querySelector('canvas') ?? null;
      const canvasRect = canvas?.getBoundingClientRect();
      console.log('[scene-3d-debug] encuadre:scroll-tras-soltar', {
        productId,
        scrollTarget: event.target instanceof Element ? `${event.target.tagName.toLowerCase()}${event.target.id ? `#${event.target.id}` : ''}` : 'document',
        scrollPosition: { x: window.scrollX, y: window.scrollY },
        releasedControl: pending.control,
        releasedValue: pending.value,
        releasedPlacement: pending.placement,
        currentPlacement: latestPlacementRef.current.placement,
        frame: frameRect ? { width: Math.round(frameRect.width), height: Math.round(frameRect.height), top: Math.round(frameRect.top), left: Math.round(frameRect.left) } : null,
        canvas: canvas && canvasRect ? { bufferWidth: canvas.width, bufferHeight: canvas.height, displayedWidth: Math.round(canvasRect.width), displayedHeight: Math.round(canvasRect.height) } : null,
        pageCanvasCount: document.querySelectorAll('canvas').length,
      });
    };
    window.addEventListener('pointermove', handlePointerMoveAfterRelease);
    window.addEventListener('webglcontextlost', handleWebGLContextLost, true);
    document.addEventListener('scroll', handleScrollAfterRelease, true);
    return () => {
      window.removeEventListener('pointermove', handlePointerMoveAfterRelease);
      window.removeEventListener('webglcontextlost', handleWebGLContextLost, true);
      document.removeEventListener('scroll', handleScrollAfterRelease, true);
    };
  }, [productId]);
  const updateScenePlacement = (patch: Partial<typeof DEFAULT_SCENE_3D_PLACEMENT>) => {
    setScenePlacements((current) => ({
      ...current,
      [sceneViewId]: { ...DEFAULT_SCENE_3D_PLACEMENT, ...current[sceneViewId], ...patch },
    }));
    setIsDirty(true);
  };
  const commitScenePlacementControl = (key: 'x' | 'y' | 'scale', value: number) => {
    const nextPlacement = { ...DEFAULT_SCENE_3D_PLACEMENT, ...scenePlacements[sceneViewId], [key]: value };
    placementDebugRef.current = {
      awaitingPointerMove: true,
      awaitingScroll: true,
      releasedAt: performance.now(),
      control: key,
      value,
      viewId: sceneViewId,
      placement: nextPlacement,
    };
    console.info('[scene-3d-debug] encuadre:control-confirmado', {
      productId,
      viewId: sceneViewId,
      control: key,
      value,
      placement: nextPlacement,
    });
    updateScenePlacement({ [key]: value });
  };

  const legacyMasterViewId = product?.masterPrintArea?.viewId ?? product?.views[0]?.id ?? '';
  const activeItems = useMemo(
    () => items.filter((item) => item.viewId === sceneViewId || (!item.viewId && sceneViewId === legacyMasterViewId)),
    [items, sceneViewId, legacyMasterViewId],
  );

  // Zona que el editor tiene AHORA para esa vista: si difiere de la guardada,
  // la referencia quedó desactualizada y se ofrece resincronizarla.
  const editorAreaNow = useMemo(
    () => viewPrintAreaToPercent(activeMasterView, product?.canvasWidth, product?.canvasHeight),
    [activeMasterView, product?.canvasWidth, product?.canvasHeight],
  );

  const isMasterDrifted = Boolean(masterArea && !areasAreEqual(masterArea, editorAreaNow));
  const hasUnreviewedAreas = items.some((item) => item.needsAreaReview);

  const handleMasterChange = (area: { x: number; y: number; width: number; height: number; shape?: SafeAreaShape; radius?: number; polygon?: SafeAreaPoint[] }) => {
    setMasterArea(pickableAreaToPercent(area));
    setIsDirty(true);
  };

  const handleResyncMaster = () => {
    setMasterArea(editorAreaNow);
    setIsDirty(true);
  };


  // REQUISITO 2: carga múltiple de fotos secundarias.
  const handleFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).filter((file) => file.type.startsWith('image/'));
    event.currentTarget.value = '';
    if (!files.length) return;

    setIsUploading(true);
    setFeedback(null);
    const added: ReviewGalleryImage[] = [];

    for (const file of files) {
      try {
        const imageUrl = await compressImageFileToDataUrl(file, REVIEW_IMAGE_MAX_DIM, REVIEW_IMAGE_QUALITY);
        added.push({
          id: crypto.randomUUID(),
          title: titleFromFileName(file.name),
          imageUrl,
          viewId: sceneViewId,
          // Cada escena usa la zona de su propia vista como guía inicial y
          // requiere confirmación porque el producto puede cambiar de posición.
          useMasterArea: false,
          customPrintArea: sceneViewId === legacyMasterViewId ? masterArea ?? activeSceneArea : activeSceneArea,
          needsAreaReview: true,
        });
      } catch (error) {
        console.error('❌ [ADMIN][REVIEW GALLERY] No se pudo procesar la imagen:', error);
        setFeedback(`No se pudo procesar "${file.name}".`);
      }
    }

    if (added.length) {
      setItems((current) => [...current, ...added]);
      setIsDirty(true);
    }
    setIsUploading(false);
  };

  const handleSceneBackgroundFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    setIsUploading(true);
    setFeedback(null);
    try {
      const imageUrl = await compressImageFileToDataUrl(file, REVIEW_IMAGE_MAX_DIM, REVIEW_IMAGE_QUALITY);
      setSceneBackgrounds((current) => ({ ...current, [sceneViewId]: imageUrl }));
      setIsDirty(true);
    } catch {
      setFeedback(`No se pudo procesar el fondo para «${activeSceneView?.name ?? 'esta vista'}».`);
    } finally {
      setIsUploading(false);
    }
  };

  const handleSceneForegroundFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    setIsUploading(true);
    setFeedback(null);
    try {
      const imageUrl = await compressImageFileToDataUrl(file, REVIEW_IMAGE_MAX_DIM, REVIEW_IMAGE_QUALITY, true);
      setSceneForegrounds((current) => ({ ...current, [sceneViewId]: imageUrl }));
      setIsDirty(true);
    } catch {
      setFeedback(`No se pudo procesar la capa frontal para «${activeSceneView?.name ?? 'esta vista'}».`);
    } finally {
      setIsUploading(false);
    }
  };

  const updateSceneForegroundPlacement = (patch: Partial<{ x: number; y: number; scale: number }>) => {
    setSceneForegroundPlacements((current) => ({
      ...current,
      [sceneViewId]: {
        x: patch.x ?? current[sceneViewId]?.x ?? 0,
        y: patch.y ?? current[sceneViewId]?.y ?? 0,
        scale: patch.scale ?? current[sceneViewId]?.scale ?? 1,
      },
    }));
    setIsDirty(true);
  };
  const updateSceneLighting = (patch: Partial<typeof DEFAULT_SCENE_LIGHTING>) => {
    setSceneLightings((current) => ({
      ...current,
      [sceneViewId]: { ...DEFAULT_SCENE_LIGHTING, ...current[sceneViewId], ...patch },
    }));
    setIsDirty(true);
  };
  const updateSceneCameraOffset = (value: number) => {
    setSceneCameraOffsets((current) => ({ ...current, [sceneViewId]: value }));
    setIsDirty(true);
  };

  const updateItem = (id: string, patch: Partial<ReviewGalleryImage>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    setIsDirty(true);
  };

  const removeItem = (id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
    setIsDirty(true);
  };

  // Al desactivar el heredado se parte de la propia zona maestra, de modo que
  // el ajuste manual sea un "retoque" y no una caja en blanco.
  const toggleInherit = (item: ReviewGalleryImage, shouldInherit: boolean) => {
    const itemView = product?.views.find((view) => view.id === item.viewId) ?? activeMasterView;
    const viewArea = viewPrintAreaToPercent(itemView, product?.canvasWidth, product?.canvasHeight);
    const itemBaseArea = item.viewId
      ? item.viewId === legacyMasterViewId ? masterArea ?? viewArea : viewArea
      : masterArea ?? editorAreaNow;
    if (shouldInherit) {
      updateItem(item.id, { useMasterArea: true, customPrintArea: null, needsAreaReview: false });
      return;
    }
    updateItem(item.id, { useMasterArea: false, customPrintArea: itemBaseArea, needsAreaReview: true });
  };

  const handleImageRatio = (id: string, width: number, height: number) => {
    if (!width || !height) return;
    setAspectRatios((current) => (current[id] ? current : { ...current, [id]: width / height }));
  };

  // REQUISITO 3: persiste masterPrintArea + reviewGallery en el producto.
  const handleSave = () => {
    if (!product || !masterArea) return;
    if (hasUnreviewedAreas) {
      setFeedback('Ajusta o confirma la zona de impresión de cada foto nueva antes de guardar.');
      notify({ type: 'warning', title: 'Falta revisar una zona', message: 'Confirma el área imprimible de cada foto nueva antes de guardar.' });
      return;
    }
    updateProduct({
      ...product,
      masterPrintArea: { ...masterArea, viewId: masterViewId },
      reviewGallery: items,
      views: product.views.map((view) => ({
        ...view,
        ...(sceneBackgrounds[view.id] ? { sceneBackgroundUrl: sceneBackgrounds[view.id] } : { sceneBackgroundUrl: undefined }),
        ...(scenePlacements[view.id] ? { scene3DPlacement: scenePlacements[view.id] } : { scene3DPlacement: undefined }),
        ...(sceneForegrounds[view.id] ? { sceneForegroundUrl: sceneForegrounds[view.id] } : { sceneForegroundUrl: undefined }),
        ...(sceneForegroundPlacements[view.id] ? { sceneForegroundPlacement: sceneForegroundPlacements[view.id] } : { sceneForegroundPlacement: undefined }),
        ...(sceneLightings[view.id] ? { sceneLighting: sceneLightings[view.id] } : { sceneLighting: undefined }),
        ...(Number.isFinite(sceneCameraOffsets[view.id]) ? { sceneCameraOffset: sceneCameraOffsets[view.id] } : { sceneCameraOffset: undefined }),
      })),
    });
    setIsDirty(false);
    setStorageBlocked(false);
    setFeedback(`Guardado: ${items.length} ${items.length === 1 ? 'foto' : 'fotos'} en la pestaña Revisar.`);
    notify({ type: 'success', title: 'Configuración guardada', message: `${items.length} ${items.length === 1 ? 'foto lifestyle' : 'fotos lifestyle'} guardadas.` });
  };

  // Vista del JSON exacto que se persiste (útil para validar la integración).
  const payload = useMemo(() => ({
    productId,
    masterPrintArea: masterArea ? { ...masterArea, viewId: masterViewId } : null,
    reviewGallery: items.map((item) => ({
      id: item.id,
      title: item.title,
      viewId: item.viewId ?? legacyMasterViewId,
      // El base64 no se muestra completo para no llenar la pantalla.
      imageUrl: item.imageUrl.startsWith('data:') ? `${item.imageUrl.slice(0, 24)}… (base64)` : item.imageUrl,
      useMasterArea: item.useMasterArea,
      ...(item.useMasterArea ? {} : { customPrintArea: item.customPrintArea ?? null }),
      ...(item.needsAreaReview ? { needsAreaReview: true } : {}),
    })),
    sceneBackgrounds: Object.fromEntries(Object.entries(sceneBackgrounds).map(([viewId, imageUrl]) => [
      viewId,
      imageUrl.startsWith('data:') ? `${imageUrl.slice(0, 24)}… (base64)` : imageUrl,
    ])),
    scene3DPlacements: scenePlacements,
    sceneForegrounds: Object.fromEntries(Object.entries(sceneForegrounds).map(([viewId, imageUrl]) => [
      viewId,
      imageUrl.startsWith('data:') ? `${imageUrl.slice(0, 24)}… (base64)` : imageUrl,
    ])),
    sceneForegroundPlacements,
    sceneLightings,
    sceneCameraOffsets,
  }), [productId, masterArea, masterViewId, legacyMasterViewId, items, sceneBackgrounds, scenePlacements, sceneForegrounds, sceneForegroundPlacements, sceneLightings, sceneCameraOffsets]);

  // --- Render ----------------------------------------------------------------

  if (!hydrated) {
    return (
      <div className="mx-auto max-w-[1400px] animate-pulse space-y-4 p-4 lg:p-6">
        <div className="h-12 rounded-xl bg-slate-200" />
        <div className="h-72 rounded-xl bg-slate-200" />
      </div>
    );
  }

  if (!product) {
    return (
      <div className="mx-auto max-w-2xl p-6 text-center">
        <p className="text-sm font-medium text-slate-700">No encontramos el producto «{productId}».</p>
        <Link href="/admin" className="mt-3 inline-flex text-sm font-semibold text-indigo-600">Volver al panel</Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] pb-28">
      {/* Encabezado, igual que el resto de pantallas de administración. */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] items-center gap-3 px-4 py-3 lg:px-6">
          <Link href="/admin/products" className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
            <ArrowLeft className="h-4 w-4" /> Volver al panel
          </Link>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-bold text-slate-900">{product.name}</h1>
            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Pestaña Revisar · Fotos lifestyle</p>
          </div>
          {isDirty && <span className="hidden rounded-full bg-amber-100 px-3 py-1 text-[11px] font-semibold text-amber-700 sm:inline">Cambios sin guardar</span>}
          <button
            type="button"
            onClick={handleSave}
            disabled={storageBlocked || hasUnreviewedAreas}
            title={hasUnreviewedAreas ? 'Revisa la zona de impresión de las fotos nuevas antes de guardar' : undefined}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            <Check className="h-4 w-4" /> {isDirty ? 'Guardar cambios' : 'Guardar'}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-6 px-4 py-6 lg:px-6">
        {storageBlocked && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4">
            <h2 className="text-sm font-semibold text-red-800">No se pudo guardar en este navegador</h2>
            <p className="mt-1 text-xs leading-relaxed text-red-700">
              El almacenamiento local se llenó (las fotos pesan demasiado en base64). Elimina alguna foto o usa
              imágenes de menor resolución y vuelve a intentar el guardado.
            </p>
          </div>
        )}
        {feedback && !storageBlocked && (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-700">{feedback}</p>
        )}

        {/* ── 1 · Zona Segura Maestra de referencia ─────────────────────────── */}
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-800">1 · Zona Segura Maestra de referencia</h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">
                La zona del editor principal convertida a porcentajes relativos a la imagen base
                (<code className="font-mono text-[11px]">xPercent / yPercent / widthPercent / heightPercent</code>).
                Las fotos que heredan la posición se leen siempre de aquí.
              </p>
            </div>
            <label className="text-xs font-semibold text-slate-500">
              Vista de referencia y escenas
              <select
                value={masterViewId}
                onChange={(event) => {
                  const nextViewId = event.target.value;
                  setMasterViewId(nextViewId);
                  if (!product.masterPrintArea) {
                    setMasterArea(viewPrintAreaToPercent(product.views.find((view) => view.id === nextViewId), product.canvasWidth, product.canvasHeight));
                    setIsDirty(true);
                  }
                }}
                className="mt-1 block h-9 min-w-[180px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 focus:border-indigo-400 focus:outline-none"
              >
                {product.views.map((view) => <option key={view.id} value={view.id}>{view.name ?? view.label ?? view.id}</option>)}
              </select>
            </label>
          </div>


          {masterArea && (
            <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
              <MockupAreaPicker
                mockupUrl={activeMasterView?.mockupUrl ?? product.views[0]?.mockupUrl}
                initialPrintArea={percentToPickableArea(masterArea)}
                onChange={handleMasterChange}
                fallbackLabel="Este producto no tiene mockup; ajusta la zona con los campos numéricos."
              />

              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {([
                    ['xPercent', 'X (%)'],
                    ['yPercent', 'Y (%)'],
                    ['widthPercent', 'Ancho (%)'],
                    ['heightPercent', 'Alto (%)'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="text-xs font-semibold text-slate-500">
                      {label}
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={masterArea[key]}
                        onChange={(event) => handleMasterChange({
                          x: key === 'xPercent' ? Number(event.target.value) : masterArea.xPercent,
                          y: key === 'yPercent' ? Number(event.target.value) : masterArea.yPercent,
                          width: key === 'widthPercent' ? Number(event.target.value) : masterArea.widthPercent,
                          height: key === 'heightPercent' ? Number(event.target.value) : masterArea.heightPercent,
                          // Escribir una coordenada nunca debe borrar la forma.
                          shape: masterArea.shape,
                          radius: masterArea.radius,
                          polygon: masterArea.polygon,
                        })}
                        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs text-slate-800 focus:border-indigo-400 focus:outline-none"
                      />
                    </label>
                  ))}
                </div>

                {isMasterDrifted && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                    <p className="text-xs font-semibold text-amber-800">La zona cambió en el editor principal</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-amber-700">
                      El editor ahora usa X {editorAreaNow.xPercent}% · Y {editorAreaNow.yPercent}% ·
                      {' '}{editorAreaNow.widthPercent}% × {editorAreaNow.heightPercent}% para «{activeMasterView?.name ?? activeMasterView?.id}».
                      Actualiza la referencia si quieres que todas las fotos heredadas la sigan.
                    </p>
                    <button type="button" onClick={handleResyncMaster} className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100">
                      Sincronizar con la zona del editor
                    </button>
                  </div>
                )}
                <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-500">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <p>
                    La referencia queda congelada al primer guardado para que las fotos ya revisadas no se muevan
                    si alguien edita la zona del editor después. Usa «Sincronizar» solo cuando quieras propagar el cambio.
                  </p>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* ── 2 · Fotos lifestyle / ángulos adicionales ─────────────────────── */}
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-800">2 · Fotos lifestyle y ángulos adicionales</h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">
                Estas escenas pertenecen a «{activeSceneView?.name ?? activeSceneView?.label ?? activeSceneView?.id}».
                Sube fotos de esa vista; cada una conserva su propia zona y no modifica las escenas de las demás vistas.
              </p>
            </div>
            <label className="text-xs font-semibold text-slate-500">
              Vista a configurar
              <select
                value={sceneViewId}
                onChange={(event) => setSceneViewId(event.target.value)}
                className="mt-1 block h-9 min-w-[160px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 focus:border-indigo-400 focus:outline-none"
              >
                {product.views.map((view) => <option key={view.id} value={view.id}>{view.name ?? view.label ?? view.id}</option>)}
              </select>
            </label>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-semibold text-slate-600">
              {activeItems.length} {activeItems.length === 1 ? 'escena' : 'escenas'} en esta vista
            </span>
          </div>

          <div className="mt-4 rounded-xl border border-indigo-100 bg-indigo-50/50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="max-w-2xl">
                <h3 className="text-xs font-semibold text-slate-800">Fondo ambiental para el modelo 3D</h3>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                  Este fondo se usa detrás del modelo cuando el cliente elige 3D. Sube una imagen del ambiente sin el producto;
                  las fotos con el producto impreso se configuran arriba para la opción 2D.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input ref={sceneBackgroundInputRef} type="file" accept="image/*" className="sr-only" onChange={handleSceneBackgroundFile} />
                <button
                  type="button"
                  onClick={() => sceneBackgroundInputRef.current?.click()}
                  disabled={isUploading}
                  className="rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:cursor-wait disabled:opacity-60"
                >
                  {sceneBackgrounds[sceneViewId] ? 'Cambiar fondo 3D' : 'Agregar fondo 3D'}
                </button>
                {sceneBackgrounds[sceneViewId] && (
                  <button
                    type="button"
                    onClick={() => {
                      setSceneBackgrounds((current) => {
                        const next = { ...current };
                        delete next[sceneViewId];
                        return next;
                      });
                      setIsDirty(true);
                    }}
                    aria-label="Quitar fondo 3D de esta vista"
                    title="Quitar fondo 3D de esta vista"
                    className="rounded-lg border border-slate-200 bg-white p-2 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
            <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(250px,0.65fr)]">
              <div ref={sceneViewerRef} className="h-[300px] overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                {product.model3dUrl ? (
                  <Product3DViewer
                    product={product}
                    componentColors={{}}
                    enabledMeshNames={[]}
                    showSafeAreaGuide
                    safeArea={{ left: 0, top: 0, width: 800, height: 800, viewIndex: activeSceneViewIndex, viewCount: Math.max(1, product.views.length), canvasWidth: 800, canvasHeight: 800 }}
                    activeViewIndex={activeSceneViewIndex}
                    activeViewName={activeSceneView?.name || activeSceneView?.label}
                    sceneBackgroundUrl={sceneBackgrounds[sceneViewId]}
                    scene3DPlacement={activeScenePlacement}
                    sceneForegroundUrl={sceneForegrounds[sceneViewId]}
                    sceneForegroundPlacement={sceneForegroundPlacements[sceneViewId] ?? { x: 0, y: 0, scale: 1 }}
                    sceneLighting={activeSceneLighting}
                    sceneCameraOffset={sceneCameraOffsets[sceneViewId] ?? 0}
                    staticView
                  />
                ) : (
                  <div className="grid h-full place-items-center px-6 text-center text-xs text-slate-500">
                    Este producto todavía no tiene un modelo 3D asignado. Configura su archivo GLB para ajustar su posición en la escena.
                  </div>
                )}
              </div>
              <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
                <div>
                  <h4 className="text-xs font-semibold text-slate-800">Ajustar modelo en la escena</h4>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500">Mueve el modelo respecto al fondo y ajusta su tamaño. Se guarda por separado para cada vista.</p>
                </div>
                {([
                  ['x', 'Horizontal', -40, 40, 1, '%'],
                  ['y', 'Vertical', -40, 40, 1, '%'],
                  ['scale', 'Tamaño', 0.5, 1.8, 0.05, '×'],
                ] as const).map(([key, label, min, max, step, suffix]) => (
                  <label key={key} className="block text-[11px] font-semibold text-slate-600">
                    <span className="mb-1 flex items-center justify-between">
                      {label}<span className="font-mono text-slate-500">{key === 'scale' ? activeScenePlacement.scale.toFixed(2) : activeScenePlacement[key]}{suffix}</span>
                    </span>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={activeScenePlacement[key]}
                      onChange={(event) => updateScenePlacement({ [key]: Number(event.target.value) })}
                      onPointerUp={(event) => commitScenePlacementControl(key, event.currentTarget.valueAsNumber)}
                      onKeyUp={(event) => commitScenePlacementControl(key, event.currentTarget.valueAsNumber)}
                      className="w-full accent-indigo-600"
                      aria-label={`${label} del modelo 3D`}
                    />
                  </label>
                ))}
                <div className="border-t border-slate-100 pt-4">
                  <h4 className="text-xs font-semibold text-slate-800">Integrar luz y sombra</h4>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500">Ajusta la luz del modelo para acercarla a la iluminación del fondo. Los cambios se guardan por vista.</p>
                  <label className="mt-3 block text-[11px] font-semibold text-slate-600">
                    <span className="mb-1 flex items-center justify-between">Ángulo de cámara para perspectiva<span className="font-mono text-slate-500">{(sceneCameraOffsets[sceneViewId] ?? 0).toFixed(0)}°</span></span>
                    <input type="range" min={-30} max={30} step={1} value={sceneCameraOffsets[sceneViewId] ?? 0} onChange={(event) => updateSceneCameraOffset(Number(event.target.value))} className="w-full accent-indigo-600" aria-label="Ángulo de cámara para perspectiva" />
                  </label>
                  {([
                    ['ambient', 'Luz ambiental', 0, 2, 0.05],
                    ['key', 'Luz principal', 0, 3, 0.05],
                    ['fill', 'Luz de relleno', 0, 2, 0.05],
                    ['shadow', 'Intensidad de sombra', 0, 0.5, 0.01],
                    ['softness', 'Suavidad de sombra', 1, 12, 0.5],
                    ['azimuth', 'Dirección horizontal', -180, 180, 1],
                    ['height', 'Altura de la luz', 1, 10, 0.25],
                  ] as const).map(([key, label, min, max, step]) => (
                    <label key={key} className="mt-3 block text-[11px] font-semibold text-slate-600">
                      <span className="mb-1 flex items-center justify-between">{label}<span className="font-mono text-slate-500">{activeSceneLighting[key].toFixed(key === 'softness' || key === 'height' ? 1 : 2)}</span></span>
                      <input type="range" min={min} max={max} step={step} value={activeSceneLighting[key]} onChange={(event) => updateSceneLighting({ [key]: Number(event.target.value) })} className="w-full accent-amber-500" aria-label={label} />
                    </label>
                  ))}
                  <button type="button" onClick={() => updateSceneLighting(DEFAULT_SCENE_LIGHTING)} className="mt-3 rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Restablecer iluminación</button>
                </div>
                <button type="button" onClick={() => updateScenePlacement(DEFAULT_SCENE_3D_PLACEMENT)} className="rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Restablecer posición y tamaño</button>
                <div className="border-t border-slate-100 pt-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-semibold text-slate-800">Capa frontal fija</h4>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">Sube un PNG/WebP transparente (por ejemplo, dedos). Quedará delante del modelo y no girará con él.</p>
                    </div>
                    <input ref={sceneForegroundInputRef} type="file" accept="image/png,image/webp" className="sr-only" onChange={handleSceneForegroundFile} />
                    <button type="button" onClick={() => sceneForegroundInputRef.current?.click()} disabled={isUploading} className="shrink-0 rounded-lg border border-sky-200 bg-white px-2.5 py-2 text-[11px] font-semibold text-sky-700 hover:bg-sky-50 disabled:opacity-50">
                      {sceneForegrounds[sceneViewId] ? 'Cambiar capa' : 'Subir PNG'}
                    </button>
                  </div>
                  {sceneForegrounds[sceneViewId] && <div className="mt-3 flex items-center gap-3">
                    <img src={sceneForegrounds[sceneViewId]} alt="Capa frontal transparente" className="h-16 w-24 rounded-lg border border-slate-200 bg-[linear-gradient(45deg,#e2e8f0_25%,transparent_25%,transparent_75%,#e2e8f0_75%),linear-gradient(45deg,#e2e8f0_25%,white_25%,white_75%,#e2e8f0_75%)] [background-position:0_0,8px_8px] [background-size:16px_16px] object-contain" />
                    <button type="button" onClick={() => { setSceneForegrounds((current) => { const next = { ...current }; delete next[sceneViewId]; return next; }); setIsDirty(true); }} className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50">Quitar</button>
                  </div>}
                  {sceneForegrounds[sceneViewId] && <div className="mt-3 space-y-3">
                    {([
                      ['x', 'Horizontal', -40, 40, 1, '%'],
                      ['y', 'Vertical', -40, 40, 1, '%'],
                      ['scale', 'Tamaño', 0.5, 1.8, 0.05, '×'],
                    ] as const).map(([key, label, min, max, step, suffix]) => {
                      const placement = sceneForegroundPlacements[sceneViewId] ?? DEFAULT_SCENE_3D_PLACEMENT;
                      return <label key={key} className="block text-[11px] font-semibold text-slate-600">
                        <span className="mb-1 flex items-center justify-between">Capa · {label}<span className="font-mono text-slate-500">{key === 'scale' ? placement[key].toFixed(2) : placement[key]}{suffix}</span></span>
                        <input type="range" min={min} max={max} step={step} value={placement[key]} onChange={(event) => updateSceneForegroundPlacement({ [key]: Number(event.target.value) })} className="w-full accent-sky-600" aria-label={`${label} de la capa frontal`} />
                      </label>;
                    })}
                    <button type="button" onClick={() => updateSceneForegroundPlacement(DEFAULT_SCENE_3D_PLACEMENT)} className="rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Restablecer capa</button>
                  </div>}
                </div>
              </div>
            </div>
          </div>

          <input ref={fileInputRef} type="file" accept="image/*" multiple className="sr-only" onChange={handleFiles} />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
            className="mt-4 flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center transition-colors hover:border-indigo-400 hover:bg-indigo-50/40 disabled:cursor-wait"
          >
            <Upload className={`h-6 w-6 ${isUploading ? 'animate-spin text-indigo-500' : 'text-slate-400'}`} />
            <span className="text-sm font-semibold text-slate-700">{isUploading ? 'Procesando imágenes…' : 'Arrastra o selecciona fotos (varias a la vez)'}</span>
            <span className="text-[11px] text-slate-400">JPG o PNG · se optimizan automáticamente para el navegador</span>
          </button>

          {hasUnreviewedAreas && (
            <p role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
              Hay {items.filter((item) => item.needsAreaReview).length} foto(s) cuya zona de impresión aún debes ajustar o confirmar. Elige «Heredar posición» solo si el producto aparece en el mismo lugar que en la referencia.
            </p>
          )}

          {activeItems.length > 0 && (
            <ul className="mt-5 grid gap-5 xl:grid-cols-2">
              {activeItems.map((item) => {
                const itemView = product.views.find((view) => view.id === item.viewId) ?? activeSceneView;
                const viewArea = viewPrintAreaToPercent(itemView, product.canvasWidth, product.canvasHeight);
                const itemBaseArea = item.viewId
                  ? item.viewId === legacyMasterViewId ? masterArea ?? viewArea : viewArea
                  : masterArea ?? editorAreaNow;
                const effectiveArea = resolveReviewImagePrintArea(item, itemBaseArea);
                return (
                  <li key={item.id} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Images className="h-4 w-4 shrink-0 text-slate-400" />
                      <input
                        value={item.title}
                        onChange={(event) => updateItem(item.id, { title: event.target.value })}
                        placeholder="Título de la foto (p. ej. Modelo Frente)"
                        className="h-9 min-w-[180px] flex-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 focus:border-indigo-400 focus:outline-none"
                      />
                      {item.needsAreaReview && (
                        <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-semibold text-amber-800">Revisión pendiente</span>
                      )}
                      <button type="button" onClick={() => removeItem(item.id)} aria-label={`Eliminar ${item.title}`} className="rounded-lg border border-slate-200 p-2 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="mt-3 grid gap-4 lg:grid-cols-2">
                      <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={item.imageUrl}
                          alt={item.title}
                          onLoad={(event) => handleImageRatio(item.id, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
                          className="h-full max-h-[320px] w-full object-contain"
                        />
                      </div>

                      <MockupAreaPicker
                        mockupUrl={item.imageUrl}
                        initialPrintArea={percentToPickableArea(effectiveArea)}
                        onChange={(area) => updateItem(item.id, { customPrintArea: pickableAreaToPercent(area), needsAreaReview: false })}
                        readOnly={item.useMasterArea}
                        aspectRatio={aspectRatios[item.id]}
                        fallbackLabel="La foto no se pudo cargar."
                      />
                    </div>

                    {/* Switch de heredado por foto (REQUISITO 2). */}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
                        <input
                          type="checkbox"
                          checked={item.useMasterArea}
                          onChange={(event) => toggleInherit(item, event.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        Heredar posición de referencia (solo si coincide)
                      </label>
                      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${item.useMasterArea ? 'bg-emerald-100 text-emerald-700' : 'bg-sky-100 text-sky-700'}`}>
                        {item.useMasterArea ? <Link2 className="h-3 w-3" /> : <Link2Off className="h-3 w-3" />}
                        {item.useMasterArea ? 'Usa la referencia maestra' : 'Ajuste manual de esta foto'}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* ── 3 · Configuración JSON resultante ─────────────────────────────── */}
        <details className="group rounded-xl border border-slate-200 bg-white p-4 shadow-sm lg:p-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-800">3 · Configuración JSON guardada</h2>
              <p className="mt-1 text-xs text-slate-500">Estructura exactamente persistente en `product.reviewGallery` + `product.masterPrintArea`.</p>
            </div>
            <span className="shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-[11px] font-semibold text-slate-600 group-open:hidden">Ver JSON</span>
          </summary>
          <pre className="mt-4 max-h-[420px] overflow-auto rounded-lg bg-slate-900 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      </main>

      {/* Barra fija inferior: atajo de guardado, mismo patrón que el editor. */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6">
          <p className="text-xs text-slate-500">
            {isDirty
              ? hasUnreviewedAreas
                ? 'Ajusta o confirma la zona de las fotos nuevas para habilitar el guardado.'
                : 'Tienes cambios sin guardar en la pestaña Revisar.'
              : 'Todo guardado. La configuración ya vive en el producto (masterPrintArea + reviewGallery).'}
          </p>
          <div className="flex items-center gap-2">
            <Link href={`/editor/${product.id}`} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
              Ver en el editor
            </Link>
            <button
              type="button"
              onClick={handleSave}
              disabled={storageBlocked || hasUnreviewedAreas}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              <Save className="h-4 w-4" /> Guardar configuración
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}


