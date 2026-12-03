export function searchParamKeys(params: URLSearchParams): string[] {
  const keys: string[] = [];
  params.forEach((_value, key) => keys.push(key));
  return keys;
}
