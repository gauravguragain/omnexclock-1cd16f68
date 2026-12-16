import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import type { FormConfig } from "./engine";
import { extractDailyGridEntries } from "./importEntries";

const config: FormConfig = {
  name: "Temperature log",
  title: "Temperature log",
  form_type: "daily_grid",
  period: "monthly",
  headers: [{ key: "month", label: "Month", type: "month" }],
  sections: [{ key: "fridge", label: "Fridge", max: 5 }, { key: "freezer", label: "Freezer", max: -15 }],
  checks: [{ key: "am", label: "AM" }],
  fields: [
    { key: "temperature", label: "Temperature", type: "temperature" },
    { key: "signature", label: "Signature", type: "signature" },
    { key: "kitchen_status", label: "Kitchen status", type: "dropdown", options: ["kitchen close"] },
  ],
  corrective: { field: "signature", triggers: [] },
  excel: {
    startRow: 2,
    columns: {
      date: "A",
      "fridge|am|temperature": "B",
      "freezer|am|temperature": "C",
      signature: "D",
      kitchen_status: "B",
    },
  },
};

describe("mapped daily-grid Excel imports", () => {
  it("reads repeated month blocks and keeps exact temperatures and signatures", () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Temperatures");
    ws.addRow(["Date", "Fridge", "Freezer", "Signature"]);
    ws.addRow(["2026-01-01", 3.4, -19, "Staff member 1"]);
    ws.addRow([]);
    ws.addRow(["February 2026"]);
    ws.addRow(["Date", "Fridge", "Freezer", "Signature"]);
    ws.addRow(["2026-02-01", "2.5°C", "-18", "Staff member 2"]);

    const rows = extractDailyGridEntries(ws, config);
    expect(rows).toHaveLength(4);
    expect(rows?.map((row) => [row.entry_date, row.section_key, row.field_values.temperature, row.staff_name])).toEqual([
      ["2026-01-01", "fridge", 3.4, "Staff member 1"],
      ["2026-01-01", "freezer", -19, "Staff member 1"],
      ["2026-02-01", "fridge", 2.5, "Staff member 2"],
      ["2026-02-01", "freezer", -18, "Staff member 2"],
    ]);
    expect(rows?.[2].header_values).toEqual({ month: "2026-02" });
  });

  it("imports a kitchen-closed day once instead of duplicating it across sections", () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Temperatures");
    ws.addRow(["Date", "Fridge", "Freezer", "Signature"]);
    ws.addRow(["2026-01-05", "Kitchen Close", "", "x"]);
    ws.mergeCells("B2:C2");

    const rows = extractDailyGridEntries(ws, config);
    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({
      entry_date: "2026-01-05",
      section_key: "fridge",
      check_key: "am",
      field_values: { kitchen_status: "kitchen close", signature: "x" },
    });
    expect(rows?.[0].field_values.temperature).toBeUndefined();
  });

  it("leaves unmapped forms to the AI fallback", () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Temperatures");
    expect(extractDailyGridEntries(ws, { ...config, excel: undefined })).toBeNull();
  });
});
