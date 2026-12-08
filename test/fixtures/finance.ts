export function compoundBalance(principal: number, rate: number, periods: number, cap: number): number {
  let balance = principal;
  let elapsed = 0;
  while (elapsed < periods) {
    elapsed += 1;
    if (balance >= cap) {
      break;
    }
    if (rate === 0) {
      continue;
    }
    balance *= 1 + rate;
  }
  return balance;
}
