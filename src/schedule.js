// Picks posting times in your own time zone.

export function localParts(date, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export function zonedToUtc(day, time, timeZone) {
  const wanted = Date.parse(`${day}T${time}:00Z`);
  let guess = wanted;
  // Two passes settle the offset, including across daylight-saving changes.
  for (let i = 0; i < 2; i++) {
    const got = localParts(new Date(guess), timeZone);
    guess += wanted - Date.parse(`${got.day}T${got.time}:00Z`);
  }
  return new Date(guess);
}

// Next `count` free slots, at least 10 minutes from now, skipping times already taken.
export function nextSlots({ count, slots, timezone, taken = [], now = new Date() }) {
  const busy = new Set(taken.map((t) => Date.parse(t)));
  const times = [...new Set(slots)].sort();
  const out = [];
  const today = localParts(now, timezone).day;
  for (let d = 0; out.length < count && d < 60; d++) {
    const day = new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400e3).toISOString().slice(0, 10);
    for (const time of times) {
      const at = zonedToUtc(day, time, timezone);
      if (at.getTime() < now.getTime() + 10 * 60_000 || busy.has(at.getTime())) continue;
      out.push(at.toISOString());
      if (out.length === count) break;
    }
  }
  return out;
}
