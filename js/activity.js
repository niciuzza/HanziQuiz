// Pure helpers for Daily Check-in Heatmap & Streak statistics (zero DOM/storage dependencies).

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDateKey(d = new Date()){
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseDateKey(key){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function addDays(d, delta){
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta);
}

// 5-level intensity scale (0 = empty, 1 = 1-4, 2 = 5-14, 3 = 15-29, 4 = 30+ reviews)
export function activityLevel(count){
  const n = Number(count) || 0;
  if (n <= 0) return 0;
  if (n < 5) return 1;
  if (n < 15) return 2;
  if (n < 30) return 3;
  return 4;
}

export function formatHumanDate(d){
  return `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

// Computes current streak, longest (best) streak, total check-in days, and today's count.
// Current streak counts consecutive active days ending today; if today has 0 activity so far,
// it checks starting from yesterday so an active streak doesn't appear broken before midnight.
export function computeCheckinStats(activityMap, now = new Date()){
  const activeDates = [];
  const activeSet = new Set();
  if (activityMap && typeof activityMap === 'object') {
    for (const [k, raw] of Object.entries(activityMap)) {
      const count = Number(raw) || 0;
      if (count > 0 && parseDateKey(k)) {
        activeSet.add(k);
        activeDates.push(k);
      }
    }
  }
  activeDates.sort();

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayKey = formatDateKey(today);
  const todayCount = (activityMap && Number(activityMap[todayKey])) || 0;

  let currentStreak = 0;
  let cursor = activeSet.has(todayKey) ? today : addDays(today, -1);
  while (activeSet.has(formatDateKey(cursor))) {
    currentStreak++;
    cursor = addDays(cursor, -1);
  }

  let bestStreak = 0;
  let run = 0;
  let prevDate = null;
  for (const k of activeDates) {
    const d = parseDateKey(k);
    if (!d) continue;
    if (prevDate && formatDateKey(addDays(prevDate, 1)) === k) {
      run++;
    } else {
      run = 1;
    }
    if (run > bestStreak) bestStreak = run;
    prevDate = d;
  }

  return {
    currentStreak,
    bestStreak,
    totalDays: activeSet.size,
    todayCount,
    checkedInToday: todayCount > 0,
  };
}

// Builds `weekCount` Sunday-to-Saturday columns ending with the week containing `now`.
// Days after `now` in the final week are marked `isFuture: true`.
export function buildHeatmapWeeks(activityMap, weekCount = 52, now = new Date()){
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayKey = formatDateKey(today);
  const endOfWeek = addDays(today, 6 - today.getDay()); // Saturday of current week
  const startSunday = addDays(endOfWeek, -(weekCount * 7 - 1));

  const weeks = [];
  let prevMonth = -1;
  for (let w = 0; w < weekCount; w++) {
    const weekStart = addDays(startSunday, w * 7);
    const days = [];
    let monthLabel = '';
    for (let dow = 0; dow < 7; dow++) {
      const d = addDays(weekStart, dow);
      const key = formatDateKey(d);
      const isFuture = d.getTime() > today.getTime();
      const count = !isFuture && activityMap ? (Number(activityMap[key]) || 0) : 0;
      if (!isFuture && d.getDate() === 1 && d.getMonth() !== prevMonth) {
        monthLabel = MONTH_SHORT[d.getMonth()];
        prevMonth = d.getMonth();
      } else if (w === 0 && dow === 0) {
        monthLabel = MONTH_SHORT[d.getMonth()];
        prevMonth = d.getMonth();
      }
      days.push({
        key,
        label: formatHumanDate(d),
        count,
        level: isFuture ? -1 : activityLevel(count),
        isToday: key === todayKey,
        isFuture,
      });
    }
    weeks.push({ monthLabel, days });
  }
  return weeks;
}
