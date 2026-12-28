import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { PriceLevel } from '../models/subDetails.js';
import Organization from '../models/OragnizationModel.js';
import SecondaryUser from '../models/secondaryUserModel.js';
import { addProductSubDetails, editProductSubDetails, getProductSubDetails, deleteProductSubDetails } from '../controllers/productController.js';
import { priceLevelTypeFilter } from '../utils/priceLevelType.js';
import { normalizeHappyHour } from '../utils/happyHour.js';

const orgId = String(new mongoose.Types.ObjectId());
const id = String(new mongoose.Types.ObjectId());
const happyHour = { enabled: true, startTime: '16:00', endTime: '18:00', daysOfWeek: [0, 6] };

const mappingGodown = new mongoose.Types.ObjectId();
const mappings = (type) => (type === 'bar' ? ['beverage'] : type === 'restaurant' ? ['food'] : type === 'bar_and_restaurant' ? ['beverage', 'food'] : []).map((productType) => ({ productType, godownId: mappingGodown }));
const originalDb = mongoose.connection.db;
beforeEach(() => { mongoose.connection.db = { collection: () => ({ find: () => ({ toArray: async () => [{ _id: mappingGodown }] }) }) }; });
afterEach(() => { mongoose.connection.db = originalDb; });

const response = () => ({ status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } });

test('PriceLevel defaults Happy Hour off and retains legacy service flags', () => {
  const row = new PriceLevel({ pricelevel: 'Standard', cmp_id: orgId, Primary_user_id: id });
  assert.equal(row.validateSync(), undefined);
  assert.deepEqual(row.toObject().happyHour, { enabled: false, daysOfWeek: [] });
  assert.equal(row.dineIn, '');
  assert.equal(PriceLevel.collection.collectionName, 'pricelevels');
  const configured = new PriceLevel({ pricelevel: 'Evening', cmp_id: orgId, Primary_user_id: id, happyHour });
  assert.deepEqual(configured.toObject().happyHour, happyHour);
});

test('ERP create supports Happy Hour and legacy payloads with original service flags', async (t) => {
  t.mock.method(Organization, 'findOne', async () => ({}));
  t.mock.method(PriceLevel.prototype, 'save', async function () {
    assert.equal(this.dineIn, 'enabled');
    assert.equal(String(this.cmp_id), orgId);
    assert.equal(String(this.Primary_user_id), id);
    assert.deepEqual(this.toObject().happyHour, this.pricelevel === 'Evening' ? happyHour : { enabled: false, daysOfWeek: [] });
    return this;
  });
  for (const body of [{ happyHour, pricelevel: 'Evening', dineIn: 'enabled' }, { pricelevel: 'Legacy', dineIn: 'enabled' }]) {
    const res = response();
    await addProductSubDetails({ params: { orgId }, pUserId: id, body }, res);
    assert.equal(res.code, 201);
  }
});

