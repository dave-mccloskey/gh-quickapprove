import {createReadQueue} from './read-queue.js';
import {timing} from './timing.js';
import type {PullRequest, GitHubApi, GitHubUser, PrTarget, Review} from './model.js';
import {diagnosticErrorFields, emitDiagnostic} from './diagnostics.js';
import type {DiagnosticTrace} from './diagnostics.js';

/** Creates a GitHub client that requests only approval metadata. */
export function createApi(
  fetcher: typeof fetch = (...args) => fetch(...args),
  trace?: DiagnosticTrace,
): GitHubApi {
  const acquire = createReadQueue();
  let limitedUntil = 0;

  function checkLimit() {
    if (Date.now() < limitedUntil) throw new GitHubError(429, true);
  }

  function observeLimit(response: Response, limited = false) {
    const retry = numericHeader(response, 'retry-after');
    const exhausted = numericHeader(response, 'x-ratelimit-remaining') === 0;
    if (!limited && response.status !== 429 && !exhausted && retry === undefined) return;
    const reset = exhausted ? numericHeader(response, 'x-ratelimit-reset') : undefined;
    limitedUntil = Math.max(
      limitedUntil,
      (reset ?? 0) * 1000,
      Date.now() + (retry ?? (reset === undefined ? 60 : 0)) * 1000,
    );
  }

  async function request<T>(
    query: string,
    variables: object,
    token: string,
    endpoint: string,
    traceId?: string,
    page?: number,
  ): Promise<T> {
    checkLimit();
    const mutation = endpoint === 'approve' || endpoint === 'submitReview';
    const metadataRead = endpoint === 'pull' || endpoint === 'snapshot';
    if (!metadataRead) return run(0, AbortSignal.timeout(timing.apiRequestMs));
    return hedgeReads(run, (durationMs) => {
      emitDiagnostic(trace, 'api.timer', {
        endpoint,
        traceId,
        timerSource: 'deadline',
        delayMs: timing.apiRequestMs,
        durationMs,
      });
    });

    async function run(attempt: number, signal: AbortSignal, hedge?: () => void): Promise<T> {
      const queued = performance.now();
      // Mutations bypass the queue. Each concurrent read owns a separate ticket.
      const release = mutation ? undefined : await acquire(signal);
      try {
        signal.throwIfAborted();
        checkLimit();
        return await send(attempt, performance.now() - queued, signal, hedge);
      } finally {
        release?.();
      }
    }

    async function send(
      attempt: number,
      waitMs: number,
      signal: AbortSignal,
      hedge?: () => void,
    ): Promise<T> {
      let stopTimer: (() => void) | undefined;
      const spanId = crypto.randomUUID();
      const start = performance.now();
      emitDiagnostic(trace, 'api.begin', {
        spanId,
        traceId,
        endpoint,
        page,
        waitMs,
        count: attempt + 1,
      });
      try {
        const response = await fetcher('https://api.github.com/graphql', {
          method: 'POST',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({query, variables, operationName: operationNames[endpoint]}),
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          signal,
        });
        observeLimit(response);
        emitDiagnostic(trace, 'api.headers', {
          spanId,
          traceId,
          endpoint,
          status: response.status,
          durationMs: performance.now() - start,
          rateRemaining: numericHeader(response, 'x-ratelimit-remaining'),
          retryAfterSeconds: numericHeader(response, 'retry-after'),
        });
        if (!response.ok) {
          throw new GitHubError(
            response.status,
            response.status === 429 ||
              response.headers.get('x-ratelimit-remaining') === '0' ||
              response.headers.has('retry-after'),
          );
        }
        if (hedge) {
          const delay = Math.ceil(
            (timing.readBodyRetryMs + timing.readBackoffMs * (1 + Math.random() / 4)) *
              2 ** attempt,
          );
          stopTimer = scheduleHedge(delay, signal, hedge, trace, {spanId, traceId, endpoint});
        }
        const result: GraphResponse<T> = metadataRead
          ? await readJson(response, signal)
          : await response.json();
        // A mutation can succeed partially; its errors cannot establish a definite rejection.
        if (result.errors?.length) {
          const types = result.errors.map((error) => error.type);
          if (types.includes('RATE_LIMITED')) observeLimit(response, true);
          const status = mutation ? undefined : graphErrorStatus(types);
          throw new GitHubError(status, types.includes('RATE_LIMITED'));
        }
        if (!result.data) throw new Error('Missing GitHub data');
        emitDiagnostic(trace, 'api.end', {
          spanId,
          traceId,
          endpoint,
          outcome: 'ok',
          durationMs: performance.now() - start,
        });
        return result.data;
      } catch (error) {
        emitDiagnostic(trace, 'api.end', {
          spanId,
          traceId,
          endpoint,
          outcome: signal.aborted && signal.reason.name === 'AbortError' ? 'superseded' : 'error',
          durationMs: performance.now() - start,
          ...diagnosticErrorFields(error),
        });
        if (stopTimer && signal.aborted && error === signal.reason) throw new StalledBody();
        throw error;
      } finally {
        stopTimer?.();
      }
    }
  }
  return {
    stack: async (target, token, traceId) => {
      checkLimit();
      const deadline = AbortSignal.timeout(timing.apiRequestMs);
      const queued = performance.now();
      const release = await acquire(deadline, 'stack');
      const endpoint = 'stack';
      const spanId = crypto.randomUUID();
      const fields = {endpoint, spanId, traceId};
      emitDiagnostic(trace, 'api.begin', {...fields, waitMs: performance.now() - queued});
      try {
        deadline.throwIfAborted();
        checkLimit();
        const path = `repos/${target.owner}/${target.repo}/stacks?pull_request=${target.number}`;
        const response = await fetcher(`https://api.github.com/${path}`, {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2026-03-10',
          },
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          signal: deadline,
        });
        observeLimit(response);
        emitDiagnostic(trace, 'api.headers', {...fields, status: response.status});
        if (!response.ok) throw new GitHubError(response.status, response.status === 429);
        const stacks = await response.json();
        if (!Array.isArray(stacks) || stacks.length > 1) throw new Error('Invalid stack response');
        let neighbors = null;
        if (stacks.length) {
          const pulls: {number: number; merged_at: string | null}[] = stacks[0].pull_requests;
          if (
            !Array.isArray(pulls) ||
            !pulls.every(
              (pr) =>
                pr &&
                Number.isSafeInteger(pr.number) &&
                pr.number > 0 &&
                (pr.merged_at === null || typeof pr.merged_at === 'string'),
            )
          )
            throw new Error('Invalid stack entries');
          const index = pulls.findIndex((pr) => pr.number === target.number);
          if (index < 0) throw new Error('Missing stack entry');
          const neighbor = (i: number) =>
            pulls[i] ? {number: pulls[i].number, merged: pulls[i].merged_at !== null} : null;
          neighbors = {up: neighbor(index + 1), down: neighbor(index - 1)};
        }
        emitDiagnostic(trace, 'api.end', {...fields, outcome: 'ok'});
        return neighbors;
      } catch (error) {
        emitDiagnostic(trace, 'api.end', {
          ...fields,
          outcome: 'error',
          ...diagnosticErrorFields(error),
        });
        throw error;
      } finally {
        release();
      }
    },
    submitReview: async (reviewId, action, token, traceId) => {
      const events = {changes: 'REQUEST_CHANGES', comment: 'COMMENT', approve: 'APPROVE'};
      if (!reviewId || !Object.hasOwn(events, action)) throw new Error('Invalid review submission');
      const data = await request<SubmissionData>(
        submitReviewMutation,
        {reviewId, event: events[action]},
        token,
        'submitReview',
        traceId,
      );
      const review = data.submitPullRequestReview?.pullRequestReview;
      if (!review || typeof review.state !== 'string') throw new Error('Invalid GitHub review');
      return {id: databaseId(review.fullDatabaseId), state: review.state};
    },
    user: async (token, traceId) => {
      const data = await request<{viewer: GraphUser | null}>(userQuery, {}, token, 'user', traceId);
      if (!data.viewer?.login) throw new Error('Invalid GitHub identity');
      return {id: databaseId(data.viewer.databaseId), login: data.viewer.login};
    },
    pull: async (target, token, traceId) => {
      const data = await request<PullData>(
        pullQuery,
        targetVariables(target),
        token,
        'pull',
        traceId,
      );
      return pullMetadata(data.repository?.pullRequest);
    },
    snapshot: async (target, token, author, traceId) => {
      if (!author) throw new Error('Missing GitHub review author');
      let first: PullRequest | undefined;
      const reviews: Review[] = [];
      const cursors = new Set<string>();
      let cursor: string | null = null;
      for (let page = 1; page <= 1000; page++) {
        const data: SnapshotData = await request<SnapshotData>(
          snapshotQuery,
          {...targetVariables(target), author, cursor},
          token,
          'snapshot',
          traceId,
          page,
        );
        const pr = pullMetadata(data.repository?.pullRequest);
        first ??= pr;
        if (first.id !== pr.id || first.head.sha !== pr.head.sha)
          throw new Error('Pull request changed during review pagination');
        const connection = data.repository?.pullRequest?.reviews;
        if (!connection) throw new GitHubError(404, false);
        if (
          !Array.isArray(connection.nodes) ||
          typeof connection.pageInfo?.hasNextPage !== 'boolean'
        )
          throw new Error('Invalid GitHub review list');
        reviews.push(...connection.nodes.map((review) => reviewMetadata(review)));
        if (!connection.pageInfo.hasNextPage) return {pr, reviews};
        const next = connection.pageInfo.endCursor;
        if (typeof next !== 'string' || !next || cursors.has(next))
          throw new Error('Invalid GitHub review cursor');
        cursors.add(next);
        cursor = next;
      }
      throw new Error('Review pagination exceeded limit');
    },
    approve: async (pullRequestId, commitOid, token, traceId) => {
      if (!pullRequestId) throw new Error('Missing GitHub pull request ID');
      const data = await request<ApprovalData>(
        approveMutation,
        {pullRequestId, commitOid},
        token,
        'approve',
        traceId,
      );
      const review = data.addPullRequestReview?.pullRequestReview;
      if (!review || typeof review.state !== 'string') throw new Error('Invalid GitHub review');
      return {id: databaseId(review.fullDatabaseId), state: review.state};
    },
  };
}

