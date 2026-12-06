#!/usr/bin/env node
// Write believable demo data for README screenshots into an app data folder.
//
//   node seed.mjs <zh|en> <Documents/Qingxu folder>
//
// Dates are relative to now, so "today", "overdue" and the weekly focus chart
// always read correctly whenever the screenshots are taken.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [locale = 'zh', outDir] = process.argv.slice(2);
if (!outDir || !['zh', 'en'].includes(locale)) {
  console.error('usage: seed.mjs <zh|en> <output folder>');
  process.exit(2);
}

const zh = locale === 'zh';
const now = new Date();
const startOfDay = (offset = 0) => {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return day;
};
const at = (offset, hour, minute = 0) => {
  const day = startOfDay(offset);
  day.setHours(hour, minute, 0, 0);
  return day;
};
const iso = (date) => date.toISOString();
let serial = 0;
const id = (prefix) => `${prefix}-${String(++serial).padStart(4, '0')}-demo`;

const created = at(-3, 9);
function task(title, { notes = '', day, done = false, high = false } = {}) {
  const order = serial * 1000;
  return {
    id: id('task'),
    title,
    notes,
    status: done ? 'completed' : 'open',
    priority: high ? 'high' : undefined,
    startAt: day === undefined ? undefined : iso(at(day, 9)),
    completedAt: done ? iso(at(0, 8, 40)) : undefined,
    order,
    createdAt: iso(created),
    updatedAt: iso(done ? at(0, 8, 40) : created),
  };
}

const tasks = zh ? [
  task('整理本周评审意见', { day: 0, high: true, notes: '先回复设计稿上的评论' }),
  task('给妈妈打个电话', { day: 0 }),
  task('读完《设计中的设计》第三章', { day: 0, notes: '做两页笔记' }),
  task('预订周六的羽毛球场', { day: 0 }),
  task('晨跑 5 公里', { day: 0, done: true }),
  task('续交房租', { day: -1, high: true }),
  task('准备周五分享会的大纲', { day: 1 }),
  task('牙医复诊', { day: 3 }),
  task('换季衣物整理', { notes: '旧衣服捐给社区' }),
  task('研究一下家用 NAS', {}),
  task('给新同事写一份入门清单', { notes: '账号、仓库、会议安排' }),
  task('周末去看那场摄影展', {}),
] : [
  task('Reply to design review comments', { day: 0, high: true, notes: 'Start with the onboarding screens' }),
  task('Call Mom', { day: 0 }),
  task('Finish chapter 3 of Shape Up', { day: 0, notes: 'Two pages of notes' }),
  task('Book the badminton court for Saturday', { day: 0 }),
  task('Morning run, 5 km', { day: 0, done: true }),
  task('Pay the rent', { day: -1, high: true }),
  task("Outline Friday's team talk", { day: 1 }),
  task('Dentist follow-up', { day: 3 }),
  task('Swap out the winter wardrobe', { notes: 'Donate the old coats' }),
  task('Look into a home NAS', {}),
  task('Write an onboarding list for the new hire', { notes: 'Accounts, repos, meetings' }),
  task('See the photo exhibition this weekend', {}),
];

// A paused session part-way through, so the dial shows progress and its beat.
const focusHistory = [];
const minutesByDay = [[-6, 2], [-5, 3], [-4, 1], [-3, 4], [-2, 0], [-1, 3], [0, 2]];
for (const [day, count] of minutesByDay) {
  for (let index = 0; index < count; index += 1) {
    const start = at(day, 9 + index, 10);
    const end = new Date(start.getTime() + 25 * 60 * 1000);
    focusHistory.push({ id: id('focus'), startedAt: iso(start), endedAt: iso(end), durationSeconds: 1500, completed: true });
  }
}
const pomodoro = {
  mode: 'focus',
  status: 'paused',
  remainingSeconds: 14 * 60 + 32,
  completedFocusSessions: 15,
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  longBreakEvery: 4,
  dailyFocusGoal: 4,
  phaseID: id('phase'),
  timerDirection: 'countdown',
  focusHistory,
  updatedAt: iso(now),
};

