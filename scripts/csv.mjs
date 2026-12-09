export function parseCsv(content) {
  const text = content.replace(/^\uFEFF/, '');
  const records = [];
  let field = '';
  let row = [];
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      records.push(row);
      row = [];
    } else if (ch === '\r') {
      if (text[index + 1] !== '\n') {
        row.push(field.trim());
        field = '';
        records.push(row);
        row = [];
      }
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    records.push(row);
  }

  const filtered = records.filter((entry) => entry.some((value) => value.length > 0));
  if (filtered.length === 0) return { header: [], rows: [] };
  const header = filtered[0];
  const rows = [];
  for (let index = 1; index < filtered.length; index += 1) {
    const parts = filtered[index];
    const record = {};
    for (let column = 0; column < header.length; column += 1) {
      record[header[column]] = parts[column] ?? '';
    }
    rows.push(record);
  }
  return { header, rows };
}
