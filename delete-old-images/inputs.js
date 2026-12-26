import assert from 'node:assert/strict';

// Validates all inputs. An invalid value throws, so the run stops before the first request.
export function parseInputs(env) {
  const read = (name) => env[`INPUT_${name.toUpperCase()}`] ?? '';
  const choice = (name, ...values) => {
    assert(values.includes(read(name)), `${name} must be ${values.join(' or ')}.`);
    return read(name);
  };
  const flag = (name) => choice(name, 'true', 'false') === 'true';
  const number = (name) => {
    assert.match(read(name), /^[1-9]\d{0,5}$/, `${name} must be a whole number from 1 to 999999.`);
    return Number(read(name));
  };
  const list = (name, item) => {
    const items = read(name).split(',');
    for (const value of items) assert.match(value, item, `${name} has an invalid item.`);
    assert.equal(new Set(items).size, items.length, `${name} has a duplicate item.`);
    return items;
  };
  return {
    packages: list('packages', /^[a-z0-9]+(?:(?:[./]|__?|-+)[a-z0-9]+)*$/),
    remove: flag('delete'),
    olderThanDays: number('older_than_days'),
    keepTagged: read('keep_tagged') === '' ? undefined : number('keep_tagged'),
    keepTaggedFrom: choice('keep_tagged_from', 'all', 'old'),
    keepTags: (read('keep_tags') === 'none' ? [] : list('keep_tags', /^[\w.*-]+$/)).map(
      (tag) => new RegExp(`^${tag.replaceAll('.', '\\.').replaceAll('*', '.*')}$`),
    ),
    deleteUntagged: flag('delete_untagged'),
    deleteOrphaned: flag('delete_orphaned'),
    missingParts: choice('missing_parts', 'stop', 'ignore', 'delete'),
    maxDeletions: read('max_deletions') === 'none' ? Number.POSITIVE_INFINITY : number('max_deletions'),
  };
}
