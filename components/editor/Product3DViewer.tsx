'use client';

import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { Grid, OrbitControls, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import type { Product } from '@/src/store/useProductStore';
import { DEFAULT_MESH_SETTINGS, isLikelyPrintSurfaceMesh, type MeshSettings, type ProductVariant } from '@/src/config/products';
import type { Draft3DViewPose } from '@/src/utils/designDraftStorage';
import { decodeDesignBackground } from './designBackground';

export type FabricCanvasLike = {
  getElement: () => HTMLCanvasElement;
  getObjects: () => Array<any>;
  backgroundColor?: unknown;
  on: (eventName: string, handler: () => void) => void;
  off: (eventName: string, handler: () => void) => void;
};
export type PrintAreaBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
  canvasWidth?: number;
  canvasHeight?: number;
  surface3D?: { x: number; y: number; width: number; height: number };
  surface3DMode?: 'automatic' | 'custom';
  designBackground?: string;
  shape?: 'rect' | 'rounded' | 'ellipse';
  radius?: number;
  polygon?: Array<{ x: number; y: number }>;
  viewIndex?: number;
  viewCount?: number;
  viewId?: string;
  viewName?: string;
  printArea3D?: {
    x?: number;
    y?: number;
    left?: number;
    top?: number;
    width: number;
    height: number;
    shape?: 'rect' | 'rounded' | 'ellipse';
    radius?: number;
    polygon?: Array<{ x: number; y: number }>;
    nodes?: Array<{ x: number; y: number }>;
  };
  /** Zona de destino calibrada en porcentajes de la cara desplegada. */
  projectionArea?: PrintAreaBounds;
};
export type PrintViewSnapshot = {
  viewId: string;
  viewName?: string;
  viewIndex: number;
  viewCount: number;
  area: PrintAreaBounds;
  projectionArea?: PrintAreaBounds;
  objects: any[];
};
const CYLINDER_RADIUS = 0.86;
const CYLINDER_HEIGHT = 2.55;
const CYLINDER_TEXTURE_HEIGHT = 1200;
const CYLINDER_TEXTURE_ASPECT = (2 * Math.PI * CYLINDER_RADIUS) / CYLINDER_HEIGHT;
const VIEWER_BACKGROUND = '#cbd0d6';
const DEFAULT_PRINT_TEXTURE_SIZE = {
  width: Math.round(CYLINDER_TEXTURE_HEIGHT * CYLINDER_TEXTURE_ASPECT),
  height: CYLINDER_TEXTURE_HEIGHT,
};
const projectionDiagnosticTimes = new Map<string, number>();
const catalogProjectionLogTimes = new Map<string, number>();
const panoramaSeamDiagnosticTimes = new Map<string, number>();

function paintDesignBackground(context: CanvasRenderingContext2D, raw: string | undefined, x: number, y: number, width: number, height: number) {
  const background = decodeDesignBackground(raw);
  if (background.kind === 'transparent' || width <= 0 || height <= 0) return;
  context.save();
  if (background.kind === 'solid') {
    context.fillStyle = background.color;
  } else if (background.kind === 'radial') {
    const gradient = context.createRadialGradient(x + width / 2, y + height * 0.4, 0, x + width / 2, y + height * 0.4, Math.hypot(width / 2, height * 0.6));
    background.stops.forEach((stop) => gradient.addColorStop(Math.min(1, Math.max(0, Number(stop.offset) || 0)), stop.color));
    context.fillStyle = gradient;
  } else {
    const angle = (background.angle * Math.PI) / 180;
    const dx = Math.sin(angle);
    const dy = -Math.cos(angle);
    const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
    const gradient = context.createLinearGradient(
      x + width / 2 - dx * half,
      y + height / 2 - dy * half,
      x + width / 2 + dx * half,
      y + height / 2 + dy * half,
    );
    background.stops.forEach((stop) => gradient.addColorStop(Math.min(1, Math.max(0, Number(stop.offset) || 0)), stop.color));
    context.fillStyle = gradient;
  }
  context.fillRect(x, y, width, height);
  context.restore();
}
type ProductPartColors = {
  body: string;
  ring: { enabled: boolean; color: string };
  interior: { enabled: boolean; color: string };
  handle: { enabled: boolean; color: string };
};
type ComponentColors = Record<string, string>;
const neutralPartColors: Omit<ProductPartColors, 'body'> = {
  ring: { enabled: false, color: '#cbd5e1' },
  interior: { enabled: false, color: '#e2e8f0' },
  handle: { enabled: false, color: '#f8fafc' },
};

function matchesMeshName(meshName: string, expectedName: string) {
  const normalizedName = meshName.trim().toLocaleLowerCase();
  return normalizedName === expectedName
    || normalizedName.startsWith(`${expectedName}.`)
    || normalizedName.startsWith(`${expectedName}_`)
    || normalizedName.startsWith(`${expectedName}-`);
}

function useFabricCanvas() {
  const [fabricCanvas, setFabricCanvas] = useState<FabricCanvasLike | null>(null);
  useEffect(() => {
    const attach = (event?: Event) => {
      const canvas = (event as CustomEvent<{ canvas?: FabricCanvasLike }> | undefined)?.detail?.canvas
        ?? (window as Window & { __editorFabricCanvas?: FabricCanvasLike }).__editorFabricCanvas;
      if (canvas) setFabricCanvas(canvas);
    };
    attach();
    window.addEventListener('editor:canvas-ready', attach);
    return () => window.removeEventListener('editor:canvas-ready', attach);
  }, []);
  return fabricCanvas;
}

function usePrintAreaBounds() {
  const [printArea, setPrintArea] = useState<PrintAreaBounds | null>(null);
  useEffect(() => {
    const initial = (window as Window & { __editorPrintArea?: PrintAreaBounds }).__editorPrintArea;
    if (initial) setPrintArea(initial);
    const handleChange = (event: Event) => {
      const next = (event as CustomEvent<PrintAreaBounds>).detail;
      if (next && next.width > 0 && next.height > 0) setPrintArea(next);
    };
    window.addEventListener('editor:print-area-changed', handleChange);
    return () => window.removeEventListener('editor:print-area-changed', handleChange);
  }, []);
  return printArea;
}

function WebGLDiagnostics() {
  const { gl } = useThree();
  useEffect(() => {
    const previewWindow = window as Window & { __editorProductPreviewCanvas?: HTMLCanvasElement };
    previewWindow.__editorProductPreviewCanvas = gl.domElement;
    const handleContextLost = (event: Event) => {
      console.error('[Product3DViewer] Se perdió el contexto WebGL mientras el visor estaba activo.', event);
    };
    gl.domElement.addEventListener('webglcontextlost', handleContextLost);
    return () => {
      // El renderer se desmonta al ir a Opciones/Revisar; no dejamos listeners
      // colgados que interpreten el cierre normal del canvas como un fallo.
      gl.domElement.removeEventListener('webglcontextlost', handleContextLost);
      if (previewWindow.__editorProductPreviewCanvas === gl.domElement) {
        delete previewWindow.__editorProductPreviewCanvas;
      }
    };
  }, [gl]);
  return null;
}

function ZoomableOrbitControls({ viewIndex = 0, viewCount = 1, angleOffset = 0, cameraOffset = 0, angleDirection = 1, lockRotation = false, allowZoom = false, modelScale = 1, onZoomChange, viewPose, debugProductId, debugViewName }: { viewIndex?: number; viewCount?: number; angleOffset?: number; cameraOffset?: number; angleDirection?: 1 | -1; lockRotation?: boolean; allowZoom?: boolean; modelScale?: number; onZoomChange?: (scale: number) => void; viewPose?: Draft3DViewPose; debugProductId?: string; debugViewName?: string }) {
  const { camera } = useThree();
  const controlsRef = useRef<any>(null);
  const baseDistance = 5;
  const minZoom = 0.5;
  const maxDistance = baseDistance / minZoom;

  useEffect(() => {
    const handleViewChanged = (event: Event) => {
      const index = Number((event as CustomEvent<{ viewIndex?: number }>).detail?.viewIndex);
      if (!Number.isFinite(index)) return;
      const controls = controlsRef.current;
      if (!controls) return;
      const direction = camera.position.clone().sub(controls.target);
      const spherical = new THREE.Spherical().setFromVector3(direction);
      const count = Math.max(1, Math.floor(viewCount));
      const normalizedIndex = Math.max(0, Math.min(count - 1, Math.floor(index)));
      spherical.theta = angleDirection * ((normalizedIndex + 0.5) * 2 * Math.PI / count) + angleOffset + cameraOffset;
      spherical.radius = maxDistance / Math.max(0.5, modelScale);
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
      camera.lookAt(controls.target);
      controls.update();
    };
    window.addEventListener('editor:view-changed', handleViewChanged);
    return () => window.removeEventListener('editor:view-changed', handleViewChanged);
  }, [angleDirection, angleOffset, camera, cameraOffset, maxDistance, modelScale, viewCount]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;
    const direction = camera.position.clone().sub(controls.target);
    const spherical = new THREE.Spherical().setFromVector3(direction);
    const count = Math.max(1, Math.floor(viewCount));
    const normalizedIndex = Math.max(0, Math.min(count - 1, Math.floor(viewIndex)));
      spherical.theta = (viewPose?.theta ?? (angleDirection * ((normalizedIndex + 0.5) * 2 * Math.PI / count) + angleOffset)) + cameraOffset;
      spherical.phi = viewPose?.phi ?? spherical.phi;
      spherical.radius = maxDistance / Math.max(0.5, modelScale);
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
    camera.lookAt(controls.target);
    controls.update();
    if (lockRotation && debugProductId) {
      console.log('[scene-3d-debug] camara:vista-aplicada', {
        productId: debugProductId,
        viewName: debugViewName,
        viewIndex: normalizedIndex,
        viewCount: count,
        angleOffset,
        angleDirection,
        theta: spherical.theta,
        cameraPosition: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      });
    }
  }, [angleDirection, angleOffset, camera, cameraOffset, debugProductId, debugViewName, maxDistance, modelScale, viewCount, viewIndex, viewPose]);

  const syncZoomFromOrbit = () => {
    const controls = controlsRef.current;
    if (!controls) return;
    const direction = camera.position.clone().sub(controls.target);
    const distance = direction.length();
    if (!lockRotation && distance > 0) {
      const spherical = new THREE.Spherical().setFromVector3(direction);
      window.dispatchEvent(new CustomEvent('editor:3d-pose-changed', {
        detail: {
          viewIndex,
          pose: {
            theta: spherical.theta,
            phi: spherical.phi,
            zoom: minZoom,
          } satisfies Draft3DViewPose,
        },
      }));
    }
  };

  return <OrbitControls
    ref={controlsRef}
    target={[0, 0, 0]}
    enablePan={false}
    enableRotate={!lockRotation}
    enableZoom={allowZoom}
    enableDamping={!lockRotation}
    dampingFactor={0.08}
    onEnd={() => {
      if (allowZoom && onZoomChange && controlsRef.current) {
        const distance = camera.position.distanceTo(controlsRef.current.target);
        if (distance > 0) {
          const rawScale = Math.max(0.5, Math.min(4, maxDistance / distance));
          // Guarda la escala real del zoom con precisión suficiente para que
          // la cámara no salte al encuadre anterior al soltar el control.
          onZoomChange(Number(rawScale.toFixed(3)));
        }
      }
      if (!lockRotation) window.dispatchEvent(new Event('editor:flush-draft'));
    }}
    // Estos límites corresponden directamente a las escalas persistidas:
    // distancia = maxDistance / escala. Si también se dividían por modelScale,
    // el zoom permitía alejarse de ese rango y luego la cámara encogía el modelo.
    minDistance={allowZoom ? maxDistance / 4 : maxDistance / Math.max(0.5, modelScale)}
    maxDistance={allowZoom ? maxDistance / 0.5 : maxDistance / Math.max(0.5, modelScale)}
    minPolarAngle={Math.PI / 3.2}
    maxPolarAngle={Math.PI / 1.7}
    onChange={syncZoomFromOrbit}
  />;
}

