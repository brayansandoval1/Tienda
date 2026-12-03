'use client';

import { create } from 'zustand';
import type { SavedDesignPayload } from '@/src/types/editorDesign';
import type { PriceCalculation } from '@/src/types/pricing';
import { calculateTotalPrice } from '@/services/addonsService.js';

type CartPricingContext = {
  product: Pick<import('@/src/config/products').Product, 'price' | 'basePrice' | 'discountPercentage' | 'pricingSchema' | 'pricingRules'>;
  selectedVariant: { id?: string; variantId?: string; variantIds?: string[]; priceDelta?: number; priceModifier?: number } | null;
  canvasState: { usedViewIds?: string[]; designedSideCount?: number; isDoubleSidedUsed?: boolean; hasDesign?: boolean; coveragePercentage?: number; backgroundCoversArea?: boolean };
  addons: Array<{ price: number; perSide?: boolean }>;
};

export type CartDesignItem = {
  kind?: 'design';
  id: string;
  productId: string;
  price: number;
  basePrice?: number;
  totalPrice?: number;
  minimumQuantity?: number;
  pricingContext?: CartPricingContext;
  pricingBreakdown?: PriceCalculation;
  addons?: Array<{ id: string; name: string; price: number; perSide?: boolean; userText?: string }>;
  selections: Record<string, unknown>;
  design: SavedDesignPayload;
  addedAt: number;
};

export type CartCatalogItem = {
  kind: 'catalog';
  id: string;
  productId: string;
  productName: string;
  imageUrl?: string;
  price: number;
  totalPrice: number;
  quantity: number;
  minimumQuantity: number;
  selectedOptions?: Array<{ optionId: string; optionName: string; valueId: string; valueLabel: string; priceModifier: number }>;
  selectedColors?: Array<{ meshName: string; label: string; color: string }>;
  addedAt: number;
};

export type CartItem = CartDesignItem | CartCatalogItem;

/**
 * Carrito en memoria. El checkout puede consumir `items` o enviarlos a su API;
 * no se persiste en localStorage porque PNG/SVG de alta resolución pueden ser
 * demasiado pesados para la cuota del navegador.
 */
type CartState = {
  items: CartItem[];
  addDesignItem: (item: CartDesignItem) => void;
  addCatalogItem: (item: CartCatalogItem) => void;
  updateQuantity: (itemId: string, quantity: number) => void;
  removeItem: (itemId: string) => void;
  clear: () => void;
};

export const useCartStore = create<CartState>((set) => ({
  items: [],
  addDesignItem: (item) => set((state) => ({ items: [...state.items, item] })),
  addCatalogItem: (item) => set((state) => ({ items: [...state.items, item] })),
  updateQuantity: (itemId, quantity) => set((state) => ({
    items: state.items.map((item) => {
      if (item.id !== itemId) return item;
      if (item.kind === 'catalog') {
        const nextQuantity = Math.max(item.minimumQuantity, Math.floor(Number(quantity) || item.minimumQuantity));
        return { ...item, quantity: nextQuantity, totalPrice: item.price * nextQuantity };
      }
      const nextQuantity = Math.max(item.minimumQuantity ?? 1, Math.floor(Number(quantity) || 1));
      if (!item.pricingContext) return { ...item, totalPrice: item.price * nextQuantity, design: { ...item.design, quantity: nextQuantity, totalPrice: item.price * nextQuantity } };
      const breakdown = calculateTotalPrice(
        item.pricingContext.product,
        item.pricingContext.selectedVariant,
        item.pricingContext.canvasState,
        item.pricingContext.addons,
        nextQuantity,
      );
      return {
        ...item,
        price: breakdown.discountedUnitPrice,
        totalPrice: breakdown.grandTotal,
        pricingBreakdown: breakdown,
        design: { ...item.design, quantity: nextQuantity, totalPrice: breakdown.grandTotal, pricingBreakdown: breakdown },
      };
    }),
  })),
  removeItem: (itemId) => set((state) => ({ items: state.items.filter((item) => item.id !== itemId) })),
  clear: () => set({ items: [] }),
}));
