import test from "node:test";
import assert from "node:assert/strict";
import { ictSignal } from "../src/lib/ict.js";

test("ICT waits when liquidity raid and MSS sequence is absent", () => {
  const candles = Array.from({length:50},(_,i)=>({open:100+i*.1,high:101+i*.1,low:99+i*.1,close:100.2+i*.1}));
  const result=ictSignal(candles);
  assert.equal(result.status,"WAIT");
  assert.equal(result.direction,"WAIT");
});

test("ICT rejects incomplete and malformed candle history", () => {
  assert.equal(ictSignal([]).status,"WAIT");
  const candles=Array.from({length:50},()=>({open:1,high:2,low:0,close:1}));
  candles[20].high=NaN;
  assert.equal(ictSignal(candles).status,"WAIT");
});
