// R-OSL.4 (D1002): the goal train's counts. Milestones name what they fund and
// what everyone gets; gift trains light at three gifts inside an hour; nothing
// is random and nothing a person gets depends on what they paid.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { GIFT_WINDOW_MS, buildTrain, checkTrainConfig, giftTrains } from "../train.mjs";

const START = "2026-12-19T12:00:00.000Z";
const S = Date.parse(START);
const H = 60 * 60 * 1000;
const at = (ms) => new Date(S + ms).toISOString();
const quiet = { error() {}, log() {} };

const CONFIG = {
  id: "launch-2026",
  starts_at: START,
  milestones: [
    { id: "festival", usd: 50, title: "Ōmisoka festival", gets: "A festival theme for everyone" },
    { id: "cantonese", usd: 250, title: "Cantonese model", gets: "A Cantonese training run, free for everyone" },
  ],
};

const rec = (usd, ms, name = "", extra = {}) => ({ usd, at: at(ms), name, ...extra });

test("counts only money inside the seven days, and fills one milestone at a time", () => {
  const records = [
    rec(5, -1, "Early"),
    rec(30, 0, "Ann"),
    rec(20, H, "Bo"),
    rec(10, 2 * H, "ann"),
    rec(100, 7 * 24 * H, "Late"),
    { usd: 999, name: "No time" },
  ];
  const train = buildTrain(records, CONFIG, { nowMs: S + 3 * H, log: quiet });
  assert.equal(train.status, "running");
  assert.equal(train.days, 7);
  assert.equal(train.ends_at, at(7 * 24 * H));
  assert.equal(train.total_usd, 60);
  assert.deepEqual(
    train.milestones.map((m) => [m.id, m.reached, m.percent]),
    [
      ["festival", true, 100],
      ["cantonese", false, 5],
    ],
  );
  // Each name once, in arrival order; nobody outside the window.
  assert.deepEqual(train.riders, ["Ann", "Bo"]);
});

test("the same records always give the same train, and it says nothing about anyone's amount", () => {
  const records = [rec(12.5, H, "Ann"), rec(40, 2 * H, "Bo"), rec(3, 3 * H, "")];
  const a = buildTrain(records, CONFIG, { nowMs: S + 4 * H, log: quiet });
  const b = buildTrain([...records].reverse(), CONFIG, { nowMs: S + 4 * H, log: quiet });
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a).sort(), [
    "days", "ends_at", "gift_trains", "id", "milestones", "riders", "starts_at", "status", "total_usd",
  ]);
  // Riders are bare names: no amount, no tier, no rank.
  assert.ok(a.riders.every((r) => typeof r === "string"));
  // Milestones carry only what they fund and what everyone gets.
  for (const m of a.milestones) {
    assert.deepEqual(Object.keys(m).sort(), ["gets", "id", "percent", "reached", "title", "usd"]);
  }
  // Nothing in the published train hints at chance or personal progress.
  assert.doesNotMatch(JSON.stringify(a), /random|chance|odds|loot|xp|level|rank|reward_for/i);
});

test("upcoming before it starts, ended after seven days", () => {
  assert.equal(buildTrain([], CONFIG, { nowMs: S - 1, log: quiet }).status, "upcoming");
  assert.equal(buildTrain([], CONFIG, { nowMs: S + 7 * 24 * H, log: quiet }).status, "ended");
});

test("gift trains: three gifts inside an hour light one, and the next needs three more", () => {
  const g = (ms) => S + ms;
  assert.deepEqual(giftTrains([g(0), g(10), g(GIFT_WINDOW_MS)]), [{ lit_at: at(GIFT_WINDOW_MS), gifts: 3 }]);
  // A gap over an hour resets the count.
  assert.deepEqual(giftTrains([g(0), g(10), g(GIFT_WINDOW_MS + 11)]), []);
  // Six gifts close together light two, not four.
  const six = [0, 1, 2, 3, 4, 5].map((i) => g(i * 1000));
  assert.equal(giftTrains(six).length, 2);
  // Only records marked as gifts count toward a gift train.
  const train = buildTrain(
    [rec(5, 0, "A", { gift: true }), rec(5, 1000, "B", { gift: true }), rec(5, 2000, "C"), rec(5, 3000, "D", { gift: true })],
    CONFIG,
    { nowMs: S + H, log: quiet },
  );
  assert.deepEqual(train.gift_trains, [{ lit_at: at(3000), gifts: 3 }]);
});

test("no config publishes no train; a bad config publishes none and says why", () => {
  assert.equal(buildTrain([], null), null);
  const errors = [];
  const log = { error: (m) => errors.push(m), log() {} };
  assert.equal(buildTrain([], { ...CONFIG, milestones: [] }, { log }), null);
  assert.match(errors[0], /milestones/);
  const refusals = [
    [{ ...CONFIG, id: "" }, /id/],
    [{ ...CONFIG, starts_at: "soon" }, /starts_at/],
    [{ ...CONFIG, days: 30 }, /days/],
    [{ ...CONFIG, milestones: [{ id: "a", usd: 10, title: "A" }] }, /everyone gets/],
    [
      {
        ...CONFIG,
        milestones: [
          { id: "a", usd: 10, title: "A", gets: "x" },
          { id: "b", usd: 10, title: "B", gets: "y" },
        ],
      },
      /more than the one before/,
    ],
  ];
  for (const [config, why] of refusals) assert.match(checkTrainConfig(config).error, why);
});
