import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { PriceLevel } from '../models/subDetails.js';
import Organization from '../models/OragnizationModel.js';
import { addSubDetails, updatePriceLevels } from '../controllers/tallyController.js';

const cmp_id = String(new mongoose.Types.ObjectId());
const Primary_user_id = String(new mongoose.Types.ObjectId());
const id = String(new mongoose.Types.ObjectId());

const mappingGodown = new mongoose.Types.ObjectId();
const mappings = (type) => (type === 'bar' ? ['beverage'] : type === 'restaurant' ? ['food'] : type === 'bar_and_restaurant' ? ['beverage', 'food'] : []).map((productType) => ({ productType, godownId: mappingGodown }));
const originalDb = mongoose.connection.db;
beforeEach(() => { mongoose.connection.db = { collection: () => ({ find: () => ({ toArray: async () => [{ _id: mappingGodown }] }) }) }; });
afterEach(() => { mongoose.connection.db = originalDb; });

const response = () => ({ status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } });
const generalFilter = { $or: [{ priceLevelType: 'general' }, { priceLevelType: { $exists: false } }] };

function mockLogs(t) {
  t.mock.method(Organization, 'findById', () => ({ lean: () => ({ select: async () => ({ name: 'Test' }) }) }));
}

test('Tally module creates validate type and default omitted types to General', async (t) => {
  mockLogs(t);
  const find = t.mock.method(PriceLevel, 'findOne', async () => null);
  const saved = [];
  t.mock.method(PriceLevel.prototype, 'save', async function () { saved.push(this.priceLevelType); return this; });
  for (const priceLevelType of [undefined, 'general', 'bar', 'restaurant', 'bar_and_restaurant']) {
    const item = { pricelevel: 'Rates', cmp_id, Primary_user_id, ...(priceLevelType && { priceLevelType, godownMappings: mappings(priceLevelType) }) };
    const res = response();
    await addSubDetails({ path: '/master/addPriceLevels', body: { data: [item] } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.data.counts.success, 1);
    assert.deepEqual(find.mock.calls.at(-1).arguments[0], { pricelevel: 'Rates', cmp_id, ...(priceLevelType === 'general' ? generalFilter : priceLevelType ? { priceLevelType } : {}) });
  }
  assert.deepEqual(saved, ['general', 'general', 'bar', 'restaurant', 'bar_and_restaurant']);
  const invalid = response();
  await addSubDetails({ path: '/master/addPriceLevels', body: { data: [{ pricelevel: 'Invalid', cmp_id, Primary_user_id, priceLevelType: 'hotel' }] } }, invalid);
  assert.equal(invalid.data.counts.failed, 1);
  assert.equal(saved.length, 5);
});

test('Tally updates preserve omitted types and validate supplied types before writes', async (t) => {
  mockLogs(t);
  const row = new PriceLevel({ _id: id, pricelevel: 'Rates', cmp_id, Primary_user_id, priceLevelType: 'bar' });
  t.mock.method(PriceLevel, 'findOne', async () => row);
  const update = t.mock.method(PriceLevel, 'findByIdAndUpdate', async () => row);
  const item = { pricelevel: 'Rates', pricelevel_id: id, cmp_id, Primary_user_id };
  const res = response();
  await addSubDetails({ path: '/master/addPriceLevels', body: { data: [item] } }, res);
  assert.equal(res.data.counts.success, 1);
  assert.deepEqual(update.mock.calls[0].arguments[1], item);
  assert.equal(row.priceLevelType, 'bar');
  const invalid = response();
  await addSubDetails({ path: '/master/addPriceLevels', body: { data: [{ ...item, priceLevelType: null }] } }, invalid);
  assert.equal(invalid.data.counts.failed, 1);
  assert.equal(update.mock.callCount(), 1);
});

test('Tally general price mapping excludes module levels in company and owner scope', async (t) => {
  const find = t.mock.method(PriceLevel, 'find', async () => []);
  const res = response();
  await updatePriceLevels({ body: { data: { Priceleveles: [{ cmp_id, Primary_user_id, pricelevel: 'Bar', product_master_id: 'P1' }] } } }, res);
  assert.equal(res.code, 400);
  assert.deepEqual(res.data.unmappedPriceLevels, ['Bar']);
  const query = find.mock.calls[0].arguments[0];
  assert.equal(String(query.cmp_id), cmp_id);
  assert.equal(String(query.Primary_user_id), Primary_user_id);
  assert.deepEqual(query.$or, generalFilter.$or);
});


test('typed Tally shared imports match the shared type and retain its ID and Happy Hour', async (t) => {
  mockLogs(t);
  const happyHour = { enabled: true, startTime: '16:00', endTime: '19:00', daysOfWeek: [0] };
  const row = new PriceLevel({ _id: id, pricelevel: 'Local', cmp_id, Primary_user_id, priceLevelType: 'bar_and_restaurant', godownMappings: mappings('bar_and_restaurant'), happyHour });
  const find = t.mock.method(PriceLevel, 'findOne', async () => row);
  const update = t.mock.method(PriceLevel, 'findByIdAndUpdate', async () => row);
  const save = t.mock.method(PriceLevel.prototype, 'save', async () => {});
  const res = response();
  await addSubDetails({ path: '/master/addPriceLevels', body: { data: [{ pricelevel: 'Local', cmp_id, Primary_user_id, priceLevelType: 'bar_and_restaurant' }] } }, res);
  assert.equal(res.data.counts.success, 1);
  assert.deepEqual(find.mock.calls[0].arguments[0], { pricelevel: 'Local', cmp_id, priceLevelType: 'bar_and_restaurant' });
  assert.equal(String(update.mock.calls[0].arguments[0]), id);
  assert.equal(save.mock.callCount(), 0);
  assert.deepEqual(row.toObject().happyHour, happyHour);
});
