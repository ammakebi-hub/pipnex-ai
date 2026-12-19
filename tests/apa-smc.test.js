import test from "node:test";
import assert from "node:assert/strict";
import { confirmApaWithSmc } from "../src/lib/apa-smc.js";

function bullishFixture() {
  const c = Array.from({length: 30}, () => ({open:102,high:105,low:100,close:103}));
  c[15] = {open:104,high:110,low:103,close:108};
  c[22] = {open:99,high:104,low:98,close:102};
  c[27] = {open:96,high:104,low:95,close:102};
  c[28] = {open:102,high:105,low:101,close:103};
  c[29] = {open:106,high:114,low:106,close:113};
  return c;
}
function bearishFixture() {
  const c = Array.from({length: 30}, () => ({open:103,high:105,low:100,close:102}));
  c[15] = {open:102,high:107,low:98,close:100};
  c[22] = {open:109,high:111,low:100,close:102};
  c[27] = {open:112,high:112,low:101,close:103};
  c[28] = {open:103,high:104,low:100,close:102};
  c[29] = {open:99,high:99,low:91,close:92};
  return c;
}

test("accepts the most recent bullish sweep followed by MSS and FVG", () => {
  const result = confirmApaWithSmc(bullishFixture(), "BUY");
  assert.ok(result);
  assert.equal(result.sweepIndex, 27);
  assert.equal(result.mssIndex, 29);
  assert.deepEqual(result.zone, [104,106]);
});
test("accepts the most recent bearish sweep followed by MSS and FVG", () => {
  const result = confirmApaWithSmc(bearishFixture(), "SELL");
  assert.ok(result);
  assert.equal(result.sweepIndex, 27);
  assert.equal(result.mssIndex, 29);
  assert.deepEqual(result.zone, [99,101]);
});
test("rejects a sweep without a later displacement/MSS", () => {
  const c = bullishFixture();
  c[29] = {open:102,high:104,low:101,close:103};
  assert.equal(confirmApaWithSmc(c, "BUY"), null);
});
test("rejects displacement without a valid bullish FVG", () => {
  const c = bullishFixture();
  c[29] = {open:106,high:114,low:103,close:113};
  assert.equal(confirmApaWithSmc(c, "BUY"), null);
});
test("rejects insufficient history, invalid candles and unsupported direction", () => {
  assert.equal(confirmApaWithSmc([], "BUY"), null);
  assert.equal(confirmApaWithSmc(bullishFixture(), "HOLD"), null);
  const invalid = bullishFixture();
  invalid[8].high = NaN;
  assert.equal(confirmApaWithSmc(invalid, "BUY"), null);
});
