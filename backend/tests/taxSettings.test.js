import test from 'node:test';
import assert from 'node:assert/strict';
import Organization from '../models/OragnizationModel.js';
import { defaultConfigurations } from '../helpers/organizationHelper.js';

test('new ERP organization configuration defaults Bar tax-inclusive pricing to false', () => {
  const row = new Organization({ name: 'Bar', configurations: [{}] });
  assert.equal(row.configurations[0].addRateWithTax.barSale, false);
  assert.equal(row.configurations[0].addRateWithTax.restaurantSale, false);
  assert.equal(defaultConfigurations[0].addRateWithTax.barSale, false);
});

test('ERP hydration preserves independent tax switches and unknown tax settings', () => {
  const taxes = { sale: true, restaurantSale: false, barSale: true, custom: 'retain' };
  const row = Organization.hydrate({ name: 'Bar', configurations: [{ addRateWithTax: taxes }] });
  assert.deepEqual(row.toObject().configurations[0].addRateWithTax, taxes);
  row.configurations[0].addRateWithTax = { ...row.configurations[0].addRateWithTax, sale: false };
  assert.equal(row.toObject().configurations[0].addRateWithTax.barSale, true);
  assert.equal(row.toObject().configurations[0].addRateWithTax.restaurantSale, false);
  assert.equal(row.toObject().configurations[0].addRateWithTax.custom, 'retain');
});

test('ERP retains legacy configuration without materializing other tax keys', () => {
  const row = Organization.hydrate({ name: 'Legacy', configurations: [{ addRateWithTax: { restaurantSale: true } }] });
  assert.deepEqual(row.toObject().configurations[0].addRateWithTax, { restaurantSale: true });
});
