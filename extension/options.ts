import {timing} from './timing.js';
import type {ExtensionMessage, ViewState} from './model.js';
import {isRecord} from './diagnostics.js';
import {pendingReviewAction, releaseInfo, repositoryUrl} from './shared.js';

const form = requiredElement('token-form', HTMLFormElement);
const input = requiredElement('token', HTMLInputElement);
const save = requiredElement('save', HTMLButtonElement);
const remove = requiredElement('remove', HTMLButtonElement);
const status = requiredElement('connection-status', HTMLElement);
const badge = requiredElement('connection-badge', HTMLElement);
const heading = requiredElement('connection-heading', HTMLElement);
const error = requiredElement('error', HTMLElement);
const setupSection = requiredElement('setup', HTMLElement);
const connectedSection = requiredElement('connected', HTMLElement);
showRelease();
let actionRevision = 0;
let connectionRevision = 0;
let saveRevision = 0;
let removeRevision = 0;

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void saveToken();
});
remove.addEventListener('click', () => {
  void removeToken();
});
window.addEventListener('pagehide', () => {
  input.value = '';
});
void loadStatus();
const reviewPreferences = requiredElement('review-preferences', HTMLFieldSetElement);
const reviewPreferenceStatus = requiredElement('review-preference-status', HTMLElement);
const shortcutToggle = requiredElement('shortcut-enabled', HTMLInputElement);
const shortcutStatus = requiredElement('shortcut-status', HTMLElement);
const stackPreferences = requiredElement('stack-preferences', HTMLFieldSetElement);
function selectStackChoice(enabled: boolean) {
  for (const choice of stackPreferences.querySelectorAll<HTMLInputElement>('input'))
    choice.checked = choice.value === (enabled ? 'show' : 'hide');
}
const stackStatus = requiredElement('stack-status', HTMLElement);
stackPreferences.addEventListener('change', async (event) => {
  const choice = event.target;
  if (!(choice instanceof HTMLInputElement)) return;
  const restoreFocus = document.activeElement === choice;
  stackPreferences.disabled = true;
  stackStatus.textContent = 'Saving preference…';
  try {
    const result = await send({op: 'setPreferences', stackEnabled: choice.value === 'show'});
    if (result.kind !== 'preferences') throw new Error('Preference request failed');
    selectStackChoice(result.stackEnabled !== false);
    stackStatus.textContent = 'Preference saved.';
  } catch {
    stackStatus.textContent =
      'Could not confirm the preference was saved. Reload settings to check it.';
  } finally {
    stackPreferences.disabled = false;
    if (restoreFocus && document.activeElement === document.body)
      choice.focus({preventScroll: true});
  }
});
shortcutToggle.addEventListener('change', () => {
  void saveShortcutPreference();
});
reviewPreferences.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement) void manageReviewPreference(event.target.value);
});
void manageReviewPreference();

async function manageReviewPreference(value?: string) {
  const focusedChoice = reviewPreferences.contains(document.activeElement)
    ? document.activeElement
    : null;
  reviewPreferences.disabled = true;
  reviewPreferenceStatus.textContent = value ? 'Saving preference…' : 'Loading review preference…';
  try {
    const result = await send(
      value ? {op: 'setPreferences', action: pendingReviewAction(value)} : {op: 'getPreferences'},
    );
    if (result.kind !== 'preferences') throw new Error('Preference request failed');
    if (value === undefined) {
      selectStackChoice(result.stackEnabled !== false);
      stackPreferences.disabled = false;
      stackStatus.textContent = 'Changes save automatically.';
      shortcutToggle.checked = result.shortcutEnabled === true;
      shortcutStatus.textContent = shortcutToggle.checked
        ? 'Shortcut enabled.'
        : 'Shortcut disabled.';
    }
    for (const choice of reviewPreferences.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]',
    ))
      choice.checked = choice.value === pendingReviewAction(result.action);
    reviewPreferenceStatus.textContent = value
      ? 'Preference saved.'
      : 'Changes save automatically.';
  } catch {
    if (value === undefined)
      stackStatus.textContent =
        'Could not load the stack preference. Reload settings to try again.';
    if (value === undefined)
      shortcutStatus.textContent =
        'Could not load the shortcut preference. Reload settings to try again.';
    reviewPreferenceStatus.textContent = value
      ? 'Could not confirm the preference was saved. Reload settings to check it.'
      : 'Could not load the review preference. Reload settings to try again.';
  } finally {
    if (value === undefined) shortcutToggle.disabled = false;
    reviewPreferences.disabled = false;
    if (focusedChoice instanceof HTMLInputElement && document.activeElement === document.body) {
      reviewPreferences
        .querySelector<HTMLInputElement>('input:checked')
        ?.focus({preventScroll: true});
    }
  }
}

