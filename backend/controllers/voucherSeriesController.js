import { checkSeriesNumberExists } from "../helpers/voucherHelper.js";
import VoucherSeries from "../models/VoucherSeriesModel.js";
import SecondaryUserModel from "../models/secondaryUserModel.js";
import Organization from "../models/OragnizationModel.js";

export async function requireVoucherMasterAccess(req, res, next) {
  return authorizeVoucherSeries(req, res, next);
}

export async function requireVoucherSeriesReadAccess(req, res, next) {
  return authorizeVoucherSeries(req, res, next, { operationalRead: true });
}

async function authorizeVoucherSeries(req, res, next, { operationalRead = false } = {}) {
  try {
    const user = await SecondaryUserModel.findOne({ _id: req.sUserId, primaryUser: req.owner, organization: req.params.cmp_id, isBlocked: { $ne: true } }).lean();
    const company = user && await Organization.findOne({ _id: req.params.cmp_id, owner: req.owner, isBlocked: { $ne: true } }).lean();
    if (!user || !company) return res.status(403).json({ message: "Voucher Master access denied" });
    let type = req.body?.voucherType || req.query?.voucherType;
    if (req.body?.seriesId) {
      const storedType = (await VoucherSeries.findOne({ cmp_id: req.params.cmp_id, Primary_user_id: req.owner, "series._id": req.body.seriesId }).lean())?.voucherType;
      if (!storedType || (type && type !== storedType)) return res.status(403).json({ message: "Voucher type or company mismatch" });
      type = storedType;
    }
    if (["memoRandom", "bot"].includes(type) && user.permissions?.restaurantManagement !== true) return res.status(403).json({ message: "Restaurant module access denied" });
    const normalizedType = type === "sale" ? "sales" : type;
    const hotelRead = operationalRead && user.permissions?.hotelManagement === true && ["saleOrder", "deliveryNote", "sales"].includes(normalizedType);
    const restaurantRead = operationalRead && user.permissions?.restaurantManagement === true && ["sales", "memoRandom", "bot"].includes(normalizedType);
    if (user.permissions?.voucher !== true && !hotelRead && !restaurantRead) return res.status(403).json({ message: "Voucher Master access denied" });
    return next();
  } catch { return res.status(400).json({ message: "Invalid voucher configuration" }); }
}

const ticketType = (type) => ["memoRandom", "bot"].includes(type);
const nextVoucherNumber = (type, s) => `${s.prefix || ""}${String(type === "laundryallocation" ? Math.max(s.currentNumber, s.lastUsedNumber ?? 1) : s.lastUsedNumber ?? s.currentNumber).padStart(s.widthOfNumericalPart || 2, "0")}${s.suffix || ""}`;

// Separate validation function for checking duplicate voucher series
const checkForDuplicateSeries = (
  existingSeries,
  newSeries,
  excludeSeriesId = null
) => {
  return existingSeries.some((s) => {
    // Skip the current series being edited (for edit operations)
    if (excludeSeriesId && s._id.toString() === excludeSeriesId) {
      return false;
    }

    // Check 1: Same name
    const sameName =
      s.seriesName.trim().toLowerCase() ===
      newSeries.seriesName.trim().toLowerCase();

    // Check 2: Same name + suffix + prefix + width
    const sameNameAndAll =
      sameName &&
      (s.suffix?.trim().toLowerCase() || "") ===
        (newSeries.suffix?.trim().toLowerCase() || "") &&
      (s.prefix?.trim().toLowerCase() || "") ===
        (newSeries.prefix?.trim().toLowerCase() || "") &&
      s.widthOfNumericalPart === newSeries.widthOfNumericalPart;

    // Check 3: Same suffix + prefix + width (regardless of name)
    const samePrefixSuffixWidth =
      (s.suffix?.trim().toLowerCase() || "") ===
        (newSeries.suffix?.trim().toLowerCase() || "") &&
      (s.prefix?.trim().toLowerCase() || "") ===
        (newSeries.prefix?.trim().toLowerCase() || "") &&
      s.widthOfNumericalPart === newSeries.widthOfNumericalPart;

    console.log(sameName, sameNameAndAll, samePrefixSuffixWidth);

    return sameName || sameNameAndAll || samePrefixSuffixWidth;
  });
};

