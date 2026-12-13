function diff(before: string, after: string): { t: ' ' | '+' | '-'; s: string }[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: { t: ' ' | '+' | '-'; s: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ t: ' ', s: a[i++] });
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: '-', s: a[i++] });
    else out.push({ t: '+', s: b[j++] });
  }
  while (i < n) out.push({ t: '-', s: a[i++] });
  while (j < m) out.push({ t: '+', s: b[j++] });
  return out;
}

export function DiffView({ before, after }: { before: string | null; after: string }) {
  const lines = diff(before ?? '', after).filter((l, idx, all) => l.t !== ' ' || all.slice(Math.max(0, idx - 2), idx + 3).some((x) => x.t !== ' '));
  return (
    <pre className="diff">
      {lines.map((l, k) => (
        <div key={k} className={l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}>
          {l.t} {l.s}
        </div>
      ))}
    </pre>
  );
}
