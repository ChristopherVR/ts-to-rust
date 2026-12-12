// The ES5 library declares toJSON as returning a string, but an invalid Date returns null.
// Use the runtime result type for inferred variables, records and JSON.stringify as well.
interface Date {
  toJSON(key?: unknown): string | null;
  getYear(): number;
  setYear(year: number): number;
  toGMTString(): string;
}