async function saveShortcutPreference() {
  const restoreFocus = document.activeElement === shortcutToggle;
  shortcutToggle.disabled = true;
  shortcutStatus.textContent = 'Saving shortcut preference…';
  try {
    const result = await send({op: 'setPreferences', shortcutEnabled: shortcutToggle.checked});
    if (result.kind !== 'preferences') throw new Error('Preference request failed');
    shortcutToggle.checked = result.shortcutEnabled === true;
    shortcutStatus.textContent = shortcutToggle.checked
      ? 'Shortcut enabled.'
      : 'Shortcut disabled.';
  } catch {
    shortcutStatus.textContent =
      'Could not confirm the shortcut preference was saved. Reload settings to check it.';
  } finally {
    shortcutToggle.disabled = false;
    if (restoreFocus && document.activeElement === document.body)
      shortcutToggle.focus({preventScroll: true});
  }
}

const diagnosticToggle = requiredElement('diagnostics-enabled', HTMLInputElement);
const diagnosticExport = requiredElement('diagnostics-export', HTMLButtonElement);
const diagnosticClear = requiredElement('diagnostics-clear', HTMLButtonElement);
const diagnosticStatus = requiredElement('diagnostics-status', HTMLElement);
diagnosticToggle.addEventListener('change', () => {
  void manageDiagnostics('diagnosticsSetEnabled');
});
diagnosticExport.addEventListener('click', () => {
  void manageDiagnostics('diagnosticsExport');
});
diagnosticClear.addEventListener('click', () => {
  void manageDiagnostics('diagnosticsClear');
});
void manageDiagnostics('diagnosticsStatus');

