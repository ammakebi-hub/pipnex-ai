import test from "node:test";
import assert from "node:assert/strict";
import { confirmApaWithSmc } from "../src/lib/apa-smc.js";

function bullishFixture() {
  const c = Array.from({length: 30}, (_,i) => ({open:102,high:105,low:100,close:103}));
  c[15] = {open:104,high:110,low:103,close:108};
  c[27] = {open:102,high:104,low:95,close:102};
  c[28] = {open:102,high:105,low:101,close:103};
  c[29] = {open:106,high:114,low:106,close:113};
  return c;
}
function bearishFixture() {
  const c = Array.from({length: 30}, (_,i) => ({open:103,high:105,low:100,close:102}));
  c[15] = {open:102,high:107,low:98,close:100};
  c[27] = {open:103,high:112,low:101,close:103};
  c[28] = {open:103,high:104,low:100,close:102};
  c[29] = {open:99,high:99,low:91,close:92};
  return c;
}

test("accepts a staged bullish sweep, MSS and FVG sequence", () => {
  const result = confirmApaWithSmc(bullishFixture(), "BUY");
  assert.ok(result);
  assert.equal(result.sweepIndex, 27);
  assert.equal(result.mssIndex, 29);
  assert.deepEqual(result.zone, [104,106]);
});
test("accepts a staged bearish sweep, MSS and FVG sequence", () => {
  const result = confirmApaWithSmc(bearishFixture(), "SELL");
  assert.ok(result);
  assert.equal(result.sweepIndex, 27);
  assert.equal(result.mssIndex, 29);
});
test("rejects a sweep without a later displacement/MSS", () => {
  const c = bullishFixture();
  c[29] = {open:102,high:104,low:101,close:103};
  assert.equal(confirmApaWithSmc(c, "BUY"), null);
});
test("rejects insufficient history and unsupported direction", () => {
  assert.equal(confirmApaWithSmc([], "BUY"), null);
  assert.equal(confirmApaWithSmc(bullishFixture(), "HOLD"), null);
});
