export default function shout(text: string): string;

export declare class Stack {
  constructor(name: string);
  readonly name: string;
  push(value: string): void;
  pop(): string | undefined;
  get size(): number;
  peekAll(): string[];
}

export declare function join(parts: string[], separator: string): string;
export declare const SEPARATOR: string;
