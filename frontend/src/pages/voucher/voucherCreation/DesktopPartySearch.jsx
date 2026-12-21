import SalesCustomerImport from "./SalesCustomerImport";
import DebitNotePartyPurchases from "./DebitNotePartyPurchases";
import CreditNotePartySales from "./CreditNotePartySales";
/* eslint-disable react/prop-types */
import { useEffect, useRef, useState } from "react";
import CreatableSelect from "react-select/creatable";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDispatch } from "react-redux";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import api from "../../../api/api";
import { createDesktopCustomer } from "./createDesktopCustomer";
import { createDesktopSupplier } from "./createDesktopSupplier";
import { addParty, addBillToParty, addShipToParty, removeParty } from "../../../../slices/voucherSlices/commonVoucherSlice";

export default function DesktopPartySearch({ cmpId, party, locked, voucherType = "sales" }) {
  const isPurchase = ["purchase", "debitNote"].includes(voucherType);
  const billToVoucher = voucherType === "debitNote" ? "DebitNote" : isPurchase ? "Purchase" : voucherType === "creditNote" ? "CreditNote" : voucherType === "saleOrder" ? "SalesOrder" : "Sales";
  const dispatch = useDispatch();
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const creatingRef = useRef(false);
  const partySelectRef = useRef(null);
  const [creating, setCreating] = useState(false);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(input), 250);
    return () => clearTimeout(timer);
  }, [input]);
  const { data = [], isFetching, isError } = useQuery({
    queryKey: ["desktop-sale-parties", cmpId, voucherType, search],
    queryFn: async ({ signal }) => {
      const response = await api.get(`/api/sUsers/PartyList/${cmpId}`, {
        params: { voucher: isPurchase ? "purchase" : "sale", page: 1, limit: 60, search },
        withCredentials: true, signal,
      });
      return response.data.partyList || [];
    },
    enabled: !!cmpId,
  });
  const selectParty = selected => {
    dispatch(selected ? addParty(selected) : removeParty());
    dispatch(addBillToParty(selected || {}));
    dispatch(addShipToParty(selected || {}));
    if (selected) {
      setTimeout(() => document.getElementById("desktop-sale-product")?.focus(), 0);
    }
  };
  const createParty = async enteredName => {
    if (creatingRef.current || locked) return;
    creatingRef.current = true;
    setCreating(true);
    try {
      const partyToCreate = isPurchase
        ? createDesktopSupplier
        : createDesktopCustomer;
      const newParty = await partyToCreate(api, cmpId, enteredName);
      selectParty(newParty);
      setInput("");
      queryClient.invalidateQueries({ queryKey: ["desktop-sale-parties", cmpId] });
      queryClient.invalidateQueries({ queryKey: ["dashboardCounts", cmpId] });
      toast.success(
        isPurchase
          ? "Supplier added under Sundry Creditors"
          : "Customer added under Sundry Debtors",
      );
    } catch (error) {
      setInput(enteredName);
      toast.error(
        error.response?.data?.message ||
          error.message ||
          `Unable to add ${isPurchase ? "supplier" : "customer"}.`,
      );
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };
  const canCreateParty = !!input.trim() && !creating && !isFetching && !isError && input === search && !data.some(customer => customer.partyName?.trim().toLowerCase() === input.trim().toLowerCase());
  const detailedPartyOption = canCreateParty ? {
    _id: "__detailed_party__",
    partyName: `+ Add detailed ${isPurchase ? "supplier" : "customer"} “${input.trim()}”`,
    partyNameToCreate: input.trim(),
    action: "detailedParty",
  } : null;
  const openDetailedPartyForm = enteredName => {
    navigate("/sUsers/addParty", {
      state: {
        from: "desktopVoucher",
        partyName: enteredName.trim(),
        defaultAccountGroupName: isPurchase ? "Sundry Creditors" : "Sundry Debtors",
        returnTo: `${location.pathname}${location.search}`,
      },
    });
  };
  return <div className="sales-party-search">
    <label htmlFor="desktop-sale-party">{isPurchase ? "Supplier" : "Customer"}</label>
    <div className="sales-party-control">
    <div className="credit-note-party-picker">
    {voucherType === "creditNote" && party?._id && <CreditNotePartySales key={party?._id || "none"} cmpId={cmpId} party={party} locked={locked} />}
    {voucherType === "debitNote" && party?._id && <DebitNotePartyPurchases key={party?._id || "none"} cmpId={cmpId} party={party} locked={locked} />}
    <div className="credit-note-party-select"><CreatableSelect ref={partySelectRef} inputId="desktop-sale-party" instanceId="desktop-sale-party"
      placeholder={creating ? `Adding ${isPurchase ? "supplier" : "customer"}…` : isPurchase ? "Search or add supplier…" : "Search or add customer…"} isClearable isDisabled={locked || creating}
      value={party?._id ? party : null} options={input === search ? [...data, ...(detailedPartyOption ? [detailedPartyOption] : [])] : []}
      getOptionLabel={option => option.__isNew__ ? option.label : option.partyName} getOptionValue={option => option.__isNew__ ? option.value : option._id}
      inputValue={input} filterOption={null} onInputChange={setInput} isLoading={creating || isFetching || input !== search}
      isValidNewOption={() => canCreateParty}
      createOptionPosition="first" formatCreateLabel={name => `+ Quick add ${isPurchase ? "supplier" : "customer"} “${name.trim()}” · ${isPurchase ? "Sundry Creditors" : "Sundry Debtors"}`}

      onCreateOption={createParty}
      noOptionsMessage={() => isError ? "Unable to load parties. Try searching again." : isPurchase ? "No suppliers found" : "No customers found"}
      onChange={selected => selected?.action === "detailedParty" ? openDetailedPartyForm(selected.partyNameToCreate) : selectParty(selected)}
      menuPortalTarget={document.body} menuPosition="fixed" maxMenuHeight={240}
      styles={{ menuPortal: base => ({ ...base, zIndex: 9999 }), control: base => ({ ...base, fontSize: 12, minHeight: 30 }), valueContainer: base => ({ ...base, padding: "0 6px" }), indicatorsContainer: base => ({ ...base, height: 28 }), option: base => ({ ...base, fontSize: 12, padding: "7px 10px" }) }}
    />
    </div>
    {voucherType === "sales" && party?._id && <SalesCustomerImport key={`${cmpId}:${party._id}`} cmpId={cmpId} party={party} locked={locked} />}
    </div>
    {party?._id && <div className="desktop-party-actions">
      <Link to={`/sUsers/billTo${billToVoucher}/${party._id}`}><span>Bill To address</span></Link>
    </div>}
    </div>
  </div>;
}
