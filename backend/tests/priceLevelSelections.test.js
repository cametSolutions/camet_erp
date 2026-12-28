import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Brand, Category, Subcategory, Godown, PriceLevel } from '../models/subDetails.js';
import SecondaryUser from '../models/secondaryUserModel.js';
import Product from '../models/productModel.js';
import SubGroup from '../models/subGroup.js';
import { fetchFilters, fetchAdditionalDetails, getAllSubDetails, getAllSubDetailsBasedUnder } from '../controllers/secondaryUserController.js';
import { fetchGodownsAndPriceLevels } from '../controllers/primaryUserController.js';
import { priceLevelTypeFilter, validatePriceLevelType } from '../utils/priceLevelType.js';

const cmp_id = String(new mongoose.Types.ObjectId());
const owner = String(new mongoose.Types.ObjectId());
const generalId = String(new mongoose.Types.ObjectId());
const barId = String(new mongoose.Types.ObjectId());
const response = () => ({ status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } });
const generalFilter = { $or: [{ priceLevelType: 'general' }, { priceLevelType: { $exists: false } }] };

// Independent expected filters ensure legacy records are included without $ne
// matching unknown module values or broadening company/owner predicates.
test('type filters accept only the enum and General includes missing fields', () => {
  assert.deepEqual(priceLevelTypeFilter(), generalFilter);
  assert.deepEqual(priceLevelTypeFilter('general'), generalFilter);
  assert.deepEqual(priceLevelTypeFilter('all'), {});
  assert.throws(() => validatePriceLevelType('all'), { status: 400 });
  for (const type of ['bar', 'restaurant', 'bar_and_restaurant']) assert.deepEqual(priceLevelTypeFilter(type), { priceLevelType: type });
  for (const type of [null, '', 'hotel', 'BAR', 1, [], {}]) {
    assert.throws(() => validatePriceLevelType(type), { status: 400 });
    assert.throws(() => priceLevelTypeFilter(type), { status: 400 });
  }
});

test('voucher filters default to General and retain company filtering', async (t) => {
  for (const model of [Brand, Category, Subcategory]) t.mock.method(model, 'find', async () => []);
  const find = t.mock.method(PriceLevel, 'find', async () => []);
  t.mock.method(SecondaryUser, 'findById', async () => ({ configurations: [] }));
  const res = response();
  await fetchFilters({ params: { cmp_id }, sUserId: owner }, res);
  assert.equal(res.code, 200);
  assert.deepEqual(find.mock.calls[0].arguments[0], { cmp_id, ...generalFilter });
});

for (const handler of [getAllSubDetails, getAllSubDetailsBasedUnder]) {
  test(`${handler.name} scopes pricing selections to the requested module`, async (t) => {
    for (const model of [Brand, Category, Subcategory, Godown]) t.mock.method(model, 'find', () => ({ select: async () => [] }));
    const find = t.mock.method(PriceLevel, 'find', () => ({ select: async () => [] }));
    const res = response();
    await handler({ params: { orgId: cmp_id }, owner, query: { under: 'restaurant' } }, res);
    assert.equal(res.code, 200);
    assert.deepEqual(find.mock.calls[0].arguments[0], { cmp_id, Primary_user_id: owner, ...(handler === getAllSubDetailsBasedUnder ? { priceLevelType: { $in: ['restaurant', 'bar_and_restaurant'] } } : generalFilter) });
    if (handler === getAllSubDetailsBasedUnder) {
      for (const under of ['bar', undefined, 'hotel']) {
        const scoped = response();
        await handler({ params: { orgId: cmp_id }, owner, query: { under } }, scoped);
        assert.equal(scoped.code, 200);
        assert.deepEqual(find.mock.calls.at(-1).arguments[0], { cmp_id, Primary_user_id: owner, ...(under === 'bar' ? { priceLevelType: { $in: ['bar', 'bar_and_restaurant'] } } : generalFilter) });
      }
    }
  });
}

test('allocation pricing selections retain company and owner scope and exclude module types', async (t) => {
  for (const model of [Godown, SubGroup]) t.mock.method(model, 'find', async () => []);
  const find = t.mock.method(PriceLevel, 'find', async () => []);
  const res = response();
  await fetchGodownsAndPriceLevels({ params: { cmp_id }, owner }, res);
  assert.equal(res.code, 200);
  const query = find.mock.calls[0].arguments[0];
  assert.equal(String(query.cmp_id), cmp_id);
  assert.equal(String(query.Primary_user_id), owner);
  assert.deepEqual(query.$or, generalFilter.$or);
});

for (const allocated of [false, true]) {
  test(`additional details exclude module levels from ${allocated ? 'user allocations' : 'product snapshots'}`, async (t) => {
    t.mock.method(SecondaryUser, 'findById', async () => ({ configurations: [{ organization: cmp_id, selectedPriceLevels: allocated ? [generalId, barId] : [] }] }));
    t.mock.method(Product, 'aggregate', async (pipeline) => pipeline.some(stage => stage.$unwind) ? [{ pricelevels: ['General', 'Bar', 'Restaurant'] }] : []);
    const find = t.mock.method(PriceLevel, 'find', () => ({ select: async () => [{ _id: generalId, pricelevel: 'General' }] }));
    const res = response();
    await fetchAdditionalDetails({ params: { cmp_id }, owner, sUserId: owner }, res);
    assert.deepEqual(res.data.priceLevels, allocated ? [generalId] : ['General']);
    assert.deepEqual(find.mock.calls[0].arguments[0], { cmp_id, Primary_user_id: owner, ...generalFilter });
  });
}
