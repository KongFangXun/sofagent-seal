// output — 终端输出：ANSI 降级 / NO_COLOR / 单行 JSON / 对齐表格
// 管道纪律：--json 只吐 NDJSON（一行一对象），人读文本只走 stdout 文本路径，两者不混。
export interface CmdIO { cwd: string; stdout: (s: string) => void; stderr: (s: string) => void; stdin?: string; env: Record<string, string | undefined>; }

const CODE = { red: '31', green: '32', yellow: '33', dim: '2' } as const;

/** 是否上色：NO_COLOR 优先，非 TTY 一律降级 / color only when NO_COLOR is absent and stdout is a TTY */
export function colorOn(env: Record<string, string | undefined>): boolean { return env.NO_COLOR === undefined && process.stdout.isTTY === true; }

/** 着色（关闭时原样返回）/ paint, no-op when disabled */
export function paint(on: boolean, name: keyof typeof CODE, s: string): string { return on ? `\u001b[${CODE[name]}m${s}\u001b[0m` : s; }

/** 单行 JSON（不换行；调用方补 \n）/ one-line JSON */
export const jsonLine = (v: unknown): string => JSON.stringify(v);

/** 列对齐表格：按最宽单元格补空格，行尾去空白 / column-aligned text table。单元格 null-safe（`String(c ?? '')`）：账本行缺 ts 等字段时人读 trail 不得崩栈——崩了会丢 tampered 判决 */
export function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const row of rows) for (let i = 0; i < row.length; i += 1) widths[i] = Math.max(widths[i] ?? 0, String(row[i] ?? '').length);
  return rows.map((row) => row.map((c, i) => (i === row.length - 1 ? String(c ?? '') : String(c ?? '').padEnd(widths[i] as number))).join('  ').trimEnd()).join('\n');
}

/** 计数对象按值降序、键升序（稳定序，便于测试与 diff）/ sorted counter entries */
export const sortCounts = (m: Record<string, number>): Array<[string, number]> => Object.entries(m).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
