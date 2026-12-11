/**
 * Define la estructura de PRODUCTOS personalizables con múltiples vistas.
 * Cada producto expone una o varias vistas (frente, espalda, vista panorámica...)
 * con su imagen de overlay (el propio artículo) y su zona de diseño activa.
 */

/**
 * Forma de la zona segura. `rect` (por defecto, y la que usan todos los
 * productos guardados antes de esta opción) mantiene el comportamiento
 * rectangular original; `rounded` redondea las esquinas según `radius`;
 * `ellipse` recorta el diseño dentro de un óvalo (solapas, bolsos ovales,
 * espejos, parches circulares, etc.).
 */
export type SafeAreaShape = 'rect' | 'rounded' | 'ellipse';

/**
 * Modificadores opcionales de forma que acompañan a cualquier caja de
 * estampado. Al ser opcionales, los productos existentes siguen siendo
 * válidos sin migración: `shape` implícito es `'rect'`.
 */
export interface SafeAreaModifiers {
  shape?: SafeAreaShape;
  /**
   * Sólo para `shape === 'rounded'`: radio de las esquinas como porcentaje
   * (0-50) del propio ancho/alto de la caja — misma semántica que el
   * `border-radius` en porcentaje de CSS, así Admin, editor y Revisar
   * dibujan la curva idéntica sin conversiones.
   */
  radius?: number;
  /**
   * Contorno vectorial libre (nodos sueltos) en porcentaje (0-100) respecto
   * a la imagen base, en el mismo plano lógico que la caja. Cuando existe
   * (>= 3 puntos) es LA fuente de verdad de la forma: `shape`/`radius` pasan
   * a ser sólo la familia de la que nació (histórico) y `x/y/width/height`
   * su bounding box derivado, de modo que todo el código basado en caja
   * (editor, Revisar, impresión) sigue funcionando sin migración.
   */
  polygon?: SafeAreaPoint[];
}

/** Nodo del polígono de zona segura, en porcentaje (0-100) de la imagen base. */
export interface SafeAreaPoint {
  x: number;
  y: number;
}

/** Caja de estampado en píxeles o porcentaje (según `printAreaUnit`). */
export interface PrintAreaBox extends SafeAreaModifiers {
  x: number;
  y: number;
  /** Alias geométricos para integraciones que usan left/top. */
  left?: number;
  top?: number;
  width: number;
  height: number;
}

/** Zona segura calibrada directamente sobre la faja UV desplegada de una vista. */
export interface PrintArea3DBox extends PrintAreaBox {
  /** Alias semántico de `polygon` para los nodos del editor de faja. */
  nodes?: SafeAreaPoint[];
}

export interface MeshSettings {
  textureWidth: number;
  textureHeight: number;
}

export const DEFAULT_MESH_SETTINGS: MeshSettings = {
  textureWidth: 2048,
  textureHeight: 512,
};

/**
 * Zona de estampado expresada en porcentaje (0-100) respecto a la imagen base.
 * Al ser relativa, la misma caja se puede aplicar a fotos de distintos tamaños
 * o proporciones sin recalcular píxeles.
 */
export interface PrintAreaPercent extends SafeAreaModifiers {
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
}

/** Una foto secundaria (lifestyle / ángulo) de la pestaña "Revisar". */
export interface ReviewGalleryImage {
  id: string;
  title: string;
  imageUrl: string;
  /** Vista del producto a la que pertenece esta escena; ausente = escena maestra histórica. */
  viewId?: string;
  /** true = usa `masterPrintArea`; false = usa `customPrintArea`. */
  useMasterArea: boolean;
  /** Caja propia, sólo válida cuando `useMasterArea` es false. */
  customPrintArea?: PrintAreaPercent | null;
  /** Nueva foto que requiere confirmar o ajustar su zona antes de guardar. */
  needsAreaReview?: boolean;
}

export interface ColorVariant {
  id: string;
  name: string;
  hexColor: string;
  mockupUrl: string;
  /** Mockup específico por vista, p. ej. { front: '/frente-negro.png' }. */
  mockupUrls?: Record<string, string>;
}

