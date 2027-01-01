import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchThreads } from './threads.js';

test('fetchThreads follows the cursor and returns the nodes unchanged', () => {
  const nodes = [{ isResolved: false }, { isResolved: true }];
  const calls = [];
  const exec = (file, args) => {
    calls.push({ file, args });
    const last = calls.length === 2;
    const reviewThreads = {
      pageInfo: { hasNextPage: !last, endCursor: 'next' },
      nodes: [nodes[calls.length - 1]],
    };
    return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads } } } });
  };
  assert.deepEqual(fetchThreads(exec, 'me/repo', '7'), nodes);
  assert.deepEqual(calls[0].args.slice(0, 2), ['api', 'graphql']);
  assert.match(calls[0].args[3], /^query=query\(.*reviewThreads\(first:100,after:\$cursor\)/);
  assert.deepEqual(calls[0].args.slice(4), ['-F', 'owner=me', '-F', 'name=repo', '-F', 'number=7']);
  assert.deepEqual(calls[1].args.slice(-2), ['-f', 'cursor=next']);
});
