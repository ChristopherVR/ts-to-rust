import { upper } from './text.js';

export const SEPARATOR = ' / ';

export default function shout(text) {
  return upper(text) + '!';
}

export class Stack {
  #items = [];
  constructor(name) {
    this.name = name;
  }
  push(value) {
    this.#items.push(value);
  }
  pop() {
    return this.#items.pop();
  }
  get size() {
    return this.#items.length;
  }
  peekAll() {
    return [...this.#items];
  }
}

export function join(parts, separator) {
  return parts.join(separator);
}
