export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cells: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(field.trim());
      field = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      cells.push(field.trim());
      if (cells.some(Boolean)) rows.push(cells);
      cells = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field || cells.length) {
    cells.push(field.trim());
    rows.push(cells);
  }
  return rows;
}
