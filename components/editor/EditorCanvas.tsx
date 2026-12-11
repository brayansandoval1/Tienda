'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, X, Trash2, Loader2 } from 'lucide-react';
import type { TextOptions } from '../../types/product';
import type { ColorVariant, CustomizablePart, Product, ProductOptionValue, ProductView } from '@/src/store/useProductStore';
import { isLikelyPrintSurfaceMesh } from '@/src/config/products';
import type { ExportedDesignFiles, SaveDesignResult, SavedDesignPayload } from '@/src/types/editorDesign';
import type { PriceCalculation } from '@/src/types/pricing';
import { useCanvasUsage } from '@/components/editor/useCanvasUsage';
import { saveTemplateToStorage, updateTemplateInStorage, listSavedTemplates, getCategoryIcon } from '@/src/utils/templateStorage';
import { clearDraft, getDraft, saveDraft, type DesignDraft, type Draft3DViewPose } from '@/src/utils/designDraftStorage';
import { getProductDesignTemplate } from '@/src/utils/templateStorage';
import { useCartStore } from '@/src/store/useCartStore';
import { loadGoogleFonts } from '@/lib/googleFonts';
import { libraryFontWeights } from '@/lib/googleFontLibrary';
import { TYPOGRAPHY_PRESETS, presetFontRequests } from '@/components/editor/typographyPresets';
import { restackGroup } from '@/components/editor/groupStacking';
import { sanitizeSvgMarkup } from '@/src/utils/sanitizeSvg';
import { createStoredZip } from '@/src/utils/zipStore';
import {
  decodeDesignBackground,
  designBackgroundToCss,
  encodeDesignBackground,
  gradientPresetToBackground,
  GRADIENT_BACKGROUND_PRESETS,
  GRADIENT_DIRECTIONS,
  makeLinearBackground,
  SOLID_BACKGROUND_SWATCHES,
  type DesignBackground,
} from '@/components/editor/designBackground';


type PrintArea = ProductView['printArea'];
const ADMIN_BASE_SIZE = 800;
const PANORAMIC_PRINT_ASPECT = 2598 / 472;
const DEFAULT_PANORAMIC_PRINT_AREA: PrintArea = {
  x: 0,
  y: (100 - 100 / PANORAMIC_PRINT_ASPECT) / 2,
  width: 100,
  height: 100 / PANORAMIC_PRINT_ASPECT,
};

const resolveImageUrl = (url: string) => {
  if (!url) return '';
  const trimmedUrl = url.trim();
  if (!trimmedUrl) return '';
  if (trimmedUrl.startsWith('http') || trimmedUrl.startsWith('/') || trimmedUrl.startsWith('data:')) {
    return trimmedUrl;
  }
  return `data:image/png;base64,${trimmedUrl}`;
};

const getInitialSelectedOptions = (_product: Product): Record<string, ProductOptionValue> => ({});

interface EditorCanvasProps {
  product: Product;
  componentColors?: Record<string, string>;
  enabledComponentMeshes?: string[];
  workflowStep?: 'design' | 'options' | 'review';
  isPanoramaActive?: boolean;
  isUnrestrictedDesign?: boolean;
}

