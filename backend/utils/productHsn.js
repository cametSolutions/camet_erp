import mongoose from 'mongoose';
import Hsn from '../models/hsnModel.js';

// No code-to-ID lookup here: legacy ERP and Tally codes stay unlinked.
export async function reconcileProductHsn(values, scope, existing, { required = false, tally = false } = {}) {
  const hasCode = values.hsn_code !== undefined;
  const hasId = values.hsn_id !== undefined;
  const code = hasCode ? values.hsn_code : existing?.hsn_code;
  const codeChanged = hasCode && String(code ?? '') !== String(existing?.hsn_code ?? '');
  if (tally) {
    delete values.hsn_id;
    if (existing && codeChanged) values.hsn_id = null;
    return values;
  }
  if (!hasCode && !hasId && !required) return values;
  if (required && hasId && !values.hsn_id) throw Object.assign(new Error('Select a company HSN record.'), { status: 400 });
  if (!required && (!hasId || values.hsn_id == null) && !codeChanged) {
    if (hasId) values.hsn_id = existing?.hsn_id ?? null;
    return values;
  }
  if (hasId && values.hsn_id != null && !mongoose.isObjectIdOrHexString(values.hsn_id)) throw Object.assign(new Error('Select a valid HSN ID and code.'), { status: 400 });
  const id = values.hsn_id || (!codeChanged ? existing?.hsn_id : null);
  if (!id) {
    if (required) throw Object.assign(new Error('Select a company HSN record.'), { status: 400 });
    if (existing && codeChanged) values.hsn_id = null;
    else if (hasId && existing?.hsn_id) values.hsn_id = existing.hsn_id;
    return values;
  }
  if (!mongoose.isObjectIdOrHexString(id) || typeof code !== 'string' || !code.trim()) throw Object.assign(new Error('Select a valid HSN ID and code.'), { status: 400 });
  const record = await Hsn.findOne({ _id: id, cpm_id: String(scope.cmp_id), Primary_user_id: String(scope.Primary_user_id), hsn: code }).lean();
  if (!record) throw Object.assign(new Error('HSN ID and code must match a record in this company.'), { status: 400 });
  values.hsn_id = record._id;
  values.hsn_code = record.hsn;
  return values;
}