function renderFullTexture360(fabricCanvas: FabricCanvasLike, area: PrintAreaBounds | null, targetCanvas: HTMLCanvasElement, panoramic: boolean, objectsOverride?: any[], projectionArea?: PrintAreaBounds, totalViews = 0, surfaceBaseColor?: string, safeAreaOutlineColor = '#22c55e', transparentSurface = false, panoramaPrintRange?: { startPercent: number; endPercent: number }) {
  // Si falta el área publicada por el editor, recorta una faja panorámica
  // centrada en el espacio lógico cuadrado de Fabric. El buffer conserva la
  // resolución/aspecto de la plantilla de impresión.
  // StaticCanvas puede desmontarse mientras una actualización de textura
  // quedó encolada. En ese caso se espera el siguiente render con el canvas nuevo.
  let sourceCanvas: HTMLCanvasElement | undefined;
  try { sourceCanvas = fabricCanvas.getElement?.(); } catch { return; }
  if (!sourceCanvas || typeof sourceCanvas.width !== 'number' || typeof sourceCanvas.height !== 'number') return;
  const logicalWidth = Math.max(1, sourceCanvas.width || 800);
  const logicalHeight = Math.max(1, sourceCanvas.height || 800);
  const fallbackHeight = panoramic
    ? Math.min(logicalHeight, logicalWidth * DEFAULT_PRINT_TEXTURE_SIZE.height / DEFAULT_PRINT_TEXTURE_SIZE.width)
    : logicalHeight;
  const bounds = area ?? {
    left: 0,
    top: (logicalHeight - fallbackHeight) / 2,
    width: logicalWidth,
    height: fallbackHeight,
  };
  const target = targetCanvas;
  const context = targetCanvas.getContext('2d');
  if (!context) return;
  // El tamaño del canvas origen de CanvasTexture se mantiene fijo mientras
  // Three.js lo tiene enlazado a WebGL.
  const viewCount = Math.max(1, Math.floor(Number(totalViews) || Number(area?.viewCount) || 1));
  const viewIndex = Math.min(viewCount - 1, Math.max(0, Math.floor(Number(area?.viewIndex) || 0)));
  // Los segmentos siguen el orden de las vistas: Frente (0) ocupa la mitad
  // izquierda y Espalda (1) la mitad derecha. No invertir el índice: eso
  // desplaza el origen de una cara al límite UV de la otra.
  const segmentIndex = panoramic ? Math.min(viewCount - 1, Math.max(0, viewIndex)) : 0;
  const printStartPercent = Math.min(99, Math.max(0, Number(panoramaPrintRange?.startPercent) || 0));
  const printEndPercent = Math.min(100, Math.max(printStartPercent + 1, Number(panoramaPrintRange?.endPercent) || 100));
  const printableLeft = panoramic ? Math.round(target.width * printStartPercent / 100) : 0;
  const printableRight = panoramic ? Math.round(target.width * printEndPercent / 100) : target.width;
  // Usa límites enteros y contiguos para que dividir la textura entre un
  // número impar de píxeles no deje costuras transparentes entre segmentos.
  const sideLeft = panoramic ? Math.floor(target.width * segmentIndex / viewCount) : 0;
  const sideRight = panoramic ? Math.floor(target.width * (segmentIndex + 1) / viewCount) : target.width;
  const sideWidth = Math.max(1, sideRight - sideLeft);
  const canvasWidth = Math.max(1, Number(area?.canvasWidth) || logicalWidth);
  const canvasHeight = Math.max(1, Number(area?.canvasHeight) || logicalHeight);
  const autoSurfaceHeight = (bounds.height / canvasHeight) * 100;
  const autoSurfaceWidth = Math.min(
    100,
    autoSurfaceHeight
      * (bounds.width / Math.max(1, bounds.height))
      * (target.height / Math.max(1, sideWidth)),
  );
  const autoSurfaceCenterX = ((bounds.left + bounds.width / 2) / canvasWidth) * 100;
  const hasCustomSurface = area?.surface3DMode === 'custom' && Boolean(area.surface3D);
  const targetBounds = projectionArea ?? area;
  const hasCalibratedTarget = Boolean(projectionArea);
  const automaticSurface3D = panoramic
    ? {
      x: (bounds.left / canvasWidth) * 100,
      y: (bounds.top / canvasHeight) * 100,
      width: (bounds.width / canvasWidth) * 100,
      height: (bounds.height / canvasHeight) * 100,
    }
    : {
      x: Math.min(100 - autoSurfaceWidth, Math.max(0, autoSurfaceCenterX - autoSurfaceWidth / 2)),
      y: (bounds.top / canvasHeight) * 100,
      width: autoSurfaceWidth,
      height: autoSurfaceHeight,
    };
  const surface3D = hasCalibratedTarget && targetBounds
    ? {
      x: (Number(targetBounds.left ?? 0) / 100) * 100,
      y: (Number(targetBounds.top ?? 0) / 100) * 100,
      width: (Number(targetBounds.width) / 100) * 100,
      height: (Number(targetBounds.height) / 100) * 100,
    }
    : hasCustomSurface && area?.surface3D
    ? area.surface3D
    : automaticSurface3D;
  const surfaceX = Math.min(100, Math.max(0, Number(surface3D.x) || 0));
  const surfaceY = Math.min(100, Math.max(0, Number(surface3D.y) || 0));
  const surfaceWidth = Math.min(100 - surfaceX, Math.max(1, Number(surface3D.width) || 100));
  const surfaceHeight = Math.min(100 - surfaceY, Math.max(1, Number(surface3D.height) || 100));
  const panelLeft = sideLeft + (surfaceX / 100) * sideWidth;
  const panelTop = (surfaceY / 100) * target.height;
  const panelWidth = (surfaceWidth / 100) * sideWidth;
  const panelHeight = (surfaceHeight / 100) * target.height;
  // Las cajas panorámicas automáticas y los ajustes personalizados usan el
  // ancho/alto del panel activo en cada eje. Así, el porcentaje horizontal de
  // la vista 2D ocupa ese mismo porcentaje del arco UV asignado a esa cara.
  // Con un destino 3D calibrado, la altura define la escala global. Mantener
  // el mismo factor en ambos ejes evita deformar textos, círculos e imágenes;
  // cualquier excedente horizontal se recorta al contorno calibrado.
  const uniformScale = hasCalibratedTarget || panoramic
    ? panelHeight / Math.max(1, bounds.height)
    : Math.min(
      panelWidth / Math.max(1, bounds.width),
      panelHeight / Math.max(1, bounds.height),
    );
  const mapsAreaDirectly = !hasCalibratedTarget && panoramic;
  const scaleX = mapsAreaDirectly
    ? panelWidth / Math.max(1, bounds.width)
    : uniformScale;
  const scaleY = mapsAreaDirectly
    ? panelHeight / Math.max(1, bounds.height)
    : uniformScale;
  const safeLeft = mapsAreaDirectly
    ? panelLeft
    : panelLeft + (panelWidth - bounds.width * scaleX) / 2;
  const safeTop = mapsAreaDirectly
    ? panelTop
    : panelTop + (panelHeight - bounds.height * scaleY) / 2;
  const offsetX = safeLeft - bounds.left * scaleX;
  const offsetY = safeTop - bounds.top * scaleY;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = 'source-over';
  context.clearRect(sideLeft, 0, sideWidth, target.height);
  const canvasBackground = typeof fabricCanvas.backgroundColor === 'string'
    ? fabricCanvas.backgroundColor.trim()
    : '';
  const hasValidBackground = Boolean(canvasBackground)
    && (typeof CSS === 'undefined' || CSS.supports('color', canvasBackground));
  const hasVisibleBackground = hasValidBackground
    && !/^transparent$/i.test(canvasBackground)
    && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/i.test(canvasBackground)
    && !/^#[\da-f]{3}0(?:[\da-f]{3}0)?$/i.test(canvasBackground);
  // En camisas con UV secundarias, el mapa original conserva el color de la
  // tela y el diseño se dibuja transparente encima. Los demás modelos siguen
  // usando su textura opaca para evitar superficies negras.
  if (!transparentSurface) {
    context.fillStyle = hasVisibleBackground ? canvasBackground : surfaceBaseColor || '#ffffff';
    context.fillRect(sideLeft, 0, sideWidth, target.height);
  }

  // En el editor final, la zona 2D es el origen lógico del diseño y la zona
  // calibrada 3D es su destino. Se transforma el lienzo completo como una
  // unidad para conservar la colocación relativa y la forma de cada objeto.
  // El clip UV mantiene todo el arte dentro del contorno seguro, aunque un
  // objeto cruce ese límite mientras el usuario lo escala o lo mueve.
  if (projectionArea) {
    const targetLeft = Math.min(100, Math.max(0, Number(projectionArea.left) || 0));
    const targetTop = Math.min(100, Math.max(0, Number(projectionArea.top) || 0));
    const targetWidth = Math.min(100 - targetLeft, Math.max(0.01, Number(projectionArea.width) || 100));
    const targetHeight = Math.min(100 - targetTop, Math.max(0.01, Number(projectionArea.height) || 100));
    const destX = sideLeft + (sideWidth * targetLeft) / 100;
    const destY = (target.height * targetTop) / 100;
    const destW = (sideWidth * targetWidth) / 100;
    const destH = (target.height * targetHeight) / 100;
    const visibleObjects = (objectsOverride ?? fabricCanvas.getObjects()).filter((object) =>
      object && object.visible !== false && !object.isMockup && !object.isGuide && !object.isGuideLine && !object.isCropOverlay && !object.isDesignBackground,
    );
    if (safeAreaOutlineColor === '#ffffff') {
      const logKey = `${area?.viewId ?? area?.viewIndex ?? 'view'}:${visibleObjects.length}:${target.width}x${target.height}`;
      const now = Date.now();
      if (now - (catalogProjectionLogTimes.get(logKey) ?? 0) > 3000) {
        catalogProjectionLogTimes.set(logKey, now);
        console.info('[catalog-design-debug] Textura de catálogo proyectada.', JSON.stringify({
          viewId: area?.viewId,
          viewIndex: area?.viewIndex,
          sourceCanvas: { width: logicalWidth, height: logicalHeight },
          sourceArea: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height },
          destinationUv: projectionArea,
          visibleObjectCount: visibleObjects.length,
          visibleObjects: JSON.stringify(visibleObjects.slice(0, 30).map((object) => ({
            type: object.type,
            name: object.name ?? object.label ?? object.layerName,
            text: typeof object.text === 'string' ? object.text.slice(0, 80) : undefined,
            imageSource: typeof object.getSrc === 'function' && typeof object.getSrc() === 'string'
              ? (object.getSrc().startsWith('data:') ? `${object.getSrc().slice(0, object.getSrc().indexOf(';') + 1)} (${object.getSrc().length} chars)` : object.getSrc().slice(0, 160))
              : undefined,
            left: object.left,
            top: object.top,
            width: object.width,
            height: object.height,
          }))),
        }));
      }
    }
    const objectBounds = visibleObjects.reduce((combined, object) => {
      const objectBounds = typeof object.getBoundingRect === 'function'
        ? object.getBoundingRect(true)
        : { left: Number(object.left) || 0, top: Number(object.top) || 0, width: Number(object.width) || 0, height: Number(object.height) || 0 };
      const left = Number(objectBounds.left) || 0;
      const top = Number(objectBounds.top) || 0;
      const right = left + (Number(objectBounds.width) || 0);
      const bottom = top + (Number(objectBounds.height) || 0);
      return {
        left: Math.min(combined.left, left),
        top: Math.min(combined.top, top),
        right: Math.max(combined.right, right),
        bottom: Math.max(combined.bottom, bottom),
      };
    }, { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
    const objectWidth = Number.isFinite(objectBounds.left) ? objectBounds.right - objectBounds.left : 0;
    const objectHeight = Number.isFinite(objectBounds.top) ? objectBounds.bottom - objectBounds.top : 0;
    // Ajuste caja a caja: cada eje ocupa exactamente la dimensión calibrada.
    // El usuario controla estas proporciones desde el editor 3D del Admin.
    const scaleX = destW / Math.max(1, bounds.width);
    const scaleY = destH / Math.max(1, bounds.height);
    const offsetX = destX - bounds.left * scaleX;
    const offsetY = destY - bounds.top * scaleY;
    const diagnosticKey = `${area?.viewId ?? area?.viewIndex ?? 'view'}:${targetLeft}:${targetTop}:${targetWidth}:${targetHeight}:${bounds.left}:${bounds.top}:${bounds.width}:${bounds.height}`;
    const now = Date.now();
    if (now - (projectionDiagnosticTimes.get(diagnosticKey) ?? 0) > 1000) {
      projectionDiagnosticTimes.set(diagnosticKey, now);
      if (process.env.NODE_ENV !== 'production') {
        console.info('[Product3DViewer] Escala de proyección por vista.', {
          viewId: area?.viewId,
          viewName: area?.viewName,
          viewIndex: area?.viewIndex,
          sourceArea: {
            left: bounds.left,
            top: bounds.top,
            width: bounds.width,
            height: bounds.height,
            canvasWidth,
            canvasHeight,
          },
          targetUv: { left: targetLeft, top: targetTop, width: targetWidth, height: targetHeight },
          segment: { index: segmentIndex, left: sideLeft, width: sideWidth },
          designBounds: {
            left: objectBounds.left,
            top: objectBounds.top,
            width: objectWidth,
            height: objectHeight,
          },
          objectCount: visibleObjects.length,
          scale: { x: scaleX, y: scaleY },
        });
      }
    }

    context.save();
    if (panoramic) {
      context.beginPath();
      context.rect(sideLeft, 0, sideWidth, target.height);
      context.clip();
      // Intersecta cada cara con el arco físico imprimible. El resto conserva
      // el color base del producto y no recibe arte ni en panorama ni en 3D.
      context.beginPath();
      context.rect(Math.max(sideLeft, printableLeft), 0, Math.max(0, Math.min(sideRight, printableRight) - Math.max(sideLeft, printableLeft)), target.height);
      context.clip();
    }
    // Clip the complete 3D print texture to the calibrated safe area. Fabric's
    // per-object clipPaths are removed below because they use 2D canvas
    // coordinates; this texture-space clip preserves the boundary after the
    // full-canvas-to-UV transform, even when an image is dragged outside.
    const safePolygon = projectionArea.polygon;
    if (safePolygon && safePolygon.length >= 3) {
      context.beginPath();
      safePolygon.forEach((point, index) => {
        const x = sideLeft + (Number(point.x) / 100) * sideWidth;
        const y = (Number(point.y) / 100) * target.height;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.closePath();
    } else if (projectionArea.shape === 'ellipse') {
      context.beginPath();
      context.ellipse(destX + destW / 2, destY + destH / 2, destW / 2, destH / 2, 0, 0, Math.PI * 2);
    } else if (projectionArea.shape === 'rounded') {
      const radius = Math.min(50, Math.max(0, Number(projectionArea.radius) || 0)) / 100;
      const radiusX = Math.min(destW / 2, destW * radius);
      const radiusY = Math.min(destH / 2, destH * radius);
      context.beginPath();
      context.moveTo(destX + radiusX, destY);
      context.lineTo(destX + destW - radiusX, destY);
      context.quadraticCurveTo(destX + destW, destY, destX + destW, destY + radiusY);
      context.lineTo(destX + destW, destY + destH - radiusY);
      context.quadraticCurveTo(destX + destW, destY + destH, destX + destW - radiusX, destY + destH);
      context.lineTo(destX + radiusX, destY + destH);
      context.quadraticCurveTo(destX, destY + destH, destX, destY + destH - radiusY);
      context.lineTo(destX, destY + radiusY);
      context.quadraticCurveTo(destX, destY, destX + radiusX, destY);
      context.closePath();
    } else {
      context.beginPath();
      context.rect(destX, destY, destW, destH);
    }
    context.clip();
    paintDesignBackground(context, area?.designBackground, destX, destY, destW, destH);
    context.setTransform(scaleX, 0, 0, scaleY, offsetX, offsetY);
    visibleObjects.forEach((object) => {
      const clipPath = object.clipPath;
      try {
        // The outer clip uses the calibrated 3D safe area, so the original
        // Fabric clipPath in 2D canvas coordinates is not needed here.
        if (clipPath) object.clipPath = undefined;
        object.render(context);
      } finally {
        if (clipPath) object.clipPath = clipPath;
      }
    });
    context.restore();

    // The calibrated projection branch returns before the generic safe-area
    // guide below. Draw the outline here as well so the Admin calibration
    // preview shows the exact UV boundary being edited, even with no artwork.
    if (safeAreaOutlineColor !== 'transparent') {
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.strokeStyle = safeAreaOutlineColor;
      context.lineWidth = Math.max(2, target.height / 300);
      context.setLineDash([6, 6]);
      if (safeAreaOutlineColor === '#ffffff') {
        context.shadowColor = 'rgba(15, 23, 42, 0.95)';
        context.shadowBlur = 8;
      }
      context.beginPath();
      if (safePolygon && safePolygon.length >= 3) {
        safePolygon.forEach((point, index) => {
          const x = sideLeft + (Number(point.x) / 100) * sideWidth;
          const y = (Number(point.y) / 100) * target.height;
          if (index === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        });
        context.closePath();
      } else if (projectionArea.shape === 'ellipse') {
        context.ellipse(destX + destW / 2, destY + destH / 2, destW / 2, destH / 2, 0, 0, Math.PI * 2);
      } else if (projectionArea.shape === 'rounded') {
        const radius = Math.min(50, Math.max(0, Number(projectionArea.radius) || 0)) / 100;
        const radiusX = Math.min(destW / 2, destW * radius);
        const radiusY = Math.min(destH / 2, destH * radius);
        context.moveTo(destX + radiusX, destY);
        context.lineTo(destX + destW - radiusX, destY);
        context.quadraticCurveTo(destX + destW, destY, destX + destW, destY + radiusY);
        context.lineTo(destX + destW, destY + destH - radiusY);
        context.quadraticCurveTo(destX + destW, destY + destH, destX + destW - radiusX, destY + destH);
        context.lineTo(destX + radiusX, destY + destH);
        context.quadraticCurveTo(destX, destY + destH, destX, destY + destH - radiusY);
        context.lineTo(destX, destY + radiusY);
        context.quadraticCurveTo(destX, destY, destX + radiusX, destY);
        context.closePath();
      } else {
        context.rect(destX, destY, destW, destH);
      }
      context.stroke();
      context.restore();
    }

    return;
  }

  context.save();
  if (panoramic) {
    context.beginPath();
    context.rect(sideLeft, 0, sideWidth, target.height);
    context.clip();
    context.beginPath();
    context.rect(Math.max(sideLeft, printableLeft), 0, Math.max(0, Math.min(sideRight, printableRight) - Math.max(sideLeft, printableLeft)), target.height);
    context.clip();
  }
  // The fallback projection uses the print area's automatic surface as its
  // destination. Clip at that destination so oversized artwork cannot bleed
  // outside the safe region in the 3D texture.
  context.beginPath();
  context.rect(panelLeft, panelTop, panelWidth, panelHeight);
  context.clip();
  paintDesignBackground(context, area?.designBackground, panelLeft, panelTop, panelWidth, panelHeight);
  context.setTransform(scaleX, 0, 0, scaleY, offsetX, offsetY);
  try {
    (objectsOverride ?? fabricCanvas.getObjects()).forEach((object) => {
      if (!object || object.visible === false || object.isMockup || object.isGuide || object.isGuideLine || object.isCropOverlay || object.isDesignBackground) return;
      // Dibuja en un canvas auxiliar: no se toca el viewport ni se solicita un
      // render del canvas interactivo. Los clipPath de Fabric siguen activos.
      object.render(context);
    });
  } finally {
    context.restore();
  }

  // Guía visual de la zona segura proyectada sobre la malla 3D. El Admin la usa
  // para ver y calibrar dónde caerá el diseño; en el editor final marca el área
  // donde el cliente puede imprimir. Se dibuja un contorno punteado que respeta
  // la forma (rect / rounded / ellipse / polígono libre) de la zona.
  const safeWidth = hasCalibratedTarget ? panelWidth : bounds.width * scaleX;
  const safeHeight = hasCalibratedTarget ? panelHeight : bounds.height * scaleY;
  const pathLeft = hasCalibratedTarget ? panelLeft : safeLeft;
  const pathTop = hasCalibratedTarget ? panelTop : safeTop;
  const safePathArea = hasCalibratedTarget ? targetBounds : area;
  const traceSafeAreaPath = () => {
    context.beginPath();
    if (safePathArea?.polygon && safePathArea.polygon.length >= 3) {
      safePathArea.polygon.forEach((point, index) => {
        const x = hasCalibratedTarget
          ? panelLeft + ((point.x - Number(targetBounds?.left ?? 0)) / 100) * sideWidth
          : safeLeft + (point.x - bounds.left) * scaleX;
        const y = hasCalibratedTarget
          ? panelTop + ((point.y - Number(targetBounds?.top ?? 0)) / 100) * target.height
          : safeTop + (point.y - bounds.top) * scaleY;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.closePath();
    } else if (safePathArea?.shape === 'ellipse') {
      context.ellipse(pathLeft + safeWidth / 2, pathTop + safeHeight / 2, safeWidth / 2, safeHeight / 2, 0, 0, Math.PI * 2);
    } else if (safePathArea?.shape === 'rounded') {
      const radius = Math.min(50, Math.max(0, Number(safePathArea.radius) || 0)) / 100;
      const radiusX = Math.min(safeWidth / 2, safeWidth * radius);
      const radiusY = Math.min(safeHeight / 2, safeHeight * radius);
      context.moveTo(pathLeft + radiusX, pathTop);
      context.lineTo(pathLeft + safeWidth - radiusX, pathTop);
      context.quadraticCurveTo(pathLeft + safeWidth, pathTop, pathLeft + safeWidth, pathTop + radiusY);
      context.lineTo(pathLeft + safeWidth, pathTop + safeHeight - radiusY);
      context.quadraticCurveTo(pathLeft + safeWidth, pathTop + safeHeight, pathLeft + safeWidth - radiusX, pathTop + safeHeight);
      context.lineTo(pathLeft + radiusX, pathTop + safeHeight);
      context.quadraticCurveTo(pathLeft, pathTop + safeHeight, pathLeft, pathTop + safeHeight - radiusY);
      context.lineTo(pathLeft, pathTop + radiusY);
      context.quadraticCurveTo(pathLeft, pathTop, pathLeft + radiusX, pathTop);
      context.closePath();
    } else {
      context.rect(pathLeft, pathTop, safeWidth, safeHeight);
    }
  };
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.strokeStyle = safeAreaOutlineColor;
  context.lineWidth = Math.max(2, target.height / 300);
  context.setLineDash([6, 6]);
  if (safeAreaOutlineColor === '#ffffff') {
    context.shadowColor = 'rgba(15, 23, 42, 0.95)';
    context.shadowBlur = 8;
  }
  traceSafeAreaPath();
  context.stroke();
  context.restore();
}

/** Rotates the completed panorama so its print start aligns with the model. */
function rotatePanoramicTexture(canvas: HTMLCanvasElement, offsetPercent = 0) {
  const offset = ((Number(offsetPercent) % 100) + 100) % 100;
  if (offset < 0.01 || canvas.width < 2) return;
  const source = document.createElement('canvas');
  source.width = canvas.width;
  source.height = canvas.height;
  const sourceContext = source.getContext('2d');
  const targetContext = canvas.getContext('2d');
  if (!sourceContext || !targetContext) return;
  sourceContext.drawImage(canvas, 0, 0);
  const shift = Math.round(canvas.width * offset / 100) % canvas.width;
  if (!shift) return;
  targetContext.setTransform(1, 0, 0, 1, 0, 0);
  targetContext.clearRect(0, 0, canvas.width, canvas.height);
  targetContext.drawImage(source, 0, 0, canvas.width - shift, canvas.height, shift, 0, canvas.width - shift, canvas.height);
  targetContext.drawImage(source, canvas.width - shift, 0, shift, canvas.height, 0, 0, shift, canvas.height);
}

/**
 * Iguala únicamente los dos píxeles que tocan cada unión del panorama.
 * El filtrado lineal de la GPU puede revelar una línea cuando los bordes de dos
 * vistas tienen colores distintos. La corrección vive solo en la textura 3D;
 * no modifica el lienzo ni altera el resto de las vistas.
 */
function joinPanoramicViewSeams(source: HTMLCanvasElement, target: HTMLCanvasElement, viewCount: number, offsetPercent = 0, modelUrl = '') {
  const width = source.width;
  const height = source.height;
  if (viewCount < 2 || width < viewCount * 4 || height < 1) return;
  const sourceContext = source.getContext('2d');
  const targetContext = target.getContext('2d');
  if (!sourceContext || !targetContext) return;

  try {
    const offset = Math.round(width * ((((Number(offsetPercent) % 100) + 100) % 100) / 100));
    const boundaryDiagnostics: Array<{ boundaryIndex: number; x: number; meanRgbDelta: number; rowsOverThresholdPercent: number; meanAlphaDelta: number }> = [];
    for (let index = 0; index < viewCount; index += 1) {
      const boundary = (Math.floor((width * index) / viewCount) + offset) % width;
      const leftX = (boundary - 1 + width) % width;
      const rightX = boundary;
      const left = sourceContext.getImageData(leftX, 0, 1, height).data;
      const right = sourceContext.getImageData(rightX, 0, 1, height).data;
      const seam = targetContext.createImageData(2, height);
      let rgbDeltaTotal = 0;
      let alphaDeltaTotal = 0;
      let rowsOverThreshold = 0;

      for (let y = 0; y < height; y += 1) {
        const sourceIndex = y * 4;
        const leftIndex = y * 8;
        const rightIndex = leftIndex + 4;
        const leftAlpha = left[sourceIndex + 3] / 255;
        const rightAlpha = right[sourceIndex + 3] / 255;
        const rowRgbDelta = (
          Math.abs(left[sourceIndex] - right[sourceIndex])
          + Math.abs(left[sourceIndex + 1] - right[sourceIndex + 1])
          + Math.abs(left[sourceIndex + 2] - right[sourceIndex + 2])
        ) / 3;
        rgbDeltaTotal += rowRgbDelta;
        alphaDeltaTotal += Math.abs(left[sourceIndex + 3] - right[sourceIndex + 3]);
        if (rowRgbDelta >= 24 || Math.abs(left[sourceIndex + 3] - right[sourceIndex + 3]) >= 24) rowsOverThreshold += 1;
        const alpha = (leftAlpha + rightAlpha) / 2;
        for (let channel = 0; channel < 3; channel += 1) {
          const premultiplied = left[sourceIndex + channel] * leftAlpha
            + right[sourceIndex + channel] * rightAlpha;
          const color = leftAlpha + rightAlpha > 0
            ? Math.round(premultiplied / (leftAlpha + rightAlpha))
            : 0;
          seam.data[leftIndex + channel] = color;
          seam.data[rightIndex + channel] = color;
        }
        seam.data[leftIndex + 3] = Math.round(alpha * 255);
        seam.data[rightIndex + 3] = Math.round(alpha * 255);
      }

      boundaryDiagnostics.push({
        boundaryIndex: index,
        x: boundary,
        meanRgbDelta: Number((rgbDeltaTotal / height).toFixed(2)),
        rowsOverThresholdPercent: Number((rowsOverThreshold * 100 / height).toFixed(1)),
        meanAlphaDelta: Number((alphaDeltaTotal / height).toFixed(2)),
      });

      // Las dos columnas son contiguas salvo en el cierre circular U=1→0.
      if (boundary > 0) {
        targetContext.putImageData(seam, boundary - 1, 0);
      } else {
        targetContext.putImageData(seam, width - 1, 0, 0, 0, 1, height);
        targetContext.putImageData(seam, 0, 0, 1, 0, 1, height);
      }
    }

    const diagnosticKey = `${modelUrl}:${viewCount}:${offset}:${width}x${height}`;
    const now = Date.now();
    if (now - (panoramaSeamDiagnosticTimes.get(diagnosticKey) ?? 0) > 5000) {
      panoramaSeamDiagnosticTimes.set(diagnosticKey, now);
      if (panoramaSeamDiagnosticTimes.size > 100) panoramaSeamDiagnosticTimes.clear();
      const strongestBoundary = boundaryDiagnostics.reduce((strongest, current) =>
        current.meanRgbDelta > strongest.meanRgbDelta ? current : strongest,
      );
      console.log('[Product3DViewer] Diagnóstico de uniones panorámicas antes de corregirlas.', {
        modelUrl: modelUrl || '(sin ruta)',
        texture: { width, height },
        viewCount,
        offsetPercent,
        boundaries: boundaryDiagnostics,
        strongestBoundary,
        likelyCause: strongestBoundary.meanRgbDelta >= 8 || strongestBoundary.meanAlphaDelta >= 8
          ? 'Los bordes de las vistas tienen píxeles distintos; revisar el contenido o la zona segura en esa unión.'
          : 'Los bordes de la textura coinciden; revisar UV, orientación o filtrado de la malla.',
      });
    }
  } catch {
    // Si una imagen externa bloquea la lectura del canvas, se conserva el render normal.
  }
}

/** Marca en la malla los extremos UV que Admin configuró como imprimibles. */
function drawPanoramaRangeGuides(canvas: HTMLCanvasElement, range: { startPercent: number; endPercent: number }, offsetPercent = 0) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const start = Math.max(0, Math.min(100, Number(range.startPercent) || 0));
  const end = Math.max(start, Math.min(100, Number(range.endPercent) || 100));
  if (start <= 0 && end >= 100) return;
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.setLineDash([Math.max(5, canvas.height * 0.012), Math.max(4, canvas.height * 0.009)]);
  [start, end].forEach((percent) => {
    percent = (percent + offsetPercent) % 100;
    const x = canvas.width * percent / 100;
    context.lineWidth = Math.max(3, canvas.width * 0.002);
    context.strokeStyle = '#ffffff';
    context.shadowColor = '#6d28d9';
    context.shadowBlur = Math.max(8, canvas.height * 0.025);
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, canvas.height);
    context.stroke();
    context.shadowBlur = 0;
    context.lineWidth = Math.max(1.5, canvas.width * 0.001);
    context.strokeStyle = '#7c3aed';
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, canvas.height);
    context.stroke();
  });
  context.restore();
}

async function enlivenDesignObjects(serializedObjects: any[]) {
  if (!serializedObjects.length) return [];
  const fabricModule = await import('fabric');
  const fabric = (fabricModule as any).fabric ?? fabricModule;
  return new Promise<any[]>((resolve) => {
    fabric.util.enlivenObjects(serializedObjects, resolve);
  });
}

function FabricTextureSurface({ fabricCanvas, phoneCase, panoramic, panoramaPrintRange, panoramaPrintOffsetPercent = 0, printAspectRatio, modelUrl, meshSettings, partColors, componentColors, enabledMeshNames, adminArea, designViewSnapshots, totalViews, hideSafeAreaOverlay = false, showSafeAreaInPanorama = false, hideModelFallback = false, safeAreaGuideColor, transparentPrintSurface = false, panelUvPrint = false, printableSurfaceColor: configuredPrintableSurfaceColor, onUvAngleOffsetChange, onUvAlignmentReady }: { fabricCanvas: FabricCanvasLike; phoneCase: boolean; panoramic: boolean; panoramaPrintRange?: { startPercent: number; endPercent: number }; panoramaPrintOffsetPercent?: number; printAspectRatio: number; modelUrl: string; meshSettings: MeshSettings; partColors: ProductPartColors; componentColors: ComponentColors; enabledMeshNames: string[]; adminArea?: PrintAreaBounds; designViewSnapshots?: PrintViewSnapshot[]; totalViews: number; hideSafeAreaOverlay?: boolean; showSafeAreaInPanorama?: boolean; hideModelFallback?: boolean; safeAreaGuideColor?: string; transparentPrintSurface?: boolean; panelUvPrint?: boolean; printableSurfaceColor?: string; onUvAngleOffsetChange: (angle: number, direction: 1 | -1) => void; onUvAlignmentReady: () => void }) {
  const textureRef = useRef<THREE.CanvasTexture | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isUpdatingTexture = useRef(false);
  const queuedTextureRefresh = useRef<(() => void) | null>(null);
  const snapshotObjectsCache = useRef(new Map<string, { snapshot: PrintViewSnapshot; objects: Promise<any[]> }>());
  const designViewsRef = useRef<PrintViewSnapshot[]>([]);
  const [designViews, setDesignViews] = useState<PrintViewSnapshot[]>([]);
  const editorPrintArea = usePrintAreaBounds();
  const printArea = adminArea ?? editorPrintArea;
  const viewCount = Math.max(1, Math.floor(Number(totalViews) || Number(printArea?.viewCount) || 1));
  const detectedPrintableSurfaceColor = useMemo(() => {
    const enabledPrintableName = enabledMeshNames.find((name) => matchesMeshName(name, 'printable'));
    if (!enabledPrintableName) return undefined;
    const entry = Object.entries(componentColors).find(([meshName]) =>
      matchesMeshName(meshName, 'printable')
      && meshName.trim().toLocaleLowerCase() === enabledPrintableName.trim().toLocaleLowerCase(),
    );
    return entry?.[1];
  }, [componentColors, enabledMeshNames]);
  const printableSurfaceColor = configuredPrintableSurfaceColor ?? detectedPrintableSurfaceColor;
  const [surfaceAspectRatio, setSurfaceAspectRatio] = useState(printAspectRatio);
  useEffect(() => setSurfaceAspectRatio(printAspectRatio), [modelUrl, printAspectRatio]);
  const handleSurfaceAspectChange = useCallback((aspectRatio: number) => {
    if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return;
    setSurfaceAspectRatio((current) => Math.abs(current - aspectRatio) > 0.001 ? aspectRatio : current);
  }, []);
  useEffect(() => {
    if (adminArea) {
      const adminSnapshots = designViewSnapshots ?? [];
      designViewsRef.current = adminSnapshots;
      setDesignViews(adminSnapshots);
      return;
    }
    const initialViews = (window as Window & { __editor3DViews?: PrintViewSnapshot[] }).__editor3DViews ?? [];
    designViewsRef.current = initialViews;
    setDesignViews(initialViews);
    const handleViewsChanged = (event: Event) => {
      const next = (event as CustomEvent<{ views?: PrintViewSnapshot[] }>).detail?.views ?? [];
      designViewsRef.current = next;
      setDesignViews(next);
    };
    window.addEventListener('editor:3d-views-changed', handleViewsChanged);
    return () => window.removeEventListener('editor:3d-views-changed', handleViewsChanged);
  }, [adminArea, designViewSnapshots]);
  const printCanvas = useMemo(() => {
    const canvas = document.createElement('canvas');
    const textureAspectRatio = Number.isFinite(surfaceAspectRatio) && surfaceAspectRatio > 0
      ? surfaceAspectRatio
      : meshSettings.textureWidth / Math.max(1, meshSettings.textureHeight);
    canvas.width = Math.max(1, Math.round(meshSettings.textureWidth));
    canvas.height = panoramic
      ? Math.max(1, Math.round(meshSettings.textureHeight))
      : Math.max(1, Math.round(canvas.width / textureAspectRatio));


    const context = canvas.getContext('2d');
    if (context && !transparentPrintSurface) {
      context.fillStyle = '#f8fafc';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    return canvas;
  }, [fabricCanvas, meshSettings.textureHeight, meshSettings.textureWidth, panoramic, surfaceAspectRatio, transparentPrintSurface]);
  // Keep a clean, unblended copy so each texture refresh can feather the
  // panoramic view boundaries without progressively smearing them while the
  // user drags artwork or rotates the model.
  const unblendedPrintCanvas = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = printCanvas.width;
    canvas.height = printCanvas.height;
    const context = canvas.getContext('2d');
    if (context) context.drawImage(printCanvas, 0, 0);
    return canvas;
  }, [printCanvas]);
  const texture = useMemo(() => {
    const canvasTexture = new THREE.CanvasTexture(printCanvas);
    canvasTexture.colorSpace = THREE.SRGBColorSpace;
    canvasTexture.flipY = false;
    resetTextureUvTransform(canvasTexture, panoramic, viewCount);
    canvasTexture.anisotropy = 8;
    canvasTexture.needsUpdate = true;
    return canvasTexture;
  }, [fabricCanvas, panoramic, printCanvas, viewCount]);

  useEffect(() => {
    textureRef.current = texture;
    let effectActive = true;
    // Durante el gesto repinta sólo el segmento activo y como máximo cada
    // 32 ms. Los cambios estructurales repintan todos los segmentos.
    const updateTexture = (immediate = false, activeOnly = false) => {
      if (!effectActive) return;
      // Con un giro UV el segmento activo deja de coincidir con la franja
      // visible de la textura; repintar todo evita acumular giros parciales.
      const normalizedOffset = ((Number(panoramaPrintOffsetPercent) % 100) + 100) % 100;
      const renderOnlyActiveSnapshot = activeOnly && !(panoramic && normalizedOffset > 0.01);
      if (isUpdatingTexture.current) {
        queuedTextureRefresh.current = () => updateTexture(immediate, renderOnlyActiveSnapshot);
        return;
      }
      if (debounceRef.current) {
        if (!immediate) return;
        clearTimeout(debounceRef.current);
      }
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        if (!effectActive) return;
        isUpdatingTexture.current = true;
        const renderTexture = async () => {
          isUpdatingTexture.current = true;
          try {
            const textureContext = printCanvas.getContext('2d');
            const cleanContext = unblendedPrintCanvas.getContext('2d');
            if (!textureContext || !cleanContext) return;
            textureContext.setTransform(1, 0, 0, 1, 0, 0);
            textureContext.globalCompositeOperation = 'copy';
            textureContext.drawImage(unblendedPrintCanvas, 0, 0);
            textureContext.globalCompositeOperation = 'source-over';
            const snapshots = adminArea ? (designViewSnapshots ?? []) : designViewsRef.current;
            if (!snapshots.length) {
              const liveArea3D = printArea?.printArea3D;
              const liveProjection = liveArea3D ? {
                left: Number(liveArea3D.x ?? liveArea3D.left ?? 0),
                top: Number(liveArea3D.y ?? liveArea3D.top ?? 0),
                width: Number(liveArea3D.width),
                height: Number(liveArea3D.height),
                shape: liveArea3D.shape,
                radius: liveArea3D.radius,
                polygon: liveArea3D.nodes ?? liveArea3D.polygon,
              } : undefined;
              renderFullTexture360(fabricCanvas, printArea, printCanvas, panoramic, undefined, liveProjection, totalViews, printableSurfaceColor, (panoramic && !showSafeAreaInPanorama) || hideSafeAreaOverlay ? 'transparent' : safeAreaGuideColor ?? (adminArea ? '#ffffff' : '#22c55e'), transparentPrintSurface, panoramaPrintRange);
            } else {
              const context = printCanvas.getContext('2d');
              if (!context) return;
              if (!renderOnlyActiveSnapshot) {
                context.setTransform(1, 0, 0, 1, 0, 0);
                context.globalCompositeOperation = 'source-over';
                context.clearRect(0, 0, printCanvas.width, printCanvas.height);
                if (!transparentPrintSurface) {
                  context.fillStyle = printableSurfaceColor || partColors.body || '#ffffff';
                  context.fillRect(0, 0, printCanvas.width, printCanvas.height);
                }
              }

              const activeSnapshot = snapshots.find((snapshot) =>
                snapshot.viewId === printArea?.viewId
                || (Number.isFinite(Number(printArea?.viewIndex)) && snapshot.viewIndex === Number(printArea?.viewIndex)),
              );
              const snapshotsToRender = renderOnlyActiveSnapshot && activeSnapshot ? [activeSnapshot] : snapshots;
              for (const snapshot of snapshotsToRender) {
                let objects: any[];
                if (snapshot === activeSnapshot && !(window as any).__editorPanoramaMode) {
                  objects = fabricCanvas.getObjects();
                } else {
                  let cached = snapshotObjectsCache.current.get(snapshot.viewId);
                  if (!cached || cached.snapshot !== snapshot) {
                    const serializedObjects = snapshot.objects.map((object) => {
                      const copy = { ...object };
                      delete copy.clipPath;
                      return copy;
                    });
                    const previous = cached;
                    cached = {
                      snapshot,
                      objects: enlivenDesignObjects(serializedObjects).catch((error) => {
                        console.error('[Product3DViewer] No se pudo preparar el diseño de la vista:', snapshot.viewId, error);
                        return [];
                      }),
                    };
                    snapshotObjectsCache.current.set(snapshot.viewId, cached);
                    previous?.objects.then((oldObjects) => oldObjects.forEach((object) => object.dispose?.()));
                  }
                  objects = await cached.objects;
                }
                // activeSnapshot may be matched by viewIndex when older or
                // migrated view data has a missing/different viewId. Reuse
                // that same match here so the active face gets the live
                // print area and projection instead of the stale snapshot.
                const isActiveSnapshot = snapshot === activeSnapshot;
                const livePrintArea3D = isActiveSnapshot ? printArea?.printArea3D : undefined;
                const activeProjection = livePrintArea3D ? {
                  left: Number(livePrintArea3D.x ?? livePrintArea3D.left ?? 0),
                  top: Number(livePrintArea3D.y ?? livePrintArea3D.top ?? 0),
                  width: Number(livePrintArea3D.width),
                  height: Number(livePrintArea3D.height),
                  shape: livePrintArea3D.shape,
                  radius: livePrintArea3D.radius,
                  polygon: livePrintArea3D.nodes ?? livePrintArea3D.polygon,
                } : snapshot.projectionArea;
                renderFullTexture360(fabricCanvas, isActiveSnapshot ? printArea : snapshot.area, printCanvas, panoramic, objects, activeProjection, totalViews, printableSurfaceColor, (panoramic && !showSafeAreaInPanorama) || hideSafeAreaOverlay ? 'transparent' : safeAreaGuideColor ?? (adminArea ? '#ffffff' : '#22c55e'), transparentPrintSurface, panoramaPrintRange);
              }
            }
            if (panoramic) rotatePanoramicTexture(printCanvas, panoramaPrintOffsetPercent);
            cleanContext.setTransform(1, 0, 0, 1, 0, 0);
            cleanContext.globalCompositeOperation = 'copy';
            cleanContext.drawImage(printCanvas, 0, 0);
            cleanContext.globalCompositeOperation = 'source-over';
            if (panoramic) joinPanoramicViewSeams(unblendedPrintCanvas, printCanvas, viewCount, panoramaPrintOffsetPercent, modelUrl);
            if (panoramic && adminArea) drawPanoramaRangeGuides(printCanvas, panoramaPrintRange ?? { startPercent: 0, endPercent: 100 }, panoramaPrintOffsetPercent);
            if (textureRef.current) textureRef.current.needsUpdate = true;
          } catch (error) {
            console.error('[Product3DViewer] No se pudo actualizar la textura de impresión:', error);
          } finally {
            isUpdatingTexture.current = false;
            debounceRef.current = null;
            const refreshLatestTexture = queuedTextureRefresh.current;
            queuedTextureRefresh.current = null;
            refreshLatestTexture?.();
          }
        };
        void renderTexture();
      }, immediate ? 0 : 32);
    };
    const handleDesignBackgroundChanged = (event: Event) => {
      const changedViewId = (event as CustomEvent<{ viewId?: string }>).detail?.viewId;
      if (!changedViewId || changedViewId === printArea?.viewId) updateTexture(true, true);
    };
    // El color físico de la malla se comunica por un evento separado del
    // canvas. En modo panorámico/sin límites la zona 2D se actualiza sin
    // generar eventos Fabric de objeto; repintamos entonces todas las caras
    // para hornear el nuevo color base también en la textura del modelo 3D.
    const handleComponentColorChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ meshName?: string }>).detail;
      if (!detail?.meshName) return;
      updateTexture(true);
    };
    const throttledFabricEvents = ['object:moving', 'object:scaling', 'object:rotating'];
    const immediateFabricEvents = ['object:modified', 'object:added', 'object:removed', 'path:created'];
    const handleThrottledFabricEvent = () => updateTexture(false, true);
    const handleImmediateFabricEvent = () => updateTexture(true, true);
    throttledFabricEvents.forEach((eventName) => fabricCanvas.on(eventName, handleThrottledFabricEvent));
    immediateFabricEvents.forEach((eventName) => fabricCanvas.on(eventName, handleImmediateFabricEvent));
    window.addEventListener('editor:design-background-changed', handleDesignBackgroundChanged);
    window.addEventListener('editor:component-color-change', handleComponentColorChanged);
    updateTexture(true);
    return () => {
      effectActive = false;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      throttledFabricEvents.forEach((eventName) => fabricCanvas.off(eventName, handleThrottledFabricEvent));
      immediateFabricEvents.forEach((eventName) => fabricCanvas.off(eventName, handleImmediateFabricEvent));
      window.removeEventListener('editor:design-background-changed', handleDesignBackgroundChanged);
      window.removeEventListener('editor:component-color-change', handleComponentColorChanged);
      textureRef.current = null;
    };
  }, [adminArea, designViewSnapshots, designViews, fabricCanvas, panoramic, panoramaPrintRange, panoramaPrintOffsetPercent, transparentPrintSurface, partColors.body, printArea, printCanvas, printableSurfaceColor, texture, unblendedPrintCanvas, viewCount]);

  useEffect(() => () => {
    snapshotObjectsCache.current.forEach(({ objects }) => {
      objects.then((resolved) => resolved.forEach((object) => object.dispose?.()));
    });
    snapshotObjectsCache.current.clear();
  }, []);

  useEffect(() => () => texture.dispose(), [texture]);

  const fallback = hideModelFallback ? null : phoneCase
    ? <PhoneCase texture={texture} bodyColor={partColors.body} />
    : <Drinkware texture={texture} partColors={partColors} />;
  if (modelUrl) return <ModelLoadBoundary key={modelUrl} fallback={fallback} onFailure={onUvAlignmentReady}>
    <Suspense fallback={fallback}><GLBModel url={modelUrl} texture={texture} panoramic={panoramic} preserveBaseTexture={transparentPrintSurface} panelUvPrint={panelUvPrint} viewCount={viewCount} onSurfaceAspectChange={handleSurfaceAspectChange} onUvAngleOffsetChange={onUvAngleOffsetChange} onUvAlignmentReady={onUvAlignmentReady} partColors={partColors} componentColors={componentColors} enabledMeshNames={enabledMeshNames} /></Suspense>
  </ModelLoadBoundary>;
  if (phoneCase) return fallback;
  return <Drinkware texture={texture} partColors={partColors} />;
}