export default function EditorCanvas({ product: initialProduct, componentColors = {}, enabledComponentMeshes = [], workflowStep = 'design', isPanoramaActive = false, isUnrestrictedDesign = false }: EditorCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Contenedor del lienzo central: se usa para dimensionar el canvas y aplicar
  // "zoom to fit" de forma proporcional al área disponible del editor.
  const canvasAreaRef = useRef<HTMLDivElement>(null);
  const fabricCanvasRef = useRef<any>(null);
  const designClipboardRef = useRef<any[]>([]);
  const componentColorsRef = useRef(componentColors);
  componentColorsRef.current = componentColors;
  const enabledComponentMeshesRef = useRef(enabledComponentMeshes);
  enabledComponentMeshesRef.current = enabledComponentMeshes;
  const previewRefreshFrameRef = useRef<number>(0);
  // Fabric deja de editar IText cuando el usuario enfoca un control del toolbar.
  // Conservamos el último rango seleccionado para que fuente/tamaño se apliquen
  // a esos caracteres aunque el evento del toolbar llegue después del blur.
  const textSelectionRef = useRef<{ target: any; start: number; end: number } | null>(null);
  const quickTextSelectionActiveRef = useRef(false);
  const [usageCanvas, setUsageCanvas] = useState<any>(null);
  const safeZoneRef = useRef<any>(null);
  // Vector gemelo de la guía punteada que recibe el color de la barra
  // "Fondo" (`set('fill', ...)`). Existe aparte de la guía porque ésta se
  // desvanece (opacity 0) al dejar de interactuar y el color debe verse.
  const safeAreaBackgroundRef = useRef<any>(null);
  const historyRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
  const isRedoingUndoRef = useRef(false);
  const isUpdatingHistory = useRef(false);
  const addonOrderRef = useRef<{ addons: Array<{ id: string; name: string; price: number; perSide?: boolean; userText?: string }>; basePrice: number; sideExtra: number; printingRule: 'single-sided' | 'double-sided' | 'full-wrap'; coveragePercentage: number; isDoubleSidedUsed: boolean; quantity: number; calculation: PriceCalculation | null; totalPrice: number }>({ addons: [], basePrice: initialProduct.basePrice ?? initialProduct.price, sideExtra: 0, printingRule: 'single-sided', coveragePercentage: 0, isDoubleSidedUsed: false, quantity: 1, calculation: null, totalPrice: initialProduct.basePrice ?? initialProduct.price });
  const [isCropping, setIsCropping] = useState(false);
  const [isImageSelected, setIsImageSelected] = useState(false);
  const [currentViewId, setCurrentViewId] = useState<string>(initialProduct.views[0]?.id ?? 'front');
  const [productViews, setProductViews] = useState<ProductView[]>(initialProduct.views);
  const panoramaModeRef = useRef(false);
  const unrestrictedDesignRef = useRef(isUnrestrictedDesign);
  const panoramaToggleRef = useRef<((enabled: boolean) => void) | null>(null);
  const requestedPanoramaModeRef = useRef(isPanoramaActive);
  const unrestrictedToggleRef = useRef<((enabled: boolean) => void) | null>(null);
  const activeView = productViews.find((view) => view.id === currentViewId) ?? productViews[0];
  const [selectedColor, setSelectedColor] = useState<ColorVariant | null>(
    initialProduct.views[0]?.colorVariants?.[0] ?? initialProduct.colors?.[0] ?? null,
  );
  const [selectedColorIds, setSelectedColorIds] = useState<Record<string, string>>({});
  const [designBackgroundColor, setDesignBackgroundColor] = useState<string>('transparent');
  // Estado del degradado personalizado del panel "Fondo impreso": dos colores
  // y una dirección (ángulo CSS). Se aplica como spec serializada a través de
  // handleDesignBgColorChangeRef, igual que los colores sólidos.
  const [customGradient, setCustomGradient] = useState({
    from: '#a5b4fc',
    to: '#f9a8d4',
    angle: 180,
  });
  // Valor decodificado del fondo activo: la UI lo usa para saber qué muestra
  // (sólido, preset o degradado propio) debe mostrarse como seleccionada.
  const designBackgroundSpec = decodeDesignBackground(designBackgroundColor);
  // Hex actual del selector de color personalizado (caída segura a blanco
  // cuando el fondo activo es 'transparent' o un degradado).
  const activeSolidHex =
    designBackgroundSpec.kind === 'solid' && /^#[0-9a-f]{6}$/i.test(designBackgroundSpec.color)
      ? designBackgroundSpec.color
      : '#ffffff';
  const [selectedOptions, setSelectedOptions] = useState<Record<string, ProductOptionValue>>(
    () => getInitialSelectedOptions(initialProduct),
  );
  const [currentMockupUrl, setCurrentMockupUrl] = useState(initialProduct.views[0]?.mockupUrl ?? '');
  const [currentPrintArea, setCurrentPrintArea] = useState<PrintArea | null>(initialProduct.views[0]?.printArea ?? null);
  // Previsualización persistente por cara. No se deriva del estado de React del
  // lienzo: se captura directamente desde Fabric para reflejar texto, imágenes,
  // fondo y posición exactos de cada diseño.
  const [viewThumbnails, setViewThumbnails] = useState<Record<string, string>>({});
  const selectedColorIdsRef = useRef<Record<string, string>>({});
  const designBackgroundColorsRef = useRef<Record<string, string>>({});
  const currentViewIdRef = useRef<string>(initialProduct.views[0]?.id ?? 'front');
  const currentLoadRequestId = useRef(0);
  const canvasDataRef = useRef<Record<string, string | null>>({});
  // Conserva las instancias de Fabric por vista para reutilizar imágenes ya
  // decodificadas al volver a una cara, en vez de enlivenarlas en cada cambio.
  const viewObjectsRef = useRef<Record<string, any[]>>({});
  const getCanvasUsage = useCallback((canvas: any | null) => {
    const usageByView = productViews.map((view) => {
      const isActiveView = view.id === currentViewIdRef.current;
      let objects: any[] = [];
      if (isActiveView && !panoramaModeRef.current && canvas?.getObjects) {
        objects = canvas.getObjects();
      } else {
        try {
          const snapshot = canvasDataRef.current[view.id];
          const parsed = snapshot ? JSON.parse(snapshot) : [];
          objects = Array.isArray(parsed) ? parsed : [];
        } catch {
          objects = [];
        }
      }

      const printAreaBounds = isActiveView && !panoramaModeRef.current && safeZoneRef.current?.getBoundingRect
        ? safeZoneRef.current.getBoundingRect(true, true)
        : null;
      const areaLeft = Number(printAreaBounds?.left ?? ((view.printAreaUnit === 'percent' ? view.printArea.x * 8 : view.printArea.x) || 0));
      const areaWidth = Math.max(1, Number(printAreaBounds?.width ?? ((view.printAreaUnit === 'percent' ? view.printArea.width * 8 : view.printArea.width) || ADMIN_BASE_SIZE)));
      const designObjects = objects.filter((object) => object && !object.isMockup && !object.isGuide && !object.isGuideLine && !object.isCropOverlay && !object.isDesignBackground);
      const objectBounds = designObjects.map((object) => {
        if (isActiveView && typeof object.getBoundingRect === 'function') {
          const rect = object.getBoundingRect(true, true);
          return { left: Number(rect.left) || 0, right: (Number(rect.left) || 0) + (Number(rect.width) || 0) };
        }
        const width = Math.abs((Number(object.width) || 0) * (Number(object.scaleX) || 1));
        const height = Math.abs((Number(object.height) || 0) * (Number(object.scaleY) || 1));
        const angle = ((Number(object.angle) || 0) * Math.PI) / 180;
        const rotatedWidth = Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle));
        const left = (Number(object.left) || 0) - (object.originX === 'center' ? rotatedWidth / 2 : object.originX === 'right' ? rotatedWidth : 0);
        return { left, right: left + rotatedWidth };
      });
      const backgroundValue = designBackgroundColorsRef.current[view.id] ?? (isActiveView ? designBackgroundColor : 'transparent');
      const backgroundCoversArea = decodeDesignBackground(backgroundValue).kind !== 'transparent';
      const hasContent = designObjects.length > 0 || backgroundCoversArea;
      if (!hasContent) return { id: view.id, hasContent, coverage: 0, backgroundCoversArea };
      if (backgroundCoversArea) return { id: view.id, hasContent, coverage: 100, backgroundCoversArea };
      if (!objectBounds.length) return { id: view.id, hasContent, coverage: 0, backgroundCoversArea };

      const minLeft = Math.min(...objectBounds.map((bounds) => bounds.left));
      const maxRight = Math.max(...objectBounds.map((bounds) => bounds.right));
      const clippedLeft = Math.max(areaLeft, minLeft);
      const clippedRight = Math.min(areaLeft + areaWidth, maxRight);
      const totalWidthOccupied = Math.max(0, clippedRight - clippedLeft);
      return { id: view.id, hasContent, coverage: Math.floor(Math.min(100, (totalWidthOccupied / areaWidth) * 100)), backgroundCoversArea };
    });
    return {
      usedViewIds: usageByView.filter((view) => view.hasContent).map((view) => view.id),
      coveragePercentage: Math.max(0, ...usageByView.map((view) => view.coverage)),
      backgroundCoversArea: usageByView.some((view) => view.backgroundCoversArea),
    };
  }, [productViews, designBackgroundColor]);
  const { usedViewIds, isDoubleSidedUsed, coveragePercentage, backgroundCoversArea, isFullWrap } = useCanvasUsage(usageCanvas, getCanvasUsage);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('editor:canvas-usage-change', { detail: { usedViewIds, isDoubleSidedUsed, coveragePercentage, backgroundCoversArea, isFullWrap } }));
  }, [usedViewIds, isDoubleSidedUsed, coveragePercentage, backgroundCoversArea, isFullWrap]);
  const viewThumbnailsRef = useRef<Record<string, string>>({});
  const thumbnailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushDraftSaveRef = useRef<(() => void) | null>(null);
  const scheduleDraftSaveRef = useRef<(() => void) | null>(null);
  const modelPosesRef = useRef<Record<string, Draft3DViewPose>>({});
  const isHydratingDraftRef = useRef(true);
  const [draftStatus, setDraftStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [isExporting, setIsExporting] = useState(false);
  const exportInProgressRef = useRef(false);
  const switchViewRef = useRef<(viewId: string) => void>(null);
  const handleColorChangeRef = useRef<((variant: ColorVariant) => void) | null>(null);
  const handleDesignBgColorChangeRef = useRef<((color: string) => void) | null>(null);
  const setupProductRef = useRef<((product: Product) => void) | null>(null);
  const refreshResolvedMockupRef = useRef<((viewId: string, options: Record<string, ProductOptionValue>, product: Product) => void) | null>(null);

  // El canvas de Fabric se conserva montado; al cambiar el producto sólo se
  // reconstruyen su mockup y guía. Esto evita renderizados sobre un contexto
  // ya destruido por React.
  useEffect(() => {


    setupProductRef.current?.(initialProduct);
  }, [initialProduct]);

  useEffect(() => {
    const initialSelections = getInitialSelectedOptions(initialProduct);
    setSelectedOptions(initialSelections);
  }, [initialProduct]);

  useEffect(() => {
    if (!initialProduct || !activeView || !currentViewId) return;
    // En modo 360 el cambio de segmento solo cambia la vista seleccionada; no
    // debe volver a cargar mockup ni reaplicar el clip individual al lienzo.
    if (panoramaModeRef.current) return;
    refreshResolvedMockupRef.current?.(currentViewId, selectedOptions, initialProduct);
  }, [selectedOptions, currentViewId, activeView, initialProduct]);

  useEffect(() => {
    if (!canvasRef.current) return;

    let isMounted = true;
    const flushDraftOnRequest = () => flushDraftSaveRef.current?.();
    const handle3DViewPoseChanged = (event: Event) => {
      const pose = (event as CustomEvent<{ pose?: Draft3DViewPose }>).detail?.pose;
      if (!pose || !Number.isFinite(pose.theta) || !Number.isFinite(pose.phi) || !Number.isFinite(pose.zoom)) return;
      modelPosesRef.current = { ...modelPosesRef.current, [currentViewIdRef.current]: pose };
      scheduleDraftSaveRef.current?.();
    };
    const handleRequestedView = (event: Event) => {
      const viewId = (event as CustomEvent<{ viewId?: string }>).detail?.viewId;
      if (viewId) switchViewRef.current?.(viewId);
    };
    // Referencia al "zoom to fit" definido dentro de la carga asíncrona de
    // Fabric, para poder reaplicarlo desde el listener de resize y limpiarlo.
    let fitOnResize: (() => void) | null = null;
    let logicalCanvasWidth = ADMIN_BASE_SIZE;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleFit = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => fitOnResize?.(), 120);
    };
    const handleWindowResize = () => scheduleFit();
    // Observer sobre el propio contenedor: al habilitarse/deshabilitarse la
    // franja de herramientas (TextToolbar) o al plegar el sidebar cambia la
    // altura disponible SIN que ocurra un resize de ventana. Sin esto el canvas
    // conserva el fit antiguo y el mockup desborda/queda cortado hacia abajo.
    let containerObserver: ResizeObserver | null = null;
    let drawingEraseHandler: ((event: any) => void) | null = null;
    let drawingEraseMoveHandler: ((event: any) => void) | null = null;
    let drawingEraseUpHandler: (() => void) | null = null;
    let handleAddText: (e: Event) => void,
      handleAddTextPreset: (e: Event) => void,
      handleApplyLibraryFont: (e: Event) => void,
      handleColorChange: (e: Event) => void,
      handleProductColor: (e: Event) => void,
      handleComponentColorChange: (e: Event) => void,
      handleDesignBackground: (e: Event) => void,
      handleFontChange: (e: Event) => void,
      handleFontSizeChange: (e: Event) => void,
      handleTextFormat: (e: Event) => void,
      handleQuickTextSelection: (e: Event) => void,
      handleDrawingTool: (e: Event) => void,
      handleDrawingStyle: (e: Event) => void,
      handleAddImage: (e: Event) => void,
      handleDelete: () => void,
      handleDuplicate: () => void,
      handleBringForward: () => void,
      handleSendBackward: () => void,
      handleKeyDown: (e: KeyboardEvent) => void,
      handleClear: () => void,
      handleUndo: () => void,
      handleRedo: () => void,
      handleAddShape: (e: Event) => void,
      handleAddSVG: (e: Event) => void,
      handleStartCrop: () => void,
      handleConfirmCrop: () => void,
      handleCancelCrop: () => void,
      handleCropStart: () => void,
      handleCropEnd: () => void,
      handleRequestExport: () => void,
      handleExportPrint: () => void,
      handleDesignRender: (e: Event) => Promise<void>,
      handleResetCrop: () => void,
      handleAlign: (e: Event) => void,
      handleZoom: (e: Event) => void,
      handleSaveDesign: () => Promise<SavedDesignPayload | null>,
      handleOptionMockup: (e: Event) => void,
      handleOptionsChanged: (e: Event) => void,
      handleAddonsChanged: (e: Event) => void,
      handleApplyTemplate: (e: Event) => void,
      handleExportTemplate: (e: Event) => void,
      handleClearDraft: () => void,
      handleAddToCart: (event: Event) => void;
            let handleReplaceText: ((e: Event) => void) | undefined = undefined;

    // Carga dinámica de Fabric solo en el cliente
    import('fabric').then((fabricModule) => {
      if (!isMounted || !canvasRef.current) return;

      const fabric = fabricModule.fabric || fabricModule;
      // React.StrictMode puede montar/desmontar el efecto dos veces durante
      // desarrollo. Nunca dejes una instancia de Fabric sobre el mismo nodo.
      if (fabricCanvasRef.current) {
        fabricCanvasRef.current.dispose();
        fabricCanvasRef.current = null;
      }
      // Conserva las coordenadas lógicas del editor, pero aumenta el buffer
      // interno para que texto y vectores se rendericen nítidos en pantallas
      // de alta densidad (también en monitores de densidad estándar).
      (fabric as any).devicePixelRatio = Math.max(window.devicePixelRatio || 1, 2);
      const canvas = new (fabric as any).Canvas(canvasRef.current, {
        width: ADMIN_BASE_SIZE,
        height: ADMIN_BASE_SIZE,
        enableRetinaScaling: true,
        imageSmoothingEnabled: true,
        uniformScaling: true,
        // El fondo GLOBAL del canvas es SIEMPRE transparente: el color que
        // elige el usuario en la barra "Fondo" se aplica únicamente al vector
        // de la Zona Segura (setDesignBackground). Así la imagen base del
        // producto (mockup) no se tapa jamás con un relleno cuadrado. El tono
        // neutro del área de trabajo lo aporta el contenedor (bg-slate-100/50).
        backgroundColor: 'transparent',
        selection: true,
        interactive: true,
        preserveObjectStacking: true,
        subTargetCheck: false,
      });
      // Admin y editor comparten un único plano interno de 800×800 px.
      canvas.setWidth(ADMIN_BASE_SIZE);
      canvas.setHeight(ADMIN_BASE_SIZE);
      // Sólo el tamaño visual se adapta al contenedor; el buffer y las
      // coordenadas internas conservan siempre 800×800.
      canvas.setDimensions({ width: '100%', height: '100%' }, { cssOnly: true });

      // Forzar interactividad global del lienzo
      canvas.set({
        selection: true, // Permite seleccionar objetos con cuadro azul
        interactive: true, // Permite arrastrar, escalar y rotar
        skipTargetFind: false,
        defaultCursor: 'default',
        hoverCursor: 'move',
        moveCursor: 'move',
      });

      // Fabric crea un `upper-canvas` para recibir el puntero. Debe poder
      // recibir eventos aunque el componente se monte dentro de otros layouts.
      const fabricCanvasElement = canvas as any;
      fabricCanvasElement.upperCanvasEl.style.pointerEvents = 'auto';
      fabricCanvasElement.upperCanvasEl.style.userSelect = 'none';
      fabricCanvasElement.upperCanvasEl.style.webkitUserSelect = 'none';
      fabricCanvasElement.lowerCanvasEl.style.pointerEvents = 'auto';
      fabricCanvasElement.wrapperEl.style.pointerEvents = 'auto';

      // Recalcular coordenadas del mouse respecto a la pantalla
      canvas.calcOffset();

      fabricCanvasRef.current = canvas;
      setUsageCanvas(canvas);
      // Los paneles auxiliares (por ejemplo Capas) se conectan a esta misma
      // instancia para poder escuchar los eventos nativos de Fabric.
      (window as any).__editorFabricCanvas = canvas;
      window.dispatchEvent(new CustomEvent('editor:canvas-ready', { detail: { canvas } }));

      // ===== ZOOM TO FIT =====================================================
      // Escala el lienzo para que el teléfono/mockup completo (de arriba a
      // abajo) sea siempre visible en el contenedor sin importar la resolución.
      // Se conserva el plano lógico fijo (ADMIN_BASE_SIZE) para no romper las
      // coordenadas de la zona segura, el clipPath ni la exportación: el zoom
      // escala TODO de forma proporcional y uniforme.
      let fitZoom = 1;
      let relativeZoom = 1;
      const emitZoomChanged = () => {
        window.dispatchEvent(
          new CustomEvent('editor:zoom-changed', { detail: { percentage: Math.round(relativeZoom * 100) } }),
        );
      };
      const fitCanvasToContainer = () => {
        const canvasInstance = fabricCanvasRef.current;
        const containerEl = canvasAreaRef.current;
        if (!canvasInstance || !containerEl) return;

        const containerWidth = containerEl.clientWidth;
        const containerHeight = containerEl.clientHeight;
        if (!containerWidth || !containerHeight) return;

        // `clientWidth/Height` incluyen el padding del contenedor (p-6): hay
        // que descontarlo, o el mockup se dimensiona para un área mayor que la
        // realmente disponible y desborda/queda cortado en pantallas bajas.
        const containerStyle = window.getComputedStyle(containerEl);
        const verticalPadding = (parseFloat(containerStyle.paddingTop) || 0) + (parseFloat(containerStyle.paddingBottom) || 0);
        const horizontalPadding = (parseFloat(containerStyle.paddingLeft) || 0) + (parseFloat(containerStyle.paddingRight) || 0);
        // La barra flotante de herramientas (FloatingFooter, 'absolute
        // bottom-2') se superpone al pie del área: se reserva su banda para
        // que nunca tape el mockup. En pantallas estrechas la barra envuelve a
        // dos filas, así que la reserva es mayor.
        const footerReserve = containerWidth < 640 ? 104 : 72;
        const availableHeight = Math.max(180, containerHeight - verticalPadding - footerReserve);
        const availableWidth = Math.max(180, containerWidth - horizontalPadding);

        // Dimensiones nativas de la plantilla de la funda (aspecto 3:4 vertical).
        const originalWidth = 600;
        const originalHeight = 800;

        // La funda (mockup) debe ocupar como máximo el 95% del ALTO útil
        // restante (ya descontadas padding y banda de la barra inferior). El
        // ancho se acota para que el plano lógico 800×800 nunca desborde.
        const scale = Math.min(
          (availableHeight * 0.95) / originalHeight,
          availableWidth / logicalCanvasWidth,
        );

        // El plano lógico sigue siendo 800×800 (con el mockup 600×800 centrado
        // dentro), pero el BUFFER del canvas se dimensiona al plano escalado:
        // así el elemento respeta la proporción, el mockup llena el alto al 92%
        // y no hay estiramiento ni recorte por CSS.
        canvasInstance.setDimensions({
          width: logicalCanvasWidth * scale,
          height: ADMIN_BASE_SIZE * scale,
        });

        // El centrado flex del contenedor (items-center) reparte el aire libre
        // por igual arriba y abajo. Al añadir como margen inferior la banda
        // reservada a la barra flotante, el centro efectivo pasa a ser el del
        // área útil POR ENCIMA de la barra: el mockup sube, queda completo y
        // alineado desde arriba en lugar de desplazado hacia el pie. El margen
        // se aplica al wrapper que Fabric inserta en el flujo (canvas-container),
        // no al <canvas> interno (posicionado absolutamente dentro del wrapper).
        const wrapperEl = (canvasInstance as any).wrapperEl as HTMLElement | undefined;
        if (wrapperEl) wrapperEl.style.marginBottom = `${footerReserve}px`;

        fitZoom = scale;
        relativeZoom = 1;
        canvasInstance.setZoom(fitZoom);
        canvasInstance.calcOffset();
        canvasInstance.requestRenderAll();
        emitZoomChanged();
      };

      // Ajuste inicial una vez montado el contenedor.
      fitCanvasToContainer();
      fitOnResize = fitCanvasToContainer;

      // Reajuste cuando cambia el tamaño del propio contenedor (por ejemplo,
      // al habilitarse la franja de herramientas o plegar el sidebar), aunque
      // la ventana no se redimensione.
      if (typeof ResizeObserver !== 'undefined' && canvasAreaRef.current) {
        containerObserver = new ResizeObserver(() => scheduleFit());
        containerObserver.observe(canvasAreaRef.current);
      }

      handleZoom = (e: Event) => {
        const detail = (e as CustomEvent<{ delta?: number; zoom?: number }>).detail;
        const nextZoom = typeof detail?.zoom === 'number'
          ? detail.zoom
          : relativeZoom + (detail?.delta ?? 0);
        relativeZoom = Math.min(2, Math.max(0.5, nextZoom));
        // `setZoom` escala desde el origen del viewport (esquina
        // superior-izquierda): al acercar, el zoom "enfoca" solo esa esquina y
        // recorta los lados derecho e inferior de la imagen. `zoomToPoint`
        // ancla el punto indicado: pasándole el centro visible del lienzo el
        // acercamiento/alejamiento crece o encoge alrededor de toda la imagen,
        // repartiendo el recorte por igual en los cuatro lados.
        const zoomCenter = new (fabric as any).Point(
          canvas.getWidth() / 2,
          canvas.getHeight() / 2,
        );
        canvas.zoomToPoint(zoomCenter, fitZoom * relativeZoom);
        canvas.calcOffset();
        canvas.requestRenderAll();
        emitZoomChanged();
      };

      // Reajuste automático al redimensionar la ventana (debounced).
      window.addEventListener('resize', handleWindowResize);

      // Propiedades por defecto para que todos los objetos sean libremente movibles/redimensionables
      const defaultObjectProps = {
        selectable: true,
        evented: true,
        hasControls: true,
        lockUniScaling: false,
        lockMovementX: false,
        lockMovementY: false,
        lockRotation: false,
        lockScalingX: false,
        lockScalingY: false,
        hasBorders: true,
      };

      // Tipos con controles proporcionales. Las imágenes se manejan aparte:
      // sus tiradores deben poder cambiar un solo eje o deformar desde una
      // esquina según el tirador que el usuario arrastre.
      const PRESERVE_ASPECT_TYPES = ['image', 'group', 'rect', 'ellipse', 'circle', 'triangle', 'polygon', 'path'];

      // Escalado proporcional para los objetos que conservan aspecto.
      // En Fabric 5 los laterales (ml/mr/mt/mb) usan `scalingX`/`scalingY`,
      // que mueven un único eje y deforman el contenido; y las esquinas sólo
      // escalan proporcionalmente mientras no se pulse Mayús (lo decide
      // `canvas.uniformScaling`). Reutilizar el manejador de esquina en los
      // laterales tampoco sirve: su cálculo usa la distancia a la esquina
      // opuesta, así que al empezar el arrastre el objeto ya saltaba de
      // tamaño (w / (w + h)). La solución es sustituir el `actionHandler` de
      // los ocho controles por uno propio que aplica un MISMO factor en X e Y:
      // - Laterales: el factor sale del único eje que se arrastra y el ancla
      //   es el borde opuesto, centrado en el eje perpendicular.
      // - Esquinas: se delega en el manejador de Fabric con la tecla de
      //   proporcionalidad anulada, para que Mayús tampoco pueda deformar.
      const controlsUtils = (fabric as any).controlsUtils;
      const getLocalPoint = controlsUtils?.getLocalPoint;
      const wrapWithFixedAnchor = controlsUtils?.wrapWithFixedAnchor;
      const wrapWithFireEvent = controlsUtils?.wrapWithFireEvent;
      const scalingEqually = controlsUtils?.scalingEqually;
      const scalingX = controlsUtils?.scalingX;
      const scalingY = controlsUtils?.scalingY;
      const scaleCursorStyleHandler = controlsUtils?.scaleCursorStyleHandler;
      const isUniformScaleReady = Boolean(
        getLocalPoint && wrapWithFixedAnchor && wrapWithFireEvent && scalingEqually && scalingX && scalingY,
      );

      const UNIFORM_SIDE_CORNERS = ['ml', 'mr', 'mt', 'mb'];
      const UNIFORM_CORNER_CORNERS = ['tl', 'tr', 'bl', 'br'];

      // Los controles de Fabric son referencias compartidas en el prototipo:
      // si en el pasado se ocultaron con `setControlsVisibility`, hay que
      // restaurarlos o los textos seguirían sin tiradores laterales.
      const restoreSharedCornerVisibility = () => {
        const shared = (fabric as any).Object?.prototype?.controls;
        if (!shared) return;
        [...UNIFORM_SIDE_CORNERS, ...UNIFORM_CORNER_CORNERS].forEach((corner) => {
          if (shared[corner]) shared[corner].visible = true;
        });
      };

      // Fija el ancla del gesto: el lado opuesto al tirador y el centro en el
      // eje perpendicular (o el centro total cuando se pulsa Mayús).
      const setUniformAnchor = (transform: any, corner: string, centered: boolean) => {
        const horizontal = corner === 'ml' || corner === 'mr';
        if (centered) {
          transform.originX = 'center';
          transform.originY = 'center';
          return horizontal;
        }
        if (horizontal) {
          transform.originX = corner === 'mr' ? 'left' : 'right';
          transform.originY = 'center';
        } else {
          transform.originX = 'center';
          transform.originY = corner === 'mb' ? 'top' : 'bottom';
        }
        return horizontal;
      };

      const uniformSideHandlerCache = new Map<string, (eventData: any, transform: any, x: number, y: number) => boolean>();

      // Manejador de un tirador lateral: el factor de escala sale del único
      // eje que el usuario arrastra y se aplica igual a `scaleX` y `scaleY`.
      const uniformSideScaler = (corner: string) => {
        const cached = uniformSideHandlerCache.get(corner);
        if (cached) return cached;
        const horizontal = corner === 'ml' || corner === 'mr';

        const scaleFromSide = (_eventData: any, transform: any, x: number, y: number) => {
          const target = transform?.target;
          const original = transform?.original;
          if (!target || !original) return false;
          if (target.lockScalingX && target.lockScalingY) return false;

          const localPoint = getLocalPoint(transform, transform.originX, transform.originY, x, y);
          const rawDistance = horizontal ? Number(localPoint?.x) : Number(localPoint?.y);
          if (!Number.isFinite(rawDistance)) return false;

          // No se permite cruzar el ancla: `lockScalingFlip` bloquea el giro
          // de la imagen a negativo cuando el puntero cambia de lado.
          const sign = Math.sign(rawDistance);
          if (target.lockScalingFlip && sign !== 0) {
            if (!transform.uniformScaleSign) transform.uniformScaleSign = sign;
            else if (transform.uniformScaleSign !== sign) return false;
          }

          const dim = target._getTransformedDimensions();
          const originalDistance = horizontal
            ? Math.abs(dim.x * (original.scaleX / target.scaleX))
            : Math.abs(dim.y * (original.scaleY / target.scaleY));
          if (!originalDistance) return false;

          // Con Mayús el ancla es el centro: el puntero sólo recorre media
          // medida, así que el factor se duplica (mismo criterio que Fabric).
          const centered = transform.originX === 'center' && transform.originY === 'center';
          const ratio = (Math.abs(rawDistance) * (centered ? 2 : 1)) / originalDistance;
          const base = Math.abs(Number(original.scaleX)) || Math.abs(Number(original.scaleY)) || 1;
          const uniform = base * ratio;

          const previousScaleX = target.scaleX;
          const previousScaleY = target.scaleY;
          if (!target.lockScalingX) target.set('scaleX', uniform);
          if (!target.lockScalingY) target.set('scaleY', uniform);
          return previousScaleX !== target.scaleX || previousScaleY !== target.scaleY;
        };

        const wrapped = wrapWithFireEvent('scaling', wrapWithFixedAnchor(scaleFromSide));
        const handler = (eventData: any, transform: any, x: number, y: number) => {
          if (!transform?.target) return false;
          const centeredModifier = Boolean(eventData?.[canvas.centeredKey] ?? eventData?.altKey);
          // Por defecto el nodo opuesto permanece fijo. Alt activa el modo
          // centrado para expandir o reducir desde el centro del objeto.
          const centered = transform.target.centeredScaling ? !centeredModifier : centeredModifier;
          setUniformAnchor(transform, corner, centered);
          return wrapped(eventData, transform, x, y);
        };
        uniformSideHandlerCache.set(corner, handler);
        return handler;
      };

      // Las esquinas ya son proporcionales por `canvas.uniformScaling`, pero
      // Mayús invierte ese comportamiento. Se anula la tecla antes de delegar
      // para que la imagen tampoco pueda estirarse desde una esquina.
      const uniformCornerScaler = (eventData: any, transform: any, x: number, y: number) => {
        if (!transform?.target) return false;
        const neutralEvent = { ...eventData, shiftKey: false, altKey: Boolean(eventData?.altKey) };
        return scalingEqually(neutralEvent, transform, x, y);
      };

      // Para imágenes, cada tirador lateral modifica únicamente su eje y cada
      // esquina puede cambiar ancho y alto de forma independiente. Ambos usan
      // como ancla el lado o la esquina opuestos; no fuerzan escala uniforme.
      const imageSideScaler = (corner: string) => (eventData: any, transform: any, x: number, y: number) => {
        if (!transform?.target) return false;
        const centered = Boolean(eventData?.[canvas.centeredKey] ?? eventData?.altKey);
        const horizontal = corner === 'ml' || corner === 'mr';
        setUniformAnchor(transform, corner, centered);
        return horizontal ? scalingX(eventData, transform, x, y) : scalingY(eventData, transform, x, y);
      };

      const imageCornerScaler = (eventData: any, transform: any, x: number, y: number) => {
        if (!transform?.target) return false;
        const targetCanvas = transform.target.canvas;
        const previousUniformScaling = targetCanvas.uniformScaling;
        const uniScaleKey = targetCanvas.uniScaleKey;
        const centered = Boolean(eventData?.[targetCanvas.centeredKey] ?? eventData?.altKey);
        const corner = String(transform.corner || '');
        if (centered) {
          transform.originX = 'center';
          transform.originY = 'center';
        } else {
          transform.originX = corner.endsWith('l') ? 'right' : 'left';
          transform.originY = corner.startsWith('t') ? 'bottom' : 'top';
        }
        const freeScaleEvent = { ...eventData, shiftKey: false, ...(uniScaleKey ? { [uniScaleKey]: false } : {}) };
        try {
          targetCanvas.uniformScaling = false;
          return scalingEqually(freeScaleEvent, transform, x, y);
        } finally {
          targetCanvas.uniformScaling = previousUniformScaling;
        }
      };

      // Un control de Fabric NO es un objeto plano: `calcCornerCoords`,
      // `positionHandler` y `render` viven en `fabric.Control.prototype`.
      // Hacer `{...control}` los pierde y revienta con
      // "control.positionHandler is not a function". Se clona respetando el
      // prototipo y se aplican encima los ajustes propios.
      const cloneControl = (source: any, overrides: Record<string, any> = {}) => {
        const prototype = Object.getPrototypeOf(source) || (fabric as any).Control?.prototype;
        const clone: any = Object.create(prototype);
        // Primero el control original y encima los ajustes propios, de modo que
        // `overrides` siempre tiene prioridad.
        Object.assign(clone, source, overrides);
        return clone;
      };

      // Aplica los ocho tiradores a cada objeto; las imágenes usan controles
      // independientes por eje y las demás formas conservan su escala uniforme.
      // El recorte (`isCropOverlay`) queda excluido a propósito: su único
      // papel es deformar el recorte a voluntad.
      const applyAspectSafeControls = (target: any) => {
        if (!target) return;
        target.set({
          lockUniScaling: String(target.type).toLowerCase() !== 'image',
          _allowNonUniformScaling: String(target.type).toLowerCase() === 'image',
          // El escalado desde el centro es opcional (Alt), no el modo normal:
          // al arrastrar un nodo, el opuesto debe quedar anclado.
          centeredScaling: false,
          lockSkewingX: true,
          lockSkewingY: true,
          lockScalingFlip: true,
          // Fabric conserva el bitmap cacheado durante el escalado si
          // `noScaleCache` está activo. Al actualizar el cache por frame la
          // imagen no muestra el salto/deformación temporal al soltar.
          ...(String(target.type).toLowerCase() === 'image' ? { noScaleCache: false } : {}),
          cornerStyle: 'circle',
          cornerColor: '#2563eb',
          transparentCorners: false,
        });
        if (!isUniformScaleReady) return;

        restoreSharedCornerVisibility();
        const baseControls = (target.controls || (fabric as any).Object?.prototype?.controls || {}) as Record<string, any>;
        const nextControls: Record<string, any> = { ...baseControls };

        UNIFORM_SIDE_CORNERS.forEach((corner) => {
          const source = baseControls[corner];
          if (!source) return;
          const horizontal = corner === 'ml' || corner === 'mr';
          nextControls[corner] = cloneControl(source, {
            visible: true,
            x: horizontal ? (corner === 'ml' ? -0.5 : 0.5) : 0,
            y: horizontal ? 0 : (corner === 'mt' ? -0.5 : 0.5),
            actionHandler: String(target.type).toLowerCase() === 'image' ? imageSideScaler(corner) : uniformSideScaler(corner),
            getActionName: () => 'scale',
            cursorStyleHandler: source.cursorStyleHandler || scaleCursorStyleHandler,
          });
        });

        UNIFORM_CORNER_CORNERS.forEach((corner) => {
          const source = baseControls[corner];
          if (!source) return;
          nextControls[corner] = cloneControl(source, {
            visible: true,
            x: corner.endsWith('l') ? -0.5 : 0.5,
            y: corner.startsWith('t') ? -0.5 : 0.5,
            actionHandler: String(target.type).toLowerCase() === 'image' ? imageCornerScaler : uniformCornerScaler,
          });
        });

        // Copia propia por objeto: los controles de Fabric son referencias
        // compartidas y cada objeto necesita su propio juego.
        target.controls = nextControls;
      };

      // Red de seguridad: si algún camino (objeto restaurado de un borrador,
      // undo/redo, duplicado o un `setSrc`) deja `scaleX !== scaleY`, la
      // imagen queda estirada. Se corrige en el acto igualando el eje que el
      // usuario NO está arrastrando y conservando el centro visual.
      const enforceUniformScale = (object: any) => {
        if (!object || String(object.type).toLowerCase() !== 'image') return false;
        if (object._allowNonUniformScaling) return false;
        const scaleX = Number(object.scaleX);
        const scaleY = Number(object.scaleY);
        if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX === 0 || scaleY === 0) return false;
        if (Math.abs(scaleX - scaleY) <= Math.abs(scaleX) * 1e-6) return false;

        const corner = String((canvas as any)._currentTransform?.corner ?? '');
        let uniform: number;
        if (corner === 'ml' || corner === 'mr') {
          // Eje guiado por el usuario: manda la X.
          uniform = scaleX;
        } else if (corner === 'mt' || corner === 'mb') {
          uniform = scaleY;
        } else {
          // Escalado desde una esquina con proporciones libres (p. ej.
          // Mayús + arrastre): se conserva el área con la media geométrica.
          uniform = Math.sign(scaleX || 1) * Math.sqrt(Math.abs(scaleX * scaleY));
        }

        const centerBefore = typeof object.getCenterPoint === 'function' ? object.getCenterPoint() : null;
        object.set({ scaleX: uniform, scaleY: uniform });
        object.setCoords?.();
        if (centerBefore) {
          const centerAfter = object.getCenterPoint();
          object.set({
            left: (object.left || 0) + (centerBefore.x - centerAfter.x),
            top: (object.top || 0) + (centerBefore.y - centerAfter.y),
          });
          object.setCoords?.();
        }
        return true;
      };

      // Reafirma la edición en cada objeto creado por el usuario. Se aplica
      // después de construirlo para que ninguna opción específica de Fabric
      // (o de un SVG cargado) pueda dejarlo estático.
      const makeObjectInteractive = <T extends any>(object: T): T => {
        (object as any).set({
          selectable: true,
          evented: true,
          hasControls: true,
          hasBorders: true,
          lockMovementX: false,
          lockMovementY: false,
          lockRotation: false,
          lockScalingX: false,
          lockScalingY: false,
        });
        const objectType = String((object as any).type).toLowerCase();
        if (PRESERVE_ASPECT_TYPES.includes(objectType)) {
          applyAspectSafeControls(object as any);
          // Reaplicar controles no debe cambiar la geometría serializada. La
          // escala sólo se normaliza durante una transformación interactiva.
        }
        if (!panoramaModeRef.current) applyPrintAreaClip(object as any);
        return object;
      };

      // Destinos de estilo de texto: un objeto de texto suelto, o cada capa
      // IText/Text de un combo (Group de la galería), para que fuente/tamaño/
      // formato se apliquen a los combos igual que a un texto normal.
      const textTargetsOf = (object: any): any[] => {
        if (!object) return [];
        if (object.type === 'i-text' || object.type === 'textbox' || object.type === 'text') return [object];
        if (object.type === 'group') {
          return (object.getObjects?.() ?? []).filter(
            (child: any) => child?.type === 'i-text' || child?.type === 'textbox' || child?.type === 'text',
          );
        }
        return [];
      };


      const updateHistoryButtons = () => {
        window.dispatchEvent(
          new CustomEvent('editor:history-updated', {
            detail: {
              canUndo: historyRef.current.length > 1,
              canRedo: redoStackRef.current.length > 0,
            },
          }),
        );
      };

      const saveState = () => {
        if (isRedoingUndoRef.current || isUpdatingHistory.current || !fabricCanvasRef.current) return;
        const serializedState = snapshotHistoryState();
        // Fabric puede emitir varios eventos para una sola acción (por
        // ejemplo, al agregar y luego centrar una imagen). No guardes estados
        // idénticos: de lo contrario Undo consume un paso que no se ve.
        if (historyRef.current[historyRef.current.length - 1] === serializedState) return;
        historyRef.current.push(serializedState);
        redoStackRef.current = [];
        updateHistoryButtons();
      };


      // ── Panel de edición rápida (Smart Inputs) ────────────────────────────
      // Cada objeto de texto recibe un ID de sesión (__sid). La barra lateral
      // escucha 'editor:smart-inputs' para renderizar un input por texto y
      // reemplazarlo sin tocar el lienzo vía 'editor:replace-text'.
      let sidCounter = 0;
      const resolveSid = (obj: any) => {
        if (!obj.__sid) {
          sidCounter += 1;
          obj.__sid = `el-${sidCounter}-${Date.now().toString(36)}`;
        }
        return obj.__sid as string;
      };
      // Lee o asigna un nombre descriptivo ("layerName") al objeto; si no existe
      // se genera uno genérico basado en el tipo ("Texto 1", "Texto 2"...).
      const resolveLabel = (obj: any, index: number): string => {
        if (obj.layerName) return obj.layerName;
        if (obj.label) return obj.label;
        return `Texto ${index}`;
      };

      const emitSmartInputs = () => {
        const c = fabricCanvasRef.current;
        if (!c) return;
        let textIndex = 0;
        const texts = c
          .getObjects()
          .filter((obj: any) => !obj.isMockup && !obj.isGuide && !obj.isGuideLine && !obj.isDesignBackground)
          .filter((obj: any) => typeof obj.text === 'string')
          .map((obj: any) => {
            const sid = resolveSid(obj);
            textIndex += 1;
            // Se recuerda el último contenido no vacío: sirve de respaldo para
            // que un texto que queda vacío pueda restaurarse (ver más abajo).
            if (obj.text) obj.__lastText = obj.text;
            return {
              id: sid,
              text: obj.text ?? '',
              label: resolveLabel(obj, textIndex),
            };
          });
        window.dispatchEvent(
          new CustomEvent('editor:smart-inputs', { detail: { texts } }),
        );
      };

      // Red de seguridad: un texto no debe quedar vacío al salir de edición,
      // porque pierde su caja y el usuario ya no puede volver a seleccionarlo
      // (el "párrafo" desaparecería del diseño). Se restaura su último
      // contenido no vacío.
      const preserveEmptyText = (e: any) => {
        const target = e?.target;
        if (!target || typeof target.text !== 'string') return;
        if (target.text === '') {
          const fallback = target.__lastText || 'Tu Texto';
          target.set({ text: fallback });
          target.setCoords();
          fabricCanvasRef.current?.requestRenderAll();
          emitSmartInputs();
        } else {
          target.__lastText = target.text;
        }
      };

      const handleReplaceText = (e: Event) => {
        const c = fabricCanvasRef.current;
        const detail = (e as CustomEvent<{ id?: string; text?: string }>).detail;
        if (!c || !detail?.id || typeof detail.text !== 'string') return;
        // Limpiar el campo de la edición rápida NUNCA vacía el lienzo: si el
        // usuario borra todo el contenido del input se conserva el texto
        // original, de modo que el objeto (y su "función" de párrafo) sigue
        // visible y editable en la zona segura.
        if (!detail.text.trim()) return;
        const target = c.getObjects().find((obj: any) => obj.__sid === detail.id);
        if (!target || typeof (target as any).text !== 'string') return;
        if ((target as any).text === detail.text) return;
        (target as any).set({ text: detail.text });
        (target as any).setCoords();
        c.requestRenderAll();
        saveState();
        emitSmartInputs();
      };


      let activeProduct: Product = initialProduct;
      let activeView: ProductView = initialProduct.views[0];
      // Cada carga de fondo recibe un token. Un callback de Fabric que llega
      // tarde nunca puede sobrescribir la variante/vista ya resuelta.
      let currentRenderToken = 0;
      let viewSwitchToken = 0;
      let pendingViewId: string | null = null;
      let baseProductViews: ProductView[] = initialProduct.views;
      let activeOptionSelections: Record<string, ProductOptionValue> = {};
      // Un valor de opción puede sustituir temporalmente la zona de la vista.
      // `null` significa explícitamente usar la zona segura base del producto.
      let activeOptionPrintArea: PrintArea | null = null;
      // Límites reales del mockup después de aplicar `contain`. La zona segura
      // es porcentual respecto a la imagen, no a las franjas del canvas.
      let activeMockupBounds = { left: 0, top: 0, width: ADMIN_BASE_SIZE, height: ADMIN_BASE_SIZE };
      // Transformación entre cada canvas individual y su segmento del lienzo
      // panorámico. Los segmentos ocupan solo la zona imprimible y se pegan.
      let panoramaSegments: Array<{
        viewId: string; sourceX: number; sourceY: number; sourceWidth: number;
        sourceHeight: number; destX: number; destWidth: number; scale: number;
      }> = [];

      const traceDesignFlow = (stage: string, detail: Record<string, unknown> = {}) => {
        if (process.env.NODE_ENV !== 'development') return;
        const objects = fabricCanvasRef.current?.getObjects?.()
          .filter((object: any) => !object.isMockup && !object.isGuide && !object.isGuideLine
            && !object.isCropOverlay && !object.isDesignBackground && !object.isPanoramaBackground)
          .map((object: any) => ({
            id: object.id ?? null,
            logicalId: object.panoramaDesignId ?? null,
            type: object.type,
            left: Number((Number(object.left) || 0).toFixed(1)),
            top: Number((Number(object.top) || 0).toFixed(1)),
            scaleX: Number((Number(object.scaleX) || 1).toFixed(3)),
            scaleY: Number((Number(object.scaleY) || 1).toFixed(3)),
          })) ?? [];
        const idCounts = new Map<string, number>();
        const logicalIdCounts = new Map<string, number>();
        objects.forEach((object: any) => {
          const id = String(object.id ?? '(missing)');
          idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
          const logicalId = String(object.logicalId ?? '');
          if (logicalId) logicalIdCounts.set(logicalId, (logicalIdCounts.get(logicalId) ?? 0) + 1);
        });
        console.info('[design-flow]', stage, {
          productId: activeProduct.id,
          viewId: currentViewIdRef.current,
          mode: panoramaModeRef.current ? 'panorama' : '2d',
          count: objects.length,
          duplicateIds: [...idCounts.entries()].filter(([, count]) => count > 1),
          duplicateLogicalIds: [...logicalIdCounts.entries()].filter(([, count]) => count > 1),
          objects,
          ...detail,
        });
      };

      // Dimensiones LÓGICAS del plano de trabajo (800×800). Con el "zoom to
      // fit" activo, canvas.getWidth() devuelve píxeles de pantalla
      // (800·fitZoom); las coordenadas de los objetos, en cambio, viven en el
      // plano lógico ancho = width/zoom. Todo lo que coloque mockups, guías o
      // recortes debe usar estas medidas y nunca las del buffer.
      const logicalCanvasSize = () => {
        const zoom = canvas.getZoom?.() || 1;
        return {
          width: canvas.getWidth() / zoom,
          height: canvas.getHeight() / zoom,
        };
      };

      // Fabric 5 (`StaticCanvas.toCanvasElement`) interpreta left/top/width/
      // height del recorte en píxeles de PANTALLA ya aplicados el zoom y la
      // traslación del viewport: out = multiplier·(zoom·p + vp[4] − left).
      // Las áreas imprimibles se calculan en el plano lógico, así que hay que
      // convertirlas; sin esto el PNG exportado sale desplazado y escalado
      // 1/zoom (diseño "no coincide" en Revisar e imprenta). `pxPerLogical`
      // fija la resolución de salida independientemente del fitZoom.
      const buildCropExportOptions = (
        c: any,
        area: PrintArea,
        pxPerLogical: number,
      ) => {
        const zoom = c.getZoom?.() || 1;
        const vpt: number[] = c.viewportTransform || [1, 0, 0, 1, 0, 0];
        return {
          format: 'png' as const,
          quality: 1,
          left: area.x * zoom + vpt[4],
          top: area.y * zoom + vpt[5],
          width: area.width * zoom,
          height: area.height * zoom,
          multiplier: Math.max(0.5, Math.min(32, pxPerLogical / zoom)),
        };
      };

      const getView = (viewId: string): ProductView =>
        activeProduct.views.find((v) => v.id === viewId) || activeProduct.views[0];
      const getCurrentViewPanoramaSegment = () => panoramaSegments.find((segment) => segment.viewId === currentViewIdRef.current);
      const getCurrentViewPanoramaOffset = () => panoramaModeRef.current
        ? (getCurrentViewPanoramaSegment()?.destX ?? 0)
        : 0;
      const getCurrentPanoramaCenter = () => {
        const segment = getCurrentViewPanoramaSegment();
        return segment
          ? { x: segment.destX + segment.destWidth / 2, y: ADMIN_BASE_SIZE / 2 }
          : { x: ADMIN_BASE_SIZE / 2, y: ADMIN_BASE_SIZE / 2 };
      };
      const mapPointToCurrentPanorama = (x: number, y: number) => {
        const segment = getCurrentViewPanoramaSegment();
        if (!panoramaModeRef.current || !segment) return { x, y, scale: 1 };
        return {
          x: segment.destX + (x - segment.sourceX) * segment.scale,
          y: (y - segment.sourceY) * segment.scale,
          scale: segment.scale,
        };
      };
      const positionAtSafeAreaCenter = (canvas: any, object: any) => {
        const center = panoramaModeRef.current
          ? getCurrentPanoramaCenter()
          : safeZoneRef.current?.getCenterPoint?.() ?? { x: canvas.getWidth() / 2, y: canvas.getHeight() / 2 };
        object.setPositionByOrigin?.(new fabric.Point(center.x, center.y), 'center', 'center');
        object.set({ left: center.x, top: center.y, originX: 'center', originY: 'center' });
        object.setCoords?.();
      };

      const resolveCurrentViewData = (
        productViews: ProductView[],
        currentViewIndex: number,
        selectedOptionsMap: Record<string, ProductOptionValue>,
      ) => {
        const baseView = productViews[currentViewIndex] || productViews[0];
        const selectedValues = Object.values(selectedOptionsMap).filter(Boolean);
        const logResolvedView = (resolvedView: { mockupUrl: string; printArea: PrintArea | null; printArea3D?: ProductView['printArea3D']; name: string }) => {
          const hasValidPrintArea = Boolean(
            resolvedView.printArea
            && Number(resolvedView.printArea.width) > 0
            && Number(resolvedView.printArea.height) > 0,
          );
          const safeResolvedView = {
            ...resolvedView,
            printArea: hasValidPrintArea ? resolvedView.printArea! : DEFAULT_PANORAMIC_PRINT_AREA,
            ...(!hasValidPrintArea ? { printAreaUnit: 'percent' as const } : {}),
          };


          return safeResolvedView;
        };

        // Sin interacción explícita de opciones, el producto base es la única
        // fuente válida de imagen y zona segura.
        if (selectedValues.length === 0) {
          return logResolvedView({
            mockupUrl: baseView.mockupUrl || (baseView as any).url,
            printArea: baseView.printArea,
            printArea3D: baseView.printArea3D,
            name: baseView.name,
          });
        }

        // Una opción sólo sustituye la vista activa cuando declara una imagen
        // específica para esa vista. Su mockup global nunca cruza de una cara
        // a otra: si falta la configuración, se conserva la vista base.
        for (const value of [...selectedValues].reverse()) {
          const viewsConfig = value.viewsConfig ?? {};
          const normalizedViewName = baseView.name.trim().toLowerCase();
          const configKey = Object.keys(viewsConfig).find((key) =>
            key === baseView.id
            || key.trim().toLowerCase() === baseView.id.trim().toLowerCase()
            || key.trim().toLowerCase() === normalizedViewName,
          );
          const keyedView = configKey ? viewsConfig[configKey] : undefined;
          if (keyedView?.mockupUrl?.trim()) {
            return logResolvedView({
              mockupUrl: keyedView.mockupUrl,
              printArea: keyedView.printArea || baseView.printArea,
              printArea3D: keyedView.printArea3D ?? baseView.printArea3D,
              name: baseView.name,
            });
          }
          if (keyedView?.printArea || keyedView?.printArea3D) {
            return logResolvedView({
              mockupUrl: baseView.mockupUrl,
              printArea: keyedView.printArea ?? baseView.printArea,
              printArea3D: keyedView.printArea3D ?? baseView.printArea3D,
              name: baseView.name,
            });
          }

          const perViewMockup = value.mockupUrls?.[baseView.id]?.trim();
          if (perViewMockup) {
            return logResolvedView({
              mockupUrl: perViewMockup,
              printArea: value.printArea || baseView.printArea,
              printArea3D: baseView.printArea3D,
              name: baseView.name,
            });
          }

          if (value.views && Array.isArray(value.views) && value.views.length > 0) {
            const matchedView = value.views.find(
              (view) => view.viewId === baseView.id,
            ) || value.views.find(
              (view) => view.name.trim().toLowerCase() === baseView.name.trim().toLowerCase(),
            );
            // `null`/cadena vacía significa explícitamente: no sustituir esta
            // cara. Se ignora la variante y se permite el fallback base.
            if (!matchedView || (!matchedView.mockupUrl && !matchedView.printArea && !matchedView.printArea3D)) continue;

            return logResolvedView({
              mockupUrl: matchedView.mockupUrl || baseView.mockupUrl,
              printArea: matchedView.printArea || baseView.printArea,
              printArea3D: matchedView.printArea3D ?? baseView.printArea3D,
              name: baseView.name,
            });
          }
        }


        const selectedVariant = baseView.colorVariants?.find(
          (variant) => variant.id === selectedColorIdsRef.current[baseView.id],
        );
        const selectedColorMockup = selectedVariant?.mockupUrls?.[baseView.id]
          || selectedVariant?.mockupUrl;
        return logResolvedView({
          mockupUrl: selectedColorMockup || baseView.mockupUrl || (baseView as any).url,
          printArea: baseView.printArea,
          printArea3D: baseView.printArea3D,
          name: baseView.name,
        });
      };

      const getBasePercentPrintArea = (view: ProductView): PrintArea => {
        if (!view.printArea || Number(view.printArea.width) <= 0 || Number(view.printArea.height) <= 0) {
          return DEFAULT_PANORAMIC_PRINT_AREA;
        }
        const areaValues = [
          Number(view.printArea.x),
          Number(view.printArea.y),
          Number(view.printArea.width),
          Number(view.printArea.height),
        ];
        const isValidPercentArea = view.printAreaUnit === 'percent'
          && areaValues.every((value) => Number.isFinite(value) && value >= 0 && value <= 100)
          && areaValues[0] + areaValues[2] <= 100
          && areaValues[1] + areaValues[3] <= 100;
        if (isValidPercentArea) {
          return view.printArea;
        }
        // Compatibilidad con el catálogo creado antes de usar porcentajes.
        return {
          x: (view.printArea.x * 100) / ADMIN_BASE_SIZE,
          y: (view.printArea.y * 100) / ADMIN_BASE_SIZE,
          width: (view.printArea.width * 100) / ADMIN_BASE_SIZE,
          height: (view.printArea.height * 100) / ADMIN_BASE_SIZE,
          shape: view.printArea.shape,
          radius: view.printArea.radius,
          polygon: view.printArea.polygon,
        };
      };

      const getPercentPrintArea = (view: ProductView): PrintArea => {
        // `activeOptionPrintArea` sólo pertenece a la cara que tiene abierta
        // el administrador/cliente. Reutilizarla al restaurar otra cara
        // desplaza o recorta mal sus objetos (y puede dejar Espalda vacía).
        if (view.id === currentViewIdRef.current && activeOptionPrintArea) return activeOptionPrintArea;
        const resolvedView = activeProduct.views.find((candidate) => candidate.id === view.id) ?? view;
        return getBasePercentPrintArea(resolvedView);
      };

      const getRenderedPrintArea = (view: ProductView): PrintArea => {
        const area = getPercentPrintArea(view);
        // Recalcular con los límites del mockup evita desfasar la guía cuando
        // una variante rectangular deja márgenes dentro del canvas cuadrado.
        return {
          x: activeMockupBounds.left + (area.x / 100) * activeMockupBounds.width,
          y: activeMockupBounds.top + (area.y / 100) * activeMockupBounds.height,
          width: (area.width / 100) * activeMockupBounds.width,
          height: (area.height / 100) * activeMockupBounds.height,
          // La forma (rect/rounded/ellipse y su polígono libre) es relativa a
          // la caja, así que se hereda tal cual al traducirla al plano del lienzo.
          shape: area.shape,
          radius: area.radius,
          // El polígono se viaja preconvertido: sus nodos, que se persisten en
          // % de la imagen base, pasan a px del plano del lienzo con la MISMA
          // fórmula que la posición de la caja, para que guía y clipPath
          // calcen con el contorno moldeado en el Admin.
          polygon: area.polygon?.map((point) => ({
            x: activeMockupBounds.left + (Number(point.x) / 100) * activeMockupBounds.width,
            y: activeMockupBounds.top + (Number(point.y) / 100) * activeMockupBounds.height,
          })),
        };
      };

      /**
       * Crea la figura Fabric que representa la zona segura: polígono libre
       * (`fabric.Polygon`, la fuente de verdad cuando el admin moldeó nodos),
       * rectángulo clásico (comportamiento histórico cuando `shape` falta),
       * rectángulo con esquinas redondeadas (`rx`/`ry` en px derivados del
       * radio %) u óvalo (`fabric.Ellipse`). Se usa tanto para la guía punteada
       * como para el `clipPath` por objeto: al recortar con la curva, el diseño
       * se ve —y se exporta— con la forma real del producto.
       *
       * `options` permite mezclar los atributos de la guía (trazo verde) sin
       * duplicar la traducción de la caja al plano del lienzo.
       */
      const buildSafeAreaShape = (area: PrintArea, options: Record<string, any> = {}) => {
        const shared = {
          originX: 'left',
          originY: 'top',
          ...options,
        } as any;
        // Polígono de nodos libres: los % de cada nodo se traducen a px con la
        // misma caja ya convertida al plano del lienzo, así la guía y el
        // clipPath calcados sobre el contorno moldeado en el Admin.
        const polygon = Array.isArray(area.polygon) && area.polygon.length >= 3 ? area.polygon : null;
        if (polygon) {
          // `area.polygon` llega ya en px del plano del lienzo (ver
          // `getRenderedPrintArea` / `drawSafeArea`), igual que left/top.
          return new fabric.Polygon(polygon.map((point) => ({ x: Number(point.x), y: Number(point.y) })), shared);
        }
        const shape = area.shape === 'rounded' || area.shape === 'ellipse' ? area.shape : 'rect';
        if (shape === 'ellipse') {
          // En Fabric 5 `rx`/`ry` son los RADIOS de la elipse y el bounding box
          // sigue anclándose en left/top con origen left/top (igual que Rect).
          return new fabric.Ellipse({
            left: area.x,
            top: area.y,
            rx: Math.max(1, area.width / 2),
            ry: Math.max(1, area.height / 2),
            ...shared,
          } as any);
        }
        const radiusPercent = shape === 'rounded'
          ? Math.min(50, Math.max(0, Number(area.radius) || 0))
          : 0;
        return new fabric.Rect({
          left: area.x,
          top: area.y,
          width: area.width,
          height: area.height,
          // Misma semántica que `border-radius` en %: radioX respecto al ancho
          // y radioY respecto al alto de la propia caja.
          rx: radiusPercent > 0 ? (radiusPercent / 100) * area.width : 0,
          ry: radiusPercent > 0 ? (radiusPercent / 100) * area.height : 0,
          ...shared,
        } as any);
      };

      // El panorama es un único lienzo continuo. Las divisiones sólo son guías
      // visuales entre caras: nunca deben recortar un objeto que las atraviesa.
      // Al persistirlo, cada cara recibe la porción que le corresponde y su
      // propio canvas la recorta naturalmente en el borde físico de impresión.
      const applyPanoramaSegmentClip = (object: any) => {
        if (!object || object.isGuide || object.isMockup || object.isDesignBackground) return;
        // Quitar también recortes que hayan quedado serializados desde una
        // sesión anterior: un clip por cara parte imágenes, textos y formas.
        object.set({ clipPath: undefined });
      };

      // Fabric aplica el clipPath por objeto. Así el mockup y la guía siguen
      // visibles completos, mientras que el diseño del usuario sólo aparece
      // dentro del área imprimible sobre el cuerpo del producto.
      const applyPrintAreaClip = (object: any, view = activeView) => {
        // El relleno de la zona segura YA tiene la forma exacta del área
        // imprimible: recortarlo con su propio clipPath es redundante.
        if (!object || object.isGuide || object.isMockup || object.isCropOverlay || object.isSafeAreaBackground) return;
        if (unrestrictedDesignRef.current || panoramaModeRef.current) {
          object.set({ clipPath: undefined });
          return;
        }
        const area = getRenderedPrintArea(view);
        object.set({
          clipPath: buildSafeAreaShape(area, { absolutePositioned: true }),
        });
      };

      const applyPrintAreaClipping = (view = activeView) => {
        canvas.getObjects().forEach((object: any) => applyPrintAreaClip(object, view));
      };
      const setUnrestrictedDesignMode = (enabled: boolean) => {
        if (unrestrictedDesignRef.current === enabled && panoramaModeRef.current) {
          return;
        }
        traceDesignFlow('unrestricted:toggle', { from: unrestrictedDesignRef.current, to: enabled });
        unrestrictedDesignRef.current = enabled;
        const c = fabricCanvasRef.current;
        if (!c) return;
        if (safeZoneRef.current) safeZoneRef.current.set('visible', !enabled && !panoramaModeRef.current);
        c.getObjects().forEach((object: any) => {
          if (object.isGuide || object.isMockup || object.isCropOverlay || object.isDesignBackground) return;
          if (panoramaModeRef.current) applyPanoramaSegmentClip(object);
          else if (enabled) object.set({ clipPath: undefined });
          else applyPrintAreaClip(object);
        });
        c.requestRenderAll();
        if (panoramaModeRef.current) persistPanoramaViews();
        publish3DViewSnapshots();
        scheduleDraftSave();
      };
      unrestrictedToggleRef.current = setUnrestrictedDesignMode;
      const clipAddedDesignObject = (event: any) => {
        const addedObject = event?.target;
        if (addedObject && !addedObject.isGuide && !addedObject.isMockup && !addedObject.isDesignBackground) {
          const occupiedIds = new Set(canvas.getObjects()
            .filter((object: any) => object !== addedObject && !object.isGuide && !object.isMockup)
            .map((object: any) => String(object.id ?? ''))
            .filter(Boolean));
          if (!addedObject.id || occupiedIds.has(String(addedObject.id))) {
            addedObject.id = crypto.randomUUID();
          }
          if (!addedObject.panoramaDesignId) addedObject.panoramaDesignId = addedObject.id;
          traceDesignFlow('object:added', { object: summarizeDesignObjects([addedObject])[0] });
        }
        if (panoramaModeRef.current) {
          const object = addedObject;
          if (!object || object.isGuide || object.isMockup) return;
          const centerX = object.getCenterPoint?.().x ?? Number(object.left) ?? 0;
          const segment = panoramaSegments.find((candidate) => centerX >= candidate.destX && centerX <= candidate.destX + candidate.destWidth)
            ?? panoramaSegments[panoramaSegments.length - 1];
          object.panoramaViewId = object.panoramaViewId || segment?.viewId;
          applyPanoramaSegmentClip(object);
          canvas.bringToFront(object);
          return;
        }
        applyPrintAreaClip(event?.target);
      };

      // Una variante puede usar una imagen diferente para cada cara del
      // producto. Si no existe ese mapa, se conserva su mockup general.
      const getColorMockupUrl = (view: ProductView, color?: ColorVariant): string =>
        color?.mockupUrls?.[view.id] || color?.mockupUrl || view.mockupUrl;

      const fitMockupToCanvas = (img: any) => {
        const naturalWidth = img?._element?.naturalWidth || img.width;
        const naturalHeight = img?._element?.naturalHeight || img.height;
        // Ajustar sobre el plano lógico (no sobre los píxeles del buffer):
        // con fitZoom activo, usar canvas.getWidth() dejaba el mockup más
        // pequeño que el área visible y desplazado hacia arriba-izquierda.
        const { width: canvasWidth, height: canvasHeight } = logicalCanvasSize();
        const scale = Math.min(canvasWidth / naturalWidth, canvasHeight / naturalHeight);
        const renderedWidth = naturalWidth * scale;
        const renderedHeight = naturalHeight * scale;
        activeMockupBounds = {
          left: (canvasWidth - renderedWidth) / 2,
          top: (canvasHeight - renderedHeight) / 2,
          width: renderedWidth,
          height: renderedHeight,
        };
        img.set({
          originX: 'center',
          originY: 'center',
          left: canvasWidth / 2,
          top: canvasHeight / 2,
          scaleX: scale,
          scaleY: scale,
          selectable: false,
          evented: false,
          // El mockup se excluye del JSON exportado, del PNG de imprenta y de
          // la interactividad; es únicamente la base visual fija del escenario.
          excludeFromExport: true,
          isMockup: true,
          lockMovementX: true,
          lockMovementY: true,
          lockScalingX: true,
          lockScalingY: true,
          lockRotation: true,
          hasControls: false,
          hasBorders: false,
          // Sombra suave tipo "drop-shadow-2xl": da profundidad 3D al producto
          // sobre el fondo del Canvas (nivel Zazzle). `nonScaling` mantiene el
          // blur constante aunque el mockup escale con el zoom-to-fit.
          shadow: new fabric.Shadow({
            color: 'rgba(15, 23, 42, 0.30)',
            blur: 40,
            offsetX: 0,
            offsetY: 18,
            nonScaling: true,
          }),
        });

      };

      const loadProductMockup = async (view: ProductView, mockupUrlOverride?: string) => {
        // El panorama representa únicamente el arte imprimible. No iniciar ni
        // aceptar cargas de mockup mientras está activo.
        if (panoramaModeRef.current) return;
        currentLoadRequestId.current += 1;
        const requestId = currentLoadRequestId.current;
        const selectedVariant = view.colorVariants?.find(
          (variant) => variant.id === selectedColorIdsRef.current[view.id],
        );
        const rawMockupUrl = mockupUrlOverride || getColorMockupUrl(view, selectedVariant);
        const mockupUrl = resolveImageUrl(rawMockupUrl ?? '');
        const renderToken = ++currentRenderToken;

        return new Promise<void>((resolve) => {
          const finishLoad = () => {
            if (requestId !== currentLoadRequestId.current) {
              resolve();
              return;
            }
            canvas.requestRenderAll();
            resolve();
          };

          const applyMockupImage = async (img: any) => {
            try {
            if (requestId !== currentLoadRequestId.current || renderToken !== currentRenderToken) {

                resolve();
                return;
              }
              if (panoramaModeRef.current) {
                resolve();
                return;
              }

              if (!img || !img.width || !img.height) {
                console.error(`❌ Error al cargar la imagen del mockup en la ruta: ${mockupUrl}`);
                activeMockupBounds = { left: 0, top: 0, ...logicalCanvasSize() };
                drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(view));
                return;
              }


              const rawWidth = img.width;
              const rawHeight = img.height;


              const mockupScale = Math.min(ADMIN_BASE_SIZE / rawWidth, ADMIN_BASE_SIZE / rawHeight);


              img.set({
                lockMovementX: true,
                lockMovementY: true,
                lockScalingX: true,
                lockScalingY: true,
                lockRotation: true,
              });
              fitMockupToCanvas(img);

              // El mockup se añade como objeto fijo al escenario (no como
              // backgroundImage). Así el "zoom to fit" escala proporcionalmente
              // el mockup, la guía de la zona segura y el clipPath por igual, y
              // la imagen del producto siempre queda superpuesta al cuerpo del
              // teléfono sin quedar descuadrada por el viewport.
              //
              // Se elimina el mockup previo (mismo flag) y se re-inserta al
              // fondo para que nunca tape el área imprimible ni los objetos.
              canvas.getObjects()
                .filter((obj: any) => obj?.isMockup)
                .forEach((obj: any) => canvas.remove(obj));

              // Flag propio para que guías/interactividad/exportación reconozcan
              // el mockup como base fija y no lo traten como objeto de usuario.
              // `isProductImage` es el alias canónico pedido para la exclusión
              // en el guardado de plantillas.
              (img as any).isMockup = true;
              (img as any).isProductImage = true;
              (img as any).excludeFromExport = true;
              // Fabric emite `object:added` dentro de add(). Marcar la imagen
              // antes evita que clipAddedDesignObject le asigne identidad de
              // diseño o aplique el recorte imprimible como si fuera arte.
              canvas.add(img);
              img.sendToBack();


              setupSafeAreaAndClipping(view);
              canvas.renderAll();
              canvas.requestRenderAll();
            } catch (err) {
              console.error(`❌ Error al decodificar el mockup: ${mockupUrl}`, err);
              activeMockupBounds = { left: 0, top: 0, ...logicalCanvasSize() };
              drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(view));
              canvas.requestRenderAll();
            } finally {
              finishLoad();
            }
          };

          canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);
          // En vez de forzar zoom=1, re-aplicamos el "zoom to fit" para que el
          // mockup y la zona segura queden proporcionados al contenedor.
          fitCanvasToContainer();
          canvas.setBackgroundImage(null, () => canvas.requestRenderAll());

          if (!mockupUrl) {
            activeMockupBounds = { left: 0, top: 0, ...logicalCanvasSize() };
            drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(view));
            finishLoad();
            return;
          }

          try {


            const imageResult = (fabric.Image.fromURL as any)(
              mockupUrl,
              (img: any) => {
                if (requestId !== currentLoadRequestId.current) {
                  resolve();
                  return;
                }
                void applyMockupImage(img);
              },
              { crossOrigin: 'anonymous' },
            );

            if (imageResult && typeof imageResult.then === 'function') {
              imageResult
                .then((img: any) => {
                  if (requestId !== currentLoadRequestId.current) {
                    resolve();
                    return;
                  }
                  void applyMockupImage(img);
                })
                .catch((err: unknown) => {
                  console.error(`❌ Error al cargar el mockup con Promise: ${mockupUrl}`, err);
                  activeMockupBounds = { left: 0, top: 0, ...logicalCanvasSize() };
                  drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(view));
                  canvas.requestRenderAll();
                  finishLoad();
                });
            }
          } catch (err) {
            console.error(`❌ Error al iniciar la carga del mockup: ${mockupUrl}`, err);
            drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(view));
            canvas.requestRenderAll();
            finishLoad();
          }
        });
      };

      // Punto único para cargar una vista resuelta en Fabric. La URL nunca se
      // vuelve a deducir desde color/base después de que el resolver decide.
      const loadResolvedViewBackground = async (
        view: ProductView,
        resolvedView: { mockupUrl: string; printArea: PrintArea; printArea3D?: ProductView['printArea3D']; name?: string },
      ) => {
        const resolvedCanvasView: ProductView = {
          ...view,
          mockupUrl: resolvedView.mockupUrl,
          printArea: resolvedView.printArea,
          printArea3D: resolvedView.printArea3D ?? view.printArea3D,
          printAreaUnit: 'percent',
        };
        activeView = resolvedCanvasView;


        await loadProductMockup(resolvedCanvasView, resolvedView.mockupUrl);
        setupSafeAreaAndClipping(resolvedCanvasView);
        // NO mover diseños al recargar el fondo: la zona segura de una
        // variante puede ser menor y el clamp destructivo desalinearía el
        // diseño al volver a "Estándar". El clipPath ya recorta lo visible.
        const c = fabricCanvasRef.current;
        if (c) {
          c.requestRenderAll();
        }
      };

      refreshResolvedMockupRef.current = (viewId, options, product) => {
        if (panoramaModeRef.current) return;
        const view = product.views.find((item) => item.id === viewId) ?? activeProduct.views.find((item) => item.id === viewId);
        if (!view || !fabricCanvasRef.current) return;

        const viewIndex = Math.max(0, baseProductViews.findIndex((item) => item.id === view.id));
        const resolvedView = resolveCurrentViewData(baseProductViews, viewIndex, options);
        activeOptionSelections = options;
        activeView = {
          ...view,
          mockupUrl: resolvedView.mockupUrl,
          printArea: resolvedView.printArea,
          printArea3D: resolvedView.printArea3D ?? view.printArea3D,
          printAreaUnit: 'percent',
        };
        setCurrentMockupUrl(resolvedView.mockupUrl);
        setCurrentPrintArea(resolvedView.printArea);
        void loadResolvedViewBackground(activeView, resolvedView);
      };

      /**
       * Sustituye exclusivamente el fondo del mockup. El lienzo y sus objetos
       * no se limpian ni se reescalan, por lo que el diseño del cliente se
       * conserva exactamente en la misma posición al cambiar de color.
       */
      // Manejador de variantes: reemplaza sólo el mockup de Fabric.
      const handleProductColorChange = async (variant: ColorVariant) => {

        setSelectedColor(variant);
        const c = fabricCanvasRef.current;
        const nextSelectedColors = activeProduct.views.reduce<Record<string, string>>(
          (colors, view) => ({ ...colors, [view.id]: variant.id }),
          { ...selectedColorIdsRef.current },
        );
        selectedColorIdsRef.current = nextSelectedColors;
        setSelectedColorIds(nextSelectedColors);
        const mockupUrl = getColorMockupUrl(activeView, variant);
        const renderToken = ++currentRenderToken;


        if (!mockupUrl) {
          console.error('❌ ERROR: color.mockupUrl está vacío o indefinido', { variant, viewId: activeView.id });
          return;
        }
        if (!c) {
          console.error('❌ ERROR: el canvas de Fabric no está disponible');
          return;
        }


        try {
          await loadProductMockup(activeView, mockupUrl);
          if (renderToken !== currentRenderToken) {

            return;
          }

          applyPrintAreaClipping(activeView);
          c.renderAll();
          c.requestRenderAll();


        } catch (err) {
          console.error('❌ Error al cambiar el mockup de color:', err);
        }
      };

      // Sincroniza un único estado de variante con las vistas que ve React y
      // con la vista que utiliza Fabric. Así las miniaturas nunca quedan con
      // el mockup anterior al cambiar una opción.
      const syncEditorWithVariant = (selections: Record<string, ProductOptionValue>, preferredValue?: ProductOptionValue) => {


        activeOptionSelections = selections;
        const currentViewIndex = Math.max(0, baseProductViews.findIndex((view) => view.id === currentViewIdRef.current));
        const selectedValues = Object.values(selections);
        const optionWithViews = selectedValues.find((value) => value?.views && Array.isArray(value.views) && value.views.length > 0);
        const resolvedCurrentView = resolveCurrentViewData(baseProductViews, currentViewIndex, selections);

        // La misma regla resolutora alimenta la lista completa de vistas. Se
        // reconstruye desde base en cada cambio, evitando arrastrar URLs de
        // una variante anterior a Frente/Espalda.
        const nextViews = baseProductViews.map((baseView, index) => {
          const resolvedView = resolveCurrentViewData(baseProductViews, index, selections);
          const dynamicView = optionWithViews?.views?.find(
            (view) => view.viewId === baseView.id || view.name === baseView.name,
          ) || optionWithViews?.views?.[index];
          return {
            ...baseView,
            ...resolvedView,
            // Sólo una zona específica de la variante está en porcentajes;
            // si falta, se conserva la unidad de la vista base de esta cara.
            printAreaUnit: dynamicView?.printArea ? 'percent' as const : resolvedView.printAreaUnit ?? baseView.printAreaUnit,
          };
        });

        activeProduct = { ...activeProduct, views: nextViews };
        activeView = getView(currentViewIdRef.current);
        if (activeView.id !== currentViewIdRef.current) {
          currentViewIdRef.current = activeView.id;
          setCurrentViewId(activeView.id);
        }
        // Una variante con `views` ya incluye su propia zona por cara; para
        // una variante global se usa su printArea opcional.
        activeOptionPrintArea = null;
        setProductViews(nextViews);


        return { mockupUrl: resolvedCurrentView.mockupUrl, printArea: resolvedCurrentView.printArea };
      };

      // Las opciones pueden ofrecer mockup y zona segura propios. Si el valor
      // no define `printArea`, se restaura de forma explícita la zona base.
      handleOptionMockup = (event: Event) => {
        const detail = (event as CustomEvent<{
          optionId?: string;
          optionValue?: ProductOptionValue;
          selections?: Record<string, ProductOptionValue>;
          mockupUrl?: string;
          printArea?: PrintArea;
          viewId?: string;
        }>).detail;
        const c = fabricCanvasRef.current;
        if (!c) return;

        const incomingSelections = detail?.selections ?? {};
        activeOptionSelections = incomingSelections;
        setSelectedOptions(incomingSelections);
        const incomingMockupUrl = resolveImageUrl(detail?.mockupUrl?.trim() ?? '');
        const incomingPrintArea = detail?.printArea ?? null;
        const incomingViewId = detail?.viewId ?? currentViewIdRef.current ?? activeView.id;

        if (detail?.optionId !== 'standard' && incomingMockupUrl) {
          const targetView = getView(incomingViewId) || activeView;
          const renderToken = ++currentRenderToken;
          activeOptionPrintArea = incomingPrintArea ?? null;
          activeView = targetView;
          currentViewIdRef.current = targetView.id;
          setCurrentViewId(targetView.id);

          void loadProductMockup(targetView, incomingMockupUrl).then(() => {
            if (renderToken !== currentRenderToken) {

              return;
            }
            if (panoramaModeRef.current) return;
            setupSafeAreaAndClipping(targetView);
            // NO re-clampar posiciones en bloque al cambiar de opción: eso
            // MOVERÍA permanentemente el diseño del usuario hacia la zona de
            // la opción y, al regresar a "Estándar", las piezas ya no
            // coincidirían con lo diseñado. El clipPath de
            // `setupSafeAreaAndClipping` ya oculta lo que queda fuera; el
            // clamp solo actúa al arrastrar/transformar (listeners de
            // object:moving/scaled/rotating), decisión del usuario.
            c.renderAll();
            c.requestRenderAll();

          });
          return;
        }

        const optionValue = detail?.optionValue;
        if (!optionValue) {
          const currentViewIndex = Math.max(0, baseProductViews.findIndex((view) => view.id === currentViewIdRef.current));
          const baseView = baseProductViews[currentViewIndex] || baseProductViews[0];
          const baseResolvedView = resolveCurrentViewData(baseProductViews, currentViewIndex, {});


          activeOptionSelections = {};
          activeOptionPrintArea = null;
          syncEditorWithVariant({});
          setSelectedOptions({});
          void loadResolvedViewBackground(baseView, baseResolvedView);
          return;
        }
        const selectedOptionId = detail.optionId ?? optionValue.id;
        const { [selectedOptionId]: _previousValue, ...otherSelections } = activeOptionSelections;
        const selections = detail.selections ?? { ...otherSelections, [selectedOptionId]: optionValue };
        setSelectedOptions(selections);
        const synced = syncEditorWithVariant(selections, optionValue);
        if (!synced) return;
        const mockupUrl = synced.mockupUrl;
        const renderToken = ++currentRenderToken;


        if (!mockupUrl) {
          activeOptionPrintArea = null;
          setupSafeAreaAndClipping(activeView);
          // Sin clamp masivo: ver comentario en la ruta del mockup de opción
          // (mover el diseño aquí lo desalinearía al volver a Estándar).
          c.requestRenderAll();
          return;
        }
        activeOptionPrintArea = synced.printArea ?? null;
        void loadProductMockup(activeView, mockupUrl).then(() => {
          if (renderToken !== currentRenderToken) {

            return;
          }
          setupSafeAreaAndClipping(activeView);
          // Sin clamp masivo (ver nota en handleOptionMockup): la zona de la
          // variante solo recorta visualmente, jamás mueve el diseño.
          c.renderAll();
          c.requestRenderAll();

        });
      };

      handleOptionsChanged = (event: Event) => {
        const detail = (event as CustomEvent<{ selections?: Record<string, ProductOptionValue | string> }>).detail;
        const rawSelections = detail?.selections ?? {};
        // OptionsPanel heredado emite ids de texto y posteriormente emite el
        // evento completo `option-mockup`. No intentes resolver esos ids como
        // objetos de variante: espera el evento completo para no perder views.
        if (Object.values(rawSelections).some((value) => typeof value === 'string')) return;
        const nextSelections = rawSelections as Record<string, ProductOptionValue>;
        activeOptionSelections = nextSelections;
        setSelectedOptions(nextSelections);

        if (Object.keys(nextSelections).length === 0) {
          const currentViewIndex = Math.max(0, baseProductViews.findIndex((view) => view.id === currentViewIdRef.current));
          const baseView = baseProductViews[currentViewIndex] || baseProductViews[0];
          const baseResolvedView = resolveCurrentViewData(baseProductViews, currentViewIndex, {});


          activeOptionPrintArea = null;
          syncEditorWithVariant({});
          if (fabricCanvasRef.current && baseView) void loadResolvedViewBackground(baseView, baseResolvedView);
          return;
        }

        const currentViewIndex = Math.max(0, baseProductViews.findIndex((view) => view.id === currentViewIdRef.current));
        const synced = syncEditorWithVariant(nextSelections);
        const resolvedView = synced ?? resolveCurrentViewData(baseProductViews, currentViewIndex, nextSelections);
        // La actualización del estado y la imagen deben ser atómicas desde la
        // perspectiva del editor: Fabric recibe de inmediato el fondo que el
        // resolver acaba de escoger para la vista activa.
        if (fabricCanvasRef.current && activeView) {
          void loadResolvedViewBackground(activeView, resolvedView);
        }
      };

      const drawSafeArea = (canvasWidth: number, canvasHeight: number, printArea: PrintArea) => {
        // Zona de diseño seguro (caja punteada verde). Invisible para el puntero del
        // mouse: selectable/evented = false y enviada al fondo (sendToBack) para que
        // nunca tape ni bloquee los textos/imágenes agregados por el usuario.
        const c = fabricCanvasRef.current;
        if (!c || !printArea) return;

        // Eliminar guías/zonas de diseño previas
        const oldGuides = c.getObjects().filter((obj: any) => obj.isGuideLine);
        oldGuides.forEach((g: any) => c.remove(g));

        // La traducción se hace sobre el plano lógico unificado, no sobre el
        // rectángulo visible del PNG contenido dentro de él.
        // Debe usar el mismo rectángulo que el clipPath y la alineación.
        // El mockup puede dejar márgenes dentro del canvas (por ejemplo, una
        // funda vertical), así que calcularlo sobre 800×800 desplazaba la guía.
        const renderedArea = {
          x: activeMockupBounds.left + (Number(printArea.x) / 100) * activeMockupBounds.width,
          y: activeMockupBounds.top + (Number(printArea.y) / 100) * activeMockupBounds.height,
          width: (Number(printArea.width) / 100) * activeMockupBounds.width,
          height: (Number(printArea.height) / 100) * activeMockupBounds.height,
          shape: printArea.shape,
          radius: printArea.radius,
          // Nodos en px del plano del lienzo (misma conversión que arriba),
          // para que la guía punteada siga exactamente el contorno libre.
          polygon: printArea.polygon?.map((point) => ({
            x: activeMockupBounds.left + (Number(point.x) / 100) * activeMockupBounds.width,
            y: activeMockupBounds.top + (Number(point.y) / 100) * activeMockupBounds.height,
          })),
        };
        const logicalSize = logicalCanvasSize();
        (window as any).__editorPrintArea = {
          left: renderedArea.x,
          top: renderedArea.y,
          width: renderedArea.width,
          height: renderedArea.height,
          canvasWidth: logicalSize.width,
          canvasHeight: logicalSize.height,
          surface3D: activeView?.printSurface3DMode === 'custom' ? activeView.printSurface3D : undefined,
          surface3DMode: activeView?.printSurface3DMode,
          designBackground: designBackgroundColorsRef.current[activeView?.id ?? ''] ?? 'transparent',
          shape: renderedArea.shape,
          radius: renderedArea.radius,
          polygon: renderedArea.polygon,
          viewIndex: Math.max(0, baseProductViews.findIndex((view) => view.id === activeView?.id)),
          viewCount: Math.max(1, baseProductViews.length),
          viewId: activeView?.id,
          viewName: activeView?.name,
          printArea3D: activeView?.printArea3D,
        };
        const printAreasByView = (window as any).__editorPrintAreasByView ?? {};
        printAreasByView[activeView?.id ?? ''] = (window as any).__editorPrintArea;
        (window as any).__editorPrintAreasByView = printAreasByView;
        window.dispatchEvent(new CustomEvent('editor:print-area-changed', {
          detail: (window as any).__editorPrintArea,
        }));
        // La guía se dibuja con la MISMA figura que el clipPath (rectángulo,
        // esquinas redondeadas u óvalo), para que lo que el cliente ve recortado
        // coincida exactamente con la línea punteada verde.
        const safeZone = buildSafeAreaShape(renderedArea as PrintArea, {
          fill: 'rgba(34, 197, 94, 0.05)',
          stroke: '#22c55e',
          strokeDashArray: [6, 6],
          strokeWidth: 2,
          // Oculta por defecto: la guía sólo aparece mientras el usuario
          // interactúa con el lienzo (ver flashGuides más abajo).
          opacity: 0,
          // PROPIEDADES CLAVE PARA QUE NO BLOQUEE EL MOUSE:
          selectable: false,
          evented: false,
          visible: !unrestrictedDesignRef.current,
          lockMovementX: true,
          lockMovementY: true,
          lockScalingX: true,
          lockScalingY: true,
          lockRotation: true,
          isGuideLine: true,
          hasControls: false,
          hasBorders: false,
          excludeFromExport: true,
        });

        // Marcar como guía para excluirla de saveState/ensureObjectsInteractable
        (safeZone as any).isGuideLine = true;
        (safeZone as any).isGuide = true;

        safeZoneRef.current = safeZone;
        c.add(safeZone);

        // ── Relleno impreso de la Zona Segura ───────────────────────────────
        // Clon del MISMO vector (Rect, Rect redondeado, Elipse o Polygon) que
        // sirve de guía, pero SIN trazo y siempre opaco: es el objeto que la
        // barra "Fondo" colorea con `set('fill', color)` (ver
        // setDesignBackground). Va separado de la guía punteada porque la
        // guía se desvanece a opacity 0 al dejar de interactuar, y el color
        // elegido debe permanecer visible. Lleva `isDesignBackground` para
        // quedar excluido del historial, borradores y plantillas, y a la vez
        // incluido en los archivos de impresión.
        c.getObjects()
          .filter((obj: any) => obj?.isSafeAreaBackground)
          .forEach((obj: any) => c.remove(obj));
        const safeAreaBackground = buildSafeAreaShape(renderedArea as PrintArea, {
          // Transparente por defecto para que el mockup siga visible debajo.
          // Sólo se rellena cuando el cliente elige un fondo impreso.
          fill: 'transparent',
          selectable: false,
          evented: false,
          lockMovementX: true,
          lockMovementY: true,
          lockScalingX: true,
          lockScalingY: true,
          lockRotation: true,
          hasControls: false,
          hasBorders: false,
          isSafeAreaBackground: true,
          isDesignBackground: true,
        });
        safeAreaBackgroundRef.current = safeAreaBackground;
        c.add(safeAreaBackground);

        // Orden de capas (de fondo a frente):
        //   mockup → relleno de zona segura → guía punteada → arte del usuario.
        // Cada sendToBack re-ubica el objeto al índice 0, así que llamándolos
        // en orden inverso queda la pila exacta de arriba. El relleno NUNCA
        // tapa textos, imágenes ni stickers del cliente.
        c.sendToBack(safeZone);
        c.sendToBack(safeAreaBackground);
        // El mockup base se mantiene SIEMPRE en el fondo, por debajo de la zona
        // segura, para que el rectángulo punteado verde marque la zona imprimible
        // sobre el teléfono (y no al revés). Esto aplica a todas las rutas.
        c.getObjects()
          .filter((obj: any) => obj?.isMockup)
          .forEach((obj: any) => c.sendToBack(obj));
        applyPrintAreaClipping(activeView);
        c.requestRenderAll();
      };

      // ── Guías visibles sólo durante la interacción ──────────────────────
      // La zona segura punteada se muestra cuando el usuario toca/mueve objetos
      // en el lienzo y se desvanece tras 1.5s sin actividad (vista limpia tipo
      // Zazzle cuando se observan las vistas previas finales).
      let guideHideTimer: ReturnType<typeof setTimeout> | null = null;
      const setGuidesOpacity = (opacity: number) => {
        const c = fabricCanvasRef.current;
        if (!c || unrestrictedDesignRef.current || panoramaModeRef.current) return;
        c.getObjects()
          .filter((obj: any) => obj?.isGuideLine)
          .forEach((obj: any) => obj.set('opacity', opacity));
        c.requestRenderAll();
      };
      const flashGuides = () => {
        if (unrestrictedDesignRef.current || panoramaModeRef.current) return;
        setGuidesOpacity(1);
        if (guideHideTimer) clearTimeout(guideHideTimer);
        guideHideTimer = setTimeout(() => setGuidesOpacity(0), 1500);
      };
      // Interacción: cualquier toque, arrastre, redimensionado o cambio de
      // selección vuelve a encender la guía.
      canvas.on('mouse:down', flashGuides);
      canvas.on('object:moving', flashGuides);
      canvas.on('object:scaling', flashGuides);
      canvas.on('object:rotating', flashGuides);
      canvas.on('object:modified', flashGuides);
      canvas.on('selection:created', flashGuides);
      canvas.on('selection:updated', flashGuides);
      canvas.on('selection:cleared', flashGuides);

      // El fondo impreso es un relleno que vive EXCLUSIVAMENTE en el vector de
      // la Zona Segura: a diferencia de la guía, permanece visible, viaja a la
      // exportación y se guarda por cada vista.
      //
      // Relleno sólido, transparente o degradado en coordenadas locales de la
      // figura de la zona segura (Rect, Rect redondeado, Elipse o Polygon).
      const buildFabricBackgroundFill = (
        background: DesignBackground,
        width: number,
        height: number,
      ): string | fabric.Gradient => {
        if (background.kind === 'solid') return background.color;
        if (background.kind === 'transparent') return 'transparent';
        const colorStops = background.stops.map((stop) => ({
          offset: Math.min(1, Math.max(0, Number(stop.offset) || 0)),
          color: stop.color,
        }));
        if (colorStops.length === 0) return '#ffffff';
        if (background.kind === 'radial') {
          return new fabric.Gradient({
            type: 'radial',
            coords: {
              x1: width / 2,
              y1: height * 0.4,
              r1: 0,
              x2: width / 2,
              y2: height * 0.4,
              r2: Math.hypot(width / 2, height * 0.6),
            },
            colorStops,
          } as any);
        }
        // Ángulo estilo CSS: 0deg sube, 90deg va a la derecha, 180deg baja.
        const angle = (background.angle * Math.PI) / 180;
        const dx = Math.sin(angle);
        const dy = -Math.cos(angle);
        const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
        return new fabric.Gradient({
          type: 'linear',
          coords: {
            x1: width / 2 - dx * half,
            y1: height / 2 - dy * half,
            x2: width / 2 + dx * half,
            y2: height / 2 + dy * half,
          },
          colorStops,
        } as any);
      };

      const buildPrintAreaBackgroundFill = (background: DesignBackground, width: number, height: number) =>
        background.kind === 'transparent'
          ? 'transparent'
          : buildFabricBackgroundFill(background, width, height);

      // Rectángulo de fondo de un segmento en el lienzo 360. Cada cara tiene
      // su propio relleno (equivalente al vector de la Zona Segura en modo
      // individual) para que el color elegido en la barra "Fondo" se pinte
      // también en el mockup, no sólo en la textura 3D. Lleva
      // `isPanoramaBackground` (para que setDesignBackground lo localice) e
      // `isDesignBackground` (excluido de historial, borradores y datos por
      // vista; incluido en la exportación de impresión).
      const ensurePanoramaBackgroundRect = (viewId: string) => {
        const c = fabricCanvasRef.current;
        const segment = panoramaSegments.find((item) => item.viewId === viewId);
        if (!c || !segment) return null;
        const existing = c
          .getObjects()
          .find((object: any) => object?.isPanoramaBackground && object.panoramaViewId === viewId);
        if (existing) return existing;
        const storedValue = designBackgroundColorsRef.current[viewId] ?? 'transparent';
        const rect = new fabric.Rect({
          left: segment.destX,
          top: 0,
          width: segment.destWidth,
          height: ADMIN_BASE_SIZE,
          originX: 'left',
          originY: 'top',
          fill: buildPrintAreaBackgroundFill(decodeDesignBackground(storedValue), segment.destWidth, ADMIN_BASE_SIZE),
          selectable: false,
          evented: false,
          hasControls: false,
          hasBorders: false,
          lockMovementX: true,
          lockMovementY: true,
          lockScalingX: true,
          lockScalingY: true,
          lockRotation: true,
          isPanoramaBackground: true,
          isDesignBackground: true,
          panoramaViewId: viewId,
        } as any);
        // Los listeners de object:added llevan el objeto nuevo al frente; el
        // fondo debe quedar POR DETRÁS del arte del usuario y de las guías.
        // El guard isUpdatingHistory evita que este alta empuje una entrada
        // duplicada al historial de deshacer.
        const wasUpdatingHistory = isUpdatingHistory.current;
        isUpdatingHistory.current = true;
        try {
          c.add(rect);
          c.sendToBack(rect);
        } finally {
          isUpdatingHistory.current = wasUpdatingHistory;
        }
        return rect;
      };

      // El color elegido en la barra "Fondo" se aplica EXCLUSIVAMENTE al
      // vector de la Zona Segura (safeAreaBackgroundRef): el fondo global del
      // canvas NUNCA se pinta (permanece 'transparent'), de modo que la
      // imagen base del producto/termo no queda tapada por un cuadrado.
      const setDesignBackground = (rawValue: string, view = activeView) => {
        const c = fabricCanvasRef.current;
        if (!c || !view) return;

        // 1) FONDO GLOBAL DEL CANVAS: siempre transparente. Se refuerza en
        //    cada aplicación por si un borrador o versión previa lo dejó
        //    pintado (canvas.setBackgroundColor(null) equivalent).
        c.backgroundColor = 'transparent';

        // Acepta hex, 'transparent' o el JSON de un degradado (ver
        // designBackground.ts). El valor normalizado viaja al estado y al ref
        // de vistas para seguir sobreviviendo a cambios de cara/opción.
        const background = decodeDesignBackground(rawValue);
        const normalizedValue = encodeDesignBackground(background);
        designBackgroundColorsRef.current = {
          ...designBackgroundColorsRef.current,
          [view.id]: normalizedValue,
        };
        setDesignBackgroundColor(normalizedValue);
        const viewAreas = (window as any).__editorPrintAreasByView ?? {};
        if (viewAreas[view.id]) {
          viewAreas[view.id] = { ...viewAreas[view.id], designBackground: normalizedValue };
          if (view.id === currentViewIdRef.current) {
            (window as any).__editorPrintArea = viewAreas[view.id];
            window.dispatchEvent(new CustomEvent('editor:print-area-changed', { detail: viewAreas[view.id] }));
          }
        }
        window.dispatchEvent(new CustomEvent('editor:design-background-changed', {
          detail: { viewId: view.id, designBackground: normalizedValue },
        }));

        if (panoramaModeRef.current) {
          // Find-or-create: si el segmento aún no tiene rectángulo de fondo
          // se crea con el color ya guardado en el ref (recién actualizado).
          const panoramaBackground = ensurePanoramaBackgroundRect(view.id);
          if (panoramaBackground) {
            panoramaBackground.set('fill', buildPrintAreaBackgroundFill(background, panoramaBackground.width ?? 0, panoramaBackground.height ?? 0));
            c.requestRenderAll();
          }
          return;
        }

        // 2) APLICAR EL COLOR ÚNICAMENTE A LA ZONA SEGURA: el único objetivo
        //    intervenido es el vector gemelo de la guía punteada
        //    (buildSafeAreaShape). Recibe 'fill' = color sólido, 'transparent'
        //    para la opción "Ninguno / Transparente" (diagonal roja), o un
        //    fabric.Gradient para los degradados. Si la zona aún no existe
        //    (mockup cargando), el valor queda guardado en el ref y
        //    setupSafeAreaAndClipping lo reaplica en cuanto drawSafeArea la
        //    dibuja.
        const safeAreaBackground = safeAreaBackgroundRef.current;
        if (!safeAreaBackground || !c.getObjects().includes(safeAreaBackground)) {
          c.renderAll();
          return;
        }
        safeAreaBackground.set(
          'fill',
          buildPrintAreaBackgroundFill(
            background,
            safeAreaBackground.width ?? 0,
            safeAreaBackground.height ?? 0,
          ),
        );

        // 3) MANTENER EL ORDEN DE CAPAS (Z-INDEX): el relleno se re-ubica en
        //    el fondo de la zona — mockup (base) → relleno → guía punteada →
        //    arte del usuario — para que NUNCA tape textos, imágenes ni
        //    stickers agregados por el cliente. La guía punteada queda por
        //    encima del relleno porque no se movió del resto de la pila.
        c.sendToBack(safeAreaBackground);
        c.getObjects()
          .filter((obj: any) => obj?.isMockup)
          .forEach((obj: any) => c.sendToBack(obj));

        // 4) Refresco inmediato de la vista.
        c.renderAll();
      };

      const handleDesignBgColorChange = (color: string) => setDesignBackground(color);

      const setupSafeAreaAndClipping = (view: ProductView) => {
        activeView = view;
        drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(view));
        setDesignBackground(designBackgroundColorsRef.current[view.id] ?? 'transparent', view);
        applyPrintAreaClipping(view);
      };

      // Restringe los objetos del usuario para que no se dibujen fuera del printArea
      // Para zonas con forma ('rounded'/'ellipse') la sujeción sigue siendo la
      // CAJA envolvente (igual que en Zazzle): la curva recorta lo visible y lo
      // exportado vía `clipPath`, pero nunca empuja objetos de forma impredecible
      // en las esquinas, así arrastrar sigue siendo estable.
      const clampToPrintArea = (obj: any) => {
        if (!obj || obj.isGuide || obj.isMockup || !activeView || unrestrictedDesignRef.current || panoramaModeRef.current) return;
        const area = getRenderedPrintArea(activeView);
        const left = area.x;
        const top = area.y;
        const right = area.x + area.width;
        const bottom = area.y + area.height;

        let bound = { left: obj.left || 0, top: obj.top || 0, width: obj.width || 0, height: obj.height || 0 };
        if (typeof obj.getBoundingRect === 'function') {
          // `true` = coordenadas ABSOLUTAS (sin viewport transform/zoom). Sin
          // esto, con zoom ≠ 1 el rect parece desplazado y el clamp empuja el
          // objeto hacia la derecha en cada frame del arrastre.
          const br = obj.getBoundingRect(true);
          bound = { left: br.left, top: br.top, width: br.width, height: br.height };
        }
        // `getBoundingRect()` usa la esquina visual, mientras que `left/top`
        // dependen del origin del objeto (los nuevos se crean centrados). Se
        // corrige por delta para no sobrescribir la posición con coordenadas
        // de otro sistema durante cada frame del arrastre.
        const clampedLeft = Math.min(Math.max(bound.left, left), Math.max(left, right - bound.width));
        const clampedTop = Math.min(Math.max(bound.top, top), Math.max(top, bottom - bound.height));
        obj.set({
          left: (obj.left || 0) + (clampedLeft - bound.left),
          top: (obj.top || 0) + (clampedTop - bound.top),
        });
      };

      const showImageScaleControls = (event: any) => {
        const selectedObjects = event?.selected ?? (event?.target ? [event.target] : []);
        selectedObjects.forEach((object: any) => {
          if (String(object?.type).toLowerCase() !== 'image') return;
          applyAspectSafeControls(object);
          object.setCoords?.();
        });
      };
      let lastImageScaleDiagnosticAt = 0;
      const logImageScaleDiagnostic = (object: any, phase: 'drag' | 'end') => {
        if (!object || String(object.type).toLowerCase() !== 'image') return;
        const now = Date.now();
        if (phase === 'drag' && now - lastImageScaleDiagnosticAt < 250) return;
        lastImageScaleDiagnosticAt = now;
        const element = object.getElement?.();
        const naturalWidth = Number(element?.naturalWidth || element?.width || object.width || 0);
        const naturalHeight = Number(element?.naturalHeight || element?.height || object.height || 0);
        const scaleX = Number(object.scaleX || 0);
        const scaleY = Number(object.scaleY || 0);
        const transform = (canvas as any)._currentTransform;


      };

      const snapshotCurrentObjects = () => {
        const c = fabricCanvasRef.current;
        if (!c) return '[]';
        // Serializar directamente los objetos de diseño evita que Fabric
        // omita imágenes/capas que estén marcadas como excludeFromExport por
        // flujos auxiliares del mockup. Las guías y fondos se reconstruyen.
        const usedIds = new Set<string>();
        const objects = c.getObjects()
          .filter((object: any) => !object.isMockup && !object.isGuide && !object.isGuideLine
            && !object.isCropOverlay && !object.isDesignBackground && !object.isPanoramaBackground)
          .map((object: any) => {
            let id = String(object.id ?? '');
            if (!id || usedIds.has(id)) id = crypto.randomUUID();
            object.id = id;
            usedIds.add(id);
            if (!object.panoramaDesignId) object.panoramaDesignId = id;
            return object.toObject(['id', 'label', 'layerName', 'isLock', 'panoramaDesignId']);
          });
        return JSON.stringify(objects);
      };

      // Undo/Redo debe conservar también los ajustes que se dibujan como
      // capas de sistema (fondos por vista y color de las mallas), además del
      // arte Fabric. Las capas de sistema no se serializan como objetos porque
      // se reconstruyen desde estos metadatos.
      const snapshotHistoryState = () => JSON.stringify({
        version: 1,
        objects: JSON.parse(snapshotCurrentObjects()),
        designBackgrounds: { ...designBackgroundColorsRef.current },
        componentColors: { ...componentColorsRef.current },
        enabledComponentMeshes: [...enabledComponentMeshesRef.current],
      });

      const summarizeDesignObjects = (objects: any[]) => objects
        .filter((object: any) => isDraftDesignObject(object))
        .map((object: any, index: number) => ({
          index,
          type: object.type,
          id: object.id ?? null,
          panoramaDesignId: object.panoramaDesignId ?? null,
          src: object.type === 'image' ? String(object.getSrc?.() ?? object.src ?? '').slice(0, 100) : undefined,
          left: Math.round(Number(object.left) || 0),
          top: Math.round(Number(object.top) || 0),
          scaleX: Number((Number(object.scaleX) || 1).toFixed(3)),
          scaleY: Number((Number(object.scaleY) || 1).toFixed(3)),
          viewId: object.panoramaViewId ?? null,
        }));

      const removeDuplicateDesignObjects = (objects: any[], context: string) => {
        const usedIds = new Set<string>();
        const usedImageFingerprints = new Set<string>();
        const kept: any[] = [];
        objects.forEach((object: any) => {
          let id = String(object.id ?? '');
          const logicalId = String(object.panoramaDesignId ?? '');
          if (!id) {
            id = crypto.randomUUID();
            object.id = id;
            if (!logicalId) object.panoramaDesignId = id;
          }
          const stableId = logicalId || id;
          if (usedIds.has(stableId)) {
            console.warn('[EditorCanvas][restore] removed repeated logical object', { context, id: stableId });
            object.dispose?.();
            return;
          }
          if (!object.panoramaDesignId) object.panoramaDesignId = id;
          if (object.type === 'image' && typeof object.getSrc === 'function') {
            const fingerprint = JSON.stringify([
              object.getSrc(), object.left, object.top, object.width, object.height,
              object.scaleX, object.scaleY, object.angle, object.cropX, object.cropY,
            ]);
            if (usedImageFingerprints.has(fingerprint)) {
              console.warn('[EditorCanvas][restore] removed exact duplicate image', { context, id });
              object.dispose?.();
              return;
            }
            usedImageFingerprints.add(fingerprint);
          }
          usedIds.add(stableId);
          kept.push(object);
        });
        return kept;
      };

      const enlivenDesignObjects = (serialized: string, context: string) => new Promise<any[]>((resolve) => {
        let records: any[];
        try {
          const parsed = JSON.parse(serialized || '[]');
          records = Array.isArray(parsed) ? parsed : [];
        } catch (error) {
          console.error('[EditorCanvas][restore] invalid object JSON', { context, error });
          resolve([]);
          return;
        }
        try {
          // Fabric 5 may omit custom fields while enlivening. Restore the
          // serialized identity explicitly so panorama copies keep one ID
          // across repeated view/mode changes.
          // @ts-ignore Fabric.js overload differs between installed versions.
          fabric.util.enlivenObjects(records, (enlivened: any[]) => {
            const objects = enlivened || [];
            objects.forEach((object: any, index: number) => {
              const record = records[index];
              if (!record) return;
              if (record.id != null) object.id = record.id;
              if (record.panoramaDesignId != null) object.panoramaDesignId = record.panoramaDesignId;
              if (!object.id) object.id = crypto.randomUUID();
              if (!object.panoramaDesignId) object.panoramaDesignId = object.id;
            });
            resolve(objects);
          });
        } catch (error) {
          console.error('[EditorCanvas][restore] could not enliven objects', { context, error });
          resolve([]);
        }
      });

      const publish3DViewSnapshots = () => {
        if (panoramaModeRef.current) persistPanoramaViews();
        const currentViewId = currentViewIdRef.current;
        const currentObjects = panoramaModeRef.current
          ? (canvasDataRef.current[currentViewId] ?? '[]')
          : snapshotCurrentObjects();
        if (!panoramaModeRef.current) canvasDataRef.current[currentViewId] = currentObjects;
        const currentAreas = (window as any).__editorPrintAreasByView ?? {};
        const viewCount = Math.max(1, baseProductViews.length);
        const views = baseProductViews.map((view, viewIndex) => {
          const area = currentAreas[view.id] ?? (() => {
            const percentArea = getBasePercentPrintArea(view);
            return {
              left: percentArea.x * 8,
              top: percentArea.y * 8,
              width: percentArea.width * 8,
              height: percentArea.height * 8,
              canvasWidth: ADMIN_BASE_SIZE,
              canvasHeight: ADMIN_BASE_SIZE,
              shape: percentArea.shape,
              radius: percentArea.radius,
              polygon: percentArea.polygon?.map((point) => ({ x: Number(point.x) * 8, y: Number(point.y) * 8 })),
              surface3D: view.printSurface3DMode === 'custom' ? view.printSurface3D : undefined,
              surface3DMode: view.printSurface3DMode,
            };
          })();
          let objects: any[] = [];
          try {
            const serialized = view.id === currentViewId ? currentObjects : canvasDataRef.current[view.id];
            const parsed = serialized ? JSON.parse(serialized) : [];
            objects = Array.isArray(parsed) ? parsed : [];
          } catch {
            objects = [];
          }
          const resolvedView = resolveCurrentViewData(baseProductViews, viewIndex, activeOptionSelections);
          const configured3D = resolvedView.printArea3D ?? view.printArea3D;
          const fallback2D = resolvedView.printArea ?? view.printArea;
          const fallbackScale = view.printAreaUnit === 'percent' ? 1 : 100 / ADMIN_BASE_SIZE;
          const configuredArea = configured3D ?? (fallback2D ? {
            ...fallback2D,
            x: Number(fallback2D.x) * fallbackScale,
            y: Number(fallback2D.y) * fallbackScale,
            left: Number(fallback2D.x ?? fallback2D.left ?? 0) * fallbackScale,
            top: Number(fallback2D.y ?? fallback2D.top ?? 0) * fallbackScale,
            width: Number(fallback2D.width) * fallbackScale,
            height: Number(fallback2D.height) * fallbackScale,
            polygon: fallback2D.polygon?.map((point) => ({ x: point.x * fallbackScale, y: point.y * fallbackScale })),
          } : undefined);
          const projectionArea = configuredArea ? {
            left: Number(configuredArea.x ?? configuredArea.left ?? 0),
            top: Number(configuredArea.y ?? configuredArea.top ?? 0),
            width: Number(configuredArea.width ?? 100),
            height: Number(configuredArea.height ?? 100),
            shape: configuredArea.shape,
            radius: configuredArea.radius,
            polygon: configured3D ? configured3D.nodes ?? configured3D.polygon : configuredArea.polygon,
          } : undefined;
          return {
            viewId: view.id,
            viewName: view.name,
            viewIndex,
            viewCount,
            area: {
              ...area,
              viewId: view.id,
              viewName: view.name,
              viewIndex,
              viewCount,
              designBackground: designBackgroundColorsRef.current[view.id] ?? 'transparent',
            },
            projectionArea,
            objects,
          };
        });
        (window as any).__editor3DViews = views;
        window.dispatchEvent(new CustomEvent('editor:3d-views-changed', {
          detail: { currentViewId, views },
        }));
      };

      // Genera una miniatura del escenario completo sin alterar la exportación
      // normal. Los mockups se excluyen de los archivos de impresión, pero sí
      // deben aparecer aquí para que la tarjeta sea reconocible de un vistazo.
      // La guía permanece fuera gracias a `excludeFromExport`.
      const captureViewThumbnail = (viewId = currentViewIdRef.current, immediate = false) => {
        if (panoramaModeRef.current) return;
        const capture = () => {
          const c = fabricCanvasRef.current;
          if (!c || viewId !== currentViewIdRef.current) return;
          const mockups = c.getObjects().filter((object: any) => object?.isMockup);
          const originalExportFlags = mockups.map((mockup: any) => mockup.excludeFromExport);
          mockups.forEach((mockup: any) => mockup.set('excludeFromExport', false));
          try {
            const thumbnail = c.toDataURL({ format: 'png', multiplier: 0.25 });
            if (viewThumbnailsRef.current[viewId] !== thumbnail) {
              const next = { ...viewThumbnailsRef.current, [viewId]: thumbnail };
              viewThumbnailsRef.current = next;
              setViewThumbnails(next);
            }
          } finally {
            mockups.forEach((mockup: any, index: number) => mockup.set('excludeFromExport', originalExportFlags[index]));
          }
        };

        if (immediate) {
          if (thumbnailTimerRef.current) clearTimeout(thumbnailTimerRef.current);
          thumbnailTimerRef.current = null;
          capture();
          return;
        }
        if (thumbnailTimerRef.current) clearTimeout(thumbnailTimerRef.current);
        thumbnailTimerRef.current = setTimeout(() => {
          thumbnailTimerRef.current = null;
          capture();
        }, 120);
      };

      // Refresca la miniatura del mockup y la textura publicada para el 3D en
      // el siguiente frame. El guardado del borrador mantiene su debounce de
      // 1 s, pero no debe retrasar la vista previa del diseño.
      const schedulePreviewRefresh = () => {
        if (previewRefreshFrameRef.current) return;
        previewRefreshFrameRef.current = window.requestAnimationFrame(() => {
          previewRefreshFrameRef.current = 0;
          if (!fabricCanvasRef.current) return;
          captureViewThumbnail(currentViewIdRef.current, true);
          publish3DViewSnapshots();
        });
      };

      // Garantiza que ningún objeto quede bloqueado para arrastrar/escalar
      const ensureObjectsInteractable = () => {
        const c = fabricCanvasRef.current;
        if (!c) return;
        c.forEachObject((obj: any) => {
          if (obj && obj !== safeZoneRef.current && !obj.isGuide && !obj.isMockup && !obj.isDesignBackground) {
            obj.set({
              selectable: true,
              evented: true,
              lockMovementX: false,
              lockMovementY: false,
              lockRotation: false,
              lockScalingX: false,
              lockScalingY: false,
              hasControls: true,
              hasBorders: true,
            });
            // Los objetos que vuelven de un borrador, de un undo/redo o de
            // otra cara se re-crean desde su JSON: hay que reaplicarles el
            // escalado proporcional, o quedarían con los tiradores laterales
            // nativos (que estiran un solo eje) y se deformarían al tocarlos.
            // El overlay de recorte queda excluido a propósito: su única
            // función es deformar el recorte a voluntad.
            if (!obj.isCropOverlay) {
              const objectType = String(obj.type).toLowerCase();
              if (PRESERVE_ASPECT_TYPES.includes(objectType)) applyAspectSafeControls(obj);
              // Rehabilitar controles no debe reescalar el objeto restaurado.
            }
            obj.setCoords?.();
          }
        });
      };

      const setupProduct = (product: Product) => {
        modelPosesRef.current = {};
        const productColors: ColorVariant[] = product.colors?.length
          ? product.colors
          : [{
              id: 'blanco',
              name: 'Blanco',
              hexColor: '#FFFFFF',
              mockupUrl: product.views[0]?.mockupUrl ?? '',
            }];
        // El catálogo declara las variantes a nivel de producto; se propagan
        // a cada vista que no tenga variantes específicas.
        activeProduct = {
          ...product,
          colors: productColors,
          views: product.views.map((view) => ({
            ...view,
            colorVariants: view.colorVariants?.length ? view.colorVariants : productColors,
          })),
        };
        baseProductViews = activeProduct.views.map((view) => ({ ...view }));
        activeOptionSelections = getInitialSelectedOptions(product);
        activeView = activeProduct.views[0];


        // La carga inicial muestra siempre la vista base, sin aplicar la
        // primera opción/variante automáticamente.
        activeOptionPrintArea = null;
        // Ajustar dimensiones del canvas de Fabric.js
        // El admin define printArea sobre este mismo sistema de coordenadas.
        canvas.setWidth(ADMIN_BASE_SIZE);
        canvas.setHeight(ADMIN_BASE_SIZE);
        canvas.calcOffset();

        canvasDataRef.current = {};
        viewObjectsRef.current = {};
        designBackgroundColorsRef.current = {};
        viewThumbnailsRef.current = {};
        setViewThumbnails({});
        setDesignBackgroundColor('transparent');
        const firstColor = activeView.colorVariants?.[0] ?? null;
        const initialColorIds = firstColor ? { [activeView.id]: firstColor.id } : {};
        selectedColorIdsRef.current = initialColorIds;
        setSelectedColorIds(initialColorIds);
        currentViewIdRef.current = activeView.id;
        setCurrentViewId(activeView.id);
        setSelectedOptions(activeOptionSelections);
        setCurrentMockupUrl(activeView.mockupUrl);
        setCurrentPrintArea(getBasePercentPrintArea(activeView));
        setProductViews(activeProduct.views);
        setSelectedColor(firstColor);

        // Limpiar el canvas reconstruyendo fondo + zona segura según la nueva vista
        isUpdatingHistory.current = true;
        canvas.clear();
        drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(activeView));
        const mockupLoad = loadProductMockup(activeView);
        void mockupLoad.then(() => captureViewThumbnail(activeView.id, true));
        canvas.requestRenderAll();
        isUpdatingHistory.current = false;
        ensureObjectsInteractable();

        historyRef.current = [snapshotHistoryState()];
        redoStackRef.current = [];
        updateHistoryButtons();
        return mockupLoad;
      };

      setupProductRef.current = setupProduct;
      const initialProductSetup = setupProduct(initialProduct);
      handleColorChangeRef.current = handleProductColorChange;
      handleProductColor = (event: Event) => {
        const variant = (event as CustomEvent<{ variant?: ColorVariant }>).detail?.variant;
        if (variant) handleProductColorChange(variant);
      };
      handleDesignBackground = (event: Event) => {
        const color = (event as CustomEvent<{ color?: string }>).detail?.color;
        if (color) handleDesignBgColorChangeRef.current?.(color);
      };
      handleDesignBgColorChangeRef.current = handleDesignBgColorChange;
      handleComponentColorChange = (event: Event) => {
        const detail = (event as CustomEvent<{ meshName?: string; color?: string; enabled?: boolean }>).detail;
        if (!detail?.meshName || !detail.color) return;
        componentColorsRef.current = { ...componentColorsRef.current, [detail.meshName]: detail.color };
        if (typeof detail.enabled === 'boolean') {
          const current = enabledComponentMeshesRef.current;
          enabledComponentMeshesRef.current = detail.enabled
            ? [...new Set([...current, detail.meshName])]
            : current.filter((meshName) => meshName.trim().toLocaleLowerCase() !== detail.meshName!.trim().toLocaleLowerCase());
        }
        const isPrintSurface = (activeProduct.customizableParts ?? []).some((part) =>
          part.meshName === detail.meshName && (part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName)),
        );
        if (!isPrintSurface) return;

        if (panoramaModeRef.current) {
          const c = fabricCanvasRef.current;
          c?.getObjects().filter((object: any) => object?.isPanoramaBackground).forEach((background: any) => {
            const value = designBackgroundColorsRef.current[background.panoramaViewId] ?? 'transparent';
            background.set('fill', buildPrintAreaBackgroundFill(
              decodeDesignBackground(value), background.width ?? 0, background.height ?? 0,
            ));
          });
          c?.requestRenderAll();
          return;
        }

        const storedBackground = designBackgroundColorsRef.current[currentViewIdRef.current] ?? 'transparent';
        if (decodeDesignBackground(storedBackground).kind === 'transparent') {
          setDesignBackground('transparent', activeView);
        }
      };

      // --- Vistas de producto (frente, espalda, etc.) ---
      const finishViewSwitch = (viewId: string) => {
        const view = getView(viewId);
        activeView = view;

        currentViewIdRef.current = viewId;
        setCurrentViewId(viewId); // Actualizar el estado
        window.dispatchEvent(new CustomEvent('editor:view-changed', {
          detail: {
            viewId,
            viewIndex: Math.max(0, baseProductViews.findIndex((item) => item.id === viewId)),
          },
        }));
        setSelectedColor(
          view.colorVariants?.find((variant) => variant.id === selectedColorIdsRef.current[viewId])
            ?? view.colorVariants?.[0]
            ?? null,
        );
        setDesignBackgroundColor(designBackgroundColorsRef.current[viewId] ?? 'transparent');
        isUpdatingHistory.current = false;

        // Restablecer el historial de la nueva vista a una sola línea base
        historyRef.current = [snapshotHistoryState()];
        redoStackRef.current = [];
        updateHistoryButtons();
        canvas.requestRenderAll();
        captureViewThumbnail(viewId, true);
        publish3DViewSnapshots();
        window.dispatchEvent(new CustomEvent('editor:canvas-usage-refresh'));
      };

      const switchView = async (viewId: string) => {
        const c = fabricCanvasRef.current;
        if (!c) return;
        traceDesignFlow('view-switch:start', { from: currentViewIdRef.current, to: viewId });
        if (panoramaModeRef.current) await setPanoramaMode(false);
        if (fabricCanvasRef.current !== c) return;
        if (viewId === currentViewIdRef.current) {
          if (!pendingViewId) return;
          const cancelToken = ++viewSwitchToken;
          pendingViewId = null;
          const currentView = getView(viewId);
          activeView = currentView;
          const currentIndex = Math.max(0, baseProductViews.findIndex((view) => view.id === viewId));
          const currentResolvedView = resolveCurrentViewData(baseProductViews, currentIndex, activeOptionSelections);
          await loadResolvedViewBackground(currentView, currentResolvedView);
          if (cancelToken !== viewSwitchToken || fabricCanvasRef.current !== c) return;
          finishViewSwitch(viewId);
          return;
        }
        const switchToken = ++viewSwitchToken;
        pendingViewId = viewId;

        const requestedViewIndex = activeProduct.views.findIndex((view) => view.id === viewId);


        // Persistir la vista de origen antes de iniciar cargas asíncronas. No
        // vaciamos el canvas aún: así el diseño sigue visible mientras prepara
        // el mockup y los objetos de destino.
        captureViewThumbnail(currentViewIdRef.current, true);
        flushDraftSave();
        canvasDataRef.current[currentViewIdRef.current] = snapshotCurrentObjects();
        viewObjectsRef.current[currentViewIdRef.current] = c.getObjects()
          .filter((obj: any) => !obj.isMockup && !obj.isGuide && !obj.isGuideLine && !obj.isDesignBackground);
        const nextView = getView(viewId);


        const currentViewIndex = Math.max(0, baseProductViews.findIndex((view) => view.id === viewId));
        const syncedView = Object.keys(activeOptionSelections).length
          ? syncEditorWithVariant(activeOptionSelections)
          : null;
        const resolvedView = syncedView ?? resolveCurrentViewData(baseProductViews, currentViewIndex, activeOptionSelections);
        // La zona de opción anterior no debe filtrarse a la siguiente cara;
        // cada vista usa su printArea ya resuelto en `activeProduct.views`.
        activeOptionPrintArea = null;


        const stored = canvasDataRef.current[viewId];
        let restoredObjects = viewObjectsRef.current[viewId] ?? [];
        const restoreSource = restoredObjects.length ? 'live-cache' : stored ? 'serialized' : 'empty';
        let ownsRestoredObjects = false;
        if (!restoredObjects.length && stored) {
          try {
            restoredObjects = await enlivenDesignObjects(stored, `switch-view:${viewId}`);
            ownsRestoredObjects = true;
          } catch (error) {
            console.error('[EditorCanvas] No se pudo restaurar el diseño de la vista:', viewId, error);
          }
        }

        if (switchToken !== viewSwitchToken || fabricCanvasRef.current !== c) {
          if (ownsRestoredObjects) restoredObjects.forEach((object) => object.dispose?.());
          return;
        }
        restoredObjects = removeDuplicateDesignObjects(restoredObjects, `switch-view:${viewId}`);
        viewObjectsRef.current[viewId] = restoredObjects;
        canvasDataRef.current[viewId] = JSON.stringify(restoredObjects.map((object: any) =>
          object.toObject(['id', 'label', 'layerName', 'isLock', 'panoramaDesignId']),
        ));

        traceDesignFlow('view-switch:restore-prepared', { to: viewId, source: restoreSource, restoredCount: restoredObjects.length, restored: summarizeDesignObjects(restoredObjects) });

        activeView = nextView;
        await loadResolvedViewBackground(nextView, resolvedView);
        if (switchToken !== viewSwitchToken || fabricCanvasRef.current !== c) {
          if (ownsRestoredObjects) restoredObjects.forEach((object) => object.dispose?.());
          return;
        }

        isUpdatingHistory.current = true;
        // Cada vista conserva su propio diseño. Reemplazamos los objetos solo
        // cuando la carga de destino ya está lista, para evitar un canvas vacío.
        c.discardActiveObject();
        c.getObjects()
          .filter((obj: any) => !obj.isMockup && !obj.isGuide && !obj.isGuideLine)
          .forEach((obj: any) => c.remove(obj));
        restoredObjects.forEach((obj: any) => c.add(makeObjectInteractive(obj)));
        viewObjectsRef.current[viewId] = restoredObjects;
        ensureObjectsInteractable();
        c.selection = true;
        c.calcOffset();
        if (safeZoneRef.current) c.sendToBack(safeZoneRef.current);
        c.requestRenderAll();
        traceDesignFlow('view-switch:complete', { activeViewId: viewId });
        finishViewSwitch(viewId);
        if (switchToken === viewSwitchToken) pendingViewId = null;
        // Refresca el panel de textos de la sidebar para la vista cargada.
        emitSmartInputs();
      };
      // @ts-ignore ref assignment for React 19 readonly typing
      (switchViewRef as any).current = switchView;

      const isDraftDesignObject = (object: any) =>
        !object?.isMockup &&
        !object?.isGuide &&
        !object?.isGuideLine &&
        !object?.isCropOverlay &&
        !object?.isDesignBackground;

      const serializeCurrentDraftView = () => {
        // Estas propiedades son parte del contrato del diseño y deben viajar
        // intactas a localStorage (y después al endpoint de persistencia).
        const canvasJSON = canvas.toJSON(['id', 'label', 'layerName', 'isLock', 'panoramaDesignId']);
        // Las capas del sistema no forman parte del diseño: se recrean a partir
        // del producto activo al recuperar el borrador.
        canvasJSON.objects = canvas.getObjects()
          .filter(isDraftDesignObject)
          .map((object: any) => object.toJSON(['id', 'label', 'layerName', 'isLock', 'panoramaDesignId']));
        return canvasJSON as Record<string, unknown>;
      };

      const persistDraft = () => {
        if (isHydratingDraftRef.current || !fabricCanvasRef.current) return;
        if (panoramaModeRef.current) persistPanoramaViews();
        const canvasJSON = serializeCurrentDraftView();
        if (panoramaModeRef.current) {
          canvasJSON.objects = JSON.parse(canvasDataRef.current[currentViewIdRef.current] || '[]');
        } else {
          canvasDataRef.current[currentViewIdRef.current] = JSON.stringify(canvasJSON.objects ?? []);
        }
        const views = Object.fromEntries(
          Object.entries(canvasDataRef.current).filter(([, objects]) => typeof objects === 'string'),
        ) as Record<string, string>;
        const draft: DesignDraft = {
          schemaVersion: 1,
          productId: activeProduct.id,
          updatedAt: Date.now(),
          currentViewId: currentViewIdRef.current,
          views,
          modelPoses: { ...modelPosesRef.current },
          canvasJSON,
          thumbnails: { ...viewThumbnailsRef.current },
        };
        publish3DViewSnapshots();
        if (saveDraft(draft)) {
          setDraftStatus('saved');
          traceDesignFlow('draft:saved', {
            views: Object.fromEntries(Object.entries(views).map(([viewId, serialized]) => {
              try { return [viewId, JSON.parse(serialized || '[]').length]; }
              catch { return [viewId, 'invalid-json']; }
            })),
          });
        }
      };

      const scheduleDraftSave = () => {
        if (isHydratingDraftRef.current) return;
        if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
        setDraftStatus('saving');
        draftSaveTimerRef.current = setTimeout(() => {
          draftSaveTimerRef.current = null;
          persistDraft();
        }, 1000);
      };
      scheduleDraftSaveRef.current = scheduleDraftSave;

      const flushDraftSave = () => {
        if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
        persistDraft();
      };
      flushDraftSaveRef.current = flushDraftSave;

      // La composición panorámica debe partir de todas las vistas ya
      // restauradas (borrador o diseño del catálogo), no del canvas inicial
      // vacío que existe mientras se hidrata el editor.
      const finishDraftHydration = () => {
        isHydratingDraftRef.current = false;
        if (requestedPanoramaModeRef.current) {
          window.requestAnimationFrame(() => panoramaToggleRef.current?.(true));
        }
      };

      const restoreDraftCanvas = (canvasJSON: Record<string, any>) => new Promise<void>((resolve) => {
        const preservedBase = canvas.getObjects().filter(
          (object: any) => object.isGuide || object.isGuideLine || object.isDesignBackground || object.isMockup,
        );
        const objects = Array.isArray(canvasJSON.objects) ? canvasJSON.objects : [];
        canvas.loadFromJSON({ ...canvasJSON, objects }, () => {
          if (fabricCanvasRef.current !== canvas) return resolve();
          preservedBase.forEach((baseObject: any) => {
            canvas.add(baseObject);
            if (baseObject.isMockup || baseObject.isGuide) canvas.sendToBack(baseObject);
          });
          canvas.getObjects().filter(isDraftDesignObject).forEach((object: any) => {
            makeObjectInteractive(object);
            object.setCoords?.();
            // Sin clamp destructivo al restaurar: el borrador es la palabra
            // final del usuario y sus coordenadas se respetan tal cual; el
            // clipPath oculta lo que cae fuera de la zona vigente.
          });
          if (safeZoneRef.current) canvas.sendToBack(safeZoneRef.current);
          canvas.renderAll();
          viewObjectsRef.current[currentViewIdRef.current] = canvas.getObjects().filter(isDraftDesignObject);
          emitSmartInputs();
          window.dispatchEvent(new CustomEvent('editor:selection-changed', { detail: { selectedObject: null } }));
          resolve();
        });
      });

      const hydrateDraft = async () => {
        let draft = getDraft(activeProduct.id);
        await initialProductSetup;
        const shouldStartFromCatalogDesign = new URLSearchParams(window.location.search).get('catalogDesign') === '1';
        // Al entrar desde «Personalizar este diseño», la plantilla asignada
        // al catálogo tiene prioridad sobre cualquier borrador local antiguo.
        // En un acceso normal al editor, se conserva el borrador existente.
        if ((shouldStartFromCatalogDesign || !draft) && activeProduct.designTemplate) {
          const template = await getProductDesignTemplate(activeProduct.id);
          if (template) {
            const validViews = Object.fromEntries(Object.entries(template.views).filter(([viewId, serialized]) => {
              if (!activeProduct.views.some((view) => view.id === viewId)) return false;
              try { return Array.isArray(JSON.parse(serialized)); } catch { return false; }
            }));
            const templateViewId = validViews[currentViewIdRef.current] ? currentViewIdRef.current : Object.keys(validViews)[0];
            if (templateViewId) {
              let objects: unknown[] = [];
              try { objects = JSON.parse(validViews[templateViewId]); } catch { objects = []; }
              draft = {
                schemaVersion: 1,
                productId: activeProduct.id,
                updatedAt: template.updatedAt,
                currentViewId: templateViewId,
                views: validViews,
                modelPoses: template.modelPoses,
                canvasJSON: { version: '5.3.0', objects },
              };
            } else if (shouldStartFromCatalogDesign) {
              console.warn('[catalog-design-debug] La plantilla asignada no contiene IDs de vista que coincidan con este producto.', {
                productId: activeProduct.id,
                assignedViewIds: activeProduct.designTemplate.viewIds,
                templateViewIds: Object.keys(template.views),
                productViewIds: activeProduct.views.map((view) => view.id),
              });
            }
          } else if (shouldStartFromCatalogDesign) {
            console.warn('[catalog-design-debug] El producto indica una plantilla, pero no se encontró su contenido en IndexedDB.', {
              productId: activeProduct.id,
              assignedViewIds: activeProduct.designTemplate.viewIds,
            });
          }
        }
        if (!draft || fabricCanvasRef.current !== canvas) {
          finishDraftHydration();
          publish3DViewSnapshots();
          return;
        }

        canvasDataRef.current = { ...draft.views };
        modelPosesRef.current = { ...(draft.modelPoses ?? {}) };
        if (draft.currentViewId !== currentViewIdRef.current && activeProduct.views.some((view) => view.id === draft.currentViewId)) {
          await switchView(draft.currentViewId);
        } else {
          await restoreDraftCanvas(draft.canvasJSON);
        }
        const restoredThumbnails = Object.fromEntries(
          Object.entries(draft.thumbnails ?? {}).filter(([viewId, thumbnail]) =>
            activeProduct.views.some((view) => view.id === viewId) && typeof thumbnail === 'string' && thumbnail.startsWith('data:image/'),
          ),
        );
        viewThumbnailsRef.current = restoredThumbnails;
        setViewThumbnails(restoredThumbnails);
        // `loadFromJSON` limpia la instancia de Fabric. Aunque se reinserten
        // las referencias de la base, una carga de mockup previa puede seguir
        // en vuelo (por ejemplo, tras vaciar la caché del navegador). Volver a
        // resolver la vista al terminar la hidratación hace atómica la pareja
        // mockup + zona segura y evita una guía calculada sin imagen base.
        const restoredView = getView(currentViewIdRef.current);
        const restoredViewIndex = Math.max(
          0,
          baseProductViews.findIndex((view) => view.id === restoredView.id),
        );
        const restoredResolvedView = resolveCurrentViewData(
          baseProductViews,
          restoredViewIndex,
          activeOptionSelections,
        );
        await loadResolvedViewBackground(restoredView, restoredResolvedView);
        // setupProduct captures the product before the draft is restored.
        // Refresh the active preview after the restored artwork is visible.
        captureViewThumbnail(currentViewIdRef.current, true);
        publish3DViewSnapshots();
        historyRef.current = [snapshotHistoryState()];
        redoStackRef.current = [];
        updateHistoryButtons();
        finishDraftHydration();
        setDraftStatus('saved');
        persistDraft();
        traceDesignFlow('draft:restored', { updatedAt: draft.updatedAt, restoredViewId: currentViewIdRef.current });
        window.dispatchEvent(new CustomEvent('editor:canvas-usage-refresh'));
      };

      handleClearDraft = () => {
        if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
        clearDraft(activeProduct.id);
        setDraftStatus('idle');
      };
      void hydrateDraft();

      // Restringir movimiento/escalado de los objetos al printArea de la vista activa
      canvas.on('object:moving', (e: any) => {
        const object = e.target;
        if (!object) return;
        if (!panoramaModeRef.current) clampToPrintArea(object);
        // Actualiza la matriz de colisión y los controles durante el drag,
        // sin escribir estado de React ni recrear el canvas.
        object.setCoords();
        canvas.requestRenderAll();
      });
      canvas.on('object:scaling', (e: any) => {
        // Primero se corrige cualquier deformación (scaleX !== scaleY) y
        // sólo después se recalculan las coordenadas: si se invirtiera el
        // orden, los tiradores quedarían desfasados del tamaño real.
        enforceUniformScale(e.target);
        if (!panoramaModeRef.current) clampToPrintArea(e.target);
        e.target?.setCoords?.();
        logImageScaleDiagnostic(e.target, 'drag');
      });
      canvas.on('object:modified', (e: any) => {
        enforceUniformScale(e.target);
        if (!panoramaModeRef.current) clampToPrintArea(e.target);
        // Recalcular coordenadas y offset tras cada transformación para que
        // el cursor y el objeto queden perfectamente sincronizados (sin saltos).
        e.target?.setCoords?.();
        canvas.calcOffset();
        logImageScaleDiagnostic(e.target, 'end');
      });
      canvas.on('selection:created', showImageScaleControls);
      canvas.on('selection:updated', showImageScaleControls);
      // Fabric modifica el objeto en memoria durante las transformaciones.
      // Forzar el render mantiene sincronizado el upper-canvas visible con
      // esas modificaciones, especialmente en pantallas con escala Retina.
      canvas.on('object:scaling', () => canvas.requestRenderAll());
      canvas.on('object:rotating', () => canvas.requestRenderAll());
      canvas.on('object:modified', () => canvas.requestRenderAll());
      canvas.on('mouse:down', () => {
        canvas.calcOffset();
      });

      // Renderiza una cara determinada en el canvas (para exportación de ambas caras)
      const loadViewObjects = async (view: ProductView): Promise<void> => {
        const c = fabricCanvasRef.current;
        if (!c) return;
        // Si otra navegación (cambio de vista o modo 360) avanzó el token, esta
        // carga quedó obsoleta y no debe tocar el lienzo: una continuación
        // atrasada añadiría objetos de otra vista y el usuario vería los
        // diseños aparecer "a trozos" al cambiar de vista.
        const loadToken = viewSwitchToken;
        isUpdatingHistory.current = true;
        // Guardar la referencia ANTES de esperar el mockup. Al salir del
        // panorama, otras actualizaciones (modo sin límites/3D) pueden
        // publicarse mientras la carga está pendiente y el canvas está vacío.
        // Leer canvasDataRef después del await permitiría que ese estado
        // transitorio sobrescriba el diseño persistido de la cara.
        const stored = canvasDataRef.current[view.id];

        // Limpiar solo objetos de usuario (conservando la zona segura)
        const userObjects = c.getObjects().filter((o: any) => o !== safeZoneRef.current);
        userObjects.forEach((o: any) => c.remove(o));
        // Encuadre individual inmediato, sin esperar al mockup: al salir del
        // modo sin límites el viewport seguía siendo el ancho/desplazado del
        // 360 y el diseño restaurado se dibujaba fuera de pantalla (lienzo en
        // blanco) hasta que la imagen del producto terminaba de cargar.
        c.setViewportTransform([1, 0, 0, 1, 0, 0]);
        fitCanvasToContainer();

        const viewIndex = Math.max(0, baseProductViews.findIndex((baseView) => baseView.id === view.id));
        const resolvedView = resolveCurrentViewData(baseProductViews, viewIndex, activeOptionSelections);

        // Mockup y diseños se preparan EN PARALELO: el arte se restaura y se
        // pinta en cuanto esté listo, sin esperar la imagen del producto, para
        // que salir de "Diseño sin límites" muestre el diseño en tiempo real.
        const backgroundReady = loadResolvedViewBackground(view, resolvedView);
        let restoredObjects: any[] = [];
        if (stored) {
          try {
            restoredObjects = await enlivenDesignObjects(stored, `load-view:${view.id}`);
          } catch (error) {
            console.error('[EditorCanvas] No se pudo restaurar el diseño de la vista:', view.id, error);
          }
        }
        if (loadToken !== viewSwitchToken || fabricCanvasRef.current !== c) {
          isUpdatingHistory.current = false;
          return;
        }
        restoredObjects = removeDuplicateDesignObjects(restoredObjects, `load-view:${view.id}`);
        canvasDataRef.current[view.id] = JSON.stringify(restoredObjects.map((object: any) =>
          object.toObject(['id', 'label', 'layerName', 'isLock', 'panoramaDesignId']),
        ));
        // El mockup entra con sendToBack() cuando termine de cargar, así que
        // los objetos añadidos ahora quedan siempre por encima de la imagen.
        restoredObjects.forEach((obj: any) => c.add(obj));
        ensureObjectsInteractable();
        c.selection = true;
        c.calcOffset();

        try {
          await backgroundReady;
        } catch (error) {
          // Sin mockup el diseño ya está visible: registrar y seguir para no
          // congelar isUpdatingHistory ni dejar la vista a medias.
          console.error('[EditorCanvas] No se pudo cargar el fondo de la vista:', view.id, error);
        }
        if (loadToken !== viewSwitchToken || fabricCanvasRef.current !== c) {
          isUpdatingHistory.current = false;
          return;
        }
        drawSafeArea(canvas.getWidth(), canvas.getHeight(), getPercentPrintArea(view));
        // drawSafeArea recrea el rectángulo de fondo en transparente: reaplicar
        // el color elegido o el mockup pierde el fondo en cada carga de vista
        // (el 3D sí lo conserva y ambos quedan desincronizados).
        setDesignBackground(designBackgroundColorsRef.current[view.id] ?? 'transparent', view);
        // Los objetos del borrador traen su clipPath absoluto calculado
        // con los límites de otra sesión/zoom: reafirmar el área de ESTA
        // vista para que el recorte de exportación no los borre de un
        // plumazo al renderizar otra cara (multi-vista sin diseño).
        if (restoredObjects.length) applyPrintAreaClipping(view);
        // Reafirmar interactividad global tras cargar objetos
        ensureObjectsInteractable();
        c.selection = true;
        c.calcOffset();
        c.requestRenderAll();
        isUpdatingHistory.current = false;
      };

      const persistPanoramaViews = () => {
        const c = fabricCanvasRef.current;
        if (!c || !panoramaModeRef.current || !panoramaSegments.length) return;
        const buckets: Record<string, any[]> = Object.fromEntries(baseProductViews.map((view) => [view.id, []]));
        const seenDesignIds = new Set<string>();
        c.getObjects().forEach((object: any) => {
          if (object.isGuide || object.isGuideLine || object.isMockup || object.isDesignBackground || object.isCropOverlay) return;
          // Un objeto con el mismo ID ya fue persistido en este ciclo. Sacarlo
          // del canvas antes de crear los buckets impide que copias antiguas
          // se vuelvan a multiplicar al cruzar varias vistas.
          const designId = String(object.panoramaDesignId ?? object.id ?? crypto.randomUUID());
          if (seenDesignIds.has(designId)) {
            console.warn('[EditorCanvas][panorama-persist] duplicate canvas object removed', {
              designId,
              object: summarizeDesignObjects([object])[0],
            });
            c.remove(object);
            object.dispose?.();
            return;
          }
          seenDesignIds.add(designId);
          object.id = designId;
          object.panoramaDesignId = designId;
          const bounds = object.getBoundingRect?.(true) ?? {
            left: Number(object.left) || 0,
            top: Number(object.top) || 0,
            width: (Number(object.width) || 0) * (Number(object.scaleX) || 1),
            height: (Number(object.height) || 0) * (Number(object.scaleY) || 1),
          };
          const objectRight = Number(bounds.left) + Number(bounds.width);
          const objectBottom = Number(bounds.top) + Number(bounds.height);
          // Guardar el objeto en cada cara que realmente atraviesa. Esto
          // permite que el diseño continúe al otro lado de las guías incluso
          // con límites activados; las guías no son límites de impresión.
          const targetSegments = panoramaSegments.filter((segment) =>
            objectRight > segment.destX && Number(bounds.left) < segment.destX + segment.destWidth
            && objectBottom > 0 && Number(bounds.top) < ADMIN_BASE_SIZE,
          );
          const baseJson = object.toObject(['id', 'label', 'layerName', 'isLock', 'panoramaDesignId']);
          targetSegments.forEach((segment) => {
            if (!buckets[segment.viewId]) return;
            const objectJson = { ...baseJson };
            objectJson.panoramaDesignId = object.panoramaDesignId;
            const scale = segment.scale || 1;
            objectJson.left = (Number(baseJson.left) - segment.destX) / scale + segment.sourceX;
            objectJson.top = Number(baseJson.top) / scale + segment.sourceY;
            objectJson.scaleX = Number(baseJson.scaleX ?? 1) / scale;
            objectJson.scaleY = Number(baseJson.scaleY ?? 1) / scale;
            delete objectJson.panoramaViewId;
            delete objectJson.clipPath;
            buckets[segment.viewId].push(objectJson);
          });
        });
        Object.entries(buckets).forEach(([viewId, objects]) => {
          canvasDataRef.current[viewId] = JSON.stringify(objects);
          viewObjectsRef.current[viewId] = [];
        });
      };

      const setPanoramaMode = async (enabled: boolean) => {
        const c = fabricCanvasRef.current;
        if (!c || panoramaModeRef.current === enabled || baseProductViews.length < 2) return;
        traceDesignFlow(enabled ? 'panorama:enter-start' : 'panorama:exit-start', {
          unrestricted: unrestrictedDesignRef.current,
          storedCounts: Object.fromEntries(Object.entries(canvasDataRef.current).map(([id, json]) => {
            try { return [id, Array.isArray(JSON.parse(json || '[]')) ? JSON.parse(json || '[]').length : 0]; }
            catch { return [id, 'invalid-json']; }
          })),
        });
        // Invalida cualquier loadViewObjects en curso: entrar o salir del modo
        // 360 no debe mezclarse con una carga individual pendiente, o su
        // continuación mutaría el lienzo ya reconstruido por el nuevo modo.
        viewSwitchToken += 1;
        const modeToken = viewSwitchToken;
        if (enabled) {
          flushDraftSave();
          // Invalidar cargas de imagen ya iniciadas; un callback atrasado no
          // debe volver a insertar el termo después de limpiar el lienzo.
          currentLoadRequestId.current += 1;
          currentRenderToken += 1;
          // Capturar todo ANTES de borrar mockup/guías del canvas actual.
          const currentId = currentViewIdRef.current;
          canvasDataRef.current[currentId] = snapshotCurrentObjects();
          const panoramaSourceData: Record<string, string> = {};
          baseProductViews.forEach((view) => {
            // Una sola fuente por vista evita combinar instancias vivas con
            // sus serializaciones y volver a insertar la misma imagen dos veces.
            panoramaSourceData[view.id] = canvasDataRef.current[view.id] ?? '[]';
          });
          const sourceCounts = baseProductViews.map((view) => ({
            viewId: view.id,
            serializedObjects: (() => { try { return JSON.parse(panoramaSourceData[view.id] || '[]').length; } catch { return 0; } })(),
            objects: (() => {
              try {
                return JSON.parse(panoramaSourceData[view.id] || '[]').map((object: any) => ({
                  id: object.id ?? null,
                  logicalId: object.panoramaDesignId ?? null,
                  type: object.type,
                  left: object.left,
                  top: object.top,
                  scaleX: object.scaleX,
                  scaleY: object.scaleY,
                }));
              } catch { return []; }
            })(),
          }));
          traceDesignFlow('panorama:source-snapshots', { sourceCounts });

          // Leer la geometría real publicada por el editor individual. Para
          // vistas nunca visitadas se usa el printArea porcentual del producto.
          const publishedAreas = (window as any).__editorPrintAreasByView ?? {};
          const segments: typeof panoramaSegments = [];
          let destX = 0;
          for (let index = 0; index < baseProductViews.length; index += 1) {
            const view = baseProductViews[index];
            const published = publishedAreas[view.id];
            const resolved = resolveCurrentViewData(baseProductViews, index, activeOptionSelections);
            const percentArea = resolved.printArea ?? getPercentPrintArea(view);
            const sourceX = Number.isFinite(Number(published?.left)) ? Number(published.left) : (Number(percentArea.x) / 100) * ADMIN_BASE_SIZE;
            const sourceY = Number.isFinite(Number(published?.top)) ? Number(published.top) : (Number(percentArea.y) / 100) * ADMIN_BASE_SIZE;
            const sourceWidth = Number(published?.width) > 0 ? Number(published.width) : (Number(percentArea.width) / 100) * ADMIN_BASE_SIZE;
            const sourceHeight = Number(published?.height) > 0 ? Number(published.height) : (Number(percentArea.height) / 100) * ADMIN_BASE_SIZE;
            const safeWidth = Math.max(1, sourceWidth);
            const safeHeight = Math.max(1, sourceHeight);
            const scale = ADMIN_BASE_SIZE / safeHeight;
            const destWidth = safeWidth * scale;
            segments.push({ viewId: view.id, sourceX, sourceY, sourceWidth: safeWidth, sourceHeight: safeHeight, destX, destWidth, scale });
            destX += destWidth;
          }
          panoramaSegments = segments;
          isUpdatingHistory.current = true;
          panoramaModeRef.current = true;
          (window as any).__editorPanoramaMode = true;
          c.discardActiveObject();
          c.getObjects().slice().forEach((object: any) => c.remove(object));
          c.setBackgroundImage(null, () => undefined);
          c.backgroundImage = null;
          logicalCanvasWidth = Math.max(ADMIN_BASE_SIZE, destX);
          c.setDimensions({ width: logicalCanvasWidth, height: ADMIN_BASE_SIZE });
          c.backgroundColor = '#ffffff';
          // Fondos por segmento: cada cara del lienzo 360 pinta su propio
          // color de fondo (el mismo que la textura 3D y que la Zona Segura
          // en modo individual) para que la barra "Fondo" se refleje también
          // en el mockup, no sólo en el modelo.
          segments.forEach((segment) => ensurePanoramaBackgroundRect(segment.viewId));

          // Las franjas rayadas señalan el tramo físico que no imprime. Se
          // dibujan como guías del editor y nunca se exportan al arte final.
          const printRange = initialProduct.panoramaPrintRange ?? { startPercent: 0, endPercent: 100 };
          const printStart = Math.max(0, Math.min(100, Number(printRange.startPercent) || 0));
          const printEnd = Math.max(printStart, Math.min(100, Number(printRange.endPercent) || 100));
          if (printStart > 0 || printEnd < 100) {
            const addNoPrintBand = (left: number, width: number, labelText: string) => {
              if (width <= 0) return;
              c.add(new fabric.Rect({ left, top: 0, width, height: ADMIN_BASE_SIZE, fill: 'rgba(71, 85, 105, 0.12)', stroke: '#64748b', strokeDashArray: [7, 6], strokeWidth: 2, selectable: false, evented: false, excludeFromExport: true, isGuide: true, isGuideLine: true } as any));
              c.add(new fabric.Text(labelText, { left: left + 8, top: 38, fontSize: 13, fontWeight: 'bold', fill: '#334155', backgroundColor: 'rgba(255,255,255,0.9)', selectable: false, evented: false, excludeFromExport: true, isGuide: true, isGuideLine: true } as any));
            };
            const printableSpan = printEnd - printStart;
            const offset = ((Number(initialProduct.panoramaPrintOffsetPercent) || 0) % 100 + 100) % 100;
            const rotatedStart = (printStart + offset) % 100;
            const rotatedEnd = (rotatedStart + printableSpan) % 100;
            if (printableSpan < 100) {
              if (rotatedStart < rotatedEnd) {
                addNoPrintBand(0, logicalCanvasWidth * rotatedStart / 100, 'NO IMPRIMIBLE · INICIO');
                addNoPrintBand(logicalCanvasWidth * rotatedEnd / 100, logicalCanvasWidth * (100 - rotatedEnd) / 100, 'NO IMPRIMIBLE · CIERRE');
              } else {
                addNoPrintBand(logicalCanvasWidth * rotatedEnd / 100, logicalCanvasWidth * (rotatedStart - rotatedEnd) / 100, 'NO IMPRIMIBLE · CIERRE');
              }
            }
          }

          const restoredDesignIds = new Set<string>();
          const restoreTasks = baseProductViews.map(async (view) => {
            const serialized = panoramaSourceData[view.id] || '[]';
            const segment = segments.find((candidate) => candidate.viewId === view.id)!;
            let objects = await enlivenDesignObjects(serialized, `panorama:${view.id}`);
            objects = removeDuplicateDesignObjects(objects, `panorama:${view.id}`);
            objects = objects.filter((object: any) => {
              const designId = String(object.panoramaDesignId ?? object.id ?? '');
              if (designId && restoredDesignIds.has(designId)) {
                object.dispose?.();
                return false;
              }
              if (designId) restoredDesignIds.add(designId);
              object.set({
                left: segment.destX + (Number(object.left) - segment.sourceX) * segment.scale,
                top: (Number(object.top) - segment.sourceY) * segment.scale,
                scaleX: Number(object.scaleX ?? 1) * segment.scale,
                scaleY: Number(object.scaleY ?? 1) * segment.scale,
                clipPath: undefined,
              });
              object.panoramaViewId = view.id;
              applyPanoramaSegmentClip(object);
              object.setCoords?.();
              return true;
            });
            return objects;
          });
          const restoredByView = await Promise.all(restoreTasks);
          if (!panoramaModeRef.current || viewSwitchToken !== modeToken || fabricCanvasRef.current !== c) return;
          traceDesignFlow('panorama:enter-restored', {
            restoredByView: restoredByView.map((objects, index) => ({ viewId: baseProductViews[index]?.id, count: objects.length })),
            segments: segments.map(({ viewId, destX, destWidth, scale }) => ({ viewId, destX, destWidth, scale })),
          });
          restoredByView.flat().forEach((object) => c.add(makeObjectInteractive(object)));

          segments.forEach((segment, index) => {
            const view = baseProductViews.find((candidate) => candidate.id === segment.viewId)!;
            const separator = new fabric.Line([segment.destX, 0, segment.destX, ADMIN_BASE_SIZE], {
              stroke: '#94a3b8', strokeDashArray: [6, 6], selectable: false, evented: false,
              excludeFromExport: true, isGuide: true, isGuideLine: true,
            } as any);
            if (index > 0) c.add(separator);
            const label = new fabric.Text(String(view.label || view.name || `Vista ${index + 1}`).toUpperCase(), {
              left: segment.destX + 12, top: 10, fontSize: 13, fontWeight: 'bold', fill: '#64748b',
              selectable: false, evented: false, excludeFromExport: true, isGuide: true,
            } as any);
            c.add(label);
          });
          c.selection = true;
          c.calcOffset();
          fitCanvasToContainer();
          c.requestRenderAll();
          isUpdatingHistory.current = false;
          publish3DViewSnapshots();
          window.dispatchEvent(new CustomEvent('editor:panorama-mode-changed', { detail: { enabled: true } }));
          return;
        }

        persistPanoramaViews();
        flushDraftSave();
        traceDesignFlow('panorama:exit-persisted', {
          viewCounts: Object.fromEntries(baseProductViews.map((view) => {
            try {
              const objects = JSON.parse(canvasDataRef.current[view.id] || '[]');
              return [view.id, Array.isArray(objects) ? objects.length : 0];
            } catch { return [view.id, 'invalid-json']; }
          })),
        });
        panoramaModeRef.current = false;
        // Los diseños sin límites se guardan primero en todas las vistas; al
        // regresar a una cara individual, reaplicamos inmediatamente su clip.
        unrestrictedDesignRef.current = false;
        if (safeZoneRef.current) safeZoneRef.current.set('visible', true);
        (window as any).__editorPanoramaMode = false;
        isUpdatingHistory.current = true;
        c.discardActiveObject();
        c.getObjects().slice().forEach((object: any) => c.remove(object));
        logicalCanvasWidth = ADMIN_BASE_SIZE;
        c.setDimensions({ width: ADMIN_BASE_SIZE, height: ADMIN_BASE_SIZE });
        const view = getView(currentViewIdRef.current);
        await loadViewObjects(view);
        if (viewSwitchToken !== modeToken || fabricCanvasRef.current !== c) return;
        panoramaSegments = [];
        fitCanvasToContainer();
        historyRef.current = [snapshotHistoryState()];
        redoStackRef.current = [];
        updateHistoryButtons();
        isUpdatingHistory.current = false;
        traceDesignFlow('panorama:exit-complete', { activeViewId: view.id });
        publish3DViewSnapshots();
        window.dispatchEvent(new CustomEvent('editor:panorama-mode-changed', { detail: { enabled: false } }));
        // El cambio de modo vuelve a mostrar la barra de vistas y cambia el
        // tamaño disponible del contenedor. Esperar a que React y ResizeObserver
        // apliquen ese layout antes de medir y pintar el canvas 2D evita que el
        // mockup quede invisible hasta el primer evento de puntero.
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
          if (fabricCanvasRef.current !== c || panoramaModeRef.current) return;
          fitCanvasToContainer();
          c.calcOffset();
          c.renderAll();
          c.requestRenderAll();
        }));
      };
      panoramaToggleRef.current = (enabled) => { void setPanoramaMode(enabled); };

      const activatePanoramaViewAtPointer = (event: any) => {
        if (!panoramaModeRef.current) return;
        const canvasInstance = fabricCanvasRef.current;
        const targetViewId = event?.target?.panoramaViewId as string | undefined;
        const pointer = event?.e && canvasInstance ? canvasInstance.getPointer(event.e) : null;
        const segmentFromPointer = pointer
          ? panoramaSegments.find((segment) => pointer.x >= segment.destX && pointer.x <= segment.destX + segment.destWidth)
          : undefined;
        const targetView = targetViewId
          ? baseProductViews.find((view) => view.id === targetViewId)
          : baseProductViews.find((view) => view.id === segmentFromPointer?.viewId) ?? baseProductViews[0];
        if (targetView && targetView.id !== currentViewIdRef.current) finishViewSwitch(targetView.id);
      };
      canvas.on('mouse:down', activatePanoramaViewAtPointer);
      const updatePanoramaObjectClip = (event: any) => {
        if (!panoramaModeRef.current || unrestrictedDesignRef.current) return;
        const object = event?.target;
        if (!object || object.isGuide || object.isMockup) return;
        const centerX = object.getCenterPoint?.().x ?? Number(object.left) ?? 0;
        const segment = panoramaSegments.find((candidate) => centerX >= candidate.destX && centerX < candidate.destX + candidate.destWidth);
        if (!segment) return;
        if (object.panoramaViewId === segment.viewId) return;
        object.panoramaViewId = segment.viewId;
        applyPanoramaSegmentClip(object);
        object.setCoords?.();
      };
      canvas.on('object:moving', updatePanoramaObjectClip);
      canvas.on('object:scaling', updatePanoramaObjectClip);
      canvas.on('object:modified', updatePanoramaObjectClip);

      let panoramaRefreshFrame = 0;
      const refreshPanoramaTexture = () => {
        if (!panoramaModeRef.current || panoramaRefreshFrame) return;
        panoramaRefreshFrame = window.requestAnimationFrame(() => {
          panoramaRefreshFrame = 0;
          if (!panoramaModeRef.current) return;
          persistPanoramaViews();
          publish3DViewSnapshots();
        });
      };
      ['object:moving', 'object:scaling', 'object:rotating', 'object:modified', 'object:added', 'object:removed', 'path:created', 'text:changed']
        .forEach((eventName) => canvas.on(eventName, refreshPanoramaTexture));

      // Exporta miniaturas/renders de todas las vistas para el resumen del pedido
      const exportAll = async () => {
        const c = fabricCanvasRef.current;
        if (!c) return {};

        const originalViewId = currentViewIdRef.current;
        canvasDataRef.current[originalViewId] = snapshotCurrentObjects();

        const renders: Record<string, string> = {};
        for (const view of activeProduct.views) {
          await loadViewObjects(view);
          renders[view.id] = c.toDataURL({ format: 'png', multiplier: 1 });
        }

        // Restaurar la vista original
        await loadViewObjects(getView(originalViewId));
        currentViewIdRef.current = originalViewId;
        setCurrentViewId(originalViewId);
        historyRef.current = [snapshotHistoryState()];
        redoStackRef.current = [];
        updateHistoryButtons();

        return renders;
      };

      handleRequestExport = async () => {
        const renders = await exportAll();
        window.dispatchEvent(new CustomEvent('editor:export-sides', { detail: renders }));
      };

      // ===== Render para la pestaña "Revisar" (Review Gallery) ================
      // La pantalla Revisar pide el diseño del usuario como PNG transparente
      // recortado a la zona segura de la vista solicitada. El consumidor lo
      // dibuja sobre las fotos de reseña dentro de los porcentajes guardados
      // (`masterPrintArea` / `customPrintArea`). Mismo mecanismo de capas que
      // `handleExportPrint`: las ayudas visuales nunca entran al PNG.
      handleDesignRender = async (event: Event) => {
        const c = fabricCanvasRef.current;
        if (!c) return;
        const detail = ((event as CustomEvent<{ viewId?: string; requestId?: string }>).detail || {}) as {
          viewId?: string;
          requestId?: string;
        };
        const targetView = activeProduct.views.find((view) => view.id === detail.viewId) ?? activeView;
        if (!targetView) return;

        // Si la foto de reseña pertenece a otra cara, renderizar esa cara en
        // memoria (igual que `exportAll`) y restaurar la vista activa al final.
        const originalViewId = currentViewIdRef.current;
        const mustRestore = targetView.id !== originalViewId;
        if (mustRestore) {
          canvasDataRef.current[originalViewId] = snapshotCurrentObjects();
          await loadViewObjects(targetView);
        }

        // Zona segura realmente dibujada (refleja la vista cargada arriba).
        const safeZone = safeZoneRef.current;
        const printArea = safeZone
          ? {
              x: safeZone.left ?? 0,
              y: safeZone.top ?? 0,
              width: safeZone.getScaledWidth?.() ?? safeZone.width ?? 0,
              height: safeZone.getScaledHeight?.() ?? safeZone.height ?? 0,
            }
          : getRenderedPrintArea(targetView);

        const systemLayers = c.getObjects().filter((object: any) =>
          object.isMockup || object.isGuide || object.isGuideLine || object.isCropOverlay || object.isDesignBackground,
        );
        const layerState = systemLayers.map((object: any) => ({
          object,
          visible: object.visible,
          excludeFromExport: object.excludeFromExport,
        }));
        const originalBackground = c.backgroundImage;
        const originalBackgroundColor = c.backgroundColor;
        const originalClipPath = c.clipPath;

        // Caja realmente recortada, en porcentaje relativo a la imagen base
        // (mismo marco que `masterPrintArea` en Revisar). Si la opción activa
        // define una zona segura propia, este rectángulo difiere del de la
        // vista base y ReviewStage DEBE dibujar el PNG aquí; usar siempre la
        // caja maestra estiraría el diseño (proporción distinta) y "no
        // coincidiría" con lo diseñado.
        const referenceBounds = activeMockupBounds.width > 0 && activeMockupBounds.height > 0
          ? activeMockupBounds
          : { left: 0, top: 0, ...logicalCanvasSize() };
        const areaPercent = printArea.width > 0 && printArea.height > 0
          ? {
              xPercent: ((printArea.x - referenceBounds.left) * 100) / referenceBounds.width,
              yPercent: ((printArea.y - referenceBounds.top) * 100) / referenceBounds.height,
              widthPercent: (printArea.width * 100) / referenceBounds.width,
              heightPercent: (printArea.height * 100) / referenceBounds.height,
              // La forma viajando con la caja le dice a Revisar si debe recortar
              // el compuesto con curva (óvalo/redondeado) o no. Se lee del área
              // resuelta (opción activa o vista base), no del objeto guía.
              ...(() => {
                const resolvedArea = getRenderedPrintArea(targetView);
                return {
                  ...(resolvedArea.shape ? { shape: resolvedArea.shape } : {}),
                  ...(resolvedArea.radius !== undefined ? { radius: resolvedArea.radius } : {}),
                };
              })(),
            }
          : undefined;

        let designPNG = '';
        // true si el export falló por canvas "tainted" (imagen externa sin
        // CORS): ReviewStage lo traduce a un mensaje de error claro.
        let tainted = false;
        try {
          if (printArea.width > 0 && printArea.height > 0) {
            // Las capas técnicas se ocultan, PERO el relleno de la zona
            // segura (isDesignBackground) es parte del diseño imprimible:
            // viaja en el PNG para que el taller reciba el color elegido.
            systemLayers.forEach((object: any) => {
              if (object.isDesignBackground) return;
              object.set({ visible: false, excludeFromExport: true });
            });
            c.backgroundImage = null;
            c.backgroundColor = '';
            c.clipPath = undefined;
            c.getObjects().forEach((object: any) => object.setCoords());
            c.renderAll();
            // PNG transparente con resolución determinista (~1400 px en el
            // lado mayor, entre 2× y 4×): nitidez suficiente para el visor de
            // la pestaña Revisar sin inflar la memoria. Las coordenadas se
            // convierten al espacio de pantalla que espera el recorte de
            // Fabric (ver `buildCropExportOptions`).
            const pxPerLogical = Math.min(4, Math.max(2, 1400 / Math.max(printArea.width, printArea.height)));
            designPNG = c.toDataURL(buildCropExportOptions(c, printArea, pxPerLogical));
          }
        } catch (exportError) {
          // Un mockup cross-origin sin cabeceras CORS "contamina" (taints) el
          // lienzo y toDataURL lanza SecurityError ("The operation is
          // insecure."). El error NO debe escapar como rejection sin manejar
          // (el listener de EditorShell nadie lo espera y Next tumbaría la
          // página): respondemos PNG vacío + tainted, y ReviewStage muestra la
          // explicación en su propia tarjeta de error.
          console.error('❌ [REVIEW] El lienzo no pudo exportar el diseño:', exportError);
          designPNG = '';
          tainted = exportError instanceof DOMException
            ? exportError.name === 'SecurityError'
            : /insecure|tainted/i.test(String(exportError));
        } finally {
          c.backgroundImage = originalBackground;
          c.backgroundColor = originalBackgroundColor;
          c.clipPath = originalClipPath;
          layerState.forEach(({ object, visible, excludeFromExport }: {
            object: any;
            visible: boolean;
            excludeFromExport: boolean;
          }) => object.set({ visible, excludeFromExport }));
          if (mustRestore) {
            await loadViewObjects(getView(originalViewId));
            historyRef.current = [snapshotHistoryState()];
            redoStackRef.current = [];
            updateHistoryButtons();
          }
          c.renderAll();
        }

        window.dispatchEvent(
          new CustomEvent('editor:design-render', {
            detail: { requestId: detail.requestId, viewId: targetView.id, designPNG, tainted, area: areaPercent },
          }),
        );
      };

      // Exporta sólo el arte del usuario, recortado al área imprimible de la
      // cara actual. El canvas vuelve exactamente a su estado visual previo
      // incluso si la generación del PNG falla.
      const exportToPrint = async () => {
        const c = fabricCanvasRef.current;
        if (!c || !activeProduct.views.length || exportInProgressRef.current) return;
        exportInProgressRef.current = true;
        const originalViewId = currentViewIdRef.current;
        const wasPanorama = panoramaModeRef.current;
        if (!wasPanorama) canvasDataRef.current[originalViewId] = snapshotCurrentObjects();
        const printFiles: Array<{ name: string; data: Blob }> = [];
        const panoramaPngs: Blob[] = [];
        const productionNotes = ['Archivos PNG listos para impresión.', 'Cada vista se exporta recortada a su área imprimible.'];
        const materialColors = Object.fromEntries((activeProduct.customizableParts ?? []).map((part) => [
          part.meshName,
          componentColorsRef.current[part.meshName] ?? part.defaultColor ?? '#cbd5e1',
        ]));
        const printBaseParts = (activeProduct.customizableParts ?? []).filter((part) =>
          part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName),
        );
        if (printBaseParts.length) {
          productionNotes.push(`Color base impreso: ${printBaseParts.map((part) => `${part.label || part.meshName} ${materialColors[part.meshName]}`).join(', ')}.`);
        }
        const nonPrintParts = (activeProduct.customizableParts ?? []).filter((part) =>
          !(part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName)),
        );
        if (nonPrintParts.length) {
          productionNotes.push(`Colores físicos de referencia (no incluidos en el PNG de impresión): ${nonPrintParts.map((part) => `${part.label || part.meshName} ${materialColors[part.meshName]}`).join(', ')}.`);
        }
        setIsExporting(true);
        window.dispatchEvent(new CustomEvent('editor:export-started'));
        try {
          if (wasPanorama && panoramaSegments.length) {
            const systemLayers = c.getObjects().filter((object: any) =>
              object.isMockup || object.isGuide || object.isGuideLine || object.isCropOverlay,
            );
            const layerState = systemLayers.map((object: any) => ({ object, visible: object.visible, excludeFromExport: object.excludeFromExport }));
            const originalBackground = c.backgroundImage;
            const originalBackgroundColor = c.backgroundColor;
            const originalClipPath = c.clipPath;
            try {
              systemLayers.forEach((object: any) => object.set({ visible: false, excludeFromExport: true }));
              c.backgroundImage = null;
              c.backgroundColor = '';
              c.clipPath = undefined;
              c.getObjects().forEach((object: any) => object.setCoords());
              c.renderAll();

              const renderPng = async (area: PrintArea, pixelsPerLogical: number) => {
                const options = buildCropExportOptions(c, area, pixelsPerLogical);
                const exportCanvas = c.toCanvasElement(options.multiplier, options) as HTMLCanvasElement;
                const dimensions = { width: exportCanvas.width, height: exportCanvas.height };
                const blob = await new Promise<Blob>((resolve, reject) => {
                  exportCanvas.toBlob((value) => value ? resolve(value) : reject(new Error('No se pudo codificar el PNG.')), 'image/png');
                });
                exportCanvas.width = 0;
                exportCanvas.height = 0;
                return { blob, ...dimensions };
              };

              for (const segment of panoramaSegments) {
                const view = getView(segment.viewId);
                const area = { x: segment.destX, y: 0, width: segment.destWidth, height: ADMIN_BASE_SIZE };
                const widthCm = activeProduct.printWidthCm ?? 20;
                const heightCm = activeProduct.printHeightCm ?? 20;
                const requestedScale = Math.max(1,
                  Math.ceil(((widthCm / 2.54) * 300) / area.width),
                  Math.ceil(((heightCm / 2.54) * 300) / area.height));
                const pixelsPerLogical = Math.min(requestedScale, 8192 / Math.max(area.width, area.height));
                const rendered = await renderPng(area, pixelsPerLogical);
                const safeName = (view.name || view.label || view.id).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'vista';
                printFiles.push({ name: `impresion-${safeName}-${view.id}.png`, data: rendered.blob });
                const dpiX = Math.round(rendered.width / (widthCm / 2.54));
                const dpiY = Math.round(rendered.height / (heightCm / 2.54));
                productionNotes.push(`${view.name || view.id}: ${rendered.width} x ${rendered.height} px; tamaño previsto ${widthCm} x ${heightCm} cm; resolución aprox. ${dpiX} x ${dpiY} DPI.`);
              }

              const panoramaArea = { x: 0, y: 0, ...logicalCanvasSize() };
              const totalWidthCm = (activeProduct.printWidthCm ?? 20) * panoramaSegments.length;
              const totalHeightCm = activeProduct.printHeightCm ?? 20;
              const requestedPanoramaScale = Math.max(1,
                Math.ceil(((totalWidthCm / 2.54) * 300) / panoramaArea.width),
                Math.ceil(((totalHeightCm / 2.54) * 300) / panoramaArea.height));
              const panoramaScale = Math.min(requestedPanoramaScale, 30000 / panoramaArea.width, 8192 / panoramaArea.height, Math.sqrt(32_000_000 / (panoramaArea.width * panoramaArea.height)));
              const panorama = await renderPng(panoramaArea, panoramaScale);
              printFiles.push({ name: 'diseno-sin-limites-todas-las-vistas.png', data: panorama.blob });
              productionNotes.push(`PNG panorámico: ${panorama.width} x ${panorama.height} px; se exportó desde el lienzo original, sin guías ni separadores.`);
            } finally {
              c.backgroundImage = originalBackground;
              c.backgroundColor = originalBackgroundColor;
              c.clipPath = originalClipPath;
              layerState.forEach(({ object, visible, excludeFromExport }: any) => object.set({ visible, excludeFromExport }));
              c.renderAll();
            }
          } else {
          for (const view of activeProduct.views) {
            await loadViewObjects(view);
            const safeZone = safeZoneRef.current;
            const printArea = safeZone
              ? { x: safeZone.left ?? 0, y: safeZone.top ?? 0, width: safeZone.getScaledWidth?.() ?? safeZone.width ?? 0, height: safeZone.getScaledHeight?.() ?? safeZone.height ?? 0 }
              : getRenderedPrintArea(view);
            if (printArea.width <= 0 || printArea.height <= 0) throw new Error(`La vista ${view.name || view.id} no tiene un área de impresión válida.`);

            const systemLayers = c.getObjects().filter((object: any) =>
              object.isMockup || object.isGuide || object.isGuideLine || object.isCropOverlay || object.isDesignBackground,
            );
            const layerState = systemLayers.map((object: any) => ({ object, visible: object.visible, excludeFromExport: object.excludeFromExport }));
            const originalBackground = c.backgroundImage;
            const originalBackgroundColor = c.backgroundColor;
            const originalClipPath = c.clipPath;
            try {
              systemLayers.forEach((object: any) => {
                if (!object.isDesignBackground) object.set({ visible: false, excludeFromExport: true });
              });
              c.backgroundImage = null;
              c.backgroundColor = '';
              c.clipPath = undefined;
              c.getObjects().forEach((object: any) => object.setCoords());
              c.renderAll();

              const widthCm = activeProduct.printWidthCm ?? 20;
              const heightCm = activeProduct.printHeightCm ?? 20;
              const requestedPixelsPerLogical = Math.max(1,
                Math.ceil(((widthCm / 2.54) * 300) / printArea.width),
                Math.ceil(((heightCm / 2.54) * 300) / printArea.height));
              const pixelsPerLogical = Math.min(requestedPixelsPerLogical, 8192 / Math.max(printArea.width, printArea.height));
              const exportOptions = buildCropExportOptions(c, printArea, pixelsPerLogical);
              const exportCanvas = c.toCanvasElement(exportOptions.multiplier, exportOptions) as HTMLCanvasElement;
              const outputWidth = exportCanvas.width;
              const outputHeight = exportCanvas.height;
              const png = await new Promise<Blob>((resolve, reject) => {
                exportCanvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('No se pudo codificar el PNG.')), 'image/png');
              });
              exportCanvas.width = 0;
              exportCanvas.height = 0;
              const safeName = (view.name || view.label || view.id).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'vista';
              printFiles.push({ name: `impresion-${safeName}-${view.id}.png`, data: png });
              panoramaPngs.push(png);
              const dpiX = Math.round(outputWidth / (widthCm / 2.54));
              const dpiY = Math.round(outputHeight / (heightCm / 2.54));
              productionNotes.push(`${view.name || view.id}: ${outputWidth} x ${outputHeight} px; tamaño previsto ${widthCm} x ${heightCm} cm; resolución aprox. ${dpiX} x ${dpiY} DPI.`);
            } finally {
              c.backgroundImage = originalBackground;
              c.backgroundColor = originalBackgroundColor;
              c.clipPath = originalClipPath;
              layerState.forEach(({ object, visible, excludeFromExport }: any) => object.set({ visible, excludeFromExport }));
              c.renderAll();
            }
          }

          // Une las áreas imprimibles de las vistas en una sola tira PNG,
          // conservando la proporción de cada cara y un fondo transparente.
          const bitmaps = await Promise.all(panoramaPngs.map((png) => createImageBitmap(png)));
          try {
            const sourceWidth = bitmaps.reduce((sum, bitmap) => sum + bitmap.width, 0);
            const sourceHeight = Math.max(...bitmaps.map((bitmap) => bitmap.height));
            const scale = Math.min(1, 30000 / sourceWidth, 8192 / sourceHeight, Math.sqrt(32_000_000 / (sourceWidth * sourceHeight)));
            const composite = document.createElement('canvas');
            composite.width = Math.max(1, Math.floor(sourceWidth * scale));
            composite.height = Math.max(1, Math.floor(sourceHeight * scale));
            const context = composite.getContext('2d');
            if (!context) throw new Error('No se pudo crear el lienzo para la imagen panorámica.');
            let left = 0;
            bitmaps.forEach((bitmap) => {
              const width = bitmap.width * scale;
              const height = bitmap.height * scale;
              context.drawImage(bitmap, left, (composite.height - height) / 2, width, height);
              left += width;
            });
            const panoramaPng = await new Promise<Blob>((resolve, reject) => {
              composite.toBlob((blob) => blob ? resolve(blob) : reject(new Error('No se pudo generar el PNG de todas las vistas.')), 'image/png');
            });
            printFiles.push({ name: 'diseno-sin-limites-todas-las-vistas.png', data: panoramaPng });
            productionNotes.push(`Imagen panorámica conjunta: ${composite.width} x ${composite.height} px, vistas en el mismo orden que el producto.`);
            composite.width = 0;
            composite.height = 0;
          } finally {
            bitmaps.forEach((bitmap) => bitmap.close());
          }
          }

          printFiles.push({ name: 'LEEME-produccion.txt', data: new Blob([productionNotes.join('\n')], { type: 'text/plain;charset=utf-8' }) });
          const archive = await createStoredZip(printFiles);
          const link = document.createElement('a');
          const productName = activeProduct.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'producto';
          link.download = `archivos-imprenta-${productName}.zip`;
          link.href = URL.createObjectURL(archive);
          link.click();
          window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
          window.dispatchEvent(new CustomEvent('editor:export-completed', { detail: { viewCount: activeProduct.views.length } }));
        } catch (error) {
          console.error('No se pudieron exportar los archivos para imprenta.', error);
          window.dispatchEvent(new CustomEvent('editor:export-error', { detail: { message: error instanceof Error ? error.message : 'No fue posible generar los archivos de impresión.' } }));
        } finally {
          try {
            if (!wasPanorama) {
              await loadViewObjects(getView(originalViewId));
              currentViewIdRef.current = originalViewId;
              setCurrentViewId(originalViewId);
              historyRef.current = [snapshotHistoryState()];
              redoStackRef.current = [];
              updateHistoryButtons();
            }
            c.requestRenderAll();
          } catch (restoreError) {
            console.error('No se pudo restaurar la vista activa después de exportar.', restoreError);
            window.dispatchEvent(new CustomEvent('editor:export-error', { detail: { message: 'Los archivos se procesaron, pero no se pudo restaurar la vista del editor.' } }));
          } finally {
            exportInProgressRef.current = false;
            setIsExporting(false);
          }
        }
      };

      handleExportPrint = exportToPrint;

      const exportDesignFiles = async (): Promise<ExportedDesignFiles | null> => {
        const c = fabricCanvasRef.current;
        if (!c || !activeView) return null;
        const printArea = getRenderedPrintArea(activeView);
        if (printArea.width <= 0 || printArea.height <= 0) return null;

        const systemLayers = c.getObjects().filter((object: any) =>
          object.isMockup || object.isGuide || object.isGuideLine || object.isCropOverlay || object.isDesignBackground,
        );
        const layerState = systemLayers.map((object: any) => ({
          object,
          visible: object.visible,
          excludeFromExport: object.excludeFromExport,
        }));
        const originalBackground = c.backgroundImage;
        const originalBackgroundColor = c.backgroundColor;
        const originalClipPath = c.clipPath;
        try {
          // Preview HD: sólo se ocultan las guías. El mockup se incluye de
          // manera explícita aunque Fabric lo marque excludeFromExport.
          systemLayers.forEach((object: any) => {
            if (object.isGuide || object.isGuideLine || object.isCropOverlay) object.set('visible', false);
            if (object.isMockup) object.set({ visible: true, excludeFromExport: false });
          });
          c.renderAll();
          const previewImage = c.toDataURL({ format: 'png', quality: 1, multiplier: 2 });

          // Producción: las capas técnicas nunca llegan al archivo plano,
          // salvo el relleno de la zona segura (isDesignBackground), que es
          // diseño imprimible y debe llevar el color elegido por el cliente.
          systemLayers.forEach((object: any) => {
            if (object.isDesignBackground) return;
            object.set({ visible: false, excludeFromExport: true });
          });
          c.backgroundImage = null;
          c.backgroundColor = '';
          // Los clipPaths individuales de los objetos se mantienen para que
          // ningún arte fuera del área imprimible llegue al taller.
          c.clipPath = undefined;
          c.renderAll();
          const printSVG = c.toSVG();

          const widthCm = activeProduct.printWidthCm ?? 20;
          const heightCm = activeProduct.printHeightCm ?? 20;
          // Píxeles deseados por unidad LÓGICA para alcanzar los 300 dpi
          // físicos; `buildCropExportOptions` ya reparte esa resolución entre
          // el multiplicador y el fitZoom vigente.
          const pxPerLogical = Math.max(
            4,
            Math.ceil(((widthCm / 2.54) * 300) / printArea.width),
            Math.ceil(((heightCm / 2.54) * 300) / printArea.height),
          );
          const printPNG = c.toDataURL(buildCropExportOptions(c, printArea, pxPerLogical));

          const designJSON = c.toJSON(['id', 'label', 'layerName', 'isLock']) as Record<string, any>;
          designJSON.objects = c.getObjects()
            .filter(isDraftDesignObject)
            .map((object: any) => object.toJSON(['id', 'label', 'layerName', 'isLock']));

          return { previewImage, printSVG, printPNG, designJSON };
        } finally {
          c.backgroundImage = originalBackground;
          c.backgroundColor = originalBackgroundColor;
          c.clipPath = originalClipPath;
          layerState.forEach(({ object, visible, excludeFromExport }: {
            object: any;
            visible: boolean;
            excludeFromExport: boolean;
          }) => object.set({ visible, excludeFromExport }));
          c.renderAll();
        }
      };

      const getNormalizedPrintArea = (view: ProductView): PrintArea => getPercentPrintArea(view);

      handleSaveDesign = async (): Promise<SavedDesignPayload | null> => {
        const errors: string[] = [];
        if (!activeProduct.id || !activeProduct.name) errors.push('El producto seleccionado no es válido.');
        if (!activeProduct.views.length) errors.push('El producto no tiene vistas configuradas.');

        // Guarda la cara actualmente visible antes de recorrer las demás.
        canvasDataRef.current[currentViewIdRef.current] = snapshotCurrentObjects();
        const hasDesign = Object.values(canvasDataRef.current).some((serialized) => {
          try { return Boolean(serialized && JSON.parse(serialized).length); } catch { return false; }
        });
        if (!hasDesign) errors.push('Agrega al menos un elemento al diseño antes de guardar.');
        if (errors.length) {
          window.dispatchEvent(new CustomEvent<SaveDesignResult>('editor:save-result', {
            detail: { valid: false, errors },
          }));
          return null;
        }

        const originalViewId = currentViewIdRef.current;
        const views: SavedDesignPayload['views'] = [];
        setIsExporting(true);
        try {
          for (const view of activeProduct.views) {
            await loadViewObjects(view);
            const files = await exportDesignFiles();
            if (!files) throw new Error(`No se pudieron exportar los archivos de ${view.name || view.id}.`);
            views.push({
              id: view.id,
              name: view.name || view.label || view.id,
              printArea: getNormalizedPrintArea(view),
              printAreaUnit: 'percent',
              canvasJson: JSON.stringify(files.designJSON),
              printFile: files.printPNG,
              preview: files.previewImage,
              files,
            });
          }
        } catch (error) {
          console.error('No se pudo preparar el diseño para guardar.', error);
          errors.push('No fue posible generar los archivos del diseño. Intenta de nuevo.');
        } finally {
          await loadViewObjects(getView(originalViewId));
          currentViewIdRef.current = originalViewId;
          setCurrentViewId(originalViewId);
          historyRef.current = [snapshotHistoryState()];
          redoStackRef.current = [];
          updateHistoryButtons();
          setIsExporting(false);
        }

        if (errors.length || views.some((view) => !view.printFile)) {
          if (!errors.length) errors.push('Una o más vistas no pudieron generar su archivo de impresión.');
          window.dispatchEvent(new CustomEvent<SaveDesignResult>('editor:save-result', {
            detail: { valid: false, errors },
          }));
          return null;
        }

        const payload: SavedDesignPayload = {
          schemaVersion: 1,
          createdAt: new Date().toISOString(),
          product: {
            id: activeProduct.id, name: activeProduct.name, category: activeProduct.category,
            unitPrice: activeProduct.price, canvasWidth: activeProduct.canvasWidth,
            canvasHeight: activeProduct.canvasHeight, printWidthCm: activeProduct.printWidthCm,
            printHeightCm: activeProduct.printHeightCm,
          },
          productMaterialColors: Object.fromEntries((activeProduct.customizableParts ?? []).map((part) => [
            part.meshName,
            componentColorsRef.current[part.meshName] ?? part.defaultColor ?? '#cbd5e1',
          ])),
          quantity: addonOrderRef.current.quantity,
          currency: 'USD',
          addons: addonOrderRef.current.addons,
          basePrice: addonOrderRef.current.basePrice,
          sideExtra: addonOrderRef.current.sideExtra,
          printingRule: addonOrderRef.current.printingRule,
          coveragePercentage: addonOrderRef.current.coveragePercentage,
          isDoubleSidedUsed: addonOrderRef.current.isDoubleSidedUsed,
          totalPrice: addonOrderRef.current.totalPrice,
          pricingBreakdown: addonOrderRef.current.calculation ?? undefined,
          views,
        };
        // Punto de integración para API, carrito o base de datos.
        window.dispatchEvent(new CustomEvent<SavedDesignPayload>('editor:design-saved', { detail: payload }));
        window.dispatchEvent(new CustomEvent<SaveDesignResult>('editor:save-result', {
          detail: { valid: true, errors: [], payload },
        }));
        return payload;
      };

      handleAddToCart = async (event: Event) => {
        const cartDetail = (event as CustomEvent<{
          productId?: string;
          price?: number;
          basePrice?: number;
          totalPrice?: number;
          sideExtra?: number;
          printingRule?: 'single-sided' | 'double-sided' | 'full-wrap';
          coveragePercentage?: number;
          isDoubleSidedUsed?: boolean;
          addons?: Array<{ id: string; name: string; price: number; perSide?: boolean; userText?: string }>;
          selections?: Record<string, unknown>;
          quantity?: number;
          minimumQuantity?: number;
          calculation?: PriceCalculation;
          pricingContext?: {
            product: Pick<Product, 'price' | 'basePrice' | 'discountPercentage' | 'pricingSchema' | 'pricingRules'>;
            selectedVariant: { id?: string; variantId?: string; priceDelta?: number; priceModifier?: number } | null;
            canvasState: { usedViewIds?: string[]; designedSideCount?: number; isDoubleSidedUsed?: boolean; hasDesign?: boolean; coveragePercentage?: number; backgroundCoversArea?: boolean };
            addons: Array<{ price: number; perSide?: boolean }>;
          };
        }>).detail ?? {};
        const payload = await handleSaveDesign();
        if (!payload) {
          window.dispatchEvent(new CustomEvent('editor:cart-design-error'));
          return;
        }
        const cartItem = {
          id: crypto.randomUUID(),
          productId: activeProduct.id,
          price: cartDetail.price ?? activeProduct.price,
          basePrice: cartDetail.basePrice ?? activeProduct.price,
          totalPrice: cartDetail.totalPrice ?? cartDetail.price ?? activeProduct.price,
          sideExtra: cartDetail.sideExtra ?? addonOrderRef.current.sideExtra,
          printingRule: cartDetail.printingRule ?? addonOrderRef.current.printingRule,
          coveragePercentage: cartDetail.coveragePercentage ?? addonOrderRef.current.coveragePercentage,
          isDoubleSidedUsed: cartDetail.isDoubleSidedUsed ?? addonOrderRef.current.isDoubleSidedUsed,
          addons: cartDetail.addons ?? addonOrderRef.current.addons,
          minimumQuantity: cartDetail.minimumQuantity ?? 1,
          pricingContext: cartDetail.pricingContext,
          pricingBreakdown: cartDetail.calculation ?? addonOrderRef.current.calculation ?? undefined,
          selections: cartDetail.selections ?? {},
          design: { ...payload, quantity: Math.max(cartDetail.minimumQuantity ?? 1, Number(cartDetail.quantity) || 1), totalPrice: cartDetail.totalPrice ?? payload.totalPrice, pricingBreakdown: cartDetail.calculation ?? payload.pricingBreakdown },
          addedAt: Date.now(),
        };
        useCartStore.getState().addDesignItem(cartItem);
        // Punto de enlace para un POST /api/checkout o una UI de carrito.
        window.dispatchEvent(new CustomEvent('editor:cart-item-ready', { detail: cartItem }));
        handleClearDraft();
      };

      handleAddonsChanged = (event: Event) => {
        const detail = (event as CustomEvent<{ addons?: Array<{ id: string; name: string; price: number; perSide?: boolean; userText?: string }>; basePrice?: number; sideExtra?: number; printingRule?: 'single-sided' | 'double-sided' | 'full-wrap'; coveragePercentage?: number; isDoubleSidedUsed?: boolean; quantity?: number; calculation?: PriceCalculation; totalPrice?: number }>).detail;
        addonOrderRef.current = { addons: detail?.addons ?? [], basePrice: detail?.basePrice ?? activeProduct.basePrice ?? activeProduct.price, sideExtra: detail?.sideExtra ?? 0, printingRule: detail?.printingRule ?? 'single-sided', coveragePercentage: detail?.coveragePercentage ?? 0, isDoubleSidedUsed: detail?.isDoubleSidedUsed ?? false, quantity: detail?.quantity ?? 1, calculation: detail?.calculation ?? null, totalPrice: detail?.totalPrice ?? activeProduct.basePrice ?? activeProduct.price };
      };

      // Alineación / centrado del objeto dentro de la Zona Segura (printArea) de la
      // vista activa. Versión limpia: garantiza que el objeto conserve los permisos de
      // arrastre y reafirma la interactividad global del lienzo al terminar.
      handleAlign = (e: Event) => {
        const customEvent = e as CustomEvent<{ alignment?: string }>;
        const alignment = customEvent.detail?.alignment;
        const canvas = fabricCanvasRef.current;
        if (!canvas || !alignment) return;

        const obj = canvas.getActiveObject();
        if (!obj || (obj as any).isGuide) return;

        // La guía ya se calcula sobre el mockup renderizado y coincide con el
        // clipPath. Usarla evita centrar respecto al canvas completo.
        const safeZone = safeZoneRef.current;
        const printArea = safeZone
          ? {
              x: safeZone.left ?? 0,
              y: safeZone.top ?? 0,
              width: safeZone.getScaledWidth?.() ?? safeZone.width ?? 0,
              height: safeZone.getScaledHeight?.() ?? safeZone.height ?? 0,
            }
          : getRenderedPrintArea(activeView);

        // Alinear usando el bounding box transformado. En textos, el punto
        // `left/top` depende del origen (y puede estar rotado o escalado), por
        // eso asignarlo directamente al borde de la zona produce desfases.
        const objBounds = obj.getBoundingRect(true);
        let targetLeft = objBounds.left;
        let targetTop = objBounds.top;
        if (alignment === 'center-h' || alignment === 'center-both') {
          targetLeft = printArea.x + (printArea.width - objBounds.width) / 2;
        } else if (alignment === 'left') {
          targetLeft = printArea.x;
        } else if (alignment === 'right') {
          targetLeft = printArea.x + printArea.width - objBounds.width;
        }
        if (alignment === 'center-v' || alignment === 'center-both') {
          targetTop = printArea.y + (printArea.height - objBounds.height) / 2;
        } else if (alignment === 'top') {
          targetTop = printArea.y;
        } else if (alignment === 'bottom') {
          targetTop = printArea.y + printArea.height - objBounds.height;
        }

        obj.set({
          left: obj.left + targetLeft - objBounds.left,
          top: obj.top + targetTop - objBounds.top,
        });

        obj.setCoords();
        canvas.setActiveObject(obj);

        // Reafirmar la interactividad global del lienzo tras alinear
        canvas.selection = true;
        canvas.interactive = true;
        canvas.skipTargetFind = false;
        canvas.calcOffset();
        canvas.requestRenderAll();

        saveState();
      };

      // Helper eliminado a propósito: la carga por familia vive en
      // lib/googleFonts.ts (loadGoogleFonts), que pide a css2 SÓLO los pesos
      // que cada familia sirve (el antiguo inline pedía wght@400;700 siempre
      // y devolvía 400 en monopeso como Anton o Bungee).

      const applyCharacterStyle = (target: any, formatting: Record<string, unknown>) => {
        const remembered = textSelectionRef.current;
        const range = remembered && remembered.target === target && remembered.end > remembered.start
          ? remembered
          : target.isEditing && Number(target.selectionEnd) > Number(target.selectionStart)
            ? { target, start: Number(target.selectionStart), end: Number(target.selectionEnd) }
            : null;
        if (range && typeof target.setSelectionStyles === 'function') {
          target.setSelectionStyles(formatting, range.start, range.end);
          // Cambiar la fuente/tamaño puede modificar el wrapping de un Textbox.
          target.initDimensions?.();
          target.setCoords?.();
          // Los controles HTML de la barra (color, fuente, tamaño) pueden
          // quitar el foco del textarea oculto de Fabric. Al perderlo, Fabric
          // sale del modo de edición y elimina el resaltado aunque el formato
          // ya se haya aplicado. Reabrimos la edición con el mismo rango.
          textSelectionRef.current = { target, start: range.start, end: range.end };
          if (quickTextSelectionActiveRef.current) {
            window.dispatchEvent(new CustomEvent('editor:restore-quick-text-selection', {
              detail: { target, start: range.start, end: range.end },
            }));
            return true;
          }
          requestAnimationFrame(() => {
            const currentCanvas = fabricCanvasRef.current;
            const active = currentCanvas?.getActiveObject?.();
            if (!currentCanvas || !active || !textTargetsOf(active).includes(target)) return;
            target.selectionStart = range.start;
            target.selectionEnd = range.end;
            if (!target.isEditing && typeof target.enterEditing === 'function') target.enterEditing();
            target.selectionStart = range.start;
            target.selectionEnd = range.end;
            if (target.hiddenTextarea) {
              target.hiddenTextarea.value = target.text ?? '';
              target.hiddenTextarea.setSelectionRange(range.start, range.end);
              target.hiddenTextarea.focus({ preventScroll: true });
            }
            currentCanvas.requestRenderAll();
          });
          return true;
        }
        target.set(formatting);
        target.initDimensions?.();
        target.setCoords?.();
        return false;
      };

      // --- Listeners para emitir eventos de selección ---
      const emitSelection = () => {
        // Refrescar bordes y controles de la selección inmediatamente.
        canvas.calcOffset();
        canvas.requestRenderAll();
        const activeObject = canvas.getActiveObject();

        let fill: string | undefined = activeObject ? activeObject.get('fill') : undefined;
        // Combos de texto (Group de ITexts de la galería) y grupos SVG: el color
        // sale del primer hijo con relleno visible; para los combos, además, la
        // fuente/tamaño de la primera capa de texto y la marca `containsText`
        // con la que la barra muestra los controles de texto.
        let fontFamily: unknown = activeObject ? activeObject.get('fontFamily') : undefined;
        let fontSize: unknown = activeObject ? activeObject.get('fontSize') : undefined;
        let containsText = false;
        if (activeObject && (activeObject.type === 'group' || activeObject._objects)) {
          const children =
            activeObject.getObjects && typeof activeObject.getObjects === 'function'
              ? activeObject.getObjects()
              : [];
          const firstFilled = children.find(
            (c: any) => c.fill && c.fill !== 'none' && c.fill !== 'transparent' && c.fill !== '',
          );
          fill = (firstFilled ? firstFilled.fill : children[0]?.fill) ?? fill;
          const textChild = children.find(
            (child: any) => child?.type === 'i-text' || child?.type === 'text',
          );
          containsText = Boolean(textChild);
          if (textChild) {
            fontFamily = textChild.get('fontFamily');
            fontSize = textChild.get('fontSize');
          }
        }

        // Emitir evento unificado de cambio de selección (SIEMPRE con detail)
        setIsImageSelected(!!(activeObject && activeObject.type === 'image'));
        window.dispatchEvent(new CustomEvent('editor:selection-changed', {
          detail: {
            selectedObject: activeObject ? {
              type: activeObject.type,
              fill: fill ?? '#000000',
              fontFamily,
              fontSize,
              containsText,
            } : null
          }
        }));
      };

      const rememberTextSelection = (event: any) => {
        const target = event?.target;
        if (!target || !textTargetsOf(target).length) return;
        quickTextSelectionActiveRef.current = false;
        // Fabric dispara `text:selection:changed` ANTES de actualizar los
        // índices internos. Leerlos en la microtarea siguiente evita guardar
        // el rango anterior (normalmente colapsado en el cursor).
        queueMicrotask(() => {
          if (fabricCanvasRef.current?.getActiveObject?.() !== target) return;
          const start = Number(target.selectionStart ?? 0);
          const end = Number(target.selectionEnd ?? start);
          if (end > start) textSelectionRef.current = { target, start, end };
          else if (textSelectionRef.current?.target === target) textSelectionRef.current = null;
          const selectedStyles = end > start && typeof target.getSelectionStyles === 'function'
            ? target.getSelectionStyles(start, end)
            : [];
          const firstStyle = selectedStyles[0] ?? {};
          window.dispatchEvent(new CustomEvent('editor:selection-changed', {
            detail: { selectedObject: {
              type: target.type,
              fill: firstStyle.fill ?? target.fill ?? '#000000',
              fontFamily: firstStyle.fontFamily ?? target.fontFamily,
              fontSize: firstStyle.fontSize ?? target.fontSize,
              fontWeight: firstStyle.fontWeight ?? target.fontWeight,
              fontStyle: firstStyle.fontStyle ?? target.fontStyle,
              underline: firstStyle.underline ?? target.underline,
              linethrough: firstStyle.linethrough ?? target.linethrough,
              textAlign: target.textAlign,
              isTextEditing: Boolean(target.isEditing),
              hasTextSelection: end > start,
            } },
          }));
        });
      };

      handleQuickTextSelection = (event: Event) => {
        const detail = (event as CustomEvent<{ target?: any; start?: number; end?: number }>).detail;
        const target = detail?.target;
        const start = Number(detail?.start);
        const end = Number(detail?.end);
        if (!target || !textTargetsOf(target).length || !Number.isFinite(start) || !Number.isFinite(end)) return;
        quickTextSelectionActiveRef.current = end > start;
        textSelectionRef.current = end > start ? { target, start, end } : null;
        const selectedStyles = end > start && typeof target.getSelectionStyles === 'function'
          ? target.getSelectionStyles(start, end)
          : [];
        const firstStyle = selectedStyles[0] ?? {};
        window.dispatchEvent(new CustomEvent('editor:selection-changed', {
          detail: { selectedObject: {
            type: target.type,
            fill: firstStyle.fill ?? target.fill ?? '#000000',
            fontFamily: firstStyle.fontFamily ?? target.fontFamily,
            fontSize: firstStyle.fontSize ?? target.fontSize,
            fontWeight: firstStyle.fontWeight ?? target.fontWeight,
            fontStyle: firstStyle.fontStyle ?? target.fontStyle,
            underline: firstStyle.underline ?? target.underline,
            linethrough: firstStyle.linethrough ?? target.linethrough,
            textAlign: target.textAlign,
            hasTextSelection: end > start,
          } },
        }));
      };

      canvas.on('selection:created', emitSelection);
      canvas.on('selection:updated', emitSelection);
      canvas.on('text:selection:changed', rememberTextSelection);
      canvas.on('selection:cleared', () => {
        textSelectionRef.current = null;
        setIsImageSelected(false);
        window.dispatchEvent(new CustomEvent('editor:selection-changed', {
          detail: { selectedObject: null }
        }));
      });

      // --- Listeners para recibir cambios desde la barra de herramientas ---
      handleColorChange = (e: Event) => {
        const customEvent = e as CustomEvent<{ color?: string }>;
        const newColor = customEvent.detail?.color;
        const canvas = fabricCanvasRef.current;
        if (!canvas || !newColor) return;

        const activeObjects = canvas.getActiveObjects();
        if (!activeObjects || activeObjects.length === 0) return;

        activeObjects.forEach((activeObject: any) => {
          if (!activeObject || !activeObject.set) return;

          const selectedTextTarget = textSelectionRef.current?.target;
          const selectedRange = textSelectionRef.current;
          if (
            selectedTextTarget && selectedRange && selectedRange.end > selectedRange.start &&
            textTargetsOf(activeObject).includes(selectedTextTarget)
          ) {
            applyCharacterStyle(selectedTextTarget, { fill: newColor });
            return;
          }

          if (textTargetsOf(activeObject).length === 1 && activeObject.type !== 'group') {
            applyCharacterStyle(activeObject, { fill: newColor });
            return;
          }

          // Si el objeto seleccionado es un Grupo (como un SVG importado)
          if (activeObject.type === 'group' || activeObject._objects) {
            activeObject.forEachObject((obj: any) => {
              if (!obj || !obj.set) return;
              // Cambiar fill si el objeto tiene relleno original o no está transparente
              if (obj.fill && obj.fill !== 'none' && obj.fill !== 'transparent') {
                obj.set('fill', newColor);
              }
              // Cambiar stroke si es una línea o trazo con borde
              if (obj.stroke && obj.stroke !== 'none' && obj.stroke !== 'transparent') {
                obj.set('stroke', newColor);
              }
            });
            return;
          }

          // Si es un objeto individual (Rect, Circle, Path simple o línea)
          if (activeObject.type === 'line') {
            activeObject.set({ stroke: newColor });
          } else {
            activeObject.set({ fill: newColor });
          }
        });

        canvas.requestRenderAll();
        schedulePreviewRefresh();
        saveState();
      };

      handleFontChange = async (e: Event) => {
        const canvas = fabricCanvasRef.current;
        if (!canvas) return;
        const customEvent = e as CustomEvent;
        const { fontFamily } = customEvent.detail || {};
        if (!fontFamily) return;

        const activeObject = canvas.getActiveObject();
        // Un combo (Group de ITexts) aplica la familia a cada línea.
        const targets = textTargetsOf(activeObject);
        if (!targets.length) return;

        const targetWithSelection = textSelectionRef.current?.target;
        const selection = targetWithSelection && targets.includes(targetWithSelection)
          ? { target: targetWithSelection, start: textSelectionRef.current!.start, end: textSelectionRef.current!.end }
          : null;

        const applyFont = () => {
          if (selection) applyCharacterStyle(selection.target, { fontFamily });
          else targets.forEach((target: any) => applyCharacterStyle(target, { fontFamily }));
          if (activeObject?.type === 'group') restackGroup(canvas, activeObject);
          canvas.renderAll();
          schedulePreviewRefresh();
          saveState();
        };
        // Esperar a que el navegador cargue la fuente (con los pesos reales
        // declarados en la biblioteca) antes de aplicarla.
        try {
          await loadGoogleFonts([{ family: fontFamily, weights: libraryFontWeights(fontFamily) }]);
          applyFont();
        } catch (err) {
          console.warn('Error al cargar la fuente:', fontFamily, err);
          // Aplicar de todas formas incluso si falla la precarga
          applyFont();
        }
      };

      handleFontSizeChange = (e: Event) => {
        const customEvent = e as CustomEvent;
        const detail = customEvent?.detail || {};
        const fontSize = detail.fontSize;

        if (!fontSize) return;

        const canvas = fabricCanvasRef.current;
        const activeObject = canvas?.getActiveObject();
        const targets = textTargetsOf(activeObject);
        if (!canvas || !targets.length) return;
        const targetWithSelection = textSelectionRef.current?.target;
        if (targetWithSelection && targets.includes(targetWithSelection) && textSelectionRef.current!.end > textSelectionRef.current!.start) {
          applyCharacterStyle(targetWithSelection, { fontSize });
        } else {
          targets.forEach((target: any) => applyCharacterStyle(target, { fontSize }));
        }
        // El alto de las líneas cambió: re-apilar el combo para que no se encimien.
        if (activeObject.type === 'group') restackGroup(canvas, activeObject);
        canvas.renderAll();
        schedulePreviewRefresh();
        saveState();
      };

      handleTextFormat = (e: Event) => {
        const canvas = fabricCanvasRef.current;
        const detail = (e as CustomEvent<{ property?: string; value?: unknown }>).detail || {};
        const activeObject: any = canvas?.getActiveObject();
        const targets = textTargetsOf(activeObject);
        if (!canvas || !targets.length) return;

        const reset: Record<string, unknown> = {
          fontFamily: 'Arial', fontWeight: 'normal', fontStyle: 'normal',
          underline: false, linethrough: false, textBackgroundColor: '',
        };
        const selectedTextTarget = textSelectionRef.current?.target;
        const hasSelectedRange = Boolean(
          textSelectionRef.current && textSelectionRef.current.end > textSelectionRef.current.start &&
          targets.includes(selectedTextTarget),
        );
        const formattingTargets = hasSelectedRange && detail.property !== 'textAlign'
          ? [selectedTextTarget]
          : targets;
        formattingTargets.forEach((target: any) => {
          if (detail.property === 'clear') {
            if (target.isEditing || textSelectionRef.current?.target === target) {
              applyCharacterStyle(target, reset);
            } else {
              target.set(reset);
            }
          } else if (detail.property) {
            const formatting = { [detail.property]: detail.value };
            // textAlign es una propiedad del cuadro de texto, no un estilo de
            // caracteres. Pasarlo a setSelectionStyles en Fabric puede dejar
            // el array interno de estilos inválido durante la edición.
            if (detail.property !== 'textAlign' && target.type !== 'text' && (target.isEditing || textSelectionRef.current?.target === target)) {
              applyCharacterStyle(target, formatting);
            } else {
              target.set(formatting);
            }
          }
          target.setCoords?.();
        });
        // Anchos/altos de las líneas pueden cambiar: re-apilar el combo.
        if (activeObject.type === 'group') restackGroup(canvas, activeObject);
        canvas.requestRenderAll();
        schedulePreviewRefresh();
        saveState();
      };

      handleDrawingTool = (e: Event) => {
        const canvas = fabricCanvasRef.current;
        const detail = (e as CustomEvent<{ mode?: 'off' | 'draw' | 'erase'; color?: string; width?: number; eraserSize?: 'small' | 'medium' | 'stroke' }>).detail || {};
        if (!canvas) return;
        if (drawingEraseHandler) {
          canvas.off('mouse:down', drawingEraseHandler);
          drawingEraseHandler = null;
        }
        if (drawingEraseMoveHandler) canvas.off('mouse:move', drawingEraseMoveHandler);
        if (drawingEraseUpHandler) canvas.off('mouse:up', drawingEraseUpHandler);
        if (drawingEraseUpHandler) window.removeEventListener('mouseup', drawingEraseUpHandler);
        drawingEraseMoveHandler = null;
        drawingEraseUpHandler = null;

        const mode = detail.mode ?? 'off';
        canvas.isDrawingMode = mode === 'draw';
        canvas.selection = mode === 'off';
        canvas.skipTargetFind = mode === 'draw';
        if (mode === 'draw') {
          if (!canvas.freeDrawingBrush) canvas.freeDrawingBrush = new fabric.PencilBrush(canvas);
          canvas.freeDrawingBrush.color = detail.color || '#1e293b';
          canvas.freeDrawingBrush.width = Math.max(1, Number(detail.width) || 4);
          const brush = canvas.freeDrawingBrush;
          if (!(brush as any).__safeZoneGuardInstalled) {
            const originalMouseDown = brush.onMouseDown.bind(brush);
            const originalMouseMove = brush.onMouseMove.bind(brush);
            const originalMouseUp = brush.onMouseUp.bind(brush);
            const originalRender = brush._render.bind(brush);
            const isInsideSafeBounds = (pointer: any) => {
              if (unrestrictedDesignRef.current || panoramaModeRef.current) return true;
              const safeZone = safeZoneRef.current;
              if (!safeZone) return true;
              const bounds = safeZone.getBoundingRect(true, true);
              return pointer.x >= bounds.left && pointer.x <= bounds.left + bounds.width &&
                pointer.y >= bounds.top && pointer.y <= bounds.top + bounds.height;
            };
            brush.onMouseDown = (pointer: any, options: any) => {
              if (!isInsideSafeBounds(pointer)) {
                brush._points = [];
                (brush as any).__pausedAtSafeZoneEdge = true;
                canvas.clearContext(canvas.contextTop);
                return;
              }
              (brush as any).__pausedAtSafeZoneEdge = false;
              originalMouseDown(pointer, options);
            };
            brush.onMouseUp = (options: any) => {
              // PencilBrush v5 assumes points[0] exists during finalization.
              // A gesture rejected outside the print area intentionally has
              // no points, so finish it without creating a path.
              if (!Array.isArray(brush._points) || brush._points.length < 2) {
                brush._points = [];
                brush.oldEnd = undefined;
                (brush as any).__pausedAtSafeZoneEdge = false;
                canvas.clearContext(canvas.contextTop);
                return false;
              }
              return originalMouseUp(options);
            };
            brush.onMouseMove = (pointer: any, options: any) => {
              if (isInsideSafeBounds(pointer)) {
                if ((brush as any).__pausedAtSafeZoneEdge) {
                  brush._prepareForDrawing(pointer);
                  brush._captureDrawingPath(pointer);
                  brush._render();
                  (brush as any).__pausedAtSafeZoneEdge = false;
                  return;
                }
                originalMouseMove(pointer, options);
                return;
              }

              // Finish the in-bounds piece at the edge and start a separate
              // piece if the pointer later re-enters the printable area.
              if (!(brush as any).__pausedAtSafeZoneEdge && brush._points.length > 1) {
                brush._finalizeAndAddPath();
                brush._points = [];
                brush.oldEnd = undefined;
                canvas.clearContext(canvas.contextTop);
              }
              (brush as any).__pausedAtSafeZoneEdge = true;
            };
            brush._render = (context: CanvasRenderingContext2D) => {
              const safeZone = safeZoneRef.current;
              const ctx = context || canvas.contextTop;
              const baseTransform = ctx.getTransform?.();
              if (unrestrictedDesignRef.current || panoramaModeRef.current || !safeZone || !baseTransform) {
                originalRender(ctx);
                return;
              }

              ctx.save();
              const viewport = canvas.viewportTransform || [1, 0, 0, 1, 0, 0];
              ctx.transform(viewport[0], viewport[1], viewport[2], viewport[3], viewport[4], viewport[5]);
              const bounds = safeZone.getBoundingRect(true, true);
              ctx.beginPath();
              ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
              ctx.clip();
              // Restore the retina transform while keeping the clip in device
              // space for the brush's live preview.
              ctx.setTransform(baseTransform.a, baseTransform.b, baseTransform.c, baseTransform.d, baseTransform.e, baseTransform.f);
              originalRender(ctx);
              ctx.restore();
            };
            // Use a complete redraw per pointer update so the safe-area clip is
            // applied to the live preview, not only to the path after mouseup.
            brush.needsFullRender = () => true;
            (brush as any).__safeZoneGuardInstalled = true;
          }
        } else if (mode === 'erase') {
          // Eraser gestures must never enter Fabric's object transform path.
          // We hit-test the freehand paths ourselves below.
          canvas.skipTargetFind = true;
          let changedDuringGesture = false;
          let isErasePointerDown = false;
          const eraseAtPointer = (event: any) => {
            const nativeEvent = event?.e;
            if (!isErasePointerDown || !nativeEvent) return;
            const pointer = canvas.getPointer(nativeEvent);
            const safeZone = safeZoneRef.current;
            if (safeZone && !unrestrictedDesignRef.current && !panoramaModeRef.current) {
              const safeBounds = safeZone.getBoundingRect(true, true);
              if (pointer.x < safeBounds.left || pointer.x > safeBounds.left + safeBounds.width ||
                pointer.y < safeBounds.top || pointer.y > safeBounds.top + safeBounds.height) return;
            }
            const zoom = Math.max(canvas.getZoom?.() || 1, 0.1);
            const radius = (detail.eraserSize === 'medium' ? 24 : 12) / zoom;
            const target = [...canvas.getObjects()].reverse().find((object: any) => {
              if (object.type !== 'path' || object.isCropOverlay || object.isMockup || object.isGuide || !Array.isArray(object.path)) return false;
              const bounds = object.getBoundingRect(true, true);
              return pointer.x >= bounds.left - radius && pointer.x <= bounds.left + bounds.width + radius &&
                pointer.y >= bounds.top - radius && pointer.y <= bounds.top + bounds.height + radius;
            });
            if (!target) return;
            // Replacements are new Fabric objects, so a stale pointer event can
            // never recreate a path that has already been erased.
            if (!canvas.getObjects().includes(target)) return;
            const transform = target.calcTransformMatrix();
            const path = (fabric.util as any).transformPath(target.path, transform, target.pathOffset);
            const commands = path.filter((command: any[]) => command[0] !== 'M');
            if (!commands.length || commands.some((command: any[]) => !['Q', 'L'].includes(command[0]))) return;

            if (detail.eraserSize === 'stroke') {
              isUpdatingHistory.current = true;
              try {
                canvas.remove(target);
              } finally {
                isUpdatingHistory.current = false;
              }
              canvas.requestRenderAll();
              changedDuringGesture = true;
              return;
            }
            const localSegments: any[][][] = [];
            let current = { x: path[0][1], y: path[0][2] };
            let currentRun: any[][] = [];
            const flushRun = () => {
              if (currentRun.length) localSegments.push(currentRun);
              currentRun = [];
            };
            const distanceToSegment = (start: { x: number; y: number }, end: { x: number; y: number }) => {
              const dx = end.x - start.x;
              const dy = end.y - start.y;
              const lengthSquared = dx * dx + dy * dy;
              const projection = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((pointer.x - start.x) * dx + (pointer.y - start.y) * dy) / lengthSquared));
              return Math.hypot(pointer.x - (start.x + projection * dx), pointer.y - (start.y + projection * dy));
            };
            const distanceToCommand = (command: any[], start: { x: number; y: number }, end: { x: number; y: number }) => {
              if (command[0] !== 'Q') return distanceToSegment(start, end);
              const control = { x: command[1], y: command[2] };
              let previous = start;
              let nearestDistance = Infinity;
              // Sample the quadratic curve so the brush catches its actual arc,
              // including short end caps, instead of testing only its chord.
              for (let step = 1; step <= 12; step += 1) {
                const t = step / 12;
                const inverse = 1 - t;
                const point = {
                  x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
                  y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y,
                };
                nearestDistance = Math.min(nearestDistance, distanceToSegment(previous, point));
                previous = point;
              }
              return nearestDistance;
            };

            for (const command of commands) {
              const endpoint = command[0] === 'Q'
                ? { x: command[3], y: command[4] }
                : { x: command[1], y: command[2] };
              const nearEraser = distanceToCommand(command, current, endpoint) <= radius + (target.strokeWidth || 1) / (2 * zoom);
              if (nearEraser) {
                flushRun();
              } else {
                if (!currentRun.length) {
                  const start = command[0] === 'Q' ? { x: command[1], y: command[2] } : current;
                  currentRun.push(['M', start.x, start.y]);
                }
                currentRun.push(command.slice());
              }
              current = endpoint;
            }
            flushRun();
            if (localSegments.length === 1 && localSegments[0].length === commands.length) return;
            if (localSegments.reduce((count, run) => count + run.length - 1, 0) === commands.length) return;

            const replacements = localSegments
              .filter((run) => run.length > 1)
              .map((run) => new (fabric.Path as any)(run, {
                fill: null,
                stroke: target.stroke,
                strokeWidth: target.strokeWidth,
                strokeLineCap: target.strokeLineCap,
                strokeLineJoin: target.strokeLineJoin,
                strokeMiterLimit: target.strokeMiterLimit,
                strokeDashArray: target.strokeDashArray,
                strokeUniform: target.strokeUniform,
                opacity: target.opacity,
                selectable: true,
                evented: true,
              }));
            isUpdatingHistory.current = true;
            try {
              canvas.remove(target);
              replacements.forEach((segment) => canvas.add(segment));
            } finally {
              isUpdatingHistory.current = false;
            }
            canvas.requestRenderAll();
            changedDuringGesture = true;
          };
          drawingEraseHandler = (event: any) => {
            isErasePointerDown = true;
            changedDuringGesture = false;
            eraseAtPointer(event);
          };
          drawingEraseMoveHandler = (event: any) => {
            if (isErasePointerDown) eraseAtPointer(event);
          };
          drawingEraseUpHandler = () => {
            if (changedDuringGesture) saveState();
            changedDuringGesture = false;
            isErasePointerDown = false;
          };
          canvas.on('mouse:down', drawingEraseHandler);
          canvas.on('mouse:move', drawingEraseMoveHandler);
          canvas.on('mouse:up', drawingEraseUpHandler);
          window.addEventListener('mouseup', drawingEraseUpHandler);
        } else {
          canvas.skipTargetFind = false;
        }
        canvas.discardActiveObject();
        canvas.requestRenderAll();
      };

      handleDrawingStyle = (e: Event) => {
        const canvas = fabricCanvasRef.current;
        const detail = (e as CustomEvent<{ color?: string; width?: number }>).detail || {};
        const brush = canvas?.freeDrawingBrush;
        if (!brush) return;
        if (detail.color) brush.color = detail.color;
        if (Number.isFinite(detail.width) && Number(detail.width) > 0) brush.width = Number(detail.width);
      };

      // Listener para agregar texto vía CustomEvent
      handleAddText = (e: Event) => {
        if (!fabricCanvasRef.current) return;
        const customEvent = e as CustomEvent;
        const { text, fontSize, fontWeight, fontFamily } = customEvent.detail || {};
        // Estas dimensiones son las coordenadas lógicas reales del mockup.
        // Fabric aplica el multiplicador HDPI solamente a su buffer interno.
        const newText = makeObjectInteractive(new fabric.Textbox(text || 'Texto', {
          originX: 'center',
          originY: 'center',
          width: 320,
          fontSize: fontSize || 24,
          fontWeight: fontWeight || 'normal',
          fill: '#1e293b',
          fontFamily: fontFamily || 'Arial',
          editable: true,
          ...defaultObjectProps,
        }));

        // Añadir y posicionar con el historial en pausa: `object:added` se
        // dispara ANTES de centrar y, sin esta guarda, el primer undo
        // devolvería el texto a una esquina en lugar de quitarlo.
        isUpdatingHistory.current = true;
        try {
          fabricCanvasRef.current.add(newText);
          if (panoramaModeRef.current) { const mapped = mapPointToCurrentPanorama(ADMIN_BASE_SIZE / 2, ADMIN_BASE_SIZE / 2); newText.set({ width: 320 * mapped.scale, fontSize: (fontSize || 24) * mapped.scale }); }
          positionAtSafeAreaCenter(fabricCanvasRef.current, newText);
          newText.setCoords();
          fabricCanvasRef.current.setActiveObject(newText);
          fabricCanvasRef.current.bringToFront(newText);
          fabricCanvasRef.current.requestRenderAll();
        } finally {
          isUpdatingHistory.current = false;
        }
        saveState();
      };

      // ── Presets tipográficos (galería "Agregar Título / Agregar Párrafo") ──
      // Recibe el id del preset elegido en TypographyPresetsPanel. Un preset de
      // una sola capa se inserta como fabric.IText editable; uno de varias capas
      // se apila verticalmente (gap px) dentro de un fabric.Group, manteniendo
      // cada línea como IText independiente con sus propias fuentes/estilos.
      handleAddTextPreset = (e: Event) => {
        const canvas = fabricCanvasRef.current;
        if (!canvas) return;
        const detail = (e as CustomEvent).detail as { presetId?: string } | undefined;
        const preset = TYPOGRAPHY_PRESETS.find((item) => item.id === detail?.presetId);
        if (!preset) return;

        void (async () => {
          // Requisito de carga dinámica: inyectar el stylesheet de Google Fonts
          // y ESPERAR la fuente antes de crear los objetos. Fabric mide los
          // textos con el contexto del canvas: si el objeto se construye con la
          // fallback aún activa, las métricas (ancho/altura del Group) quedan
          // mal calculadas aunque la tipografía llegue después.
          await loadGoogleFonts(presetFontRequests(preset));

          const printArea = getRenderedPrintArea(activeView);
          // Tope inicial: 90% del ancho imprimible, para que el preset entre
          // completo dentro de la zona segura sin recortarse.
          const maxTextWidth = Math.max(60, (printArea?.width ?? canvas.getWidth()) * 0.9);
          const gap = preset.gap ?? 8;
          const align = preset.align ?? 'center';

          const texts = preset.layers.map(
            (layer) =>
              new fabric.IText(layer.text, {
                left: 0,
                top: 0,
                originX: 'left',
                originY: 'top',
                fontFamily: layer.fontFamily,
                fontSize: layer.fontSize,
                fontWeight: layer.fontWeight ?? 400,
                fontStyle: layer.fontStyle ?? 'normal',
                fill: layer.fill,
                stroke: layer.stroke,
                strokeWidth: layer.strokeWidth ?? 0,
                paintFirst: layer.paintFirst ?? 'fill',
                shadow: layer.shadow,
                charSpacing: layer.charSpacing ?? 0,
                lineHeight: layer.lineHeight ?? 1.16,
                textAlign: layer.textAlign ?? 'center',
                textBackgroundColor: layer.textBackgroundColor ?? '',
                // Inclinación/sesgo por capa (efectos de distorsión tipo "Salud"
                // neón o sellos torcidos); dentro de un Group Fabric los conserva.
                angle: layer.rotation ?? 0,
                skewX: layer.skewX ?? 0,
                editable: true,
              }),
          );

          // Apilar capas: cada línea baja (altura + gap); centradas sobre la
          // más ancha cuando el preset pide alineación de bloque centrada.
          const widest = Math.max(1, ...texts.map((text) => text.width || 0));
          let cursorY = 0;
          texts.forEach((text) => {
            text.set({
              left: align === 'center' ? (widest - (text.width || 0)) / 2 : 0,
              top: cursorY,
            });
            cursorY += (text.height || 0) + gap;
          });

          const designObject =
            texts.length > 1
              ? new fabric.Group(texts, { originX: 'center', originY: 'center' })
              : texts[0].set({ originX: 'center', originY: 'center' });

          // Encoger (nunca agrandar) para caber en el área imprimible.
          const naturalWidth = (designObject.width || 1) * (designObject.scaleX || 1);
          const fitScale = Math.min(1, maxTextWidth / naturalWidth);
          if (fitScale < 1) designObject.set({ scaleX: fitScale, scaleY: fitScale });

          // Nombre visible en LayersPanel y en los objetos exportados.
          (designObject as any).set('layerName', preset.name);
          // Opciones de apilado para que SmartInputPanel pueda re-apilar el
          // combo (mismo gap/alineación) cuando el usuario edite una línea.
          if (texts.length > 1) (designObject as any).__stackOptions = { gap, align };
          // makeObjectInteractive reafirma interactividad y aplica el clipPath
          // de la zona segura (el preset completo viaja a los archivos de print).
          makeObjectInteractive(designObject);
          // Igual que handleAddText: pausar el historial durante add + centrado
          // para que `object:added` no registre el preset fuera del centro (el
          // primer undo debe quitarlo, no moverlo a una esquina).
          isUpdatingHistory.current = true;
          try {
            canvas.add(designObject);
            if (panoramaModeRef.current) { const mapped = mapPointToCurrentPanorama(ADMIN_BASE_SIZE / 2, ADMIN_BASE_SIZE / 2); designObject.set({ scaleX: (designObject.scaleX || 1) * mapped.scale, scaleY: (designObject.scaleY || 1) * mapped.scale }); }
            positionAtSafeAreaCenter(canvas, designObject);
            designObject.setCoords();
            canvas.setActiveObject(designObject);
            canvas.bringToFront(designObject);
            canvas.requestRenderAll();
          } finally {
            isUpdatingHistory.current = false;
          }
          saveState();
        })();
      };

      // ── Fuente suelta de la biblioteca ("Todas las fuentes" de la galería) ─
      // Clic en una tarjeta de fuente: si hay un texto seleccionado se le
      // aplica la familia (mismo efecto que el combo del TextToolbar); si no
      // hay ninguno, se inserta un IText nuevo editable. En ambos casos se
      // ESPERA la carga de la tipografía antes de tocar el objeto para que
      // Fabric capture las métricas correctas.
      handleApplyLibraryFont = (e: Event) => {
        const canvas = fabricCanvasRef.current;
        if (!canvas) return;
        const detail = (e as CustomEvent).detail as { family?: string } | undefined;
        const family = detail?.family?.trim();
        if (!family) return;

        void (async () => {
          await loadGoogleFonts([{ family, weights: libraryFontWeights(family) }]);

          const active = canvas.getActiveObject();
          if (active && (active.type === 'i-text' || active.type === 'text')) {
            active.set('fontFamily', family);
            canvas.requestRenderAll();
            saveState();
            return;
          }

          const newText = makeObjectInteractive(new fabric.IText('Escribe tu texto...', {
            originX: 'center',
            originY: 'center',
            fontFamily: family,
            fontSize: 30,
            fill: '#1e293b',
            editable: true,
            ...defaultObjectProps,
          }));
          canvas.add(newText);
          if (panoramaModeRef.current) { const mapped = mapPointToCurrentPanorama(ADMIN_BASE_SIZE / 2, ADMIN_BASE_SIZE / 2); newText.set({ fontSize: 30 * mapped.scale }); }
          positionAtSafeAreaCenter(canvas, newText);
          newText.setCoords();
          canvas.setActiveObject(newText);
          canvas.bringToFront(newText);
          canvas.requestRenderAll();
          saveState();
        })();
      };

      // Listener para agregar imagen vía CustomEvent
      handleAddImage = (e: Event) => {
        if (!fabricCanvasRef.current) return;
        const customEvent = e as CustomEvent<{ dataUrl: string }>;
        const { dataUrl } = customEvent.detail || {};
        if (!dataUrl) return;
        const addRequestId = crypto.randomUUID();
        traceDesignFlow('image:requested', {
          requestId: addRequestId,
          sourceLength: dataUrl.length,
        });

        // Crear un elemento img HTML oculto para precargar la imagen Base64
        const imgElement = document.createElement('img');
        imgElement.crossOrigin = 'anonymous';
        imgElement.src = resolveImageUrl(dataUrl);

        imgElement.onload = () => {
          const printArea = getRenderedPrintArea(activeView);
          const maxInitialSize = Math.min(300, printArea.width, printArea.height);
          // Una vez cargada en el HTML, crear el objeto de Fabric
          const fabricImage = makeObjectInteractive(new fabric.Image(imgElement, {
            // Insertar en el centro de la zona segura, que coincide con el
            // centro del canvas para áreas centradas y nunca cae fuera de ella.
            left: printArea.x + printArea.width / 2,
            top: printArea.y + printArea.height / 2,
            originX: 'center',
            originY: 'center',
            cornerStyle: 'circle',
            transparentCorners: false,
            ...defaultObjectProps,
          }));
          (fabricImage as any).id = addRequestId;
          // Limitar proporcionalmente el tamaño inicial para que la imagen
          // quede dentro de la zona segura sin deformarse.
          const largestSide = Math.max(fabricImage.width || 0, fabricImage.height || 0);
          if (largestSide > maxInitialSize && maxInitialSize > 0) {
            fabricImage.scale(maxInitialSize / largestSide);
          }
          if (panoramaModeRef.current) { const mapped = mapPointToCurrentPanorama(Number(fabricImage.left) || 0, Number(fabricImage.top) || 0); fabricImage.set({ left: mapped.x, top: mapped.y, scaleX: (fabricImage.scaleX || 1) * mapped.scale, scaleY: (fabricImage.scaleY || 1) * mapped.scale }); }
          fabricImage.setCoords();

          fabricCanvasRef.current.add(fabricImage);
          traceDesignFlow('image:inserted', {
            requestId: addRequestId,
            objectId: (fabricImage as any).id,
            object: summarizeDesignObjects([fabricImage])[0],
          });
          fabricCanvasRef.current.setActiveObject(fabricImage);
          fabricCanvasRef.current.bringToFront(fabricImage);
          fabricCanvasRef.current.renderAll();
        };
      };
      // --- Listeners para manipulación de objetos ---
      handleDelete = () => {
        if (!fabricCanvasRef.current) return;
        // Nunca eliminar las capas del sistema (mockup, guías, fondo de diseño):
        // solo objetos reales del usuario.
        const activeObjects = canvas
          .getActiveObjects()
          .filter(
            (obj: any) =>
              !obj.isMockup &&
              !obj.isGuide &&
              !obj.isGuideLine &&
              !obj.isCropOverlay &&
              !obj.isDesignBackground,
          );
        if (activeObjects.length > 0) {
          isUpdatingHistory.current = true;
          activeObjects.forEach((obj: any) => canvas.remove(obj));
          canvas.discardActiveObject();
          canvas.requestRenderAll();
          setTimeout(() => {
            isUpdatingHistory.current = false;
            saveState();
          }, 0);
        }
      };

      handleDuplicate = () => {
        if (!fabricCanvasRef.current) return;
        const activeObject = canvas.getActiveObject();
        if (!activeObject) return;

        activeObject.clone((clonedObj: any) => {
          canvas.discardActiveObject();
          // `clone` reconstruye el objeto desde su JSON, que no incluye los
          // controles de escala: sin reaplicarlos, la copia volvería a tener
          // los tiradores laterales nativos y se deformaría al estirarla.
          makeObjectInteractive(clonedObj);
          const clonedId = crypto.randomUUID();
          clonedObj.id = clonedId;
          clonedObj.panoramaDesignId = clonedId;
          clonedObj.set({
            left: clonedObj.left + 20,
            top: clonedObj.top + 20,
            evented: true,
          });
          canvas.add(clonedObj);
          canvas.setActiveObject(clonedObj);
          canvas.requestRenderAll();
          saveState();
        });
      };

      const reorderSelectedDesignObjects = (direction: 'front' | 'back') => {
        const c = fabricCanvasRef.current;
        const activeObject = c?.getActiveObject();
        if (!c || !activeObject) return;

        const isDesignObject = (object: any) =>
          !object?.isGuide &&
          !object?.isGuideLine &&
          !object?.isMockup &&
          !object?.isCropOverlay &&
          !object?.isDesignBackground;
        const selected = new Set((c.getActiveObjects?.() ?? [activeObject]).filter(isDesignObject));
        const stack = c.getObjects();
        const designObjects = stack.filter(isDesignObject);
        const selectedObjects = designObjects.filter((object: any) => selected.has(object));
        if (!selectedObjects.length || selectedObjects.length === designObjects.length) return;

        // Solo reordena las capas del usuario. Fondos, mockups y guías conservan
        // su posición y no pueden tapar ni quedar debajo del arte por accidente.
        const reorderedDesign = direction === 'front'
          ? [...designObjects.filter((object: any) => !selected.has(object)), ...selectedObjects]
          : [...selectedObjects, ...designObjects.filter((object: any) => !selected.has(object))];
        const nextStack = [...stack];
        let designIndex = 0;
        for (let index = 0; index < nextStack.length; index += 1) {
          if (isDesignObject(nextStack[index])) nextStack[index] = reorderedDesign[designIndex++];
        }

        for (let index = 0; index < nextStack.length; index += 1) {
          if (c.getObjects()[index] === nextStack[index]) continue;
          if (typeof c.moveObjectTo === 'function') c.moveObjectTo(nextStack[index], index);
          else if (typeof c.moveTo === 'function') c.moveTo(nextStack[index], index);
        }
        c.setActiveObject?.(activeObject);
        c.requestRenderAll?.();
        saveState();
        scheduleDraftSaveRef.current?.();
        schedulePreviewRefresh();
      };

      handleBringForward = () => reorderSelectedDesignObjects('front');

      handleSendBackward = () => reorderSelectedDesignObjects('back');

      // Listener para limpiar el canvas
      handleClear = () => {
        if (!fabricCanvasRef.current) return;
        // Fija el diseño completo antes del reinicio. Esto hace que un solo
        // Undo vuelva al estado exacto que veía el cliente, incluso si la
        // última modificación todavía no había emitido object:modified.
        saveState();
        // Reiniciar también devuelve las mallas a los colores iniciales de
        // Admin. Actualiza el ref antes de reconstruir los fondos impresos
        // para que la zona segura y la textura 3D usen esos mismos colores.
        const resetComponentColors = Object.fromEntries((activeProduct.customizableParts ?? []).map((part) => [
          part.meshName,
          part.defaultColor || '#cbd5e1',
        ]));
        componentColorsRef.current = resetComponentColors;
        enabledComponentMeshesRef.current = [];
        window.dispatchEvent(new CustomEvent('editor:reset-component-colors', {
          detail: { productId: activeProduct.id },
        }));
        const objects = fabricCanvasRef.current.getObjects();
        // Mantener zona segura y mockup base; eliminar sólo objetos del usuario
        // (el relleno de fondo es capa de sistema y se resetea aparté abajo).
        const userObjects = objects.filter(
          (obj: any) => obj !== safeZoneRef.current && !obj.isGuide && !obj.isMockup && !obj.isDesignBackground,
        );
        isUpdatingHistory.current = true;
        try {
          userObjects.forEach((obj: any) => fabricCanvasRef.current.remove(obj));
        } finally {
          isUpdatingHistory.current = false;
        }
        // "Reiniciar" también borra el color de fondo (mockup + 3D + barra
        // "Fondo"). En modo sin límites se limpió el arte de todas las caras,
        // así que el fondo se limpia en todas; en modo individual sólo en la
        // vista activa, igual que los objetos.
        const targetViews = panoramaModeRef.current ? baseProductViews : [getView(currentViewIdRef.current)];
        targetViews.forEach((targetView) => setDesignBackground('transparent', targetView));
        // Republica las áreas con el fondo ya limpio para que el 3D repinte.
        publish3DViewSnapshots();
        fabricCanvasRef.current.discardActiveObject();
        fabricCanvasRef.current.renderAll();
        saveState();
      };

      let pendingHistoryActions: Array<'undo' | 'redo'> = [];
      let flushPendingHistoryActions = () => {};

      const restoreUserObjects = (jsonString: string) => {
        if (!fabricCanvasRef.current || !jsonString) {
          // No dejes bloqueadas las siguientes pulsaciones si el canvas se
          // desmontó mientras se procesaba una acción del historial.
          isRedoingUndoRef.current = false;
          flushPendingHistoryActions();
          return;
        }
        const canvas = fabricCanvasRef.current;
        let objectsToLoad: unknown[];
        let restoredMetadata: {
          designBackgrounds?: Record<string, string>;
          componentColors?: Record<string, string>;
          enabledComponentMeshes?: string[];
        } = {};
        try {
          const parsed = JSON.parse(jsonString);
          if (Array.isArray(parsed)) {
            // Compatibilidad con estados creados antes de guardar metadatos.
            objectsToLoad = parsed;
          } else if (parsed && Array.isArray(parsed.objects)) {
            objectsToLoad = parsed.objects;
            restoredMetadata = parsed;
          } else {
            throw new Error('El estado del historial no contiene una lista de objetos.');
          }
        } catch (error) {
          console.error('[EditorCanvas] No se pudo restaurar el paso del historial.', error);
          isRedoingUndoRef.current = false;
          flushPendingHistoryActions();
          return;
        }
        // Las capas de sistema se reconstruyen desde los metadatos guardados.
        const userObjects = canvas.getObjects().filter(isDraftDesignObject);
        userObjects.forEach((obj: any) => canvas.remove(obj));

        // @ts-ignore Fabric.js types mismatch
        fabric.util.enlivenObjects(objectsToLoad, (enlivenedObjects: fabric.Object[]) => {
          enlivenedObjects.forEach((obj) => {
            canvas.add(obj);
          });
          if (restoredMetadata.componentColors) {
            componentColorsRef.current = { ...restoredMetadata.componentColors };
            enabledComponentMeshesRef.current = [...(restoredMetadata.enabledComponentMeshes ?? [])];
            window.dispatchEvent(new CustomEvent('editor:restore-component-colors', {
              detail: {
                productId: activeProduct.id,
                colors: restoredMetadata.componentColors,
                enabledMeshNames: restoredMetadata.enabledComponentMeshes ?? [],
              },
            }));
          }
          if (restoredMetadata.designBackgrounds) {
            designBackgroundColorsRef.current = { ...restoredMetadata.designBackgrounds };
            if (panoramaModeRef.current) {
              Object.entries(restoredMetadata.designBackgrounds).forEach(([viewId, background]) => {
                setDesignBackground(background, getView(viewId));
              });
            } else {
              setDesignBackground(
                restoredMetadata.designBackgrounds[currentViewIdRef.current] ?? 'transparent',
                getView(currentViewIdRef.current),
              );
            }
          }
          ensureObjectsInteractable();
          canvas.renderAll();
          const restoredState = snapshotCurrentObjects();
          canvasDataRef.current[currentViewIdRef.current] = restoredState;
          viewObjectsRef.current[currentViewIdRef.current] = canvas.getObjects().filter(isDraftDesignObject);
          captureViewThumbnail(currentViewIdRef.current, true);
          publish3DViewSnapshots();
          scheduleDraftSaveRef.current?.();
          emitSmartInputs();
          // Reset flag after render
          setTimeout(() => {
            isRedoingUndoRef.current = false;
            flushPendingHistoryActions();
          }, 0);
        });
      };

      handleUndo = () => {
        cancelCropMode();
        if (isRedoingUndoRef.current) {
          pendingHistoryActions.push('undo');
          return;
        }
        if (historyRef.current.length <= 1) return;
        isRedoingUndoRef.current = true;

        const current = historyRef.current.pop();
        if (current) {
          redoStackRef.current.push(current);
        }

        const previousState = historyRef.current[historyRef.current.length - 1];
        restoreUserObjects(previousState);
        updateHistoryButtons();
      };

      handleRedo = () => {
        cancelCropMode();
        if (isRedoingUndoRef.current) {
          pendingHistoryActions.push('redo');
          return;
        }
        if (redoStackRef.current.length === 0) return;
        isRedoingUndoRef.current = true;

        const nextState = redoStackRef.current.pop();
        if (nextState) {
          historyRef.current.push(nextState);
          restoreUserObjects(nextState);
          updateHistoryButtons();
        }
      };

      // Restaurar una entrada puede tardar (por ejemplo, si contiene imágenes).
      // Conserva las pulsaciones rápidas de deshacer/rehacer y las aplica en
      // orden cuando Fabric termina de reconstruir la vista actual.
      flushPendingHistoryActions = () => {
        if (isRedoingUndoRef.current || pendingHistoryActions.length === 0) return;
        const nextAction = pendingHistoryActions.shift();
        if (nextAction === 'undo') handleUndo();
        else if (nextAction === 'redo') handleRedo();
        if (!isRedoingUndoRef.current && pendingHistoryActions.length > 0) {
          flushPendingHistoryActions();
        }
      };


      // Portapapeles interno del editor. Clonamos objetos de Fabric para que
      // copiar/pegar funcione igual con Ctrl en Windows/Linux y Cmd en macOS,
      // sin depender de permisos del portapapeles del sistema.
      const isUserDesignObject = (obj: any) =>
        !!obj && !obj.isMockup && !obj.isGuide && !obj.isGuideLine &&
        !obj.isCropOverlay && !obj.isDesignBackground;
      const cloneFabricObject = (obj: any) => new Promise<any>((resolve, reject) => {
        try {
          const result = obj.clone((cloned: any) => resolve(cloned));
          if (result && typeof result.then === 'function') result.then(resolve, reject);
        } catch (error) {
          reject(error);
        }
      });
      const copySelectedObjects = async (objects: any[]) => {
        try {
          const copies = await Promise.all(objects.map(cloneFabricObject));
          designClipboardRef.current = copies;
        } catch (error) {
          console.error('[EditorCanvas] No se pudieron copiar los elementos seleccionados.', error);
        }
      };
      const pasteCopiedObjects = async () => {
        const c = fabricCanvasRef.current;
        if (!c || !designClipboardRef.current.length) return;
        try {
          const pasted = await Promise.all(designClipboardRef.current.map(cloneFabricObject));
          pasted.forEach((obj: any) => {
            makeObjectInteractive(obj);
            const id = crypto.randomUUID();
            obj.id = id;
            obj.panoramaDesignId = id;
            obj.set({ left: (Number(obj.left) || 0) + 20, top: (Number(obj.top) || 0) + 20, evented: true });
            obj.setCoords();
            c.add(obj);
          });
          c.discardActiveObject();
          if (pasted.length === 1) c.setActiveObject(pasted[0]);
          else if (pasted.length > 1) c.setActiveObject(new fabric.ActiveSelection(pasted, { canvas: c }));
          c.requestRenderAll();
          saveState();
        } catch (error) {
          console.error('[EditorCanvas] No se pudieron pegar los elementos.', error);
        }
      };

      // Soporte para teclado
      handleKeyDown = (e: KeyboardEvent) => {
        const activeObject = fabricCanvasRef.current?.getActiveObject();
        if (activeObject && (activeObject as any).isEditing) return;

        const target = e.target as HTMLElement | null;
        const activeEl = (
          typeof document !== 'undefined' ? document.activeElement : null
        ) as HTMLElement | null;
        const isFormField = (el: HTMLElement | null | undefined) =>
          !!el &&
          (el.tagName === 'INPUT' ||
            el.tagName === 'TEXTAREA' ||
            el.tagName === 'SELECT' ||
            el.isContentEditable);

        // Ignorar atajos de teclado cuando el foco está en un campo de texto de
        // la interfaz (sidebar, toolbar, panel de edición rápida, etc.).
        if (isFormField(target) || isFormField(activeEl)) return;

        if (e.key === 'Delete' || e.key === 'Backspace') {
          // Sólo se borran objetos cuando el usuario está realmente sobre el
          // lienzo. Si el foco está en cualquier control de la UI (botón
          // "Reemplazar", chips de categoría, miniaturas, etc.) la tecla no
          // debe eliminar la selección del canvas: así el panel de edición
          // rápida nunca borra el texto que se está personalizando.
          const el = target as HTMLElement | null;
          const focusIsOnCanvas =
            !el ||
            el === document.body ||
            el === document.documentElement ||
            el.tagName === 'CANVAS' ||
            !!el.closest?.('.canvas-container');
          if (!focusIsOnCanvas) return;
          handleDelete();
        }

        const hasModifier = e.metaKey || e.ctrlKey;
        if (!hasModifier) return;
        const key = e.key.toLowerCase();
        const canvas = fabricCanvasRef.current;
        const selectedObjects = (canvas?.getActiveObjects?.() ?? (activeObject ? [activeObject] : []))
          .filter(isUserDesignObject);

        if (key === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
        } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
          e.preventDefault();
          handleRedo();
        } else if (key === 'c' && selectedObjects.length) {
          e.preventDefault();
          void copySelectedObjects(selectedObjects);
        } else if (key === 'x' && selectedObjects.length) {
          e.preventDefault();
          void copySelectedObjects(selectedObjects).then(() => handleDelete());
        } else if (key === 'v' && designClipboardRef.current.length) {
          e.preventDefault();
          void pasteCopiedObjects();
        } else if (key === 'd' && selectedObjects.length) {
          e.preventDefault();
          handleDuplicate();
        } else if (key === 'a' && canvas) {
          const designObjects = canvas.getObjects().filter(isUserDesignObject);
          if (designObjects.length) {
            e.preventDefault();
            canvas.discardActiveObject();
            canvas.setActiveObject(designObjects.length === 1
              ? designObjects[0]
              : new fabric.ActiveSelection(designObjects, { canvas }));
            canvas.requestRenderAll();
          }
        } else if (key === 's') {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('editor:save-design'));
        }
      };

      // Listener para agregar formas geométricas
      let cropOverlayRef: any = null;
      let targetImageRef: any = null;

      const startCroppingImage = (activeObject: any) => {
        const c = fabricCanvasRef.current;
        if (!c || !activeObject || activeObject.type !== 'image') return;

        // Sincronizar la matriz antes de leer posición/tamaño. Esto evita que
        // el overlay use coordenadas previas al último arrastre o escalado.
        activeObject.setCoords();

        // Todas las imágenes de usuario usan un origen superior izquierdo al
        // recortar. Se conserva exactamente su posición visual al convertir
        // el origen desde center (el valor usado al insertarlas).
        const center = activeObject.getCenterPoint();
        activeObject.set({ originX: 'left', originY: 'top' });
        activeObject.setPositionByOrigin(center, 'center', 'center');

        if (!activeObject.originalWidth) {
          activeObject.originalWidth = activeObject.width;
          activeObject.originalHeight = activeObject.height;
        }

        c.setActiveObject(activeObject);
        activeObject.setCoords();
        c.calcOffset();
        c.requestRenderAll();

        targetImageRef = activeObject;
        // El bounding rect usa la posición global ya transformada por Fabric;
        // es la referencia visual exacta para dibujar el control de recorte.
        const bound = activeObject.getBoundingRect(true, true);
        const cropOverlay = new fabric.Rect({
          // Rectángulo global: se superpone a los bordes visibles de la foto
          // incluso si acaba de ser escalada, volteada o reposicionada.
          left: bound.left,
          top: bound.top,
          width: bound.width,
          height: bound.height,
          originX: 'left',
          originY: 'top',
          fill: 'rgba(59, 130, 246, 0.15)',
          stroke: '#3B82F6',
          strokeWidth: 2,
          strokeDashArray: [6, 6],
          cornerColor: '#FFFFFF',
          cornerStrokeColor: '#3B82F6',
          cornerStyle: 'circle',
          cornerSize: 12,
          transparentCorners: false,
          hasRotatingPoint: false,
          lockRotation: true,
          isCropOverlay: true,
        } as any);

        cropOverlay.setCoords();
        cropOverlayRef = cropOverlay;
        c.add(cropOverlay);
        c.setActiveObject(cropOverlay);
        c.requestRenderAll();
        window.dispatchEvent(new CustomEvent('editor:crop-mode-active'));
      };

      // Limpia cualquier proceso de recorte activo (overlays colgados, refs y estado React)
      const cancelCropMode = () => {
        const canvas = fabricCanvasRef.current;
        if (!canvas) return;

        // Remover overlays de recorte que hayan quedado colgados
        const cropOverlays = canvas.getObjects().filter((obj: any) => obj.isCropOverlay);
        cropOverlays.forEach((obj: any) => canvas.remove(obj));

        // Limpiar referencias
        cropOverlayRef = null;
        targetImageRef = null;

        // Restablecer el estado booleano de React
        setIsCropping(false);

        canvas.requestRenderAll();
      };

      handleStartCrop = () => {
        const canvas = fabricCanvasRef.current;
        if (!canvas) return;

        const activeObject = canvas.getActiveObject();
        if (!activeObject || activeObject.type !== 'image') return;
        startCroppingImage(activeObject);
      };

      const applyImageCrop = (targetImg: any, cropRect: any) => {
        const c = fabricCanvasRef.current;
        if (!c || !targetImg || !cropRect) return;

        const scaleX = targetImg.scaleX || 1;
        const scaleY = targetImg.scaleY || 1;
        const cropRectLeft = cropRect.left || 0;
        const cropRectTop = cropRect.top || 0;
        const imageLeft = targetImg.left || 0;
        const imageTop = targetImg.top || 0;

        // Convertir las coordenadas visuales del control a píxeles de la
        // imagen fuente. `getScaledWidth` incluye cualquier ajuste aplicado
        // por el usuario a los tiradores del rectángulo azul.
        const relativeLeft = (cropRectLeft - imageLeft) / scaleX;
        const relativeTop = (cropRectTop - imageTop) / scaleY;
        const newCropX = Math.max(0, (targetImg.cropX || 0) + relativeLeft);
        const newCropY = Math.max(0, (targetImg.cropY || 0) + relativeTop);
        const newWidth = Math.max(1, cropRect.getScaledWidth() / scaleX);
        const newHeight = Math.max(1, cropRect.getScaledHeight() / scaleY);

        targetImg.set({
          cropX: newCropX,
          cropY: newCropY,
          width: newWidth,
          height: newHeight,
          left: cropRectLeft,
          top: cropRectTop,
        });
        // El recorte redefine `width`/`height` (píxeles de la región visible),
        // pero la escala debe seguir siendo uniforme o el recorte se
        // deformaría. El overlay sí es libre; la foto, no.
        enforceUniformScale(targetImg);
        targetImg.setCoords();
        c.remove(cropRect);
        cropOverlayRef = null;
        targetImageRef = null;
        c.setActiveObject(targetImg);
        c.requestRenderAll();
        saveState();
        window.dispatchEvent(new CustomEvent('editor:crop-mode-inactive'));
      };

      handleConfirmCrop = () => {
        applyImageCrop(targetImageRef, cropOverlayRef);
      };

      handleCancelCrop = () => {
        cancelCropMode();
        window.dispatchEvent(new CustomEvent('editor:crop-mode-inactive'));
      };

      handleResetCrop = () => {
        const canvas = fabricCanvasRef.current;
        if (!canvas || !cropOverlayRef || !targetImageRef) return;

        const img = targetImageRef;
        const rect = cropOverlayRef;
        img.setCoords();
        const bound = img.getBoundingRect(true, true);

        // Restablecer el recuadro de recorte a los límites completos de la imagen
        rect.set({
          left: bound.left,
          top: bound.top,
          width: bound.width,
          height: bound.height,
          scaleX: 1,
          scaleY: 1,
        });
        canvas.setActiveObject(rect);
        canvas.requestRenderAll();
      };

      // Listeners para el estado de recorte
      handleCropStart = () => setIsCropping(true);
      handleCropEnd = () => setIsCropping(false);

      window.addEventListener('editor:crop-mode-active', handleCropStart);
      window.addEventListener('editor:crop-mode-inactive', handleCropEnd);


      handleAddShape = (e: any) => {
        const canvas = fabricCanvasRef.current;
        if (!canvas) return;

        const { type } = e.detail || {};
        if (!type) return;

        import('fabric').then((fabricModule) => {
          const fabric = fabricModule.fabric || fabricModule;
          let shape: any = null;
          const safeCenter = safeZoneRef.current?.getCenterPoint?.();
          const panoramaCenter = panoramaModeRef.current ? getCurrentPanoramaCenter() : null;
          const centerX = panoramaCenter?.x ?? safeCenter?.x ?? ADMIN_BASE_SIZE / 2;
          const centerY = panoramaCenter?.y ?? safeCenter?.y ?? canvas.height / 2;

          const defaultProps = {
            left: centerX,
            top: centerY,
            originX: 'center' as const,
            originY: 'center' as const,
            fill: '#1E293B',
            strokeWidth: 0,
            cornerStyle: 'circle' as const,
            transparentCorners: false,
            ...defaultObjectProps,
          };

          if (type === 'rect') {
            shape = new fabric.Rect({ ...defaultProps, width: 100, height: 100 });
          } else if (type === 'roundedRect') {
            // Mantiene una proporción horizontal compacta y radios moderados;
            // el radio grande anterior hacía que pareciera una cápsula y
            // sobresaliera de tamaño respecto a las demás formas.
            shape = new fabric.Rect({ ...defaultProps, width: 108, height: 68, rx: 12, ry: 12 });
          } else if (type === 'circle') {
            shape = new fabric.Circle({ ...defaultProps, radius: 50 });
          } else if (type === 'ellipse') {
            shape = new fabric.Ellipse({ ...defaultProps, rx: 64, ry: 40 });
          } else if (type === 'triangle') {
            shape = new fabric.Triangle({ ...defaultProps, width: 100, height: 100 });
          } else if (['diamond', 'pentagon', 'hexagon', 'octagon'].includes(type)) {
            const sides = type === 'diamond' ? 4 : type === 'pentagon' ? 5 : type === 'hexagon' ? 6 : 8;
            const points = Array.from({ length: sides }, (_, index) => {
              const angle = (Math.PI * 2 * index) / sides - Math.PI / 2;
              return { x: 60 + Math.cos(angle) * 58, y: 60 + Math.sin(angle) * 58 };
            });
            shape = new fabric.Polygon(points, defaultProps);
          } else if (type === 'arrow') {
            shape = new fabric.Polygon([
              { x: 0, y: 28 }, { x: 74, y: 28 }, { x: 74, y: 4 },
              { x: 124, y: 52 }, { x: 74, y: 100 }, { x: 74, y: 76 }, { x: 0, y: 76 },
            ], defaultProps);
          } else if (type === 'line') {
            shape = new fabric.Line([centerX - 70, centerY, centerX + 70, centerY], {
              ...defaultObjectProps, fill: 'transparent',
              stroke: '#1E293B', strokeWidth: 8, strokeLineCap: 'round',
            });
          } else if (type === 'star') {
            // Polígono de 5 puntas para la estrella
            const points = [
              { x: 50, y: 0 }, { x: 63, y: 38 }, { x: 100, y: 38 },
              { x: 69, y: 59 }, { x: 82, y: 100 }, { x: 50, y: 75 },
              { x: 18, y: 100 }, { x: 31, y: 59 }, { x: 0, y: 38 }, { x: 37, y: 38 }
            ];
            shape = new fabric.Polygon(points, { ...defaultProps });
          } else if (type === 'heart') {
            const pathData = "M 272.7 51.2 C 226.4 13.7 153.2 27 118 77 C 82.7 27 9.5 13.7 -36.7 51.2 C -96.7 100 -80 180 118 320 C 316 180 332.7 100 272.7 51.2 Z";
            shape = new fabric.Path(pathData, { ...defaultProps, scaleX: 0.3, scaleY: 0.3 });
          } else if (type === 'speech') {
            shape = new fabric.Path('M 14 12 Q 14 0 28 0 L 112 0 Q 126 0 126 14 L 126 58 Q 126 72 112 72 L 54 72 L 28 94 L 34 72 Q 14 70 14 56 Z', defaultProps);
          } else if (type === 'cloud') {
            shape = new fabric.Path('M 29 88 C 9 88 0 74 0 58 C 0 42 13 30 31 30 C 37 10 54 0 75 0 C 101 0 117 17 120 39 C 138 42 150 54 150 69 C 150 83 138 92 122 92 L 29 92 Z', defaultProps);
          } else if (type === 'lightning') {
            shape = new fabric.Polygon([
              { x: 70, y: 0 }, { x: 18, y: 70 }, { x: 54, y: 70 },
              { x: 37, y: 130 }, { x: 105, y: 48 }, { x: 68, y: 48 },
            ], defaultProps);
          } else if (type === 'moon') {
            shape = new fabric.Path('M 98 8 C 53 10 22 43 22 82 C 22 121 53 151 92 151 C 112 151 131 143 145 129 C 112 129 87 102 87 69 C 87 43 101 20 122 10 C 114 8 106 7 98 8 Z', defaultProps);
          }

          if (shape) {
            if (panoramaModeRef.current) {
              const scale = getCurrentViewPanoramaSegment()?.scale ?? 1;
              shape.set({ scaleX: (Number(shape.scaleX) || 1) * scale, scaleY: (Number(shape.scaleY) || 1) * scale });
            }
            makeObjectInteractive(shape);
            shape.setCoords();
            canvas.add(shape);
            canvas.setActiveObject(shape);
            canvas.bringToFront(shape);
            canvas.requestRenderAll();

            // Notificar que hay un objeto seleccionado para activar botones de eliminar/duplicar
            window.dispatchEvent(new CustomEvent('editor:selection-changed', {
              detail: { selectedObject: shape }
            }));

            if (typeof saveState === 'function') saveState();
          }
        });
      };

      // Listener para agregar un ícono SVG desde la barra de recursos (Iconify)
      // `detail.size` (opcional) es el lado mayor deseado en px: lo envían las
      // ilustraciones a color para insertarse en un tamaño usable. Si se omite
      // se conserva el escalado histórico (1.5) del buscador de iconos.
      handleAddSVG = async (e: Event) => {
        const customEvent = e as CustomEvent<{ svgUrl?: string; svgText?: string; size?: number }>;
        const url = customEvent.detail?.svgUrl;
        const uploadedSvgText = customEvent.detail?.svgText;
        const requestedSize = customEvent.detail?.size;
        const canvas = fabricCanvasRef.current;
        if ((!url && !uploadedSvgText) || !canvas) return;

        try {
          // Los recursos Iconify usan el proxy same-origin de Next.js, que ya
          // realiza el reintento entre los hosts upstream disponibles.
          let svgText = uploadedSvgText ?? '';
          if (!svgText && url) {
            const iconifyHosts = url.startsWith('/api/iconify/')
              ? [window.location.origin]
              : ['api.iconify.design', 'api.simplesvg.com', 'api.unisvg.com'];
            let lastError: unknown;
            for (const host of iconifyHosts) {
              try {
                const candidateUrl = host === window.location.origin
                  ? new URL(url, window.location.origin).toString()
                  : url.replace(/^https:\/\/[^/]+/, `https://${host}`);
                const response = await fetch(candidateUrl);
                if (!response.ok) throw new Error(`Iconify respondió ${response.status}`);
                const text = await response.text();
                if (!text.includes('<svg')) throw new Error('El recurso no contiene un SVG válido.');
                svgText = text;
                break;
              } catch (error) {
                lastError = error;
              }
            }
            if (!svgText) throw lastError instanceof Error ? lastError : new Error('No se pudo cargar el recurso gráfico.');
          }
          svgText = sanitizeSvgMarkup(svgText);

          const targetCanvas = fabricCanvasRef.current;
          if (!targetCanvas) return;

          fabric.loadSVGFromString(svgText, (objects: any, options: any) => {
            try {
            if (!fabricCanvasRef.current) return;
            if (!Array.isArray(objects) || objects.length === 0) throw new Error('El SVG no contiene elementos compatibles con Fabric.');
            const svgGroup = fabric.util.groupSVGElements(objects, options);

            // El SVG de Iconify ya trae su tamaño natural (p. ej. height=200).
            // Si el emisor pidió un tamaño, escalamos para alcanzarlo; si no,
            // aplicamos el 1.5 de siempre. Los colores originales del SVG se
            // conservan: aquí nunca se sobrescribe `fill`.
            const naturalSize = Math.max(Number(svgGroup.width) || 0, Number(svgGroup.height) || 0);
            const scale = requestedSize && naturalSize > 0 ? requestedSize / naturalSize : 1.5;
            const safeCenter = safeZoneRef.current?.getCenterPoint?.();

            svgGroup.set({
              left: panoramaModeRef.current ? getCurrentPanoramaCenter().x : (safeCenter?.x ?? ADMIN_BASE_SIZE / 2),
              top: panoramaModeRef.current ? getCurrentPanoramaCenter().y : (safeCenter?.y ?? targetCanvas.height / 2),
              originX: 'center',
              originY: 'center',
              scaleX: panoramaModeRef.current ? scale * (getCurrentViewPanoramaSegment()?.scale ?? 1) : scale,
              scaleY: panoramaModeRef.current ? scale * (getCurrentViewPanoramaSegment()?.scale ?? 1) : scale,
              ...defaultObjectProps,
            });
            makeObjectInteractive(svgGroup);
            // Los iconos SVG pueden llegar como Path o Group. Recalcular sus
            // controles evita que el hit testing use límites desfasados.
            svgGroup.setCoords();

            targetCanvas.add(svgGroup);
            targetCanvas.setActiveObject(svgGroup);
            targetCanvas.bringToFront(svgGroup);
            targetCanvas.requestRenderAll();
            if (typeof saveState === 'function') saveState();
            } catch (error) {
              console.error('No se pudo insertar el SVG en el lienzo:', error);
            }
          });
        } catch (err) {
          console.error('Error cargando el SVG:', err);
        }
      };

      // Plantillas prediseñadas: sustituye los objetos del diseño mediante
      // canvas.loadFromJSON, preservando el mockup (backgroundImage) y las
      // guías de la zona segura del producto activo.
      handleApplyTemplate = (e: Event) => {
        const detail = (e as CustomEvent<{ objects?: Record<string, unknown>[]; force?: boolean }>).detail;
        const canvas = fabricCanvasRef.current;
        const incomingObjects = detail?.objects;
        if (!canvas || !Array.isArray(incomingObjects)) return;

        // Confirmación: si el usuario ya tiene elementos en el canvas, pedir
        // consentimiento antes de reemplazar su diseño por la plantilla.
        // EXCEPCIÓN: el flujo de EDICIÓN del admin (force:true, botón ✏️)
        // carga el JSON directamente sin preguntar al cliente.
        const hasUserDesign = canvas
          .getObjects()
          .some((object: any) => !object.isGuide && !object.isDesignBackground);
        if (hasUserDesign && !detail?.force && !window.confirm('¿Deseas reemplazar tu diseño actual por esta plantilla?')) {
          return;
        }

        // loadFromJSON limpia TODO el lienzo: guardar la base para restaurarla
        // inmediatamente después de la carga. El mockup NO es backgroundImage:
        // es un objeto Image con flag `isMockup` anclado al fondo del escenario,
        // así que también se preserva y se re-inserta (siempre sendToBack). Los
        // objetos de diseño previos sí se descartan aquí.
        const preservedBase = canvas
          .getObjects()
          .filter((object: any) => object.isGuide || object.isDesignBackground || object.isMockup);

        // Normalización defensiva: los IText/Textbox sin la propiedad `styles`
        // hacen que enlivenObjects explote con "styles[i] undefined". Fabric
        // serializa siempre `styles`, pero JSONs hechos a mano pueden omitirlo.
        const normalizedObjects = incomingObjects.map((object: Record<string, any>) => {
          const objectType = String(object?.type ?? '').toLowerCase();
          if (objectType === 'itext' || objectType === 'i-text' || objectType === 'textbox') {
            return { ...object, styles: object.styles ?? {} };
          }
          return object;
        });

        canvas.loadFromJSON({ objects: normalizedObjects }, () => {
          if (fabricCanvasRef.current !== canvas) return;
          // Re-insertar la base (mockup + guías); el mockup SIEMPRE al fondo,
          // por debajo de cualquier objeto de la plantilla.
          preservedBase.forEach((baseObject: any) => {
            canvas.add(baseObject);
            if (baseObject.isMockup) canvas.sendToBack(baseObject);
          });
          canvas.getObjects().forEach((object: any) => {
            if (object.isGuide || object.isDesignBackground || object.isMockup) return;
            // Los textos de la plantilla nacen listos para doble clic.
            const objectType = String(object.type ?? '').toLowerCase();
            if (objectType === 'itext' || objectType === 'i-text' || objectType === 'textbox') {
              object.set({ editable: true });
            }
            makeObjectInteractive(object);
            // Controles visuales limpios: esquinas circulares compactas,
            // borde definido y rotación suave (mtr visible al seleccionar).
            object.set({
              cornerStyle: 'circle',
              cornerSize: 10,
              cornerColor: '#ffffff',
              cornerStrokeColor: '#0f172a',
              transparentCorners: false,
              borderScaleFactor: 1.5,
              padding: 4,
              objectCaching: false,
            });
            object.setCoords();
            clampToPrintArea(object);
          });
          canvas.renderAll();
          // Sustituir una plantilla también sustituye la instantánea de esta
          // vista. Mantener sincronizadas las tres fuentes evita que al volver
          // a la vista o recargar reaparezca el diseño anterior.
          const viewId = currentViewIdRef.current;
          const designObjects = canvas.getObjects().filter(isDraftDesignObject);
          viewObjectsRef.current[viewId] = designObjects;
          canvasDataRef.current[viewId] = snapshotCurrentObjects();
          flushDraftSave();
          publish3DViewSnapshots();
          traceDesignFlow('template:applied', { viewId, objectCount: designObjects.length });
          window.dispatchEvent(
            new CustomEvent('editor:selection-changed', { detail: { selectedObject: null } }),
          );
                    if (typeof saveState === 'function') saveState();
          // Refresca el panel de textos de la sidebar para que aparezcan los
          // inputs de reemplazo rápido de los textos cargados por la plantilla.
          emitSmartInputs();
        });
      };

      // Guardar como Plantilla (modo Administrador): serializa el diseño del
      // canvas actual (sin el mockup ni las guías) junto a una miniatura.
      handleExportTemplate = async (e: Event) => {
        const detail = (e as CustomEvent<{
          name?: string;
          category?: string;
          updateId?: string;
          targetProductCategories?: string[];
          targetProductIds?: string[];
        }>).detail;
        const canvas = fabricCanvasRef.current;
        if (!canvas) return;

        const templateName = detail?.name?.trim();
        if (!templateName) {
          console.warn('⚠️ [PLANTILLA] Nombre requerido para guardar la plantilla');
          window.dispatchEvent(new CustomEvent('editor:template-saved', { detail: { ok: false, reason: 'name' } }));
          return;
        }

        // 1. Capturar primero el producto compuesto con el diseño. Esta es la
        // miniatura fotorrealista de la galería de plantillas: contiene el
        // mockup seleccionado y el arte ya aplicado, pero no las guías.
        const isTechnicalLayer = (obj: unknown) => {
          const candidate = obj as { isGuide?: boolean; isGuideLine?: boolean; isCropOverlay?: boolean };
          return Boolean(candidate?.isGuide || candidate?.isGuideLine || candidate?.isCropOverlay);
        };
        const hiddenTechnicalLayers: { object: fabric.Object; wasVisible: boolean }[] = [];
        canvas.getObjects().forEach((object: fabric.Object) => {
          if (isTechnicalLayer(object)) {
            hiddenTechnicalLayers.push({ object, wasVisible: object.visible ?? true });
            object.visible = false;
          }
        });
        // Fabric puede exportar transparencias como negro en algunos navegadores
        // al serializar el JPEG. Forzamos un fondo pastel claro exclusivamente
        // para la preview y restauramos el color real al final.
        const originalBackgroundColor = canvas.backgroundColor;
        canvas.backgroundColor = '#eef2ff';
        canvas.renderAll();
        const PREVIEW_MAX_CHARS = 350_000;
        const rendered3DCanvas = (window as Window & { __editorProductPreviewCanvas?: HTMLCanvasElement }).__editorProductPreviewCanvas;
        let productPreviewIs3D = Boolean(rendered3DCanvas);
        const generateProductPreview = (multiplier: number, quality: number) => {
          if (rendered3DCanvas) {
            try {
              const framedPreview = document.createElement('canvas');
              framedPreview.width = rendered3DCanvas.width;
              framedPreview.height = rendered3DCanvas.height;
              const context = framedPreview.getContext('2d');
              if (!context) throw new Error('No se pudo crear el lienzo de la vista previa.');
              // Recorte central suave: acerca el producto ~22% manteniendo
              // todo dentro del encuadre cuadrado de la tarjeta.
              const cropScale = 0.82;
              const cropWidth = rendered3DCanvas.width * cropScale;
              const cropHeight = rendered3DCanvas.height * cropScale;
              context.drawImage(
                rendered3DCanvas,
                (rendered3DCanvas.width - cropWidth) / 2,
                (rendered3DCanvas.height - cropHeight) / 2,
                cropWidth,
                cropHeight,
                0,
                0,
                framedPreview.width,
                framedPreview.height,
              );
              return framedPreview.toDataURL('image/jpeg', quality);
            } catch (error) {
              productPreviewIs3D = false;
              console.warn('[PLANTILLA] No se pudo capturar el visor 3D; se usará la vista del lienzo.', error);
            }
          }
          return canvas.toDataURL({ format: 'jpeg', multiplier, quality, backgroundColor: '#eef2f7' });
        };
        // Se intenta primero una captura 4× (3200 px en el canvas lógico de
        // 800 px), perfecta para pantallas Retina. Se reduce sólo si excede
        // la cuota razonable de localStorage.
        let productPreview = generateProductPreview(4, 0.9);
        if (productPreview.length > PREVIEW_MAX_CHARS) {
          productPreview = generateProductPreview(2.5, 0.86);
        }
        if (productPreview.length > PREVIEW_MAX_CHARS) {
          productPreview = generateProductPreview(1.5, 0.82);
        }

        // 2. Ocultar temporalmente la capa del mockup (imagen base del
        //    producto / fondo) para que no aparezca ni en la miniatura ni en
        //    el JSON de la plantilla.
        const isMockupLayer = (obj: unknown) => {
          const candidate = obj as { isMockup?: boolean; isProductImage?: boolean; excludeFromExport?: boolean };
          return Boolean(candidate?.isMockup || candidate?.isProductImage || candidate?.excludeFromExport);
        };
        const hiddenLayers: { object: fabric.Object; wasVisible: boolean }[] = [];
        canvas.getObjects().forEach((object: fabric.Object) => {
          if (isMockupLayer(object)) {
            hiddenLayers.push({ object, wasVisible: object.visible ?? true });
            object.visible = false;
          }
        });
        // Además, si el mockup vive como backgroundImage del canvas, ocultarlo
        // también para la captura.
        const backgroundImage = canvas.backgroundImage as fabric.Object | undefined;
        const hideBackgroundImage = Boolean(backgroundImage && isMockupLayer(backgroundImage));
        if (hideBackgroundImage && backgroundImage) backgroundImage.visible = false;

        // 3. Fondo blanco temporal para la captura (evita negros en JPEG en
        //    zonas transparentes y da una miniatura limpia).
        canvas.backgroundColor = '#ffffff';

        // 4. Generar miniatura limpia (sin mockup, sobre fondo blanco).
        //    Calidad adaptativa para cuidar la cuota de localStorage:
        //    se intenta primero PNG 2x (retina nítido) y, si pesa demasiado,
        //    se degrada a JPEG de alta calidad antes de persistir.
        const THUMBNAIL_MAX_CHARS = 180_000; // ~135KB por imagen Base64
        const generateThumbnail = (
          format: 'png' | 'jpeg',
          multiplier: number,
          quality: number,
        ) =>
          canvas.toDataURL({
            format,
            multiplier,
            quality,
            backgroundColor: '#ffffff',
          });

        let thumbnail = generateThumbnail('png', 2, 1);
        if (thumbnail.length > THUMBNAIL_MAX_CHARS) {
          thumbnail = generateThumbnail('jpeg', 1.5, 0.85);
          if (thumbnail.length > THUMBNAIL_MAX_CHARS) {
            thumbnail = generateThumbnail('jpeg', 1, 0.8);
          }
        }

        // 2. JSON de Fabric. IMPORTANTE: los flags personalizados (isMockup,
        //    isGuide, etc.) NO se serializan por defecto — hay que pedirlos
        //    explícitamente via propertiesToInclude para poder filtrarlos
        //    después. Sin esto, el mockup se colaba en el JSON de la plantilla.
        const TEMPLATE_EXCLUDED_FLAGS = [
          'isMockup',
          'isProductImage',
          'isGuide',
          'isGuideLine',
          'isDesignBackground',
          'isCropOverlay',
        ];
        const canvasJSON = canvas.toJSON([...TEMPLATE_EXCLUDED_FLAGS]);

        // 4. Restaurar el estado original del canvas: visibilidad del mockup,
        //    fondo original y re-render. El usuario/admin no nota ningún
        //    parpadeo y puede seguir editando normalmente.
        hiddenLayers.forEach(({ object, wasVisible }) => {
          object.visible = wasVisible;
        });
        hiddenTechnicalLayers.forEach(({ object, wasVisible }) => {
          object.visible = wasVisible;
        });
        if (hideBackgroundImage && backgroundImage) backgroundImage.visible = true;
        canvas.backgroundColor = originalBackgroundColor;
        canvas.renderAll();

        // 3. Excluir del JSON de la plantilla:
        //    - el mockup del producto (isMockup / isProductImage / excludeFromExport,
        //      cubre también el caso backgroundImage),
        //    - las guías de la zona segura y capas de diseño de fondo,
        //    - los overlays de recorte.
        //    Sólo quedan los vectores, formas y textos añadidos por el usuario.
        const designObjects = ((canvasJSON.objects ?? []) as Record<string, unknown>[]).filter(
          (object) =>
            !object.isMockup &&
            !object.isProductImage &&
            !object.isGuide &&
            !object.isGuideLine &&
            !object.isDesignBackground &&
            !object.isCropOverlay &&
            !object.excludeFromExport,
        );
        if (!designObjects.length) {
          console.warn('⚠️ [PLANTILLA] No hay elementos de diseño para guardar');
          window.dispatchEvent(new CustomEvent('editor:template-saved', { detail: { ok: false, reason: 'empty' } }));
          return;
        }

        // TODO: Reemplazar localStorage por POST /api/templates (o PUT
        // /api/templates/:id cuando venga updateId, edición de plantilla) —
        // el payload (nombre, categoría, miniatura, templateJSON) ya es lo que
        // recibiría el endpoint; basta con subir esta misma estructura.
        // Si el evento trae updateId, se ACTUALIZA la plantilla existente
        // (conservando su fecha de creación) en lugar de crear una nueva.
        const existing = detail?.updateId
          ? (await listSavedTemplates()).find((item) => item.id === detail.updateId)
          : undefined;
        // Guardado con reintento: si la cuota se agota, se reintenta una vez
        // con una miniatura mínima (JPEG 1x). Si aún así falla, el problema
        // son los datos embebidos del JSON (p.ej. imágenes del usuario muy
        // grandes) o la cuota global agotada — se notifica a la UI.
        const basePayload = {
          id: detail?.updateId ?? crypto.randomUUID(),
          name: templateName,
          category: detail?.category?.trim() || 'General',
          // Ícono representativo de la categoría (ej. '🎂' Cumpleaños): se usa
          // directamente como vista previa de la tarjeta en la sidebar.
          icon: getCategoryIcon(detail?.category?.trim()),
          // Tipo de producto activo: la plantilla sólo será visible/aplicable
          // como compatibilidad para plantillas antiguas.
          productType: activeProduct.category || activeProduct.id,
          targetProductCategories: Array.from(new Set((detail?.targetProductCategories ?? []).map((value) => value.trim()).filter(Boolean))),
          targetProductIds: Array.from(new Set((detail?.targetProductIds ?? []).filter(Boolean))),
          createdAt: existing?.createdAt ?? Date.now(),
          previewUrl: productPreview,
          previewVersion: (productPreviewIs3D ? 3 : 2) as 2 | 3,
          templateJSON: { version: canvasJSON.version, objects: designObjects },
        };
        let saved = false;
        try {
          saved = await (existing
            ? updateTemplateInStorage({ ...basePayload, thumbnail })
            : saveTemplateToStorage({ ...basePayload, thumbnail }));
        } catch (error) {
          // Defensa final para que un error de almacenamiento nunca escape del
          // listener DOM y deje al botón en un estado sin respuesta.
          console.error('[PLANTILLA] Falló el guardado:', error);
        }

        if (!saved) {
          console.warn('⚠️ [PLANTILLA] Cuota agotada; reintentando con miniatura mínima');
          thumbnail = generateThumbnail('jpeg', 1, 0.7);
          try {
            saved = await (existing
              ? updateTemplateInStorage({ ...basePayload, thumbnail })
              : saveTemplateToStorage({ ...basePayload, thumbnail }));
          } catch (error) {
            console.error('[PLANTILLA] Falló el reintento de guardado:', error);
          }
        }

        if (!saved) {
          const jsonChars = JSON.stringify(basePayload.templateJSON).length;
          console.error(
            `❌ [PLANTILLA] No se pudo guardar ni con miniatura mínima. ` +
              `Tamaño del JSON de diseño: ~${Math.round(jsonChars / 1024)}KB. ` +
              `Considere eliminar plantillas antiguas o migrar a un endpoint /api/templates.`,
          );
        }

        // 4. Notificar a la barra lateral para refrescar la lista.
        window.dispatchEvent(
          new CustomEvent('editor:template-saved', { detail: { ok: saved, name: templateName, reason: saved ? undefined : 'quota' } }),
        );
      };

      if (unrestrictedDesignRef.current) setUnrestrictedDesignMode(true);
      window.addEventListener('editor:add-text', handleAddText);
      window.addEventListener('editor:add-text-preset', handleAddTextPreset);
      window.addEventListener('editor:apply-library-font', handleApplyLibraryFont);

      window.addEventListener('editor:change-color', handleColorChange);
      window.addEventListener('editor:product-color', handleProductColor);
      window.addEventListener('editor:component-color-change', handleComponentColorChange);
      window.addEventListener('editor:design-background', handleDesignBackground);
      window.addEventListener('editor:change-font', handleFontChange);
      window.addEventListener('editor:change-fontSize', handleFontSizeChange);
      window.addEventListener('editor:text-format', handleTextFormat);
      window.addEventListener('editor:quick-text-selection', handleQuickTextSelection);
      window.addEventListener('editor:drawing-tool', handleDrawingTool);
      window.addEventListener('editor:drawing-style', handleDrawingStyle);
      window.addEventListener('editor:add-image', handleAddImage);
      window.addEventListener('editor:delete-active', handleDelete);
      window.addEventListener('editor:clear-canvas', handleClear);
      window.addEventListener('editor:duplicate-active', handleDuplicate);
      window.addEventListener('editor:bring-forward', handleBringForward);
      window.addEventListener('editor:send-backward', handleSendBackward);
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('editor:add-shape', handleAddShape);
      window.addEventListener('editor:add-svg', handleAddSVG);
      window.addEventListener('editor:undo', handleUndo);
      window.addEventListener('editor:redo', handleRedo);
      window.addEventListener('editor:start-crop', handleStartCrop);
      window.addEventListener('editor:confirm-crop', handleConfirmCrop);
      window.addEventListener('editor:cancel-crop', handleCancelCrop);
      window.addEventListener('editor:reset-crop', handleResetCrop);
      window.addEventListener('editor:request-export', handleRequestExport);
      window.addEventListener('editor:export-print', handleExportPrint);
      window.addEventListener('editor:design-render-request', handleDesignRender);
      window.addEventListener('editor:align', handleAlign);
      window.addEventListener('editor:zoom', handleZoom);
      window.addEventListener('editor:save-design', handleSaveDesign);
      window.addEventListener('editor:option-mockup', handleOptionMockup);
      window.addEventListener('editor:options-changed', handleOptionsChanged);
      window.addEventListener('editor:addons-changed', handleAddonsChanged);
      window.addEventListener('editor:apply-template', handleApplyTemplate);
      window.addEventListener('editor:replace-text', handleReplaceText);
      window.addEventListener('editor:clear-draft', handleClearDraft);
      window.addEventListener('editor:flush-draft', flushDraftOnRequest);
      window.addEventListener('editor:3d-pose-changed', handle3DViewPoseChanged);
      window.addEventListener('editor:request-view', handleRequestedView);
      window.addEventListener('editor:add-to-cart', handleAddToCart);
      window.addEventListener('editor:buy-now', handleAddToCart);
      window.addEventListener('editor:purchase-completed', handleClearDraft);
      // El detalle del producto puede abrir el editor con variantes elegidas.
      // Reproducimos la selección después de registrar los listeners y crear
      // Fabric: el evento inicial de ViewSelector puede ocurrir antes de esto.
      const initialParams = new URLSearchParams(window.location.search);
      const initialSelections = Object.fromEntries((initialProduct.options ?? []).flatMap((option) => {
        const valueId = initialParams.get(`option.${option.id}`);
        const value = option.values.find((item) => item.id === valueId);
        return value ? [[option.id, value]] : [];
      })) as Record<string, ProductOptionValue>;
      if (Object.keys(initialSelections).length) {
        handleOptionsChanged(new CustomEvent('editor:options-changed', {
          detail: { productId: initialProduct.id, selections: initialSelections },
        }));
      }
      // Lista inicial de textos para la sidebar.
      emitSmartInputs();
      window.addEventListener('editor:save-as-template', handleExportTemplate);

      canvas.on('object:added', clipAddedDesignObject);
      canvas.on('object:added', saveState);
      canvas.on('object:modified', saveState);
      canvas.on('object:removed', saveState);
      // Auto-guardado con debounce: incluye trazos libres creados por Fabric.
      canvas.on('object:added', scheduleDraftSave);
      canvas.on('object:modified', scheduleDraftSave);
      canvas.on('object:removed', scheduleDraftSave);
      canvas.on('path:created', scheduleDraftSave);
      // El trazo libre se recorta con el mismo contorno imprimible que textos
      // e imágenes. El lápiz ya bloquea inicios fuera de la zona segura; este
      // clip también contiene los movimientos que cruzan su borde.
      const clipFreehandToPrintArea = (event: any) => {
        if (!event?.path || !safeZoneRef.current) return;
        if (panoramaModeRef.current) {
          const centerX = event.path.getCenterPoint?.().x ?? Number(event.path.left) ?? 0;
          const segment = panoramaSegments.find((candidate) => centerX >= candidate.destX && centerX <= candidate.destX + candidate.destWidth);
          event.path.panoramaViewId = segment?.viewId;
          event.path.set({ clipPath: undefined });
          return;
        }
        applyPrintAreaClip(event.path);
        event.path.setCoords?.();
        canvas.requestRenderAll();
      };
      canvas.on('path:created', clipFreehandToPrintArea);
      // Panel de textos: refrescar la lista de la sidebar al añadir/eliminar
      // objetos o al escribir directamente sobre un texto en el lienzo.
      canvas.on('object:added', emitSmartInputs);
      canvas.on('object:removed', emitSmartInputs);
      canvas.on('text:changed', emitSmartInputs);
      // Un texto que quede vacío al terminar de editarlo se restaura para que
      // el objeto no pierda su caja (y siga siendo seleccionable/editable).
      canvas.on('text:editing:exited', preserveEmptyText);
      // Fabric no siempre emite object:modified al terminar de editar texto.
      // Guarda el resultado al salir del modo de edición para que Undo lo tome.
      canvas.on('text:editing:exited', saveState);

      // Mantiene la tarjeta de la vista activa al día sin renderizar una imagen
      // por cada píxel de un arrastre: `captureViewThumbnail` agrupa cambios
      // rápidos en una única captura al terminar el siguiente instante visual.
      canvas.on('object:added', () => captureViewThumbnail());
      canvas.on('object:removed', () => captureViewThumbnail());
      canvas.on('object:moving', () => captureViewThumbnail());
      canvas.on('object:scaling', () => captureViewThumbnail());
      canvas.on('object:rotating', () => captureViewThumbnail());
      canvas.on('object:modified', schedulePreviewRefresh);
      canvas.on('text:changed', schedulePreviewRefresh);
      canvas.on('path:created', () => captureViewThumbnail());
    });

    return () => {
      isMounted = false;
      // El canvas se desmonta al cambiar de producto. Persistir antes de
      // disponer Fabric evita perder la última edición si el debounce seguía
      // pendiente.
      flushDraftSaveRef.current?.();
      if (previewRefreshFrameRef.current) window.cancelAnimationFrame(previewRefreshFrameRef.current);
      previewRefreshFrameRef.current = 0;
      panoramaModeRef.current = false;
      (window as any).__editorPanoramaMode = false;
      panoramaToggleRef.current = null;
      unrestrictedToggleRef.current = null;
      if (handleAddText) {
        window.removeEventListener('editor:add-text', handleAddText);
      }
      if (handleAddTextPreset) {
        window.removeEventListener('editor:add-text-preset', handleAddTextPreset);
      }
      if (handleApplyLibraryFont) {
        window.removeEventListener('editor:apply-library-font', handleApplyLibraryFont);
      }
      if (handleColorChange) {
        window.removeEventListener('editor:change-color', handleColorChange);
      }
      if (handleFontChange) {
        window.removeEventListener('editor:change-font', handleFontChange);
      }
      if (handleProductColor) {
        window.removeEventListener('editor:product-color', handleProductColor);
      }
      if (handleComponentColorChange) {
        window.removeEventListener('editor:component-color-change', handleComponentColorChange);
      }
      if (handleDesignBackground) {
        window.removeEventListener('editor:design-background', handleDesignBackground);
      }
      if (handleFontSizeChange) {
        window.removeEventListener('editor:change-fontSize', handleFontSizeChange);
      }
      if (handleTextFormat) window.removeEventListener('editor:text-format', handleTextFormat);
      if (handleQuickTextSelection) window.removeEventListener('editor:quick-text-selection', handleQuickTextSelection);
      if (handleDrawingTool) window.removeEventListener('editor:drawing-tool', handleDrawingTool);
      if (handleDrawingStyle) window.removeEventListener('editor:drawing-style', handleDrawingStyle);
      if (drawingEraseHandler && fabricCanvasRef.current) {
        fabricCanvasRef.current.off('mouse:down', drawingEraseHandler);
      }
      if (drawingEraseMoveHandler && fabricCanvasRef.current) {
        fabricCanvasRef.current.off('mouse:move', drawingEraseMoveHandler);
      }
      if (drawingEraseUpHandler && fabricCanvasRef.current) {
        fabricCanvasRef.current.off('mouse:up', drawingEraseUpHandler);
      }
      if (drawingEraseUpHandler) window.removeEventListener('mouseup', drawingEraseUpHandler);
      if (handleAddImage) {
        window.removeEventListener('editor:add-image', handleAddImage);
      }
      if (handleDelete) {
        window.removeEventListener('editor:delete-active', handleDelete);
        window.removeEventListener('keydown', handleKeyDown);
      }
      if (handleDuplicate) window.removeEventListener('editor:duplicate-active', handleDuplicate);
      if (handleBringForward) window.removeEventListener('editor:bring-forward', handleBringForward);
      if (handleSendBackward) {
        window.removeEventListener('editor:send-backward', handleSendBackward);
      }
      if (handleClear) {
        window.removeEventListener('editor:clear-canvas', handleClear);
      }
      if (handleUndo) {
        window.removeEventListener('editor:undo', handleUndo);
      }
      if (handleRedo) {
        window.removeEventListener('editor:redo', handleRedo);
      }
      if (handleAddShape) {
        window.removeEventListener('editor:add-shape', handleAddShape);
      }
      if (handleAddSVG) {
        window.removeEventListener('editor:add-svg', handleAddSVG);
      }
      if (handleApplyTemplate) {
        window.removeEventListener('editor:apply-template', handleApplyTemplate);
      }
      if (handleClearDraft) window.removeEventListener('editor:clear-draft', handleClearDraft);
      window.removeEventListener('editor:flush-draft', flushDraftOnRequest);
      window.removeEventListener('editor:3d-pose-changed', handle3DViewPoseChanged);
      window.removeEventListener('editor:request-view', handleRequestedView);
      if (handleAddToCart) window.removeEventListener('editor:add-to-cart', handleAddToCart);
      if (handleAddToCart) window.removeEventListener('editor:buy-now', handleAddToCart);
      if (handleClearDraft) window.removeEventListener('editor:purchase-completed', handleClearDraft);
      if (handleExportTemplate) {
        window.removeEventListener('editor:save-as-template', handleExportTemplate);
      }
            if (handleReplaceText) {
        window.removeEventListener('editor:replace-text', handleReplaceText);
      }
      if (handleStartCrop) {
        window.removeEventListener('editor:start-crop', handleStartCrop);
      }
      if (handleConfirmCrop) {
        window.removeEventListener('editor:confirm-crop', handleConfirmCrop);
      }
      if (handleCancelCrop) {
        window.removeEventListener('editor:cancel-crop', handleCancelCrop);
      }
      if (handleResetCrop) {
        window.removeEventListener('editor:reset-crop', handleResetCrop);
      }
      if (handleCropStart) {
        window.removeEventListener('editor:crop-mode-active', handleCropStart);
      }
      if (handleCropEnd) {
        window.removeEventListener('editor:crop-mode-inactive', handleCropEnd);
      }
      if (handleRequestExport) {
        window.removeEventListener('editor:request-export', handleRequestExport);
      }
      if (handleExportPrint) {
        window.removeEventListener('editor:export-print', handleExportPrint);
      }
      if (handleDesignRender) {
        window.removeEventListener('editor:design-render-request', handleDesignRender);
      }
      if (handleAlign) {
        window.removeEventListener('editor:align', handleAlign);
      }
      if (handleZoom) {
        window.removeEventListener('editor:zoom', handleZoom);
      }
      if (handleSaveDesign) {
        window.removeEventListener('editor:save-design', handleSaveDesign);
      }
      if (handleOptionMockup) {
        window.removeEventListener('editor:option-mockup', handleOptionMockup);
      }
      if (handleOptionsChanged) {
        window.removeEventListener('editor:options-changed', handleOptionsChanged);
      }
      window.removeEventListener('editor:addons-changed', handleAddonsChanged);
      if (fabricCanvasRef.current) {
        if ((window as any).__editorFabricCanvas === fabricCanvasRef.current) {
          delete (window as any).__editorFabricCanvas;
          delete (window as any).__editorPrintArea;
          delete (window as any).__editorPrintAreasByView;
          delete (window as any).__editor3DViews;
        }
        fabricCanvasRef.current.dispose();
        fabricCanvasRef.current = null;
        setUsageCanvas(null);
      }
      setupProductRef.current = null;
      window.removeEventListener('resize', handleWindowResize);
      if (containerObserver) {
        containerObserver.disconnect();
        containerObserver = null;
      }
      clearTimeout(resizeTimer);
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
      flushDraftSaveRef.current = null;
      scheduleDraftSaveRef.current = null;
      if (thumbnailTimerRef.current) clearTimeout(thumbnailTimerRef.current);
      thumbnailTimerRef.current = null;
      fitOnResize = null;
    };
  }, []);

  useEffect(() => {
    requestedPanoramaModeRef.current = isPanoramaActive;
    if (isHydratingDraftRef.current) return;
    panoramaToggleRef.current?.(isPanoramaActive);
  }, [isPanoramaActive]);

  useEffect(() => {
    unrestrictedDesignRef.current = isUnrestrictedDesign;
    unrestrictedToggleRef.current?.(isUnrestrictedDesign);
  }, [isUnrestrictedDesign]);

  return (
    <div
      className="relative mx-auto flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#f8f5fb]"
    >
      {productViews.length > 1 && !isPanoramaActive && (
        <nav aria-label="Vistas del producto" className="z-20 flex w-full shrink-0 justify-center px-2 py-2">
          <div className="flex max-w-full gap-1.5 overflow-x-auto rounded-xl border border-slate-200 bg-white/90 p-1 shadow-sm backdrop-blur-sm">
            {productViews.map((view) => {
              const isActive = view.id === currentViewId;
              const thumbnailUrl = viewThumbnails[view.id]
                || (isActive ? currentMockupUrl : view.mockupUrl)
                || initialProduct.views.find((item) => item.id === view.id)?.mockupUrl;
              return (
                <button
                  key={view.id}
                  type="button"
                  onClick={() => switchViewRef.current?.(view.id)}
                  aria-pressed={isActive}
                  aria-label={`Cambiar a la vista ${view.label || view.name || view.id}`}
                  className={`inline-flex min-w-0 shrink-0 items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${isActive ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-transparent text-slate-700 hover:bg-slate-50'}`}
                >
                  <span className="flex h-9 w-7 shrink-0 items-center justify-center overflow-hidden rounded bg-slate-100">
                    {thumbnailUrl ? <img src={thumbnailUrl} alt="" className="h-full w-full object-contain" /> : <span className="text-[8px] text-slate-400">—</span>}
                  </span>
                  <span className="max-w-28 truncate text-xs font-semibold">{view.label || view.name || view.id}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
      <div
        ref={canvasAreaRef}
        className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden p-6"
      >
      <canvas ref={canvasRef} className="block select-none" style={{ pointerEvents: 'auto' }} />

      {draftStatus !== 'idle' && (
        <div className="pointer-events-none absolute bottom-3 left-4 z-20 rounded-full border border-slate-200 bg-white/90 px-3 py-1.5 text-[11px] font-medium text-slate-600 shadow-sm backdrop-blur" aria-live="polite">
          {draftStatus === 'saving' ? 'Guardando...' : 'Guardado en borrador'}
        </div>
      )}

      {isExporting && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-slate-950/20 backdrop-blur-[1px]" role="status" aria-live="assertive">
          <div className="flex items-center gap-3 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white shadow-xl">
            <Loader2 size={18} className="animate-spin" />
            Preparando archivos de alta resolución...
          </div>
        </div>
      )}

      {false ? (
        <div className="pointer-events-none absolute left-4 top-4 z-20 w-60 space-y-3 rounded-2xl border border-gray-200 bg-white/95 p-3 shadow-xl backdrop-blur-md">
          {productViews.length > 1 && <div>
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-gray-400">Vistas</span>
            <div className="flex items-center gap-2">
            {productViews.map((view) => (
              <button
                key={view.id}
                type="button"
                onClick={() => switchViewRef.current?.(view.id)}
                aria-pressed={currentViewId === view.id}
                className={`pointer-events-auto flex-1 rounded-xl border p-1.5 text-center transition-all ${
                  currentViewId === view.id
                    ? 'border-blue-600 bg-blue-50/50 font-bold text-blue-600 shadow-sm'
                    : 'border-gray-200 text-gray-600 hover:border-gray-300'
                }`}
              >
                <img
                  key={view.id === currentViewId ? currentMockupUrl : view.mockupUrl}
                  src={view.id === currentViewId ? currentMockupUrl : view.mockupUrl}
                  alt=""
                  className="mx-auto mb-0.5 h-8 w-8 object-contain"
                />
                <span className="block text-[10px] leading-none">{view.name || view.label || 'Vista'}</span>
              </button>
            ))}
            </div>
          </div>}
          {!isCropping && productViews.find((view) => view.id === currentViewId)?.colorVariants?.length ? (
            <div className="pointer-events-auto space-y-3">
              {productViews.length > 1 && <hr className="border-gray-100" />}
              <div>
                <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-gray-500">
                  1. Color del producto
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                {productViews
                  .find((view) => view.id === currentViewId)
                  ?.colorVariants?.map((variant) => {
                    const isSelected = selectedColor?.id === variant.id;
                    const isWhite = variant.hexColor.toLowerCase() === '#ffffff';
                    return (
                      <button
                        key={variant.id}
                        type="button"
                        onClick={() => handleColorChangeRef.current?.(variant)}
                        className={`relative flex h-6 w-6 items-center justify-center rounded-full shadow-sm transition-all focus:outline-none focus:ring-2 focus:ring-blue-600 focus:ring-offset-1 ${
                          isSelected
                            ? 'scale-105 ring-2 ring-blue-600 ring-offset-1'
                            : 'opacity-80 hover:scale-105 hover:opacity-100'
                        }`}
                        style={{
                          backgroundColor: variant.hexColor,
                          borderColor: isWhite ? '#cbd5e1' : 'transparent',
                        }}
                        title={variant.name}
                        aria-label={`Seleccionar color ${variant.name}`}
                        aria-pressed={isSelected}
                      >
                        {isSelected && (
                          <span className={`h-2.5 w-2.5 rounded-full ${isWhite ? 'bg-blue-600' : 'bg-white'}`} />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
              <hr className="border-gray-100" />
              <div>
                <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-gray-500">
                  2. Fondo de impresión · zona segura
                </label>
                <p className="mb-1.5 text-[10px] leading-normal text-gray-400">
                  Un color o degradado reemplaza la base dentro de la zona y se imprime con el diseño. “Transparente” usa el color de la malla imprimible configurada por Admin; si no hay una, exporta el diseño sin relleno.
                </p>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => handleDesignBgColorChangeRef.current?.('transparent')}
                    className={`flex w-full items-center justify-center gap-1 rounded-lg border py-1 text-[11px] font-medium transition-all ${
                      designBackgroundColor === 'transparent' ? 'border-blue-600 bg-blue-50 text-blue-700' : 'bg-gray-50 text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    🚫 Transparente
                  </button>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                    Sólidos
                  </span>
                  <div className="grid grid-cols-7 gap-1.5">
                  {SOLID_BACKGROUND_SWATCHES.slice(0, 7).map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => handleDesignBgColorChangeRef.current?.(hex)}
                      className={`h-6 w-full rounded-md border shadow-sm transition-all ${
                        designBackgroundColor.toLowerCase() === hex ? 'scale-105 ring-2 ring-blue-600' : 'hover:scale-105'
                      }`}
                      style={{ backgroundColor: hex, borderColor: hex === '#ffffff' ? '#cbd5e1' : 'transparent' }}
                      title={`Fondo ${hex}`}
                    />
                  ))}
                  <input
                    type="color"
                    value={activeSolidHex}
                    onChange={(event) => handleDesignBgColorChangeRef.current?.(event.target.value)}
                    className="h-6 w-full cursor-pointer rounded-md border bg-transparent p-0"
                    title="Elegir color personalizado"
                  />
                  </div>
                  <details className="rounded-lg border border-gray-100 px-2 py-1.5">
                    <summary className="cursor-pointer text-[10px] font-semibold text-gray-500">Más colores y degradados</summary>
                    <div className="mt-2 space-y-2">
                      <div className="grid grid-cols-7 gap-1.5">
                        {SOLID_BACKGROUND_SWATCHES.slice(7).map((hex) => (
                          <button key={hex} type="button" onClick={() => handleDesignBgColorChangeRef.current?.(hex)}
                            className={`h-6 w-full rounded-md border shadow-sm transition-all ${designBackgroundColor.toLowerCase() === hex ? 'ring-2 ring-blue-600' : ''}`}
                            style={{ backgroundColor: hex, borderColor: hex === '#ffffff' ? '#cbd5e1' : 'transparent' }} title={`Fondo ${hex}`} />
                        ))}
                      </div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {GRADIENT_BACKGROUND_PRESETS.slice(5).map((preset) => {
                          const spec = gradientPresetToBackground(preset);
                          const encoded = encodeDesignBackground(spec);
                          return <button key={preset.id} type="button" onClick={() => handleDesignBgColorChangeRef.current?.(encoded)}
                            className={`h-6 w-full rounded-md border shadow-sm ${designBackgroundColor === encoded ? 'ring-2 ring-blue-600' : ''}`}
                            style={{ background: designBackgroundToCss(spec) }} title={`Degradado ${preset.name}`} aria-label={`Fondo degradado ${preset.name}`} />;
                        })}
                      </div>
                    </div>
                  </details>
                  {/*
                    Degradados "aesthetic": tiñen el fondo COMPLETO del mockup
                    (no sólo la zona segura) igual que los sólidos. Un clic los
                    aplica; la muestra muestra el desvanecido real.
                  */}
                  <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                    Degradados
                  </span>
                  <div className="grid grid-cols-5 gap-1.5">
                    {GRADIENT_BACKGROUND_PRESETS.slice(0, 5).map((preset) => {
                      const spec = gradientPresetToBackground(preset);
                      const encoded = encodeDesignBackground(spec);
                      const isSelected = designBackgroundColor === encoded;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleDesignBgColorChangeRef.current?.(encoded)}
                          className={`h-6 w-full rounded-md border border-transparent shadow-sm transition-all ${
                            isSelected ? 'scale-105 ring-2 ring-blue-600' : 'hover:scale-105'
                          }`}
                          style={{ background: designBackgroundToCss(spec) }}
                          title={`Degradado ${preset.name}`}
                          aria-label={`Fondo degradado ${preset.name}`}
                        />
                      );
                    })}
                  </div>
                  {/* Degradado personalizado: dos colores + dirección. */}
                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      value={customGradient.from}
                      onChange={(event) => setCustomGradient((prev) => ({ ...prev, from: event.target.value }))}
                      className="h-6 w-7 cursor-pointer rounded-md border bg-transparent p-0"
                      title="Color inicial del degradado"
                    />
                    <input
                      type="color"
                      value={customGradient.to}
                      onChange={(event) => setCustomGradient((prev) => ({ ...prev, to: event.target.value }))}
                      className="h-6 w-7 cursor-pointer rounded-md border bg-transparent p-0"
                      title="Color final del degradado"
                    />
                    <select
                      value={customGradient.angle}
                      onChange={(event) => setCustomGradient((prev) => ({ ...prev, angle: Number(event.target.value) }))}
                      className="h-6 flex-1 cursor-pointer rounded-md border border-gray-200 bg-white px-1 text-[10px] text-gray-600 outline-none"
                      title="Dirección del degradado"
                    >
                      {GRADIENT_DIRECTIONS.map((direction) => (
                        <option key={direction.angle} value={direction.angle}>
                          {direction.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        handleDesignBgColorChangeRef.current?.(
                          encodeDesignBackground(
                            makeLinearBackground(customGradient.angle, [customGradient.from, customGradient.to]),
                          )
                        )
                      }
                      className="h-6 flex-1 rounded-md border border-gray-200 text-[10px] font-semibold text-gray-600 transition hover:border-blue-400 hover:text-blue-600"
                      style={{
                        background: designBackgroundToCss(
                          makeLinearBackground(customGradient.angle, [customGradient.from, customGradient.to]),
                        ),
                      }}
                      title="Aplicar degradado personalizado al fondo de impresión de la zona segura"
                    >
                      <span className="rounded bg-white/70 px-1">Aplicar</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
          {isImageSelected && (
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('editor:start-crop'))}
              className="pointer-events-auto flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-100"
            >
              ✂️ Recortar
            </button>
          )}
        </div>
      ) : null}
      {/* Las acciones contextuales viven en TextToolbar; el canvas queda libre. */}
      {false ? (
        <div className="pointer-events-none absolute bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-slate-200 bg-slate-100/95 p-2 shadow-lg backdrop-blur-sm">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('editor:confirm-crop'))}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700"
          >
            <Check size={16} />
            Confirmar
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('editor:cancel-crop'))}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50"
          >
            <X size={16} />
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('editor:reset-crop'))}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50"
          >
            <Trash2 size={16} />
            Limpiar Recorte
          </button>
        </div>
      ) : null}
      </div>
    </div>
  );
}
