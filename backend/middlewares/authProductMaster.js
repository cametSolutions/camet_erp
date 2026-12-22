import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Organization from '../models/OragnizationModel.js';
import SecondaryUser from '../models/secondaryUserModel.js';
import { authSecondary } from './authSecUsers.js';

// Existing ERP cookies keep their authentication/subscription path. Only the
// Product master endpoints accept the existing signed Bar company session.
export async function authProductMaster(req, res, next) {
  if (!req.headers.authorization) return authSecondary(req, res, next);
  if (!process.env.JWT_SECRET_KEY_BAR) return res.status(503).json({ message: 'Bar Product authorization is not configured' });
  let claims;
  try {
    if (!req.headers.authorization.startsWith('Bearer ')) throw new Error();
    claims = jwt.verify(req.headers.authorization.slice(7), process.env.JWT_SECRET_KEY_BAR, { algorithms: ['HS256'] });
    if (!claims || !['userId', 'ownerId', 'companyId'].every((key) => typeof claims[key] === 'string' && mongoose.isObjectIdOrHexString(claims[key]))) throw new Error();
  } catch { return res.status(401).json({ message: 'Invalid Product authorization' }); }
  try {
    const supplied = [req.params.cmp_id, req.query.companyId, req.query.cmp_id, req.body?.cmp_id, req.body?.companyId];
    if (supplied.some((id) => id !== undefined && (typeof id !== 'string' || id.toLowerCase() !== claims.companyId.toLowerCase()))) return res.status(403).json({ message: 'Company access denied' });
    const [company, user] = await Promise.all([
      Organization.findOne({ _id: claims.companyId, owner: claims.ownerId, isApproved: true, isBlocked: { $ne: true } }),
      SecondaryUser.findOne({ _id: claims.userId, primaryUser: claims.ownerId, organization: claims.companyId, isBlocked: { $ne: true } }),
    ]);
    if (!company || !user) return res.status(403).json({ message: 'Company access denied' });
    req.productCompanyId = claims.companyId;
    req.owner = claims.ownerId;
    req.sUserId = claims.userId;
    req.barProductAccess = true;
    return next();
  } catch (error) { return next(error); }
}