function Drinkware({ texture, partColors }: { texture: THREE.CanvasTexture; partColors: ProductPartColors }) {
  const { gl } = useThree();
  useEffect(() => { texture.anisotropy = gl.capabilities.getMaxAnisotropy(); }, [gl, texture]);
  return <group position={[0, -0.05, 0]}>
    <mesh name="mesh_body" castShadow receiveShadow>
      <cylinderGeometry args={[0.86, 0.78, 2.55, 72, 1, true]} />
      <meshPhysicalMaterial color={partColors.body} roughness={0.24} metalness={0.03} clearcoat={0.8} clearcoatRoughness={0.18} />
    </mesh>
    <mesh name="mesh_printable" castShadow>
      <cylinderGeometry args={[0.868, 0.788, 2.55, 72, 1, true]} />
      <meshPhysicalMaterial map={texture} transparent depthWrite={false} roughness={0.3} clearcoat={0.45} side={THREE.DoubleSide} />
    </mesh>
    <mesh name="mesh_ring" position={[0, 1.21, 0]} castShadow>
      <torusGeometry args={[0.82, 0.045, 12, 72]} />
      <meshStandardMaterial color={partColors.ring.enabled ? partColors.ring.color : '#e2e8f0'} metalness={0.18} roughness={0.24} />
    </mesh>
    <mesh name="mesh_interior" position={[0, 1.225, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <circleGeometry args={[0.765, 72]} />
      <meshStandardMaterial color={partColors.interior.enabled ? partColors.interior.color : '#f1f5f9'} side={THREE.DoubleSide} />
    </mesh>
    <mesh position={[0, -1.32, 0]} castShadow>
      <cylinderGeometry args={[0.72, 0.76, 0.1, 72]} />
      <meshStandardMaterial color="#e2e8f0" metalness={0.12} roughness={0.3} />
    </mesh>
    <mesh name="mesh_handle" position={[0.9, 0, 0]} rotation={[0, Math.PI / 2, 0]} castShadow receiveShadow>
      <torusGeometry args={[0.58, 0.105, 20, 48, Math.PI]} />
      <meshPhysicalMaterial color={partColors.handle.enabled ? partColors.handle.color : '#f8fafc'} roughness={0.24} clearcoat={0.75} />
    </mesh>
  </group>;
}

function PhoneCase({ texture, bodyColor }: { texture: THREE.CanvasTexture; bodyColor: string }) {
  return <group>
    <mesh castShadow receiveShadow>
      <boxGeometry args={[1.72, 3.25, 0.18, 4, 4, 1]} />
      <meshPhysicalMaterial color={bodyColor || '#202938'} roughness={0.28} metalness={0.12} clearcoat={0.7} />
    </mesh>
    <mesh position={[0, 0, 0.096]} castShadow>
      <planeGeometry args={[1.58, 3.05]} />
      <meshPhysicalMaterial map={texture} roughness={0.32} clearcoat={0.5} />
    </mesh>
    <mesh position={[0, 0, -0.096]} rotation={[0, Math.PI, 0]}>
      <planeGeometry args={[1.58, 3.05]} />
      <meshPhysicalMaterial map={texture} roughness={0.32} clearcoat={0.5} />
    </mesh>
  </group>;
}

function resetTextureUvTransform(texture: THREE.CanvasTexture, panoramic: boolean, totalViews: number, repeatDirection: 1 | -1 = -1) {
  const image = texture.image as { width?: number; height?: number };
  const canvasWidth = image.width || DEFAULT_PRINT_TEXTURE_SIZE.width;
  const canvasHeight = image.height || DEFAULT_PRINT_TEXTURE_SIZE.height;
  const canvasAspect = canvasWidth / (canvasHeight || 1);
  const cylinderCircumference = 2 * Math.PI * 0.86;
  const cylinderHeight = 2.55;
  const cylinderAspect = cylinderCircumference / cylinderHeight;
  // En una textura desplegada 360°, U=0..1 ya representa toda la
  // circunferencia; cada cara ocupa media imagen. No hay que comprimirla otra vez.
  const repeatX = panoramic ? 1 : Math.min(1, cylinderAspect / canvasAspect);

  // La malla cilíndrica del GLB cruza U=1→0 en su costura. Los UV se
  // desenvuelven por triángulo más abajo, por lo que RepeatWrapping mantiene
  // continuo ese borde; ClampToEdge estiraba una franja del mapa en la costura.
  texture.wrapS = panoramic ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  // La orientación U depende del desenvolvimiento de cada GLB. La detectamos
  // en la malla imprimible y sólo invertimos los modelos cuyas UV lo requieren.
  texture.center.set(0.5, 0.5);
  texture.repeat.set(Math.sign(repeatDirection || -1) * Math.abs(repeatX), 1.0);
  // El panorama se dibuja de U=0 a U=1. Mantener el offset en cero evita
  // desplazar globalmente la costura; la cámara se alinea con cada segmento.
  texture.offset.set(0, 0);
  texture.rotation = 0;
  texture.matrixAutoUpdate = true;
  texture.needsUpdate = true;


}

function panoramicUvRange(mesh: THREE.Mesh) {
  const uv = mesh.geometry.getAttribute('uv');
  if (!uv?.count) return null;
  let minU = Infinity;
  let maxU = -Infinity;
  for (let index = 0; index < uv.count; index += 1) {
    minU = Math.min(minU, uv.getX(index));
    maxU = Math.max(maxU, uv.getX(index));
  }
  const span = maxU - minU;
  // UVs above 1 are intentional for a continuous cylindrical seam when the
  // texture uses RepeatWrapping. Do not normalize that unwrapped map to 0..1;
  // doing so changes its angular scale and shrinks the first panorama panel.
  const hasUnwrappedRepeatSeam = minU >= -0.001 && maxU > 1.001;
  return {
    uv,
    minU,
    maxU,
    span,
    hasOpenSeam: !hasUnwrappedRepeatSeam && minU > 0.001 && maxU >= 0.999 && span > 0.9,
  };
}

/**
 * Detecta si U crece o decrece al avanzar alrededor de la superficie. Así el
 * lienzo conserva el mismo sentido legible aunque cada GLB tenga UV distintas.
 */
function getMeshUvRepeatDirection(mesh: THREE.Mesh, uvAttributeName = 'uv'): 1 | -1 {
  const positions = mesh.geometry.getAttribute('position');
  const uv = mesh.geometry.getAttribute(uvAttributeName);
  if (!positions?.count || !uv || positions.count !== uv.count) return -1;
  mesh.updateWorldMatrix(true, false);
  const bounds = new THREE.Box3().setFromObject(mesh);
  const center = bounds.getCenter(new THREE.Vector3());
  const world = new THREE.Vector3();
  const angles = new Float32Array(positions.count);
  for (let index = 0; index < positions.count; index += 1) {
    world.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld);
    angles[index] = Math.atan2(world.x - center.x, world.z - center.z);
  }

  const index = mesh.geometry.index;
  const triangleCount = index ? index.count / 3 : Math.floor(positions.count / 3);
  let covariance = 0;
  let weight = 0;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const vertices = [0, 1, 2].map((corner) => {
      const offset = triangle * 3 + corner;
      return index ? index.getX(offset) : offset;
    });
    for (let edge = 0; edge < 3; edge += 1) {
      const a = vertices[edge];
      const b = vertices[(edge + 1) % 3];
      let deltaAngle = angles[b] - angles[a];
      while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
      while (deltaAngle < -Math.PI) deltaAngle += Math.PI * 2;
      let deltaU = uv.getX(b) - uv.getX(a);
      while (deltaU > 0.5) deltaU -= 1;
      while (deltaU < -0.5) deltaU += 1;
      const edgeWeight = Math.abs(deltaAngle);
      if (edgeWeight < 1e-6 || Math.abs(deltaU) < 1e-7) continue;
      covariance += deltaAngle * deltaU;
      weight += edgeWeight * Math.abs(deltaU);
    }
  }
  if (weight < 1e-8 || Math.abs(covariance) < weight * 0.01) return -1;
  // Same-sign changes mean UV increases with angle; otherwise texture U must
  // be mirrored so artwork reads in the same direction on every model.
  return covariance > 0 ? 1 : -1;
}