/// @desc for giving voucher series
export const getSeriesByVoucher = async (req, res) => {
  try {
    const { voucherType,restrict } = req.query;
    const cmp_id = req.params.cmp_id;

    const isRestricted=restrict==="true"?true:false

    if (!voucherType || !cmp_id) {
      return res
        .status(400)
        .json({ message: "voucherType and cmp_id are required" });
    }

    const secondaryUser = await SecondaryUserModel.findById(req.sUserId);

    if (!secondaryUser) {
      return res.status(404).json({ message: "Secondary user not found" });
    }

    const configuration = secondaryUser.configurations.find(
      (item) => item?.organization?.toString() == cmp_id?.toString()
    );

    let seriesDoc = await VoucherSeries.findOne({
      voucherType: voucherType === "sale" ? "sales" : voucherType,
      cmp_id,
    }).lean();

    // Existing companies receive their independent proforma sequence on first use.
    if (!seriesDoc && voucherType === "performaInvoice" && configuration) {
      seriesDoc = await VoucherSeries.findOneAndUpdate(
        { cmp_id, voucherType },
        { $setOnInsert: { cmp_id, voucherType, Primary_user_id: req.owner, series: [{ seriesName: "Default Series", prefix: "PI-", currentNumber: 1, lastUsedNumber: 1, widthOfNumericalPart: 4, isDefault: true }] } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).lean();
    }
    if (!seriesDoc) {
      return res
        .status(404)
        .json({ message: "No series found for this voucher type" });
    }

    let series = seriesDoc.series;

    // Exclude the specified series if excludeSeriesId is provided
    if (
      configuration &&
      isRestricted &&
      configuration?.selectedVoucherSeries &&
      configuration?.selectedVoucherSeries.length > 0
    ) {
    

      const selectedSeriesIds =
        configuration?.selectedVoucherSeries?.filter(
          (item) => item?.voucherType == voucherType
        )[0]?.selectedSeriesIds || [];

      if (selectedSeriesIds?.length > 0) {
        series = series?.filter((series) =>
          selectedSeriesIds.includes(series._id)
        );
      }
    }

    return res.status(200).json({ series: series.map((s) => ({ ...s, nextVoucherNumber: nextVoucherNumber(seriesDoc.voucherType, s) })) });
  } catch (error) {
    console.error("Error fetching series:", error);
    return res.status(500).json({ message: "Server error" });
  }
};

// Controller to create a new voucher series for a given voucher type
export const createVoucherSeries = async (req, res) => {
  const { voucherType, newSeries } = req.body;
  const cmp_id = req.params.cmp_id;
  const ownerId = req.owner;

  if (!newSeries || !VoucherSeries.schema.path("voucherType").enumValues.includes(voucherType)) return res.status(400).json({ message: "Invalid voucher type or series" });
  newSeries.currentNumber = Number(newSeries.currentNumber);
  newSeries.widthOfNumericalPart = Number(newSeries.widthOfNumericalPart);
  if (!Number.isSafeInteger(newSeries.currentNumber) || newSeries.currentNumber < 1 || !Number.isSafeInteger(newSeries.widthOfNumericalPart) || newSeries.widthOfNumericalPart < 1 || newSeries.widthOfNumericalPart > 100) return res.status(400).json({ message: "Invalid series numbers" });
  newSeries.lastUsedNumber = voucherType === "laundryallocation" ? 1 : newSeries.currentNumber;
  if (ticketType(voucherType)) newSeries.under = voucherType === "memoRandom" ? "restaurant" : "bar";
  if (voucherType === "laundryallocation") newSeries.under = "laundry";

  // Step 1: Basic validation
  if (
    !cmp_id ||
    !voucherType ||
    !newSeries?.seriesName ||
    !newSeries?.widthOfNumericalPart
  ) {
    return res.status(400).json({
      success: false,
      message:
        "Missing required fields: cmp_id, voucherType, seriesName, or widthOfNumericalPart",
    });
  }

  // Validate voucher type
  const voucherTypes = [
    "sales",
    "saleOrder",
    "performaInvoice",
    "vanSale",
    "purchase",
    "creditNote",
    "debitNote",
    "stockTransfer",
    "receipt",
    "payment",
    "deliveryNote"
  ];

  if (!voucherTypes.includes(voucherType)) {
    console.log("Invalid voucher type:", voucherType);
  }

  try {
    // Step 2: Check if a voucherType already exists for this company
    const stored = await VoucherSeries.findOne({ cmp_id, voucherType }).lean();
    const doc = stored && VoucherSeries.hydrate(stored);

    if (doc) {
      // Step 3: Check for duplicate seriesName OR same prefix + suffix
      const isDuplicate = checkForDuplicateSeries(doc.series, newSeries);

      if (isDuplicate) {
        return res.status(409).json({
          success: false,
          message:
            "A series with the same name or same prefix & suffix already exists",
        });
      }

      // Step 4: Check if currentNumber is already used in vouchers
      const currentNumber = newSeries.currentNumber || 1;

      // Step 5: Push the new series into the existing series array
      // Compare exactly what MongoDB stored; hydration adds missing legacy defaults.
      const originalSeries = stored.series ?? [];
      const addedSeries = {
        ...newSeries,
        currentNumber: newSeries.currentNumber || 1, // Default current number to 1 if not provided
        isDefault: false, // Not default unless explicitly set elsewhere
      };

      const updated = await VoucherSeries.findOneAndUpdate({ cmp_id, voucherType, $expr: { $eq: [{ $ifNull: ["$series", []] }, { $literal: originalSeries }] } }, { $push: { series: addedSeries } }, { new: true, runValidators: true });
      if (!updated) return res.status(409).json({ message: "Series changed. Refresh and retry." });

      return res.status(200).json({
        success: true,
        message: "Series added successfully",
        series: updated.series.map((s) => ({ ...s.toObject(), nextVoucherNumber: nextVoucherNumber(voucherType, s) })),
      });
    }

    // Step 5: No series document for this voucherType yet — create a new one
    const newDoc = new VoucherSeries({
      cmp_id,
      Primary_user_id: ownerId,
      voucherType,
      series: [
        {
          ...newSeries,
          currentNumber: newSeries.currentNumber || 1,
          isDefault: true, // First created series is set as default
        },
      ],
    });

    await newDoc.save();

    return res.status(201).json({
      success: true,
      message: "Series created successfully",
      series: newDoc.series.map((s) => ({ ...s.toObject(), nextVoucherNumber: nextVoucherNumber(voucherType, s) })),
    });
  } catch (error) {
    console.error("Error creating voucher series:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while creating series",
    });
  }
};

