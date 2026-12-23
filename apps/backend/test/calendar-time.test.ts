import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarDateAt } from "../src/calendar-time.ts";
import { loadConfig } from "../src/config.ts";

test("зона Челябинска задана по умолчанию и переопределяется", () => {
  assert.equal(loadConfig({}).timeZone, "Asia/Yekaterinburg");
  assert.equal(loadConfig({ APP_TIME_ZONE: "UTC" }).timeZone, "UTC");
});

test("локальная дата меняется в 19:00 UTC, точный момент остаётся прежним", () => {
  const { timeZone } = loadConfig({});
  const before = new Date("2026-12-11T18:59:59.999Z");
  const midnight = new Date("2026-12-11T19:00:00.000Z");
  assert.equal(calendarDateAt(before, timeZone), "2026-12-11");
  assert.equal(calendarDateAt(midnight, timeZone), "2026-12-12");
  assert.equal(calendarDateAt(midnight, "UTC"), "2026-12-11");
  assert.equal(midnight.toISOString(), "2026-12-11T19:00:00.000Z");
});

test("локальное начало нового года соответствует предыдущему году в UTC", () => {
  const localMidnight = new Date("2027-01-01T00:00:00+05:00");
  assert.equal(localMidnight.toISOString(), "2026-12-31T19:00:00.000Z");
  assert.equal(calendarDateAt(localMidnight, loadConfig({}).timeZone), "2027-01-01");
});
