import type ExcelJS from "exceljs";
import type { FieldDef, FormConfig } from "./engine";

export interface ImportedEntry {
  entry_date: string;
  section_key: string | null;
  check_key: string | null;
  staff_name: string | null;
  header_values: Record<string, string>;
  field_values: Record<string, unknown>;
}

const pad = (n: number) => String(n).padStart(2, "0");
const isoDate = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? `${y}-${pad(m)}-${pad(d)}`
    : null;
};

function cellText(cell: ExcelJS.Cell): string {
  return cell.isMerged && cell.master.address !== cell.address ? "" : cell.text.trim();
}

function entryDate(cell: ExcelJS.Cell): string | null {
  const value = cell.value as any;
  if (value instanceof Date) return isoDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  if (typeof value === "number" && value > 1) {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
    return isoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
  }
  const text = cellText(cell);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  if (local) return isoDate(Number(local[3]), Number(local[2]), Number(local[1]));
  return null;
}

function numeric(text: string): number | null {
  const cleaned = text.trim().replace(/°\s*C?$/i, "").trim();
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function optionValue(field: FieldDef, text: string): string | null {
  if (field.type !== "dropdown") return null;
  return field.options?.find((option) => option.trim().toLowerCase() === text.trim().toLowerCase()) ?? null;
}

/**
 * Reads a configured daily grid straight from its mapped Excel columns.
 * Returns null when the form has no usable mapping, so the caller can use AI.
 * Every date row is scanned, including repeated monthly blocks in one sheet.
 */
export function extractDailyGridEntries(ws: ExcelJS.Worksheet, cfg: FormConfig): ImportedEntry[] | null {
  if (cfg.form_type !== "daily_grid") return null;
  const columns = cfg.excel?.columns || {};
  const dateField = cfg.fields.find((field) => field.type === "date" || field.autofill === "date");
  const dateColumn = columns.date || (dateField ? columns[dateField.key] : "");
  const hasMappedReadings = cfg.sections.some((section) => cfg.checks.some((check) =>
    cfg.fields.some((field) => columns[`${section.key}|${check.key}|${field.key}`])));
  if (!dateColumn || !hasMappedReadings) return null;

  const entries: ImportedEntry[] = [];
  for (let row = 1; row <= ws.rowCount; row++) {
    const date = entryDate(ws.getCell(`${dateColumn}${row}`));
    if (!date) continue;

    const shared: Record<string, unknown> = {};
    for (const field of cfg.fields) {
      const column = columns[`*|*|${field.key}`] || columns[field.key];
      if (!column || column === dateColumn) continue;
      const text = cellText(ws.getCell(`${column}${row}`));
      if (!text) continue;
      if (field.type === "temperature" || field.type === "number") {
        const value = numeric(text);
        if (value !== null) shared[field.key] = value;
      } else if (field.type === "dropdown") {
        const value = optionValue(field, text);
        if (value !== null || !field.options?.length) shared[field.key] = value ?? text;
      } else if (field.type !== "photo") {
        shared[field.key] = text;
      }
    }

    const rowEntries: ImportedEntry[] = [];
    let closure: ImportedEntry | null = null;
    for (const section of cfg.sections) {
      for (const check of cfg.checks) {
        const values: Record<string, unknown> = { ...shared };
        let hasReading = false;
        let isClosure = false;
        for (const field of cfg.fields) {
          const column = columns[`${section.key}|${check.key}|${field.key}`];
          if (!column) continue;
          const text = cellText(ws.getCell(`${column}${row}`));
          if (!text) continue;
          hasReading = true;
          if (field.type === "temperature" || field.type === "number") {
            const value = numeric(text);
            if (value !== null) values[field.key] = value;
            else {
              const status = cfg.fields.find((candidate) => optionValue(candidate, text) !== null);
              const statusValue = status ? optionValue(status, text) : null;
              if (status && statusValue !== null) {
                values[status.key] = statusValue;
                isClosure = true;
              }
            }
          } else if (field.type !== "photo") values[field.key] = text;
        }
        if (!hasReading) continue;
        const signature = cfg.corrective?.field ? values[cfg.corrective.field] : undefined;
        const entry: ImportedEntry = {
          entry_date: date,
          section_key: section.key,
          check_key: check.key,
          staff_name: signature == null ? null : String(signature),
          header_values: Object.fromEntries(cfg.headers.filter((header) => header.type === "month").map((header) => [header.key, date.slice(0, 7)])),
          field_values: values,
        };
        if (isClosure && !closure) closure = entry;
        else rowEntries.push(entry);
      }
    }
    // A closure is one daily record, not a duplicate for every fridge and check.
    if (closure && !rowEntries.length) entries.push(closure);
    else entries.push(...rowEntries, ...(closure ? [closure] : []));
  }
  return entries;
}
