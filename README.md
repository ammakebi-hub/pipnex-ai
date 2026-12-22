# Pipnex AI

Multi-timeframe market analysis and trade setup scanner.

## Entry qualification

The scanner follows this sequence:

1. Daily directional bias.
2. H4 market structure.
3. H1 entry model.
4. M15 refinement and confirmation.
5. Rank H4/H1 points of interest and select one.
6. Wait for price to revisit the selected POI.
7. Require a completed M5 market structure shift (MSS) with displacement in the bias direction.
8. Qualify an entry only while the MSS remains held; no MSS means no entry signal.

The scanner is designed to publish at most one strongest directional signal per market at a time. The walk-forward backtest uses the same POI/M5-MSS gate, enters on the next M5 open, and applies a default 2.5R target with conservative stop-first handling when both stop and target are touched in one candle.

Backtest results are historical simulations, not a promise of future performance.