// Only pull and review queries may overlap. Keep earlier reads eligible until
// a successful response arrives, even when a newer attempt fails.
async function hedgeReads<T>(
  run: (attempt: number, signal: AbortSignal, hedge?: () => void) => Promise<T>,
  onDeadline: (durationMs: number) => void,
): Promise<T> {
  let attempts = 0;
  const limit = 3;
  for (let round = 0; ; round++) {
    const start = performance.now();
    const deadline = AbortSignal.timeout(timing.apiRequestMs);
    const pending = new Set<AbortController>();
    function expire() {
      onDeadline(performance.now() - start);
      for (const controller of pending) controller.abort(deadline.reason);
    }
    deadline.addEventListener('abort', expire, {once: true});
    let stalled = false;
    try {
      return await new Promise<T>((resolve, reject) => {
        function launch() {
          if (deadline.aborted || attempts >= limit) return;
          const controller = new AbortController();
          pending.add(controller);
          const attempt = attempts++;
          run(attempt, controller.signal, attempts < limit ? launch : undefined).then(
            (value) => {
              pending.delete(controller);
              resolve(value);
            },
            (error) => {
              pending.delete(controller);
              if (error instanceof StalledBody) stalled = true;
              if (!pending.size) reject(error);
            },
          );
        }
        launch();
      });
    } catch (error) {
      // Delayed worker timers can exhaust the budget before a hedge starts.
      if (!deadline.aborted || !stalled || round || attempts >= limit)
        throw deadline.aborted ? deadline.reason : error;
    } finally {
      deadline.removeEventListener('abort', expire);
      for (const controller of pending) controller.abort();
    }
  }
}

