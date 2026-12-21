export function trim(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// Credit and campaign text go in `tail`, which is never shortened.
export function fullCaption(clip, max = 2200) {
  const room = max - (clip.tail ? clip.tail.length + 2 : 0);
  const head = trim(clip.caption ? `${clip.title}\n\n${clip.caption}` : clip.title, room);
  return [head, clip.tail].filter(Boolean).join('\n\n');
}

export function makeTail({ required = '', disclose = false, credit = '' }) {
  const ad = disclose && !/#(ad|sponsored)\b/i.test(required) ? '#ad' : '';
  return [[required, ad].filter(Boolean).join(' '), credit].filter(Boolean).join('\n');
}
