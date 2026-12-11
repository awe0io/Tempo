import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { emptyActions, emptyStates, rssEmptyKind, tasksEmptyKind } from '../src/emptyStates.ts';

const tasks = (fields) => tasksEmptyKind({ route: 'today', searching: false, dayOffset: 0, hiddenDone: 0, ...fields });

test('a task list says why it is empty', () => {
  assert.equal(tasks({}), 'today');
  assert.equal(tasks({ dayOffset: 3 }), 'upcoming');
  assert.equal(tasks({ dayOffset: -1 }), 'past');
  assert.equal(tasks({ route: 'inbox' }), 'inbox');
});

test('a search that finds nothing says so before anything else', () => {
  for (const fields of [{}, { route: 'inbox' }, { dayOffset: -4 }, { hiddenDone: 2 }]) {
    assert.equal(tasks({ ...fields, searching: true }), 'search');
  }
});

test('an inbox whose tasks are all done and hidden says so', () => {
  assert.equal(tasks({ route: 'inbox', hiddenDone: 1 }), 'inboxDone');
  assert.equal(emptyStates.inboxDone.action, 'showCompleted');
});

test('a day whose tasks are all done and hidden is not called unplanned', () => {
  assert.equal(tasks({ hiddenDone: 2 }), 'doneToday');
  assert.equal(tasks({ hiddenDone: 1, dayOffset: -2 }), 'done');
  assert.equal(tasks({ hiddenDone: 1, dayOffset: 5 }), 'done');
  assert.equal(emptyStates.doneToday.action, 'showCompleted');
});

test('the article list tells no feeds, no articles, a search and a filter apart', () => {
  const rss = (fields) => rssEmptyKind({ feeds: 2, articles: 9, filtered: 9, searching: false, ...fields });
  assert.equal(rss({ feeds: 0, articles: 0, filtered: 0 }), 'noFeeds');
  assert.equal(rss({ feeds: 0, articles: 0, filtered: 0, searching: true }), 'noFeeds');
  assert.equal(rss({ articles: 0, filtered: 0 }), 'noArticles');
  assert.equal(rss({ searching: true }), 'search');
  assert.equal(rss({ filtered: 0 }), 'filtered');
});

test('a filter that leaves nothing to search is not blamed on the search', () => {
  assert.equal(rssEmptyKind({ feeds: 2, articles: 9, filtered: 0, searching: true }), 'filtered');
});

test('only one-tap next steps get a button, and past days get none', () => {
  assert.equal(emptyStates.search.action, undefined);
  assert.equal(emptyStates.past.action, undefined);
  for (const content of Object.values(emptyStates)) {
    if (content.action) assert.ok(emptyActions[content.action], content.action);
  }
});

test('every empty page is written in both languages', () => {
  const source = readFileSync(new URL('../src/i18n.ts', import.meta.url), 'utf8');
  const keys = new Set([
    ...Object.values(emptyStates).flatMap((content) => [content.title, content.message]),
    ...Object.values(emptyActions).map((action) => action.title),
  ]);
  for (const key of keys) {
    const count = source.split(`'${key}':`).length - 1;
    assert.equal(count, 2, key);
  }
  assert.equal([...source.matchAll(/'empty\.searchTitle': '[^']*\{query\}/g)].length, 2);
});