const feeds = zh ? [
  ['少数派', 'https://sspai.com/feed', 'https://sspai.com'],
  ['阮一峰的网络日志', 'https://www.ruanyifeng.com/blog/atom.xml', 'https://www.ruanyifeng.com/blog/'],
  ['Apple Newsroom', 'https://www.apple.com/newsroom/rss-feed.rss', 'https://www.apple.com/newsroom/'],
] : [
  ['The Verge', 'https://www.theverge.com/rss/index.xml', 'https://www.theverge.com'],
  ['Apple Newsroom', 'https://www.apple.com/newsroom/rss-feed.rss', 'https://www.apple.com/newsroom/'],
  ['Smashing Magazine', 'https://www.smashingmagazine.com/feed/', 'https://www.smashingmagazine.com'],
];
const subscriptions = feeds.map(([title, feedURL, siteURL]) => ({
  id: id('feed'), title, feedURL, siteURL,
  createdAt: iso(created),
  // Fresh enough that the app skips its launch refresh and keeps this data.
  lastFetchedAt: iso(now),
  notificationsEnabled: false,
  notificationKeywords: [],
  updatedAt: iso(created),
}));
const articleCopy = zh ? [
  [0, '把待办、日历和专注放在一起：我的一周工作流', '用一个应用管理全部时间之后，我少开了三个标签页，也少了很多“刚才要做什么”的时刻。', 1, false, true],
  [1, '科技爱好者周刊：本地优先的软件正在回来', '越来越多的工具选择把数据先存在用户设备上，同步只是锦上添花。', 3, false, false],
  [2, '新的辅助功能让 iPhone 更易用', '今年的更新带来了更细致的动态字体控制和新的旁白手势。', 6, true, false],
  [0, '番茄工作法的十个误区', '二十五分钟不是魔法数字，关键是让开始变得容易。', 20, true, true],
  [1, '为什么我把笔记都换成了纯文本', '格式越简单，迁移就越轻松，十年后也能打开。', 28, true, false],
  [2, '设计团队如何在全球协作', '时区不同的团队靠清晰的书面沟通维持节奏。', 46, true, false],
] : [
  [0, 'Local-first apps are having a moment', 'More tools keep your data on your own devices first and treat sync as a bonus.', 1, false, true],
  [1, 'New accessibility features make iPhone easier to use', 'Finer Dynamic Type controls and new VoiceOver gestures arrive this year.', 3, false, false],
  [2, 'Designing calm interfaces for busy people', 'Fewer choices on screen, clearer hierarchy, and motion with a purpose.', 6, true, false],
  [0, 'Ten myths about the Pomodoro Technique', 'Twenty-five minutes is not magic. Making it easy to start is.', 20, true, true],
  [2, 'Why plain text still wins for notes', 'The simpler the format, the easier it moves, even a decade from now.', 28, true, false],
  [1, 'How a global design team keeps its rhythm', 'Teams across time zones rely on clear writing to stay in step.', 46, true, false],
];
const articles = articleCopy.map(([feed, title, summary, hoursAgo, read, starred]) => {
  const published = new Date(now.getTime() - hoursAgo * 3600 * 1000);
  return {
    id: id('article'),
    feedID: subscriptions[feed].id,
    feedTitle: subscriptions[feed].title,
    title,
    summary,
    link: subscriptions[feed].siteURL,
    publishedAt: iso(published),
    fetchedAt: iso(published),
    isRead: read,
    starredAt: starred ? iso(published) : undefined,
    readAt: read ? iso(published) : undefined,
  };
});

mkdirSync(outDir, { recursive: true });
const write = (name, value) => writeFileSync(join(outDir, name), `${JSON.stringify(value, null, 2)}\n`);
write('tasks.json', tasks);
write('pomodoro.json', pomodoro);
write('rss-subscriptions.json', subscriptions);
write('rss-articles.json', articles);
write('rss-folders.json', []);
console.log(`Seeded ${tasks.length} tasks, ${focusHistory.length} focus sessions and ${articles.length} articles (${locale}) in ${outDir}`);
