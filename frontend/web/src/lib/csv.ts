const cell = (v: string | number | null) => {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const text =
    typeof v === "number" ? String(v) : (v ?? "").replace(/^[=+\-@\t\r]/, "'$&");
  return `"${text.replaceAll('"', '""')}"`;
};

/** Saves the rows as a file a spreadsheet opens. */
export function downloadCsv(
  name: string,
  rows: (string | number | null)[][],
) {
  // The mark in front tells Excel that the text is UTF-8.
  const text =
    "\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
