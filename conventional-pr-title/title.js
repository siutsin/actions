export function isConventional(title, types) {
  if (!/^[a-z]+(,[a-z]+)*$/.test(types)) throw new Error('types must be a comma-separated list such as feat,fix');
  return new RegExp(`^(${types.replaceAll(',', '|')})(\\([^()]*[^()\\s][^()]*\\))?!?: \\S`).test(title);
}
