import test from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayManager, OVERLAY_STATE_KEY } from '../components/overlay/overlayStack.mjs';

// A small simulated browser history: pushState is synchronous, history.back()
// is asynchronous (processed on flush), and popstate listeners receive the
// state of the entry that became current.
function createHistory() {
  const entries = [{ page: 'start' }];
  let index = 0;
  const popListeners = new Set();
  const keyListeners = new Set();
  const tasks = [];
  const traversals = [];

  const go = delta => {
    const next = index + delta;
    if (next < 0 || next >= entries.length) return;
    index = next;
    for (const listener of [...popListeners]) listener(entries[index]);
  };

  return {
    env: {
      getState: () => entries[index],
      pushState: state => {
        entries.splice(index + 1, Infinity, state);
        index = entries.length - 1;
      },
      back: () => traversals.push(-1),
      schedule: fn => {
        const task = { fn };
        tasks.push(task);
        return task;
      },
      cancel: task => {
        const position = tasks.indexOf(task);
        if (position !== -1) tasks.splice(position, 1);
      },
      addPopStateListener: listener => popListeners.add(listener),
      addKeyListener: listener => keyListeners.add(listener),
      removeKeyListener: listener => keyListeners.delete(listener)
    },
    runTasks() {
      while (tasks.length) tasks.shift().fn();
    },
    flush() {
      while (traversals.length) go(traversals.shift());
    },
    userBack() {
      go(-1);
      this.flush();
    },
    userForward() {
      go(1);
      this.flush();
    },
    routerNavigate(state) {
      entries.splice(index + 1, Infinity, state);
      index = entries.length - 1;
    },
    pressKey(key, alreadyHandled = false) {
      const event = {
        key,
        defaultPrevented: alreadyHandled,
        preventDefault() { this.defaultPrevented = true; }
      };
      for (const listener of [...keyListeners]) listener(event);
      return event;
    },
    get index() { return index; },
    get length() { return entries.length; },
    state() { return entries[index]; }
  };
}

test('an open overlay adds one same-page history entry and removes it when closed from the UI', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  const closed = [];

  manager.open('sheet', reason => closed.push(reason));
  assert.equal(history.length, 1, 'history entry is deferred until after mount');
  history.runTasks();
  assert.equal(history.length, 2);
  assert.equal(history.state().page, 'start', 'the page state (router state) is preserved');
  assert.match(history.state()[OVERLAY_STATE_KEY], /^af-\d+$/);

  manager.close('sheet');
  history.flush();
  assert.equal(history.index, 0, 'history returns to the page entry');
  assert.equal(manager.size(), 0);
  assert.deepEqual(closed, [], 'closing from the UI does not call back into the overlay');
});

test('Android / browser Back closes only the topmost overlay, one at a time', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  const closed = [];
  manager.open('sheet', reason => closed.push(['sheet', reason]));
  history.runTasks();
  manager.open('dialog', reason => closed.push(['dialog', reason]));
  history.runTasks();
  assert.equal(history.length, 3);

  history.userBack();
  assert.deepEqual(closed, [['dialog', 'back']]);
  assert.equal(manager.size(), 1);
  assert.equal(manager.isTop('sheet'), true);
  manager.close('dialog'); // React effect cleanup after the parent closes it: a no-op
  history.flush();
  assert.equal(history.index, 1);

  history.userBack();
  assert.deepEqual(closed, [['dialog', 'back'], ['sheet', 'back']]);
  assert.equal(history.index, 0);
  assert.equal(manager.size(), 0);
});

test('Back with no open overlay is ordinary navigation', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  history.routerNavigate({ page: 'products' });
  manager.open('sheet', () => {});
  history.runTasks();
  manager.close('sheet');
  history.flush();
  assert.equal(history.index, 1);

  history.userBack();
  assert.equal(history.index, 0, 'Back leaves the page normally');
});

test('Escape closes only the topmost overlay and respects already-handled events', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  const closed = [];
  manager.open('sheet', reason => closed.push(['sheet', reason]));
  manager.open('dialog', reason => closed.push(['dialog', reason]));

  history.pressKey('Escape', true);
  assert.deepEqual(closed, []);

  const event = history.pressKey('Escape');
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(closed, [['dialog', 'escape']]);

  history.pressKey('Tab');
  assert.deepEqual(closed, [['dialog', 'escape']]);
});

test('React StrictMode mount → unmount → mount leaves exactly one history entry', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  manager.open('sheet', () => {});
  manager.close('sheet');
  manager.open('sheet', () => {});
  history.runTasks();
  history.flush();
  assert.equal(history.length, 2);
  assert.equal(history.index, 1);
});

test('closeThen navigates only after the overlay history entry is gone', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  const events = [];
  manager.open('more', reason => events.push(`close:${reason}`));
  history.runTasks();

  manager.closeThen('more', () => {
    events.push(`navigate-from-index-${history.index}`);
    history.routerNavigate({ page: 'reports' });
  });
  assert.deepEqual(events, ['close:navigate']);
  history.flush();
  assert.deepEqual(events, ['close:navigate', 'navigate-from-index-0']);
  assert.equal(history.length, 2, 'no stale overlay entry remains');

  history.userBack();
  assert.equal(history.index, 0, 'one Back press returns to the original page');
});

test('a stale overlay entry left under a navigation is skipped automatically', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  manager.open('sheet', () => {});
  history.runTasks();
  history.routerNavigate({ page: 'other' }); // page navigated while the sheet was open
  manager.close('sheet');                   // its entry is no longer current: left in place
  history.flush();
  assert.equal(history.index, 2);

  history.userBack();
  assert.equal(history.index, 0, 'the stale entry is skipped, so one Back press is enough');
});

test('closing a lower overlay first still leaves clean history when the top one closes', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  manager.open('sheet', () => {});
  history.runTasks();
  manager.open('dialog', () => {});
  history.runTasks();

  manager.close('sheet');
  history.flush();
  assert.equal(history.index, 2, 'nothing moves while the dialog is still open');

  manager.close('dialog');
  history.flush();
  assert.equal(history.index, 0);
});

test('Forward into an already-closed overlay entry is undone', () => {
  const history = createHistory();
  const manager = createOverlayManager(history.env);
  manager.open('sheet', () => {});
  history.runTasks();
  manager.close('sheet');
  history.flush();
  assert.equal(history.index, 0);

  history.userForward();
  assert.equal(history.index, 0);
});
