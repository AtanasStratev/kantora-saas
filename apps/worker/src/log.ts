/** One JSON line per event: names, counts and ids, never personal or accounting data. */
export type Log = (
  level: 'info' | 'error',
  event: string,
  fields?: Record<string, string | number | boolean | null>,
) => void;

export const consoleLog: Log = (level, event, fields = {}) => {
  const line = JSON.stringify({ at: new Date().toISOString(), level, event, ...fields });
  (level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
};
