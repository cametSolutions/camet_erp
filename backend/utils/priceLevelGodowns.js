import mongoose from 'mongoose'

export function mappingProductTypes(type) {
  return type === 'bar' ? ['beverage'] : type === 'restaurant' ? ['food'] : type === 'bar_and_restaurant' ? ['beverage', 'food'] : []
}

// The field is optional for legacy storage, but explicit module configuration
// requires one mapping per applicable product type. Godowns are company masters.
export async function validateGodownMappings(input, type, companyId) {
  const applicable = mappingProductTypes(type)
  const errors = {}, seen = new Set(), value = []
  if (input !== undefined && !Array.isArray(input)) errors.godownMappings = 'Enter valid godown mappings.'
  for (const row of Array.isArray(input) ? input : []) {
    if (!row || typeof row !== 'object' || !applicable.includes(row.productType)) {
      errors.godownMappings = 'Select only product types applicable to this price level.'
      continue
    }
    const key = `godownMappings.${row.productType}`
    if (seen.has(row.productType)) errors[key] = 'Select only one godown for this product type.'
    seen.add(row.productType)
    if (!mongoose.isObjectIdOrHexString(row.godownId)) errors[key] = `Select a valid ${row.productType} godown.`
    else value.push({ productType: row.productType, godownId: new mongoose.Types.ObjectId(row.godownId) })
  }
  for (const productType of applicable) if (!seen.has(productType)) errors[`godownMappings.${productType}`] = `Select a ${productType} godown.`
  if (!Object.keys(errors).length && value.length) {
    const godowns = await mongoose.connection.db.collection('godowns').find({ cmp_id: new mongoose.Types.ObjectId(companyId), _id: { $in: value.map((row) => row.godownId) } }, { projection: { _id: 1 } }).toArray()
    const available = new Set(godowns.map((row) => String(row._id)))
    for (const row of value) if (!available.has(String(row.godownId))) errors[`godownMappings.${row.productType}`] = 'Select an existing godown belonging to this company.'
  }
  if (Object.keys(errors).length) throw Object.assign(new Error('Check the godown mappings.'), { status: 400, code: 'PRICE_LEVEL_VALIDATION', errors })
  return input === undefined && !applicable.length ? undefined : value
}

export async function resolveGodownMappings(body, existing, companyId, { preserveLegacyOmission = false } = {}) {
  const supplied = Object.hasOwn(body, 'godownMappings')
  if (preserveLegacyOmission && !supplied && !Object.hasOwn(body, 'priceLevelType')) return undefined
  const type = body.priceLevelType ?? existing?.priceLevelType ?? 'general'
  let input = supplied ? body.godownMappings : existing?.godownMappings
  if (!supplied && body.priceLevelType && body.priceLevelType !== existing?.priceLevelType && Array.isArray(input)) {
    input = input.filter((row) => mappingProductTypes(type).includes(row.productType))
  }
  return validateGodownMappings(input, type, companyId)
}
