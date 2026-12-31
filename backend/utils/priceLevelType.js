export const priceLevelTypes = ['general', 'bar', 'restaurant']

export function validatePriceLevelType(value) {
  if (!priceLevelTypes.includes(value)) {
    const error = new Error('Select a valid price level type.')
    Object.assign(error, { status: 400, code: 'PRICE_LEVEL_VALIDATION', errors: { priceLevelType: error.message } })
    throw error
  }
  return value
}

// Missing fields on legacy records are General; reads never migrate records.
export function priceLevelTypeFilter(value = 'general') {
  if (value === 'all') return {}
  validatePriceLevelType(value)
  return value === 'general'
    ? { $or: [{ priceLevelType: 'general' }, { priceLevelType: { $exists: false } }] }
    : { priceLevelType: value }
}
