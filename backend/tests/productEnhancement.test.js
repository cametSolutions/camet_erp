import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import Product from '../models/productModel.js';
import Organization from '../models/OragnizationModel.js';
import SecondaryUser from '../models/secondaryUserModel.js';
import Hsn from '../models/hsnModel.js';
import { PriceLevel, Godown } from '../models/subDetails.js';
import { addProduct, editProduct, productDetails, deleteProduct } from '../controllers/productController.js';
import { addItem, updateItem, deleteItem } from '../controllers/restaurantController.js';
import { saveProductsFromTally, updatePriceLevels } from '../controllers/tallyController.js';
import { importItemsFromExcel } from '../controllers/importProductForHotel.js';
import { mergeProductPriceLevels, productPriceFilter } from '../utils/productPricing.js';

const id = () => new mongoose.Types.ObjectId();
const owner = id(), company = id(), otherCompany = id(), user = id(), general = id(), bar = id(), godown = id();
const response = () => ({ status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } });
const request = (body = {}, params = {}, extra = {}) => ({ owner, sUserId: user, body, params: { cmp_id: String(company), ...params }, query: {}, ...extra });
let mongo, folder, exited;

// A disposable replica set enables real transactional CRUD. Never loads .env or
// connects to the app database. Requires mongod on PATH or MONGOD_BINARY.
before(async () => {
  mongoose.set('autoIndex', false);
  folder = await mkdtemp(join(tmpdir(), 'product-regression-'));
  const socket = createServer();
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  mongo = spawn(process.env.MONGOD_BINARY || 'mongod', ['--dbpath', folder, '--port', String(port), '--bind_ip', '127.0.0.1', '--replSet', 'productTest', '--noauth', '--quiet', '--logpath', join(folder, 'mongo.log')], { stdio: 'ignore' });
  exited = new Promise((resolve) => mongo.once('exit', resolve));
  mongo.once('error', () => {});
  await mongoose.connect(`mongodb://127.0.0.1:${port}/product_test?directConnection=true`, { serverSelectionTimeoutMS: 15000 });
  await mongoose.connection.db.admin().command({ replSetInitiate: { _id: 'productTest', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  for (let count = 0; count < 200; count++) {
    if ((await mongoose.connection.db.admin().command({ hello: 1 })).isWritablePrimary) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Test replica set did not elect a primary');
}, { timeout: 25000 });

after(async () => {
  await mongoose.disconnect();
  if (mongo?.pid) { mongo.kill('SIGTERM'); await exited; }
  if (folder) await rm(folder, { recursive: true, force: true });
});
beforeEach(async () => {
  // Clear only this isolated test database, preserving collections for transactions.
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
  await Organization.collection.insertMany([{ _id: company, owner, name: 'Test' }, { _id: otherCompany, owner, name: 'Other' }]);
  await SecondaryUser.collection.insertOne({ _id: user, primaryUser: owner, organization: [company] });
  await PriceLevel.collection.insertMany([
    { _id: general, pricelevel: 'Standard', cmp_id: company, Primary_user_id: owner },
    { _id: bar, pricelevel: 'Bar', priceLevelType: 'bar', cmp_id: company, Primary_user_id: owner },
  ]);
  await Godown.collection.insertOne({ _id: godown, cmp_id: company, Primary_user_id: owner, defaultGodown: true });
  await Hsn.collection.insertOne({ hsn: '2208' });
  await Product.createCollection();
});
async function seed(values = {}) {
  return Product.create({ product_name: 'Drink', cmp_id: company, Primary_user_id: owner, unit: 'ML', unit_conversion: 750, alt_unit: 'Bottle', alt_unit_conversion: 1, balance_stock: 23.5, product_master_id: 'P1', productType: 'beverage', additional_unit: 'Case', additional_unit_conversion: 12000, galleryImageId: 'whisky', isBeverage: true, unitConversions: [{ fromUnit: 'Bottle', fromQuantity: 1, toUnit: 'ML', toQuantity: 750 }], Priceleveles: [
    { pricelevel: general, pricerate: 100, priceDisc: 5, applicabledt: '2026-12-19', unitPrices: [{ unit: 'ML', quantity: 30, pricerate: 20, happyHourRate: 15 }, { unit: 'ML', quantity: 60, pricerate: 35 }] },
    { pricelevel: bar, pricerate: 200, unitPrices: [{ unit: 'Bottle', quantity: 1, pricerate: 400 }] },
  ], GodownList: [{ godown, balance_stock: 23.5, batch: 'Original' }], ...values });
}
const stored = (row) => Product.findById(row._id).lean();

test('legacy and unit-only schema validation supports decimals, zero and null Happy Hour', () => {
  for (const Priceleveles of [[{ pricerate: 0 }], [{ unitPrices: [{ unit: 'Bottle', quantity: 0.5, pricerate: 0 }] }]]) {
    const row = new Product({ product_name: 'Test', cmp_id: company, Primary_user_id: owner, unit: 'Bottle', Priceleveles });
    assert.equal(row.validateSync(), undefined);
    assert.equal(row.productType, 'general');
  }
  for (const Priceleveles of [[{}], [{ unitPrices: [] }], [{ unitPrices: [{ unit: 'ML', quantity: 0, pricerate: 1 }] }], [{ unitPrices: [{ unit: 'ML', quantity: 30 }] }]]) {
    assert.ok(new Product({ product_name: 'Test', cmp_id: company, Primary_user_id: owner, unit: 'ML', Priceleveles }).validateSync());
  }
  assert.equal(Product.schema.path('sellingPrices'), undefined);
});

test('ERP create accepts new fields and the selected base-unit contract', async () => {
  const res = response();
  await addProduct(request({ cmp_id: String(company), product_name: 'Bottle base', unit: 'Bottle', productType: 'beverage', alt_unit: 'ML', alt_unit_conversion: 0.001, additional_unit: 'Case', additional_unit_conversion: 12, galleryImageId: 'whisky', Priceleveles: [{ pricelevel: bar, unitPrices: [{ unit: 'ML', quantity: 30, pricerate: 0 }] }] }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const row = await Product.findOne({ product_name: 'Bottle base' }).lean();
  assert.equal(row.unit_conversion, 1);
  assert.equal(row.alt_unit_conversion, 0.001);
  assert.equal(row.additional_unit_conversion, 12);
  assert.equal(row.Priceleveles[0].unitPrices[0].happyHourRate, null);
});

test('legacy ERP edits preserve omitted metadata, conversions, stock and nested prices', async () => {
  const row = await seed();
  const before = await stored(row);
  const res = response();
  await editProduct(request({ product_code: 'NEW', Priceleveles: [{ pricelevel: String(general), pricerate: 0 }] }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].pricerate, 0);
  assert.deepEqual(actual.Priceleveles[0].unitPrices, before.Priceleveles[0].unitPrices);
  assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
  for (const field of ['unit_conversion', 'alt_unit_conversion', 'balance_stock', 'productType', 'galleryImageId', 'additional_unit_conversion', 'unitConversions', 'GodownList']) assert.deepEqual(actual[field], before[field]);
});

test('unit price patches preserve other quantities, Happy Hour and levels; empty arrays do not erase', async () => {
  const row = await seed();
  const before = await stored(row);
  for (const Priceleveles of [[{ pricelevel: String(general), unitPrices: [{ unit: 'ML', quantity: 30, pricerate: 22 }] }], [], [{ pricelevel: String(general), unitPrices: [] }]]) {
    const res = response();
    await editProduct(request({ Priceleveles, priceLevelsMode: 'merge' }, { id: String(row._id) }), res);
    assert.equal(res.code, 200, JSON.stringify(res.data));
  }
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].unitPrices[0].pricerate, 22);
  assert.equal(actual.Priceleveles[0].unitPrices[0].happyHourRate, 15);
  assert.deepEqual(actual.Priceleveles[0].unitPrices[1], before.Priceleveles[0].unitPrices[1]);
  assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
});

test('CRUD denies another company and foreign price references without writes', async () => {
  const row = await seed({ cmp_id: otherCompany });
  for (const fn of [editProduct, productDetails, deleteProduct, deleteItem]) {
    const res = response();
    await fn(request({ product_name: 'Hijacked' }, { id: String(row._id) }), res);
    assert.equal(res.code, 404, JSON.stringify(res.data));
  }
  const mine = await seed();
  const foreign = id();
  await PriceLevel.collection.insertOne({ _id: foreign, cmp_id: otherCompany });
  const res = response();
  await editProduct(request({ Priceleveles: [{ pricelevel: String(foreign), pricerate: 3 }] }, { id: String(mine._id) }), res);
  assert.equal(res.code, 400);
  const denied = response();
  await productDetails(request({}, { cmp_id: String(otherCompany), id: String(row._id) }), denied);
  assert.equal(denied.code, 403);
  assert.ok(await stored(row));
});

test('restaurant create and sparse edits retain unit prices and omitted beverage flags', async () => {
  const created = response();
  await addItem(request({ formData: { itemName: 'Food', itemCode: 'FOOD', hsn: '2208', unit: 'NOS', productType: 'food', galleryImageId: 'dish' }, tableData: [{ pricelevel: general, unitPrices: [{ unit: 'NOS', quantity: 0.5, pricerate: 12 }] }] }), created);
  assert.equal(created.code, 201, JSON.stringify(created.data));
  const row = await seed();
  const before = await stored(row);
  const res = response();
  await updateItem(request({ formData: { itemName: 'Renamed' }, tableData: [{ pricelevel: String(general), pricerate: 8 }] }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.isBeverage, true);
  assert.deepEqual(actual.unitConversions, before.unitConversions);
  assert.deepEqual(actual.Priceleveles[0].unitPrices, before.Priceleveles[0].unitPrices);
  assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
});

test('Tally price imports merge into General and preserve Bar, discounts and unit prices', async () => {
  const row = await seed();
  const before = await stored(row);
  const res = response();
  await updatePriceLevels({ body: { data: { Priceleveles: [{ cmp_id: String(company), Primary_user_id: String(owner), product_master_id: 'P1', pricelevel: 'Standard', pricerate: 0 }] } } }, res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].pricerate, 0);
  assert.equal(actual.Priceleveles[0].priceDisc, 5);
  assert.deepEqual(actual.Priceleveles[0].unitPrices, before.Priceleveles[0].unitPrices);
  assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
});

test('Tally base imports preserve omitted stock, pricing and conversion metadata', async () => {
  const row = await seed();
  const before = await stored(row);
  const res = response();
  await saveProductsFromTally({ body: { data: [{ cmp_id: String(company), Primary_user_id: String(owner), product_master_id: 'P1', product_name: 'Renamed' }] } }, res);
  assert.equal(res.code, 201, JSON.stringify(res.data));
  assert.equal(res.data.counts.success, 1);
  const actual = await stored(row);
  for (const field of ['GodownList', 'Priceleveles', 'balance_stock', 'unit_conversion', 'additional_unit_conversion', 'productType']) assert.deepEqual(actual[field], before[field]);
});

test('mixed-company Tally batches are rejected before any writes', async () => {
  const row = await seed();
  const before = await stored(row);
  const entries = [company, otherCompany].map((cmp_id) => ({ cmp_id: String(cmp_id), Primary_user_id: String(owner), product_master_id: 'P1', product_name: 'Hijacked', pricelevel: 'Standard', pricerate: 1 }));
  for (const [fn, data] of [[saveProductsFromTally, entries], [updatePriceLevels, { Priceleveles: entries }]]) {
    const res = response();
    await fn({ body: { data } }, res);
    assert.equal(res.code, 400);
  }
  assert.deepEqual(await stored(row), before);
});

test('Excel legacy rate import preserves unit prices, unrelated module levels and stock', async () => {
  const row = await seed();
  const before = await stored(row);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Products');
  sheet.addRow(['Item ID', 'Product Name', 'Price Rate']);
  sheet.addRow([String(row._id), 'Drink', 0]);
  const res = response();
  await importItemsFromExcel(request({}, {}, { query: { under: 'restaurant' }, file: { buffer: await workbook.xlsx.writeBuffer() } }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].pricerate, 0);
  assert.deepEqual(actual.Priceleveles[0].unitPrices, before.Priceleveles[0].unitPrices);
  assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
  assert.deepEqual(actual.GodownList, before.GodownList);
});

test('versioned pricing patches reject a stale edit without erasing a concurrent serving price', async () => {
  const row = await seed();
  const snapshot = await Product.findById(row._id);
  const scope = { _id: row._id, cmp_id: company };
  await Product.findOneAndUpdate(productPriceFilter(scope, snapshot, true), { $set: { Priceleveles: mergeProductPriceLevels(snapshot.Priceleveles, [{ pricelevel: bar, unitPrices: [{ unit: 'Bottle', quantity: 0.5, pricerate: 220 }] }]) }, $inc: { __v: 1 } });
  const stale = await Product.findOneAndUpdate(productPriceFilter(scope, snapshot, true), { $set: { Priceleveles: mergeProductPriceLevels(snapshot.Priceleveles, [{ pricelevel: general, pricerate: 5 }]) }, $inc: { __v: 1 } });
  assert.equal(stale, null);
  assert.equal((await stored(row)).Priceleveles[1].unitPrices.length, 2);
});


test('legacy documents without version or unitPrices remain editable without conversion migration', async () => {
  const _id = id();
  await Product.collection.insertOne({ _id, product_name: 'Legacy', cmp_id: company, Primary_user_id: owner, unit: 'Bottle', unit_conversion: 1000, alt_unit_conversion: 1, balance_stock: 2.25, Priceleveles: [{ _id: id(), pricelevel: general, pricerate: 2 }] });
  const res = response();
  await editProduct(request({ Priceleveles: [{ pricelevel: String(general), pricerate: 3 }] }, { id: String(_id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await Product.collection.findOne({ _id });
  assert.equal(actual.unit_conversion, 1000);
  assert.equal(actual.balance_stock, 2.25);
  assert.equal(actual.productType, undefined);
  assert.equal(actual.__v, 1);
});

test('unit-only price levels can be appended and edited without a legacy pricerate', async () => {
  const row = await seed({ Priceleveles: [] });
  const res = response();
  await editProduct(request({ priceLevelsMode: 'merge', Priceleveles: [{ pricelevel: String(bar), unitPrices: [{ unit: 'Bottle', quantity: 0.5, pricerate: 7 }] }] }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const first = await stored(row);
  const edited = response();
  await editProduct(request({ Priceleveles: [{ _id: String(first.Priceleveles[0]._id), unitPrices: [{ _id: String(first.Priceleveles[0].unitPrices[0]._id), happyHourRate: 0 }] }] }, { id: String(row._id) }), edited);
  assert.equal(edited.code, 200, JSON.stringify(edited.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].pricerate, undefined);
  assert.equal(actual.Priceleveles[0].unitPrices[0].happyHourRate, 0);
  assert.equal(actual.Priceleveles[0].unitPrices[0].pricerate, 7);
});

test('malformed pricing updates are rejected without modifying persisted data', async () => {
  const row = await seed();
  const before = await stored(row);
  for (const Priceleveles of [null, {}, [{ pricelevel: String(general), unitPrices: null }], [{ pricelevel: String(general), unitPrices: [{ unit: 'ML', quantity: 0, pricerate: 3 }] }], [{ pricelevel: String(general), unitPrices: [{ unit: 'Bottle', quantity: 1 }] }]]) {
    const res = response();
    await editProduct(request({ Priceleveles, priceLevelsMode: 'merge' }, { id: String(row._id) }), res);
    assert.equal(res.code, 400, JSON.stringify(res.data));
    assert.deepEqual(await stored(row), before);
  }
});

test('changing a level reference preserves the original level instead of moving its unit prices', async () => {
  const row = await seed();
  const before = await stored(row);
  const next = id();
  await PriceLevel.collection.insertOne({ _id: next, cmp_id: company });
  const res = response();
  await editProduct(request({ priceLevelsMode: 'merge', Priceleveles: [{ _id: String(before.Priceleveles[0]._id), pricelevel: String(next), pricerate: 9 }] }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.deepEqual(actual.Priceleveles.slice(0, 2), before.Priceleveles);
  assert.notEqual(String(actual.Priceleveles[2]._id), String(before.Priceleveles[0]._id));
  assert.equal(actual.Priceleveles[2].unitPrices.length, 0);
});

test('omitted Tally rate and discount preserve existing values while patching unit prices', async () => {
  const row = await seed();
  const res = response();
  await updatePriceLevels({ body: { data: { Priceleveles: [{ cmp_id: String(company), Primary_user_id: String(owner), product_master_id: 'P1', pricelevel: 'Standard', unitPrices: [{ unit: 'ML', quantity: 30, happyHourRate: null }] }] } } }, res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].pricerate, 100);
  assert.equal(actual.Priceleveles[0].priceDisc, 5);
  assert.equal(actual.Priceleveles[0].unitPrices[0].happyHourRate, null);
  assert.equal(actual.Priceleveles[0].unitPrices[0].pricerate, 20);
});

test('ERP details and deletion retain existing response contract for an authorized product', async () => {
  const row = await seed();
  const res = response();
  await productDetails(request({}, { id: String(row._id) }), res);
  assert.equal(res.code, 200);
  assert.equal(String(res.data.data._id), String(row._id));
  const removed = response();
  await deleteProduct(request({}, { id: String(row._id) }), removed);
  assert.equal(removed.code, 200);
  assert.equal(await stored(row), null);
});


test('Excel imports preserve omitted legacy discount/date fields exactly', async () => {
  const row = await seed({ Priceleveles: [{ pricelevel: general, pricerate: 10, priceDisc: null, applicabledt: null }] });
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Products');
  sheet.addRow(['Item ID', 'Product Name', 'Price Rate']);
  sheet.addRow([String(row._id), 'Drink', 11]);
  const res = response();
  await importItemsFromExcel(request({}, {}, { file: { buffer: await workbook.xlsx.writeBuffer() } }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].priceDisc, null);
  assert.equal(actual.Priceleveles[0].applicabledt, null);
});


test('legacy Product form removes missing General rows and preserves retained unitPrices and other modules', async () => {
  const wholesale = id(), food = id();
  await PriceLevel.collection.insertMany([
    { _id: wholesale, cmp_id: company, priceLevelType: 'general' },
    { _id: food, cmp_id: company, priceLevelType: 'restaurant' },
  ]);
  const row = await seed();
  await Product.updateOne({ _id: row._id }, { $push: { Priceleveles: { pricelevel: wholesale, pricerate: 80 } } });
  await Product.updateOne({ _id: row._id }, { $push: { Priceleveles: { pricelevel: food, pricerate: 30, unitPrices: [{ unit: 'NOS', quantity: 1, pricerate: 30 }] } } });
  const before = await stored(row);
  const res = response();
  await editProduct(request({ product_name: 'Drink', Priceleveles: [{ pricelevel: String(general), pricerate: 110 }] }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles.some((level) => String(level.pricelevel) === String(wholesale)), false);
  assert.deepEqual(actual.Priceleveles[0].unitPrices, before.Priceleveles[0].unitPrices);
  assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
  assert.deepEqual(actual.Priceleveles[2], before.Priceleveles[3]);
  for (const field of ['unit_conversion', 'alt_unit_conversion', 'balance_stock', 'GodownList']) assert.deepEqual(actual[field], before[field]);
});

test('legacy Product empty table clears General prices while omitted table preserves everything', async () => {
  const row = await seed();
  const before = await stored(row);
  const omitted = response();
  await editProduct(request({ product_code: 'UNCHANGED-PRICES' }, { id: String(row._id) }), omitted);
  assert.equal(omitted.code, 200);
  assert.deepEqual((await stored(row)).Priceleveles, before.Priceleveles);
  const res = response();
  await editProduct(request({ Priceleveles: [] }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  assert.deepEqual((await stored(row)).Priceleveles, [before.Priceleveles[1]]);
});

test('legacy restaurant form removes missing General rows while preserving nested prices and other modules', async () => {
  const wholesale = id();
  await PriceLevel.collection.insertOne({ _id: wholesale, cmp_id: company, priceLevelType: 'general' });
  const row = await seed();
  await Product.updateOne({ _id: row._id }, { $push: { Priceleveles: { pricelevel: wholesale, pricerate: 80 } } });
  const before = await stored(row);
  const res = response();
  await updateItem(request({ formData: { itemName: 'Renamed' }, tableData: [{ pricelevel: String(general), pricerate: 110 }] }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.Priceleveles.length, 2);
  assert.deepEqual(actual.Priceleveles[0].unitPrices, before.Priceleveles[0].unitPrices);
  assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
  const omitted = response();
  await updateItem(request({ formData: { itemName: 'Still priced' } }, { id: String(row._id) }), omitted);
  assert.equal(omitted.code, 200);
  assert.deepEqual((await stored(row)).Priceleveles, actual.Priceleveles);
  const cleared = response();
  await updateItem(request({ formData: {}, tableData: [] }, { id: String(row._id) }), cleared);
  assert.equal(cleared.code, 200, JSON.stringify(cleared.data));
  assert.deepEqual((await stored(row)).Priceleveles, [before.Priceleveles[1]]);
});

test('explicit merge mode preserves omitted General rows and accepts an empty no-op table', async () => {
  const second = id();
  await PriceLevel.collection.insertOne({ _id: second, cmp_id: company, priceLevelType: 'general' });
  const row = await seed();
  await Product.updateOne({ _id: row._id }, { $push: { Priceleveles: { pricelevel: second, pricerate: 80 } } });
  const before = await stored(row);
  for (const Priceleveles of [[{ pricelevel: String(general), pricerate: 110 }], []]) {
    const res = response();
    await editProduct(request({ Priceleveles, priceLevelsMode: 'merge' }, { id: String(row._id) }), res);
    assert.equal(res.code, 200, JSON.stringify(res.data));
  }
  const actual = await stored(row);
  assert.equal(actual.Priceleveles[0].pricerate, 110);
  assert.deepEqual(actual.Priceleveles.slice(1), before.Priceleveles.slice(1));
});

test('invalid replacement mode and cross-company empty snapshots cannot remove prices', async () => {
  const row = await seed();
  const before = await stored(row);
  for (const [body, params, status] of [
    [{ Priceleveles: [], priceLevelsMode: 'all' }, { id: String(row._id) }, 400],
    [{ Priceleveles: [] }, { id: String(row._id), cmp_id: String(otherCompany) }, 403],
  ]) {
    const res = response();
    await editProduct(request(body, params), res);
    assert.equal(res.code, status, JSON.stringify(res.data));
    assert.deepEqual((await stored(row)).Priceleveles, before.Priceleveles);
  }
});

async function scopedHsn(code, overrides = {}) {
  const record = { _id: id(), cpm_id: String(company), Primary_user_id: String(owner), hsn: code, description: 'HSN regression', ...overrides };
  await Hsn.collection.insertOne(record);
  return record;
}
test('HSN reference defaults null and ERP create remains optional without code-to-ID resolution', async () => {
  const hsn = await scopedHsn('001234');
  assert.equal(Product.schema.path('hsn_id').options.ref, 'Hsn');
  for (const hsnFields of [{}, { hsn_code: hsn.hsn }]) {
    const res = response();
    await addProduct(request({ cmp_id: String(company), product_name: `Optional HSN ${Object.keys(hsnFields).length}`, unit: 'ML', ...hsnFields }), res);
    assert.equal(res.code, 200, JSON.stringify(res.data));
    assert.equal(res.data.data.hsn_id, null);
  }
  const res = response();
  await addProduct(request({ cmp_id: String(company), product_name: 'Linked HSN', unit: 'ML', hsn_id: String(hsn._id), hsn_code: hsn.hsn }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  assert.equal(String(res.data.data.hsn_id), String(hsn._id));
  assert.equal(res.data.data.hsn_code, '001234');
});
test('ERP edits preserve HSN references with unchanged codes and clear references for code-only changes', async () => {
  const hsn = await scopedHsn('001234');
  const row = await seed({ hsn_id: hsn._id, hsn_code: hsn.hsn, cgst: 2.5, sgst: 2.5, igst: 5, cess: 1 });
  const before = await stored(row);
  for (const patch of [{ product_name: 'Renamed' }, { hsn_code: hsn.hsn }, { hsn_code: hsn.hsn, hsn_id: null }]) {
    const res = response(); await editProduct(request(patch, { id: String(row._id) }), res);
    assert.equal(res.code, 200, JSON.stringify(res.data));
    assert.equal(String((await stored(row)).hsn_id), String(hsn._id));
  }
  const res = response(); await editProduct(request({ hsn_code: 'UNREGISTERED-LEGACY-CODE' }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.hsn_id, null);
  assert.equal(actual.hsn_code, 'UNREGISTERED-LEGACY-CODE');
  for (const field of ['cgst', 'sgst', 'igst', 'cess', 'GodownList', 'Priceleveles', 'balance_stock']) assert.deepEqual(actual[field], before[field]);
});
test('ERP rejects supplied mismatched or foreign HSN references, accepts valid replacements', async () => {
  const hsn = await scopedHsn('001234'), other = await scopedHsn('005678');
  const foreign = await scopedHsn('001234', { cpm_id: String(otherCompany) });
  const foreignOwner = await scopedHsn('001234', { Primary_user_id: String(id()) });
  const row = await seed({ hsn_id: hsn._id, hsn_code: hsn.hsn });
  for (const invalid of [foreign._id, foreignOwner._id, other._id, 'invalid-id']) {
    const res = response(); await editProduct(request({ hsn_id: String(invalid), hsn_code: hsn.hsn }, { id: String(row._id) }), res);
    assert.equal(res.code, 400, JSON.stringify(res.data));
    assert.equal(String((await stored(row)).hsn_id), String(hsn._id));
  }
  const res = response(); await editProduct(request({ hsn_id: String(other._id), hsn_code: other.hsn }, { id: String(row._id) }), res);
  assert.equal(res.code, 200, JSON.stringify(res.data));
  assert.equal(String((await stored(row)).hsn_id), String(other._id));
});
test('legacy restaurant edits preserve and clear HSN references without changing tax fields', async () => {
  const hsn = await scopedHsn('001234'); await scopedHsn('005678');
  const row = await seed({ hsn_id: hsn._id, hsn_code: hsn.hsn, cgst: 9, sgst: 9, igst: 18 });
  for (const [code, expectedId] of [['001234', String(hsn._id)], ['005678', null]]) {
    const res = response(); await updateItem(request({ formData: { hsn: code } }, { id: String(row._id) }), res);
    assert.equal(res.code, 200, JSON.stringify(res.data));
    const actual = await stored(row);
    assert.equal(actual.hsn_id == null ? null : String(actual.hsn_id), expectedId);
    assert.equal(actual.cgst, 9); assert.equal(actual.sgst, 9); assert.equal(actual.igst, 18);
  }
});
test('Tally never resolves HSN references or adopts incoming IDs and clears stale references on code changes', async () => {
  const hsn = await scopedHsn('001234'), next = await scopedHsn('005678');
  const row = await seed({ hsn_id: hsn._id, hsn_code: hsn.hsn });
  const before = await stored(row);
  const imported = (product) => ({ body: { data: [{ cmp_id: String(company), Primary_user_id: String(owner), product_name: 'Tally HSN edit', ...product }] } });
  for (const patch of [{ product_name: 'Tally rename' }, { hsn_code: hsn.hsn, hsn_id: String(next._id) }]) {
    const res = response(); await saveProductsFromTally(imported({ product_master_id: 'P1', ...patch }), res);
    assert.equal(res.data.counts.success, 1, JSON.stringify(res.data));
    assert.equal(String((await stored(row)).hsn_id), String(hsn._id));
  }
  const res = response(); await saveProductsFromTally(imported({ product_master_id: 'P1', hsn_code: next.hsn, hsn_id: String(next._id) }), res);
  assert.equal(res.data.counts.success, 1, JSON.stringify(res.data));
  const actual = await stored(row);
  assert.equal(actual.hsn_id, null); assert.equal(actual.hsn_code, next.hsn);
  for (const field of ['GodownList', 'Priceleveles', 'balance_stock', 'unit_conversion']) assert.deepEqual(actual[field], before[field]);
  const created = response(); await saveProductsFromTally(imported({ product_master_id: 'HSN-NEW', product_name: 'Tally new HSN', unit: 'ML', hsn_code: hsn.hsn, hsn_id: String(hsn._id) }), created);
  assert.equal(created.data.counts.success, 1, JSON.stringify(created.data));
  assert.equal((await Product.findOne({ product_master_id: 'HSN-NEW' }).lean()).hsn_id, null);
});
test('Excel preserves references for unchanged HSN codes and clears them when the code changes', async () => {
  const hsn = await scopedHsn('1234'); await scopedHsn('5678');
  const row = await seed({ hsn_id: hsn._id, hsn_code: hsn.hsn });
  for (const code of ['1234', '5678']) {
    const workbook = new ExcelJS.Workbook(), sheet = workbook.addWorksheet('Products');
    sheet.addRow(['Item ID', 'Product Name', 'HSN Code']); sheet.addRow([String(row._id), 'Drink', code]);
    const res = response(); await importItemsFromExcel(request({}, {}, { file: { buffer: await workbook.xlsx.writeBuffer() } }), res);
    assert.equal(res.code, 200, JSON.stringify(res.data));
    const actual = await stored(row);
    assert.equal(actual.hsn_code, code);
    assert.equal(actual.hsn_id == null ? null : String(actual.hsn_id), code === '1234' ? String(hsn._id) : null);
  }
});

test('shared unit-price validation accepts clears and rejects blank units, negative or nonfinite prices', async () => {
  const create = (patch) => new Product({ product_name: 'Test', cmp_id: company, Primary_user_id: owner, unit: 'MLT', Priceleveles: [{ pricerate: 100, unitPrices: [{ unit: 'MLT', quantity: 30, pricerate: 10, ...patch }] }] });
  for (const patch of [{ pricerate: null }, { pricerate: 0, happyHourRate: 0 }, { unit: 'BTL', quantity: 0.5 }]) await create(patch).validate();
  for (const patch of [{ unit: ' ' }, { quantity: -0.5 }, { quantity: Infinity }, { pricerate: -1 }, { pricerate: Infinity }, { happyHourRate: -1 }, { happyHourRate: Infinity }]) await assert.rejects(create(patch).validate());
});

for (const priceLevelType of ['bar', 'bar_and_restaurant']) test(`ERP, restaurant and Tally legacy edits preserve ${priceLevelType} prices including zero and clears`, async () => {
  await PriceLevel.collection.updateOne({ _id: bar }, { $set: { priceLevelType } });
  const row = await seed();
  await Product.collection.updateOne({ _id: row._id }, { $set: { 'Priceleveles.1.unitPrices.0.pricerate': null, 'Priceleveles.1.unitPrices.0.happyHourRate': 0 } });
  const before = await stored(row);
  const check = async () => {
    const actual = await stored(row);
    assert.deepEqual(actual.Priceleveles[1], before.Priceleveles[1]);
    assert.deepEqual(actual.Priceleveles[0].unitPrices, before.Priceleveles[0].unitPrices);
    await Product.hydrate(actual).validate();
  };
  const edited = response();
  await editProduct(request({ Priceleveles: [{ pricelevel: String(general), pricerate: 105 }] }, { id: String(row._id) }), edited);
  assert.equal(edited.code, 200, JSON.stringify(edited.data));
  await check();
  const restaurant = response();
  await updateItem(request({ formData: { itemName: 'Updated' }, tableData: [{ pricelevel: String(general), pricerate: 110 }] }, { id: String(row._id) }), restaurant);
  assert.equal(restaurant.code, 200, JSON.stringify(restaurant.data));
  await check();
  const tally = response();
  await updatePriceLevels({ body: { data: { Priceleveles: [{ cmp_id: String(company), Primary_user_id: String(owner), product_master_id: 'P1', pricelevel: 'Standard', pricerate: 120 }] } } }, tally);
  assert.equal(tally.code, 200, JSON.stringify(tally.data));
  await check();
});


test('ERP godown mappings validate company ownership and preserve legacy omitted mappings through ERP/Tally', async () => {
  const { addProductSubDetails, editProductSubDetails, getProductSubDetails } = await import('../controllers/productController.js');
  const { addSubDetails } = await import('../controllers/tallyController.js');
  const mapping = [{ productType: 'beverage', godownId: godown }, { productType: 'food', godownId: godown }];
  const create = response();
  await addProductSubDetails({ params: { orgId: String(company) }, pUserId: String(owner), body: { pricelevel: 'Mapped Shared', priceLevelType: 'bar_and_restaurant', godownMappings: mapping } }, create);
  assert.equal(create.code, 201, JSON.stringify(create.data));
  const shared = await PriceLevel.findOne({ pricelevel: 'Mapped Shared' }).lean();
  assert.deepEqual(shared.godownMappings, mapping);
  const read = response();
  await getProductSubDetails({ params: { orgId: String(company) }, pUserId: String(owner), sUserId: String(user), query: { type: 'pricelevel', priceLevelType: 'bar_and_restaurant' } }, read);
  assert.equal(read.code, 200);
  assert.deepEqual(read.data.data[0].toObject().godownMappings, mapping);
  const foreignGodown = id();
  await Godown.collection.insertOne({ _id: foreignGodown, cmp_id: otherCompany, godown: 'Foreign' });
  const bad = response();
  await editProductSubDetails({ params: { orgId: String(company), id: String(shared._id) }, query: { type: 'pricelevel' }, body: { godownMappings: [{ productType: 'beverage', godownId: foreignGodown }, mapping[1]] } }, bad);
  assert.equal(bad.code, 400);
  assert.deepEqual((await PriceLevel.findById(shared._id).lean()).godownMappings, mapping);
  const edit = response();
  await editProductSubDetails({ params: { orgId: String(company), id: String(shared._id) }, query: { type: 'pricelevel' }, body: { pricelevel: 'Renamed Shared' } }, edit);
  assert.equal(edit.code, 200);
  assert.deepEqual((await PriceLevel.findById(shared._id).lean()).godownMappings, mapping);
  const tally = response();
  await addSubDetails({ path: '/master/addPriceLevels', body: { data: [{ pricelevel_id: String(shared._id), pricelevel: 'Renamed Shared', cmp_id: String(company), Primary_user_id: String(owner) }] } }, tally);
  assert.equal(tally.data.counts.success, 1, JSON.stringify(tally.data));
  assert.deepEqual((await PriceLevel.findById(shared._id).lean()).godownMappings, mapping);
  const legacy = response();
  await editProductSubDetails({ params: { orgId: String(company), id: String(bar) }, query: { type: 'pricelevel' }, body: { pricelevel: 'Legacy rename' } }, legacy);
  assert.equal(legacy.code, 200);
  assert.equal((await PriceLevel.collection.findOne({ _id: bar })).godownMappings, undefined);
  const required = response();
  await addProductSubDetails({ params: { orgId: String(company) }, pUserId: String(owner), body: { pricelevel: 'Missing mappings', priceLevelType: 'bar' } }, required);
  assert.equal(required.code, 400);
});
