'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import type { FabricCanvasLike, PrintAreaBounds, PrintViewSnapshot } from '@/components/editor/Product3DViewer';
import type { Product } from '@/src/store/useProductStore';
import type { Draft3DViewPose } from '@/src/utils/designDraftStorage';
import { getProductDesignTemplate } from '@/src/utils/templateStorage';

const Product3DViewer = dynamic(() => import('@/components/editor/Product3DViewer'), { ssr: false });
const CANVAS_SIZE = 800;

function makeSnapshots(product: Product, objectsByView: Record<string, any[]>): PrintViewSnapshot[] {
  return product.views.map((view, index) => {
    const area = view.printArea;
    const scale = view.printAreaUnit === 'percent' ? CANVAS_SIZE / 100 : 1;
    const area3D = view.printArea3D;
    return {
      viewId: view.id,
      viewName: view.name,
      viewIndex: index,
      viewCount: product.views.length,
      area: {
        left: Number(area.x ?? area.left ?? 0) * scale,
        top: Number(area.y ?? area.top ?? 0) * scale,
        width: Number(area.width) * scale,
        height: Number(area.height) * scale,
        canvasWidth: CANVAS_SIZE,
        canvasHeight: CANVAS_SIZE,
        shape: area.shape,
        radius: area.radius,
        polygon: area.polygon?.map((point) => ({ x: point.x * scale, y: point.y * scale })),
        viewId: view.id,
        viewName: view.name,
        viewIndex: index,
        viewCount: product.views.length,
      },
      projectionArea: area3D ? {
        left: Number(area3D.x ?? area3D.left ?? 0),
        top: Number(area3D.y ?? area3D.top ?? 0),
        width: Number(area3D.width),
        height: Number(area3D.height),
        shape: area3D.shape,
        radius: area3D.radius,
        polygon: area3D.nodes ?? area3D.polygon,
      } : undefined,
      objects: objectsByView[view.id] ?? [],
    };
  });
}

