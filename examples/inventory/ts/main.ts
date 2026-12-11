// Node driver: the same program the Rust host runs.
import { Book, Inventory, formatCents, simulate, utc } from './inventory';

console.log(simulate());

// Calling the API directly, as the Rust host does through the generated functions.
const stock = new Inventory();
stock.add(new Book('BK-900', 'Rust in Action', 3999, 2, 'McNamara'), utc(2026, 3, 3, 9));
try {
  stock.take('BK-900', 5, utc(2026, 3, 3, 10));
} catch (error) {
  console.log(`caller caught: ${error}`);
}
console.log(`stock value: ${formatCents(stock.valueOn(utc(2026, 3, 3, 11)))}`);
