import test from "node:test";
import assert from "node:assert/strict";
import { Booking, CheckIn } from "../models/bookingModal.js";
import Room from "../models/roomModal.js";
import {
  getRooms,
  getAllRoomsWithStatusForDate,
  getDateBasedRoomsWithStatus,
} from "../controllers/hotelController.js";

const response = () => ({
  status(code) { this.code = code; return this; },
  json(data) { this.data = data; return this; },
});

const matches = (record, filter) => Object.entries(filter).every(([key, rule]) => {
  if (typeof rule !== "object" || rule === null) return record[key] === rule;
  return Object.entries(rule).every(([operator, value]) => {
    if (operator === "$lt") return record[key] < value;
    if (operator === "$lte") return record[key] <= value;
    if (operator === "$gt") return record[key] > value;
    if (operator === "$gte") return record[key] >= value;
    if (operator === "$nin") return !value.includes(record[key]);
    if (operator === "$ne") return record[key] !== value;
    throw new Error(`Unsupported fixture operator: ${operator}`);
  });
});

function query(result) {
  return {
    populate() { return this; }, select() { return this; },
    sort() { return this; }, lean() { return this; },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
}

function setup(t, { source = Booking, status = "booking", roomStatus = "booked" } = {}) {
  const room = { _id: "room-1", status: roomStatus, toObject() { return { _id: this._id, status: this.status }; } };
  const stay = {
    cmp_id: "hotel-1", status, isHold: false,
    arrivalDate: "2026-12-22", checkOutDate: "2026-12-25",
    selectedRooms: [{ roomId: "room-1" }],
  };
  t.mock.method(Room, "countDocuments", async () => 1);
  t.mock.method(Room, "find", () => query([room]));
  for (const model of [Booking, CheckIn]) {
    t.mock.method(model, "find", (filter) => query(
      model === source && matches(stay, filter) ? [stay] : [],
    ));
  }
}

for (const [label, source, status] of [["booking", Booking, "booking"], ["check-in", CheckIn, "checkIn"]]) {
  test(`${label}: room picker blocks 22–24 and allows arrival on 25`, async (t) => {
    setup(t, { source, status });
    for (const [arrival, checkout, available] of [
      ["21", "22", true], ["22", "23", false], ["23", "24", false],
      ["24", "25", false], ["25", "26", true], ["21", "26", false],
    ]) {
      const res = response();
      await getRooms({ params: { cmp_id: "hotel-1" }, query: {
        arrivalDate: `2026-12-${arrival}`, checkOutDate: `2026-12-${checkout}`,
      } }, res);
      assert.equal(res.code, available ? 200 : 404, `${arrival} to ${checkout}`);
    }
  });
}

for (const roomStatus of ["booked", "booking"]) {
  test(`dashboard clears stored '${roomStatus}' on checkout day`, async (t) => {
    setup(t, { roomStatus });
    for (const [day, booked] of [["21", false], ["22", true], ["23", true], ["24", true], ["25", false]]) {
      const req = { params: { cmp_id: "hotel-1" }, query: { selectedDate: `2026-12-${day}` } };
      const res = response();
      await getAllRoomsWithStatusForDate(req, res);
      assert.equal(res.data.rooms[0].status, booked ? "booked" : "vacant", day);
      const details = response();
      await getDateBasedRoomsWithStatus(req, details);
      assert.equal(details.data.bookings.length, booked ? 1 : 0, day);
    }
  });
}

test("cancelled bookings release rooms in the picker and dashboard", async (t) => {
  setup(t, { status: "cancelled" });
  const res = response();
  await getRooms({ params: { cmp_id: "hotel-1" }, query: {
    arrivalDate: "2026-12-23", checkOutDate: "2026-12-24",
  } }, res);
  assert.equal(res.code, 200);
  const dashboard = response();
  await getAllRoomsWithStatusForDate({ params: { cmp_id: "hotel-1" }, query: { selectedDate: "2026-12-23" } }, dashboard);
  assert.equal(dashboard.data.rooms[0].status, "vacant");
});

for (const roomStatus of ["dirty", "blocked", "household"]) {
  test(`dashboard preserves '${roomStatus}' when no booking overlaps`, async (t) => {
    setup(t, { roomStatus });
    const res = response();
    await getAllRoomsWithStatusForDate({ params: { cmp_id: "hotel-1" }, query: { selectedDate: "2026-12-25" } }, res);
    assert.equal(res.data.rooms[0].status, roomStatus);
  });
}
