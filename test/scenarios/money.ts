const CURRENCIES = { USD: { symbol: '$', digits: 2 }, EUR: { symbol: '€', digits: 2 }, JPY: { symbol: '¥', digits: 0 } } as const;
type Currency = keyof typeof CURRENCIES;
class Money { private constructor(readonly minor: number, readonly currency: Currency) {}
  static of(amount: number | string, currency: Currency): Money { const f = 10 ** CURRENCIES[currency].digits; return new Money(Math.round(Number(amount) * f), currency); }
  private same(o: Money): void { if (o.currency !== this.currency) throw new TypeError(`Currency mismatch: ${this.currency} vs ${o.currency}`); }
  plus(o: Money): Money { this.same(o); return new Money(this.minor + o.minor, this.currency); } times(n: number): Money { return new Money(Math.round(this.minor * n), this.currency); }
  allocate(...ratios: number[]): Money[] { const total = ratios.reduce((a, b) => a + b, 0); let rest = this.minor; const parts = ratios.map(r => { const s = Math.floor(this.minor * r / total); rest -= s; return s; }); for (let i = 0; rest > 0; i++, rest--) parts[i]!++; return parts.map(p => new Money(p, this.currency)); }
  toString(): string { const { symbol, digits } = CURRENCIES[this.currency]; return `${symbol}${(this.minor / 10 ** digits).toFixed(digits)}`; } toJSON() { return { amount: this.minor, currency: this.currency }; } }
export function main(): string { const a = Money.of('10.10', 'USD'), b = Money.of(0.2, 'USD'); let e = ''; try { a.plus(Money.of(5, 'JPY')); } catch (x) { e = `${x}`; } return [`${a.plus(b)}`, String(a.times(1.075)), a.allocate(1, 1, 1).join(' + '), JSON.stringify([a, Money.of(500, 'JPY')]), Money.of(3, 'EUR').toString(), e].join('\n'); }
