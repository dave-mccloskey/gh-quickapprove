import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';

const {initialController, transitionController, trackPageHead, trackSignal} = runInNewContext(
  `${readFileSync('dist/extension/controller.js', 'utf8')}\n({initialController, transitionController, trackPageHead, trackSignal});`,
);
const context = {route: '/example/widget/pull/4573', pageUser: 'reviewer'};
const available = {kind: 'available', label: 'Quick approve', sha: 'a'.repeat(40)};
const approved = {...available, kind: 'approved', label: 'You approved this PR'};
const merged = {...available, kind: 'merged', label: 'This PR is merged'};
const step = (state, event) => transitionController(state, {now: 100, ...event});
function reading() {
  return step(initialController(), {type: 'observe', context, pageState: 'open'});
}
function ready() {
  const state = reading();
  return step(state, {type: 'complete', token: state.operation, view: available});
}

test('context replacement discards the accepted view and fences every old completion', () => {
  for (const state of [reading(), step(ready(), {type: 'approve'})]) {
    const next = step(state, {
      type: 'observe',
      context: {...context, route: '/example/widget/pull/23'},
      pageState: 'open',
    });
    assert.equal(next.phase, 'reading');
    assert.equal(next.view.kind, 'loading');
    assert.equal(step(next, {type: 'complete', token: state.operation, view: merged}), next);
    const inactive = step(next, {type: 'observe', context: null, pageState: ''});
    assert.equal(inactive.phase, 'inactive');
    assert.equal(step(inactive, {type: 'complete', token: next.operation, view: merged}), inactive);
  }
});

test('ordinary refreshes coalesce and forced refreshes replace the read token', () => {
  const state = reading();
  assert.equal(step(state, {type: 'refresh', op: 'state'}), state);
  const next = step(state, {type: 'refresh', op: 'state', force: true});
  assert.notEqual(next.operation.number, state.operation.number);
  assert.equal(step(next, {type: 'complete', token: state.operation, view: merged}), next);
  assert.equal(
    step(next, {type: 'complete', token: next.operation, view: available}).phase,
    'idle',
  );
});

test('approval supersedes a pending read and its late response cannot replace approval', () => {
  const read = step(ready(), {type: 'refresh', op: 'state'});
  const write = step(read, {type: 'approve'});
  assert.equal(write.phase, 'approving');
  assert.equal(write.sha, available.sha);
  assert.equal(step(write, {type: 'complete', token: read.operation, view: merged}), write);
  const done = step(write, {type: 'complete', token: write.operation, view: approved});
  assert.equal(done.view.kind, 'approved');
  assert.equal(step(done, {type: 'complete', token: read.operation, view: available}), done);
  assert.equal(step(write, {type: 'approve'}), write);
});

test('badge changes during approval schedule exactly one read when approval finishes', () => {
  const write = step(ready(), {type: 'approve'});
  assert.equal(step(write, {type: 'refresh', op: 'state', force: true}), write);
  const dirty = step(write, {type: 'observe', context, pageState: 'merged'});
  assert.equal(dirty.phase, 'approving');
  assert.equal(dirty.deferredRefresh, true);
  const next = step(dirty, {type: 'complete', token: write.operation, view: approved});
  assert.equal(next.phase, 'reading');
  assert.equal(next.view.kind, 'approved');
  assert.equal(step(next, {type: 'observe', context, pageState: 'merged'}), next);
  assert.equal(
    step(next, {type: 'complete', token: next.operation, view: merged}).view.kind,
    'merged',
  );
});

test('navigation and cached restoration invalidate active tokens even for the same PR', () => {
  for (const state of [reading(), step(ready(), {type: 'approve'})]) {
    const reset = step(state, {type: 'reset'});
    const next = step(reset, {type: 'observe', context, pageState: 'open'});
    assert.equal(next.phase, 'reading');
    assert.ok(next.epoch > state.epoch);
    assert.equal(step(next, {type: 'complete', token: state.operation, view: available}), next);
  }
});

test('account changes invalidate the view and only an available view with SHA permits approval', () => {
  const state = ready();
  const next = step(state, {
    type: 'observe',
    context: {...context, pageUser: 'other'},
    pageState: 'open',
  });
  assert.equal(next.view.kind, 'loading');
  assert.equal(step(next, {type: 'approve'}), next);
  const noSha = step(next, {
    type: 'complete',
    token: next.operation,
    view: {kind: 'available', label: 'Quick approve'},
  });
  assert.equal(step(noSha, {type: 'approve'}), noSha);
});

