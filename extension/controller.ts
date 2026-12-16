interface ControllerView {
  shortcutEnabled?: boolean;
  kind: string;
  label: string;
  sha?: string;
  action?: 'lock' | 'changes' | 'comment' | 'approve';
  reviewId?: string;
}

interface ControllerContext {
  route: string;
  pageUser: string;
}

interface ControllerToken {
  epoch: number;
  number: number;
  started: number;
}

type ControllerRead = 'state' | 'recheck' | 'resetAttempt';
interface ControllerBase {
  epoch: number;
  sequence: number;
  pageState: string;
  reviewRevision?: number;
  headRevision?: number;
  view: ControllerView;
}

type ControllerState = ControllerBase &
  (
    | {phase: 'inactive'; context: null}
    | {phase: 'idle'; context: ControllerContext}
    | {
        phase: 'reading';
        context: ControllerContext;
        operation: ControllerToken;
        op: ControllerRead;
      }
    | {
        phase: 'approving';
        context: ControllerContext;
        operation: ControllerToken;
        sha: string;
        action?: 'changes' | 'comment' | 'approve';
        reviewId?: string;
        deferredRefresh: boolean;
      }
  );

type ControllerEvent = {now: number} & (
  | {
      type: 'observe';
      context: ControllerContext | null;
      pageState: string;
      reviewRevision?: number;
      headRevision?: number;
    }
  | {type: 'reset'}
  | {type: 'refresh'; op: ControllerRead; force?: boolean}
  | {type: 'approve'}
  | {type: 'complete'; token: ControllerToken; view: ControllerView}
);

/** What GitHub's live-updating PR page shows about the head and base, when present. */
interface PageHead {
  base?: string;
  commitCount?: string;
  commits: string[];
  refreshVisible: boolean;
}

interface HeadTracker {
  route: string;
  revision: number;
  base?: string;
  commitCount?: string;
  commits: Set<string>;
  refreshVisible: boolean;
}

/** An opaque value GitHub re-renders in place, such as a button's text. */
interface SignalTracker {
  route: string;
  revision: number;
  value?: string;
}

/* exported initialController, transitionController, trackPageHead, trackSignal */
/**
 * Advances the revision when a value already seen on this route changes. The first value seeds
 * the tracker, and a missing value keeps the last one, so rendering and remounts never count.
 */
function trackSignal(
  tracker: SignalTracker | undefined,
  route: string,
  value: string | undefined,
): SignalTracker {
  if (!tracker || tracker.route !== route) return {route, revision: 0, value};
  const changed = Boolean(tracker.value && value && tracker.value !== value);
  return {route, revision: tracker.revision + (changed ? 1 : 0), value: value ?? tracker.value};
}

/**
 * Advances the revision when GitHub live-updates a PR to a new head or base. Values seed on
 * first sight, so progressive rendering, and commits re-rendered by scrolling, never count.
 */
function trackPageHead(
  tracker: HeadTracker | undefined,
  route: string,
  page: PageHead,
): HeadTracker {
  if (!tracker || tracker.route !== route)
    return {
      route,
      revision: 0,
      base: page.base,
      commitCount: page.commitCount,
      commits: new Set(page.commits),
      refreshVisible: page.refreshVisible,
    };
  const differs = (seen?: string, next?: string) => Boolean(seen && next && seen !== next);
  const changed =
    differs(tracker.base, page.base) ||
    differs(tracker.commitCount, page.commitCount) ||
    (tracker.commits.size > 0 && page.commits.some((oid) => !tracker.commits.has(oid))) ||
    (page.refreshVisible && !tracker.refreshVisible);
  return {
    route,
    revision: tracker.revision + (changed ? 1 : 0),
    base: page.base ?? tracker.base,
    commitCount: page.commitCount ?? tracker.commitCount,
    commits: new Set([...tracker.commits, ...page.commits]),
    refreshVisible: page.refreshVisible,
  };
}

function initialController(): ControllerState {
  return {
    phase: 'inactive',
    context: null,
    epoch: 0,
    sequence: 0,
    pageState: '',
    view: {kind: 'loading', label: 'Checking approval…'},
  };
}

/** Pure request-lifecycle machine. Only the active token may replace the accepted view. */
function transitionController(state: ControllerState, event: ControllerEvent): ControllerState {
  function read(
    context: ControllerContext,
    base: ControllerBase = state,
    op: ControllerRead = 'state',
  ): ControllerState {
    const sequence = base.sequence + 1;
    return {
      epoch: base.epoch,
      pageState: base.pageState,
      reviewRevision: base.reviewRevision,
      headRevision: base.headRevision,
      view: base.view,
      phase: 'reading',
      context,
      sequence,
      op,
      operation: {epoch: base.epoch, number: sequence, started: event.now},
    };
  }

  switch (event.type) {
    case 'reset':
      return {...initialController(), epoch: state.epoch + 1, sequence: state.sequence + 1};
    case 'observe': {
      const changed =
        event.context?.route !== state.context?.route ||
        event.context?.pageUser !== state.context?.pageUser;
      if (changed) {
        const base = {
          ...initialController(),
          epoch: state.epoch + 1,
          sequence: state.sequence + 1,
          pageState: event.pageState,
          reviewRevision: event.reviewRevision,
          headRevision: event.headRevision,
        };
        return event.context ? read(event.context, base) : base;
      }
      const pageState = event.pageState || state.pageState;
      const reviewRevision = event.reviewRevision ?? state.reviewRevision;
      const headRevision = event.headRevision ?? state.headRevision;
      if (
        !state.context ||
        (pageState === state.pageState &&
          reviewRevision === state.reviewRevision &&
          headRevision === state.headRevision)
      )
        return state;
      const observed = {pageState, reviewRevision, headRevision};
      if (state.phase === 'approving') return {...state, ...observed, deferredRefresh: true};
      return read(state.context, {...state, ...observed});
    }
    case 'refresh':
      if (
        !state.context ||
        state.phase === 'approving' ||
        (state.phase === 'reading' && event.op === 'state' && !event.force)
      )
        return state;
      return read(state.context, state, event.op);
    case 'approve': {
      if (
        (state.phase !== 'idle' && state.phase !== 'reading') ||
        state.view.kind !== 'available' ||
        !state.view.sha ||
        state.view.action === 'lock'
      )
        return state;
      const sequence = state.sequence + 1;
      return {
        epoch: state.epoch,
        sequence,
        pageState: state.pageState,
        reviewRevision: state.reviewRevision,
        headRevision: state.headRevision,
        view: state.view,
        phase: 'approving',
        context: state.context,
        operation: {epoch: state.epoch, number: sequence, started: event.now},
        sha: state.view.sha,
        ...(state.view.action ? {action: state.view.action} : {}),
        ...(state.view.reviewId ? {reviewId: state.view.reviewId} : {}),
        deferredRefresh: false,
      };
    }
    case 'complete': {
      if (
        (state.phase !== 'reading' && state.phase !== 'approving') ||
        state.operation.epoch !== event.token.epoch ||
        state.operation.number !== event.token.number
      )
        return state;
      const next: ControllerState = {
        phase: 'idle',
        context: state.context,
        epoch: state.epoch,
        sequence: state.sequence,
        pageState: state.pageState,
        reviewRevision: state.reviewRevision,
        headRevision: state.headRevision,
        view: event.view,
      };
      return state.phase === 'approving' && state.deferredRefresh
        ? read(state.context, next)
        : next;
    }
  }
}