export interface ProductView {
  id: string;
  /** Nombre visible de la cara: Frente, Espalda, Lateral, etc. */
  name: string;
  /** Alias heredado para los productos persistidos antes de `name`. */
  label?: string;
  /** Imagen base del mockup que se muestra en el editor. */
  mockupUrl: string;
  /** Fondo ambiental opcional (sin producto) para el modo de revisión 3D. */
  sceneBackgroundUrl?: string;
  /** Posición y escala del modelo 3D sobre el fondo ambiental de esta vista. */
  scene3DPlacement?: { x: number; y: number; scale: number };
  /** Capa transparente fija delante del modelo en la composición de Revisar. */
  sceneForegroundUrl?: string;
  /** Posición y escala de la capa frontal de la escena de Revisar. */
  sceneForegroundPlacement?: { x: number; y: number; scale: number };
  /** Iluminación y sombra configurables para integrar el GLB con la escena. */
  sceneLighting?: { ambient: number; key: number; fill: number; shadow: number; softness: number; azimuth: number; height: number };
  /** Ajuste fino horizontal de cámara para hacer coincidir la perspectiva del fondo. */
  sceneCameraOffset?: number;
  /** Variantes visuales del mismo producto para esta vista. */
  colorVariants?: ColorVariant[];
  /** Capa opcional para composiciones de mockup más complejas. */
  overlayUrl?: string;
  printArea: PrintAreaBox;
  /** Zona segura independiente dibujada sobre la faja UV desplegada. */
  printArea3D?: PrintArea3DBox;
  /** Las áreas creadas desde el panel actual se guardan relativas al mockup. */
  printAreaUnit?: 'pixels' | 'percent';
  /** Área UV editable del panel 3D; si falta, se deriva automáticamente de printArea. */
  printSurface3D?: { x: number; y: number; width: number; height: number };
  /** Solo los ajustes explícitos nuevos sustituyen el cálculo automático. */
  printSurface3DMode?: 'automatic' | 'custom';
}

export interface ProductVariant {
  id: string;
  label: string;
  priceModifier: number;
  mockupUrl?: string;
  /** Mockup opcional por vista para una variante de opción. */
  mockupUrls?: Record<string, string>;
  /** Configuración visual por cada vista del producto para esta variante. */
  views?: ProductOptionView[];
  /** Configuración heredada indexada por ID o nombre normalizado de vista. */
  viewsConfig?: Record<string, ProductOptionViewConfig>;
  thumbnailUrl?: string;
  /** Zona segura opcional que sustituye la zona base al elegir este valor. */
  printArea?: PrintAreaBox | null;
  /** Resolución preferida para la textura 3D de esta variante. */
  meshSettings?: MeshSettings;
}

/** Alias compatible con el nombre histórico usado por la tienda. */
export type ProductOptionValue = ProductVariant;

export interface ProductOptionViewConfig {
  mockupUrl?: string | null;
  printArea?: ProductView['printArea'] | null;
  printArea3D?: ProductView['printArea3D'] | null;
  name?: string;
}

export interface ProductOptionView {
  viewId: string;
  name: string;
  mockupUrl?: string | null;
  printArea?: PrintAreaBox | null;
  printArea3D?: PrintArea3DBox | null;
  /** Marco proyectado en el panel UV del modelo para esta vista/variante. */
  printSurface3D?: { x: number; y: number; width: number; height: number };
  printSurface3DMode?: 'automatic' | 'custom';
}

export interface ProductOption {
  id: string;
  name: string;
  /** Nombre explícito usado por el formulario administrativo. */
  displayType?: 'thumbnails' | 'radio' | 'select';
  /** Alias de compatibilidad para opciones existentes. */
  type: 'thumbnails' | 'radio' | 'select';
  values: ProductOptionValue[];
}

/** Submalla del GLB que el cliente puede colorear en el personalizador. */
export interface CustomizablePart {
  id: string;
  label: string;
  /** Nombre exacto del nodo Mesh dentro del archivo GLB. */
  meshName: string;
  defaultColor: string;
  /** Si es false, esta pieza no se ofrece en el editor del cliente. */
  enabled?: boolean;
  /** Si es true, usa el color elegido como base del archivo de impresión de la zona segura. */
  includeInPrint?: boolean;
}

/** Heurística inicial para nombres comunes; Admin permite ajustar este valor. */
export const isLikelyPrintSurfaceMesh = (meshName: string) => /(?:^|[\s_.-])(printable|print_surface|printsurface|body|cuerpo|geometry_0)(?:$|[\s_.-])/i.test(meshName.trim());

