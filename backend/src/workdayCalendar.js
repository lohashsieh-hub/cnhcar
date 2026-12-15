function parseCsvRow(line) {
  const values = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      values.push(value);
      value = '';
    } else {
      value += character;
    }
  }
  values.push(value);
  return values;
}

export function getOfficialCalendarResource(dataset, year) {
  const rocYear = Number(year) - 1911;
  const resources = dataset?.result?.distribution || [];
  const resource = resources.filter((item) => item.resourceFormat === 'CSV'
    && item.resourceDownloadUrl
    && String(item.resourceDescription || '').startsWith(`${rocYear}年`)
    && !String(item.resourceDescription || '').includes('Google'))
    .at(-1);
  if (!resource) throw new Error(`人事總處尚未公布 ${rocYear} 年辦公日曆表。`);
  return resource;
}

export function parseOfficialCalendarCsv(csv, year) {
  const lines = String(csv || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error('人事總處辦公日曆表沒有可匯入的日期資料。');

  const entries = [];
  for (const line of lines.slice(1)) {
    const [rawDate, , holidayCode, ...noteParts] = parseCsvRow(line);
    const dateDigits = String(rawDate || '').replace(/\D/g, '');
    if (!/^\d{8}$/.test(dateDigits) || Number(dateDigits.slice(0, 4)) !== Number(year)) continue;
    if (!['0', '2'].includes(String(holidayCode || '').trim())) continue;
    entries.push({
      date: `${dateDigits.slice(0, 4)}-${dateDigits.slice(4, 6)}-${dateDigits.slice(6, 8)}`,
      isWorkday: String(holidayCode).trim() === '0',
      note: noteParts.join(',').trim(),
    });
  }

  const expectedDays = new Date(Number(year), 1, 29).getMonth() === 1 ? 366 : 365;
  if (entries.length !== expectedDays) {
    throw new Error(`人事總處 ${year} 年辦公日曆資料不完整（${entries.length}/${expectedDays} 天）。`);
  }
  return entries;
}
