'use client';

import { FormEvent, type InputHTMLAttributes, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { Camera, ChevronDown, Copy, Info, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { useProductStore, type CustomizablePart, type Product, type ProductOption, type ProductOptionValue } from '@/src/store/useProductStore';
import type { Addon } from '@/types/addon';
import { getAddons, updateAddon } from '@/services/addonsService.js';
import { compressImageFileToDataUrl } from '@/src/utils/imageCompression';
import AdminProductOptionsForm from '@/components/admin/AdminProductOptionsForm';
import MockupAreaPicker, { normalizePrintArea, type PrintArea } from '@/components/admin/MockupAreaPicker';
import PrintArea3DEditor from '@/components/admin/PrintArea3DEditor';
import GLBModelPreview from '@/components/admin/GLBModelPreview';
import { DEFAULT_MESH_SETTINGS, isLikelyPrintSurfaceMesh, type MeshSettings, type SafeAreaPoint, type SafeAreaShape } from '@/src/config/products';
import { seedSafeAreaPolygon } from '@/src/utils/safeAreaPolygon';
import { validateGLBArrayBuffer } from '@/src/utils/glbValidation';
import { getDraft, type Draft3DViewPose } from '@/src/utils/designDraftStorage';
import { deleteProductDesignTemplate, getProductDesignTemplate, saveProductDesignTemplate } from '@/src/utils/templateStorage';
import type { FabricCanvasLike, PrintAreaBounds, PrintViewSnapshot } from '@/components/editor/Product3DViewer';
import { PRODUCT_COLOR_PALETTE } from '@/src/config/productColorPalette';
import { notify } from '@/src/utils/notifications';

const Product3DViewer = dynamic(() => import('@/components/editor/Product3DViewer'), { ssr: false, loading: () => <div className="grid h-full min-h-[280px] place-items-center text-xs text-slate-500">Cargando visor 3D…</div> });

type ProductViewForm = { id: string; name: string; mockupUrl: string; x: string; y: string; width: string; height: string; shape: SafeAreaShape; radius: string; /** Nodos del contorno libre serializados ('' = forma paramétrica). */ polygon: string; area3D: PrintArea; surfaceX: string; surfaceY: string; surfaceWidth: string; surfaceHeight: string; surfaceCustomized: boolean };
type CatalogDisplayColor = { name: string; color: string };
type ProductForm = { name: string; description: string; price: string; discountPercentage: string; category: string; trackInventory: boolean; stockQuantity: string; printWidthCm: string; printHeightCm: string; model3dUrl: string; textureWidth: string; textureHeight: string; catalogColors: CatalogDisplayColor[]; hasMultipleSides: boolean; extraSidePrice: string; fullWrapPrice: string; sidesPricingMode: 'per_side' | 'wrap'; setupFee: string; minimumQuantity: string; volumeDiscounts: Array<{ minQty: string; discountPercentage: string }>; availableAddonIds: string[]; customizableParts: CustomizablePart[]; options: ProductOption[]; views: ProductViewForm[] };
type ProductFormTab = 'basics' | 'pricing' | 'model' | 'views' | 'variants' | 'template';
type MeshInspection = { name: string; vertexCount: number; triangleCount: number; dimensions: string; materialNames: string[]; uvCount: number; uvRange: string | null; uvOutsideCount: number; overlappingUvTriangles: number };
type MeshInspectionState = { status: 'idle' | 'loading' | 'success' | 'error'; message: string; meshes: MeshInspection[] };

const REFERENCE_WIDTH = 800;
const REFERENCE_HEIGHT = 800;
const normalizeCameraAngle = (angle: number) => {
  const numericAngle = Number(angle) || 0;
  const normalized = ((numericAngle % 360) + 360) % 360;
  // Conserva el extremo visual del deslizador; el visor lo interpreta como
  // la misma orientación que 0°.
  return normalized === 0 && numericAngle > 0 ? 360 : normalized;
};
const normalizeModelRotation = (rotation?: { x?: number; y?: number; z?: number }) => ({
  x: Math.max(0, Math.min(360, Number.isFinite(Number(rotation?.x)) ? Number(rotation?.x) : 0)),
  y: Math.max(0, Math.min(360, Number.isFinite(Number(rotation?.y)) ? Number(rotation?.y) : 0)),
  z: Math.max(0, Math.min(360, Number.isFinite(Number(rotation?.z)) ? Number(rotation?.z) : 0)),
});
// En productos nuevos (y antiguos sin configuración explícita) mostramos un
// solo tono inicial. Los demás se agregan manualmente desde Diseño base.
const DEFAULT_CATALOG_COLORS = PRODUCT_COLOR_PALETTE.slice(0, 1).map(({ name, color }) => ({ name, color }));
const DEFAULT_CATALOG_SCENE_LIGHTING = { ambient: 1.05, key: 2, fill: 0.7, shadow: 0.12, softness: 4, azimuth: 37, height: 5 };
const PASTEL_COLOR_PRESETS: CatalogDisplayColor[] = [
  { name: 'Rosa pastel', color: '#F6C6D8' }, { name: 'Durazno', color: '#FFD1B8' },
  { name: 'Lavanda', color: '#D9CCF2' }, { name: 'Menta', color: '#C5E8D2' },
  { name: 'Azul cielo', color: '#C8E5F5' }, { name: 'Amarillo suave', color: '#FFF0B8' },
  { name: 'Lila claro', color: '#EADCF7' }, { name: 'Crema', color: '#F2E8D5' },
];
const normalizePercentage = (value: number | undefined | null, fallback = 0) => !Number.isFinite(value) ? fallback : value && value > 0 && value <= 1 ? value * 100 : value ?? fallback;
const cleanPercentage = (value: number) => Number(Math.min(100, Math.max(0, value)).toFixed(2));
/** Radio 0-50 % con dos decimales; 25 % por defecto si el campo viene vacío. */
const cleanRadius = (value: number) => Number(Math.min(50, Math.max(0, Number.isFinite(value) ? value : 25)).toFixed(2));
/** El polígono viaja en el formulario como JSON de nodos; '' = forma paramétrica. */
const parsePolygonForm = (raw: string): SafeAreaPoint[] | undefined => {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length >= 3 ? parsed as SafeAreaPoint[] : undefined;
  } catch {
    return undefined;
  }
};
const ensureVariantMeshSettings = (variant: ProductOptionValue, fallback: MeshSettings): ProductOptionValue => {
  const hasPrintArea = Boolean(variant.printArea) || Boolean(variant.views?.some((view) => view.printArea));
  return hasPrintArea ? { ...variant, meshSettings: variant.meshSettings ?? fallback } : variant;
};
const inspectGLBMeshes = (scene: THREE.Object3D): MeshInspection[] => {
  const reports: MeshInspection[] = [];
  scene.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position');
    const uv = geometry.getAttribute('uv');
    geometry.computeBoundingBox();
    const size = geometry.boundingBox?.getSize(new THREE.Vector3());
    let uvRange: string | null = null;
    let uvOutsideCount = 0;
    let overlappingUvTriangles = 0;
    if (uv?.count) {
      let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
      for (let index = 0; index < uv.count; index += 1) {
        const u = uv.getX(index), v = uv.getY(index);
        minU = Math.min(minU, u); minV = Math.min(minV, v);
        maxU = Math.max(maxU, u); maxV = Math.max(maxV, v);
        if (u < -0.001 || u > 1.001 || v < -0.001 || v > 1.001) uvOutsideCount += 1;
      }
      uvRange = `U ${minU.toFixed(3)}–${maxU.toFixed(3)} · V ${minV.toFixed(3)}–${maxV.toFixed(3)}`;
      // Detecta triángulos UV idénticos (islas apiladas/mirrored exactas).
      // Es una señal útil para diagnosticar repetición; no pretende reemplazar
      // el análisis completo de solapamientos de Blender.
      const indices = geometry.index;
      const triangleCount = indices ? Math.floor(indices.count / 3) : Math.floor(uv.count / 3);
      const triangleKeys = new Set<string>();
      for (let triangle = 0; triangle < triangleCount; triangle += 1) {
        const points = [0, 1, 2].map((corner) => {
          const vertexIndex = indices ? indices.getX(triangle * 3 + corner) : triangle * 3 + corner;
          return `${uv.getX(vertexIndex).toFixed(5)},${uv.getY(vertexIndex).toFixed(5)}`;
        }).sort();
        const key = points.join('|');
        if (triangleKeys.has(key)) overlappingUvTriangles += 1;
        else triangleKeys.add(key);
      }
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    reports.push({
      name: mesh.name.trim() || '(sin nombre)',
      vertexCount: position?.count ?? 0,
      triangleCount: geometry.index ? Math.floor(geometry.index.count / 3) : Math.floor((position?.count ?? 0) / 3),
      dimensions: size ? `${size.x.toFixed(3)} × ${size.y.toFixed(3)} × ${size.z.toFixed(3)}` : '—',
      materialNames: materials.map((material) => material.name || material.type),
      uvCount: uv?.count ?? 0,
      uvRange,
      uvOutsideCount,
      overlappingUvTriangles,
    });
  });
  return reports;
};
const disposeInspectedGLB = (scene: THREE.Object3D) => {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  scene.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    geometries.add(mesh.geometry);
    (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((material) => materials.add(material));
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => {
    Object.values(material).forEach((value) => {
      if (value && typeof value === 'object' && 'isTexture' in value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
    });
    material.dispose();
  });
};
const ensureEditableNodes = (area: PrintArea): PrintArea => {
  const normalized = normalizePrintArea(area);
  return {
    ...normalized,
    polygon: normalized.polygon ?? seedSafeAreaPolygon(normalized.shape ?? 'rect', normalized.radius ?? 25, normalized),
  };
};
const createViewForm = (index: number): ProductViewForm => ({ id: index === 0 ? 'front' : `view-${crypto.randomUUID()}`, name: index === 0 ? 'Frente' : 'Espalda', mockupUrl: '', x: '25', y: '25', width: '50', height: '50', shape: 'rect', radius: '25', polygon: '', area3D: ensureEditableNodes({ x: 25, y: 25, width: 50, height: 50 }), surfaceX: '25', surfaceY: '25', surfaceWidth: '50', surfaceHeight: '50', surfaceCustomized: false });
const serializePrintArea3D = (area: PrintArea) => {
  const normalized = ensureEditableNodes(area);
  const nodes = normalized.polygon!;
  return {
    x: normalized.x, y: normalized.y, left: normalized.x, top: normalized.y,
    width: normalized.width, height: normalized.height,
    ...(normalized.shape ? { shape: normalized.shape } : {}),
    ...(normalized.radius !== undefined ? { radius: normalized.radius } : {}),
    polygon: nodes,
    nodes,
  };
};
const emptyForm = (): ProductForm => ({ name: '', description: '', price: '', discountPercentage: '0', category: '', trackInventory: false, stockQuantity: '0', printWidthCm: '', printHeightCm: '', model3dUrl: '', textureWidth: String(DEFAULT_MESH_SETTINGS.textureWidth), textureHeight: String(DEFAULT_MESH_SETTINGS.textureHeight), catalogColors: DEFAULT_CATALOG_COLORS.map((color) => ({ ...color })), hasMultipleSides: false, extraSidePrice: '0', fullWrapPrice: '0', sidesPricingMode: 'per_side', setupFee: '0', minimumQuantity: '1', volumeDiscounts: [], availableAddonIds: [], customizableParts: [], options: [], views: [createViewForm(0)] });

const normalizeViewIds = (views: ProductViewForm[]): ProductViewForm[] => {
  const usedIds = new Set<string>();
  return views.map((view, index) => {
    const originalId = view.id.trim();
    let id = originalId || (index === 0 ? 'front' : `view-${crypto.randomUUID()}`);
    if (usedIds.has(id)) id = `view-${crypto.randomUUID()}`;
    usedIds.add(id);
    return { ...view, id };
  });
};

const toForm = (product: Product): ProductForm => ({
  name: product.name,
  description: product.description ?? '',
  price: String(product.basePrice ?? product.price),
  discountPercentage: String(product.discountPercentage ?? 0),
  category: product.category,
  trackInventory: product.trackInventory === true,
  stockQuantity: String(Math.max(0, Math.floor(Number(product.stockQuantity) || 0))),
  printWidthCm: product.printWidthCm ? String(product.printWidthCm) : '',
  printHeightCm: product.printHeightCm ? String(product.printHeightCm) : '',
  model3dUrl: product.model3dUrl ?? '',
  textureWidth: String(product.meshSettings?.textureWidth ?? DEFAULT_MESH_SETTINGS.textureWidth),
  textureHeight: String(product.meshSettings?.textureHeight ?? DEFAULT_MESH_SETTINGS.textureHeight),
  catalogColors: (product.catalogColors ?? DEFAULT_CATALOG_COLORS).map((color) => ({ ...color })),
  hasMultipleSides: product.pricingRules?.hasMultipleSides ?? (product.views.length > 1),
  extraSidePrice: String(product.pricingSchema?.sidesPricing?.pricePerAdditionalSide ?? product.pricingRules?.extraSidePrice ?? 0),
  fullWrapPrice: String(product.pricingSchema?.sidesPricing?.wrapPrice ?? product.pricingRules?.fullWrapPrice ?? 0),
  sidesPricingMode: product.pricingSchema?.sidesPricing?.mode ?? 'per_side',
  setupFee: String(product.pricingSchema?.setupFee ?? 0),
  minimumQuantity: String(product.pricingSchema?.minimumQuantity ?? 1),
  volumeDiscounts: (product.pricingSchema?.volumeDiscounts ?? []).map((tier) => ({ minQty: String(tier.minQty), discountPercentage: String(tier.discountPercentage) })),
  availableAddonIds: product.availableAddonIds ?? [],
  customizableParts: product.customizableParts?.map((part) => ({ ...part, defaultColor: part.defaultColor || '#cbd5e1', enabled: part.enabled !== false, includeInPrint: part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName) })) ?? [],
  options: product.options?.map((option) => ({
    ...option,
    displayType: option.displayType ?? option.type,
    values: option.values.map((value) => ensureVariantMeshSettings({
      ...value,
      priceModifier: product.pricingSchema?.variantModifiers?.find((modifier) => modifier.variantId === value.id)?.priceDelta ?? value.priceModifier,
    }, product.meshSettings ?? DEFAULT_MESH_SETTINGS)),
  })) ?? [],
  views: normalizeViewIds(product.views.map((view, index) => {
    const areaX = Number(view.printArea.x);
    const areaY = Number(view.printArea.y);
    const areaWidth = Number(view.printArea.width);
    const areaHeight = Number(view.printArea.height);
    const percent = view.printAreaUnit === 'percent'
      && [areaX, areaY, areaWidth, areaHeight].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)
      && areaX + areaWidth <= 100
      && areaY + areaHeight <= 100;
    const safeArea = {
      x: cleanPercentage(normalizePercentage(percent ? areaX : (areaX * 100) / REFERENCE_WIDTH, 25)),
      y: cleanPercentage(normalizePercentage(percent ? areaY : (areaY * 100) / REFERENCE_HEIGHT, 25)),
      width: cleanPercentage(normalizePercentage(percent ? areaWidth : (areaWidth * 100) / REFERENCE_WIDTH, 50)),
      height: cleanPercentage(normalizePercentage(percent ? areaHeight : (areaHeight * 100) / REFERENCE_HEIGHT, 50)),
    };
    const area3D = ensureEditableNodes(view.printArea3D
      ? normalizePrintArea({
        x: Number(view.printArea3D.x ?? view.printArea3D.left ?? safeArea.x),
        y: Number(view.printArea3D.y ?? view.printArea3D.top ?? safeArea.y),
        width: Number(view.printArea3D.width ?? safeArea.width),
        height: Number(view.printArea3D.height ?? safeArea.height),
        shape: view.printArea3D.shape ?? view.printArea.shape,
        radius: view.printArea3D.radius ?? view.printArea.radius,
        polygon: view.printArea3D.nodes ?? view.printArea3D.polygon,
      })
      : normalizePrintArea({
        ...safeArea,
        shape: view.printArea.shape,
        radius: view.printArea.radius,
        polygon: view.printArea.polygon,
      }));
    return {
      id: view.id, name: view.name || view.label || `Vista ${index + 1}`, mockupUrl: view.mockupUrl,
      x: String(safeArea.x), y: String(safeArea.y), width: String(safeArea.width), height: String(safeArea.height),
      // Zona redondeada: 'rect' (o ausente) sigue funcionando igual que antes.
      shape: view.printArea.shape === 'rounded' || view.printArea.shape === 'ellipse' ? view.printArea.shape : 'rect',
      radius: String(view.printArea.radius ?? 25),
      polygon: Array.isArray(view.printArea.polygon) && view.printArea.polygon.length >= 3 ? JSON.stringify(view.printArea.polygon) : '',
      area3D,
      // La proyección 3D parte de la misma zona segura 2D; valores de
      // calibraciones antiguas no deben desplazar el contorno al editar.
      surfaceX: String(safeArea.x), surfaceY: String(safeArea.y),
      surfaceWidth: String(safeArea.width), surfaceHeight: String(safeArea.height),
      surfaceCustomized: false,
    };
  })),
});

