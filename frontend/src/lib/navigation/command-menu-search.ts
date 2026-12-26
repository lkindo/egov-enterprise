import vocabulary from './menu-vocabulary.ko.json';

// 별칭은 검색할 때만 쓴다. 목적지와 권한은 빠른 이동에 이미 전달된 항목에서만 가져온다.
const aliases = new Map(Object.entries(vocabulary.aliases));

const normalize = (value: string) => value.toLowerCase().replace(/[\s·]+/g, '');

interface SearchItem {
  name: string;
  displayName?: string;
  section?: string;
}

export function searchCommands<T extends SearchItem>(
  items: readonly T[], search: string, categoryLabel: (item: T) => string,
): T[] {
  const query = normalize(search);
  if (!query) return [];

  function rank(item: T): number {
    const label = normalize(item.displayName ?? item.name);
    if (label === query) return 0;
    const terms = item.displayName ? aliases.get(item.displayName)?.map(normalize) : undefined;
    if (terms?.includes(query)) return 1;
    if (label.includes(query)) return 2;
    if (terms?.some(term => term.includes(query))) return 3;
    if (item.section && normalize(item.section) === query) return 4;
    if (normalize(item.name).includes(query) || normalize(categoryLabel(item)).includes(query)) return 5;
    return Infinity;
  }

  return items.map(item => ({ item, rank: rank(item) }))
    .filter(entry => Number.isFinite(entry.rank))
    .sort((a, b) => a.rank - b.rank)
    .map(entry => entry.item);
}
