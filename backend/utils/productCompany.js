import mongoose from 'mongoose';
import Organization from '../models/OragnizationModel.js';
import SecondaryUser from '../models/secondaryUserModel.js';
import Product from '../models/productModel.js';

export async function productCompanyScope(req) {
  const owner = req.pUserId || req.owner;
  if (!owner) throw Object.assign(new Error('Authentication required'), { status: 401 });
  const supplied = [req.productCompanyId, req.params?.cmp_id, req.body?.cmp_id, req.body?.companyId, req.query?.cmp_id, req.query?.companyId].filter((id) => id !== undefined);
  let company = supplied[0];
  if (!company && req.params?.id) {
    const product = await Product.findOne({ _id: req.params.id, Primary_user_id: owner });
    if (!product) throw Object.assign(new Error('Product not found'), { status: 404 });
    company = product.cmp_id;
  }
  if (!mongoose.isObjectIdOrHexString(company) && !(company instanceof mongoose.Types.ObjectId)) throw Object.assign(new Error('A valid company is required'), { status: 400 });
  if (supplied.some((id) => String(id).toLowerCase() !== String(company).toLowerCase())) throw Object.assign(new Error('Company access denied'), { status: 403 });
  const organization = await Organization.findOne({ _id: company, owner });
  if (!organization) throw Object.assign(new Error('Company access denied'), { status: 403 });
  if (req.sUserId && !await SecondaryUser.findOne({ _id: req.sUserId, primaryUser: owner, organization: company })) throw Object.assign(new Error('Company access denied'), { status: 403 });
  return { cmp_id: company, Primary_user_id: owner };
}

export async function validateProductReferences(values, scope) {
  const { Brand, Category, Subcategory, Godown, PriceLevel } = await import('../models/subDetails.js');
  if (values.Priceleveles !== undefined && !Array.isArray(values.Priceleveles)) throw Object.assign(new Error('Priceleveles must be an array'), { status: 400 });
  if (values.Priceleveles?.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) throw Object.assign(new Error('Invalid price level'), { status: 400 });
  // Mongoose accepts a single godown object as a one-element array.
  const godowns = values.GodownList == null ? [] : Array.isArray(values.GodownList) ? values.GodownList : [values.GodownList];
  for (const [Model, ids] of [
    [Brand, [values.brand]], [Category, [values.category]], [Subcategory, [values.sub_category]],
    [Godown, godowns.map((row) => row?.godown)],
    [PriceLevel, (values.Priceleveles ?? []).map((row) => row.pricelevel)],
  ]) {
    const unique = [...new Set(ids.filter(Boolean).map((id) => String(id._id ?? id)))];
    if (unique.length && await Model.countDocuments({ _id: { $in: unique }, cmp_id: scope.cmp_id }) !== unique.length) throw Object.assign(new Error('Product reference does not belong to this company'), { status: 400 });
  }
}
