import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../google-apps-script/Code.gs", import.meta.url), "utf8");
const Utilities = {
  DigestAlgorithm: { SHA_256: "sha256" },
  Charset: { UTF_8: "utf8" },
  computeDigest(_algorithm, value) {
    return [...createHash("sha256").update(String(value), "utf8").digest()].map((byte) => byte > 127 ? byte - 256 : byte);
  },
  base64EncodeWebSafe(bytes) {
    return Buffer.from(bytes.map((byte) => (byte + 256) % 256)).toString("base64url");
  },
};
const helpers = new Function(
  "Utilities",
  `${source}; return { deriveRoleKey_, mergeState_ };`,
)(Utilities);

function baseState() {
  return {
    schemaVersion: 1,
    householdId: "home-1",
    householdName: "咱家",
    deviceId: "",
    memberName: "",
    dishes: [{
      id: "dish-1",
      name: "红烧肉",
      category: "肉菜",
      minutes: 40,
      difficulty: "家常",
      tags: [],
      ingredients: [],
      steps: [],
      note: "",
      updatedAt: "2026-08-24T01:00:00.000Z",
    }],
    currentRound: {
      id: "round-1",
      title: "今天晚餐",
      date: "2026-08-24",
      status: "choosing",
      collectorDeviceId: "chef-device",
      localDishIds: [],
      localNote: "",
      submissions: [],
      menuEdited: false,
      finalDishIds: [],
      note: "",
      updatedAt: "2026-08-24T01:00:00.000Z",
    },
    history: [],
    revision: 1,
    updatedAt: "2026-08-24T01:00:00.000Z",
  };
}

function incomingFor(role) {
  const state = structuredClone(baseState());
  state.deviceId = `${role}-device`;
  state.dishes[0].name = "被修改的菜名";
  state.dishes[0].deletedAt = "2026-08-24T02:00:00.000Z";
  state.dishes[0].updatedAt = "2026-08-24T02:00:00.000Z";
  state.currentRound.status = "confirmed";
  state.currentRound.finalDishIds = ["dish-1"];
  state.currentRound.updatedAt = "2026-08-24T02:00:00.000Z";
  state.currentRound.submissions = [{
    id: `round-1:${role}-device`,
    deviceId: `${role}-device`,
    member: role,
    dishIds: ["dish-1"],
    note: "少辣",
    createdAt: "2026-08-24T02:00:00.000Z",
    updatedAt: "2026-08-24T02:00:00.000Z",
    status: "submitted",
  }];
  state.updatedAt = "2026-08-24T02:00:00.000Z";
  return state;
}

test("guest can submit an order but cannot edit recipes or confirm the menu", () => {
  const merged = helpers.mergeState_(baseState(), incomingFor("guest"), "guest");
  assert.equal(merged.dishes[0].name, "红烧肉");
  assert.equal(merged.dishes[0].deletedAt, undefined);
  assert.equal(merged.currentRound.status, "choosing");
  assert.deepEqual(merged.currentRound.finalDishIds, []);
  assert.equal(merged.currentRound.submissions.length, 1);
  assert.equal(merged.currentRound.submissions[0].member, "guest");
});

test("family can edit recipes and submit, but cannot delete or confirm", () => {
  const merged = helpers.mergeState_(baseState(), incomingFor("family"), "family");
  assert.equal(merged.dishes[0].name, "被修改的菜名");
  assert.equal(merged.dishes[0].deletedAt, undefined);
  assert.equal(merged.currentRound.status, "choosing");
  assert.equal(merged.currentRound.submissions.length, 1);
});

test("chef can delete recipes and confirm the final menu", () => {
  const merged = helpers.mergeState_(baseState(), incomingFor("chef"), "chef");
  assert.equal(merged.dishes[0].deletedAt, "2026-08-24T02:00:00.000Z");
  assert.equal(merged.currentRound.status, "confirmed");
  assert.deepEqual(merged.currentRound.finalDishIds, ["dish-1"]);
});

test("role keys are stable and strictly separated", () => {
  const family = helpers.deriveRoleKey_("chef-secret-123", "family");
  const guest = helpers.deriveRoleKey_(family, "guest");
  assert.equal(family.length, 24);
  assert.equal(guest.length, 24);
  assert.notEqual(family, guest);
  assert.equal(helpers.deriveRoleKey_("chef-secret-123", "family"), family);
});
