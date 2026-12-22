const SHORT_MONTHS_RU = [
  'янв',
  'фев',
  'мар',
  'апр',
  'май',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Formats an upcoming release Unix timestamp in compact Russian Apple TV style:
 * "Сегодня, 15:30" / "Завтра, 12:25" / "19 дек, 18:00"
 */
export function formatUpcomingDate(unixSeconds: number): string {
  if (!unixSeconds || unixSeconds <= 0) return 'Скоро';

  const target = new Date(unixSeconds * 1000);
  const now = new Date();
  const dayDiff = Math.round((startOfDay(target) - startOfDay(now)) / 86_400_000);
  const time = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;

  if (dayDiff === 0) return `Сегодня, ${time}`;
  if (dayDiff === 1) return `Завтра, ${time}`;

  const month = SHORT_MONTHS_RU[target.getMonth()] ?? '';
  return `${target.getDate()} ${month}, ${time}`;
}

/**
 * Formats a recently added video Unix timestamp cleanly in Russian:
 * "Сегодня, 20:41" / "Вчера, 19:35" / "15 дек, 18:00"
 */
export function formatRecentDate(unixSeconds: number): string {
  if (!unixSeconds || unixSeconds <= 0) return '';

  const target = new Date(unixSeconds * 1000);
  const now = new Date();
  const dayDiff = Math.round((startOfDay(target) - startOfDay(now)) / 86_400_000);
  const time = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;

  if (dayDiff === 0) return `Сегодня, ${time}`;
  if (dayDiff === -1) return `Вчера, ${time}`;

  const month = SHORT_MONTHS_RU[target.getMonth()] ?? '';
  return `${target.getDate()} ${month}, ${time}`;
}

/**
 * Strips redundant "Озвучка " prefix from YummyAnime dub labels for compact shelf cards.
 */
export function formatDubLabel(dubTitle?: string | null): string {
  if (!dubTitle) return '';
  const trimmed = dubTitle.trim();
  if (trimmed.startsWith('Озвучка ')) {
    return trimmed.slice('Озвучка '.length).trim();
  }
  return trimmed;
}

/**
 * Formats an episode label cleanly: "12" -> "12 серия", "12-13" -> "12-13 серии",
 * or preserves already-formatted titles like "OVA" / "Фильм".
 */
export function formatEpisodeBadge(epTitle?: string | null): string {
  if (!epTitle) return 'Новая серия';
  const cleaned = epTitle.trim();
  if (/^\d+$/.test(cleaned)) return `${cleaned} серия`;
  if (/^\d+\s*[-–]\s*\d+$/.test(cleaned)) return `${cleaned} серии`;
  return cleaned;
}