export default function ProductCatalog3DPreview({ product, componentColors, enabledMeshNames, selectedColor }: {
  product: Product;
  componentColors: Record<string, string>;
  enabledMeshNames: string[];
  selectedColor?: string;
}) {
  const previewRef = useRef<HTMLDivElement>(null);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const [coverAspect, setCoverAspect] = useState<number | null>(null);
  const [preview, setPreview] = useState<{ canvas: FabricCanvasLike; snapshots: PrintViewSnapshot[]; pose?: Draft3DViewPose } | null>(null);
  const view = product.views[0];
  // Usa el encuadre capturado junto con la portada publicada. Cambiar el color
  // solo modifica el material y mantiene la escala/posición de esa composición.
  // Prioriza la composición guardada con la portada. Productos con portadas
  // anteriores a esos metadatos conservan el encuadre de escena ya configurado.
  const colorPreviewPlacement = product.catalogCoverModelPlacement ?? product.catalogModelPlacement ?? { x: 0, y: 0, scale: 1 };
  const colorPreviewForegroundPlacement = product.catalogCoverForegroundPlacement ?? product.catalogForegroundPlacement;
  const colorPreviewViewPose = product.catalogCoverViewPose ?? preview?.pose;
  const colorPreviewSceneUrl = product.catalogCoverSceneUrl ?? product.catalogSceneUrl ?? view?.sceneBackgroundUrl;
  const colorPreviewForegroundUrl = product.catalogCoverForegroundUrl ?? product.catalogForegroundUrl;
  useEffect(() => {
    const container = previewRef.current;
    if (!container) return;
    const measure = () => setFrameSize({ width: container.clientWidth, height: container.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!product.catalogCoverUrl) { setCoverAspect(null); return; }
    const image = new Image();
    image.onload = () => {
      const aspect = image.naturalWidth / Math.max(1, image.naturalHeight);
      setCoverAspect(Number.isFinite(aspect) && aspect > 0 ? aspect : null);
    };
    image.src = product.catalogCoverUrl;
    return () => { image.onload = null; };
  }, [product.catalogCoverUrl]);
  const frameReady = Number.isFinite(frameSize.width) && Number.isFinite(frameSize.height) && frameSize.width > 0 && frameSize.height > 0;
  const safeFrameWidth = frameReady ? frameSize.width : 1;
  const safeFrameHeight = frameReady ? frameSize.height : 1;
  const measuredCardAspect = safeFrameWidth / safeFrameHeight;
  const cardAspect = Number.isFinite(measuredCardAspect) && measuredCardAspect > 0 ? measuredCardAspect : 1.08;
  const viewerAspect = Number.isFinite(coverAspect) && (coverAspect ?? 0) > 0 ? coverAspect! : cardAspect;
  const viewerWidth = Math.max(safeFrameWidth, safeFrameHeight * viewerAspect);
  const viewerHeight = Math.max(safeFrameHeight, safeFrameWidth / viewerAspect);
  useEffect(() => {
    const frame = previewRef.current;
    if (!frame) return;
    const frameRequest = window.requestAnimationFrame(() => {
      const rect = frame.getBoundingClientRect();
      console.log('[catalog-color-preview] visor montado/actualizado', {
        productId: product.id,
        selectedColor,
        model3dUrl: product.model3dUrl,
        enabledMeshNames,
        componentColors,
        catalogModelPlacement: colorPreviewPlacement,
        coverViewPose: colorPreviewViewPose,
        foregroundPlacement: colorPreviewForegroundPlacement ?? { x: 0, y: 0, scale: 1 },
        frame: { width: Math.round(rect.width), height: Math.round(rect.height) },
        sceneBackgroundUrl: colorPreviewSceneUrl,
        sceneForegroundUrl: colorPreviewForegroundUrl,
        sceneBackgroundFit: 'contain',
        coverAspect: viewerAspect,
        viewerSize: { width: Math.round(viewerWidth), height: Math.round(viewerHeight) },
      });
    });
    return () => window.cancelAnimationFrame(frameRequest);
  }, [colorPreviewPlacement.scale, colorPreviewViewPose, componentColors, enabledMeshNames, product, selectedColor, viewerAspect, viewerHeight, viewerWidth]);
  useEffect(() => {
    let cancelled = false;
    let canvas: any;
    const load = async () => {
      try {
        const firstViewId = product.views[0]?.id;
        const hasTemplate = Boolean(firstViewId && product.designTemplate?.viewIds.includes(firstViewId));
        const template = hasTemplate ? await getProductDesignTemplate(product.id) : null;
        const objectsByView = Object.fromEntries(product.views.map((view) => {
          try {
            const serialized = template?.views[view.id];
            const parsed = serialized ? JSON.parse(serialized) : [];
            return [view.id, Array.isArray(parsed) ? parsed : []];
          } catch { return [view.id, []]; }
        }));
        const fabricModule = await import('fabric');
        if (cancelled) return;
        const fabric: any = (fabricModule as any).fabric || fabricModule;
        canvas = new fabric.StaticCanvas(document.createElement('canvas'), {
          width: CANVAS_SIZE, height: CANVAS_SIZE, backgroundColor: 'transparent', renderOnAddRemove: false,
        });
        await new Promise<void>((resolve) => canvas.loadFromJSON({ version: '5.3.0', objects: objectsByView[firstViewId ?? ''] ?? [] }, resolve));
        if (cancelled) { canvas.dispose(); return; }
        canvas.renderAll();
        setPreview({
          canvas: canvas as FabricCanvasLike,
          snapshots: makeSnapshots(product, objectsByView),
          pose: firstViewId ? template?.modelPoses?.[firstViewId] : undefined,
        });
      } catch (error) {
        console.warn('[catalog] No se pudo cargar el diseño base para la tarjeta 3D.', { productId: product.id, error });
      }
    };
    void load();
    return () => { cancelled = true; canvas?.dispose?.(); };
  }, [product]);

  const printArea = view?.printArea;
  const scale = view?.printAreaUnit === 'percent' ? CANVAS_SIZE / 100 : 1;
  const safeArea: PrintAreaBounds = {
    left: Number(printArea?.x ?? printArea?.left ?? 0) * scale,
    top: Number(printArea?.y ?? printArea?.top ?? 0) * scale,
    width: Number(printArea?.width ?? 100) * scale,
    height: Number(printArea?.height ?? 100) * scale,
    canvasWidth: CANVAS_SIZE,
    canvasHeight: CANVAS_SIZE,
    shape: printArea?.shape,
    radius: printArea?.radius,
    polygon: printArea?.polygon?.map((point) => ({ x: point.x * scale, y: point.y * scale })),
    viewId: view?.id,
    viewName: view?.name,
    viewIndex: 0,
    viewCount: product.views.length,
  };

  return <div ref={previewRef} className="absolute inset-0 overflow-hidden"><div className="absolute inset-0 transition-transform duration-700 group-hover:scale-[1.035]">{frameReady && <div className="absolute left-1/2 top-1/2" style={{ width: viewerWidth, height: viewerHeight, transform: 'translate(-50%, -50%)' }}><Product3DViewer
    product={product}
    componentColors={componentColors}
    enabledMeshNames={enabledMeshNames}
    showSafeAreaGuide
    safeArea={safeArea}
    designCanvas={preview?.canvas}
    designViewSnapshots={preview?.snapshots}
    viewPose={colorPreviewViewPose}
    activeViewIndex={0}
    activeViewName={view?.name}
    sceneBackgroundUrl={colorPreviewSceneUrl}
    // Reutiliza el mismo encuadre de la portada compuesta para que el modelo
    // conserve su tamaño cuando se cambia el color en la tarjeta.
    scene3DPlacement={colorPreviewPlacement}
    sceneForegroundUrl={colorPreviewForegroundUrl}
    sceneForegroundPlacement={colorPreviewForegroundPlacement}
    sceneLighting={product.catalogSceneLighting}
    sceneCameraOffset={product.catalogSceneCameraOffset}
    sceneModelRotation={product.catalogSceneModelRotation}
    // La portada usa object-cover en la tarjeta. Reproducimos su proporción y
    // recorte en el visor vivo para que cambiar el color no altere el tamaño.
    sceneBackgroundFit="contain"
    staticView
    compact
    safeAreaGuideColor="rgba(255,255,255,0.08)"
    allowPreviewZoom={false}
    loadingPlaceholderColor="#D8C3AD"
    hideLoadingMessage
  /></div>}</div></div>;
}