test('pending submission snapshots action and review ID while duplicate activation stays suppressed', () => {
  const read = reading();
  const current = step(read, {
    type: 'complete',
    token: read.operation,
    view: {...available, action: 'changes', reviewId: 'PRR_pending'},
  });
  const write = step(current, {type: 'approve'});
  assert.equal(write.phase, 'approving');
  assert.equal(write.action, 'changes');
  assert.equal(write.reviewId, 'PRR_pending');
  assert.equal(step(write, {type: 'approve'}), write);
});

test('page head revisions advance only for a new head, base or Files refresh prompt', () => {
  const route = context.route;
  const page = {base: 'main', commitCount: '1', commits: ['a'.repeat(40)], refreshVisible: false};
  const seeded = trackPageHead(undefined, route, {commits: [], refreshVisible: false});
  const loaded = trackPageHead(seeded, route, page);
  assert.equal(loaded.revision, 0, 'values seen for the first time only seed the tracker');
  const unchanged = [
    {...page, commits: []},
    {...page, base: undefined, commitCount: undefined},
    {...page, refreshVisible: false},
  ];
  for (const next of unchanged) assert.equal(trackPageHead(loaded, route, next).revision, 0);
  const changes = [
    {...page, commits: ['b'.repeat(40)]},
    {...page, commitCount: '2'},
    {...page, base: 'trunk'},
    {...page, refreshVisible: true},
  ];
  for (const next of changes) assert.equal(trackPageHead(loaded, route, next).revision, 1);

  const pushed = trackPageHead(loaded, route, {...page, commits: ['b'.repeat(40)]});
  const scrolledBack = trackPageHead(pushed, route, page);
  assert.equal(scrolledBack.revision, 1, 'a re-rendered commit was already seen');
  const prompted = trackPageHead(scrolledBack, route, {...page, refreshVisible: true});
  const dismissed = trackPageHead(prompted, route, page);
  assert.equal(dismissed.revision, 2, 'dismissing the Files refresh prompt is not a new head');
  assert.equal(trackPageHead(dismissed, '/example/widget/pull/23', page).revision, 0);
});

test('a head revision re-reads the state, or defers until approval completes', () => {
  const state = ready();
  const observe = (current, headRevision) =>
    step(current, {type: 'observe', context, pageState: 'open', headRevision});
  const seeded = observe(state, 0);
  const seededRead = step(seeded, {type: 'complete', token: seeded.operation, view: available});
  assert.equal(observe(seededRead, 0), seededRead);
  assert.equal(observe(seededRead, undefined), seededRead);
  const next = observe(seededRead, 1);
  assert.equal(next.phase, 'reading');
  assert.equal(next.headRevision, 1);

  const write = step(seededRead, {type: 'approve'});
  const deferred = observe(write, 1);
  assert.equal(deferred.phase, 'approving');
  assert.equal(deferred.deferredRefresh, true);
  const done = step(deferred, {type: 'complete', token: write.operation, view: available});
  assert.equal(done.phase, 'reading');
  assert.equal(done.headRevision, 1);
});

test('a signal seeds on first sight and counts only changes to a value already seen', () => {
  const route = '/example/widget/pull/4573';
  const rendering = trackSignal(undefined, route, undefined);
  const seeded = trackSignal(rendering, route, 'Submit reviewReview');
  assert.equal(seeded.revision, 0, 'the first rendered value seeds the tracker');
  assert.equal(trackSignal(seeded, route, 'Submit reviewReview').revision, 0);
  const counted = trackSignal(seeded, route, 'Submit reviewReview1 (1)');
  assert.equal(counted.revision, 1);
  const remounting = trackSignal(counted, route, undefined);
  assert.equal(remounting.revision, 1, 'a missing value keeps the last one');
  assert.equal(trackSignal(remounting, route, 'Submit reviewReview1 (1)').revision, 1);
  assert.equal(trackSignal(remounting, route, 'Submit reviewReview').revision, 2);
  assert.equal(trackSignal(counted, '/example/widget/pull/23', 'Submit review').revision, 0);
});

test('a review control revision re-reads the state, or defers until approval completes', () => {
  const state = ready();
  const observe = (current, reviewRevision) =>
    step(current, {type: 'observe', context, pageState: 'open', reviewRevision});
  const seeded = observe(state, 0);
  const seededRead = step(seeded, {type: 'complete', token: seeded.operation, view: available});
  assert.equal(observe(seededRead, 0), seededRead);
  assert.equal(observe(seededRead, undefined), seededRead);
  const next = observe(seededRead, 1);
  assert.equal(next.phase, 'reading');
  assert.equal(next.reviewRevision, 1);
  const deferred = observe(step(seededRead, {type: 'approve'}), 1);
  assert.equal(deferred.phase, 'approving');
  assert.equal(deferred.deferredRefresh, true);
});
