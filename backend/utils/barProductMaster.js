import foodProductImageKeys from './foodProductImageKeys.json' with { type: 'json' };
import mongoose from 'mongoose';
import { Category, Godown } from '../models/subDetails.js';

const unitCodes = new Set(["BAG", "BAL", "BDL", "BKL", "BOU", "BOX", "BTL", "BUN", "CAN", "CBM", "CCM", "CMS", "CTN", "DOZ", "DRM", "GGK", "GMS", "GRS", "GYD", "KGS", "KLR", "KME", "LTR", "MLT", "MTR", "MTS", "NOS", "PAC", "PEG", "PCS", "PRS", "QTL", "ROL", "SET", "SQF", "SQM", "SQY", "TBS", "TGM", "THD", "TON", "TUB", "UGS", "UNT", "YDS", "OTH", "DAY", "GLS", "SHT", "JIG", "QTR", "HBT", "NIP", "CRT", "CAS", "TIN", "MUG", "PIT"]);
export const barProductFields = ['product_name', 'itemCode', 'category', 'hsn_id', 'hsn_code', 'purchase_price', 'purchase_cost', 'unit', 'unit_conversion', 'alt_unit', 'alt_unit_conversion', 'additional_unit', 'additional_unit_conversion', 'galleryImageId', 'product_image'];
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export function barProductType(req) {
  const type = req.query.productType;
  if (!['food', 'beverage'].includes(type)) fail('Select Food or Beverage productType.');
  if (req.body?.productType !== undefined && req.body.productType !== type) fail('Product type mismatch.');
  return type;
}
export async function productHasReferences(scope, id) {
  const ids = [id, String(id)];
  const company = new mongoose.Types.ObjectId(scope.cmp_id);
  const refs = [
    ...['sales', 'purchases', 'invoices', 'proformainvoices', 'creditnotes', 'debitnotes', 'vansales', 'stocktransfers'].map((collection) => [collection, ['items._id', 'items.productId', 'items.product_id', 'returnAllocations.products.productId']]),
    ['kots', ['items._id', 'items.itemId', 'items.product_id', 'kitchenBatches.items.itemId', 'kitchenBatches.items._id']],
  ];
  const hits = await Promise.all(refs.map(([collection, paths]) => mongoose.connection.db.collection(collection).findOne({ cmp_id: { $in: [company, String(company)] }, $or: paths.map((path) => ({ [path]: { $in: ids } })) }, { projection: { _id: 1 } })));
  return hits.some(Boolean);
}
export function productHasStock(product) {
  return Number(product.balance_stock ?? 0) !== 0 || (product.GodownList ?? []).some((row) => Number(row.balance_stock ?? 0) !== 0);
}
export async function barProductValues(req, scope, existing) {
  const type = barProductType(req);
  const body = req.body ?? {};
  if (['Priceleveles', 'sellingPrices', 'GodownList', 'balance_stock', 'Primary_user_id', 'unitConversions'].some((key) => key in body)) fail('Stock, pricing and ownership fields cannot be changed through Bar Product Master.');
  const values = Object.fromEntries(barProductFields.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
  if ('category' in values && (typeof values.category !== 'string' || !mongoose.isObjectIdOrHexString(values.category))) fail('Select a valid category.');
  if ('hsn_code' in values && typeof values.hsn_code !== 'string') fail('Select an HSN code.');
  if (values.product_image) fail('Product images must use gallery selections.');
  if (type === 'food' && values.galleryImageId != null && !['food', 'chicken-wings', ...foodProductImageKeys].includes(values.galleryImageId)) fail('Select a Food gallery image.');
  const current = { ...(existing?.toObject?.() ?? existing ?? {}), ...values };
  for (const key of ['product_name', 'itemCode']) if (typeof current[key] !== 'string' || !current[key].trim()) fail(`Enter ${key === 'itemCode' ? 'an item code' : 'a product name'}.`);
  for (const key of ['product_name', 'itemCode']) if (values[key] !== undefined) values[key] = values[key].trim();
  const unitsChanged = !existing || ['unit', 'alt_unit', 'additional_unit', 'unit_conversion', 'alt_unit_conversion', 'additional_unit_conversion'].some((key) => key in values && values[key] !== existing[key]);
  if (unitsChanged) {
    if (existing && (productHasStock(existing) || await productHasReferences(scope, existing._id))) fail('Unit configuration cannot change while this product has stock or transaction references.', 409);
    if (existing && existing.alt_unit && existing.unit_conversion !== 1) fail('Verify legacy conversion conventions in ERP before changing these units.', 409);
    if (current.unit_conversion !== 1) fail('The base-unit conversion factor must be 1.');
    const selected = [];
    for (const [unitKey, factorKey] of [['unit', 'unit_conversion'], ['alt_unit', 'alt_unit_conversion'], ['additional_unit', 'additional_unit_conversion']]) {
      const unit = current[unitKey];
      if (unitKey !== 'unit' && !unit) { if (unitKey in values) values[factorKey] = null; continue; }
      if (!unitCodes.has(unit) || selected.includes(unit)) fail('Select distinct ERP unit codes.');
      selected.push(unit);
      if (!Number.isFinite(current[factorKey]) || current[factorKey] <= 0) fail('Unit conversion factors must be positive base-unit factors.');
    }
  }
  if (values.itemCode && await mongoose.connection.db.collection('products').findOne({ cmp_id: new mongoose.Types.ObjectId(scope.cmp_id), itemCode: { $regex: `^${values.itemCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }, ...(existing && { _id: { $ne: existing._id } }) })) fail('This item code is already in use.', 409);
  for (const key of ['purchase_price', 'purchase_cost']) if (key in values && values[key] !== null && (!Number.isFinite(values[key]) || values[key] < 0)) fail('Purchase values must be nonnegative numbers.');
  if ('category' in values || !existing) {
    const category = await Category.findOne({ _id: current.category, cmp_id: scope.cmp_id, under: type === 'food' ? 'restaurant' : 'bar' });
    if (!category) fail('Select a category for this master and company.');
    if (type === 'beverage') { values.galleryImageId = category.image_key ?? null; values.product_image = ''; }
  } else if (type === 'beverage') { delete values.galleryImageId; delete values.product_image; }
  if (!existing) {
    const defaults = await Godown.find({ ...scope, defaultGodown: true }).limit(2);
    if (defaults.length !== 1) fail('Configure exactly one default godown in ERP.');
    Object.assign(values, { productType: type, unit_conversion: 1, balance_stock: 0, GodownList: [{ godown: defaults[0]._id, balance_stock: 0, batch: 'Primary Batch' }] });
  }
  return values;
}
