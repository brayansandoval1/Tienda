'use client';

import Link from 'next/link';
import { Heart, Image as ImageIcon, Search, SlidersHorizontal, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useProductStore, type Product } from '@/src/store/useProductStore';
import ProductCatalog3DPreview from '@/components/ProductCatalog3DPreview';
import { isLikelyPrintSurfaceMesh } from '@/src/config/products';
import { PRODUCT_COLOR_PALETTE } from '@/src/config/productColorPalette';

type CatalogProduct = Product & { catalogImages: string[] };

/** Use the composed lifestyle cover first; never guess an asset from the product name. */
export function getProductImage(product: Product) {
  return getProductImages(product)[0] ?? '';
}

function getProductImages(product: Product) {
  return [...new Set([
    product.catalogCoverUrl,
    ...product.views.map((view) => view.mockupUrl),
    ...(product.colors ?? []).map((color) => color.mockupUrl),
  ].filter((url): url is string => Boolean(url)))];
}

function getCatalogPrintPart(product: Product) {
  return product.customizableParts?.find((part) => part.includeInPrint ?? isLikelyPrintSurfaceMesh(part.meshName));
}

function CatalogCard({ product, favorite, onToggleFavorite, printColor, previewColor, colorPreviewActive, showColorPalette = true, adminPreview = false, onSelectPrintColor }: {
  product: CatalogProduct;
  favorite: boolean;
  onToggleFavorite: (id: string) => void;
  printColor?: string;
  previewColor?: string;
  colorPreviewActive: boolean;
  showColorPalette?: boolean;
  adminPreview?: boolean;
  onSelectPrintColor: (color: string) => void;
}) {
  const [imageIndex, setImageIndex] = useState(0);
  const imageSrc = product.catalogImages[imageIndex] ?? '';
  const basePrice = Math.max(0, Number(product.basePrice ?? product.price) || 0);
  const discountPercentage = Math.min(90, Math.max(0, Number(product.discountPercentage) || 0));
  const salePrice = basePrice * (1 - discountPercentage / 100);
  const isShowingCatalogCover = imageIndex === 0 && Boolean(product.catalogCoverUrl);
  const printPart = getCatalogPrintPart(product);
  // La portada publicada es el requisito para ofrecer colores. Los metadatos
  // de composición se usan cuando existen; en portadas antiguas se conservan
  // los ajustes de escena previos para no retirarles los controles.
  const hasPublishedCover = Boolean(product.catalogCoverUrl);
  const hasSceneForColorPreview = Boolean(product.catalogCoverSceneUrl || product.catalogSceneUrl || product.views[0]?.sceneBackgroundUrl);
  const canColorModel = Boolean(printPart && printPart.enabled !== false && hasPublishedCover && hasSceneForColorPreview && (product.model3dUrl?.trim() || product.id === 'termo-acero-inoxidable'));
  const catalogColors = product.catalogColors ?? (PRODUCT_COLOR_PALETTE.some((item) => item.color.toLowerCase() === (printPart?.defaultColor || '#cbd5e1').toLowerCase())
    ? PRODUCT_COLOR_PALETTE
    : [{ name: 'Original', color: printPart?.defaultColor || '#cbd5e1' }, ...PRODUCT_COLOR_PALETTE]);
  const detailHref = canColorModel && printPart && printColor
    ? `/producto/${product.id}?mesh=${encodeURIComponent(printPart.meshName)}&color=${encodeURIComponent(printColor)}`
    : `/producto/${product.id}`;
  const previewDetailHref = adminPreview && product.publicationStatus === 'draft'
    ? `${detailHref}${detailHref.includes('?') ? '&' : '?'}adminPreview=1`
    : detailHref;

  useEffect(() => setImageIndex(0), [product.catalogImages]);

  return (
    <article className="group relative overflow-hidden rounded-[1.6rem] border border-white bg-white/85 p-2 shadow-[0_15px_40px_rgba(109,88,150,.08)] transition duration-300 hover:-translate-y-1.5 hover:border-violet-200 hover:shadow-[0_24px_55px_rgba(139,92,246,.16)]">
      <Link href={previewDetailHref} aria-label={`Ver detalles de ${product.name}`} className="block">
        <div className="relative aspect-[4/3] overflow-hidden rounded-[1.2rem] bg-[radial-gradient(circle_at_50%_18%,rgba(221,214,254,.9),transparent_34%),linear-gradient(145deg,#fff9fc,#f2eeff_62%,#e9f4ff)] sm:aspect-[1.08]">
          {colorPreviewActive && printPart ? (
            <ProductCatalog3DPreview
              product={product}
              selectedColor={previewColor || printColor}
              componentColors={{
                ...Object.fromEntries((product.customizableParts ?? []).map((part) => [part.meshName, part.defaultColor || '#cbd5e1'])),
                [printPart.meshName]: previewColor || printColor || printPart.defaultColor || '#cbd5e1',
              }}
              enabledMeshNames={[printPart.meshName]}
            />
          ) : imageSrc ? (
            <img
              src={imageSrc}
              alt={`${product.name}${isShowingCatalogCover ? ' con diseño y fondo de escena' : ''}`}
              loading="lazy"
              decoding="async"
              onError={() => setImageIndex((index) => index + 1)}
              className={`h-full w-full transition duration-700 group-hover:scale-[1.035] ${isShowingCatalogCover ? 'object-cover' : 'object-contain p-5 drop-shadow-[0_22px_18px_rgba(76,55,120,.23)]'}`}
            />
          ) : (
            <div className="absolute inset-0 grid place-items-center text-violet-300">
              <div className="text-center"><ImageIcon className="mx-auto" size={32} strokeWidth={1.4} /><span className="mt-2 block text-xs font-medium text-slate-400">Imagen próximamente</span></div>
            </div>
          )}
          <span className="absolute left-3 top-3 z-[1] rounded-full border border-white/80 bg-white/85 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-violet-700 shadow-sm backdrop-blur">
            {product.category || 'Personalizable'}
          </span>
          {isShowingCatalogCover && <span className="absolute bottom-3 left-3 z-[1] inline-flex items-center gap-1 rounded-full border border-white/70 bg-slate-900/45 px-2.5 py-1 text-[10px] font-semibold text-white backdrop-blur"><Sparkles size={12} /> Diseño destacado</span>}
        </div>
      </Link>
      <button type="button" onClick={() => onToggleFavorite(product.id)} aria-label={favorite ? `Quitar ${product.name} de favoritos` : `Agregar ${product.name} a favoritos`} aria-pressed={favorite} className={`absolute right-4 top-4 z-10 grid h-10 w-10 place-items-center rounded-full border border-white/90 shadow-md backdrop-blur transition hover:scale-105 ${favorite ? 'bg-rose-500 text-white' : 'bg-white/90 text-slate-600 hover:text-rose-500'}`}><Heart size={19} fill={favorite ? 'currentColor' : 'none'} /></button>
      <div className="px-3 pb-2 pt-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="line-clamp-2 text-[15px] font-semibold tracking-[-.02em] text-slate-800">{product.name}</h3>
          <div className="shrink-0 text-right">
            {discountPercentage > 0 ? <><div className="flex items-center justify-end gap-1.5"><span className="text-[10px] font-semibold text-slate-400 line-through">${basePrice.toFixed(2)}</span><span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[9px] font-bold text-rose-700">−{discountPercentage}%</span></div><p className="text-sm font-bold text-rose-600">${salePrice.toFixed(2)}</p></> : <p className="text-sm font-bold text-violet-700">${basePrice.toFixed(2)}</p>}
          </div>
        </div>
        {showColorPalette && canColorModel && printPart && catalogColors.length > 0 && <div className="mt-3" onClick={(event) => event.stopPropagation()}>
          <div className="flex flex-wrap gap-2">
            {catalogColors.map((item) => {
              const selected = previewColor?.toLowerCase() === item.color.toLowerCase();
              return <button
                key={`${product.id}-${item.color}`}
                type="button"
                onClick={() => onSelectPrintColor(item.color)}
                aria-label={`Color ${item.name} para ${product.name}`}
                aria-pressed={selected}
                title={item.name}
                className={`h-6 w-6 rounded-full border border-white transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-700 focus-visible:ring-offset-1 ${selected ? 'ring-2 ring-indigo-800 ring-offset-1' : 'shadow-sm'}`}
                style={{ backgroundColor: item.color }}
              />;
            })}
          </div>
        </div>}
        <p className={`${showColorPalette && canColorModel && printPart && catalogColors.length > 0 ? 'mt-3' : 'mt-1.5'} line-clamp-2 min-h-9 text-xs leading-5 text-slate-500`}>{product.description || product.category}</p>
      </div>
    </article>
  );
}

export default function ProductCatalog() {
  const products = useProductStore((state) => state.products);
  const [category, setCategory] = useState('Todos');
  const [query, setQuery] = useState('');
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [printColors, setPrintColors] = useState<Record<string, string>>({});
  const [activeColorPreviewId, setActiveColorPreviewId] = useState<string | null>(null);
  const [previewProductId, setPreviewProductId] = useState<string | null>(null);

  useEffect(() => {
    setPreviewProductId(new URLSearchParams(window.location.search).get('previewProduct'));
  }, []);

  useEffect(() => {
    try {
      const storedFavorites = JSON.parse(window.localStorage.getItem('stylecute:favorites') ?? '[]');
      if (Array.isArray(storedFavorites)) setFavoriteIds(storedFavorites.filter((id): id is string => typeof id === 'string'));
    } catch { /* Una preferencia local dañada no debe bloquear el catálogo. */ }
  }, []);

  const categories = useMemo(() => [...new Set(products
    .filter((product) => product.isActive !== false && (product.publicationStatus !== 'draft' || product.id === previewProductId))
    .map((product) => product.category.trim())
    .filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es-MX')), [products, previewProductId]);

  const visibleProducts = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('es-MX');
    return products
      .filter((product) => product.isActive !== false && (product.publicationStatus !== 'draft' || product.id === previewProductId))
      .filter((product) => category === 'Todos' || product.category.trim() === category)
      .filter((product) => !needle || `${product.name} ${product.category}`.toLocaleLowerCase('es-MX').includes(needle))
      .map((product) => ({ ...product, catalogImages: getProductImages(product) }));
  }, [category, products, query, previewProductId]);

  const toggleFavorite = (productId: string) => {
    const nextFavorites = favoriteIds.includes(productId)
      ? favoriteIds.filter((id) => id !== productId)
      : [...favoriteIds, productId];
    setFavoriteIds(nextFavorites);
    try { window.localStorage.setItem('stylecute:favorites', JSON.stringify(nextFavorites)); } catch { /* La lista se mantiene activa durante esta visita. */ }
  };

  const selectPrintColor = (product: Product, color: string) => {
    const printPart = getCatalogPrintPart(product);
    if (!printPart) return;
    console.log('[catalog-color-preview] click', {
      productId: product.id,
      productName: product.name,
      selectedColor: color,
      meshName: printPart.meshName,
      model3dUrl: product.model3dUrl,
      catalogModelPlacement: product.catalogModelPlacement ?? { x: 0, y: 0, scale: 1 },
      catalogColorPreviewCameraScale: product.catalogModelPlacement?.scale ?? 1,
      catalogSceneUrl: product.catalogSceneUrl,
      catalogForegroundUrl: product.catalogForegroundUrl,
      catalogCoverUrl: product.catalogCoverUrl,
      viewCount: product.views.length,
    });
    setPrintColors((current) => ({ ...current, [product.id]: color }));
    setActiveColorPreviewId(product.id);
  };

  const renderCard = (product: CatalogProduct, allowLiveColorPreview = true) => <CatalogCard
    key={product.id}
    product={product}
    favorite={favoriteIds.includes(product.id)}
    onToggleFavorite={toggleFavorite}
    printColor={printColors[product.id] ?? getCatalogPrintPart(product)?.defaultColor}
    previewColor={printColors[product.id]}
    colorPreviewActive={allowLiveColorPreview && activeColorPreviewId === product.id}
    showColorPalette={allowLiveColorPreview}
    adminPreview={Boolean(previewProductId && product.id === previewProductId)}
    onSelectPrintColor={(color) => selectPrintColor(product, color)}
  />;

  useEffect(() => {
    if (category !== 'Todos' && !categories.includes(category)) setCategory('Todos');
  }, [categories, category]);

  return <>
    <section id="catalogo" className="premium-grid relative scroll-mt-24 overflow-hidden bg-[#fdfaff] px-5 py-24 sm:px-8 lg:px-12">
      <div className="pointer-events-none absolute left-1/2 top-0 h-96 w-96 -translate-x-1/2 rounded-full bg-violet-200/35 blur-[110px]" />
        <div className="relative mx-auto max-w-7xl">
        {previewProductId && products.some((product) => product.id === previewProductId && product.publicationStatus === 'draft') && <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900"><strong>Vista previa de borrador:</strong> solo se muestra en este navegador; todavía no está publicado en el catálogo.</div>}
        <div className="flex flex-col gap-7 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.24em] text-violet-500">Catálogo de productos</p>
            <h2 className="mt-4 max-w-2xl text-4xl font-semibold tracking-[-.055em] text-slate-800 sm:text-5xl">Elige el objeto.<br /><span className="text-slate-400">Hazlo irrepetible.</span></h2>
            <p className="mt-5 max-w-xl text-base leading-7 text-slate-500">Explora nuestros productos y personaliza el diseño a tu gusto.</p>
          </div>
          <label className="relative block w-full max-w-sm">
            <Search className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-violet-400" size={17} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar productos" aria-label="Buscar productos" className="w-full rounded-xl border border-white bg-white/90 py-3 pl-11 pr-4 text-sm text-slate-700 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-violet-300 focus:ring-4 focus:ring-violet-100" />
          </label>
        </div>

        {categories.length > 0 && <div className="mt-9 flex flex-wrap items-center gap-2" aria-label="Filtrar por categoría">
          <SlidersHorizontal size={15} className="mr-1 text-violet-400" />
          {['Todos', ...categories].map((item) => <button key={item} type="button" onClick={() => setCategory(item)} aria-pressed={category === item} className={`rounded-full border px-4 py-2 text-sm font-semibold transition-all ${category === item ? 'border-purple-600 bg-purple-600 text-white shadow-lg shadow-purple-500/25' : 'border-white bg-white/80 text-slate-500 shadow-sm hover:border-violet-200 hover:bg-violet-50 hover:text-violet-700'}`}>{item}</button>)}
        </div>}

        {visibleProducts.length ? <div className="mt-8 grid justify-center gap-5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 300px))' }}>{visibleProducts.map((product) => renderCard(product, true))}</div> : (
          <div className="mt-10 rounded-3xl border border-dashed border-violet-200 bg-white/70 py-16 text-center">
            <p className="font-semibold text-slate-700">{products.some((product) => product.isActive !== false) ? 'No encontramos productos con esa búsqueda' : 'Pronto habrá productos disponibles'}</p>
            {products.some((product) => product.isActive !== false) && <button type="button" onClick={() => { setQuery(''); setCategory('Todos'); }} className="mt-2 text-sm font-semibold text-violet-600">Limpiar búsqueda</button>}
          </div>
        )}
      </div>
    </section>
  </>;
}
