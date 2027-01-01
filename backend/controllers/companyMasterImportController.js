import mongoose from "mongoose";
import Organization from "../models/OragnizationModel.js";
import Product from "../models/productModel.js";
import Hsn from "../models/hsnModel.js";
import {
  Brand,
  Category,
  Godown,
  PriceLevel,
  Subcategory,
} from "../models/subDetails.js";

const key = (value) => String(value || "").trim().toLocaleLowerCase();
const idKey = (value) => String(value || "");

const withoutId = (document) => {
  const data = document.toObject ? document.toObject() : { ...document };
  delete data._id;
  delete data.__v;
  delete data.createdAt;
  delete data.updatedAt;
  return data;
};

const makeMasterMap = (documents, field) =>
  new Map(documents.map((document) => [key(document[field]), document._id]));

/**
 * Imports item masters between two companies owned by the same primary user.
 * References are deliberately remapped: ObjectIds from the source company must
 * never be stored in products belonging to the destination company.
 */
export const importCompanyMasters = async (req, res) => {
  const { targetCompanyId } = req.params;
  const { sourceCompanyId, importProducts = true, includeOpeningStock = false } = req.body;

  if (!mongoose.isValidObjectId(sourceCompanyId) || !mongoose.isValidObjectId(targetCompanyId)) {
    return res.status(400).json({ success: false, message: "A valid source and target company are required." });
  }
  if (String(sourceCompanyId) === String(targetCompanyId)) {
    return res.status(400).json({ success: false, message: "Source and target company must be different." });
  }

  const owner = req.owner;
  const session = await mongoose.startSession();
  const summary = {
    brands: { created: 0, reused: 0 },
    categories: { created: 0, reused: 0 },
    subcategories: { created: 0, reused: 0 },
    priceLevels: { created: 0, reused: 0 },
    godowns: { created: 0, reused: 0 },
    hsnCodes: { created: 0, reused: 0 },
    products: { created: 0, skipped: 0 },
  };

  try {
    session.startTransaction();

    // Checking both records by owner prevents importing another primary user's data.
    const [sourceCompany, targetCompany] = await Promise.all([
      Organization.findOne({ _id: sourceCompanyId, owner }).session(session),
      Organization.findOne({ _id: targetCompanyId, owner }).session(session),
    ]);
    if (!sourceCompany || !targetCompany) {
      await session.abortTransaction();
      return res.status(404).json({ success: false, message: "Source or target company was not found." });
    }

    const masterModels = [
      { name: "brands", Model: Brand, field: "brand" },
      { name: "categories", Model: Category, field: "category" },
      { name: "priceLevels", Model: PriceLevel, field: "pricelevel" },
      { name: "godowns", Model: Godown, field: "godown" },
    ];
    const maps = {};

    for (const { name, Model, field } of masterModels) {
      const [sourceDocuments, targetDocuments] = await Promise.all([
        Model.find({ cmp_id: sourceCompanyId }).session(session),
        Model.find({ cmp_id: targetCompanyId }).session(session),
      ]);
      const targetMap = makeMasterMap(targetDocuments, field);
      const sourceMap = new Map();
      const toCreate = [];

      for (const source of sourceDocuments) {
        const masterKey = key(source[field]);
        let destinationId = targetMap.get(masterKey);
        if (destinationId) {
          summary[name].reused += 1;
        } else {
          destinationId = new mongoose.Types.ObjectId();
          const document = withoutId(source);
          document._id = destinationId;
          document.cmp_id = targetCompanyId;
          document.Primary_user_id = owner;
          // These fields mirror _id in the existing master-creation flow.
          if (name === "brands") document.brand_id = destinationId.toString();
          if (name === "categories") document.category_id = destinationId.toString();
          if (name === "godowns") document.godown_id = destinationId.toString();
          toCreate.push(document);
          targetMap.set(masterKey, destinationId);
          summary[name].created += 1;
        }
        sourceMap.set(idKey(source._id), destinationId);
      }
      if (toCreate.length) await Model.insertMany(toCreate, { session });
      maps[name] = sourceMap;
    }

    // A subcategory's identity is its name under its category, not its source ObjectId.
    const [sourceSubcategories, targetSubcategories] = await Promise.all([
      Subcategory.find({ cmp_id: sourceCompanyId }).session(session),
      Subcategory.find({ cmp_id: targetCompanyId }).session(session),
    ]);
    const targetSubcategoryMap = new Map(
      targetSubcategories.map((sub) => [`${idKey(sub.category_id)}:${key(sub.subcategory)}`, sub._id]),
    );
    const subcategoryMap = new Map();
    const subcategoriesToCreate = [];
    for (const source of sourceSubcategories) {
      const categoryId = maps.categories.get(idKey(source.category_id));
      const subcategoryKey = `${idKey(categoryId)}:${key(source.subcategory)}`;
      let destinationId = targetSubcategoryMap.get(subcategoryKey);
      if (destinationId) {
        summary.subcategories.reused += 1;
      } else {
        destinationId = new mongoose.Types.ObjectId();
        const document = withoutId(source);
        document._id = destinationId;
        document.subcategory_id = destinationId.toString();
        document.category_id = categoryId;
        document.cmp_id = targetCompanyId;
        document.Primary_user_id = owner;
        subcategoriesToCreate.push(document);
        targetSubcategoryMap.set(subcategoryKey, destinationId);
        summary.subcategories.created += 1;
      }
      subcategoryMap.set(idKey(source._id), destinationId);
    }
    if (subcategoriesToCreate.length) await Subcategory.insertMany(subcategoriesToCreate, { session });
    maps.subcategories = subcategoryMap;

    const [sourceHsnCodes, targetHsnCodes] = await Promise.all([
      Hsn.find({ cpm_id: String(sourceCompanyId) }).session(session),
      Hsn.find({ cpm_id: String(targetCompanyId) }).session(session),
    ]);
    const targetHsnKeys = new Set(targetHsnCodes.map((hsn) => `${key(hsn.hsn)}:${key(hsn.description)}`));
    const hsnCodesToCreate = [];
    for (const source of sourceHsnCodes) {
      const hsnKey = `${key(source.hsn)}:${key(source.description)}`;
      if (targetHsnKeys.has(hsnKey)) {
        summary.hsnCodes.reused += 1;
        continue;
      }
      const document = withoutId(source);
      document.cpm_id = String(targetCompanyId);
      document.Primary_user_id = String(owner);
      hsnCodesToCreate.push(document);
      targetHsnKeys.add(hsnKey);
      summary.hsnCodes.created += 1;
    }
    if (hsnCodesToCreate.length) await Hsn.insertMany(hsnCodesToCreate, { session });

    if (importProducts) {
      const [sourceProducts, targetProducts] = await Promise.all([
        Product.find({ cmp_id: sourceCompanyId }).session(session),
        Product.find({ cmp_id: targetCompanyId }).select("product_name").session(session),
      ]);
      const targetProductNames = new Set(targetProducts.map((product) => key(product.product_name)));
      const productsToCreate = [];

      for (const source of sourceProducts) {
        if (targetProductNames.has(key(source.product_name))) {
          summary.products.skipped += 1;
          continue;
        }
        const document = withoutId(source);
        // itemCode has a global unique index in the current schema, so retaining it
        // would fail whenever the source item still exists. product_code is preserved.
        delete document.itemCode;
        delete document.Secondary_user_id;
        document.cmp_id = targetCompanyId;
        document.Primary_user_id = owner;
        document.brand = maps.brands.get(idKey(source.brand));
        document.category = maps.categories.get(idKey(source.category));
        document.sub_category = maps.subcategories.get(idKey(source.sub_category));
        document.balance_stock = includeOpeningStock ? Number(source.balance_stock || 0) : 0;
        document.Priceleveles = (source.Priceleveles || [])
          .map((level) => ({
            pricelevel: maps.priceLevels.get(idKey(level.pricelevel)),
            pricerate: level.pricerate,
            priceDisc: level.priceDisc || 0,
            applicabledt: level.applicabledt,
          }))
          .filter((level) => level.pricelevel);
        document.GodownList = (source.GodownList || [])
          .map((entry) => ({
            ...withoutId(entry),
            godown: maps.godowns.get(idKey(entry.godown)),
            balance_stock: includeOpeningStock ? Number(entry.balance_stock || 0) : 0,
            // Voucher references belong to the source company and must not be copied.
            created_by: undefined,
          }))
          .filter((entry) => entry.godown);
        productsToCreate.push(document);
        targetProductNames.add(key(source.product_name));
        summary.products.created += 1;
      }
      if (productsToCreate.length) await Product.insertMany(productsToCreate, { session });
    }

    await session.commitTransaction();
    return res.status(200).json({ success: true, message: "Company masters imported successfully.", summary });
  } catch (error) {
    await session.abortTransaction();
    console.error("Company master import failed:", error);
    return res.status(500).json({ success: false, message: "Could not import company masters." });
  } finally {
    session.endSession();
  }
};