function normalizePanoramicUvSeam(mesh: THREE.Mesh) {
  const sourceGeometry = mesh.geometry;
  const geometry = sourceGeometry.index ? sourceGeometry.toNonIndexed() : sourceGeometry.clone();
  const uv = geometry.getAttribute('uv') as THREE.BufferAttribute | undefined;
  if (!uv) {
    geometry.dispose();
    return;
  }

  // Algunos triángulos tienen vértices cerca de U=1 y otros cerca de U=0.
  // Interpolarlos tal cual atraviesa casi toda la textura y produce una copia
  // diminuta del diseño en el cierre entre la primera y última vista. Desplazar
  // los UV bajos una vuelta conserva la continuidad; RepeatWrapping los vuelve
  // a mapear al borde 0 de la textura.
  for (let start = 0; start + 2 < uv.count; start += 3) {
    const values = [uv.getX(start), uv.getX(start + 1), uv.getX(start + 2)];
    const minU = Math.min(...values);
    const maxU = Math.max(...values);
    if (maxU - minU <= 0.5 || minU >= 0.5 || maxU <= 0.5) continue;
    for (let vertex = 0; vertex < 3; vertex += 1) {
      if (values[vertex] < 0.5) uv.setX(start + vertex, values[vertex] + 1);
    }
  }
  uv.needsUpdate = true;
  mesh.geometry = geometry;
}

