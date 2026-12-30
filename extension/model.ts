import type {DiagnosticTrace} from './diagnostics.js';

export interface PrTarget {
  owner: string;
  repo: string;
  number: number;
  key: string;
}

export interface GitHubUser {
  id: number;
  login: string;
}

export interface PullRequest {
  id: number;
  nodeId: string;
  state: string;
  merged: boolean;
  user: GitHubUser;
  head: {sha: string};
}

export interface Review {
  id: number;
  nodeId?: string;
  state: string;
  user: GitHubUser;
}

export type PendingReviewAction = 'lock' | 'changes' | 'comment' | 'approve';
export type ReviewAction = Exclude<PendingReviewAction, 'lock'>;

export interface StackNeighbor {
  number: number;
  merged: boolean;
}

export interface StackNeighbors {
  up: StackNeighbor | null;
  down: StackNeighbor | null;
}

export interface ViewState {
  stack?: StackNeighbors | null;
  stackEnabled?: boolean;
  shortcutEnabled?: boolean;
  kind: string;
  label: string;
  sha?: string;
  login?: string;
  action?: PendingReviewAction;
  reviewId?: string;
}

export interface Credential {
  token: string;
  user: GitHubUser;
  generation: string;
  invalid: boolean;
}

export interface Attempt {
  id: string;
  accountId: number;
  prId: number;
  target: PrTarget;
  sha: string;
  reviewIds: number[];
  action?: ReviewAction;
  reviewId?: string;
}

export interface ExtensionMessage {
  stackEnabled?: boolean;
  shortcutEnabled?: boolean;
  op: string;
  pageUser?: string;
  generation?: number;
  sha?: string;
  token?: string;
  traceId?: string;
  action?: PendingReviewAction;
  reviewId?: string;
}

export interface MessageSender {
  id?: string;
  url?: string;
  frameId?: number;
  documentId?: string;
  tab?: {id?: number; url?: string};
}

export interface GitHubApi {
  stack(target: PrTarget, token: string, traceId?: string): Promise<StackNeighbors | null>;
  submitReview(
    reviewId: string,
    action: ReviewAction,
    token: string,
    traceId?: string,
  ): Promise<Pick<Review, 'id' | 'state'>>;
  user(token: string, traceId?: string): Promise<GitHubUser>;
  pull(target: PrTarget, token: string, traceId?: string): Promise<PullRequest>;
  snapshot(
    target: PrTarget,
    token: string,
    author: string,
    traceId?: string,
  ): Promise<{pr: PullRequest; reviews: Review[]}>;
  approve(
    pullRequestId: string,
    sha: string,
    token: string,
    traceId?: string,
  ): Promise<Pick<Review, 'id' | 'state'>>;
}

export interface ExtensionStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface ServiceDependencies {
  storage: ExtensionStorage;
  api: GitHubApi;
  verifyContext(sender: MessageSender, message: ExtensionMessage): Promise<boolean>;
  notify(): Promise<void>;
  openSettings(): Promise<void>;
  extensionId: string;
  trace?: DiagnosticTrace;
}
