export interface Piece { kind: "same" | "out" | "in"; text: string }

/**
 * What changed between two texts, word by word. `out` was removed, `in` was added.
 * Finds the longest run of words both have in common. Single common words between two changes
 * ("the", "of") are counted as changed too, because a patchwork is hard to read.
 */
export function diffWords(before: string, after: string): Piece[] {
  const a = before.match(/\S+\s*/g) ?? [], b = after.match(/\S+\s*/g) ?? [];
  if (a.length * b.length > 4_000_000) return [{ kind: "out", text: before }, { kind: "in", text: after }];
  const same = (i: number, j: number) => a[i].trim() === b[j].trim();
  const longest = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) longest[i][j] = same(i, j) ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);

  const runs: { same: string[]; out: string[]; in: string[] }[] = [];       // each: words in common, then what changed after them
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const run = { same: [] as string[], out: [] as string[], in: [] as string[] };
    while (i < a.length && j < b.length && same(i, j)) { run.same.push(b[j]); i++; j++; }
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && same(i, j)) break;
      if (j >= b.length || (i < a.length && longest[i + 1][j] >= longest[i][j + 1])) run.out.push(a[i++]);
      else run.in.push(b[j++]);
    }
    const last = runs.at(-1);
    if (last && run.same.length < 2 && run.out.length + run.in.length) { last.out.push(...run.same, ...run.out); last.in.push(...run.same, ...run.in); }
    else runs.push(run);
  }
  return runs.flatMap((r): Piece[] => [{ kind: "same", text: r.same.join("") }, { kind: "out", text: r.out.join("") }, { kind: "in", text: r.in.join("") }]).filter((p) => p.text);
}
