// Word frequency and line statistics for a plain-text document.

export interface WordCount {
  word: string;
  count: number;
}

export class TextStats {
  private readonly counts = new Map<string, number>();
  private lines = 0;
  private blankLines = 0;
  private words = 0;
  private characters = 0;
  private longestLine = '';

  addLine(line: string): void {
    this.lines++;
    this.characters += line.length;
    if (line.trim() === '') {
      this.blankLines++;
      return;
    }
    if (line.length > this.longestLine.length) this.longestLine = line;
    for (const match of line.toLowerCase().matchAll(/[a-z]+(?:'[a-z]+)*/g)) {
      const word = match[0];
      this.words++;
      this.counts.set(word, (this.counts.get(word) ?? 0) + 1);
    }
  }

  topWords(limit: number): WordCount[] {
    const entries: WordCount[] = [];
    for (const [word, count] of this.counts) entries.push({ word, count });
    entries.sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : 1));
    return entries.slice(0, limit);
  }

  summary(): string {
    const average = this.words / Math.max(1, this.lines - this.blankLines);
    return [
      `lines:          ${this.lines} (${this.blankLines} blank)`,
      `words:          ${this.words} (${this.counts.size} distinct)`,
      `characters:     ${this.characters}`,
      `words per line: ${Math.round(average * 100) / 100}`,
      `longest line:   "${this.longestLine.trim()}"`,
    ].join('\n');
  }
}

export function analyze(text: string, limit: number): string {
  const stats = new TextStats();
  for (const line of text.split(/\r?\n/)) stats.addLine(line);
  const width = Math.max(...stats.topWords(limit).map(entry => entry.word.length));
  const rows = stats
    .topWords(limit)
    .map((entry, index) => `${String(index + 1).padStart(2)}. ${entry.word.padEnd(width)}  ${entry.count}`);
  return `${stats.summary()}\n\ntop ${limit} words:\n${rows.join('\n')}`;
}