export default function AdminProductEditor() {
  const products = useProductStore((state) => state.products);
  const addProduct = useProductStore((state) => state.addProduct);
  const updateProduct = useProductStore((state) => state.updateProduct);
  const removeProduct = useProductStore((state) => state.removeProduct);
  const [form, setForm] = useState<ProductForm>(emptyForm);
  const [panoramaPrintRange, setPanoramaPrintRange] = useState({ startPercent: 0, endPercent: 100 });
  const [panoramaPrintOffsetPercent, setPanoramaPrintOffsetPercent] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [designTemplate, setDesignTemplate] = useState<Product['designTemplate']>();
  const [templateMessage, setTemplateMessage] = useState('');
  const [activeTab, setActiveTab] = useState(0);
  const [activeProductFormTab, setActiveProductFormTab] = useState<ProductFormTab>('basics');
  const [productQuery, setProductQuery] = useState('');
  const [productCategoryFilter, setProductCategoryFilter] = useState('all');
  const [productStatusFilter, setProductStatusFilter] = useState('all');
  const [productSetupFilter, setProductSetupFilter] = useState('all');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const catalogSceneInputRef = useRef<HTMLInputElement>(null);
  const catalogForegroundInputRef = useRef<HTMLInputElement>(null);
  const [catalogCoverUrl, setCatalogCoverUrl] = useState('');
  const [catalogCoverModelPlacement, setCatalogCoverModelPlacement] = useState({ x: 0, y: 0, scale: 1 });
  const [catalogCoverViewPose, setCatalogCoverViewPose] = useState<Draft3DViewPose | undefined>();
  const [catalogCoverForegroundPlacement, setCatalogCoverForegroundPlacement] = useState({ x: 0, y: 0, scale: 1 });
  const [catalogCoverSceneUrl, setCatalogCoverSceneUrl] = useState('');
  const [catalogCoverForegroundUrl, setCatalogCoverForegroundUrl] = useState('');
  const [catalogSceneUrl, setCatalogSceneUrl] = useState('');
  const [catalogModelPlacement, setCatalogModelPlacement] = useState({ x: 0, y: 0, scale: 1 });
  const [catalogSceneLighting, setCatalogSceneLighting] = useState(DEFAULT_CATALOG_SCENE_LIGHTING);
  const [catalogSceneCameraOffset, setCatalogSceneCameraOffset] = useState(0);
  const [catalogSceneModelRotation, setCatalogSceneModelRotation] = useState({ x: 0, y: 0, z: 0 });
  const [catalogForegroundUrl, setCatalogForegroundUrl] = useState('');
  const [catalogForegroundPlacement, setCatalogForegroundPlacement] = useState({ x: 0, y: 0, scale: 1 });
  const modelFileInputRef = useRef<HTMLInputElement>(null);
  const meshInspectRequestRef = useRef(0);
  const [meshInspection, setMeshInspection] = useState<MeshInspectionState>({ status: 'idle', message: '', meshes: [] });
  const [localGLBFile, setLocalGLBFile] = useState<File | null>(null);
  const [localGLBUrl, setLocalGLBUrl] = useState('');
  const [addonCatalog, setAddonCatalog] = useState<Addon[]>([]);
  const [addonCatalogError, setAddonCatalogError] = useState('');
  const activeView = form.views[Math.min(activeTab, form.views.length - 1)];
  const activeIndex = Math.min(activeTab, form.views.length - 1);
  const activeArea3D = activeView ? normalizePrintArea(activeView.area3D) : null;
  const printWidth = Number(form.printWidthCm) || 0;
  const printHeight = Number(form.printHeightCm) || 0;
  const pixelsWidth = Math.round((printWidth / 2.54) * 300);
  const pixelsHeight = Math.round((printHeight / 2.54) * 300);
  const detectedMeshNames = meshInspection.meshes.map((mesh) => mesh.name);
  const baseViews = useMemo(() => form.views.map((view) => ({ id: view.id, name: view.name || 'Vista', mockupUrl: view.mockupUrl, printArea: normalizePrintArea({ x: Number(view.x), y: Number(view.y), width: Number(view.width), height: Number(view.height), shape: view.shape, radius: Number(view.radius), polygon: parsePolygonForm(view.polygon) }) })), [form.views]);
  const adminPreviewProduct: Product = useMemo(() => ({
    id: selectedId ?? 'admin-product-preview', name: form.name || 'Vista previa', category: form.category,
    ...(designTemplate ? { designTemplate } : {}),
    price: Number(form.price) || 0, canvasWidth: REFERENCE_WIDTH, canvasHeight: REFERENCE_HEIGHT,
    printWidthCm: printWidth || undefined, printHeightCm: printHeight || undefined,
    model3dUrl: form.model3dUrl.trim() || localGLBUrl || undefined,
    panoramaPrintRange,
    panoramaPrintOffsetPercent,
    meshSettings: { textureWidth: Number(form.textureWidth) || DEFAULT_MESH_SETTINGS.textureWidth, textureHeight: Number(form.textureHeight) || DEFAULT_MESH_SETTINGS.textureHeight },
    pricingSchema: { sidesPricing: { mode: form.sidesPricingMode, pricePerAdditionalSide: Number(form.extraSidePrice) || 0, wrapPrice: Number(form.fullWrapPrice) || 0 } },
    colors: products.find((product) => product.id === selectedId)?.colors,
    customizableParts: form.customizableParts,
    views: form.views.map((view) => ({
      id: view.id, name: view.name || 'Vista', mockupUrl: view.mockupUrl,
      printArea: { x: Number(view.x), y: Number(view.y), left: Number(view.x), top: Number(view.y), width: Number(view.width), height: Number(view.height), ...(view.shape !== 'rect' ? { shape: view.shape } : {}), ...(view.shape === 'rounded' ? { radius: Number(view.radius) } : {}), ...(parsePolygonForm(view.polygon) ? { polygon: parsePolygonForm(view.polygon) } : {}) },
      printArea3D: (() => { const area = normalizePrintArea(view.area3D); return { x: area.x, y: area.y, left: area.x, top: area.y, width: area.width, height: area.height, shape: area.shape, radius: area.radius, polygon: area.polygon, nodes: area.polygon }; })(),
      printAreaUnit: 'percent',
    })),
  }), [selectedId, form, products, printWidth, printHeight, localGLBUrl, designTemplate, panoramaPrintRange, panoramaPrintOffsetPercent]);
  const activePrintArea = activeView ? normalizePrintArea({ x: Number(activeView.x), y: Number(activeView.y), width: Number(activeView.width), height: Number(activeView.height), shape: activeView.shape, radius: Number(activeView.radius), polygon: parsePolygonForm(activeView.polygon) }) : null;
  const adminArea = activeView && activeArea3D && activePrintArea ? {
    // El arte nace en la zona 2D del editor; la zona 3D calibrada es el destino UV.
    left: activePrintArea.x * 8, top: activePrintArea.y * 8,
    width: activePrintArea.width * 8, height: activePrintArea.height * 8,
    canvasWidth: REFERENCE_WIDTH, canvasHeight: REFERENCE_HEIGHT,
    shape: activePrintArea.shape,
    radius: activePrintArea.radius,
    polygon: activePrintArea.polygon?.map((point) => ({ x: point.x * 8, y: point.y * 8 })),
    printArea3D: {
      x: activeArea3D.x, y: activeArea3D.y, width: activeArea3D.width, height: activeArea3D.height,
      shape: activeArea3D.shape, radius: activeArea3D.radius, polygon: activeArea3D.polygon,
    },
    viewIndex: activeIndex, viewCount: Math.max(1, form.views.length), viewId: activeView.id, viewName: activeView.name,
  } : null;
  const hasAssignedDesignForActiveView = Boolean(activeView && designTemplate?.viewIds.includes(activeView.id));
  const area3DAspectRatio = Number(form.textureWidth) / Math.max(1, Number(form.textureHeight) * Math.max(1, form.views.length));
  const productCategories = useMemo(() => [...new Set(products.map((product) => product.category.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es')), [products]);
  const filteredProducts = useMemo(() => products.filter((product) => {
    const search = productQuery.trim().toLocaleLowerCase('es');
    const searchable = `${product.name} ${product.category} ${(product.options ?? []).map((option) => `${option.name} ${option.values.map((value) => value.label).join(' ')}`).join(' ')}`.toLocaleLowerCase('es');
    const isPublished = product.publicationStatus !== 'draft';
    const statusMatches = productStatusFilter === 'all' || (productStatusFilter === 'published' ? isPublished : !isPublished);
    const setupMatches = productSetupFilter === 'all'
      || (productSetupFilter === 'variants' && (product.options ?? []).some((option) => option.values.length > 0))
      || (productSetupFilter === 'multiple-views' && product.views.length > 1)
      || (productSetupFilter === '3d' && Boolean(product.model3dUrl));
    return (!search || searchable.includes(search))
      && (productCategoryFilter === 'all' || (product.category.trim() || '__uncategorized__') === productCategoryFilter)
      && statusMatches && setupMatches;
  }), [products, productQuery, productCategoryFilter, productStatusFilter, productSetupFilter]);
  const toggleProductStatus = (product: Product) => {
    const isActive = product.isActive === false;
    updateProduct({ ...product, isActive });
    notify({ type: 'success', title: isActive ? 'Producto activado' : 'Producto pausado', message: product.name });
  };
  const togglePublicationStatus = (product: Product) => {
    const publicationStatus = product.publicationStatus === 'draft' ? 'published' : 'draft';
    updateProduct({ ...product, publicationStatus });
    notify({ type: 'success', title: publicationStatus === 'published' ? 'Producto publicado' : 'Producto volvió a borrador', message: product.name });
  };
  // Convierte el GLB elegido en el explorador en una URL temporal (blob:) para poder
  // proyectarlo sobre la malla 3D y calibrar la zona segura sin necesidad de una ruta
  // pública. Se revoca automáticamente al cambiar de archivo o desmontar el componente.
  useEffect(() => {
    if (!localGLBFile) {
      setLocalGLBUrl('');
      return;
    }
    const objectUrl = URL.createObjectURL(localGLBFile);
    setLocalGLBUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
      setLocalGLBUrl('');
    };
  }, [localGLBFile]);

  useEffect(() => { if (activeTab >= form.views.length) setActiveTab(Math.max(0, form.views.length - 1)); }, [activeTab, form.views.length]);
  useEffect(() => {
    let active = true;
    getAddons().then((items) => { if (active) { setAddonCatalog(items); setAddonCatalogError(''); } })
      .catch((error) => { console.error('No se pudo cargar el catálogo de extras:', error); if (active) setAddonCatalogError('No se pudo cargar el catálogo de extras.'); });
    return () => { active = false; };
  }, []);
  // Importa relaciones antiguas del catálogo a la lista canónica del producto
  // al abrir una ficha. Así editar otros campos no elimina extras ya asignados.
  useEffect(() => {
    if (!selectedId || addonCatalog.length === 0) return;
    const legacyIds = addonCatalog.filter((addon) => addon.applicableProducts?.includes(selectedId)).map((addon) => addon.id);
    if (!legacyIds.length) return;
    setForm((current) => {
      const mergedIds = [...new Set([...current.availableAddonIds, ...legacyIds])];
      return mergedIds.length === current.availableAddonIds.length ? current : { ...current, availableAddonIds: mergedIds };
    });
  }, [addonCatalog, selectedId]);
  useEffect(() => {
    const url = form.model3dUrl.trim();
    if (!url) {
      setMeshInspection({ status: 'idle', message: 'Sube un archivo .GLB válido para inspeccionar el modelo.', meshes: [] });
      return;
    }
    const requestId = ++meshInspectRequestRef.current;
    if (!/\.glb(?:$|[?#])/i.test(url) && !/^data:model\/gltf-binary/i.test(url)) {
      setMeshInspection({ status: 'error', message: 'Sube un archivo .GLB válido para inspeccionar el modelo.', meshes: [] });
      return;
    }
    setMeshInspection({ status: 'loading', message: 'Analizando geometría, materiales y coordenadas UV…', meshes: [] });
    const timeout = window.setTimeout(async () => {
      let inspectedScene: THREE.Object3D | null = null;
      try {
        const gltf = await new GLTFLoader().loadAsync(url);
        inspectedScene = gltf.scene;
        if (requestId !== meshInspectRequestRef.current) return;
        const meshes = inspectGLBMeshes(gltf.scene);
        setMeshInspection(meshes.length
          ? { status: 'success', message: `Se inspeccionaron ${meshes.length} ${meshes.length === 1 ? 'malla' : 'mallas'} del modelo.`, meshes }
          : { status: 'error', message: 'El GLB cargó, pero no contiene mallas. Sube un archivo .GLB válido para inspeccionarlo.', meshes: [] });
      } catch (error) {
        if (requestId === meshInspectRequestRef.current) {
          console.warn('[ADMIN] No se pudo inspeccionar el GLB indicado:', error);
          setMeshInspection({ status: 'error', message: 'No se pudo leer ese modelo. Verifica la URL y vuelve a cargar un archivo .GLB válido.', meshes: [] });
        }
      } finally {
        if (inspectedScene) disposeInspectedGLB(inspectedScene);
      }
    }, 500);
    return () => {
      window.clearTimeout(timeout);
      if (meshInspectRequestRef.current === requestId) meshInspectRequestRef.current += 1;
    };
  }, [form.model3dUrl]);

  const inspectLocalGLB = async (file?: File) => {
    if (!file) return;
    setLocalGLBFile(file);
    const requestId = ++meshInspectRequestRef.current;
    if (!file.name.toLowerCase().endsWith('.glb')) {
      setMeshInspection({ status: 'error', message: 'Selecciona un archivo con extensión .GLB.', meshes: [] });
      return;
    }
    setMeshInspection({ status: 'loading', message: `Analizando ${file.name}…`, meshes: [] });
    let inspectedScene: THREE.Object3D | null = null;
    try {
      const buffer = await file.arrayBuffer();
      const validationError = validateGLBArrayBuffer(buffer);
      if (validationError) {
        setMeshInspection({ status: 'error', message: validationError, meshes: [] });
        return;
      }
      const gltf = await new Promise<GLTF>((resolve, reject) => {
        new GLTFLoader().parse(buffer, '', resolve, reject);
      });
      inspectedScene = gltf.scene;
      if (requestId !== meshInspectRequestRef.current) return;
      const meshes = inspectGLBMeshes(gltf.scene);
      setMeshInspection(meshes.length
        ? { status: 'success', message: `${file.name}: ${meshes.length} ${meshes.length === 1 ? 'malla inspeccionada' : 'mallas inspeccionadas'}. El archivo se analiza localmente; configura una URL persistente para usarlo en la tienda.`, meshes }
        : { status: 'error', message: 'El GLB no contiene mallas. Selecciona un archivo válido para inspeccionarlo.', meshes: [] });
    } catch (error) {
      console.warn('[ADMIN] No se pudo inspeccionar el archivo GLB local:', error);
      if (requestId === meshInspectRequestRef.current) setMeshInspection({ status: 'error', message: 'No se pudo leer el archivo. Selecciona un archivo .GLB válido para inspeccionarlo.', meshes: [] });
    } finally {
      if (inspectedScene) disposeInspectedGLB(inspectedScene);
    }
  };
  const setField = (field: Exclude<keyof ProductForm, 'views' | 'options' | 'customizableParts' | 'catalogColors' | 'availableAddonIds' | 'hasMultipleSides' | 'volumeDiscounts' | 'sidesPricingMode'>, value: string) => {
    if (field === 'model3dUrl') setLocalGLBFile(null);
    setForm((current) => ({ ...current, [field]: value }));
  };
  const updateCatalogColor = (index: number, patch: Partial<CatalogDisplayColor>) => setForm((current) => ({ ...current, catalogColors: current.catalogColors.map((color, colorIndex) => colorIndex === index ? { ...color, ...patch } : color) }));
  const addCatalogColor = (color: CatalogDisplayColor) => setForm((current) => current.catalogColors.some((item) => item.color.toLowerCase() === color.color.toLowerCase()) ? current : { ...current, catalogColors: [...current.catalogColors, { ...color }] });
  const updateVolumeDiscount = (index: number, key: 'minQty' | 'discountPercentage', value: string) => setForm((current) => ({ ...current, volumeDiscounts: current.volumeDiscounts.map((tier, tierIndex) => tierIndex === index ? { ...tier, [key]: value } : tier) }));
  const addVolumeDiscount = () => setForm((current) => ({ ...current, volumeDiscounts: [...current.volumeDiscounts, { minQty: '', discountPercentage: '' }] }));
  const removeVolumeDiscount = (index: number) => setForm((current) => ({ ...current, volumeDiscounts: current.volumeDiscounts.filter((_, tierIndex) => tierIndex !== index) }));
  const isAddonSelectedForForm = (addon: Addon) => form.availableAddonIds.includes(addon.id);
  const toggleAvailableAddon = (id: string) => setForm((current) => ({ ...current, availableAddonIds: current.availableAddonIds.includes(id) ? current.availableAddonIds.filter((item) => item !== id) : [...current.availableAddonIds, id] }));
  const updateCustomizablePart = (index: number, patch: Partial<CustomizablePart>) => setForm((current) => ({ ...current, customizableParts: current.customizableParts.map((part, partIndex) => partIndex === index ? { ...part, ...patch } : part) }));
  const addCustomizablePart = () => setForm((current) => ({ ...current, customizableParts: [...current.customizableParts, { id: crypto.randomUUID(), label: '', meshName: '', defaultColor: '#cbd5e1', enabled: true, includeInPrint: false }] }));
  const setViewField = (index: number, field: keyof ProductViewForm, value: string) => setForm((current) => ({ ...current, views: current.views.map((view, viewIndex) => viewIndex === index ? { ...view, [field]: value } : view) }));
  const setViewPrintArea = (index: number, area: PrintArea) => setForm((current) => ({ ...current, views: current.views.map((view, viewIndex) => viewIndex !== index ? view : {
    ...view,
    x: String(area.x), y: String(area.y), width: String(area.width), height: String(area.height),
    shape: area.shape ?? 'rect', radius: String(area.radius ?? 25),
    polygon: area.polygon && area.polygon.length >= 3 ? JSON.stringify(area.polygon) : '',
    // La zona 3D sigue la 2D en tiempo real. El ajuste manual vuelve a estar
    // disponible desde este estado después de editar el marco azul.
    surfaceX: String(area.x), surfaceY: String(area.y), surfaceWidth: String(area.width), surfaceHeight: String(area.height),
    surfaceCustomized: false,
  }) }));
  const setViewArea3D = (index: number, area: PrintArea) => setForm((current) => ({
    ...current,
    views: current.views.map((view, viewIndex) => viewIndex === index
      ? { ...view, area3D: normalizePrintArea(area) }
      : view),
  }));
  const resetViewArea3DFrom2D = (index: number) => setForm((current) => ({
    ...current,
    views: current.views.map((view, viewIndex) => viewIndex === index
      ? {
        ...view,
        area3D: ensureEditableNodes({
          x: Number(view.x), y: Number(view.y), width: Number(view.width), height: Number(view.height),
          shape: view.shape, radius: Number(view.radius), polygon: parsePolygonForm(view.polygon),
        }),
      }
      : view),
  }));
  const handleReplicatePrintArea = (sourceViewId: string) => setForm((current) => {
    const sourceView = current.views.find((view) => view.id === sourceViewId);
    if (!sourceView) return current;
    const sourceArea3D = normalizePrintArea(sourceView.area3D);
    return {
      ...current,
      views: current.views.map((view) => view.id === sourceViewId ? view : ({
        ...view,
        x: sourceView.x,
        y: sourceView.y,
        width: sourceView.width,
        height: sourceView.height,
        shape: sourceView.shape,
        radius: sourceView.radius,
        polygon: sourceView.polygon,
        area3D: {
          ...sourceArea3D,
          polygon: sourceArea3D.polygon?.map((point) => ({ ...point })),
        },
      })),
    };
  });
  const handleAddView = () => setForm((current) => { const next = [...current.views, createViewForm(current.views.length)]; setActiveTab(next.length - 1); return { ...current, views: next }; });
  const removeView = (index: number) => setForm((current) => ({ ...current, views: current.views.filter((_, viewIndex) => viewIndex !== index) }));
  const resetForm = () => { setSelectedId(null); setForm(emptyForm()); setPanoramaPrintRange({ startPercent: 0, endPercent: 100 }); setPanoramaPrintOffsetPercent(0); setDesignTemplate(undefined); setCatalogCoverUrl(''); setCatalogCoverModelPlacement({ x: 0, y: 0, scale: 1 }); setCatalogCoverViewPose(undefined); setCatalogCoverForegroundPlacement({ x: 0, y: 0, scale: 1 }); setCatalogCoverSceneUrl(''); setCatalogCoverForegroundUrl(''); setCatalogSceneUrl(''); setCatalogModelPlacement({ x: 0, y: 0, scale: 1 }); setCatalogSceneLighting(DEFAULT_CATALOG_SCENE_LIGHTING); setCatalogSceneCameraOffset(0); setCatalogSceneModelRotation({ x: 0, y: 0, z: 0 }); setCatalogForegroundUrl(''); setCatalogForegroundPlacement({ x: 0, y: 0, scale: 1 }); setTemplateMessage(''); setLocalGLBFile(null); setMeshInspection({ status: 'idle', message: '', meshes: [] }); setActiveTab(0); setActiveProductFormTab('basics'); };
  const handleSelect = (product: Product) => { setSelectedId(product.id); setForm(toForm(product)); setPanoramaPrintRange(product.panoramaPrintRange ?? { startPercent: 0, endPercent: 100 }); setPanoramaPrintOffsetPercent(product.panoramaPrintOffsetPercent ?? 0); setDesignTemplate(product.designTemplate); setCatalogSceneUrl(product.catalogSceneUrl ?? (!product.catalogSceneUrl ? product.catalogCoverUrl ?? '' : '')); setCatalogCoverUrl(product.catalogSceneUrl ? product.catalogCoverUrl ?? '' : ''); setCatalogModelPlacement(product.catalogModelPlacement ?? { x: 0, y: 0, scale: 1 }); setCatalogSceneLighting({ ...DEFAULT_CATALOG_SCENE_LIGHTING, ...product.catalogSceneLighting }); setCatalogSceneCameraOffset(normalizeCameraAngle(product.catalogSceneCameraOffset ?? 0)); setCatalogSceneModelRotation(normalizeModelRotation(product.catalogSceneModelRotation)); setCatalogForegroundUrl(product.catalogForegroundUrl ?? ''); setCatalogForegroundPlacement(product.catalogForegroundPlacement ?? { x: 0, y: 0, scale: 1 }); setCatalogCoverModelPlacement(product.catalogCoverModelPlacement ?? product.catalogModelPlacement ?? { x: 0, y: 0, scale: 1 }); setCatalogCoverViewPose(product.catalogCoverViewPose); setCatalogCoverForegroundPlacement(product.catalogCoverForegroundPlacement ?? product.catalogForegroundPlacement ?? { x: 0, y: 0, scale: 1 }); setCatalogCoverSceneUrl(product.catalogCoverSceneUrl ?? product.catalogSceneUrl ?? ''); setCatalogCoverForegroundUrl(product.catalogCoverForegroundUrl ?? product.catalogForegroundUrl ?? ''); setTemplateMessage(''); setLocalGLBFile(null); setMeshInspection({ status: 'idle', message: '', meshes: [] }); setActiveTab(0); setActiveProductFormTab('basics'); };
  const importDesignTemplate = async () => {
    if (!selectedId) { setTemplateMessage('Guarda primero el producto para poder preparar su diseño base.'); return; }
    const draft = getDraft(selectedId);
    if (!draft) {
      console.warn('[catalog-design-debug] No hay borrador local para importar.', { productId: selectedId });
      setTemplateMessage('No hay un borrador de diseño guardado para este producto. Ábrelo en el editor, prepara el diseño y vuelve aquí.'); return;
    }
    console.info('[catalog-design-debug] Borrador encontrado.', JSON.stringify({
      productId: selectedId,
      draftViewIds: Object.keys(draft.views),
      adminViews: form.views.map(({ id, name }) => ({ id, name })),
      objectCounts: Object.fromEntries(Object.entries(draft.views).map(([viewId, serialized]) => {
        try { return [viewId, JSON.parse(serialized).length]; } catch { return [viewId, 'JSON inválido']; }
      })),
    }));
    const matchingViews = Object.fromEntries(form.views.flatMap((view) => {
      const serialized = draft.views[view.id];
      if (!serialized) return [];
      try {
        const parsed = JSON.parse(serialized);
        return Array.isArray(parsed) ? [[view.id, serialized]] : [];
      } catch { return []; }
    }));
    if (!Object.keys(matchingViews).length) {
      console.error('[catalog-design-debug] No coinciden los IDs de vista del borrador y del producto.', { draftViewIds: Object.keys(draft.views), adminViewIds: form.views.map((view) => view.id) });
      setTemplateMessage('El borrador no contiene diseños para las vistas actuales del producto. Revisa la consola: los IDs de vista no coinciden.');
      notify({ type: 'warning', title: 'No coinciden las vistas', message: 'El borrador no tiene diseños para las vistas configuradas en este producto.' });
      return;
    }
    const template = { schemaVersion: 1 as const, productId: selectedId, updatedAt: Date.now(), views: matchingViews, modelPoses: draft.modelPoses ?? {} };
    if (!await saveProductDesignTemplate(template)) { setTemplateMessage('No se pudo guardar en el almacenamiento local. Revisa el espacio disponible e inténtalo de nuevo.'); notify({ type: 'error', title: 'No se pudo importar el diseño', message: 'El almacenamiento local no pudo guardar la plantilla. Libera espacio e inténtalo de nuevo.' }); return; }
    console.info('[catalog-design-debug] Plantilla importada en IndexedDB.', JSON.stringify({ productId: selectedId, viewIds: Object.keys(matchingViews), updatedAt: template.updatedAt }));
    setDesignTemplate({ schemaVersion: 1, updatedAt: template.updatedAt, viewIds: Object.keys(matchingViews) });
    setTemplateMessage(`Diseño base importado para ${Object.keys(matchingViews).length} ${Object.keys(matchingViews).length === 1 ? 'vista' : 'vistas'}. Guarda el producto para conservarlo.`);
    notify({ type: 'success', title: 'Diseño base importado', message: `Se importaron ${Object.keys(matchingViews).length} vistas. Guarda el producto para conservarlo.` });
  };
  const handleDeleteProduct = (productId: string) => {
    const deletedProduct = products.find((product) => product.id === productId);
    removeProduct(productId);
    void deleteProductDesignTemplate(productId);
    if (selectedId === productId) resetForm();
    notify({ type: 'success', title: 'Producto eliminado', message: deletedProduct?.name });
  };
  const handleMockupFile = (file?: File) => {
    if (!file || !activeView || !file.type.startsWith('image/')) return;
    // Se comprime antes de guardar: los mockups en Base64 sin comprimir
    // agotan la cuota de localStorage y rompen la persistencia.
    compressImageFileToDataUrl(file)
      .then((dataUrl) => setViewField(activeIndex, 'mockupUrl', dataUrl))
      .catch((error) => console.error('❌ [ADMIN] Error al procesar el mockup:', error));
  };
  const handleReplaceMockup = () => fileInputRef.current?.click();
  const handleCatalogSceneFile = (file?: File) => {
    if (!file || !file.type.startsWith('image/')) return;
    compressImageFileToDataUrl(file, 1600, 0.82)
      .then((url) => { setCatalogSceneUrl(url); setCatalogCoverUrl(''); })
      .catch((error) => console.error('No se pudo procesar el fondo de escena del catálogo:', error));
  };
  const handleCatalogForegroundFile = (file?: File) => {
    if (!file || !file.type.startsWith('image/')) return;
    compressImageFileToDataUrl(file, 1600, 0.9, true)
      .then((url) => { setCatalogForegroundUrl(url); setCatalogCoverUrl(''); })
      .catch((error) => console.error('No se pudo procesar la capa frontal del catálogo:', error));
  };
  const updateCatalogModelPlacement = (field: 'x' | 'y' | 'scale', value: string) => {
    setCatalogModelPlacement((current) => ({ ...current, [field]: Number(value) || (field === 'scale' ? 1 : 0) }));
    setCatalogCoverUrl('');
  };
  const updateCatalogSceneLighting = (patch: Partial<typeof DEFAULT_CATALOG_SCENE_LIGHTING>) => {
    setCatalogSceneLighting((current) => ({ ...current, ...patch }));
    setCatalogCoverUrl('');
  };
  const updateCatalogSceneCameraOffset = (value: number) => {
    setCatalogSceneCameraOffset(normalizeCameraAngle(value));
    setCatalogCoverUrl('');
  };
  const updateCatalogSceneModelRotation = (axis: 'x' | 'y' | 'z', value: number) => {
    const angle = Math.max(0, Math.min(360, Number.isFinite(value) ? value : 0));
    setCatalogSceneModelRotation((current) => ({ ...current, [axis]: angle }));
    setCatalogCoverUrl('');
  };
  const updateCatalogForegroundPlacement = (field: 'x' | 'y' | 'scale', value: string) => {
    setCatalogForegroundPlacement((current) => ({ ...current, [field]: Number(value) || (field === 'scale' ? 1 : 0) }));
    setCatalogCoverUrl('');
  };
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const setupFee = Number(form.setupFee);
    const minimumQuantity = Number(form.minimumQuantity);
    const textureWidth = Number(form.textureWidth);
    const textureHeight = Number(form.textureHeight);
    const stockQuantity = Number(form.stockQuantity);
    const volumeDiscounts = form.volumeDiscounts.map((tier) => ({ minQty: Number(tier.minQty), discountPercentage: Number(tier.discountPercentage) }));
    if (!Number.isFinite(setupFee) || setupFee < 0) { notify({ type: 'warning', title: 'Revisa el cargo de preparación', message: 'Debe ser un monto igual o mayor a cero.' }); return; }
    if (!Number.isInteger(minimumQuantity) || minimumQuantity < 1) { notify({ type: 'warning', title: 'Revisa la cantidad mínima', message: 'Debe ser un número entero igual o mayor a uno.' }); return; }
    if (form.trackInventory && (!Number.isInteger(stockQuantity) || stockQuantity < 0)) { notify({ type: 'warning', title: 'Revisa el stock', message: 'Debe ser un número entero igual o mayor a cero.' }); return; }
    if (!Number.isInteger(textureWidth) || textureWidth < 1 || !Number.isInteger(textureHeight) || textureHeight < 1) { notify({ type: 'warning', title: 'Revisa la textura 3D', message: 'El ancho y alto deben ser enteros positivos.' }); return; }
    if (volumeDiscounts.some((tier) => !Number.isInteger(tier.minQty) || tier.minQty < 1 || !Number.isFinite(tier.discountPercentage) || tier.discountPercentage < 0 || tier.discountPercentage > 100)) { notify({ type: 'warning', title: 'Revisa los descuentos por volumen', message: 'Indica cantidades enteras y descuentos entre 0 y 100%.' }); return; }
    if (new Set(volumeDiscounts.map((tier) => tier.minQty)).size !== volumeDiscounts.length) { notify({ type: 'warning', title: 'Hay cantidades repetidas', message: 'Cada nivel de descuento debe tener una cantidad mínima distinta.' }); return; }
    if (form.views.some((view) => !view.mockupUrl.trim())) { notify({ type: 'warning', title: 'Falta un mockup', message: 'Agrega una imagen de mockup para cada vista.' }); return; }
    const invalidSurface = form.views.some((view) => {
      if (!view.surfaceCustomized) return false;
      const x = Number(view.surfaceX), y = Number(view.surfaceY);
      const width = Number(view.surfaceWidth), height = Number(view.surfaceHeight);
      return ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 100 || y + height > 100;
    });
    if (invalidSurface) { notify({ type: 'warning', title: 'Ajusta el panel 3D', message: 'Debe quedar dentro de la superficie indicada por el marco azul.' }); return; }
    if (form.customizableParts.length > 0 && !form.model3dUrl.trim()) { notify({ type: 'warning', title: 'Falta el modelo 3D', message: 'Configura la URL del GLB antes de guardar las mallas personalizables.' }); return; }
    if (form.customizableParts.some((part) => !part.label.trim() || !part.meshName.trim())) { notify({ type: 'warning', title: 'Completa las piezas 3D', message: 'Cada pieza necesita etiqueta y nombre exacto de malla.' }); return; }
    const meshNames = form.customizableParts.map((part) => part.meshName.trim().toLocaleLowerCase());
    if (new Set(meshNames).size !== meshNames.length) { notify({ type: 'warning', title: 'Hay mallas repetidas', message: 'Cada pieza personalizable debe usar un nombre de malla distinto.' }); return; }
    const printSurfaceCount = form.customizableParts.filter((part) => part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName)).length;
    if (printSurfaceCount > 1) { notify({ type: 'warning', title: 'Revisa la superficie imprimible', message: 'Marca una sola malla para definir el color base del archivo de impresión.' }); return; }
    const options = form.options.map((option) => ({ ...option, name: option.name.trim() || 'Opción', displayType: option.displayType ?? option.type, values: option.values.map((value) => ({ ...value, label: value.label.trim() || 'Variante', thumbnailUrl: value.thumbnailUrl?.trim() || undefined, mockupUrl: undefined, printArea: null, views: form.views.map((baseView) => { const configured = value.views?.find((view) => view.viewId === baseView.id); const baseArea = normalizePrintArea({ x: Number(baseView.x), y: Number(baseView.y), width: Number(baseView.width), height: Number(baseView.height), shape: baseView.shape, radius: Number(baseView.radius), polygon: parsePolygonForm(baseView.polygon) }); const printArea = configured?.printArea ? normalizePrintArea(configured.printArea) : baseArea; const printArea3D = serializePrintArea3D(configured?.printArea3D ?? baseView.area3D); const printSurface3D = configured?.printSurface3D ?? { x: Number(baseView.surfaceX), y: Number(baseView.surfaceY), width: Number(baseView.surfaceWidth), height: Number(baseView.surfaceHeight) }; return { viewId: baseView.id, name: baseView.name.trim() || 'Vista', mockupUrl: configured?.mockupUrl?.trim() || null, printArea, printArea3D, printSurface3D, printSurface3DMode: configured?.printSurface3DMode ?? (baseView.surfaceCustomized ? 'custom' as const : 'automatic' as const) }; }) })) }));
    const meshSettings: MeshSettings = { textureWidth, textureHeight };
    const optionsWithMeshSettings = options.map((option) => ({
      ...option,
      values: option.values.map((value) => {
        const hasPrintArea = Boolean(value.printArea) || Boolean(value.views?.some((view) => view.printArea));
        return hasPrintArea ? { ...value, meshSettings: value.meshSettings ?? meshSettings } : value;
      }),
    }));
    const customizableParts = form.customizableParts.map((part) => ({ ...part, label: part.label.trim(), meshName: part.meshName.trim(), defaultColor: part.defaultColor || '#cbd5e1', includeInPrint: part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName) }));
    const basePrice = Number(form.price);
    const discountPercentage = Math.min(90, Math.max(0, Number(form.discountPercentage) || 0));
    const productId = selectedId ?? crypto.randomUUID();
    const existingProduct = selectedId ? products.find((item) => item.id === selectedId) : undefined;
    const extraSidePrice = Math.max(0, Number(form.extraSidePrice) || 0);
    const fullWrapPrice = Math.max(0, Number(form.fullWrapPrice) || 0);
    const variantModifiers = options.flatMap((option) => option.values.map((value) => ({ variantId: value.id, priceDelta: value.priceModifier })));
    const product: Product = {
      id: productId,
      publicationStatus: existingProduct?.publicationStatus ?? (existingProduct ? 'published' : 'draft'),
      isActive: existingProduct?.isActive !== false,
      ...(catalogCoverUrl.trim() ? { catalogCoverUrl: catalogCoverUrl.trim() } : {}),
      ...(catalogCoverUrl.trim() ? { catalogCoverModelPlacement } : {}),
      ...(catalogCoverUrl.trim() && catalogCoverViewPose ? { catalogCoverViewPose } : {}),
      ...(catalogCoverUrl.trim() ? { catalogCoverForegroundPlacement } : {}),
      ...(catalogCoverUrl.trim() && catalogCoverSceneUrl ? { catalogCoverSceneUrl } : {}),
      ...(catalogCoverUrl.trim() && catalogCoverForegroundUrl ? { catalogCoverForegroundUrl } : {}),
      ...(catalogSceneUrl.trim() ? { catalogSceneUrl: catalogSceneUrl.trim() } : {}),
      ...(catalogSceneUrl.trim() ? { catalogModelPlacement: (() => {
        // La portada capturada y el visor dinámico del catálogo deben compartir
        // exactamente el mismo encuadre para que cambiar el color no altere el tamaño.
        const source = catalogCoverUrl.trim() ? catalogCoverModelPlacement : catalogModelPlacement;
        return {
          x: Math.max(-40, Math.min(40, source.x)),
          y: Math.max(-40, Math.min(40, source.y)),
          scale: Math.max(0.5, Math.min(4, source.scale)),
        };
      })() } : {}),
      ...(catalogSceneUrl.trim() ? { catalogSceneLighting, catalogSceneCameraOffset, catalogSceneModelRotation: normalizeModelRotation(catalogSceneModelRotation) } : {}),
      ...(catalogForegroundUrl.trim() ? { catalogForegroundUrl: catalogForegroundUrl.trim() } : {}),
      ...(catalogForegroundUrl.trim() ? { catalogForegroundPlacement: { x: Math.max(-40, Math.min(40, catalogForegroundPlacement.x)), y: Math.max(-40, Math.min(40, catalogForegroundPlacement.y)), scale: Math.max(0.5, Math.min(1.8, catalogForegroundPlacement.scale)) } } : {}),
      name: form.name.trim(),
      description: form.description.trim().slice(0, 180),
      price: basePrice,
      basePrice,
      trackInventory: form.trackInventory,
      stockQuantity: form.trackInventory ? stockQuantity : Math.max(0, Math.floor(Number(form.stockQuantity) || 0)),
      ...(discountPercentage > 0 ? { discountPercentage } : {}),
      category: form.category.trim(),
      canvasWidth: REFERENCE_WIDTH,
      canvasHeight: REFERENCE_HEIGHT,
      printWidthCm: printWidth || undefined,
      printHeightCm: printHeight || undefined,
      model3dUrl: form.model3dUrl.trim() || undefined,
      panoramaPrintRange: {
        startPercent: Math.max(0, Math.min(100, panoramaPrintRange.startPercent)),
        endPercent: Math.max(0, Math.min(100, panoramaPrintRange.endPercent)),
      },
      panoramaPrintOffsetPercent: ((panoramaPrintOffsetPercent % 100) + 100) % 100,
      meshSettings,
      catalogColors: form.catalogColors.map((color) => ({ name: color.name.trim() || 'Color personalizado', color: color.color })),
      pricingRules: { hasMultipleSides: form.hasMultipleSides, extraSidePrice, fullWrapPrice },
      pricingSchema: { variantModifiers, setupFee, minimumQuantity, volumeDiscounts, sidesPricing: { mode: form.sidesPricingMode, pricePerAdditionalSide: extraSidePrice, wrapPrice: fullWrapPrice } },
      availableAddonIds: form.availableAddonIds,
      customizableParts,
      options: optionsWithMeshSettings,
      // Al editar los datos generales no se deben perder los fondos, el encuadre
      // del modelo por vista ni la galería de revisión configurada desde su panel.
      ...(existingProduct?.masterPrintArea ? { masterPrintArea: existingProduct.masterPrintArea } : {}),
      ...(existingProduct?.reviewGallery ? { reviewGallery: existingProduct.reviewGallery } : {}),
      views: form.views.map((view) => {
        const name = view.name.trim() || 'Vista';
        const polygon = parsePolygonForm(view.polygon);
        const area3D = serializePrintArea3D(view.area3D);
        const x = cleanPercentage(Number(view.x) || 0);
        const y = cleanPercentage(Number(view.y) || 0);
        const previousView = existingProduct?.views.find((candidate) => candidate.id === view.id);
        return {
          id: view.id,
          name,
          label: name,
          mockupUrl: view.mockupUrl.trim(),
          ...(previousView?.sceneBackgroundUrl ? { sceneBackgroundUrl: previousView.sceneBackgroundUrl } : {}),
          ...(previousView?.scene3DPlacement ? { scene3DPlacement: previousView.scene3DPlacement } : {}),
          ...(previousView?.sceneForegroundUrl ? { sceneForegroundUrl: previousView.sceneForegroundUrl } : {}),
          ...(previousView?.sceneForegroundPlacement ? { sceneForegroundPlacement: previousView.sceneForegroundPlacement } : {}),
          ...(previousView?.sceneLighting ? { sceneLighting: previousView.sceneLighting } : {}),
          ...(previousView?.sceneCameraOffset !== undefined ? { sceneCameraOffset: previousView.sceneCameraOffset } : {}),
          printArea: {
            x,
            y,
            left: x,
            top: y,
            width: cleanPercentage(Number(view.width) || 0),
            height: cleanPercentage(Number(view.height) || 0),
            ...(view.shape !== 'rect' ? { shape: view.shape } : {}),
            ...(view.shape === 'rounded' ? { radius: cleanRadius(Number(view.radius)) } : {}),
            ...(polygon ? { polygon } : {}),
          },
          printAreaUnit: 'percent' as const,
          printArea3D: area3D,
          printSurface3DMode: view.surfaceCustomized ? 'custom' as const : 'automatic' as const,
          ...(view.surfaceCustomized ? { printSurface3D: { x: cleanPercentage(Number(view.surfaceX)), y: cleanPercentage(Number(view.surfaceY)), width: cleanPercentage(Number(view.surfaceWidth)), height: cleanPercentage(Number(view.surfaceHeight)) } } : {}),
        };
      }),
      ...(designTemplate && designTemplate.viewIds.length ? { designTemplate } : {}),
    };
    selectedId ? updateProduct(product) : addProduct(product);
    // Tras crear el borrador, conservarlo seleccionado para que los siguientes
    // guardados actualicen este mismo producto sin limpiar ni recargar el formulario.
    setSelectedId(productId);
    if (!designTemplate && existingProduct?.designTemplate) void deleteProductDesignTemplate(productId);
    try {
      await Promise.all(addonCatalog.map((addon) => {
        const nextApplicableProducts = form.availableAddonIds.includes(addon.id)
          ? [...new Set([...(addon.applicableProducts ?? []), productId])]
          : (addon.applicableProducts ?? []).filter((id) => id !== productId);
        if (nextApplicableProducts.length === (addon.applicableProducts ?? []).length && nextApplicableProducts.every((id, index) => id === addon.applicableProducts[index])) return Promise.resolve();
        return updateAddon(addon.id, { ...addon, applicableProducts: nextApplicableProducts });
      }));
    } catch (error) {
      console.error('No se pudieron sincronizar los extras asignados al producto:', error);
      notify({ type: 'warning', title: 'Producto guardado con un detalle', message: 'No se pudieron actualizar todos los extras vinculados. Revísalos antes de publicar.' });
    }
    if (form.name.trim()) notify({ type: 'success', title: existingProduct ? 'Producto actualizado' : 'Borrador creado', message: `${form.name.trim()} se guardó correctamente${existingProduct?.publicationStatus === 'draft' || !existingProduct ? ' como borrador' : ''}. El producto sigue abierto para que continúes editándolo.` });
  };

  const activeArea = activeView ? normalizePrintArea({ x: Number(activeView.x), y: Number(activeView.y), width: Number(activeView.width), height: Number(activeView.height), shape: activeView.shape, radius: Number(activeView.radius), polygon: parsePolygonForm(activeView.polygon) }) : null;
  return <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 lg:px-10">
    <div className="mx-auto max-w-screen-2xl">
      <header className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div><p className="text-sm font-semibold uppercase tracking-[0.16em] text-emerald-700">Administración de tienda</p><h1 className="mt-1 text-3xl font-semibold tracking-tight text-slate-950">Gestión de productos</h1><p className="mt-2 text-slate-600">Los productos nuevos se guardan como borrador. Previsualízalos y publícalos cuando estén listos.</p></div>
        <button type="button" onClick={() => { resetForm(); document.getElementById('product-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800"><Plus size={18} /> Crear nuevo producto</button>
      </header>
      <section className="mb-6 grid gap-4 sm:grid-cols-3">{[
        { label: 'Productos · publicados / borradores', value: `${products.filter((product) => product.publicationStatus !== 'draft').length} / ${products.filter((product) => product.publicationStatus === 'draft').length}` },
        { label: 'Vistas de producto', value: products.reduce((sum, product) => sum + product.views.length, 0) },
        { label: 'Variantes configuradas', value: products.reduce((sum, product) => sum + (product.options ?? []).reduce((count, option) => count + option.values.length, 0), 0) },
      ].map((stat, index) => <article key={stat.label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"><p className="text-sm text-slate-500">{stat.label}</p><p className={`mt-1 text-2xl font-semibold ${index === 0 ? 'text-emerald-700' : 'text-slate-900'}`}>{stat.value}</p></article>)}</section>
      <section className="mb-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4 sm:px-6"><div className="flex flex-wrap items-center justify-between gap-4"><div><h2 className="font-semibold text-slate-900">Catálogo de productos</h2><p className="mt-1 text-xs text-slate-500">{filteredProducts.length} de {products.length} {filteredProducts.length === 1 ? 'producto' : 'productos'} · {products.filter((product) => product.isActive !== false).length} activos</p></div><label className="relative w-full sm:w-72"><Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={productQuery} onChange={(event) => setProductQuery(event.target.value)} placeholder="Buscar nombre, categoría o variante…" aria-label="Buscar productos, categorías y variantes" className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" /></label></div><div className="mt-3 grid gap-2 sm:grid-cols-3"><label className="relative"><span className="sr-only">Filtrar por categoría</span><select value={productCategoryFilter} onChange={(event) => setProductCategoryFilter(event.target.value)} aria-label="Filtrar productos por categoría" className="w-full appearance-none rounded-lg border border-slate-300 bg-white px-3 py-2.5 pr-9 text-xs text-slate-700 outline-none focus:border-emerald-500"><option value="all">Todas las categorías</option><option value="__uncategorized__">Sin categoría</option>{productCategories.map((category) => <option key={category} value={category}>{category}</option>)}</select><ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" /></label><label className="relative"><span className="sr-only">Filtrar por estado</span><select value={productStatusFilter} onChange={(event) => setProductStatusFilter(event.target.value)} aria-label="Filtrar productos por estado" className="w-full appearance-none rounded-lg border border-slate-300 bg-white px-3 py-2.5 pr-9 text-xs text-slate-700 outline-none focus:border-emerald-500"><option value="all">Todos los estados</option><option value="published">Publicados</option><option value="draft">Borradores</option></select><ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" /></label><label className="relative"><span className="sr-only">Filtrar por configuración</span><select value={productSetupFilter} onChange={(event) => setProductSetupFilter(event.target.value)} aria-label="Filtrar por configuración del producto" className="w-full appearance-none rounded-lg border border-slate-300 bg-white px-3 py-2.5 pr-9 text-xs text-slate-700 outline-none focus:border-emerald-500"><option value="all">Cualquier configuración</option><option value="variants">Con variantes</option><option value="multiple-views">Con varias vistas</option><option value="3d">Con modelo 3D</option></select><ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" /></label></div>{(productQuery || productCategoryFilter !== 'all' || productStatusFilter !== 'all' || productSetupFilter !== 'all') && <button type="button" onClick={() => { setProductQuery(''); setProductCategoryFilter('all'); setProductStatusFilter('all'); setProductSetupFilter('all'); }} className="mt-2 text-[11px] font-semibold text-emerald-700 hover:underline">Limpiar filtros</button>}</div>
        {filteredProducts.length === 0 ? <div className="px-6 py-14 text-center"><p className="font-semibold text-slate-900">{products.length ? 'No encontramos productos' : 'Aún no hay productos'}</p><p className="mt-1 text-sm text-slate-500">{products.length ? 'Prueba otra búsqueda.' : 'Crea el primer producto para empezar tu catálogo.'}</p></div> : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left"><thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500"><tr>{['Producto', 'Categoría', 'Precio base', 'Configuración', 'Estado', 'Acciones'].map((heading) => <th key={heading} className="px-4 py-3 font-semibold first:pl-6 last:pr-6">{heading}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{filteredProducts.map((product) => { const variantCount = (product.options ?? []).reduce((count, option) => count + option.values.length, 0); return <tr key={product.id} className={`transition hover:bg-slate-50/70 ${selectedId === product.id ? 'bg-emerald-50/60' : ''}`}><td className="px-4 py-3 pl-6"><div className="flex items-center gap-3"><img src={product.views[0]?.mockupUrl} alt="" className="h-12 w-12 rounded-xl border border-slate-200 bg-slate-50 object-contain" /><div className="min-w-0"><p className="max-w-64 truncate font-semibold text-slate-900">{product.name}</p><p className="text-xs text-slate-500">{product.views.length} {product.views.length === 1 ? 'vista' : 'vistas'}</p></div></div></td><td className="px-4 py-3"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">{product.category || 'Sin categoría'}</span></td><td className="px-4 py-3 font-semibold tabular-nums text-slate-900">${product.price.toFixed(2)}</td><td className="px-4 py-3"><div className="flex flex-wrap gap-1.5"><span className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600">{product.views.length} vistas</span><span className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600">{variantCount} variantes</span></div></td><td className="px-4 py-3"><button type="button" role="switch" aria-checked={product.isActive !== false} aria-label={`${product.isActive === false ? 'Activar' : 'Desactivar'} ${product.name}`} onClick={() => toggleProductStatus(product)} className={`relative h-6 w-11 rounded-full transition ${product.isActive !== false ? 'bg-emerald-600' : 'bg-slate-300'}`}><span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${product.isActive !== false ? 'left-6' : 'left-1'}`} /></button><span className={`ml-2 text-xs font-medium ${product.isActive !== false ? 'text-emerald-700' : 'text-slate-500'}`}>{product.isActive !== false ? 'Activo' : 'Inactivo'}</span><button type="button" onClick={() => togglePublicationStatus(product)} className={`mt-2 block rounded-full px-2.5 py-1 text-[11px] font-semibold ${product.publicationStatus === 'draft' ? 'bg-amber-100 text-amber-800 hover:bg-amber-200' : 'bg-indigo-100 text-indigo-800 hover:bg-indigo-200'}`}>{product.publicationStatus === 'draft' ? 'Borrador · Publicar' : 'Publicado · Retirar'}</button></td><td className="px-4 py-3 pr-6"><div className="flex flex-wrap items-center gap-1"><Link href={`/?previewProduct=${encodeURIComponent(product.id)}#catalogo`} target="_blank" title={`Vista previa de catálogo: ${product.name}`} className="rounded-lg px-2 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-50">Catálogo</Link><Link href={`/producto/${product.id}${product.publicationStatus === 'draft' ? '?adminPreview=1' : ''}`} target="_blank" title={`Vista previa de ficha: ${product.name}`} className="rounded-lg px-2 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-50">Ficha</Link><Link href={`/editor/${product.id}${product.publicationStatus === 'draft' ? '?adminPreview=1' : ''}`} target="_blank" title={`Vista previa del editor: ${product.name}`} className="rounded-lg px-2 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-50">Editor</Link><button type="button" onClick={() => { handleSelect(product); document.getElementById('product-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} aria-label={`Editar ${product.name}`} title="Editar producto" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-emerald-700"><Pencil size={16} /></button><Link href={`/admin/products/${product.id}/review-gallery`} title="Fotos de la pestaña Revisar" aria-label={`Fotos de revisar de ${product.name}`} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-indigo-600"><Camera size={16} /></Link><button type="button" onClick={() => handleDeleteProduct(product.id)} aria-label={`Eliminar ${product.name}`} title="Eliminar producto" className="rounded-lg p-2 text-slate-500 hover:bg-red-50 hover:text-red-600"><Trash2 size={16} /></button></div></td></tr>; })}</tbody></table></div>}
      </section>
      <div id="product-form" className="scroll-mt-24"><div className="mb-4 flex items-end justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-700">{selectedId ? 'Edición de producto' : 'Nuevo producto'}</p><h2 className="mt-1 text-xl font-semibold text-slate-900">{selectedId ? form.name || 'Configura el producto' : 'Configura un producto'}</h2></div>{selectedId && <button type="button" onClick={resetForm} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Cancelar edición</button>}</div>
      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-6">
        <div className="space-y-6">
          <nav aria-label="Secciones de configuración del producto" className="sticky top-16 z-20 rounded-xl border border-slate-200 bg-white/95 p-2 shadow-sm backdrop-blur">
            <div className="flex gap-1 overflow-x-auto">
              {([
                { id: 'basics', label: 'Datos básicos', done: Boolean(form.name.trim() && form.category.trim() && form.price) },
                { id: 'pricing', label: 'Precios y extras', done: form.volumeDiscounts.length > 0 || form.availableAddonIds.length > 0 || form.hasMultipleSides },
                { id: 'model', label: 'Modelo 3D', done: Boolean(form.model3dUrl.trim() && form.customizableParts.length > 0) },
                { id: 'views', label: 'Vistas y zonas', done: form.views.length > 0 && form.views.every((view) => Boolean(view.mockupUrl.trim())) },
                { id: 'variants', label: 'Variantes', done: form.options.length > 0 },
                { id: 'template', label: 'Diseño base', done: Boolean(designTemplate?.viewIds.length) },
              ] as const).map((tab, index) => <button key={tab.id} type="button" onClick={() => setActiveProductFormTab(tab.id)} aria-current={activeProductFormTab === tab.id ? 'step' : undefined} className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold transition ${activeProductFormTab === tab.id ? 'bg-emerald-700 text-white shadow-sm' : 'text-slate-600 hover:bg-emerald-50 hover:text-emerald-800'}`}><span className={`grid h-5 w-5 place-items-center rounded-full text-[9px] ${activeProductFormTab === tab.id ? 'bg-white/15 text-white' : tab.done ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-400'}`}>{tab.done ? '✓' : index + 1}</span>{tab.label}</button>)}
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-500 transition-all duration-300" style={{ width: `${(({ basics: 1, pricing: 2, model: 3, views: 4, variants: 5, template: 6 } as const)[activeProductFormTab] / 6) * 100}%` }} /></div>
          </nav>
          {activeProductFormTab === 'basics' && (
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm"><div className="mb-5"><h2 className="text-lg font-semibold text-slate-900">Datos básicos</h2><p className="mt-1 text-sm text-slate-500">Información que verán tus clientes al elegir el producto.</p></div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><Field className="sm:col-span-2" label="Nombre del producto" value={form.name} onChange={(value) => setField('name', value)} required /><label className="sm:col-span-2 grid gap-1.5 text-sm font-medium text-slate-700"><span>Descripción corta para el catálogo</span><textarea value={form.description} maxLength={180} onChange={(event) => setField('description', event.target.value)} rows={3} placeholder="Describe brevemente el material, uso o característica principal…" className="w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" /><span className="text-right text-xs font-normal text-slate-400">{form.description.length}/180</span></label><Field label="Precio" type="number" min="0" step="0.01" value={form.price} onChange={(value) => setField('price', value)} required /><Field label="Descuento del producto (%)" type="number" min="0" max="90" step="1" value={form.discountPercentage} onChange={(value) => setField('discountPercentage', value)} placeholder="0" /><p className="-mt-2 text-xs text-slate-500 sm:col-span-2">Opcional. Un valor de 0 desactiva la oferta. El descuento se aplica al precio base; los extras y cargos de impresión conservan su precio.</p><Field label="Categoría" value={form.category} onChange={(value) => setField('category', value)} required /><Field label="Ancho físico de impresión (cm)" type="number" min="0.1" step="0.1" value={form.printWidthCm} onChange={(value) => setField('printWidthCm', value)} placeholder="20" /><Field label="Alto físico de impresión (cm)" type="number" min="0.1" step="0.1" value={form.printHeightCm} onChange={(value) => setField('printHeightCm', value)} placeholder="9" /><Field className="sm:col-span-2" label="Modelo 3D (ruta pública o URL .GLB)" value={form.model3dUrl} onChange={(value) => setField('model3dUrl', value)} placeholder="/models/termo.glb" /><div className="sm:col-span-2 grid grid-cols-2 gap-3"><Field label="Ancho de textura 3D" type="number" min="1" step="1" value={form.textureWidth} onChange={(value) => setField('textureWidth', value)} /><Field label="Alto de textura 3D" type="number" min="1" step="1" value={form.textureHeight} onChange={(value) => setField('textureHeight', value)} /><p className="col-span-2 text-xs text-slate-500">Predeterminado: 2048 × 512 px. El viewer ajusta la altura efectiva a la proporción real de la superficie UV del GLB.</p></div>
              <div className="sm:col-span-2 rounded-xl border border-emerald-100 bg-emerald-50/40 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-sm font-semibold text-slate-800">Colores visibles en el catálogo</h3><p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">Elige los colores que aparecerán debajo de este producto. Puedes reducir la cantidad, cambiar cada tono o añadir pasteles y colores personalizados.</p></div><span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-emerald-800">{form.catalogColors.length} {form.catalogColors.length === 1 ? 'color' : 'colores'}</span></div>
                {form.catalogColors.length > 0 ? <div className="mt-4 space-y-2">{form.catalogColors.map((color, index) => <div key={index} className="grid grid-cols-[48px_minmax(0,1fr)_minmax(105px,150px)_38px] items-center gap-2 rounded-lg border border-emerald-100 bg-white p-2"><input type="color" value={color.color} onChange={(event) => updateCatalogColor(index, { color: event.target.value })} aria-label={`Tono de ${color.name}`} className="h-9 w-11 cursor-pointer rounded-md border border-slate-200 bg-white p-1" /><input value={color.name} onChange={(event) => updateCatalogColor(index, { name: event.target.value })} aria-label={`Nombre del color ${index + 1}`} placeholder="Nombre del color" className="min-w-0 rounded-md border border-slate-200 px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-emerald-500" /><span className="truncate text-center font-mono text-[10px] text-slate-400">{color.color.toUpperCase()}</span><button type="button" onClick={() => setForm((current) => ({ ...current, catalogColors: current.catalogColors.filter((_, colorIndex) => colorIndex !== index) }))} aria-label={`Quitar color ${color.name}`} title="Quitar color" className="grid h-9 w-9 place-items-center rounded-md text-slate-400 transition hover:bg-red-50 hover:text-red-600"><Trash2 size={15} /></button></div>)}</div> : <p className="mt-4 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-4 text-center text-xs text-slate-500">No aparecerán muestras de color en este producto.</p>}
                <div className="mt-4 flex flex-wrap items-center gap-2"><button type="button" onClick={() => addCatalogColor({ name: 'Color personalizado', color: '#C8B6E2' })} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800"><Plus size={14} />Agregar color personalizado</button><span className="text-xs text-slate-500">Pasteles:</span>{PASTEL_COLOR_PRESETS.map((preset) => { const alreadyAdded = form.catalogColors.some((color) => color.color.toLowerCase() === preset.color.toLowerCase()); return <button key={preset.color} type="button" disabled={alreadyAdded} onClick={() => addCatalogColor(preset)} title={alreadyAdded ? `${preset.name} ya está en la lista` : `Añadir ${preset.name}`} aria-label={`Añadir color ${preset.name}`} className="h-7 w-7 rounded-full border-2 border-white shadow-sm ring-1 ring-slate-200 transition hover:scale-110 disabled:cursor-default disabled:opacity-45" style={{ backgroundColor: preset.color }} />; })}</div>
              </div>
              <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 p-4"><label className="flex cursor-pointer items-start gap-3"><input type="checkbox" checked={form.trackInventory} onChange={(event) => setForm((current) => ({ ...current, trackInventory: event.target.checked }))} className="mt-0.5 h-4 w-4 accent-emerald-600" /><span><span className="block text-sm font-semibold text-slate-800">Controlar existencias</span><span className="mt-1 block text-xs leading-5 text-slate-500">Actívalo para registrar las unidades disponibles. Déjalo apagado si fabricas bajo pedido.</span></span></label>{form.trackInventory && <div className="mt-3 max-w-sm"><Field label="Unidades en stock" type="number" min="0" step="1" value={form.stockQuantity} onChange={(value) => setField('stockQuantity', value)} required /><p className={`mt-2 text-xs font-medium ${Number(form.stockQuantity) <= 0 ? 'text-red-700' : Number(form.stockQuantity) <= 5 ? 'text-amber-700' : 'text-emerald-700'}`}>{!Number.isFinite(Number(form.stockQuantity)) || form.stockQuantity === '' ? 'Indica una cantidad válida.' : Number(form.stockQuantity) <= 0 ? 'Sin existencias' : Number(form.stockQuantity) <= 5 ? `Quedan pocas unidades: ${Math.floor(Number(form.stockQuantity))}` : 'Existencias suficientes'}</p></div>}</div>
            </div>
          </section>
          )}
          {activeProductFormTab === 'pricing' && (
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-5"><h2 className="text-lg font-semibold text-slate-900">Precios por caras y extras</h2><p className="mt-1 text-sm text-slate-500">Define los cargos adicionales y qué acabados puede elegir el cliente para este producto.</p></div>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-4"><input type="checkbox" checked={form.hasMultipleSides} onChange={(event) => setForm((current) => ({ ...current, hasMultipleSides: event.target.checked }))} className="mt-0.5 h-4 w-4 accent-emerald-600" /><span><span className="block text-sm font-semibold text-slate-800">Permite impresión en varias caras o cobertura 360°</span><span className="mt-1 block text-xs text-slate-500">Activa esta opción si el cliente puede personalizar más de una cara.</span></span></label>
            <label className="mt-4 block text-sm font-medium text-slate-700">Modo de precios por caras<select value={form.sidesPricingMode} onChange={(event) => setForm((current) => ({ ...current, sidesPricingMode: event.target.value as ProductForm['sidesPricingMode'] }))} disabled={!form.hasMultipleSides} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-emerald-500 disabled:bg-slate-100"><option value="per_side">Cobrar cada cara adicional</option><option value="wrap">Priorizar cobertura 360°</option></select></label>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Precio por cara adicional ($)" type="number" min="0" step="0.01" value={form.extraSidePrice} onChange={(value) => setField('extraSidePrice', value)} disabled={!form.hasMultipleSides} placeholder="4.00" />
              <Field label="Precio adicional por cobertura 360° ($)" type="number" min="0" step="0.01" value={form.fullWrapPrice} onChange={(value) => setField('fullWrapPrice', value)} disabled={!form.hasMultipleSides} placeholder="6.00" />
            </div>
            <div className="mt-5 grid gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2">
              <Field label="Cargo fijo de preparación por pedido ($)" type="number" min="0" step="0.01" value={form.setupFee} onChange={(value) => setField('setupFee', value)} placeholder="15.00" />
              <Field label="Cantidad mínima de pedido" type="number" min="1" step="1" value={form.minimumQuantity} onChange={(value) => setField('minimumQuantity', value)} placeholder="1" />
            </div>
            <section className="mt-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-semibold text-slate-800">Descuentos por volumen</h3><p className="mt-1 text-xs text-slate-500">El editor aplicará el descuento del nivel más alto alcanzado.</p></div><button type="button" onClick={addVolumeDiscount} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"><Plus size={14} /> Agregar nivel</button></div>
              {form.volumeDiscounts.length === 0 ? <p className="rounded-lg border border-dashed border-slate-300 bg-white px-3 py-4 text-center text-xs text-slate-500">Sin descuentos por cantidad configurados.</p> : <div className="space-y-2">{form.volumeDiscounts.map((tier, index) => <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 rounded-lg bg-white p-2"><Field label="Desde piezas" type="number" min="1" step="1" value={tier.minQty} onChange={(value) => updateVolumeDiscount(index, 'minQty', value)} placeholder="50" /><Field label="Descuento (%)" type="number" min="0" max="100" step="0.1" value={tier.discountPercentage} onChange={(value) => updateVolumeDiscount(index, 'discountPercentage', value)} placeholder="15" /><button type="button" onClick={() => removeVolumeDiscount(index)} aria-label="Eliminar nivel de descuento" className="mb-1 rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 size={16} /></button></div>)}</div>}
            </section>
            <fieldset className="mt-6 border-t border-slate-100 pt-5">
              <legend className="text-sm font-semibold text-slate-800">Acabados y extras disponibles</legend>
              <p className="mb-3 mt-1 text-xs text-slate-500">Selecciona los extras del catálogo que se ofrecerán con este producto.</p>
              {addonCatalogError && <p role="alert" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{addonCatalogError}</p>}
              {addonCatalog.length ? <div className="grid gap-2 sm:grid-cols-2">{addonCatalog.map((addon) => <label key={addon.id} className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm ${isAddonSelectedForForm(addon) ? 'border-emerald-300 bg-emerald-50/60' : 'border-slate-200 hover:bg-slate-50'}`}><input type="checkbox" checked={isAddonSelectedForForm(addon)} onChange={() => toggleAvailableAddon(addon.id)} className="mt-0.5 h-4 w-4 accent-emerald-600" /><span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className="font-medium text-slate-800">{addon.name}</span><span className="shrink-0 text-xs font-semibold text-emerald-700">+${addon.price.toFixed(2)}</span></span><span className="mt-1 block text-xs text-slate-500">{addon.appliesTo === 'side' ? 'Por cara' : addon.appliesTo === 'canvas' ? 'Área de diseño' : 'Producto completo'}{addon.perSide ? ' · cargo por cada cara' : ''}{!addon.isActive ? ' · inactivo' : ''}</span></span></label>)}</div> : <p className="rounded-lg bg-slate-50 px-3 py-4 text-sm text-slate-500">No hay extras en el catálogo. Puedes crearlos en Administración → Acabados y extras.</p>}
            </fieldset>
          </section>
          )}
          {activeProductFormTab === 'model' && (
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold text-slate-900">Configuración de mallas 3D personalizables</h2><p className="mt-1 max-w-xl text-sm text-slate-500">Agrega una opción por cada malla que el cliente podrá colorear. El nombre debe coincidir exactamente con el nodo Mesh del GLB.</p></div><button type="button" onClick={addCustomizablePart} disabled={!form.model3dUrl.trim() && detectedMeshNames.length === 0} className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"><Plus size={15} /> Agregar pieza</button></div>
            {!form.model3dUrl.trim() && detectedMeshNames.length === 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Agrega la ruta del GLB o selecciona un archivo local para detectar sus mallas. Para guardar, necesitarás una ruta persistente.</p>}
            {form.customizableParts.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">Sin piezas configuradas. El panel de colores se ocultará al cliente.</p> : <div className="space-y-3">{form.customizableParts.map((part, index) => {
              const meshIsDetected = detectedMeshNames.includes(part.meshName);
              return <div key={part.id} className="grid grid-cols-1 items-end gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1.2fr_auto_auto_auto_auto]">
                <Field label="Etiqueta visible" value={part.label} onChange={(value) => updateCustomizablePart(index, { label: value })} placeholder="Color del asa" />
                <label className="grid min-w-0 gap-1.5 text-sm font-medium text-slate-700"><span>Malla del GLB</span><select value={meshIsDetected ? part.meshName : '__manual__'} onChange={(event) => { if (event.target.value !== '__manual__') updateCustomizablePart(index, { meshName: event.target.value, includeInPrint: isLikelyPrintSurfaceMesh(event.target.value) }); }} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-100"><option value="__manual__">{detectedMeshNames.length ? 'Escribir nombre manualmente…' : 'Sin mallas detectadas · escribir nombre'}</option>{detectedMeshNames.map((name) => <option key={name} value={name}>{name}</option>)}</select>{!meshIsDetected && <input value={part.meshName} onChange={(event) => updateCustomizablePart(index, { meshName: event.target.value, includeInPrint: isLikelyPrintSurfaceMesh(event.target.value) })} placeholder="Nombre exacto, ej. mesh_handle" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-normal text-slate-900 outline-none focus:border-violet-500" />}</label>
                <label className="grid gap-1.5 text-sm font-medium text-slate-700"><span>Color inicial</span><input type="color" value={part.defaultColor} onChange={(event) => updateCustomizablePart(index, { defaultColor: event.target.value })} aria-label={`Color inicial para ${part.label || 'pieza'}`} className="h-10 w-full cursor-pointer rounded-lg border border-slate-300 bg-white p-1 sm:w-14" /></label>
                <label className="flex h-10 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700"><input type="checkbox" checked={part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName)} onChange={(event) => updateCustomizablePart(index, { includeInPrint: event.target.checked })} className="h-4 w-4 accent-violet-600" />Incluir en impresión</label>
                <label className="flex h-10 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700"><input type="checkbox" checked={part.enabled !== false} onChange={(event) => updateCustomizablePart(index, { enabled: event.target.checked })} className="h-4 w-4 accent-violet-600" />Permitir al cliente</label>
                <button type="button" onClick={() => setForm((current) => ({ ...current, customizableParts: current.customizableParts.filter((_, partIndex) => partIndex !== index) }))} aria-label={`Eliminar ${part.label || 'pieza'}`} title="Eliminar pieza" className="inline-flex h-10 items-center justify-center rounded-lg border border-red-200 bg-white px-3 text-red-600 hover:bg-red-50"><Trash2 size={16} /></button>
              </div>;
            })}</div>}
            <div className="mt-3 flex gap-2 rounded-lg border border-violet-100 bg-violet-50 px-3 py-2.5 text-xs text-violet-800"><Info className="mt-0.5 shrink-0" size={15} /><span>“Incluir en impresión” aplica este color como base del archivo impreso bajo el diseño. Actívalo solo en la superficie que se imprime, como el cuerpo de una taza o tela; déjalo apagado para asas y piezas separadas. Los nombres comunes de malla imprimible se marcan automáticamente, y puedes cambiarlos.</span></div>
          </section>
          )}
          {activeProductFormTab === 'views' && (
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm"><div className="mb-5"><h2 className="text-lg font-semibold text-slate-900">Vistas del producto</h2><p className="mt-1 text-sm text-slate-500">Configura el mockup 2D y calibra de forma independiente la faja UV de cada cara.</p></div>
            <div className="mb-5 flex gap-2 overflow-x-auto border-b border-slate-200"><div className="flex min-w-max gap-2">{form.views.map((view, index) => <button key={view.id} type="button" onClick={() => { setActiveTab(index); console.log('🔍 [EDITOR - VISTA ACTIVA]:', { id: view.id, name: view.name }); }} className={`border-b-2 px-4 py-2 text-sm font-medium transition-colors ${activeIndex === index ? 'border-emerald-600 font-semibold text-emerald-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>{view.name || `Vista ${index + 1}`}</button>)}<button type="button" onClick={handleAddView} className="flex items-center gap-1 px-2 text-xs font-medium text-emerald-600 hover:underline"><Plus size={14} /> Agregar vista</button></div></div>
            <div className="grid grid-cols-1 gap-4 border-b border-slate-100 pb-5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <input ref={modelFileInputRef} type="file" accept=".glb,model/gltf-binary" className="sr-only" onChange={(event) => { void inspectLocalGLB(event.target.files?.[0]); event.currentTarget.value = ''; }} />
                <button type="button" onClick={() => modelFileInputRef.current?.click()} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:border-violet-300 hover:bg-violet-50"><Upload size={16} /> Seleccionar GLB para inspeccionar</button>
                <p className="mt-1.5 text-xs text-slate-500">El archivo se analiza localmente. Para usarlo en la tienda, también configura una URL o ruta pública arriba.</p>
                <p role="status" className={`mt-2 text-xs ${meshInspection.status === 'error' ? 'text-red-600' : meshInspection.status === 'success' ? 'text-emerald-700' : meshInspection.status === 'loading' ? 'text-violet-700' : 'text-slate-500'}`}>{meshInspection.message || 'Sube un archivo .GLB válido para inspeccionar sus mallas y UV.'}</p>
                {detectedMeshNames.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{detectedMeshNames.map((name) => <span key={name} className="rounded-full border border-violet-200 bg-violet-50 px-2 py-1 font-mono text-[10px] text-violet-800">{name}</span>)}</div>}
              </div>
              <div className="sm:col-span-2">{activeArea3D && adminArea && adminPreviewProduct.model3dUrl
                ? <div className="rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-xs text-sky-800">La vista 3D de calibración aparece abajo para evitar abrir dos visores WebGL al mismo tiempo.</div>
                : <GLBModelPreview url={form.model3dUrl} file={localGLBFile} />}</div>
              {meshInspection.meshes.length > 0 && <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="mb-3"><h3 className="text-sm font-semibold text-slate-800">Diagnóstico de mallas y UV</h3><p className="mt-1 text-xs text-slate-500">Las UV convierten la superficie 3D en coordenadas de textura. Islas apiladas pueden repetir el diseño.</p></div>
                <div className="space-y-2">{meshInspection.meshes.map((mesh, index) => <details key={`${mesh.name}-${index}`} className="rounded-lg border border-slate-200 bg-white p-3" open={meshInspection.meshes.length <= 2}>
                  <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2"><span className="font-mono text-xs font-semibold text-slate-800">{mesh.name}</span><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${mesh.uvCount ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{mesh.uvCount ? 'UV presentes' : 'Sin UV'}</span></summary>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[11px] sm:grid-cols-3">
                    <div><dt className="text-slate-400">Vértices / triángulos</dt><dd className="font-medium text-slate-700">{mesh.vertexCount.toLocaleString()} / {mesh.triangleCount.toLocaleString()}</dd></div>
                    <div><dt className="text-slate-400">Tamaño local de malla</dt><dd className="font-medium text-slate-700">{mesh.dimensions}</dd></div>
                    <div><dt className="text-slate-400">Material</dt><dd className="truncate font-medium text-slate-700" title={mesh.materialNames.join(', ')}>{mesh.materialNames.join(', ') || '—'}</dd></div>
                    <div><dt className="text-slate-400">UV: coordenadas / rango</dt><dd className="font-medium text-slate-700">{mesh.uvCount.toLocaleString()} · {mesh.uvRange ?? '—'}</dd></div>
                    <div><dt className="text-slate-400">UV fuera de 0–1</dt><dd className={`font-semibold ${mesh.uvOutsideCount ? 'text-amber-700' : 'text-emerald-700'}`}>{mesh.uvOutsideCount.toLocaleString()} vértices</dd></div>
                    <div><dt className="text-slate-400">Triángulos UV idénticos</dt><dd className={`font-semibold ${mesh.overlappingUvTriangles ? 'text-amber-700' : 'text-emerald-700'}`}>{mesh.overlappingUvTriangles.toLocaleString()} posibles solapamientos</dd></div>
                  </dl>
                </details>)}</div>
                <p className="mt-3 text-[10px] leading-5 text-slate-500">El detector marca triángulos UV exactamente repetidos como señal de islas apiladas. La revisión definitiva de solapamientos, orientación frontal/trasera y zona física de impresión se realiza en el editor UV de Blender.</p>
              </div>}
            </div>
            <div className="mt-4 flex gap-2 rounded-lg border border-sky-100 bg-sky-50 px-3 py-2.5 text-xs text-sky-800"><Info className="mt-0.5 shrink-0" size={15} /><span>Salida estimada a 300 DPI: <strong>{printWidth && printHeight ? `${pixelsWidth.toLocaleString()} × ${pixelsHeight.toLocaleString()} px` : 'indica ancho y alto'}</strong>.</span></div>
            {activeView && <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
              <div className="min-w-0 space-y-4">
                <Field label="Nombre de la vista" value={activeView.name} onChange={(value) => setViewField(activeIndex, 'name', value)} required />
                <div><span className="mb-1.5 block text-sm font-medium text-slate-700">Mockup de la vista</span><input ref={fileInputRef} type="file" accept="image/*" className="sr-only" onChange={(event) => { handleMockupFile(event.target.files?.[0]); event.currentTarget.value = ''; }} />
                  {activeView.mockupUrl ? <div className="group relative overflow-hidden rounded-lg border border-slate-200"><img src={activeView.mockupUrl} alt="Mockup" className="h-32 w-full bg-slate-50 object-contain" /><div className="absolute inset-0 flex items-center justify-center bg-slate-900/40 opacity-0 transition-opacity group-hover:opacity-100"><button type="button" onClick={handleReplaceMockup} className="rounded-md bg-white px-3 py-1.5 text-xs font-medium text-slate-800 shadow">Cambiar imagen</button></div></div> : <button type="button" onClick={handleReplaceMockup} className="group flex w-full items-center gap-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3 text-left transition hover:border-emerald-400 hover:bg-emerald-50/40"><span className="flex h-16 w-16 items-center justify-center rounded-lg bg-white text-slate-400 shadow-sm"><Camera size={23} /></span><span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-slate-700">Subir mockup</span><span className="mt-1 block text-xs text-slate-500">PNG, JPG o WebP · se mostrará en la vista previa</span></span><Upload size={18} className="text-emerald-600" /></button>}</div>
                <Field label="O pega una URL o ruta del mockup" value={activeView.mockupUrl.startsWith('data:') ? '' : activeView.mockupUrl} onChange={(value) => setViewField(activeIndex, 'mockupUrl', value)} placeholder="/mockups/playera-frente.png" />
                <div className="rounded-xl border border-slate-200 bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] [background-size:16px_16px] p-3"><div className="mb-2 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold text-slate-800">Configuración 2D · Zona segura</p>{form.views.length > 1 && <button type="button" onClick={() => handleReplicatePrintArea(activeView.id)} title="Copiar las dimensiones de esta zona segura (2D y 3D) a las demás vistas" className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-600 transition-colors hover:bg-blue-100"><Copy size={14} />Replicar Zona Segura a todas las vistas</button>}</div>{activeArea ? <MockupAreaPicker mockupUrl={activeView.mockupUrl} initialPrintArea={activeArea} onChange={(area) => setViewPrintArea(activeIndex, area)} /> : null}</div>
                {activeArea && <p className="text-center text-xs text-slate-500">Zona segura: <span className="font-semibold text-slate-700">{activeArea.width}% × {activeArea.height}%</span> del mockup.</p>}
                {form.views.length > 1 && <button type="button" onClick={() => removeView(activeIndex)} className="inline-flex items-center gap-1.5 text-sm font-medium text-red-600 hover:text-red-700"><Trash2 size={16} /> Eliminar esta vista</button>}
              </div>
              <div className="min-w-0 space-y-4">
                {activeArea3D && <div className="space-y-3 rounded-xl border border-sky-200 bg-white p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-semibold text-slate-800">Proyección 3D · {activeView.name || `Vista ${activeIndex + 1}`}</h3><p className="mt-1 text-xs text-slate-500">Edita los nodos de la faja plana; esta calibración se guarda por vista.</p></div><button type="button" onClick={() => resetViewArea3DFrom2D(activeIndex)} className="text-xs font-semibold text-sky-700 underline underline-offset-2 hover:text-sky-900">Volver a usar zona 2D</button></div>
                  <div><PrintArea3DEditor viewName={activeView.name || `Vista ${activeIndex + 1}`} area={activeArea3D} aspectRatio={1} mockupUrl={activeView.mockupUrl} onChange={(area) => setViewArea3D(activeIndex, area)} /></div>
                  <div className={`grid gap-3 ${form.views.length > 1 && form.model3dUrl.trim() ? 'xl:grid-cols-[minmax(0,1fr)_260px]' : ''}`}>
                    <div className="h-[420px] min-h-[350px] overflow-hidden rounded-xl border border-slate-200 bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] [background-size:16px_16px] p-2">{adminArea && adminPreviewProduct.model3dUrl ? <Product3DViewer product={adminPreviewProduct} componentColors={Object.fromEntries(form.customizableParts.map((part) => [part.meshName, part.defaultColor]))} enabledMeshNames={form.customizableParts.filter((part) => part.enabled !== false).map((part) => part.meshName)} showSafeAreaGuide showSafeAreaInPanorama safeArea={adminArea} activeViewIndex={activeIndex} activeViewName={activeView.name} /> : <div className="grid h-full place-items-center rounded-lg bg-slate-50 px-6 text-center text-xs text-slate-500">{localGLBFile ? 'El archivo local ya se inspeccionó arriba. Agrega su ruta pública para proyectarlo sobre la malla y guardarlo en la tienda.' : 'Selecciona un archivo .GLB en «Vistas y zonas» o indica una ruta pública para proyectar sobre la malla 3D.'}</div>}</div>
                    {form.views.length > 1 && form.model3dUrl.trim() && <div className="flex flex-col justify-center rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                      <h3 className="text-sm font-semibold leading-5 text-slate-900">Tramo imprimible 360°</h3><p className="mt-1 text-xs leading-5 text-slate-600">Ajusta los límites mientras observas las marcas en el modelo. Las áreas rayadas del lienzo quedan sin impresión.</p>
                      <div className="mt-4 h-5 overflow-hidden rounded-full border border-slate-300 bg-[repeating-linear-gradient(135deg,#d1d5db_0px,#d1d5db_5px,#f8fafc_5px,#f8fafc_10px)]"><div className="h-full rounded-sm bg-emerald-500/80" style={{ marginLeft: `${panoramaPrintRange.startPercent}%`, width: `${panoramaPrintRange.endPercent - panoramaPrintRange.startPercent}%` }} /></div>
                      <label className="mt-5 grid gap-2 text-xs font-semibold text-slate-700"><span className="flex justify-between gap-2"><span>Inicio</span><span className="tabular-nums">{panoramaPrintRange.startPercent}%</span></span><input aria-label="Inicio de impresión panorámica" type="range" min="0" max={Math.max(0, panoramaPrintRange.endPercent - 2)} step="0.5" value={panoramaPrintRange.startPercent} onChange={(event) => setPanoramaPrintRange((current) => ({ ...current, startPercent: Number(event.target.value) }))} className="w-full accent-emerald-600" /></label>
                      <label className="mt-4 grid gap-2 text-xs font-semibold text-slate-700"><span className="flex justify-between gap-2"><span>Cierre</span><span className="tabular-nums">{panoramaPrintRange.endPercent}%</span></span><input aria-label="Fin de impresión panorámica" type="range" min={Math.min(100, panoramaPrintRange.startPercent + 2)} max="100" step="0.5" value={panoramaPrintRange.endPercent} onChange={(event) => setPanoramaPrintRange((current) => ({ ...current, endPercent: Number(event.target.value) }))} className="w-full accent-emerald-600" /></label>
                      <label className="mt-5 grid gap-2 text-xs font-semibold text-slate-700"><span className="flex justify-between gap-2"><span>Orientación alrededor del producto</span><span className="tabular-nums">{panoramaPrintOffsetPercent}%</span></span><input aria-label="Girar diseño y límites alrededor del producto" type="range" min="0" max="100" step="1" value={panoramaPrintOffsetPercent} onChange={(event) => setPanoramaPrintOffsetPercent(Number(event.target.value))} className="w-full accent-violet-600" /><span className="font-normal leading-5 text-slate-500">Gira el diseño y los límites juntos hasta alinear el cierre con el asa.</span></label>
                      <p className="mt-3 text-[11px] leading-5 text-slate-500">El área verde imprime. Las franjas grises indican el comienzo y el cierre. Gira el modelo para comprobar su posición.</p>
                    </div>}
                  </div>
                </div>}
              </div>
            </div>}
          </section>
          )}
          {activeProductFormTab === 'variants' && <AdminProductOptionsForm options={form.options} baseViews={baseViews} onChange={(options) => setForm((current) => ({ ...current, options }))} />}
          {activeProductFormTab === 'template' && <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-5"><h2 className="text-lg font-semibold text-slate-900">Diseño base del catálogo</h2><p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">Sube la escena y aquí verás el modelo 3D con el diseño aplicado. Guarda esa vista como portada optimizada para la página principal; el diseño seguirá editable por capas.</p></div>
            <div className="mb-4 rounded-xl border border-violet-200 bg-violet-50/50 p-4"><h3 className="text-sm font-semibold text-slate-800">Fondo de escena</h3><p className="mt-1 text-xs leading-5 text-slate-500">Sube el ambiente sin el producto. El modelo y el diseño se componen encima.</p><input ref={catalogSceneInputRef} type="file" accept="image/*" className="sr-only" onChange={(event) => { handleCatalogSceneFile(event.target.files?.[0]); event.currentTarget.value = ''; }} />{catalogSceneUrl ? <div className="mt-3 flex items-center gap-3"><img src={catalogSceneUrl} alt="Fondo de escena" className="h-20 w-32 rounded-lg border border-slate-200 bg-white object-cover" /><button type="button" onClick={() => catalogSceneInputRef.current?.click()} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700">Cambiar fondo</button><button type="button" onClick={() => { setCatalogSceneUrl(''); setCatalogCoverUrl(''); }} className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700">Quitar</button></div> : <button type="button" onClick={() => catalogSceneInputRef.current?.click()} className="mt-3 inline-flex items-center gap-2 rounded-lg border border-dashed border-violet-300 bg-white px-3 py-2.5 text-sm font-semibold text-violet-700"><Upload size={15} /> Subir fondo de escena</button>}<div className="mt-3 max-w-xl"><Field label="O pega la URL/ruta del fondo" value={catalogSceneUrl.startsWith('data:') ? '' : catalogSceneUrl} onChange={(value) => { setCatalogSceneUrl(value); setCatalogCoverUrl(''); }} placeholder="/scenes/taza-manos-fondo.webp" /></div></div>
            <div className="mb-6 rounded-xl border border-sky-200 bg-sky-50/50 p-4"><h3 className="text-sm font-semibold text-slate-800">Capa frontal transparente (opcional)</h3><p className="mt-1 text-xs leading-5 text-slate-600">Sube un PNG o WebP transparente con los dedos/mano que deben quedar delante del producto. Usa las mismas dimensiones y encuadre que el fondo.</p><input ref={catalogForegroundInputRef} type="file" accept="image/png,image/webp" className="sr-only" onChange={(event) => { handleCatalogForegroundFile(event.target.files?.[0]); event.currentTarget.value = ''; }} />{catalogForegroundUrl ? <div className="mt-3 flex flex-wrap items-center gap-3"><img src={catalogForegroundUrl} alt="Capa frontal transparente" className="h-20 w-32 rounded-lg border border-slate-200 bg-[linear-gradient(45deg,#e2e8f0_25%,transparent_25%,transparent_75%,#e2e8f0_75%),linear-gradient(45deg,#e2e8f0_25%,white_25%,white_75%,#e2e8f0_75%)] [background-position:0_0,8px_8px] [background-size:16px_16px] object-contain" /><button type="button" onClick={() => catalogForegroundInputRef.current?.click()} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700">Cambiar capa frontal</button><button type="button" onClick={() => { setCatalogForegroundUrl(''); setCatalogCoverUrl(''); }} className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700">Quitar</button></div> : <button type="button" onClick={() => catalogForegroundInputRef.current?.click()} className="mt-3 inline-flex items-center gap-2 rounded-lg border border-dashed border-sky-300 bg-white px-3 py-2.5 text-sm font-semibold text-sky-700"><Upload size={15} /> Subir capa transparente</button>}<div className="mt-3 max-w-xl"><Field label="O pega la URL/ruta de la capa" value={catalogForegroundUrl.startsWith('data:') ? '' : catalogForegroundUrl} onChange={(value) => { setCatalogForegroundUrl(value); setCatalogCoverUrl(''); }} placeholder="/scenes/taza-manos-frente.png" /></div></div>
            {catalogSceneUrl && <>
              <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(340px,0.85fr)]">
                <div className="min-w-0">
                  {adminArea && adminPreviewProduct.model3dUrl ? <div className="mb-6"><h3 className="mb-2 text-sm font-semibold text-slate-800">Vista previa final fija · {activeView?.name}</h3>{hasAssignedDesignForActiveView ? <CatalogScenePreview product={adminPreviewProduct} safeArea={adminArea} viewIndex={activeIndex} sceneUrl={catalogSceneUrl} placement={catalogModelPlacement} foregroundUrl={catalogForegroundUrl} foregroundPlacement={catalogForegroundPlacement} sceneLighting={catalogSceneLighting} sceneCameraOffset={catalogSceneCameraOffset} modelRotation={catalogSceneModelRotation} onPlacementScaleChange={(scale) => updateCatalogModelPlacement('scale', String(scale))} onCapture={(image, modelFrame, foregroundFrame, viewPose, sourceScene, sourceForeground) => { setCatalogCoverUrl(image); setCatalogModelPlacement(modelFrame); setCatalogCoverModelPlacement(modelFrame); setCatalogCoverForegroundPlacement(foregroundFrame); setCatalogCoverViewPose(viewPose); setCatalogCoverSceneUrl(sourceScene); setCatalogCoverForegroundUrl(sourceForeground ?? ''); }} /> : <CatalogSceneWaitingPreview sceneUrl={catalogSceneUrl} />}</div> : <p className="mb-6 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-600">Para previsualizar la composición, configura el modelo 3D, una zona imprimible y un diseño base para la vista.</p>}
                  {catalogCoverUrl && <div className="mb-6 max-w-xl rounded-xl border border-emerald-200 bg-emerald-50 p-3"><p className="mb-2 text-sm font-semibold text-emerald-900">Portada que se publicará en el catálogo</p><img src={catalogCoverUrl} alt="Portada compuesta del producto" className="max-h-80 w-full rounded-lg object-cover" /></div>}
                </div>
                <aside className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-slate-50/90 p-4 shadow-sm xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto">
                  <div><h3 className="text-sm font-semibold text-slate-900">Ajustes de escena</h3><p className="mt-1 text-xs leading-5 text-slate-500">Mantén esta columna a la vista mientras ajustas el modelo y revisas la composición.</p></div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Modelo · mover X (%)" type="number" min="-40" max="40" step="1" value={String(catalogModelPlacement.x)} onChange={(value) => updateCatalogModelPlacement('x', value)} />
                    <Field label="Modelo · mover Y (%)" type="number" min="-40" max="40" step="1" value={String(catalogModelPlacement.y)} onChange={(value) => updateCatalogModelPlacement('y', value)} />
                    <Field className="col-span-2" label="Modelo · escala" type="number" min="0.5" max="4" step="any" value={String(catalogModelPlacement.scale)} onChange={(value) => updateCatalogModelPlacement('scale', value)} />
                    {catalogForegroundUrl && <>
                      <Field label="Capa frontal · mover X (%)" type="number" min="-40" max="40" step="1" value={String(catalogForegroundPlacement.x)} onChange={(value) => updateCatalogForegroundPlacement('x', value)} />
                      <Field label="Capa frontal · mover Y (%)" type="number" min="-40" max="40" step="1" value={String(catalogForegroundPlacement.y)} onChange={(value) => updateCatalogForegroundPlacement('y', value)} />
                      <Field className="col-span-2" label="Capa frontal · escala" type="number" min="0.5" max="1.8" step="0.05" value={String(catalogForegroundPlacement.scale)} onChange={(value) => updateCatalogForegroundPlacement('scale', value)} />
                    </>}
                  </div>
                  <CatalogSceneLightingControls value={catalogSceneLighting} cameraOffset={catalogSceneCameraOffset} modelRotation={catalogSceneModelRotation} onChange={updateCatalogSceneLighting} onCameraOffsetChange={updateCatalogSceneCameraOffset} onModelRotationChange={updateCatalogSceneModelRotation} />
                  {adminArea && adminPreviewProduct.model3dUrl && <p className="text-xs leading-5 text-slate-500">Al cambiar el encuadre o la luz, vuelve a guardar la portada compuesta.</p>}
                </aside>
              </div>
            </>}
            <div className="flex flex-wrap items-center gap-3">{selectedId && <Link href={`/editor/${selectedId}`} target="_blank" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-800 hover:bg-emerald-100">Preparar diseño en el editor</Link>}<button type="button" onClick={importDesignTemplate} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">Importar borrador del editor</button>{designTemplate && <button type="button" onClick={() => { setDesignTemplate(undefined); setTemplateMessage('El diseño base se quitará al guardar el producto.'); }} className="rounded-lg border border-rose-200 px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-50">Quitar diseño base</button>}</div>{designTemplate && <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 p-4"><p className="text-sm font-semibold text-emerald-900">Plantilla asignada · {designTemplate.viewIds.length} {designTemplate.viewIds.length === 1 ? 'vista' : 'vistas'}</p><div className="mt-2 flex flex-wrap gap-2">{form.views.filter((view) => designTemplate.viewIds.includes(view.id)).map((view) => <span key={view.id} className="rounded-full bg-white px-3 py-1 text-xs font-medium text-emerald-800">{view.name || view.id}</span>)}</div></div>}<p role="status" className="mt-4 text-sm text-slate-600">{templateMessage || (selectedId ? 'Abre el editor, prepara y deja que se guarde el borrador; vuelve aquí e impórtalo. Guarda este producto para asignar la plantilla.' : 'Primero guarda el producto; después podrás preparar su diseño inicial en el editor.')}</p>
          </section>}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white px-6 pt-1 shadow-sm"><div className="sticky bottom-0 z-10 -mx-6 -mb-6 mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white/80 p-4 backdrop-blur-md"><span className="text-xs text-slate-500">Última modificación realizada recientemente</span><div className="flex gap-3"><button type="button" onClick={resetForm} className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:bg-slate-100">Cancelar</button><button type="submit" className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:bg-emerald-700">Guardar producto</button></div></div></section>
        </div>

      </form>
      </div>
    </div>
  </main>;
}

function Field({ label, className = '', onChange, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & { label: string; onChange: (value: string) => void }) {
  return <label className={`grid gap-1.5 text-sm font-medium text-slate-700 ${className}`}><span>{label}</span><input {...props} onChange={(event) => onChange(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" /></label>;
}

function CatalogSceneWaitingPreview({ sceneUrl }: { sceneUrl: string }) {
  return <div className="relative grid h-[420px] place-items-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100 bg-cover bg-center" style={{ backgroundImage: `url("${sceneUrl.replace(/"/g, '%22')}")` }}>
    <div className="absolute inset-0 bg-slate-950/25" />
    <div className="relative mx-4 max-w-md rounded-xl bg-white/95 p-5 text-center shadow-lg backdrop-blur-sm">
      <p className="text-sm font-semibold text-slate-900">Fondo de escena listo</p>
      <p className="mt-1 text-sm leading-6 text-slate-600">Importa el borrador del editor para mostrar aquí el modelo con tu diseño.</p>
    </div>
  </div>;
}

function summarizeCatalogDesignObjects(objects: unknown[]) {
  return objects.slice(0, 30).map((value) => {
    const object = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const source = typeof object.src === 'string' ? object.src : '';
    return {
      type: object.type,
      name: object.name ?? object.label ?? object.layerName,
      text: typeof object.text === 'string' ? object.text.slice(0, 240) : undefined,
      left: object.left,
      top: object.top,
      width: object.width,
      height: object.height,
      scaleX: object.scaleX,
      scaleY: object.scaleY,
      angle: object.angle,
      visible: object.visible,
      imageSource: source ? (source.startsWith('data:') ? `${source.slice(0, source.indexOf(';') + 1)} (${source.length} chars)` : source.slice(0, 160)) : undefined,
    };
  });
}

function CatalogSceneLightingControls({ value, cameraOffset, modelRotation, onChange, onCameraOffsetChange, onModelRotationChange }: { value: typeof DEFAULT_CATALOG_SCENE_LIGHTING; cameraOffset: number; modelRotation: { x: number; y: number; z: number }; onChange: (patch: Partial<typeof DEFAULT_CATALOG_SCENE_LIGHTING>) => void; onCameraOffsetChange: (value: number) => void; onModelRotationChange: (axis: 'x' | 'y' | 'z', value: number) => void }) {
  return <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3">
    <h3 className="text-sm font-semibold text-slate-800">Integrar iluminación y perspectiva</h3>
    <p className="mt-1 text-xs leading-5 text-slate-600">Ajusta la luz, la sombra y el ángulo del modelo para acercarlos a los de la escena. Al cambiar estos valores, vuelve a guardar la portada fija.</p>
    <div className="mt-3 grid gap-x-5 gap-y-1 sm:grid-cols-2">
      <label className="block text-xs font-semibold text-slate-600">
        <span className="mb-1 flex justify-between">Ángulo de cámara <span className="font-mono text-slate-500">{normalizeCameraAngle(cameraOffset).toFixed(0)}°</span></span>
        <input type="range" min={0} max={360} step={1} value={normalizeCameraAngle(cameraOffset)} onChange={(event) => onCameraOffsetChange(Number(event.target.value))} className="w-full accent-indigo-600" aria-label="Ángulo de cámara de 0 a 360 grados" />
      </label>
      <div className="mt-2 rounded-lg border border-violet-200 bg-white/80 p-3 sm:col-span-2">
        <p className="text-xs font-semibold text-slate-700">Orientación del modelo · 3 ejes</p>
        <p className="mt-1 text-[11px] leading-4 text-slate-500">Inclina o voltea el objeto completo. X inclina hacia delante/atrás, Y lo gira y Z lo ladea. Usa 180° para invertir un eje.</p>
        <div className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-3">
          {([['x', 'Inclinar X'], ['y', 'Girar Y'], ['z', 'Ladear Z']] as const).map(([axis, label]) => (
            <label key={axis} className="block text-xs font-semibold text-slate-600">
              <span className="mb-1 flex justify-between">{label}<span className="font-mono text-slate-500">{modelRotation[axis].toFixed(0)}°</span></span>
              <input type="range" min={0} max={360} step={1} value={modelRotation[axis]} onChange={(event) => onModelRotationChange(axis, Number(event.target.value))} className="w-full accent-violet-600" aria-label={`${label}, de 0 a 360 grados`} />
            </label>
          ))}
        </div>
      </div>
      {([
        ['ambient', 'Luz ambiental', 0, 2, 0.05],
        ['key', 'Luz principal', 0, 3, 0.05],
        ['fill', 'Luz de relleno', 0, 2, 0.05],
        ['shadow', 'Intensidad de sombra', 0, 0.5, 0.01],
        ['softness', 'Suavidad de sombra', 1, 12, 0.5],
        ['azimuth', 'Dirección horizontal de la luz', -180, 180, 1],
        ['height', 'Altura de la luz', 1, 10, 0.25],
      ] as const).map(([key, label, min, max, step]) => (
        <label key={key} className="block text-xs font-semibold text-slate-600">
          <span className="mb-1 flex justify-between">{label} <span className="font-mono text-slate-500">{value[key].toFixed(key === 'softness' || key === 'height' ? 1 : 2)}</span></span>
          <input type="range" min={min} max={max} step={step} value={value[key]} onChange={(event) => onChange({ [key]: Number(event.target.value) })} className="w-full accent-amber-500" />
        </label>
      ))}
    </div>
    <button type="button" onClick={() => { onChange(DEFAULT_CATALOG_SCENE_LIGHTING); onCameraOffsetChange(0); onModelRotationChange('x', 0); onModelRotationChange('y', 0); onModelRotationChange('z', 0); }} className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">Restablecer luz, perspectiva y orientación</button>
  </div>;
}

function CatalogScenePreview({ product, safeArea, viewIndex, sceneUrl, placement, foregroundUrl, foregroundPlacement, sceneLighting, sceneCameraOffset, modelRotation, onPlacementScaleChange, onCapture }: { product: Product; safeArea: PrintAreaBounds; viewIndex: number; sceneUrl: string; placement: { x: number; y: number; scale: number }; foregroundUrl?: string; foregroundPlacement: { x: number; y: number; scale: number }; sceneLighting: typeof DEFAULT_CATALOG_SCENE_LIGHTING; sceneCameraOffset: number; modelRotation: { x: number; y: number; z: number }; onPlacementScaleChange: (scale: number) => void; onCapture: (image: string, modelPlacement: { x: number; y: number; scale: number }, foregroundPlacement: { x: number; y: number; scale: number }, viewPose: Draft3DViewPose | undefined, sceneUrl: string, foregroundUrl?: string) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [designCanvas, setDesignCanvas] = useState<FabricCanvasLike | undefined>();
  const [designViewSnapshots, setDesignViewSnapshots] = useState<PrintViewSnapshot[]>([]);
  const [designViewPose, setDesignViewPose] = useState<Draft3DViewPose | undefined>();
  const [status, setStatus] = useState('Preparando diseño de la vista…');
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let canvas: any;
    setDesignCanvas(undefined);
    setDesignViewSnapshots([]);
    setDesignViewPose(undefined);
    const load = async () => {
      try {
        const viewId = product.views[viewIndex]?.id;
        if (!viewId) return;
        // La vista pública/admin solo debe usar el diseño que se asignó
        // explícitamente al producto; un borrador local por sí solo no es plantilla.
        const templateAssigned = product.designTemplate?.viewIds.includes(viewId) ?? false;
        const template = templateAssigned ? await getProductDesignTemplate(product.id) : null;
        const serialized = template?.views[viewId];
        setDesignViewPose(template?.modelPoses?.[viewId]);
        const objectsByView = Object.fromEntries(product.views.map((view) => {
          const serializedView = template?.views[view.id];
          let viewObjects: any[] = [];
          try {
            const parsed = serializedView ? JSON.parse(serializedView) : [];
            if (Array.isArray(parsed)) viewObjects = parsed;
          } catch { /* Una vista dañada no debe impedir cargar las demás caras. */ }
          return [view.id, viewObjects];
        }));
        const objects = objectsByView[viewId] ?? [];
        const designSnapshots: PrintViewSnapshot[] = product.views.map((view, index) => {
          const printArea = view.printArea;
          const x = Number(printArea.x ?? printArea.left ?? 0);
          const y = Number(printArea.y ?? printArea.top ?? 0);
          const area3D = view.printArea3D;
          return {
            viewId: view.id,
            viewName: view.name,
            viewIndex: index,
            viewCount: product.views.length,
            area: {
              left: x * 8,
              top: y * 8,
              width: Number(printArea.width) * 8,
              height: Number(printArea.height) * 8,
              canvasWidth: REFERENCE_WIDTH,
              canvasHeight: REFERENCE_HEIGHT,
              shape: printArea.shape,
              radius: printArea.radius,
              polygon: printArea.polygon?.map((point) => ({ x: point.x * 8, y: point.y * 8 })),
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
        console.info('[catalog-design-debug] Cargando plantilla para la vista.', JSON.stringify({
          productId: product.id,
          viewId,
          templateAssigned,
          templateFound: Boolean(template),
          templateViewIds: template ? Object.keys(template.views) : [],
          serializedLength: serialized?.length ?? 0,
          serializedObjectCount: objects.length,
          serializedObjects: JSON.stringify(summarizeCatalogDesignObjects(objects)),
        }));
        const fabricModule = await import('fabric');
        if (cancelled) return;
        const fabric: any = (fabricModule as any).fabric || fabricModule;
        canvas = new fabric.StaticCanvas(document.createElement('canvas'), { width: REFERENCE_WIDTH, height: REFERENCE_HEIGHT, backgroundColor: 'transparent', renderOnAddRemove: false });
        await new Promise<void>((resolve) => canvas.loadFromJSON({ version: '5.3.0', objects }, resolve));
        if (cancelled) { canvas.dispose(); return; }
        canvas.renderAll();
        setDesignCanvas(canvas as FabricCanvasLike);
        setDesignViewSnapshots(designSnapshots);
        console.info('[catalog-design-debug] Lienzo Fabric listo para el visor.', JSON.stringify({ productId: product.id, viewId, loadedObjectCount: canvas.getObjects().length, loadedObjects: summarizeCatalogDesignObjects(canvas.getObjects()) }));
        console.info('[catalog-design-debug] Vistas 360 listas para el visor.', JSON.stringify({ productId: product.id, activeViewId: viewId, views: designSnapshots.map((snapshot) => ({ viewId: snapshot.viewId, viewName: snapshot.viewName, viewIndex: snapshot.viewIndex, objectCount: snapshot.objects.length, area: snapshot.area, projectionArea: snapshot.projectionArea })) }));
        setStatus(objects.length ? 'Vista previa con el diseño base asignado.' : 'Sin diseño base asignado; se muestra el producto y la escena.');
      } catch (error) {
        console.error('No se pudo preparar la vista previa del diseño base:', error);
        setStatus('No se pudo cargar el diseño de esta vista.');
      }
    };
    void load();
    return () => { cancelled = true; canvas?.dispose?.(); };
  }, [product.id, product.designTemplate?.updatedAt, product.views, viewIndex]);

  const captureCover = async () => {
    const frame = containerRef.current?.querySelector('section[aria-label^="Visor 3D de"]') as HTMLElement | null;
    const modelCanvas = frame?.querySelector('canvas');
    if (!frame || !modelCanvas) { setStatus('El visor 3D todavía se está preparando.'); return; }
    setCapturing(true);
    try {
      const frameRect = frame.getBoundingClientRect();
      const modelRect = modelCanvas.getBoundingClientRect();
      const outputWidth = 1200;
      const outputHeight = Math.max(1, Math.round(outputWidth * frameRect.height / Math.max(1, frameRect.width)));
      const output = document.createElement('canvas');
      output.width = outputWidth; output.height = outputHeight;
      const context = output.getContext('2d');
      if (!context) throw new Error('No se pudo crear la imagen de portada.');
      const background = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = sceneUrl;
      });
      const scale = Math.min(outputWidth / background.width, outputHeight / background.height);
      const bgWidth = background.width * scale, bgHeight = background.height * scale;
      const bgX = (outputWidth - bgWidth) / 2, bgY = (outputHeight - bgHeight) / 2;
      context.fillStyle = '#f8fafc'; context.fillRect(0, 0, outputWidth, outputHeight);
      context.drawImage(background, bgX, bgY, bgWidth, bgHeight);
      const renderedModel = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image(); image.onload = () => resolve(image); image.onerror = reject;
        try { image.src = modelCanvas.toDataURL('image/png'); } catch (error) { reject(error); }
      });
      const outputScale = outputWidth / Math.max(1, frameRect.width);
      context.drawImage(renderedModel, (modelRect.left - frameRect.left) * outputScale, (modelRect.top - frameRect.top) * outputScale, modelRect.width * outputScale, modelRect.height * outputScale);
      if (foregroundUrl) {
        const foreground = await new Promise<HTMLImageElement>((resolve, reject) => {
          const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = foregroundUrl;
        });
        const frontScale = Math.max(0.5, Math.min(1.8, Number(foregroundPlacement.scale) || 1));
        const frontX = Math.max(-40, Math.min(40, Number(foregroundPlacement.x) || 0));
        const frontY = Math.max(-40, Math.min(40, Number(foregroundPlacement.y) || 0));
        const frontWidth = bgWidth * frontScale, frontHeight = bgHeight * frontScale;
        context.drawImage(foreground, bgX + (bgWidth - frontWidth) / 2 + bgWidth * frontX / 100, bgY + (bgHeight - frontHeight) / 2 + bgHeight * frontY / 100, frontWidth, frontHeight);
      }
      const image = output.toDataURL('image/webp', 0.86);
      onCapture(image.startsWith('data:image/webp') ? image : output.toDataURL('image/jpeg', 0.86), { ...placement }, { ...foregroundPlacement }, designViewPose ? { ...designViewPose } : undefined, sceneUrl, foregroundUrl);
      setStatus('Portada compuesta lista. Guarda el producto para publicarla en el catálogo.');
    } catch (error) {
      console.error('No se pudo generar la portada del catálogo:', error);
      setStatus('No se pudo capturar el modelo. Comprueba que el GLB y sus texturas cargaron correctamente.');
    } finally { setCapturing(false); }
  };

  return <div ref={containerRef} className="space-y-2"><div className="h-[420px] overflow-hidden rounded-xl border border-slate-200 bg-slate-100"><Product3DViewer product={product} componentColors={{}} enabledMeshNames={[]} showSafeAreaGuide safeArea={safeArea} activeViewIndex={viewIndex} activeViewName={product.views[viewIndex]?.name} sceneBackgroundUrl={sceneUrl} scene3DPlacement={placement} sceneForegroundUrl={foregroundUrl} sceneForegroundPlacement={foregroundPlacement} sceneLighting={sceneLighting} sceneCameraOffset={sceneCameraOffset} sceneModelRotation={modelRotation} designCanvas={designCanvas} designViewSnapshots={designViewSnapshots} viewPose={designViewPose} onPreviewZoomChange={onPlacementScaleChange} staticView /></div><div className="flex flex-wrap items-center justify-between gap-3"><p role="status" className="text-xs text-slate-600">{status}</p><button type="button" disabled={!designCanvas || capturing} onClick={() => void captureCover()} className="rounded-lg bg-violet-700 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-800 disabled:cursor-wait disabled:opacity-50">{capturing ? 'Generando portada…' : 'Guardar esta vista como portada fija'}</button></div></div>;
}
