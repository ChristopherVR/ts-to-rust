function atLeast(amount: number, limit: number): boolean {
  return amount >= limit;
}

export function qualifies(amount: number, limit: number, enabled: boolean): boolean {
  if (!enabled) {
    return false;
  }
  return atLeast(amount, limit);
}