class StalledBody extends Error {}

function scheduleHedge(
  delay: number,
  signal: AbortSignal,
  launch: () => void,
  trace: DiagnosticTrace | undefined,
  fields: Record<string, unknown>,
) {
  const start = performance.now();
  const timer = AbortSignal.timeout(delay);
  function record(source: string) {
    emitDiagnostic(trace, 'api.timer', {
      ...fields,
      timerSource: source,
      delayMs: delay,
      durationMs: performance.now() - start,
    });
  }
  // Compare ordinary worker scheduling with AbortSignal delivery on slow reads.
  const probe = trace && setTimeout(() => record('worker'), delay);
  function fire() {
    if (signal.aborted) return;
    record('hedge');
    launch();
  }
  timer.addEventListener('abort', fire, {once: true});
  return () => {
    clearTimeout(probe);
    timer.removeEventListener('abort', fire);
  };
}

function readJson<T>(response: Response, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, {once: true});
    void response
      .json()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', cancel));
  });
}

function numericHeader(response: Response, name: string) {
  const value = response.headers.get(name);
  return value !== null && /^\d+$/.test(value) ? Number(value) : undefined;
}

function graphErrorStatus(types: Array<string | undefined>) {
  if (types.includes('RATE_LIMITED')) return 429;
  if (types.includes('FORBIDDEN')) return 403;
  if (types.includes('NOT_FOUND')) return 404;
  return undefined;
}