function getMeshUvAngleOffset(mesh: THREE.Mesh) {
  const positions = mesh.geometry.getAttribute('position');
  const range = panoramicUvRange(mesh);
  if (!positions?.count || !range || positions.count !== range.uv.count) return null;
  mesh.updateWorldMatrix(true, false);
  const bounds = new THREE.Box3().setFromObject(mesh);
  const center = bounds.getCenter(new THREE.Vector3());
  let forwardCos = 0;
  let forwardSin = 0;
  let reverseCos = 0;
  let reverseSin = 0;
  let samples = 0;
  const worldPosition = new THREE.Vector3();
  const repeatDirection = getMeshUvRepeatDirection(mesh);
  for (let index = 0; index < positions.count; index += 1) {
    worldPosition.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld);
    const dx = worldPosition.x - center.x;
    const dz = worldPosition.z - center.z;
    if (dx * dx + dz * dz < 1e-8) continue;
    const rawU = range.hasOpenSeam ? (range.uv.getX(index) - range.minU) / range.span : range.uv.getX(index);
    const textureU = repeatDirection > 0 ? rawU : 1 - rawU;
    const theta = Math.atan2(dx, dz);
    const forwardPhase = theta - 2 * Math.PI * textureU;
    const reversePhase = theta + 2 * Math.PI * textureU;
    forwardCos += Math.cos(forwardPhase);
    forwardSin += Math.sin(forwardPhase);
    reverseCos += Math.cos(reversePhase);
    reverseSin += Math.sin(reversePhase);
    samples += 1;
  }
  if (!samples) return null;
  const forwardStrength = Math.hypot(forwardCos, forwardSin) / samples;
  const reverseStrength = Math.hypot(reverseCos, reverseSin) / samples;
  const useForward = forwardStrength >= reverseStrength;
  const phaseCos = useForward ? forwardCos : reverseCos;
  const phaseSin = useForward ? forwardSin : reverseSin;
  return {
    angle: Math.atan2(phaseSin, phaseCos),
    direction: useForward ? 1 as const : -1 as const,
    confidence: Math.max(forwardStrength, reverseStrength),
  };
}

