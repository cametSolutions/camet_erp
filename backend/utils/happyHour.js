// Accept partial configuration updates while preserving omitted settings.
export function normalizeHappyHour(input, existing = {}) {
  existing ??= {}
  const errors = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { errors: { happyHour: 'Enter a valid Happy Hour configuration.' } }
  }
  const value = { enabled: existing.enabled ?? false, daysOfWeek: existing.daysOfWeek ?? [] }
  for (const field of ['enabled', 'startTime', 'endTime', 'daysOfWeek']) {
    if (Object.hasOwn(existing, field) && existing[field] !== undefined) value[field] = existing[field]
    if (Object.hasOwn(input, field)) value[field] = input[field]
  }
  if (typeof value.enabled !== 'boolean') errors['happyHour.enabled'] = 'Choose whether Happy Hour is enabled.'
  for (const field of ['startTime', 'endTime']) {
    const time = value[field]
    if ((value.enabled || (time !== undefined && time !== '')) && (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
      errors[`happyHour.${field}`] = 'Enter a valid time in HH:mm format.'
    }
  }
  if (value.enabled && !errors['happyHour.startTime'] && !errors['happyHour.endTime'] && value.startTime >= value.endTime) errors['happyHour.endTime'] = 'End time must be later than start time.'
  if (!Array.isArray(value.daysOfWeek) || value.daysOfWeek.some((day) => !Number.isInteger(day) || day < 0 || day > 6) || new Set(value.daysOfWeek).size !== value.daysOfWeek.length || (value.enabled && !value.daysOfWeek.length)) {
    errors['happyHour.daysOfWeek'] = 'Select applicable weekdays (Sunday–Saturday).'
  }
  return { value, errors }
}
