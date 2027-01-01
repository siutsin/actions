const QUERY =
  'query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor}nodes{isResolved comments(first:1){nodes{author{__typename login} body path line createdAt originalCommit{oid}}}}}}}}';

// Every review thread of one PR. exec(file, args) returns stdout as text.
export function fetchThreads(exec, repository, number) {
  const [owner, name] = repository.split('/');
  const threads = [];
  let cursor = null;
  for (;;) {
    const args = [
      'api',
      'graphql',
      '-f',
      `query=${QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `name=${name}`,
      '-F',
      `number=${number}`,
    ];
    if (cursor) args.push('-f', `cursor=${cursor}`);
    const connection = JSON.parse(exec('gh', args)).data.repository.pullRequest.reviewThreads;
    threads.push(...connection.nodes);
    if (!connection.pageInfo.hasNextPage) return threads;
    cursor = connection.pageInfo.endCursor;
  }
}
