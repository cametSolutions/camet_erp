import { PriceLevel } from '../models/subDetails.js';
import { priceLevelTypeFilter } from './priceLevelType.js';

// Imports and explicit partial edits merge prices. Legacy form saves reconcile
// their General rows separately below, preserving other modules and nested data.
const plain = (value) => value?.toObject ? value.toObject() : { ...value };
const defined = (value) => Object.fromEntries(Object.entries(plain(value)).filter(([, v]) => v !== undefined));
const reference = (value) => String(value?._id ?? value ?? '');
export function mergeProductPriceLevels(existing = [], incoming) {
  if (incoming === undefined) return existing.map(plain);
  if (!Array.isArray(incoming)) throw Object.assign(new Error('Priceleveles must be an array'), { status: 400 });
  const result = existing.map(plain);
  for (const value of incoming) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('Invalid price level'), { status: 400 });
    const patch = defined(value);
    const index = result.findIndex((row) => patch.pricelevel
      ? reference(row.pricelevel) === reference(patch.pricelevel)
      : patch._id && reference(row._id) === reference(patch._id));
    if (index < 0 && !patch.pricelevel) throw Object.assign(new Error('Price level reference is required'), { status: 400 });
    const row = index < 0 ? {} : result[index];
    // A changed master reference is a new level, not permission to repurpose an
    // existing level and its unit prices via a reused subdocument ID.
    if (index < 0 && result.some((entry) => patch._id && reference(entry._id) === reference(patch._id))) delete patch._id;
    if (patch.unitPrices !== undefined) {
      if (!Array.isArray(patch.unitPrices)) throw Object.assign(new Error('unitPrices must be an array'), { status: 400 });
      const units = (row.unitPrices ?? []).map(plain);
      for (const price of patch.unitPrices) {
        if (!price || typeof price !== 'object' || Array.isArray(price)) throw Object.assign(new Error('Invalid unit price'), { status: 400 });
        const unitPatch = defined(price);
        let unitIndex = units.findIndex((entry) => unitPatch._id && reference(entry._id) === reference(unitPatch._id));
        if (unitIndex < 0) unitIndex = units.findIndex((entry) => entry.unit === unitPatch.unit && Number(entry.quantity) === Number(unitPatch.quantity));
        if (unitIndex < 0) units.push(unitPatch);
        else units[unitIndex] = { ...units[unitIndex], ...unitPatch, _id: units[unitIndex]._id };
      }
      patch.unitPrices = units;
    }
    const merged = { ...row, ...patch };
    if (index < 0) result.push(merged);
    else result[index] = { ...merged, _id: row._id };
  }
  return result;
}

// Both legacy Product forms edit the General list returned by getAllSubDetails.
// A supplied table is authoritative only for that company-scoped list. Missing
// tables remain untouched; explicit merge mode supports partial API clients.
export async function reconcileProductPriceLevels(existing = [], incoming, scope, { mode = 'replace', session } = {}) {
  if (!['replace', 'merge'].includes(mode)) throw Object.assign(new Error('Invalid priceLevelsMode'), { status: 400 });
  const merged = mergeProductPriceLevels(existing, incoming);
  if (incoming === undefined || mode === 'merge') return merged;
  const managedLevels = await PriceLevel.find({ cmp_id: scope.cmp_id, ...priceLevelTypeFilter() }).select('_id').session(session ?? null).lean();
  const managed = new Set(managedLevels.map((level) => reference(level._id)));
  const submitted = new Set(incoming.map((row) => {
    if (row.pricelevel) return reference(row.pricelevel);
    const original = existing.find((level) => row._id && reference(level._id) === reference(row._id));
    return reference(original?.pricelevel);
  }));
  return merged.filter((row) => !managed.has(reference(row.pricelevel)) || submitted.has(reference(row.pricelevel)));
}

export const productEnhancementFields = ['productType', 'additional_unit', 'additional_unit_conversion', 'galleryImageId'];
export const pickDefined = (body, fields) => Object.fromEntries(fields.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));

// Compare the document version so concurrent pricing edits cannot be lost.
// Avoid array equality: hydration adds defaults absent from older stored rows.
export function productPriceFilter(scope, existing, changingPrices) {
  return changingPrices ? { ...scope, __v: existing.__v === undefined ? { $exists: false } : existing.__v } : scope;
}
