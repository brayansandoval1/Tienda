import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { type Product, PRODUCTS as initialProducts } from '@/src/config/products';

const PRODUCT_DB_NAME = 'regalolab-product-data';
const PRODUCT_DB_STORE = 'zustand-state';
let productDbPromise: Promise<IDBDatabase> | undefined;

function openProductDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB no está disponible.'));
  if (!productDbPromise) {
    const pending: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(PRODUCT_DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(PRODUCT_DB_STORE)) request.result.createObjectStore(PRODUCT_DB_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('No se pudo abrir IndexedDB.'));
      request.onblocked = () => reject(new Error('La base local está bloqueada por otra pestaña.'));
    });
    productDbPromise = pending.catch((error) => {
      productDbPromise = undefined;
      throw error;
    });
  }
  return productDbPromise!;
}

const productStorage = {
  async getItem(name: string): Promise<string | null> {
    // Zustand persist también se evalúa durante SSR. No intentes abrir
    // IndexedDB ni leer localStorage hasta que exista el navegador.
    if (typeof window === 'undefined') return null;
    try {
      const database = await openProductDatabase();
      const stored = await new Promise<string | null>((resolve, reject) => {
        const transaction = database.transaction(PRODUCT_DB_STORE, 'readonly');
        const request = transaction.objectStore(PRODUCT_DB_STORE).get(name);
        request.onsuccess = () => resolve(typeof request.result === 'string' ? request.result : null);
        request.onerror = () => reject(request.error ?? new Error('No se pudo leer el catálogo.'));
      });
      if (stored !== null) return stored;

      // Migra la versión anterior guardada en localStorage sin borrar su copia.
      const legacy = localStorage.getItem(name) ?? localStorage.getItem('product-storage');
      if (legacy !== null) {
        try {
          const transaction = database.transaction(PRODUCT_DB_STORE, 'readwrite');
          transaction.objectStore(PRODUCT_DB_STORE).put(legacy, name);
        } catch (error) {
          console.warn('[STORAGE] Se leyó el catálogo anterior; la migración se reintentará al guardar.', error);
        }
      }
      return legacy;
    } catch (error) {
      console.error('[STORAGE] No se pudo leer IndexedDB:', error);
      return localStorage.getItem(name) ?? localStorage.getItem('product-storage');
    }
  },
  async setItem(name: string, value: string): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      const database = await openProductDatabase();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(PRODUCT_DB_STORE, 'readwrite');
        transaction.objectStore(PRODUCT_DB_STORE).put(value, name);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('No se pudo guardar el catálogo.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Se canceló el guardado del catálogo.'));
      });
      // Evita volver a alcanzar el límite de localStorage; IndexedDB ya contiene
      // el estado completo y persistente del catálogo.
      localStorage.removeItem(name);
      localStorage.removeItem('product-storage');
    } catch (error) {
      console.error('[STORAGE] No se pudo guardar el catálogo en IndexedDB:', error);
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('editor:storage-quota-error'));
      throw error;
    }
  },
  async removeItem(name: string): Promise<void> {
    if (typeof window === 'undefined') return;
    const database = await openProductDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(PRODUCT_DB_STORE, 'readwrite');
      transaction.objectStore(PRODUCT_DB_STORE).delete(name);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('No se pudo borrar el catálogo.'));
    });
    localStorage.removeItem(name);
    localStorage.removeItem('product-storage');
  },
};

export type { ColorVariant, CustomizablePart, MeshSettings, PrintArea3DBox, Product, ProductOption, ProductOptionValue, ProductOptionView, ProductVariant, ProductView } from '@/src/config/products';

export interface ProductState {
  products: Product[];
  setProducts: (products: Product[]) => void;
  addProduct: (product: Product) => void;
  updateProduct: (product: Product) => void;
  removeProduct: (productId: string) => void;
  getProductById: (productId: string) => Product | undefined;
}

/**
 * Store global de productos personalizables con persistencia en localStorage
 * (mientras conectamos Supabase).
 */
export const useProductStore = create<ProductState>()(
  persist(
    (set, get) => ({
      products: initialProducts,
      setProducts: (products) => set({ products }),
      addProduct: (product) =>
        set((state) => ({ products: [...state.products, { ...product, updatedAt: Date.now() }] })),
      updateProduct: (updatedProduct) =>
        set((state) => ({
          products: state.products.map((p) =>
            p.id === updatedProduct.id ? { ...updatedProduct, updatedAt: Date.now() } : p,
          ),
        })),
      removeProduct: (productId) =>
        set((state) => ({
          products: state.products.filter((p) => p.id !== productId),
        })),
      getProductById: (productId: string) => {
        return get().products.find((p) => p.id === productId);
      },
    }),
    {
      // Admin y Editor comparten la misma clave. Se consulta primero esta
      // fuente y se lee la clave anterior sólo como migración transparente.
      name: 'custom_products',
      storage: createJSONStorage(() => productStorage),
      partialize: (state) => ({ products: state.products }),
      // Sólo se siembra el catálogo cuando no existe ningún estado persistido.
      // Una lista vacía es válida: significa que el usuario eliminó todos los
      // productos y no debe volver a mostrar los mocks al recargar.
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<ProductState> | undefined;
        if (!persisted || !Array.isArray(persisted.products)) return currentState;
        const merged = {
          ...currentState,
          ...persisted,
        };
        if (merged.products.length) {
          // Los productos guardados antes de añadir variantes no incluyen
          // `colors`. Conservamos las personalizaciones persistidas, pero les
          // completamos las variantes actuales del catálogo por su mismo id.
          merged.products = merged.products.map((persistedProduct) => {
            const catalogProduct = initialProducts.find((product) => product.id === persistedProduct.id);
            if (!catalogProduct) return persistedProduct;

            return {
              ...persistedProduct,
              customizableParts: persistedProduct.customizableParts ?? catalogProduct.customizableParts,
              colors: persistedProduct.colors?.length ? persistedProduct.colors : catalogProduct.colors,
              options: persistedProduct.options?.length ? persistedProduct.options : catalogProduct.options,
              views: persistedProduct.views.map((persistedView) => {
                const catalogView = catalogProduct.views.find((view) => view.id === persistedView.id);
                return {
                  ...persistedView,
                  colorVariants: persistedView.colorVariants?.length
                    ? persistedView.colorVariants
                    : catalogView?.colorVariants,
                };
              }),
            };
          });
        }
        return merged;
      },
    },
  ),
);