export interface Product {
  id: string;
  /** Borradores visibles solo mediante enlaces de vista previa desde Administración. */
  publicationStatus?: 'draft' | 'published';
  /** Controla si el producto aparece disponible en el catálogo público. */
  isActive?: boolean;
  /** Si está activo, stockQuantity representa las unidades disponibles para venta. */
  trackInventory?: boolean;
  /** Existencias actuales; se ignora cuando trackInventory está desactivado. */
  stockQuantity?: number;
  /** Portada lifestyle lista para el catálogo (producto + diseño + escena). */
  catalogCoverUrl?: string;
  /** Encuadre exacto del modelo usado al capturar la portada publicada. */
  catalogCoverModelPlacement?: { x: number; y: number; scale: number };
  /** Pose de cámara usada en la portada para reproducir el mismo encuadre 3D. */
  catalogCoverViewPose?: { theta: number; phi: number; zoom: number };
  /** Capas fuente exactas con las que se generó la portada publicada. */
  catalogCoverSceneUrl?: string;
  catalogCoverForegroundUrl?: string;
  /** Encuadre exacto de la capa frontal usado al capturar la portada. */
  catalogCoverForegroundPlacement?: { x: number; y: number; scale: number };
  /** Texto corto que se muestra en la tarjeta del catálogo. */
  description?: string;
  /** Fondo ambiental sin producto para componer la vista previa de portada. */
  catalogSceneUrl?: string;
  /** Capa PNG/WebP transparente que queda delante del modelo en la portada fija. */
  catalogForegroundUrl?: string;
  /** Posición y escala del modelo al componer la portada de catálogo. */
  catalogModelPlacement?: { x: number; y: number; scale: number };
  /** Iluminación aplicada al modelo al generar la portada del catálogo. */
  catalogSceneLighting?: { ambient: number; key: number; fill: number; shadow: number; softness: number; azimuth: number; height: number };
  /** Ajuste de cámara para encajar la perspectiva del modelo con la escena catálogo. */
  catalogSceneCameraOffset?: number;
  /** Rotación XYZ del modelo en la escena de portada, en grados. */
  catalogSceneModelRotation?: { x: number; y: number; z: number };
  /** Posición y escala de la capa transparente frontal sobre la escena. */
  catalogForegroundPlacement?: { x: number; y: number; scale: number };
  /** Habilita el lienzo de diseño continuo para productos envolventes. */
  allowPanorama360?: boolean;
  /** Tramo imprimible del UV panorámico (porcentaje horizontal de 0 a 100). */
  panoramaPrintRange?: { startPercent: number; endPercent: number };
  /** Giro horizontal del diseño y del tramo imprimible alrededor de la UV. */
  panoramaPrintOffsetPercent?: number;
  /** Marca de invalidación para propagar cambios del Admin al editor. */
  updatedAt?: number;
  name: string;
  category: string;
  price: number;
  /** Precio base explícito para reglas y pedidos; price se conserva por compatibilidad. */
  basePrice?: number;
  /** Descuento promocional del precio base, expresado como porcentaje (0–90). */
  discountPercentage?: number;
  pricingRules?: {
    hasMultipleSides: boolean;
    extraSidePrice: number;
    fullWrapPrice: number;
  };
  /** Reglas avanzadas de precio y mayoreo; prevalece sobre los campos legacy. */
  pricingSchema?: {
    variantModifiers?: Array<{ variantId: string; priceDelta: number }>;
    setupFee?: number;
    minimumQuantity?: number;
    volumeDiscounts?: Array<{ minQty: number; discountPercentage: number }>;
    sidesPricing?: {
      mode: 'per_side' | 'wrap';
      pricePerAdditionalSide: number;
      wrapPrice: number;
    };
  };
  /** Extras habilitados para este producto desde Administración. */
  availableAddonIds?: string[];
  canvasWidth: number;
  canvasHeight: number;
  /** Tamaño físico del arte final; permite calcular la salida a 300 DPI. */
  printWidthCm?: number;
  printHeightCm?: number;
  /** Ruta pública o URL al modelo 3D GLB/GLTF usado por el visor del editor. */
  model3dUrl?: string;
  /** Resolución base de las texturas UV del modelo 3D. */
  meshSettings?: MeshSettings;
  /** Mallas del modelo 3D expuestas como controles de color al cliente. */
  customizableParts?: CustomizablePart[];
  /** Colores que aparecen como muestras en la tarjeta pública del catálogo. */
  catalogColors?: Array<{ name: string; color: string }>;
  /** Variantes globales reutilizables por todas las vistas del producto. */
  colors?: ColorVariant[];
  /** Configuraciones vendibles que pueden modificar el precio final. */
  options?: ProductOption[];
  views: ProductView[];
  /** Diseño inicial editable por vista, creado en el editor y asignado desde Administración. */
  designTemplate?: {
    schemaVersion: 1;
    updatedAt: number;
    viewIds: string[];
  };
  /**
   * Zona segura maestra en porcentaje respecto a la imagen base. Se hereda a
   * cada foto de `reviewGallery` para saber dónde colocar el diseño del cliente.
   */
  masterPrintArea?: PrintAreaPercent & { viewId?: string };
  /** Fotos lifestyle / ángulos adicionales mostrados en la pestaña "Revisar". */
  reviewGallery?: ReviewGalleryImage[];
}

