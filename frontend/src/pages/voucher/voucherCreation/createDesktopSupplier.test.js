/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { createDesktopSupplier } from "./createDesktopSupplier.js";

test("quick supplier creation uses the company's Sundry Creditors ID and trimmed name", async () => {
  const calls = [];
  const api = {
    get: async (url, options) => {
      calls.push({ url, options });
      return {
        data: {
          data: [
            { _id: "debtors", accountGroup: "Sundry Debtors" },
            { _id: "creditors", accountGroup: "Sundry Creditors" },
          ],
        },
      };
    },
    post: async (url, body, options) => {
      calls.push({ url, body, options });
      return {
        data: {
          result: {
            _id: "new-supplier",
            partyName: body.partyName,
            accountGroup: body.accountGroup,
          },
        },
      };
    },
  };

  const supplier = await createDesktopSupplier(api, "company", "  New Supplier  ");

  assert.equal(calls[0].url, "/api/sUsers/getAccountGroups/company");
  assert.deepEqual(calls[1].body, {
    cpm_id: "company",
    partyName: "New Supplier",
    accountGroup: "creditors",
    openingBalanceAmount: 0,
    isHotelAgent: false,
  });
  assert.equal(supplier.accountGroupName, "Sundry Creditors");
});

test("missing Sundry Creditors never sends a create request", async () => {
  let posts = 0;
  const api = {
    get: async () => ({ data: { data: [] } }),
    post: async () => {
      posts += 1;
    },
  };

  await assert.rejects(
    createDesktopSupplier(api, "company", "Supplier"),
    /Sundry Creditors is not configured/,
  );
  assert.equal(posts, 0);
});
