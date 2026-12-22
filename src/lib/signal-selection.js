export function suppressConflictingDirections(candidates) {
  const directionsBySymbol = new Map();
  for (const item of candidates || []) {
    if (!item?.symbol || !["BUY", "SELL"].includes(item.direction)) continue;
    if (!directionsBySymbol.has(item.symbol)) directionsBySymbol.set(item.symbol, new Set());
    directionsBySymbol.get(item.symbol).add(item.direction);
  }
  const conflicts = new Set(
    [...directionsBySymbol.entries()]
      .filter(([, directions]) => directions.size > 1)
      .map(([symbol]) => symbol)
  );
  return (candidates || []).filter(item => !conflicts.has(item?.symbol));
}
