import type { MedicineBatch, MedicineWithPrice } from '../types';
import { computeGstLine } from './gst';

const positivePrice = (value: unknown): number | undefined => {
  if (value == null || value === '') return undefined;
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : undefined;
};

/** Prices are for a whole stocked pack; loose-unit conversion happens at billing. */
export function resolveDispensePrice(
  medicine?: Pick<MedicineWithPrice, 'id' | 'sellingPrice'>,
  batch?: Pick<MedicineBatch, 'medicineId' | 'mrp'>,
): { unitPrice: number; source: 'batch' | 'medicine' | 'missing' } {
  if (!medicine) return { unitPrice: 0, source: 'missing' };
  const mrp = batch?.medicineId === medicine.id ? positivePrice(batch.mrp) : undefined;
  if (mrp !== undefined) return { unitPrice: mrp, source: 'batch' };
  const savedPrice = positivePrice(medicine.sellingPrice);
  if (savedPrice !== undefined) return { unitPrice: savedPrice, source: 'medicine' };
  return { unitPrice: 0, source: 'missing' };
}

/** Round once after multiplying the exact proportional pack price by quantity.
 * Rounding each tablet's rate first can make a full strip cost more than MRP.
 */
export function computeRetailMedicineLine(input: {
  quantity: number; packPrice: number; packSize: number; sellLoose: boolean;
  discountPercent?: number; discountAmount?: number; gstRate: number;
}) {
  return computeGstLine({
    quantity: input.quantity,
    unitPrice: input.sellLoose ? input.packPrice / Math.max(0.001, input.packSize) : input.packPrice,
    discountPercent: input.discountPercent,
    discountAmount: input.discountAmount,
    gstRate: input.gstRate,
    priceIncludesGst: true,
  });
}

export function retailPriceError(packPrice: number, printedMrp?: number | null): string | undefined {
  if (!Number.isFinite(packPrice) || packPrice <= 0) return 'Enter a valid pack selling price.';
  if (Number.isFinite(printedMrp) && Number(printedMrp) > 0 && packPrice > Number(printedMrp)) {
    return 'Selling price cannot exceed the selected batch MRP (including all taxes).';
  }
}