function databaseId(value: number | string | null | undefined) {
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    throw new Error('Invalid GitHub database ID');
  return id;
}

function targetVariables(target: PrTarget) {
  return {owner: target.owner, name: target.repo, number: target.number};
}

function authorIdentity(author: {databaseId?: number | null} | null): GitHubUser {
  // Deleted accounts and non-user actors cannot match the authenticated human viewer.
  return {id: author?.databaseId == null ? 0 : databaseId(author.databaseId), login: ''};
}

function pullMetadata(pr: GraphPull | null | undefined): PullRequest {
  if (!pr) throw new GitHubError(404, false);
  if (
    !pr.id ||
    !['OPEN', 'CLOSED', 'MERGED'].includes(pr.state) ||
    typeof pr.merged !== 'boolean' ||
    !/^[a-f\d]{40,64}$/i.test(pr.headRefOid)
  )
    throw new Error('Invalid GitHub pull request');
  return {
    id: databaseId(pr.fullDatabaseId),
    nodeId: pr.id,
    state: pr.state.toLowerCase(),
    merged: pr.merged,
    user: authorIdentity(pr.author),
    head: {sha: pr.headRefOid},
  };
}

function reviewMetadata(review: GraphReview | null | undefined): Review {
  if (!review || typeof review.state !== 'string') throw new Error('Invalid GitHub review');
  return {
    id: databaseId(review.fullDatabaseId),
    ...(typeof review.id === 'string' && review.id ? {nodeId: review.id} : {}),
    state: review.state,
    user: authorIdentity(review.author),
  };
}

class GitHubError extends Error {
  constructor(
    readonly status: number | undefined,
    readonly rateLimited: boolean,
  ) {
    super('GitHub request failed');
  }
}

interface GraphResponse<T> {
  data?: T | null;
  errors?: Array<{type?: string}>;
}

interface GraphUser {
  databaseId: number | null;
  login: string;
}

interface GraphPull {
  id: string;
  fullDatabaseId: string | null;
  state: string;
  merged: boolean;
  author: {databaseId?: number | null} | null;
  headRefOid: string;
}

interface PullData {
  repository: {pullRequest: GraphPull | null} | null;
}

interface GraphReview {
  id?: string;
  fullDatabaseId: string | null;
  state: string;
  author: {databaseId?: number | null} | null;
}

interface SnapshotData {
  repository: {
    pullRequest:
      | (GraphPull & {
          reviews: {
            nodes: Array<GraphReview | null>;
            pageInfo: {hasNextPage: boolean; endCursor: string | null};
          };
        })
      | null;
  } | null;
}

interface ApprovalData {
  addPullRequestReview: {
    pullRequestReview: {fullDatabaseId: string | null; state: string} | null;
  } | null;
}

interface SubmissionData {
  submitPullRequestReview: ApprovalData['addPullRequestReview'];
}

const operationNames: Record<string, string> = {
  user: 'QuickApproveUser',
  pull: 'QuickApprovePull',
  snapshot: 'QuickApproveSnapshot',
  approve: 'QuickApproveApprove',
  submitReview: 'QuickApproveSubmitReview',
};

const userQuery = `query QuickApproveUser {
  viewer { databaseId login }
}`;

const pullFields = `      id fullDatabaseId state merged headRefOid
      author { ... on User { databaseId } }`;

const pullQuery = `query QuickApprovePull($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
${pullFields}
    }
  }
}`;

const snapshotQuery = `query QuickApproveSnapshot($owner: String!, $name: String!, $number: Int!, $author: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
${pullFields}
      reviews(first: 100, after: $cursor, author: $author) {
        nodes {
          id fullDatabaseId state
          author { ... on User { databaseId } }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

const approveMutation = `mutation QuickApproveApprove($pullRequestId: ID!, $commitOid: GitObjectID!) {
  addPullRequestReview(input: {pullRequestId: $pullRequestId, commitOID: $commitOid, event: APPROVE}) {
    pullRequestReview { fullDatabaseId state }
  }
}`;

const submitReviewMutation = `mutation QuickApproveSubmitReview($reviewId: ID!, $event: PullRequestReviewEvent!) {
  submitPullRequestReview(input: {pullRequestReviewId: $reviewId, event: $event}) {
    pullRequestReview { fullDatabaseId state }
  }
}`;
