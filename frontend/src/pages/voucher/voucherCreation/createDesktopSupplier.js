export async function createDesktopSupplier(api, cmpId, enteredName) {
  const partyName = enteredName.trim();
  if (!partyName) throw new Error("Enter a supplier name.");

  const groups = await api.get(`/api/sUsers/getAccountGroups/${cmpId}`, {
    withCredentials: true,
  });
  const creditors = groups.data.data?.find(
    (group) => group.accountGroup === "Sundry Creditors",
  );

  if (!creditors?._id) {
    throw new Error("Sundry Creditors is not configured for this company.");
  }

  const response = await api.post(
    "/api/sUsers/addParty",
    {
      cpm_id: cmpId,
      partyName,
      accountGroup: creditors._id,
      openingBalanceAmount: 0,
      isHotelAgent: false,
    },
    { withCredentials: true },
  );

  if (!response.data.result?._id) {
    throw new Error(
      "The server did not return the new supplier. Search the name again before retrying.",
    );
  }

  return {
    ...response.data.result,
    accountGroup_id: creditors._id,
    accountGroupName: creditors.accountGroup,
    partyType: response.data.result.partyType || "party",
    totalOutstanding: 0,
  };
}