test('ERP edit preserves omitted configuration and merges partial updates in company scope', async (t) => {
  const row = new PriceLevel({ pricelevel: 'Evening', cmp_id: orgId, Primary_user_id: id, happyHour });
  t.mock.method(PriceLevel, 'findOne', async () => row);
  const update = t.mock.method(PriceLevel, 'updateOne', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  for (const body of [{ pricelevel: 'Renamed', dineIn: 'enabled' }, { happyHour: { endTime: '19:00' } }, { happyHour: { enabled: false } }]) {
    const res = response();
    await editProductSubDetails({ params: { orgId, id }, query: { type: 'pricelevel' }, body }, res);
    assert.equal(res.code, 200);
    const [scope, fields] = update.mock.calls.at(-1).arguments;
    assert.deepEqual(scope, { _id: id, cmp_id: orgId });
    assert.deepEqual(fields, body.happyHour ? { happyHour: { ...happyHour, ...body.happyHour } } : body);
  }
});

test('ERP rejects malformed Happy Hour before writes on create and edit', async (t) => {
  t.mock.method(Organization, 'findOne', async () => ({}));
  t.mock.method(PriceLevel, 'findOne', async () => new PriceLevel({ happyHour }));
  const save = t.mock.method(PriceLevel.prototype, 'save', async () => { throw Error('Unexpected save'); });
  const update = t.mock.method(PriceLevel, 'updateOne', async () => { throw Error('Unexpected update'); });
  for (const invalid of [null, [], { enabled: 'true' }, { enabled: true, daysOfWeek: [] }, { startTime: '24:00' }, { ...happyHour, endTime: '16:00' }, { ...happyHour, endTime: '15:00' }, { ...happyHour, startTime: '23:00', endTime: '00:00' }, ...[[-1], [7], [0.5], ['0'], [1, 1]].map(daysOfWeek => ({ ...happyHour, daysOfWeek }))]) {
    const body = { pricelevel: 'Invalid', happyHour: invalid };
    const added = response();
    await addProductSubDetails({ params: { orgId }, pUserId: id, body }, added);
    assert.equal(added.code, 400);
    const edited = response();
    await editProductSubDetails({ params: { orgId, id }, query: { type: 'pricelevel' }, body }, edited);
    assert.equal(edited.code, 400);
  }
  assert.equal(save.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
  assert.deepEqual(normalizeHappyHour({ enabled: false }).value, { enabled: false, daysOfWeek: [] });
});

test('ERP read returns Happy Hour and delete retains company filtering', async (t) => {
  t.mock.method(SecondaryUser, 'findById', async () => ({ configurations: [] }));
  const find = t.mock.method(PriceLevel, 'find', async () => [{ _id: id, happyHour }]);
  const res = response();
  await getProductSubDetails({ params: { orgId }, query: { type: 'pricelevel' }, pUserId: id }, res);
  assert.equal(res.code, 200);
  assert.deepEqual(res.data.data[0].happyHour, happyHour);
  assert.deepEqual(find.mock.calls[0].arguments[0], { cmp_id: orgId, Primary_user_id: id, ...priceLevelTypeFilter() });
  const remove = t.mock.method(PriceLevel, 'findOneAndDelete', async () => ({ _id: id }));
  const deleted = response();
  await deleteProductSubDetails({ params: { orgId, id }, query: { type: 'pricelevel' } }, deleted);
  assert.equal(deleted.code, 200);
  assert.deepEqual(remove.mock.calls[0].arguments[0], { _id: id, cmp_id: orgId });
});


test('ERP type defaults, enum validation and explicit module list filters', async (t) => {
  assert.equal(new PriceLevel({}).priceLevelType, 'general');
  for (const type of ['general', 'bar', 'restaurant', 'bar_and_restaurant']) {
    const row = new PriceLevel({ pricelevel: 'Rates', cmp_id: orgId, Primary_user_id: id, priceLevelType: type });
    assert.equal(row.validateSync(), undefined);
  }
  assert.ok(new PriceLevel({ priceLevelType: 'hotel' }).validateSync().errors.priceLevelType);
  t.mock.method(SecondaryUser, 'findById', async () => ({ configurations: [] }));
  const find = t.mock.method(PriceLevel, 'find', async () => []);
  for (const priceLevelType of ['general', 'bar', 'restaurant', 'bar_and_restaurant', 'all']) {
    const res = response();
    await getProductSubDetails({ params: { orgId }, pUserId: id, query: { type: 'pricelevel', priceLevelType } }, res);
    assert.equal(res.code, 200);
    assert.deepEqual(find.mock.calls.at(-1).arguments[0], { cmp_id: orgId, Primary_user_id: id, ...priceLevelTypeFilter(priceLevelType) });
  }
  const invalid = response();
  await getProductSubDetails({ params: { orgId }, pUserId: id, query: { type: 'pricelevel', priceLevelType: 'hotel' } }, invalid);
  assert.equal(invalid.code, 400);
  assert.equal(find.mock.callCount(), 5);
});

test('ERP create and edit support every module and preserve omitted type and Happy Hour', async (t) => {
  t.mock.method(Organization, 'findOne', async () => ({}));
  const save = t.mock.method(PriceLevel.prototype, 'save', async function () { return this; });
  const row = new PriceLevel({ pricelevel: 'Rates', cmp_id: orgId, Primary_user_id: id, priceLevelType: 'bar', happyHour });
  t.mock.method(PriceLevel, 'findOne', async () => row);
  const update = t.mock.method(PriceLevel, 'updateOne', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  for (const priceLevelType of ['general', 'bar', 'restaurant', 'bar_and_restaurant']) {
    const created = response();
    await addProductSubDetails({ params: { orgId }, pUserId: id, body: { priceLevelType, pricelevel: 'Rates', godownMappings: mappings(priceLevelType) } }, created);
    assert.equal(created.code, 201);
    assert.equal(save.mock.calls.at(-1).this.priceLevelType, priceLevelType);
    const edited = response();
    await editProductSubDetails({ params: { orgId, id }, query: { type: 'pricelevel' }, body: { priceLevelType, godownMappings: mappings(priceLevelType) } }, edited);
    assert.equal(edited.code, 200);
    assert.deepEqual(update.mock.calls.at(-1).arguments, [{ _id: id, cmp_id: orgId }, { priceLevelType, godownMappings: mappings(priceLevelType) }]);
  }
  const omitted = response();
  await editProductSubDetails({ params: { orgId, id }, query: { type: 'pricelevel' }, body: { pricelevel: 'Renamed' } }, omitted);
  assert.equal(omitted.code, 200);
  assert.deepEqual(update.mock.calls.at(-1).arguments[1], { pricelevel: 'Renamed' });
  assert.equal(row.priceLevelType, 'bar');
  assert.deepEqual(row.toObject().happyHour, happyHour);
});

test('ERP rejects invalid types without writing data', async (t) => {
  t.mock.method(Organization, 'findOne', async () => ({}));
  t.mock.method(PriceLevel, 'findOne', async () => new PriceLevel({ priceLevelType: 'bar', happyHour }));
  const save = t.mock.method(PriceLevel.prototype, 'save', async () => {});
  const update = t.mock.method(PriceLevel, 'updateOne', async () => {});
  for (const priceLevelType of ['', 'hotel', 'BAR', 'all', null, 1, [], {}]) {
    const body = { pricelevel: 'Invalid', priceLevelType };
    const created = response();
    await addProductSubDetails({ params: { orgId }, pUserId: id, body }, created);
    assert.equal(created.code, 400);
    const edited = response();
    await editProductSubDetails({ params: { orgId, id }, query: { type: 'pricelevel' }, body }, edited);
    assert.equal(edited.code, 400);
  }
  assert.equal(save.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
});


test('ERP shared levels preserve one ID and support Happy Hour create, partial edit and disable', async (t) => {
  t.mock.method(Organization, 'findOne', async () => ({}));
  const save = t.mock.method(PriceLevel.prototype, 'save', async function () { return this; });
  const created = response();
  await addProductSubDetails({ params: { orgId }, pUserId: id, body: { pricelevel: 'Shared', priceLevelType: 'bar_and_restaurant', godownMappings: mappings('bar_and_restaurant'), happyHour } }, created);
  assert.equal(created.code, 201);
  const row = save.mock.calls[0].this;
  assert.equal(row.priceLevelType, 'bar_and_restaurant');
  assert.deepEqual(row.toObject().happyHour, happyHour);
  t.mock.method(PriceLevel, 'findOne', async () => row);
  const update = t.mock.method(PriceLevel, 'updateOne', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  for (const patch of [{ endTime: '19:00' }, { enabled: false }]) {
    const res = response();
    await editProductSubDetails({ params: { orgId, id: String(row._id) }, query: { type: 'pricelevel' }, body: { happyHour: patch } }, res);
    assert.equal(res.code, 200);
    assert.deepEqual(update.mock.calls.at(-1).arguments, [{ _id: String(row._id), cmp_id: orgId }, { happyHour: { ...happyHour, ...patch } }]);
  }
  assert.equal(save.mock.callCount(), 1);
});