async function manageDiagnostics(op: string) {
  diagnosticToggle.disabled = diagnosticExport.disabled = diagnosticClear.disabled = true;
  diagnosticStatus.textContent =
    op === 'diagnosticsExport' ? 'Collecting the report…' : 'Updating diagnostic settings…';
  try {
    const result = await diagnosticRequest({
      op,
      ...(op === 'diagnosticsSetEnabled' ? {enabled: diagnosticToggle.checked} : {}),
    });
    if (op === 'diagnosticsExport') {
      if (!isRecord(result.report)) throw new Error('Missing report');
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(result.report, null, 2)], {type: 'application/json'}),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `quick-approve-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), timing.reportUrlLifetimeMs);
      diagnosticStatus.textContent = 'Report downloaded. Attach the JSON file to your bug report.';
    } else {
      const status =
        op === 'diagnosticsStatus' ? result : await diagnosticRequest({op: 'diagnosticsStatus'});
      diagnosticToggle.checked = status.enabled === true;
      diagnosticStatus.textContent = `${status.count ?? 0} events in history.${status.failures || status.persisted !== true || status.available !== true ? ' Some history is not saved. Export before closing; the report includes storage health.' : ''}${op === 'diagnosticsClear' ? ' History cleared; new events may be recorded.' : ''}`;
    }
  } catch {
    diagnosticStatus.textContent =
      'Could not complete this diagnostic action. History may not have been saved. Try again or reload the extension.';
  } finally {
    diagnosticToggle.disabled = diagnosticExport.disabled = diagnosticClear.disabled = false;
  }
}

async function diagnosticRequest(
  message: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result: unknown = await Promise.race([
      chrome.runtime.sendMessage(message),
      new Promise<never>((resolve, reject) => {
        void resolve;
        timer = setTimeout(
          () => reject(new Error('Diagnostic request timed out')),
          timing.optionsRequestMs,
        );
      }),
    ]);
    if (!isRecord(result) || result.ok !== true) throw new Error('Diagnostic action failed');
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function loadStatus() {
  const action = actionRevision;
  const connection = connectionRevision;
  try {
    const result = await send({op: 'status'});
    if (connection !== connectionRevision) return;
    if (['connected', 'invalid', 'setup'].includes(result.kind)) renderStatus(result);
    else if (action === actionRevision) {
      setupSection.hidden = false;
      showError(result.label);
    }
  } catch {
    if (action === actionRevision) {
      setupSection.hidden = false;
      showError('Could not load settings. Reload the extension and try again.');
    }
  }
}

async function saveToken() {
  const revision = ++actionRevision;
  saveRevision = revision;
  save.disabled = true;
  save.textContent = 'Checking token…';
  error.hidden = true;
  try {
    const result = await send({op: 'setToken', token: input.value});
    if (revision !== actionRevision) return;
    if (result.kind === 'connected') {
      connectionRevision++;
      input.value = '';
      renderStatus(result);
    } else {
      showError(result.label);
    }
  } catch {
    if (revision === actionRevision)
      showError('Could not confirm the token was saved. Reload settings to check the connection.');
  } finally {
    if (revision === saveRevision) {
      save.disabled = false;
      save.textContent = 'Save token';
    }
  }
}

async function removeToken() {
  const revision = ++actionRevision;
  removeRevision = revision;
  remove.disabled = true;
  error.hidden = true;
  try {
    const result = await send({op: 'removeToken'});
    if (revision !== actionRevision) return;
    if (result.kind === 'setup') {
      connectionRevision++;
      renderStatus(result);
      input.value = '';
    } else showError(result.label);
  } catch {
    if (revision === actionRevision)
      showError(
        'Could not confirm the token was removed. Reload settings to check the connection.',
      );
  } finally {
    if (revision === removeRevision) remove.disabled = false;
  }
}

function renderStatus(result: ViewState) {
  const connected = result.kind === 'connected';
  status.textContent = connected
    ? `Connected as ${result.login}`
    : result.kind === 'invalid'
      ? 'GitHub token expired or invalid. Add a replacement below.'
      : 'Add a personal access token to approve pull requests as your GitHub account.';
  badge.textContent = connected
    ? 'Connected'
    : result.kind === 'invalid'
      ? 'Update token'
      : 'Not connected';
  badge.dataset.connected = String(connected);
  heading.textContent = connected ? 'GitHub account' : 'Connect GitHub';
  setupSection.hidden = connected;
  connectedSection.hidden = !connected;
  if (connected) error.hidden = true;
}

function showError(message: string) {
  error.textContent = message;
  error.hidden = false;
}

async function send(message: ExtensionMessage): Promise<ViewState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      chrome.runtime.sendMessage({...message, traceId: crypto.randomUUID()}),
      new Promise<never>((resolve, reject) => {
        void resolve;
        timer = setTimeout(
          () => reject(new Error('Settings request timed out')),
          timing.optionsRequestMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function showRelease() {
  const release = releaseInfo(chrome.runtime.getManifest());
  const version = requiredElement('version', HTMLElement);
  if (release.url) {
    const link = document.createElement('a');
    link.href = release.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = release.label;
    version.replaceChildren(link);
  } else version.textContent = release.label;
  requiredElement('repository', HTMLAnchorElement).href = repositoryUrl;
}

function requiredElement<T extends HTMLElement>(id: string, type: {new (): T}): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`Missing settings element: ${id}`);
  return element;
}
