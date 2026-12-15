export function normalizeClockInput(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{2})(?::?)(\d{2})(?::\d{2})?$/);
  if (!match) return '';
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return '';
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function normalizeClockRangeInput(value) {
  const parts = String(value || '').trim().split(/\s*[-–]\s*/);
  if (parts.length !== 2) return '';
  const start = normalizeClockInput(parts[0]);
  const end = normalizeClockInput(parts[1]);
  return start && end ? `${start}–${end}` : '';
}