// DELETE /api/sUsers/deleteVoucherSeries/:cmp_id
export const deleteVoucherSeriesById = async (req, res) => {
  const { cmp_id } = req.params;
  const { voucherType, seriesId } = req.body;

  if (!cmp_id || !voucherType || !seriesId) {
    return res.status(400).json({
      success: false,
      message: "Missing required fields: cmp_id, voucherType, seriesId",
    });
  }

  try {
    const current = await VoucherSeries.findOne({ cmp_id, voucherType });
    const target = current?.series.find((s) => String(s._id) === String(seriesId));
    if (!target) return res.status(404).json({ message: "Series not found" });
    if (target.isDefault || target.currentlySelected) return res.status(409).json({ message: "Cannot delete default or selected series" });
    if (["memoRandom", "bot", "laundryallocation"].includes(voucherType)) return res.status(409).json({ message: "Operational voucher series must be retained for historical references" });
    const updatedDoc = await VoucherSeries.findOneAndUpdate(
      { cmp_id, voucherType },
      {
        $pull: {
          series: { _id: seriesId },
        },
      },
      { new: true }
    );

    if (!updatedDoc) {
      return res.status(404).json({
        success: false,
        message: "Voucher series not found or already deleted",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Voucher series deleted successfully",
      data: updatedDoc,
    });
  } catch (error) {
    console.error("Error deleting voucher series:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// PUT /api/sUsers/editVoucherSeries/:cmp_id
export const editVoucherSeriesById = async (req, res) => {
  const { cmp_id } = req.params;
  const { seriesId, updatedSeries } = req.body;

 if (!cmp_id || !seriesId || !updatedSeries) {
    return res.status(400).json({
      success: false,
      message: "Missing required fields: cmp_id, seriesId, or updatedSeries",
    });
  }

  // 2. Validation: Prevent crash if seriesName is missing inside updatedSeries
  if (!updatedSeries.seriesName) {
    return res.status(400).json({
      success: false,
      message: "Series name is required",
    });
  }

  try {
    // First, find the document to check for duplicates
    const stored = await VoucherSeries.findOne({
      cmp_id,
      "series._id": seriesId,
    }).lean();
    const doc = stored && VoucherSeries.hydrate(stored);

    if (!doc) {
      return res.status(404).json({
        success: false,
        message: "Series not found or company mismatch",
      });
    }

    // Check for duplicates using the separate function
    const isDuplicate = checkForDuplicateSeries(
      doc.series,
      updatedSeries,
      seriesId
    );

    if (isDuplicate) {
      return res.status(409).json({
        success: false,
        message:
          "A series with the same name or same prefix & suffix already exists",
      });
    }

    const old = doc.series.find((s) => String(s._id) === String(seriesId));
    const originalSeries = stored.series ?? [];
    const number = Number(updatedSeries.currentNumber);
    const width = Number(updatedSeries.widthOfNumericalPart);
    if (!Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(width) || width < 1 || width > 100) return res.status(400).json({ message: "Invalid series numbers" });
    if ((req.body.expectedCurrentNumber !== undefined && req.body.expectedCurrentNumber !== old.currentNumber) || (req.body.expectedLastUsedNumber !== undefined && req.body.expectedLastUsedNumber !== old.lastUsedNumber)) return res.status(409).json({ message: "Series changed. Refresh and retry." });
    if (ticketType(doc.voucherType) && number < (old.lastUsedNumber ?? 1)) return res.status(409).json({ message: "Next number cannot move backwards" });
    const isNumberExists = !["memoRandom", "bot", "laundryallocation", "deliveryNote"].includes(doc.voucherType) && await checkSeriesNumberExists(
      cmp_id,
      seriesId,
      updatedSeries.currentNumber,
      doc.voucherType
    );

    if (isNumberExists) {
      return res.status(409).json({
        success: false,
        message: `Series number ${updatedSeries.currentNumber} is already used in existing vouchers. Please choose a different starting number.`,
      });
    }

    // Proceed with the update if no duplicates found
    const updatedDoc = await VoucherSeries.findOneAndUpdate(
      {
        cmp_id,
        "series._id": seriesId,
        $expr: { $eq: [{ $ifNull: ["$series", []] }, { $literal: originalSeries }] },
      },
      {
        $set: {
          "series.$.seriesName": updatedSeries.seriesName,
          "series.$.prefix": updatedSeries.prefix || "",
          "series.$.suffix": updatedSeries.suffix || "",
          "series.$.currentNumber": updatedSeries.currentNumber || 1,
          "series.$.widthOfNumericalPart":
            updatedSeries.widthOfNumericalPart || 1,
          "series.$.under": doc.voucherType === "memoRandom" ? "restaurant" : doc.voucherType === "bot" ? "bar" : doc.voucherType === "laundryallocation" ? "laundry" : updatedSeries.under,
          ...(ticketType(doc.voucherType) && number !== old.currentNumber ? { "series.$.lastUsedNumber": number } : {})
        },
      },
      { new: true, runValidators: true }
    );

    if (!updatedDoc) return res.status(409).json({ message: "Series changed. Refresh and retry." });
    return res.status(200).json({
      success: true,
      message: "Series updated successfully",
      series: updatedDoc.series.map((s) => ({ ...s.toObject(), nextVoucherNumber: nextVoucherNumber(updatedDoc.voucherType, s) })),
    });
  } catch (err) {
    console.error("Edit series error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error while updating series",
    });
  }
};

/// to make the series as currently selected so that it will be selected automatically in the next voucher creation
export const makeTheSeriesAsCurrentlySelected = async (req, res) => {
  const { cmp_id } = req.params;
  const { seriesId, voucherType } = req.body;

  try {
    // Fetch the current document
    const stored = await VoucherSeries.findOne({ cmp_id, voucherType }).lean();
    const doc = stored && VoucherSeries.hydrate(stored);
    if (!doc) {
      return res.status(404).json({
        success: false,
        message: "Voucher series not found",
      });
    }

    // Update each series: set the matching one to true, others to false
    if (!doc.series.some((s) => String(s._id) === String(seriesId))) return res.status(404).json({ message: "Series not found" });
    const originalSeries = stored.series ?? [];
    const selectedSeries = originalSeries.map((s) => ({
      ...s,
      currentlySelected: String(s._id) === String(seriesId),
    }));

    // Save the updated document
    const updatedDoc = await VoucherSeries.findOneAndUpdate({ cmp_id, voucherType, $expr: { $eq: [{ $ifNull: ["$series", []] }, { $literal: originalSeries }] } }, { $set: { series: selectedSeries } }, { new: true, runValidators: true });
    if (!updatedDoc) return res.status(409).json({ message: "Series changed. Refresh and retry." });

    return res.status(200).json({
      success: true,
      message: "Series updated successfully",
      series: updatedDoc.series,
    });
  } catch (err) {
    console.error("Edit series error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error while updating series",
    });
  }
};
