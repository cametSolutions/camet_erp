import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import mongoose from 'mongoose';
import VoucherSeries from '../models/VoucherSeriesModel.js';
import { createDefaultVoucherSeries } from '../helpers/organizationHelper.js';
import { deleteVoucherSeriesById, createVoucherSeries, editVoucherSeriesById, makeTheSeriesAsCurrentlySelected } from '../controllers/voucherSeriesController.js';

let mongo, folder, exited;
const companyId = new mongoose.Types.ObjectId(), ownerId = new mongoose.Types.ObjectId();
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'erp-default-series-'));
  const socket = createServer();
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  mongo = spawn('mongod', ['--dbpath', folder, '--port', String(port), '--bind_ip', '127.0.0.1', '--noauth', '--quiet', '--logpath', join(folder, 'mongo.log')], { stdio: 'ignore' });
  exited = new Promise((resolve) => mongo.once('exit', resolve));
  await mongoose.connect(`mongodb://127.0.0.1:${port}/default_series_test`, { serverSelectionTimeoutMS: 15000 });
  await VoucherSeries.init();
});
after(async () => {
  await mongoose.disconnect();
  if (mongo?.pid) { mongo.kill('SIGTERM'); await exited; }
  if (folder) await rm(folder, { recursive: true, force: true });
});
beforeEach(async () => { await VoucherSeries.deleteMany({}); });
const seed = (overrides = {}) => createDefaultVoucherSeries({ companyId, ownerId, ...overrides });

for (const action of ['create', 'edit', 'select']) {
  for (const concurrent of [false, true]) {
    test(`legacy series ${action} ${concurrent ? 'rejects a concurrent counter change' : 'works without stored optional defaults'}`, async (t) => {
      const seriesId = new mongoose.Types.ObjectId();
      const legacy = { _id: seriesId, seriesName: 'Legacy', currentNumber: 7, widthOfNumericalPart: 3, lastUsedNumber: 19 };
      await VoucherSeries.collection.insertOne({ cmp_id: companyId, Primary_user_id: ownerId, voucherType: 'deliveryNote', series: [legacy] });
      if (concurrent) {
        const original = VoucherSeries.findOneAndUpdate;
        t.mock.method(VoucherSeries, 'findOneAndUpdate', async function (...args) {
          await VoucherSeries.collection.updateOne({ cmp_id: companyId }, { $inc: { 'series.0.lastUsedNumber': 1 } });
          return original.apply(this, args);
        });
      }
      const req = { params: { cmp_id: String(companyId) }, owner: ownerId, body: { voucherType: 'deliveryNote', seriesId: String(seriesId) } };
      const res = { status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
      if (action === 'create') {
        req.body.newSeries = { seriesName: 'New', prefix: 'NEW-', currentNumber: 1, widthOfNumericalPart: 3 };
        await createVoucherSeries(req, res);
      } else if (action === 'edit') {
        req.body.updatedSeries = { ...legacy, seriesName: 'Renamed' };
        await editVoucherSeriesById(req, res);
      } else {
        await makeTheSeriesAsCurrentlySelected(req, res);
      }
      assert.equal(res.code, concurrent ? 409 : 200, JSON.stringify(res.data));
      const stored = await VoucherSeries.collection.findOne({ cmp_id: companyId });
      assert.equal(stored.series[0].lastUsedNumber, concurrent ? 20 : 19);
      assert.equal(stored.series[0].currentNumber, 7);
      assert.equal(stored.series.length, !concurrent && action === 'create' ? 2 : 1);
      assert.equal(stored.series[0].seriesName, !concurrent && action === 'edit' ? 'Renamed' : 'Legacy');
      if (!concurrent && action === 'select') assert.equal(stored.series[0].currentlySelected, true);
    });
  }
}
test('company defaults include KOT and BOT, are repeatable and do not reset issued counters', async () => {
  await seed();
  assert.equal(await VoucherSeries.countDocuments(), 12);
  for (const [voucherType, under] of [['memoRandom', 'restaurant'], ['bot', 'bar']]) {
    const doc = await VoucherSeries.findOne({ cmp_id: companyId, voucherType });
    assert.equal(doc.series.length, 1);
    assert.equal(doc.series[0].isDefault, true);
    assert.equal(doc.series[0].under, under);
    assert.equal(doc.series[0].lastUsedNumber, 1);
    await VoucherSeries.updateOne({ _id: doc._id }, { $set: { 'series.0.currentNumber': 42, 'series.0.lastUsedNumber': 42, 'series.0.currentlySelected': true } });
  }
  const before = await VoucherSeries.find().lean();
  await seed();
  const after = await VoucherSeries.find().lean();
  for (const doc of after) {
    const prior = before.find((row) => String(row._id) === String(doc._id));
    assert.deepEqual(doc.series, prior.series);
  }
  assert.equal(after.length, before.length);
});
test('repairs a missing default and voucher type while retaining custom current series and other companies', async () => {
  await seed();
  await VoucherSeries.deleteOne({ cmp_id: companyId, voucherType: 'memoRandom' });
  await VoucherSeries.updateOne({ cmp_id: companyId, voucherType: 'bot' }, { $set: { 'series.0.isDefault': false, 'series.0.currentlySelected': true, 'series.0.lastUsedNumber': 50 } });
  const other = new mongoose.Types.ObjectId();
  await seed({ companyId: other });
  const foreign = await VoucherSeries.find({ cmp_id: other }).lean();
  await seed();
  const bot = await VoucherSeries.findOne({ cmp_id: companyId, voucherType: 'bot' });
  assert.equal(bot.series.length, 2);
  assert.equal(bot.series[0].currentlySelected, true);
  assert.equal(bot.series[0].lastUsedNumber, 50);
  assert.equal(bot.series.filter((series) => series.isDefault).length, 1);
  assert.ok(await VoucherSeries.findOne({ cmp_id: companyId, voucherType: 'memoRandom' }));
  assert.deepEqual(await VoucherSeries.find({ cmp_id: other }).lean(), foreign);
});
test('ERP rejects deleting seeded default KOT and BOT series', async () => {
  await seed();
  for (const voucherType of ['memoRandom', 'bot']) {
    const doc = await VoucherSeries.findOne({ cmp_id: companyId, voucherType });
    const res = { status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
    await deleteVoucherSeriesById({ params: { cmp_id: String(companyId) }, body: { voucherType, seriesId: String(doc.series[0]._id) } }, res);
    assert.equal(res.code, 409);
    assert.match(res.data.message, /Cannot delete default/);
    assert.equal((await VoucherSeries.findById(doc._id)).series.length, 1);
  }
});
