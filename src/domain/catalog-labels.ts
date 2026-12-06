export function catalogPackLabels(ids: readonly string[]): Map<string, string> {
  const unique = [...new Set(ids)].sort();
  const labels = new Map<string, string>();
  for (const id of unique) {
    let length = Math.min(8, id.length);
    while (length < Math.min(12, id.length) && unique.some(other => other !== id && other.startsWith(id.slice(0, length)))) length++;
    let label = id.slice(0, length);
    if (unique.some(other => other !== id && other.startsWith(label))) {
      label += `…${id.slice(-8)}`;
      const matches = unique.filter(other => other.startsWith(id.slice(0, length)) && other.slice(-8) === id.slice(-8));
      if (matches.length > 1) label += `-${matches.indexOf(id) + 1}`;
    } else if (length < id.length) {
      label += '…';
    }
    labels.set(id, label);
  }
  return labels;
}