function GLBModel({ url, texture, panoramic, preserveBaseTexture = false, panelUvPrint = false, viewCount, onSurfaceAspectChange, onUvAngleOffsetChange, onUvAlignmentReady, partColors, componentColors, enabledMeshNames }: { url: string; texture: THREE.CanvasTexture; panoramic: boolean; preserveBaseTexture?: boolean; panelUvPrint?: boolean; viewCount: number; onSurfaceAspectChange: (aspectRatio: number) => void; onUvAngleOffsetChange: (angle: number, direction: 1 | -1) => void; onUvAlignmentReady: () => void; partColors: ProductPartColors; componentColors: ComponentColors; enabledMeshNames: string[] }) {
  const gltf = useGLTF(url);
  useEffect(() => {
    const meshes: Array<Record<string, unknown>> = [];
    const meshObjects: THREE.Mesh[] = [];
    gltf.scene.traverse((child) => {
      if (!(child as THREE.Mesh).isMesh) return;
      const mesh = child as THREE.Mesh;
      meshObjects.push(mesh);
      mesh.geometry.computeBoundingBox();
      const size = mesh.geometry.boundingBox?.getSize(new THREE.Vector3());
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const uv = mesh.geometry.getAttribute('uv');
      let uvRange = 'sin UV';
      if (uv?.count) {
        let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
        for (let index = 0; index < uv.count; index += 1) {
          minU = Math.min(minU, uv.getX(index)); minV = Math.min(minV, uv.getY(index));
          maxU = Math.max(maxU, uv.getX(index)); maxV = Math.max(maxV, uv.getY(index));
        }
        uvRange = `U ${minU.toFixed(3)}–${maxU.toFixed(3)}, V ${minV.toFixed(3)}–${maxV.toFixed(3)}`;
      }
      meshes.push({
        mesh: mesh.name || '(sin nombre)',
        vertices: mesh.geometry.getAttribute('position')?.count ?? 0,
        uvCoordinates: mesh.geometry.getAttribute('uv')?.count ?? 0,
        uvRange,
        dimensions: size ? `${size.x.toFixed(3)} × ${size.y.toFixed(3)} × ${size.z.toFixed(3)}` : 'sin geometría',
        materials: materials.map((material) => material.name || material.type).join(', '),
        materialMaps: materials.map((material) => Boolean((material as THREE.MeshStandardMaterial).map)),
        materialGroups: mesh.geometry.groups.length,
      });
    });
    const findMesh = (name: string) => meshObjects.find((mesh) => matchesMeshName(mesh.name, name));
    const printableMesh = findMesh('printable');
    const decalMesh = findMesh('decal');
    const namedPrintMesh = findMesh('print');
    const bodyMesh = findMesh('body');
    const geometryMesh = findMesh('geometry_0');
    const mostDetailedMesh = meshObjects.reduce<THREE.Mesh | null>((best, mesh) => {
      const vertexCount = mesh.geometry.getAttribute('position')?.count ?? 0;
      const bestVertexCount = best?.geometry.getAttribute('position')?.count ?? -1;
      return vertexCount > bestVertexCount ? mesh : best;
    }, null);
    // `print` is the explicit printable shell in taza1.glb. Its coincident
    // `decal` surface sits behind it, so assigning the canvas to `decal`
    // leaves the design occluded by the untextured `print` shell.
    const printMesh = printableMesh ?? namedPrintMesh ?? decalMesh ?? bodyMesh ?? geometryMesh ?? mostDetailedMesh ?? meshObjects[0] ?? null;
    const usesSecondaryPrintUv = Boolean(panelUvPrint && printMesh?.geometry.getAttribute('uv1'));
    if (panoramic && printMesh && !usesSecondaryPrintUv && !preserveBaseTexture) {
      const alignment = getMeshUvAngleOffset(printMesh);
      if (alignment) {
        onUvAngleOffsetChange(alignment.angle, alignment.direction);
      }
    }
    const size = printMesh?.geometry.boundingBox?.getSize(new THREE.Vector3());
    if (size && size.x > 0 && size.y > 0 && size.z >= 0) {
      const diameter = (size.x + size.z) / 2;
      const aspectRatio = panoramic
        ? (Math.PI * diameter) / size.y
        : size.x / size.y;
      onSurfaceAspectChange(aspectRatio);
    }
    // Fija primero la orientación derivada de los UV y notifica cuando la
    // cámara dejó de estar en su posición provisional.
    onUvAlignmentReady();
    if (!meshes.length) console.error(`[Product3DViewer] El GLB no contiene mallas: ${url}`);
  }, [gltf.scene, onSurfaceAspectChange, onUvAngleOffsetChange, onUvAlignmentReady, panoramic, panelUvPrint, preserveBaseTexture, url, viewCount]);
  const scene = useMemo(() => {
    // La escala se calcula sobre el GLB original, antes de agregar overlays o
    // aplicar materiales. Cambiar un color nunca debe cambiar los límites ni
    // la normalización del modelo.
    const sourceBounds = new THREE.Box3().setFromObject(gltf.scene);
    const clonedScene = gltf.scene.clone(true);
    const meshes: THREE.Mesh[] = [];
    clonedScene.traverse((object) => { if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh); });
    const normalizedMeshName = (name: string) => name.trim().toLocaleLowerCase();
    const findExactMesh = (name: string) => meshes.find((mesh) => matchesMeshName(mesh.name, name));
    const printableMesh = findExactMesh('printable');
    const decalMesh = findExactMesh('decal');
    const namedPrintMesh = findExactMesh('print');
    const bodyMesh = findExactMesh('body');
    const geometryMesh = findExactMesh('geometry_0');
    const mostDetailedMesh = meshes.reduce<THREE.Mesh | null>((best, mesh) => {
      const vertexCount = mesh.geometry.getAttribute('position')?.count ?? 0;
      const bestVertexCount = best?.geometry.getAttribute('position')?.count ?? -1;
      return vertexCount > bestVertexCount ? mesh : best;
    }, null);
    // Prefer an explicitly named print surface over `decal`: some GLBs
    // contain both at the same location and the print shell can occlude decal.
    const printMesh = printableMesh ?? namedPrintMesh ?? decalMesh ?? bodyMesh ?? geometryMesh ?? mostDetailedMesh ?? meshes[0] ?? null;
    // A few segmented drinkware GLBs export `decal` and `print` as two
    // coincident shells. Keeping both visible causes depth fighting (white
    // bands while orbiting or while the canvas texture is being refreshed).
    // When their world bounds match, keep the explicitly selected print shell
    // and hide only the duplicate decal shell in this cloned viewer scene.
    if (namedPrintMesh && decalMesh && namedPrintMesh !== decalMesh) {
      clonedScene.updateWorldMatrix(true, true);
      const printBounds = new THREE.Box3().setFromObject(namedPrintMesh);
      const decalBounds = new THREE.Box3().setFromObject(decalMesh);
      const printSize = printBounds.getSize(new THREE.Vector3());
      const decalSize = decalBounds.getSize(new THREE.Vector3());
      const printCenter = printBounds.getCenter(new THREE.Vector3());
      const decalCenter = decalBounds.getCenter(new THREE.Vector3());
      const scale = Math.max(printSize.length(), 1e-6);
      const sameBounds = printCenter.distanceTo(decalCenter) <= scale * 0.01
        && Math.abs(printSize.x - decalSize.x) <= Math.max(printSize.x, 1e-6) * 0.01
        && Math.abs(printSize.y - decalSize.y) <= Math.max(printSize.y, 1e-6) * 0.01
        && Math.abs(printSize.z - decalSize.z) <= Math.max(printSize.z, 1e-6) * 0.01;
      if (sameBounds) {
        decalMesh.visible = false;
        console.info('[Product3DViewer] Se ocultó la superficie decal duplicada para evitar franjas por z-fighting.', {
          url,
          printMesh: namedPrintMesh.name,
          hiddenMesh: decalMesh.name,
        });
      }
    }
    const normalizeMeshName = (name: string) => name.trim().toLocaleLowerCase();
    const enabledCustomColors = Object.entries(componentColors).filter(([meshName]) => enabledMeshNames.some((enabledName) => normalizeMeshName(enabledName) === normalizeMeshName(meshName)));
    const matchedMeshNames = new Set<string>();
    meshes.forEach((mesh) => {
      const match = enabledCustomColors.find(([meshName]) => normalizeMeshName(meshName) === normalizeMeshName(mesh.name));
      if (match) matchedMeshNames.add(match[0]);
    });
    enabledCustomColors.forEach(([meshName]) => {
      if (!matchedMeshNames.has(meshName)) console.warn(`[Product3DViewer] No existe una malla llamada "${meshName}" en este GLB; revisa el nombre configurado en Admin.`, { url });
    });
    const selectionStrategy = printableMesh ? 'nombre exacto printable'
      : namedPrintMesh ? 'nombre exacto print'
      : decalMesh ? 'nombre exacto decal'
      : bodyMesh ? 'nombre exacto body'
        : geometryMesh ? 'nombre exacto geometry_0'
          : mostDetailedMesh ? 'malla con más vértices' : meshes[0] ? 'primera malla disponible' : 'sin mallas';
    const selectionDetails = {
      estrategia: selectionStrategy,
      url,
      vertexCount: printMesh?.geometry.getAttribute('position')?.count ?? 0,
      materiales: printMesh ? (Array.isArray(printMesh.material) ? printMesh.material : [printMesh.material]).map((material) => material.name || material.type) : [],
      grupos: printMesh?.geometry.groups.length ?? 0,
    };
    console.info('[catalog-design-debug] Malla del modelo elegida para imprimir.', {
      url,
      selectedMesh: printMesh?.name,
      strategy: selectionStrategy,
      selectedMaterialMaps: printMesh ? (Array.isArray(printMesh.material) ? printMesh.material : [printMesh.material]).map((material) => Boolean((material as THREE.MeshStandardMaterial).map)) : [],
      meshes,
    });
    if (printMesh && !printableMesh && !decalMesh && !namedPrintMesh && !bodyMesh && !geometryMesh) {
      console.warn('[Product3DViewer] No se encontró una malla llamada printable, decal, print, body o geometry_0; se usará la malla con más vértices.', printMesh.name, selectionDetails);
    } else {
    }
    const usesSecondaryPrintUv = Boolean(panelUvPrint && printMesh?.geometry.getAttribute('uv1'));
    const uvRepeatDirection = panoramic && printMesh
      ? getMeshUvRepeatDirection(printMesh, usesSecondaryPrintUv ? 'uv1' : 'uv')
      : -1;
    if (panoramic && printMesh && !usesSecondaryPrintUv && !preserveBaseTexture) normalizePanoramicUvSeam(printMesh);
    if (printMesh) {
      const uv = printMesh.geometry.getAttribute(usesSecondaryPrintUv ? 'uv1' : 'uv') as THREE.BufferAttribute | undefined;
      if (uv?.count) {
        let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
        for (let index = 0; index < uv.count; index += 1) {
          const u = uv.getX(index), v = uv.getY(index);
          minU = Math.min(minU, u);
          minV = Math.min(minV, v);
          maxU = Math.max(maxU, u);
          maxV = Math.max(maxV, v);
        }


        resetTextureUvTransform(texture, panoramic, viewCount, uvRepeatDirection);
      } else {
        console.error(`[Product3DViewer] La malla "${printMesh.name}" no tiene UV; no se puede proyectar el diseño.`, { url });
      }
    } else {
      console.error('[Product3DViewer] No se encontró una malla para aplicar la textura.', { url });
    }
    meshes.forEach((mesh) => {
      const name = mesh.name.toLowerCase().replace(/[\s-]+/g, '_');
      const namedPart = name.includes('interior') ? 'interior'
        : name.includes('ring') || name.includes('anillo') ? 'ring'
          : name.includes('handle') || name.includes('asa') ? 'handle'
            : name.includes('body') || name.includes('cuerpo') ? 'body' : null;
      const isPrintMesh = mesh === printMesh;
      const usesSecondaryUvOverlay = isPrintMesh && preserveBaseTexture;
      const isColorablePart = namedPart === 'ring' || namedPart === 'interior' || namedPart === 'handle' || namedPart === 'body';
      const customColorEntry = enabledCustomColors.find(([meshName]) => normalizeMeshName(meshName) === normalizeMeshName(mesh.name));
      if (!isPrintMesh && !isColorablePart && !customColorEntry) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const nextMaterials = materials.map((original) => {
        const material = original.clone();
        if (isPrintMesh && !usesSecondaryUvOverlay && 'map' in material) {
          // El color de la variante ya está horneado en el fondo del canvas.
          // Mantén el blanco del material para no teñir el arte y conserva
          // roughness/metalness originales para respetar el acabado del GLB.
          material.map = texture;
          texture.needsUpdate = true;
          // Algunos GLB de prueba exportan la única malla con opacidad cero,
          // alphaTest o caras orientadas al lado opuesto. La superficie debe
          // seguir visible mientras usamos el canvas como mapa de impresión.
          if ('transparent' in material) material.transparent = false;
          if ('opacity' in material) material.opacity = 1;
          if ('alphaTest' in material) material.alphaTest = 0;
          if ('side' in material) material.side = THREE.DoubleSide;
          material.needsUpdate = true;
        }
        const part = namedPart ?? (isPrintMesh ? 'body' : null);
        if ((part || customColorEntry) && (!usesSecondaryUvOverlay || customColorEntry) && 'color' in material && material.color instanceof THREE.Color) {
          // La malla imprimible usa blanco como multiplicador del mapa. Su
          // color seleccionado ya se pinta debajo del arte en el canvas, para
          // que nunca tiña ni tape imágenes, formas o texto.
          const color = isPrintMesh && !usesSecondaryUvOverlay
            ? '#ffffff'
            : customColorEntry
            ? customColorEntry[1]
            : part === 'body'
              ? partColors.body
              : part === 'ring' || part === 'interior' || part === 'handle'
                ? partColors[part].enabled
                  ? partColors[part].color
                  : ({ ring: '#e2e8f0', interior: '#f1f5f9', handle: '#f8fafc' } as const)[part]
                : '#ffffff';
          material.color.set(color);
          if (customColorEntry) material.needsUpdate = true;
        }
        return material;
      });
      mesh.material = Array.isArray(mesh.material) ? nextMaterials : nextMaterials[0];
      mesh.castShadow = true;
      // La superficie que recibe directamente el mapa de impresión no debe
      // recibir sombras de sí misma: en cuerpos cilíndricos de alta densidad
      // esto produce bandas de auto-sombreado visibles sobre el diseño.
      // Sigue proyectando sombra al suelo y puede recibir sombras cuando usa
      // una capa UV separada que conserva el material base del GLB.
      mesh.receiveShadow = !(isPrintMesh && !usesSecondaryUvOverlay);
      if (usesSecondaryUvOverlay) {
        // Keep the GLB's original material map and TEXCOORD_0 for the shirt
        // fabric. Put the transparent print texture on a thin UV_1 overlay.
        const overlayGeometry = mesh.geometry.clone();
        const printUv = overlayGeometry.getAttribute(panelUvPrint ? 'uv1' : 'uv')
          ?? overlayGeometry.getAttribute('uv');
        if (printUv) {
          overlayGeometry.setAttribute('uv', printUv.clone());
          overlayGeometry.deleteAttribute('uv1');
          const overlayMaterial = new THREE.MeshStandardMaterial({
            map: texture,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            roughness: 0.9,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          });
          const printOverlay = new THREE.Mesh(overlayGeometry, overlayMaterial);
          printOverlay.name = `${mesh.name}_print_overlay`;
          printOverlay.renderOrder = mesh.renderOrder + 1;
          printOverlay.castShadow = false;
          printOverlay.receiveShadow = true;
          mesh.add(printOverlay);
        } else {
          overlayGeometry.dispose();
        }
      }
    });
    // Normaliza modelos exportados en centímetros o milímetros para que
    // entren en el encuadre del visor, conservando sus proporciones.
    const size = sourceBounds.getSize(new THREE.Vector3());
    const maxExtent = Math.max(size.x, size.y, size.z);
    if (maxExtent > 0) {
      const scale = 2.2 / maxExtent;
      clonedScene.scale.setScalar(scale);
      const center = sourceBounds.getCenter(new THREE.Vector3());
      clonedScene.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
    }
    return clonedScene;
  }, [gltf.scene, panelUvPrint, preserveBaseTexture, partColors, texture, url, componentColors, enabledMeshNames, panoramic, viewCount]);
  return <primitive object={scene} />;
}

