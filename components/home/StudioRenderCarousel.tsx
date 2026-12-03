'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useState } from 'react';
import { useProductStore, type Product } from '@/src/store/useProductStore';

const Product3DViewer = dynamic(() => import('@/components/editor/Product3DViewer'), { ssr: false });
type StudioSlide = Product;

const fullPreviewArea = {
  left: 0, top: 0, width: 800, height: 800,
  canvasWidth: 800, canvasHeight: 800,
  viewId: 'studio-preview', viewIndex: 0, viewCount: 1,
};

export default function StudioRenderCarousel() {
  const products = useProductStore((state) => state.products);
  const slides = useMemo<StudioSlide[]>(() => products
    .filter((product) => product.isActive !== false && product.publicationStatus !== 'draft')
    // Para aislar realmente el producto hace falta su geometría 3D. Las
    // portadas/mockups son escenas planas y volverían a traer sus fondos.
    .filter((product) => Boolean(product.model3dUrl?.trim())), [products]);
  const [activeIndex, setActiveIndex] = useState(0);
  const activeSlide = slides[activeIndex] ?? slides[0];

  useEffect(() => {
    setActiveIndex((index) => slides.length ? index % slides.length : 0);
  }, [slides.length]);

  useEffect(() => {
    if (slides.length < 2) return;
    const timer = window.setInterval(() => {
      setActiveIndex((index) => (index + 1) % slides.length);
    }, 4800);
    return () => window.clearInterval(timer);
  }, [slides.length]);

  const move = (direction: number) => {
    setActiveIndex((index) => (index + direction + slides.length) % slides.length);
  };

  return (
    <div className="relative grid aspect-[.98] place-items-center overflow-hidden rounded-[1.45rem] border border-white bg-[radial-gradient(circle_at_50%_32%,rgba(221,214,254,.9),transparent_24%),radial-gradient(circle_at_20%_80%,rgba(191,219,254,.65),transparent_27%),#f8f4ff]">
      <div className="absolute inset-0 bg-[linear-gradient(rgba(109,88,150,.04)_1px,transparent_1px),linear-gradient(90deg,rgba(109,88,150,.04)_1px,transparent_1px)] bg-[size:34px_34px]" />
      {activeSlide ? (
        <div key={activeSlide.id} className="studio-product absolute inset-0 z-10">
          <Product3DViewer
            product={activeSlide}
            componentColors={Object.fromEntries((activeSlide.customizableParts ?? []).map((part) => [part.meshName, part.defaultColor || '#cbd5e1']))}
            enabledMeshNames={(activeSlide.customizableParts ?? []).filter((part) => part.enabled !== false).map((part) => part.meshName)}
            scene3DPlacement={{ x: 0, y: 0, scale: 1.4 }}
            showSafeAreaGuide
            safeArea={{ ...fullPreviewArea, viewCount: Math.max(1, activeSlide.views?.length ?? 1) }}
            hideSafeAreaOverlay
            compact
            allowPreviewZoom={false}
            showGroundGrid={false}
            waitForModelReady
            hideModelFallback
            viewerBackgroundColor="#ffffff"
            loadingPlaceholderColor="#ffffff"
            hideLoadingMessage
          />
        </div>
      ) : (
        <div className="relative z-10 grid h-[88%] w-[88%] place-items-center rounded-3xl border border-white/70 bg-white/35 text-sm font-medium text-slate-500">
          Asigna un modelo 3D a tus productos para mostrarlos aquí sin fondo
        </div>
      )}
    </div>
  );
}
