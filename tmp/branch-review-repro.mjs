import mongoose from 'mongoose';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import VoucherSeries from '../backend/models/VoucherSeriesModel.js';
import { makeTheSeriesAsCurrentlySelected, requireVoucherMasterAccess } from '../backend/controllers/voucherSeriesController.js';
import SecondaryUser from '../backend/models/secondaryUserModel.js';
import Organization from '../backend/models/OragnizationModel.js';
const folder = await mkdtemp(join(tmpdir(), 'erp-branch-review-'));
const socket = createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const mongo = spawn('mongod', ['--dbpath', folder, '--port', String(port), '--bind_ip', '127.0.0.1', '--noauth', '--quiet', '--logpath', join(folder, 'mongo.log')], { stdio: 'ignore' });
const exited = new Promise(resolve => mongo.once('exit', resolve));
const response = () => ({ status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } });
try {
  await mongoose.connect(`mongodb://127.0.0.1:${port}/branch_review`, { serverSelectionTimeoutMS: 15000 });
  const company = new mongoose.Types.ObjectId(), owner = new mongoose.Types.ObjectId(), seriesId = new mongoose.Types.ObjectId();
  await VoucherSeries.collection.insertOne({ cmp_id: company, Primary_user_id: owner, voucherType: 'sales', series: [{ _id: seriesId, seriesName: 'Legacy', currentNumber: 1, widthOfNumericalPart: 3 }] });
  const req = { params: { cmp_id: String(company) }, body: { voucherType: 'sales', seriesId: String(seriesId) } };
  let res = response();
  await makeTheSeriesAsCurrentlySelected(req, res);
  console.log('Legacy series selection, no concurrent writes:', res.code, JSON.stringify(res.data));
  await VoucherSeries.deleteMany({});
  await VoucherSeries.create({ cmp_id: company, Primary_user_id: owner, voucherType: 'sales', series: [{ _id: seriesId, seriesName: 'Current', currentNumber: 1, widthOfNumericalPart: 3 }] });
  res = response();
  await makeTheSeriesAsCurrentlySelected(req, res);
  console.log('Fully defaulted series selection:', res.code);
  const oldUser = SecondaryUser.findOne, oldCompany = Organization.findOne;
  SecondaryUser.findOne = () => ({ lean: async () => ({ permissions: { hotelManagement: true, voucher: false } }) });
  Organization.findOne = () => ({ lean: async () => ({ _id: company }) });
  try {
    res = response(); let next = false;
    await requireVoucherMasterAccess({ params: { cmp_id: String(company) }, sUserId: String(owner), owner: String(owner), query: { voucherType: 'saleOrder' } }, res, () => { next = true; });
    console.log('Hotel-only user series read:', res.code, JSON.stringify(res.data), 'allowed:', next);
  } finally { SecondaryUser.findOne = oldUser; Organization.findOne = oldCompany; }
} finally {
  await mongoose.disconnect();
  mongo.kill('SIGTERM'); await exited;
  await rm(folder, { recursive: true, force: true });
}