class ModelLoadBoundary extends Component<{ fallback: ReactNode; children: ReactNode; onFailure?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: { componentStack?: string }) {
    this.props.onFailure?.();
    console.error('[Product3DViewer] Falló la carga o el render del GLB:', error);
    console.error('[Product3DViewer] Traza de componentes:', info.componentStack);
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function ProductModel({ product, fabricCanvas, meshSettings, partColors, componentColors, enabledMeshNames, adminArea, designViewSnapshots, hideSafeAreaOverlay, showSafeAreaInPanorama = false, hideModelFallback = false, safeAreaGuideColor, sceneModelRotation, onUvAngleOffsetChange, onUvAlignmentReady }: { product: Product; fabricCanvas: FabricCanvasLike | null; meshSettings: MeshSettings; partColors: ProductPartColors; componentColors: ComponentColors; enabledMeshNames: string[]; adminArea?: PrintAreaBounds; designViewSnapshots?: PrintViewSnapshot[]; hideSafeAreaOverlay: boolean; showSafeAreaInPanorama?: boolean; hideModelFallback?: boolean; safeAreaGuideColor?: string; sceneModelRotation?: { x: number; y: number; z: number }; onUvAngleOffsetChange: (angle: number, direction: 1 | -1) => void; onUvAlignmentReady: () => void }) {
  const phoneCase = /funda|iphone|phone|case/i.test(`${product.id} ${product.name}`);
  const hasPhysicalPrintSize = (product.printWidthCm ?? 0) > 0 && (product.printHeightCm ?? 0) > 0;
  const printAspect = hasPhysicalPrintSize
    ? (product.printWidthCm ?? 0) / (product.printHeightCm ?? 1)
    : 0;
  const textureAspectRatio = printAspect > 0 ? printAspect : CYLINDER_TEXTURE_ASPECT;
  const printBasePart = product.customizableParts?.find((part) => part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName));
  const printBasePartEnabled = printBasePart && enabledMeshNames.some((meshName) =>
    meshName.trim().toLocaleLowerCase() === printBasePart.meshName.trim().toLocaleLowerCase(),
  );
  const printableSurfaceColor = printBasePart && printBasePartEnabled
    ? componentColors[printBasePart.meshName] ?? printBasePart.defaultColor
    : undefined;
  const isGarmentProduct = /camis|playera|shirt|t-?shirt|polo|sudadera|hoodie|jersey|apparel|ropa/i.test(
    `${product.id} ${product.name} ${product.category ?? ''} ${product.model3dUrl ?? ''}`,
  );
  // Two-view garments use their secondary front/back print map (TEXCOORD_1).
  // Detect by product type rather than GLB filename so a manually exported
  // replacement can use any route configured in Admin.
  const panelMappedShirt = isGarmentProduct && product.views.length === 2;
  const panoramic = !phoneCase && (
    panelMappedShirt
    || Boolean(adminArea)
    || /termo|taza|mug|botella|vaso|bottle|travel.?mug/i.test(`${product.id} ${product.name}`)
    || product.pricingSchema?.sidesPricing?.mode === 'wrap'
    || printAspect >= 2
  );
  const fallback = hideModelFallback ? null : <mesh>
      <cylinderGeometry args={[0.8, 0.8, 2.3, 48]} />
      <meshStandardMaterial color="#e2e8f0" />
    </mesh>;
  if (!fabricCanvas) {
    console.warn('[Product3DViewer] Esperando el canvas de Fabric; usando modelo provisional.', { productId: product.id });
    return fallback;
  }
  const modelUrl = product.model3dUrl?.trim()
    || (product.id === 'termo-acero-inoxidable' ? '/models/termo0.glb' : '');
  if (!modelUrl) {
    console.error('[Product3DViewer] El producto llegó al Canvas sin model3dUrl.', { productId: product.id });
    return fallback;
  }
  // Si el usuario activa el color físico de la malla imprimible, deja que el
  // material original del GLB sea la base coloreada y superpone únicamente el
  // arte con transparencia. Así el color se refleja de verdad en 3D en los dos
  // modos; hornearlo como fondo de una textura opaca lo dejaba blanco al cambiar
  // a Diseño sin límites y además cubría el color con fondos transparentes.
  const usePhysicalMeshAsPrintBase = Boolean(printBasePartEnabled && printableSurfaceColor);
  return <group rotation={[
    (Number(sceneModelRotation?.x) || 0) * Math.PI / 180,
    (Number(sceneModelRotation?.y) || 0) * Math.PI / 180,
    (Number(sceneModelRotation?.z) || 0) * Math.PI / 180,
  ]}><FabricTextureSurface key={product.id} fabricCanvas={fabricCanvas} phoneCase={phoneCase} panoramic={panoramic} panoramaPrintRange={product.panoramaPrintRange} panoramaPrintOffsetPercent={product.panoramaPrintOffsetPercent} printAspectRatio={textureAspectRatio} modelUrl={modelUrl} meshSettings={meshSettings} partColors={partColors} componentColors={componentColors} enabledMeshNames={enabledMeshNames} adminArea={adminArea} designViewSnapshots={designViewSnapshots} totalViews={Math.max(1, product.views?.length || 1)} hideSafeAreaOverlay={hideSafeAreaOverlay} showSafeAreaInPanorama={showSafeAreaInPanorama} hideModelFallback={hideModelFallback} safeAreaGuideColor={safeAreaGuideColor} transparentPrintSurface={isGarmentProduct || usePhysicalMeshAsPrintBase} panelUvPrint={panelMappedShirt} printableSurfaceColor={printableSurfaceColor} onUvAngleOffsetChange={onUvAngleOffsetChange} onUvAlignmentReady={onUvAlignmentReady} /></group>;
}

