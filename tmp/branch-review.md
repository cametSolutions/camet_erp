# Main and testing comparison

Update: the two voucher-series findings below have now been fixed in the working tree. Operational reads have module-specific access, while master writes retain Voucher permission checks. Conflict checks compare the raw stored series snapshot. Regression coverage includes legacy create/edit/select operations and genuine concurrent counter changes. The earlier frontend production build also completed successfully. The product response-contract finding remains outside this voucher-series fix.

Reviewed saved local references: main `7ee56950`, testing/origin/testing `6175b62c`, origin/main `ffadba55`. No remote fetch was performed. Local main is an ancestor of testing (8 additional commits, 21 changed files); the saved origin/main comparison has 50 changed files. No tracked application source was changed.

## Findings

1. High — Hotel workflows lose access when Voucher permission is disabled. The new `requireVoucherMasterAccess` guard requires `permissions.voucher === true` on the shared series GET route. BookingForm, CheckinForm and CheckOutForm call this endpoint even for hotel operations. A hotel-enabled user with voucher disabled receives 403. Reproduced by calling the guard with that permission combination. Separate permission to read operational series from permission to maintain voucher masters.

2. High, dependent on existing data — Older voucher-series rows can permanently fail the new conflict checks. Creation within an existing series document, editing and selection compare the raw MongoDB array against Mongoose-hydrated subdocuments. Hydration adds omitted defaults; an unchanged stored array then fails equality. Reproduced against disposable MongoDB: selection of a row missing optional defaults returns 409; a normally created row returns 200. Refresh does not resolve this case. Use a stored version/raw snapshot for concurrency checks or normalize existing records safely.

3. Medium — Additional issue against saved origin/main, already present in local main. Product creation returns `{data}` where AddProductSecondary expects `{result}`. Creating a product from a desktop voucher returns to the voucher without writing `desktopVoucherNewProduct`, so the newly created product is not automatically selected. Preserve the response contract or update the caller.

## Validation

- Backend: 260 passed, 0 failed, including hotel room availability tests.
- Frontend Node tests: 63 passed, 0 failed.
- Reproduction: `node tmp/branch-review-repro.mjs`; uses a disposable local MongoDB instance and does not load application credentials.
- Production build was started; consult `branch-review-build.log` for completion. A completed successful build had not yet been confirmed when this report was written.

These findings do not indicate that every ERP screen fails. They are release risks in shared workflows. Actual production permissions and legacy stored records were not inspected.