/** Alias temporal para los componentes existentes del editor. */
export type ProductConfig = Product;

const STANDARD_OPTIONS: ProductOption[] = [
  {
    id: 'estilo', name: 'Estilo', type: 'thumbnails', values: [
      { id: 'clasico', label: 'Clásico', priceModifier: 0 },
      { id: 'premium', label: 'Premium', priceModifier: 2 },
    ],
  },
  {
    id: 'tamano', name: 'Tamaño', type: 'radio', values: [
      { id: 'estandar', label: 'Estándar', priceModifier: 0 },
      { id: 'grande', label: 'Grande', priceModifier: 3 },
    ],
  },
];

/**
 * Catálogo de productos personalizables disponibles en la tienda.
 */
export const PRODUCTS: Product[] = [
  {
    id: 'playera-algodon-unisex',
    name: 'Playera Personalizada',
    category: 'Ropa',
    price: 24.99,
    canvasWidth: 800,
    canvasHeight: 800,
    colors: [
      { id: 'blanco', name: 'Blanco', hexColor: '#FFFFFF', mockupUrl: 'https://picsum.photos/id/10/800/800', mockupUrls: { front: 'https://picsum.photos/id/10/800/800', back: 'https://picsum.photos/id/11/800/800' } },
      { id: 'negro', name: 'Negro', hexColor: '#18181b', mockupUrl: 'https://picsum.photos/id/11/800/800', mockupUrls: { front: 'https://picsum.photos/id/12/800/800', back: 'https://picsum.photos/id/13/800/800' } },
      { id: 'azul', name: 'Azul', hexColor: '#1d4ed8', mockupUrl: 'https://picsum.photos/id/12/800/800', mockupUrls: { front: 'https://picsum.photos/id/14/800/800', back: 'https://picsum.photos/id/15/800/800' } },
    ],
    options: STANDARD_OPTIONS,
    views: [
      {
        id: 'front',
        name: 'Frente',
        label: 'Frente',
        mockupUrl: 'https://picsum.photos/id/10/800/800',
        printArea: { x: 250, y: 200, width: 300, height: 400 },
      },
      {
        id: 'back',
        name: 'Espalda',
        label: 'Espalda',
        mockupUrl: 'https://picsum.photos/id/11/800/800',
        printArea: { x: 250, y: 200, width: 300, height: 400 },
      },
    ],
  },
  {
    id: 'phone-case',
    name: 'Funda para iPhone',
    category: 'Tecnología',
    price: 19.99,
    canvasWidth: 800,
    canvasHeight: 800,
    colors: [
      { id: 'blanco', name: 'Blanco', hexColor: '#FFFFFF', mockupUrl: 'https://placehold.co/800x800/ffffff/0f172a?text=Funda+Blanca' },
      { id: 'negro', name: 'Negro', hexColor: '#18181b', mockupUrl: 'https://placehold.co/800x800/18181b/ffffff?text=Funda+Negra' },
      { id: 'azul', name: 'Azul', hexColor: '#1d4ed8', mockupUrl: 'https://placehold.co/800x800/1d4ed8/ffffff?text=Funda+Azul' },
    ],
    options: STANDARD_OPTIONS,
    views: [
      {
        id: 'back',
        name: 'Reverso',
        label: 'Reverso',
        mockupUrl: 'https://placehold.co/800x800/png?text=Funda+iPhone',
        printArea: { x: 200, y: 100, width: 300, height: 600 },
      },
    ],
  },
  {
    id: 'mug-11oz',
    name: 'Taza Blanca 11oz',
    category: 'Hogar',
    price: 14.99,
    canvasWidth: 800,
    canvasHeight: 800,
    colors: [
      { id: 'blanco', name: 'Blanco', hexColor: '#FFFFFF', mockupUrl: 'https://placehold.co/800x800/ffffff/0f172a?text=Taza+Blanca' },
      { id: 'negro', name: 'Negro', hexColor: '#18181b', mockupUrl: 'https://placehold.co/800x800/18181b/ffffff?text=Taza+Negra' },
      { id: 'azul', name: 'Azul', hexColor: '#1d4ed8', mockupUrl: 'https://placehold.co/800x800/1d4ed8/ffffff?text=Taza+Azul' },
    ],
    options: [
      { id: 'capacidad', name: 'Capacidad', type: 'select', values: [
        { id: '11oz', label: '11 oz', priceModifier: 0 }, { id: '15oz', label: '15 oz', priceModifier: 2 },
      ] },
    ],
    views: [
      {
        id: 'front',
        name: 'Vista Panorámica',
        label: 'Vista Panorámica',
        mockupUrl: 'https://placehold.co/800x800/png?text=Taza+11oz',
        printArea: { x: 150, y: 180, width: 500, height: 250 },
      },
    ],
  },
  {
    id: 'taza-ceramica-11oz',
    name: 'Taza de Cerámica 11oz',
    category: 'Hogar',
    price: 14.99,
    canvasWidth: 800,
    canvasHeight: 800,
    colors: [
      { id: 'blanco', name: 'Blanco', hexColor: '#FFFFFF', mockupUrl: 'https://picsum.photos/id/20/800/800' },
      { id: 'negro', name: 'Negro Matte', hexColor: '#18181b', mockupUrl: 'https://picsum.photos/id/21/800/800' },
      { id: 'azul', name: 'Azul', hexColor: '#1d4ed8', mockupUrl: 'https://picsum.photos/id/22/800/800' },
    ],
    options: STANDARD_OPTIONS,
    views: [
      {
        id: 'front',
        name: 'Vista Principal',
        label: 'Vista Principal',
        mockupUrl: 'https://picsum.photos/id/20/800/800',
        printArea: { x: 150, y: 250, width: 500, height: 300 },
      },
    ],
  },
  {
    id: 'termo-acero-inoxidable',
    name: 'Termo de Acero Inoxidable',
    category: 'Accesorios',
    price: 29.99,
    canvasWidth: 800,
    canvasHeight: 800,
    model3dUrl: '/models/termo0.glb',
    colors: [
      { id: 'blanco', name: 'Blanco', hexColor: '#FFFFFF', mockupUrl: 'https://picsum.photos/id/30/800/800' },
      { id: 'negro', name: 'Negro Matte', hexColor: '#18181b', mockupUrl: 'https://picsum.photos/id/31/800/800' },
      { id: 'azul', name: 'Azul', hexColor: '#1d4ed8', mockupUrl: 'https://picsum.photos/id/32/800/800' },
    ],
    options: [
      { id: 'capacidad', name: 'Capacidad', type: 'radio', values: [
        { id: '10oz', label: '10 oz', priceModifier: 0 }, { id: '20oz', label: '20 oz', priceModifier: 4 },
        { id: '25oz', label: '25 oz', priceModifier: 8 },
      ] },
    ],
    views: [
      {
        id: 'front',
        name: 'Vista Principal',
        label: 'Vista Principal',
        mockupUrl: 'https://picsum.photos/id/30/800/800',
        colorVariants: [
          { id: 'acero', name: 'Acero', hexColor: '#d1d5db', mockupUrl: 'https://picsum.photos/id/30/800/800' },
          { id: 'negro', name: 'Negro', hexColor: '#111827', mockupUrl: 'https://picsum.photos/id/31/800/800' },
          { id: 'azul', name: 'Azul', hexColor: '#1d4ed8', mockupUrl: 'https://picsum.photos/id/32/800/800' },
        ],
        printArea: { x: 300, y: 175, width: 200, height: 450 },
      },
    ],
  },
  {
    id: 'funda-smartphone-generica',
    name: 'Funda para Smartphone',
    category: 'Accesorios',
    price: 19.99,
    canvasWidth: 800,
    canvasHeight: 800,
    colors: [
      { id: 'blanco', name: 'Blanco', hexColor: '#FFFFFF', mockupUrl: 'https://picsum.photos/id/40/800/800' },
      { id: 'negro', name: 'Negro', hexColor: '#18181b', mockupUrl: 'https://picsum.photos/id/41/800/800' },
      { id: 'azul', name: 'Azul', hexColor: '#1d4ed8', mockupUrl: 'https://picsum.photos/id/42/800/800' },
    ],
    options: STANDARD_OPTIONS,
    views: [
      {
        id: 'front',
        name: 'Vista Principal',
        label: 'Vista Principal',
        mockupUrl: 'https://picsum.photos/id/40/800/800',
        printArea: { x: 275, y: 100, width: 250, height: 600 },
      },
    ],
  },
];