export default function Product3DViewer({ product, componentColors, enabledMeshNames, showSafeAreaGuide = false, safeArea, activeViewIndex, activeViewName, sceneBackgroundUrl, scene3DPlacement, sceneForegroundUrl, sceneForegroundPlacement, sceneLighting, sceneCameraOffset = 0, sceneModelRotation, sceneBackgroundFit = 'contain', sceneCanvasFullFrame = false, designCanvas, designViewSnapshots, viewPose, staticView = false, compact = false, hideSafeAreaOverlay = false, showSafeAreaInPanorama = false, safeAreaGuideColor, allowPreviewZoom = true, loadingPlaceholderColor, hideLoadingMessage = false, showGroundGrid = true, waitForModelReady = false, hideModelFallback = false, viewerBackgroundColor = VIEWER_BACKGROUND, onPreviewZoomChange }: { product: Product; componentColors: ComponentColors; enabledMeshNames: string[]; showSafeAreaGuide?: boolean; safeArea?: PrintAreaBounds; activeViewIndex?: number; activeViewName?: string; sceneBackgroundUrl?: string; scene3DPlacement?: { x: number; y: number; scale: number }; sceneForegroundUrl?: string; sceneForegroundPlacement?: { x: number; y: number; scale: number }; sceneLighting?: { ambient: number; key: number; fill: number; shadow: number; softness: number; azimuth: number; height: number }; sceneCameraOffset?: number; sceneModelRotation?: { x: number; y: number; z: number }; sceneBackgroundFit?: 'contain' | 'cover'; sceneCanvasFullFrame?: boolean; designCanvas?: FabricCanvasLike; designViewSnapshots?: PrintViewSnapshot[]; viewPose?: Draft3DViewPose; staticView?: boolean; compact?: boolean; hideSafeAreaOverlay?: boolean; showSafeAreaInPanorama?: boolean; safeAreaGuideColor?: string; allowPreviewZoom?: boolean; loadingPlaceholderColor?: string; hideLoadingMessage?: boolean; showGroundGrid?: boolean; waitForModelReady?: boolean; hideModelFallback?: boolean; viewerBackgroundColor?: string; onPreviewZoomChange?: (scale: number) => void }) {
  // Mantén una copia reactiva dentro del visor. El selector comunica los
  // cambios por evento y, en modo sin límites, el canvas puede no producir
  // una mutación Fabric que fuerce el repintado del modelo.
  const [eventMeshColors, setEventMeshColors] = useState<ComponentColors>({});
  const [eventEnabledMeshes, setEventEnabledMeshes] = useState<string[]>([]);
  useEffect(() => {
    setEventMeshColors({});
    setEventEnabledMeshes([]);
  }, [product.id]);
  useEffect(() => {
    const handleMeshColor = (event: Event) => {
      const detail = (event as CustomEvent<{ meshName?: string; color?: string; enabled?: boolean }>).detail;
      if (!detail?.meshName) return;
      if (detail.color) setEventMeshColors((current) => ({ ...current, [detail.meshName!]: detail.color! }));
      if (typeof detail.enabled === 'boolean') {
        setEventEnabledMeshes((current) => detail.enabled
          ? [...new Set([...current, detail.meshName!])]
          : current.filter((name) => name.trim().toLocaleLowerCase() !== detail.meshName!.trim().toLocaleLowerCase()),
        );
      }
    };
    window.addEventListener('editor:component-color-change', handleMeshColor);
    return () => window.removeEventListener('editor:component-color-change', handleMeshColor);
  }, []);
  const viewerComponentColors = useMemo(() => ({ ...componentColors, ...eventMeshColors }), [componentColors, eventMeshColors]);
  const viewerEnabledMeshes = useMemo(() => {
    const names = new Map<string, string>();
    [...enabledMeshNames, ...eventEnabledMeshes].forEach((name) => names.set(name.trim().toLocaleLowerCase(), name));
    eventEnabledMeshes.forEach((name) => names.set(name.trim().toLocaleLowerCase(), name));
    return [...names.values()];
  }, [enabledMeshNames, eventEnabledMeshes]);
  const sceneFrameRef = useRef<HTMLElement | null>(null);
  const [sceneFrameSize, setSceneFrameSize] = useState({ width: 1, height: 1 });
  const [sceneBackgroundAspect, setSceneBackgroundAspect] = useState<number | null>(null);
  const fabricCanvas = useFabricCanvas();
  const editorPrintArea = usePrintAreaBounds();
  const adminArea = showSafeAreaGuide ? safeArea : undefined;
  const printArea = adminArea ?? editorPrintArea;
  const model3dUrl = product.model3dUrl?.trim();
  const viewCount = Math.max(1, Math.floor(product.views?.length || Number(printArea?.viewCount) || 1));
  const [uvAlignment, setUvAlignment] = useState<{ angle: number; direction: 1 | -1 }>({ angle: 0, direction: 1 });
  const [alignedModelUrl, setAlignedModelUrl] = useState('');
  const uvAlignmentRef = useRef(uvAlignment);
  uvAlignmentRef.current = uvAlignment;
  const debugViewName = activeViewName || product.views[activeViewIndex ?? 0]?.name || 'Vista';
  const handleUvAngleOffsetChange = useCallback((angle: number, direction: 1 | -1) => {
    if (!Number.isFinite(angle)) return;
    if (staticView) {
      console.log('[scene-3d-debug] uv:calibracion', {
        productId: product.id,
        viewName: debugViewName,
        previousAngle: uvAlignmentRef.current.angle,
        previousDirection: uvAlignmentRef.current.direction,
        nextAngle: angle,
        nextDirection: direction,
        changed: Math.abs(uvAlignmentRef.current.angle - angle) > 0.001 || uvAlignmentRef.current.direction !== direction,
      });
    }
    setUvAlignment((current) => Math.abs(current.angle - angle) > 0.001 || current.direction !== direction ? { angle, direction } : current);
  }, [debugViewName, product.id, staticView]);
  const handleUvAlignmentReady = useCallback(() => {
    if (model3dUrl) {
      setAlignedModelUrl(model3dUrl);
      if (staticView) console.log('[scene-3d-debug] modelo:encuadre-listo', { productId: product.id, viewName: debugViewName, modelUrl: model3dUrl });
    }
  }, [debugViewName, model3dUrl, product.id, staticView]);
  const isViewerReady = !staticView && !waitForModelReady || alignedModelUrl === model3dUrl;
  const viewNumber = Math.min(viewCount, Math.max(1, Math.floor(Number(printArea?.viewIndex) || 0) + 1));
  const defaultBodyColor = product.colors?.[0]?.hexColor ?? '#f8fafc';
  const adminFabricCanvas = useMemo<FabricCanvasLike>(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 800;
    return { getElement: () => canvas, getObjects: () => [], on: () => {}, off: () => {} };
  }, []);
  const previewMode = showSafeAreaGuide;
  const resolvedFabricCanvas = previewMode ? designCanvas ?? adminFabricCanvas : fabricCanvas;
  const previewViewCount = Math.max(1, Number(safeArea?.viewCount) || 1);
  const activeAdminViewIndex = Math.max(0, Math.min(previewViewCount - 1, activeViewIndex ?? 0));
  const [editorViewIndex, setEditorViewIndex] = useState(Math.max(0, Math.floor(Number(printArea?.viewIndex) || 0)));
  useEffect(() => {
    const handleViewChanged = (event: Event) => {
      const index = Number((event as CustomEvent<{ viewIndex?: number }>).detail?.viewIndex);
      if (Number.isFinite(index)) setEditorViewIndex(Math.max(0, Math.min(viewCount - 1, Math.floor(index))));
    };
    window.addEventListener('editor:view-changed', handleViewChanged);
    return () => window.removeEventListener('editor:view-changed', handleViewChanged);
  }, [viewCount]);
  const placementX = Math.min(40, Math.max(-40, Number(scene3DPlacement?.x) || 0));
  const placementY = Math.min(40, Math.max(-40, Number(scene3DPlacement?.y) || 0));
  const placementScale = Math.min(4, Math.max(0.5, Number(scene3DPlacement?.scale) || 1));
  const foregroundX = Math.min(40, Math.max(-40, Number(sceneForegroundPlacement?.x) || 0));
  const foregroundY = Math.min(40, Math.max(-40, Number(sceneForegroundPlacement?.y) || 0));
  const foregroundScale = Math.min(1.8, Math.max(0.5, Number(sceneForegroundPlacement?.scale) || 1));
  const lighting = {
    ambient: Math.min(2, Math.max(0, Number(sceneLighting?.ambient ?? 1.05))),
    key: Math.min(3, Math.max(0, Number(sceneLighting?.key ?? 2))),
    fill: Math.min(2, Math.max(0, Number(sceneLighting?.fill ?? 0.7))),
    shadow: Math.min(0.5, Math.max(0, Number(sceneLighting?.shadow ?? 0.12))),
    softness: Math.min(12, Math.max(1, Number(sceneLighting?.softness ?? 4))),
    azimuth: Math.min(180, Math.max(-180, Number(sceneLighting?.azimuth ?? 37))),
    height: Math.min(10, Math.max(1, Number(sceneLighting?.height ?? 5))),
  };
  const lightAzimuth = lighting.azimuth * Math.PI / 180;
  const keyLightPosition: [number, number, number] = [Math.sin(lightAzimuth) * 5, lighting.height, Math.cos(lightAzimuth) * 5];
  const normalizedCameraOffset = ((Number(sceneCameraOffset) || 0) % 360 + 360) % 360;
  const cameraOffsetRadians = normalizedCameraOffset * Math.PI / 180;
  const adminViewAngle = uvAlignment.direction * ((activeAdminViewIndex + 0.5) * 2 * Math.PI / previewViewCount) + uvAlignment.angle + cameraOffsetRadians;
  const adminCameraDistance = 10 / placementScale;
  const adminCameraPosition: [number, number, number] = [adminCameraDistance * Math.sin(adminViewAngle), 0, adminCameraDistance * Math.cos(adminViewAngle)];
  const controlledViewIndex = Math.max(0, Math.min(viewCount - 1, activeViewIndex ?? editorViewIndex));
  useLayoutEffect(() => {
    const frame = sceneFrameRef.current;
    if (!frame || !sceneBackgroundUrl) return;
    const updateSize = () => {
      const next = { width: Math.max(1, frame.clientWidth), height: Math.max(1, frame.clientHeight) };
      setSceneFrameSize((current) => current.width === next.width && current.height === next.height ? current : next);
    };
    // Mide sincrónicamente el marco antes de pintar. Evita inicializar el
    // canvas panorámico a 1×1 y recalcular luego el área donde se dibuja el GLB.
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [sceneBackgroundUrl]);
  useEffect(() => {
    if (!sceneBackgroundUrl) {
      setSceneBackgroundAspect(null);
      return;
    }
    const image = new Image();
    image.onload = () => {
      const aspect = image.naturalWidth / Math.max(1, image.naturalHeight);
      setSceneBackgroundAspect(Number.isFinite(aspect) && aspect > 0 ? aspect : null);
    };
    image.src = sceneBackgroundUrl;
    return () => { image.onload = null; };
  }, [sceneBackgroundUrl]);
  const frameAspect = sceneFrameSize.width / Math.max(1, sceneFrameSize.height);
  const sceneWidthRatio = sceneBackgroundAspect
    ? Math.min(1, sceneBackgroundAspect / frameAspect)
    : 1;
  const sceneHeightRatio = sceneBackgroundAspect
    ? Math.min(1, frameAspect / sceneBackgroundAspect)
    : 1;
  const modelCanvasStyle = sceneBackgroundUrl || scene3DPlacement ? {
    position: 'absolute' as const,
    left: '50%',
    top: '50%',
    width: `${sceneBackgroundUrl && !sceneCanvasFullFrame ? sceneWidthRatio * 100 : 100}%`,
    height: `${sceneBackgroundUrl && !sceneCanvasFullFrame ? sceneHeightRatio * 100 : 100}%`,
    transform: `translate(-50%, -50%) translate(${placementX}%, ${placementY}%)`,
    transformOrigin: 'center',
  } : undefined;
  useEffect(() => {
    if (!staticView) return;
    console.log('[scene-3d-debug] encuadre:metricas', {
      productId: product.id,
      viewName: debugViewName,
      frame: sceneFrameSize,
      backgroundAspect: sceneBackgroundAspect,
      visibleBackgroundRatio: { width: sceneWidthRatio, height: sceneHeightRatio },
      placement: { x: placementX, y: placementY, scale: placementScale },
      canvasTransform: modelCanvasStyle?.transform,
      cameraAlignmentReady: isViewerReady,
    });
  }, [debugViewName, isViewerReady, modelCanvasStyle?.transform, placementScale, placementX, placementY, product.id, sceneBackgroundAspect, sceneFrameSize, sceneHeightRatio, sceneWidthRatio, staticView]);
  const [meshSettings, setMeshSettings] = useState<MeshSettings>(product.meshSettings ?? DEFAULT_MESH_SETTINGS);
  const [partColors, setPartColors] = useState<ProductPartColors>({ body: product.colors?.[0]?.hexColor ?? '#f8fafc', ...neutralPartColors });
  useEffect(() => {
    setMeshSettings(product.meshSettings ?? DEFAULT_MESH_SETTINGS);
    setPartColors({ body: defaultBodyColor, ...neutralPartColors });
    const handleProductColor = (event: Event) => {
      const detail = (event as CustomEvent<{ hexColor?: string; variant?: { hexColor?: string } }>).detail;
      const variant = detail?.variant ?? detail;
      if (variant?.hexColor) setPartColors((current) => ({ ...current, body: variant.hexColor! }));
    };
    const handlePartColor = (event: Event) => {
      const detail = (event as CustomEvent<{ part?: keyof Omit<ProductPartColors, 'body'>; color?: string; enabled?: boolean }>).detail;
      if (!detail?.part || !['ring', 'interior', 'handle'].includes(detail.part)) return;
      const part = detail.part;
      setPartColors((current) => ({ ...current, [part]: { enabled: Boolean(detail.enabled), color: detail.color ?? current[part].color } }));
    };
    const handleOptionsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ selections?: Record<string, ProductVariant> }>).detail;
      const selectedSettings = Object.values(detail?.selections ?? {}).find((variant) => variant.meshSettings)?.meshSettings;
      setMeshSettings(selectedSettings ?? product.meshSettings ?? DEFAULT_MESH_SETTINGS);
    };
    window.addEventListener('editor:product-color', handleProductColor);
    window.addEventListener('editor:3d-part-color', handlePartColor);
    window.addEventListener('editor:options-changed', handleOptionsChanged);
    return () => {
      window.removeEventListener('editor:product-color', handleProductColor);
      window.removeEventListener('editor:3d-part-color', handlePartColor);
      window.removeEventListener('editor:options-changed', handleOptionsChanged);
    };
  }, [product.id, product.name, model3dUrl, defaultBodyColor, product.meshSettings]);
  if (!model3dUrl) return <section className={`flex h-full w-full items-center justify-center rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-50 to-slate-100 p-8 text-center shadow-inner ${compact ? 'min-h-0 border-0 rounded-none p-1 shadow-none' : 'min-h-[250px]'}`} aria-label={`Vista 3D no disponible para ${product.name}`}>
    <div className="max-w-xs"><span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-200 bg-white text-2xl shadow-sm">◈</span><h2 className="mt-4 text-sm font-semibold text-slate-800">Vista 3D no disponible para este producto</h2><p className="mt-1 text-xs leading-5 text-slate-500">Este producto aún no tiene un modelo 3D asignado.</p></div>
  </section>;
  return <section ref={sceneFrameRef} key={product.id} className={`relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-slate-200 shadow-inner ${compact ? 'min-h-0 border-0 rounded-none shadow-none' : 'min-h-[250px]'}`} style={{ backgroundColor: viewerBackgroundColor }} aria-label={`Visor 3D de ${product.name}`}>
    {sceneBackgroundUrl && <img src={sceneBackgroundUrl} alt="" aria-hidden="true" className={`pointer-events-none absolute inset-0 z-0 h-full w-full ${sceneBackgroundFit === 'cover' ? 'object-cover' : 'object-contain'}`} style={{ backgroundColor: VIEWER_BACKGROUND }} />}
    {sceneForegroundUrl && <img src={sceneForegroundUrl} alt="" aria-hidden="true" className={`pointer-events-none absolute left-1/2 top-1/2 z-[1] ${sceneBackgroundFit === 'cover' ? 'h-full w-full object-cover' : 'object-fill'}`} style={{ width: sceneBackgroundFit === 'cover' ? '100%' : `${sceneWidthRatio * 100}%`, height: sceneBackgroundFit === 'cover' ? '100%' : `${sceneHeightRatio * 100}%`, transform: `translate(-50%, -50%) translate(${foregroundX}%, ${foregroundY}%) scale(${foregroundScale})`, transformOrigin: 'center' }} />}
    {!compact && <div className="pointer-events-none absolute left-4 top-4 z-10 rounded-xl border border-white/80 bg-white/75 px-3 py-2 shadow-sm backdrop-blur"><p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">{staticView ? 'Vista 3D fija' : 'Vista 3D · 360°'}</p><p className="mt-0.5 text-sm font-semibold text-slate-800">{product.name}</p><p className="mt-0.5 text-[10px] font-medium text-emerald-700">{staticView ? `${activeViewName || product.views[controlledViewIndex]?.name || 'Vista'} · ${controlledViewIndex + 1}/${viewCount}` : printArea ? `${printArea.viewName || 'Vista'} · ${viewNumber}/${viewCount} · zona segura activa` : 'Esperando zona segura…'}</p></div>}
    {!resolvedFabricCanvas && !previewMode && <p className="pointer-events-none absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full bg-white/80 px-3 py-1.5 text-xs text-slate-500 shadow-sm">Conectando con el lienzo…</p>}
    <Canvas className={modelCanvasStyle ? 'z-0' : 'relative z-0'} style={{ ...modelCanvasStyle, visibility: isViewerReady ? 'visible' : 'hidden' }} shadows={{ type: THREE.PCFSoftShadowMap }} dpr={[1, 1.5]} camera={{ position: previewMode ? adminCameraPosition : [0, 0, 10], fov: 35 }} gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }}>
      <WebGLDiagnostics />
      {!sceneBackgroundUrl && <color attach="background" args={[viewerBackgroundColor]} />}
      <ambientLight intensity={lighting.ambient} />
      <directionalLight
        castShadow
        position={keyLightPosition}
        intensity={lighting.key}
        shadow-radius={lighting.softness}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        ref={(light) => {
          if (!light) return;
          // Un pequeño sesgo y desplazamiento por normal evitan el acne de
          // sombras en caras curvas sin perder la sombra que cae al suelo.
          light.shadow.bias = -0.0001;
          light.shadow.normalBias = 0.025;
        }}
      />
      <directionalLight position={[-4, 1, 2]} intensity={lighting.fill} color="#c4b5fd" />
      <ProductModel product={product} fabricCanvas={resolvedFabricCanvas} meshSettings={meshSettings} partColors={partColors} componentColors={viewerComponentColors} enabledMeshNames={viewerEnabledMeshes} adminArea={adminArea} designViewSnapshots={designViewSnapshots} hideSafeAreaOverlay={hideSafeAreaOverlay} showSafeAreaInPanorama={showSafeAreaGuide && showSafeAreaInPanorama} hideModelFallback={hideModelFallback} safeAreaGuideColor={safeAreaGuideColor} sceneModelRotation={sceneModelRotation} onUvAngleOffsetChange={handleUvAngleOffsetChange} onUvAlignmentReady={handleUvAlignmentReady} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.55, 0]} receiveShadow>
        <planeGeometry args={[200, 200]} />
        <shadowMaterial opacity={lighting.shadow} />
      </mesh>
      {!sceneBackgroundUrl && showGroundGrid && <Grid position={[0, -1.54, 0]} rotation={[0, 0, 0]} infiniteGrid cellSize={0.35} sectionSize={1.4} fadeDistance={12} fadeStrength={1.2} cellColor="#cbd5e1" sectionColor="#94a3b8" />}
      <ZoomableOrbitControls viewIndex={previewMode ? activeAdminViewIndex : controlledViewIndex} viewCount={previewMode ? previewViewCount : viewCount} angleOffset={uvAlignment.angle} cameraOffset={cameraOffsetRadians} angleDirection={uvAlignment.direction} lockRotation={staticView} allowZoom={previewMode && allowPreviewZoom} modelScale={placementScale} onZoomChange={onPreviewZoomChange} viewPose={staticView ? viewPose : undefined} debugProductId={staticView ? product.id : undefined} debugViewName={staticView ? debugViewName : undefined} />
    </Canvas>
    {!isViewerReady && <div className={`pointer-events-none absolute inset-0 z-20 grid place-items-center ${loadingPlaceholderColor ? '' : 'bg-white/20 backdrop-blur-[1px]'}`} style={loadingPlaceholderColor ? { backgroundColor: loadingPlaceholderColor } : undefined}>{!hideLoadingMessage && <span className="text-xs font-semibold text-slate-600">Preparando encuadre de la vista…</span>}</div>}
    {!staticView && !compact && <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/80 bg-white/75 px-3 py-1.5 text-[10px] font-medium text-slate-500 shadow-sm backdrop-blur">Arrastra para girar</div>}
  </section>;
}
