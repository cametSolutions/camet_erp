import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import VoucherSeries from '../models/VoucherSeriesModel.js';
import SecondaryUser from '../models/secondaryUserModel.js';
import Organization from '../models/OragnizationModel.js';
import { createVoucherSeries, editVoucherSeriesById, requireVoucherMasterAccess, requireVoucherSeriesReadAccess, getSeriesByVoucher } from '../controllers/voucherSeriesController.js';
const company = String(new mongoose.Types.ObjectId());
const owner = String(new mongoose.Types.ObjectId());
const response = () => ({ status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } });
const entry = { seriesName: 'Kitchen', prefix: 'KOT-', currentNumber: 100, lastUsedNumber: 100, widthOfNumericalPart: 4, under: 'restaurant' };

test('shared schema supports KOT, BOT and Laundry without changing collection', () => {
  for (const voucherType of ['memoRandom', 'bot', 'laundryallocation']) assert.equal(new VoucherSeries({ cmp_id: company, Primary_user_id: owner, voucherType, series: [entry] }).validateSync(), undefined);
  assert.equal(VoucherSeries.collection.collectionName, 'voucherseries');
});
test('KOT creation initializes the ERP counter and restaurant classification', async (t) => {
  t.mock.method(VoucherSeries, 'findOne', () => ({ lean: async () => null }));
  const save = t.mock.method(VoucherSeries.prototype, 'save', async function () { return this; });
  const res = response();
  await createVoucherSeries({ params: { cmp_id: company }, owner, body: { voucherType: 'memoRandom', newSeries: { ...entry, under: 'bar' } } }, res);
  assert.equal(res.code, 201);
  const row = save.mock.calls[0].this;
  assert.equal(row.series[0].lastUsedNumber, 100);
  assert.equal(row.series[0].under, 'restaurant');
});
test('KOT edit updates the effective counter with atomic snapshot protection', async (t) => {
  const doc = new VoucherSeries({ cmp_id: company, Primary_user_id: owner, voucherType: 'memoRandom', series: [entry] });
  t.mock.method(VoucherSeries, 'findOne', () => ({ lean: async () => doc.toObject() }));
  const write = t.mock.method(VoucherSeries, 'findOneAndUpdate', async () => doc);
  const req = { params: { cmp_id: company }, body: { seriesId: String(doc.series[0]._id), expectedCurrentNumber: 100, expectedLastUsedNumber: 100, updatedSeries: { ...entry, currentNumber: 120, under: 'bar' } } };
  let res = response(); await editVoucherSeriesById(req, res);
  assert.equal(res.code, 200);
  assert.equal(write.mock.calls[0].arguments[1].$set['series.$.lastUsedNumber'], 120);
  assert.equal(write.mock.calls[0].arguments[1].$set['series.$.under'], 'restaurant');
  assert.ok(write.mock.calls[0].arguments[0].$expr);
  req.body.expectedCurrentNumber = 99;
  res = response(); await editVoucherSeriesById(req, res); assert.equal(res.code, 409);
});
test('company and module permission guards deny access', async (t) => {
  const user = t.mock.method(SecondaryUser, 'findOne', () => ({ lean: async () => null }));
  let next = false;
  let res = response();
  const req = { params: { cmp_id: company }, sUserId: owner, owner, query: { voucherType: 'bot' } };
  await requireVoucherMasterAccess(req, res, () => { next = true; });
  assert.equal(res.code, 403); assert.equal(next, false);
  user.mock.mockImplementation(() => ({ lean: async () => ({ permissions: { voucher: true, restaurantManagement: false } }) }));
  t.mock.method(Organization, 'findOne', () => ({ lean: async () => ({ _id: company }) }));
  res = response(); await requireVoucherMasterAccess(req, res, () => { next = true; });
  assert.equal(res.code, 403); assert.equal(next, false);
});
test('ERP preview uses actual internal counter rather than editable display counter', async (t) => {
  t.mock.method(SecondaryUser, 'findById', async () => ({ configurations: [] }));
  t.mock.method(VoucherSeries, 'findOne', () => ({ lean: async () => ({ voucherType: 'memoRandom', series: [{ ...entry, currentNumber: 500 }] }) }));
  const res = response(); await getSeriesByVoucher({ params: { cmp_id: company }, query: { voucherType: 'memoRandom' }, sUserId: owner }, res);
  assert.equal(res.data.series[0].nextVoucherNumber, 'KOT-0100');
});

test('hotel and restaurant operators can read their series without Voucher Master access', async (t) => {
  const user = t.mock.method(SecondaryUser, 'findOne', () => ({ lean: async () => ({ permissions: { hotelManagement: true, voucher: false } }) }));
  t.mock.method(Organization, 'findOne', () => ({ lean: async () => ({ _id: company }) }));
  for (const voucherType of ['saleOrder', 'deliveryNote', 'sales', 'sale']) {
    const req = { params: { cmp_id: company }, sUserId: owner, owner, query: { voucherType } };
    let allowed = false;
    await requireVoucherSeriesReadAccess(req, response(), () => { allowed = true; });
    assert.equal(allowed, true, voucherType);
    const res = response();
    await requireVoucherMasterAccess(req, res, () => assert.fail('Hotel operator must not maintain series'));
    assert.equal(res.code, 403);
  }
  let res = response();
  await requireVoucherSeriesReadAccess({ params: { cmp_id: company }, query: { voucherType: 'purchase' } }, res, () => assert.fail('Unrelated type'));
  assert.equal(res.code, 403);
  user.mock.mockImplementation(() => ({ lean: async () => ({ permissions: { restaurantManagement: true, voucher: false } }) }));
  for (const voucherType of ['sales', 'memoRandom', 'bot']) {
    let allowed = false;
    await requireVoucherSeriesReadAccess({ params: { cmp_id: company }, query: { voucherType } }, response(), () => { allowed = true; });
    assert.equal(allowed, true, voucherType);
  }
  user.mock.mockImplementation(() => ({ lean: async () => ({ permissions: {} }) }));
  res = response();
  await requireVoucherSeriesReadAccess({ params: { cmp_id: company }, query: { voucherType: 'sales' } }, res, () => assert.fail('Missing permissions'));
  assert.equal(res.code, 403);
  user.mock.mockImplementation(() => ({ lean: async () => null }));
  res = response();
  await requireVoucherSeriesReadAccess({ params: { cmp_id: company }, query: { voucherType: 'sales' } }, res, () => assert.fail('Foreign user'));
  assert.equal(res.code, 403);
});
