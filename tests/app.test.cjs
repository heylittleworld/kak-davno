// Проверки реальной логики приложения без установки библиотек.
// Минимальная модель DOM не заменяет ручную проверку интерфейса в браузере.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function app(initial = { entries: [] }, backend = null, presets = {}) {
  const nodes = new Map(), alerts = [], downloads = [];
  let stored = typeof initial === 'string' ? initial : JSON.stringify(initial);
  let failWrite = false, nextPrompt = null, confirmed = true;
  const extraStorage = new Map(Object.entries(presets)), session = new Map();
  const document = {
    body: { children: [], style: {}, classList: { add() {}, remove() {} }, append() {} }, activeElement: null,
    createElement: () => ({ click() {}, remove() {} }),
    querySelectorAll: () => [],
    querySelector: id => element(id),
    getElementById: id => element(id),
    addEventListener() {},
  };
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', innerHTML: '', textContent: '', hidden: false, disabled: false,
      style: {}, dataset: {}, handlers: {}, isConnected: true,
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(name, callback) { this.handlers[name] = callback; },
      setAttribute() {}, querySelector: () => element('focus-target'),
      focus() { document.activeElement = this; },
    });
    return nodes.get(id);
  }
  const context = vm.createContext({
    document, navigator: {}, console, crypto: require('node:crypto').webcrypto, File,
    scrollY: 0, scrollTo: ({ top }) => { context.scrollY = top; },
    URL: { createObjectURL: file => { downloads.push(file); return 'blob:test'; }, revokeObjectURL() {} },
    ...(backend ? { KakDavnoCloud: { Client: class { constructor() { return backend; } }, decode: require('../cloud.js').decode } } : {}),
    sessionStorage: { getItem: key => session.get(key) || null, setItem: (key, value) => session.set(key, value) },
    localStorage: { getItem: key => key === 'kakdavno.v1' ? stored : extraStorage.get(key) || null, setItem: (key, value) => { if (failWrite) throw Error('Quota exceeded'); if (key === 'kakdavno.v1') stored = value; else extraStorage.set(key, value); }, removeItem: key => extraStorage.delete(key) },
    alert: message => alerts.push(message), confirm: () => confirmed, prompt: () => nextPrompt,
    setTimeout: () => 1, clearTimeout() {},
  });
  const instrumented = source.replace(/\}\)\(\);\s*$/, `globalThis.api = {
    validateData, statistics, agoParts, ageColor, dayNumber, toISO, today, fmtDate,
    tasks, openAdd, openHistory, setView, render, nextTime, close, ringInfo, setDisplay, icsFile, setCalMode, orbitsFor, yearHour, monthHours,
    state: () => ({ entries, taskSettings, tags, storageBlocked, mode, busy, cloudReady })
  }; })();`);
  vm.runInContext(instrumented, context);
  return {
    ...context.api, element, alerts, downloads,
    scroll: y => { context.scrollY = y; }, scrollY: () => context.scrollY,
    bodyStyle: document.body.style,
    stored: () => stored,
    storage: key => extraStorage.get(key),
    failWrites: () => { failWrite = true; },
    prompt: value => { nextPrompt = value; },
    confirm: value => { confirmed = value; },
    click: id => element(id).handlers.click({ target: element(id) }),
    login: () => element('loginForm').handlers.submit({ preventDefault() {} }),
    import: data => element('importFile').handlers.change({ target: { value: 'copy.json', files: [{ text: async () => JSON.stringify(data) }] } }),
  };
}
const entry = (id, date, name = 'Полить цветы') => ({ id, date, name, created: 1 });

test('отметка внутри карточки предлагает сегодня, сохраняет выбранную дату и отменяется', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы');
  assert.equal(a.element('taskDateInput').value, a.toISO(a.today()));
  a.element('taskDateInput').value = '2024-01-05';
  await a.click('markTaskBtn');
  assert.equal(a.state().entries.length, 2);
  assert.equal(a.state().entries[1].date, '2024-01-05');
  assert.equal(a.state().entries[1].name, 'Полить цветы');
  await a.click('toastUndo');
  assert.equal(a.state().entries.length, 1);
  a.openHistory('полить цветы');
  assert.equal(a.element('taskDateInput').value, a.toISO(a.today()));
});

test('отметка внутри карточки отклоняет будущую дату и откатывается при ошибке записи', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы');
  a.element('taskDateInput').value = '9999-01-01';
  await a.click('markTaskBtn');
  assert.equal(a.state().entries.length, 1);
  a.element('taskDateInput').value = '2024-01-05';
  a.failWrites(); await a.click('markTaskBtn');
  assert.equal(a.state().entries.length, 1);
});

test('архивное дело нельзя отметить из карточки', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы'); await a.click('archiveBtn');
  a.openHistory('полить цветы');
  assert.equal(a.element('markTaskControls').hidden, true);
  await a.click('markTaskBtn');
  assert.equal(a.state().entries.length, 1);
});

test('читает старый формат истории без потери записей', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  assert.equal(a.state().entries.length, 1);
  assert.equal(a.tasks()[0].settings.archived, false);
});

test('различает выполнения, дни активности и медиану, включая переход года', async () => {
  const a = app();
  const result = a.statistics([
    entry('a', '2023-12-31'), entry('b', '2024-01-01'),
    entry('c', '2024-01-01'), entry('d', '2024-01-10'),
  ], new Date(2024, 0, 31));
  assert.equal(result.days, 3);
  assert.equal(result.median, 5);
  assert.equal(result.currentMonth, 3);
  assert.equal(result.months[4].count, 1);
  assert.equal(a.statistics([]).median, null);
});

test('валидирует реальные даты, типы полей, версии и повторные идентификаторы', async () => {
  const a = app();
  for (const bad of [
    { entries: {} }, { entries: [entry('a', '2024-02-31')] },
    { entries: [entry('a', '2023-02-29')] }, { entries: [entry('a', '9999-01-01')] },
    { entries: [entry('a', '2024-01-01', 42)] },
    { entries: [entry('a', '2024-01-01'), entry('a', '2024-01-02')] },
    { entries: [], version: 99 }, { entries: [], taskSettings: { test: { interval: 0 } } },
  ]) assert.throws(() => a.validateData(bad));
  assert.equal(a.validateData({ entries: [entry('a', '2024-02-29')] }).entries.length, 1);
});

test('ошибка записи откатывает добавление и не показывает успех', async () => {
  const a = app();
  a.openAdd('2024-01-01', 'Полить цветы'); a.failWrites(); await a.click('saveBtn');
  assert.equal(a.state().entries.length, 0);
  assert.equal(JSON.parse(a.stored()).entries.length, 0);
  assert.match(a.alerts.at(-1), /Изменение не сохранено/);
  assert.equal(a.element('toastText').textContent, '');
});

test('повреждённые исходные данные не перезаписываются', async () => {
  const a = app('{broken');
  a.openAdd('2024-01-01', 'Полить цветы'); await a.click('saveBtn');
  assert.equal(a.stored(), '{broken');
  assert.equal(a.state().storageBlocked, true);
});

test('импорт повторной копии не дублирует записи и сохраняет текущие настройки', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')], taskSettings: { 'полить цветы': { interval: 7, archived: true } } });
  const backup = { version: 2, entries: [entry('a', '2024-01-01'), entry('b', '2024-01-02')], taskSettings: { 'полить цветы': { interval: 2, archived: false } } };
  await a.import(backup); await a.import(backup);
  assert.equal(a.state().entries.length, 2);
  assert.equal(a.state().taskSettings['полить цветы'].interval, 7);
  assert.equal(a.state().taskSettings['полить цветы'].archived, true);
});

test('конфликт идентификаторов отменяет весь импорт', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  const before = a.stored();
  await a.import({ entries: [entry('b', '2024-01-02'), entry('a', '2024-01-03')] });
  assert.equal(a.stored(), before);
  assert.equal(a.state().entries.length, 1);
});

test('архив сохраняет историю и исключает дело только из активного списка', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы'); await a.click('archiveBtn');
  assert.equal(a.state().entries.length, 1);
  assert.equal(a.state().taskSettings['полить цветы'].archived, true);
  assert.doesNotMatch(a.element('list').innerHTML, /data-key=/);
  a.setView('archive'); assert.match(a.element('list').innerHTML, /Полить цветы/);
  a.openHistory('полить цветы'); await a.click('archiveBtn');
  assert.equal(a.state().taskSettings['полить цветы'].archived, false);
});

test('интервал и переименование сохраняют связь с историей', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы'); a.element('intervalInput').value = '14'; await a.click('saveIntervalBtn');
  a.prompt('Полить растения'); await a.click('renameBtn');
  assert.equal(a.state().entries[0].name, 'Полить растения');
  assert.equal(a.state().taskSettings['полить растения'].interval, 14);
  assert.equal(a.state().taskSettings['полить цветы'], undefined);
});

test('редактирует выбранную дату и отменяет изменение', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы');
  a.element('histList').handlers.click({ target: { closest: selector => selector === '[data-edit]' ? { dataset: { edit: 'a' } } : null } });
  a.element('dateInput').value = '2024-01-05'; await a.click('saveBtn');
  assert.equal(a.state().entries[0].date, '2024-01-05');
  await a.click('toastUndo');
  assert.equal(a.state().entries[0].date, '2024-01-01');
});

test('экранирует импортированные идентификаторы при выводе истории', async () => {
  const a = app({ entries: [entry('a" onmouseover="alert(1)', '2024-01-01')] });
  a.openHistory('полить цветы');
  assert.match(a.element('histList').innerHTML, /&quot;/);
  assert.doesNotMatch(a.element('histList').innerHTML, /data-id="a" onmouseover/);
});

test('давность показывается точными днями без округления, интервал влияет на цвет', async () => {
  const a = app();
  assert.deepEqual([...a.agoParts(31)], [31, 'день']);
  assert.deepEqual([...a.agoParts(59)], [59, 'дней']);
  assert.deepEqual([...a.agoParts(92)], [92, 'дня']);
  assert.deepEqual([...a.agoParts(365)], [365, 'дней']);
  assert.equal(a.ageColor(13, 14), 'var(--fresh)');
  assert.equal(a.ageColor(14, 14), 'var(--mid)');
  assert.equal(a.ageColor(15, 14), 'var(--old)');
  assert.equal(a.dayNumber('2024-04-01') - a.dayNumber('2024-03-30'), 2);
});

test('ошибка сохранения архива откатывает настройки', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы'); a.failWrites(); await a.click('archiveBtn');
  assert.equal(a.tasks()[0].settings.archived, false);
  assert.match(a.element('list').innerHTML, /Полить цветы/);
});

test('ошибка сохранения импорта откатывает записи и новые настройки', async () => {
  const a = app(); a.failWrites();
  await a.import({ version: 2, entries: [entry('a', '2024-01-01')], taskSettings: { 'полить цветы': { interval: 7, archived: true } } });
  assert.equal(a.state().entries.length, 0);
  assert.equal(a.state().taskSettings['полить цветы'], undefined);
});

test('резервная копия v2 восстанавливает историю, интервал и архив', async () => {
  const a = app();
  await a.import({ app: 'kak-davno', version: 2, entries: [entry('a', '2024-01-01')], taskSettings: { 'полить цветы': { interval: 7, archived: true } } });
  const reloaded = app(a.stored());
  assert.equal(reloaded.state().entries.length, 1);
  assert.equal(reloaded.tasks()[0].settings.archived, true);
  assert.equal(reloaded.tasks()[0].settings.interval, 7);
});

test('календарь различает два выполнения в один день', async () => {
  const a = app();
  const date = a.toISO(a.today());
  const b = app({ entries: [entry('a', date), entry('b', date)] });
  b.setView('cal');
  b.element('calFilter').handlers.change({ target: { value: 'полить цветы' } });
  assert.match(b.element('dayPanel').innerHTML, /выполнений — 2, дней активности — 1/);
  b.openHistory('полить цветы');
  assert.match(b.element('taskStats').innerHTML, /отметь дело в три разных дня/);
});

// Модель сервера для проверки переключения режимов. SQL проверяется отдельно verify.sql.
function backend() {
  const { encode } = require('../cloud.js');
  let data = { revision: 0, imports: [], tasks: [], entries: [] };
  const api = {
    configured: true, signedIn: false, fail: false, calls: 0,
    restoreSession: () => false,
    async signIn() { api.signedIn = true; },
    async signOut() { api.signedIn = false; },
    async load() { if (api.fail) throw Error('Сеть недоступна'); return structuredClone(data); },
    async save(snapshot, revision, source) {
      api.calls++;
      if (api.pending) await api.pending;
      if (api.fail) throw Error('Сеть недоступна');
      if (source && data.imports.includes(source)) return structuredClone(data);
      if (revision !== data.revision) throw Error('Конфликт версии');
      const encoded = encode(snapshot);
      data = { ...encoded, revision: data.revision + 1, imports: source ? [...data.imports, source] : data.imports };
      return structuredClone(data);
    },
    changeElsewhere: () => { data.revision++; },
  };
  return api;
}

test('вход открывает облако, сохранение и выход не перезаписывают локальную историю', async () => {
  const server = backend();
  const a = app({ entries: [entry('local', '2024-01-01', 'Локальное дело')] }, server);
  const original = a.stored();
  await a.login();
  assert.equal(a.state().mode, 'cloud'); assert.equal(a.state().entries.length, 0);
  a.openAdd('2024-01-02', 'Облачное дело'); await a.click('saveBtn');
  assert.equal(a.state().entries.length, 1); assert.equal(a.stored(), original);
  await a.click('localModeBtn');
  assert.equal(a.state().mode, 'local'); assert.equal(a.state().entries[0].id, 'local');
});

test('облачная ошибка откатывает действие и требует загрузки перед следующей записью', async () => {
  const server = backend(), a = app({ entries: [] }, server);
  await a.login(); server.fail = true;
  a.openAdd('2024-01-01', 'Дело'); await a.click('saveBtn');
  assert.equal(a.state().entries.length, 0); assert.equal(a.state().cloudReady, false);
  server.fail = false; await a.click('saveBtn');
  assert.equal(server.calls, 1); assert.equal(a.state().entries.length, 0);
  await a.click('reloadCloudBtn');
  assert.equal(a.state().cloudReady, true);
});

test('устаревшая вкладка не перезаписывает чужое изменение', async () => {
  const server = backend(), a = app({ entries: [] }, server);
  await a.login(); server.changeElsewhere();
  a.openAdd('2024-01-01', 'Дело'); await a.click('saveBtn');
  assert.equal(a.state().entries.length, 0);
  assert.match(a.alerts.at(-1), /Конфликт/);
});

test('пока сохранение не завершено, второе действие не меняет снимок', async () => {
  const server = backend(), a = app({ entries: [] }, server);
  await a.login();
  let finish; server.pending = new Promise(resolve => { finish = resolve; });
  a.openAdd('2024-01-01', 'Дело'); const first = a.click('saveBtn');
  assert.equal(a.state().busy, true);
  await a.click('saveBtn'); assert.equal(server.calls, 1);
  finish(); await first;
  assert.equal(a.state().entries.length, 1); assert.equal(a.state().busy, false);
});

test('перенос требует подтверждения копии и не воскрешает удалённые записи', async () => {
  const server = backend(), a = app({ entries: [entry('local', '2024-01-01')] }, server);
  const original = a.stored(); await a.login();
  await a.click('migrateBtn'); await a.click('confirmMigrationBtn');
  assert.equal(server.calls, 0);
  a.element('backupConfirmed').checked = true; await a.click('confirmMigrationBtn');
  assert.equal(a.state().entries.length, 1); assert.equal(a.stored(), original);
  a.openHistory('полить цветы'); await a.click('deleteTaskBtn');
  await a.click('migrateBtn'); await a.click('confirmMigrationBtn');
  assert.equal(a.state().entries.length, 0);
  assert.match(a.element('cloudNotice').textContent, /уже перенесена/);
});

test('переименование облачного дела сохраняет его ID', async () => {
  const server = backend(), a = app({ entries: [] }, server);
  await a.login(); a.openAdd('2024-01-01', 'Дело'); await a.click('saveBtn');
  const id = a.state().taskSettings['дело'].id;
  a.openHistory('дело'); a.prompt('Новое название'); await a.click('renameBtn');
  assert.equal(a.state().taskSettings['новое название'].id, id);
});

test('резервная копия перед переносом содержит локальные, а не облачные записи', async () => {
  const a = app({ entries: [entry('local', '2024-01-01')] }, backend());
  await a.login();
  assert.equal(a.state().entries.length, 0);
  await a.click('localBackupBtn');
  assert.equal(a.downloads.length, 1);
  assert.equal(JSON.parse(await a.downloads[0].text()).entries[0].id, 'local');
});

test('следующая дата учитывает переход года и отличает оценку от расписания', () => {
  const a = app({ entries: [entry('a', '2023-12-30')], taskSettings: { 'полить цветы': { interval: 3 } } });
  assert.match(a.nextTime(a.tasks()[0]), /Следующий раз.*вт.*2 января 2024/);
  const b = app({ entries: [entry('a', '2024-01-01'), entry('b', '2024-01-03'), entry('c', '2024-01-05')] });
  assert.match(b.nextTime(b.tasks()[0]), /Ориентировочно.*7 января/);
  const c = app({ entries: [entry('a', '2024-01-01')] });
  assert.equal(c.nextTime(c.tasks()[0]), '');
});

test('мини-календарь переключает год и показывает повторы, графика промежутков нет', () => {
  const a = app({ entries: [entry('a', '2024-12-25'), entry('b', '2024-12-25'), entry('c', '2025-01-01'), entry('d', '2025-01-04')] });
  a.openHistory('полить цветы');
  const targetMonth = 2025 * 12;
  let currentMonth = a.today().getFullYear() * 12 + a.today().getMonth();
  while (currentMonth !== targetMonth) {
    const step = currentMonth > targetMonth ? -1 : 1;
    a.element('taskStats').handlers.click({ target: { closest: () => ({ dataset: { month: String(step) } }) } });
    currentMonth += step;
  }
  assert.match(a.element('taskStats').innerHTML, /январь 2025/);
  assert.doesNotMatch(a.element('taskStats').innerHTML, /Промежутки между выполнениями|<svg/);
  a.element('taskStats').handlers.click({ target: { closest: () => ({ dataset: { month: '-1' } }) } });
  assert.match(a.element('taskStats').innerHTML, /декабрь 2024/);
  assert.match(a.element('taskStats').innerHTML, /×2/);
});

test('карточка сохраняет прокрутку списка при переходе к другой форме и закрытии', () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.scroll(820); a.openHistory('полить цветы');
  assert.equal(a.bodyStyle.top, '-820px');
  assert.equal(a.element('histSheet').scrollTop, 0);
  a.scroll(0); a.openAdd('2024-01-01', 'Полить цветы');
  assert.equal(a.bodyStyle.top, '-820px');
  a.close();
  assert.equal(a.scrollY(), 820);
  assert.equal(a.bodyStyle.top, '');
  a.scroll(350); a.openHistory('полить цветы'); a.close();
  assert.equal(a.scrollY(), 350);
});

test('повторная отметка требует подтверждения, отмена возвращает состояние', async () => {
  const a = app({ entries: [entry('a', '2024-01-01')] });
  a.openHistory('полить цветы'); await a.click('markTaskBtn');
  assert.equal(a.element('markTaskBtn').textContent, 'Отметить ещё раз');
  assert.match(a.element('taskDateHint').textContent, /Сегодня уже отмечено/);
  a.confirm(false); await a.click('markTaskBtn');
  assert.equal(a.state().entries.length, 2);
  await a.click('toastUndo');
  assert.equal(a.element('markTaskBtn').textContent, 'Отметить это дело');
});

test('список сортируется по названию, давности и ближайшей дате', () => {
  const a = app({ entries: [entry('a', '2024-01-01', 'Яблоня'), entry('b', '2024-01-05', 'Азалия')], taskSettings: { 'яблоня': { interval: 30 }, 'азалия': { interval: 1 } } });
  const first = () => a.element('list').innerHTML.indexOf('data-key="яблоня"') < a.element('list').innerHTML.indexOf('data-key="азалия"');
  a.element('sortTasks').value = 'oldest'; a.render(); assert.equal(first(), true);
  a.element('sortTasks').value = 'name'; a.render(); assert.equal(first(), false);
  a.element('sortTasks').value = 'next'; a.render(); assert.equal(first(), false);
});

test('история группируется по месяцам, статус сохранения отличает успех от ошибки', async () => {
  const a = app({ entries: [entry('a', '2024-01-01'), entry('b', '2024-01-05'), entry('c', '2024-02-01')] });
  a.openHistory('полить цветы');
  assert.match(a.element('histList').innerHTML, /январь 2024.*2 выполнения/);
  assert.match(a.element('histList').innerHTML, /февраль 2024.*1 выполнение/);
  await a.click('markTaskBtn');
  assert.match(a.element('taskSaveStatus').textContent, /Сохранено на этом устройстве/);
  a.failWrites(); await a.click('markTaskBtn');
  assert.match(a.element('taskSaveStatus').textContent, /Не удалось подтвердить/);
});

// ---------- теги ----------
const plain = x => JSON.parse(JSON.stringify(x));
const pick = (attr, value) => ({ target: { closest: sel => sel === `[${attr}]` ? { dataset: { [attr.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())]: value } } : null } });
const tagged = () => ({
  version: 2,
  tags: [{ id: 'g1', name: 'Красота', color: '#b9506d' }, { id: 'g2', name: 'Уборка', color: '#4f7fa8' }],
  taskSettings: { 'чистка лица': { archived: false, interval: null, tags: ['g1'] }, 'помыла холодильник': { archived: false, interval: null, tags: ['g2', 'gone'] } },
  entries: [entry('a', '2024-01-01', 'Чистка лица'), entry('b', '2024-01-02', 'Помыла холодильник'), entry('c', '2024-01-03', 'Полить цветы')],
});

test('теги: проверка данных отбрасывает ссылки на несуществующие теги и не принимает повторы', () => {
  const a = app();
  const data = a.validateData(tagged());
  assert.deepEqual(plain(data.taskSettings['помыла холодильник'].tags), ['g2']);
  assert.equal(data.tags.length, 2);
  assert.throws(() => a.validateData({ entries: [], tags: [{ id: 'x', name: 'Уборка' }, { id: 'y', name: ' уборка ' }] }));
  assert.throws(() => a.validateData({ entries: [], tags: 'Уборка' }));
});

test('теги: фильтр списка показывает только дела с тегом и «без тега»', () => {
  const a = app(tagged());
  a.element('tagFilter').handlers.click(pick('data-filter', 'g2'));
  assert.match(a.element('list').innerHTML, /Помыла холодильник/);
  assert.doesNotMatch(a.element('list').innerHTML, /Чистка лица|Полить цветы/);
  a.element('tagFilter').handlers.click(pick('data-filter', 'none'));
  assert.match(a.element('list').innerHTML, /Полить цветы/);
  assert.doesNotMatch(a.element('list').innerHTML, /Помыла холодильник/);
  a.element('tagFilter').handlers.click(pick('data-filter', ''));
  assert.match(a.element('list').innerHTML, /Чистка лица/);
});

test('теги: новое дело получает выбранные теги, существующее — не меняется', async () => {
  const a = app(tagged());
  a.openAdd('2024-02-01', 'Помыла голову');
  assert.equal(a.element('addTags').hidden, false);
  await a.element('addTagChips').handlers.click(pick('data-add-tag', 'g1'));
  await a.click('saveBtn');
  assert.deepEqual(plain(a.tasks().find(t => t.key === 'помыла голову').settings.tags), ['g1']);
  assert.deepEqual(JSON.parse(a.stored()).taskSettings['помыла голову'].tags, ['g1']);
  a.openAdd('2024-02-02', 'Чистка лица');
  assert.equal(a.element('addTags').hidden, true);
});

test('теги: переключение в карточке дела сохраняется', async () => {
  const a = app(tagged());
  a.openHistory('полить цветы');
  await a.element('taskTagChips').handlers.click(pick('data-task-tag', 'g2'));
  assert.deepEqual(JSON.parse(a.stored()).taskSettings['полить цветы'].tags, ['g2']);
  await a.element('taskTagChips').handlers.click(pick('data-task-tag', 'g2'));
  assert.deepEqual(JSON.parse(a.stored()).taskSettings['полить цветы'].tags, []);
});

test('теги: удаление тега снимает его с дел, отмена возвращает', async () => {
  const a = app(tagged());
  await a.element('tagManager').handlers.click(pick('data-delete-tag', 'g1'));
  assert.equal(a.state().tags.some(g => g.id === 'g1'), false);
  assert.deepEqual(plain(a.tasks().find(t => t.key === 'чистка лица').settings.tags), []);
  assert.equal(a.state().entries.length, 3);
  await a.click('toastUndo');
  assert.deepEqual(plain(a.tasks().find(t => t.key === 'чистка лица').settings.tags), ['g1']);
});

test('теги: импорт сопоставляет теги по названию и добавляет новые', async () => {
  const a = app({ version: 2, tags: [{ id: 'mine', name: 'уборка', color: '#4f7fa8' }], entries: [entry('x', '2024-01-05', 'Пылесос')], taskSettings: {} });
  await a.import(tagged());
  const st = a.state();
  assert.equal(st.tags.length, 2);
  assert.equal(st.tags.find(g => g.name === 'уборка').id, 'mine');
  assert.deepEqual(plain(st.taskSettings['помыла холодильник'].tags), ['mine']);
  assert.equal(st.taskSettings['чистка лица'].tags.length, 1);
  assert.equal(st.tags.find(g => g.id === st.taskSettings['чистка лица'].tags[0]).name, 'Красота');
});

test('теги попадают в резервную копию', async () => {
  const a = app(tagged());
  await a.click('exportBtn');
  const saved = JSON.parse(await a.downloads.at(-1).text());
  assert.equal(saved.tags.length, 2);
  assert.deepEqual(saved.taskSettings['чистка лица'].tags, ['g1']);
});

// ---------- кольца, список, карточка ----------
const ago = (a, n) => { const d = a.today(); d.setDate(d.getDate() - n); return a.toISO(d); };
const ringsData = a => ({ version: 2, tags: [{ id: 'g1', name: 'Красота', color: '#C2416B' }],
  taskSettings: { 'ботокс': { archived: false, interval: 90, tags: ['g1'] } },
  entries: [entry('b1', ago(a, 52), 'Ботокс'), entry('b2', ago(a, 140), 'Ботокс'),
    entry('h1', ago(a, 64), 'Холодильник'), entry('h2', ago(a, 94), 'Холодильник'), entry('h3', ago(a, 124), 'Холодильник'),
    entry('c1', ago(a, 5), 'Цветы')] });

test('кольцо: основа — интервал, иначе обычный ритм, иначе «не известен»', () => {
  const probe = app(); const a = app(ringsData(probe));
  const by = key => a.ringInfo(a.tasks().find(t => t.key === key));
  assert.equal(by('ботокс').basis, 90); assert.equal(by('ботокс').fromInterval, true);
  assert.equal(by('ботокс').state, 'ok'); assert.equal(by('ботокс').left, 38);
  assert.equal(by('холодильник').basis, 30); assert.equal(by('холодильник').state, 'due');
  assert.equal(by('цветы').state, 'none');
});

test('главный экран: кольца по полкам тегов, переключатель на список запоминается', () => {
  const probe = app(); const a = app(ringsData(probe));
  a.setView('list');
  assert.match(a.element('list').innerHTML, /class="shelf-head"><h2>Красота<\/h2>/);
  assert.match(a.element('list').innerHTML, /<h2>Без тега<\/h2>/);
  assert.match(a.element('list').innerHTML, /ring-card" data-key="ботокс"/);
  assert.match(a.element('statusPills').innerHTML, /1 пора/);
  a.setDisplay('list');
  assert.match(a.element('list').innerHTML, /class="glist"/);
  assert.match(a.element('list').innerHTML, /Красота · через 38 дней/);
  assert.match(a.element('list').innerHTML, /пора · раз в 30 дн\./);
  assert.match(a.element('list').innerHTML, /<b>52<\/b><span>дня назад<\/span>/);
});

test('карточка дела: круг года, плитки и блоки инфографики', () => {
  const probe = app(); const a = app(ringsData(probe));
  a.openHistory('ботокс');
  assert.match(a.element('taskDial').innerHTML, /90 д<\/b><span>интервал/);
  assert.match(a.element('taskDial').innerHTML, /до срока 38 дней/);
  const html = a.element('taskStats').innerHTML;
  // прогноз по ритму — в мини-календаре, отдельного блока больше нет
  assert.doesNotMatch(html, /Дальше по ритму|Попадаешь в ритм|В какие дни недели|Год к году/);
  assert.match(html, /Следующий раз — <b>/);
  assert.match(html, /через 38 дней/);
  assert.match(html, /data-ics="[0-9-]+,[0-9-]+,[0-9-]+"/);
  a.openHistory('цветы');
  assert.match(a.element('taskStats').innerHTML, /отметь дело в три разных дня/);
});

test('лейблы «пора / скоро / в порядке» фильтруют дела, повторное нажатие снимает фильтр', () => {
  const probe = app(); const a = app(ringsData(probe));
  a.setView('list'); a.setDisplay('list');
  const pills = a.element('statusPills');
  assert.match(pills.innerHTML, /data-status="due"[^>]*>.*1 пора/);
  const tap = key => pills.handlers.click({ target: { closest: () => ({ dataset: { status: key } }) } });
  tap('due');
  assert.match(a.element('list').innerHTML, /Холодильник/);
  assert.doesNotMatch(a.element('list').innerHTML, /Ботокс|Цветы/);
  assert.match(pills.innerHTML, /class="pill due on"/);
  tap('ok');
  assert.match(a.element('list').innerHTML, /Ботокс/);
  assert.match(a.element('list').innerHTML, /Цветы/);
  assert.doesNotMatch(a.element('list').innerHTML, /Холодильник/);
  tap('ok');
  assert.match(a.element('list').innerHTML, /Холодильник/);
  assert.match(a.element('list').innerHTML, /Ботокс/);  tap('due');
  assert.match(pills.innerHTML, /data-status="" aria-label="Сбросить фильтры и показать все дела \(3\)">✕ Сбросить</);
  tap('');
  assert.match(a.element('list').innerHTML, /Ботокс/);
  assert.match(a.element('list').innerHTML, /Цветы/);
  assert.doesNotMatch(pills.innerHTML, /Сбросить/);
  // «Сбросить» снимает и фильтр по тегу
  a.element('tagFilter').handlers.click({ target: { closest: () => ({ dataset: { filter: 'g1' } }) } });
  assert.doesNotMatch(a.element('list').innerHTML, /Холодильник/);
  assert.match(pills.innerHTML, /Сбросить/);
  tap('');
  assert.match(a.element('list').innerHTML, /Холодильник/);
  // повторное нажатие на тег тоже снимает фильтр
  a.element('tagFilter').handlers.click({ target: { closest: () => ({ dataset: { filter: 'g1' } }) } });
  a.element('tagFilter').handlers.click({ target: { closest: () => ({ dataset: { filter: 'g1' } }) } });
  assert.match(a.element('list').innerHTML, /Холодильник/);
});

test('дело без ритма: кольцо приглушённым цветом тега, без тега — серое', () => {
  const probe = app(); const data = ringsData(probe);
  data.taskSettings['цветы'] = { archived: false, interval: null, tags: ['g1'] };
  data.entries.push(entry('z1', ago(probe, 3), 'Пылесос'));
  const a = app(data);
  a.setView('list'); a.setDisplay('list');
  const html = a.element('list').innerHTML;
  assert.match(html, /data-key="цветы"[\s\S]*?stroke="#C2416B" stroke-opacity=".38"/);
  assert.match(html, /data-key="пылесос"[\s\S]*?stroke="#C9CEDA"/);
});

test('файл для Календаря: событие на весь день на каждую дату', async () => {
  const a = app();
  const text = await a.icsFile('Ботокс; лицо', ['2027-01-04', '2027-04-04']).text();
  assert.match(text, /^BEGIN:VCALENDAR\r\n/);
  assert.equal(text.match(/BEGIN:VEVENT/g).length, 2);
  assert.match(text, /DTSTART;VALUE=DATE:20270104\r\nDTEND;VALUE=DATE:20270105/);
  assert.ok(text.includes('SUMMARY:Ботокс\\; лицо'));
});

// ---------- календарь: год по кругу ----------
const yearSeed = () => ({ version: 2,
  tags: [{ id: 'g1', name: 'Красота', color: '#C2416B' }, { id: 'g2', name: 'Уборка', color: '#2F6FB0' }],
  taskSettings: { 'чистка лица': { archived: false, interval: null, tags: ['g1'] }, 'помыла полы': { archived: false, interval: null, tags: ['g2'] } },
  entries: [entry('a', '2026-11-10', 'Чистка лица'), entry('b', '2026-11-21', 'Помыла полы'), entry('c', '2026-03-02', 'Чистка лица'),
    entry('d', '2026-11-22', 'Полила цветы'), entry('e', '2025-07-01', 'Помыла полы')] });

test('год по кругу: орбиты по тегам, дела без тега — на «Другое», счёт отметок за год', () => {
  const a = app(yearSeed());
  a.setView('cal'); a.setCalMode('year');
  const html = a.element('yearDial').innerHTML;
  assert.match(html, />4<\/text>/);               // 4 отметки в текущем году (2026), запись 2025 не считается
  assert.match(html, /отметки в 2026/);
  assert.equal((html.match(/r="5"/g) || []).length, 4);
  const legend = a.element('yearLegend').innerHTML;
  assert.match(legend, /Красота <b>2<\/b>/);
  assert.match(legend, /Уборка <b>1<\/b>/);
  assert.match(legend, /Другое <b>1<\/b>/);
});

test('год по кругу: выбор месяца показывает список, тег в легенде скрывает орбиту', () => {
  const a = app(yearSeed());
  a.setView('cal'); a.setCalMode('year');
  a.element('yearDial').handlers.click({ target: { closest: () => ({ dataset: { ymonth: '10' } }) } });
  const month = a.element('yearMonth').innerHTML;
  assert.match(month, /Ноябрь 2026/);
  assert.match(month, /22 ноя, вс.*Полила цветы/s);
  assert.match(month, /Помыла полы/);
  assert.doesNotMatch(month, /2 мар/);
  assert.match(a.element('yearDial').innerHTML, /в ноябре/);
  a.element('yearLegend').handlers.click({ target: { closest: () => ({ dataset: { orbit: 'g1' } }) } });
  assert.doesNotMatch(a.element('yearMonth').innerHTML, /Чистка лица/);
  assert.match(a.element('yearLegend').innerHTML, /data-orbit="g1"[^>]*aria-pressed="false"/);
  a.element('yearMonth').handlers.click({ target: { closest: sel => sel === '[data-allyear]' ? {} : null } });
  assert.match(a.element('yearMonth').innerHTML, /Нажми на месяц/);
});

test('год по кругу: больше четырёх тегов — первые три свои орбиты, остальные на «Другое»', () => {
  const tagsList = ['А', 'Б', 'В', 'Г', 'Д'].map((n, i) => ({ id: 't' + i, name: n, color: '#123456' }));
  const settings = {}, list = [];
  tagsList.forEach((g, i) => { settings['дело ' + i] = { archived: false, interval: null, tags: [g.id] }; list.push(entry('x' + i, '2026-01-0' + (i + 1), 'Дело ' + i)); });
  const a = app({ version: 2, tags: tagsList, taskSettings: settings, entries: list });
  const { orbits } = a.orbitsFor(a.tasks());
  assert.equal(orbits.map(o => o.name).join(','), 'А,Б,В,Другое');
});

test('«Мой» круг года: у того, кто уже пользовался, сохраняется прежний круг', () => {
  const a = app({ entries: [entry('old', '2024-01-01')] });
  assert.equal(a.storage('kakdavno.myDial'), JSON.stringify([0, 0.6, 1.2, 1.8, 2.4, 3, 4, 5, 6, 8, 9, 10.5, 12]));
  const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-9, `${x} ≈ ${y}`);
  const b = m => [...a.monthHours(2026, m, 'mine')];
  near(b(0)[0], 0); near(b(4)[1], 3);        // январь–май: 12–3
  near(b(5)[0], 3); near(b(7)[1], 6);        // лето: 3–6
  near(b(8)[0], 6); near(b(8)[1], 8);        // сентябрь: 6–8
  near(b(9)[0], 8); near(b(9)[1], 9);        // октябрь: 8–9
  near(b(10)[1], 10.5); near(b(11)[1], 12);  // ноябрь 9–10:30, декабрь 10:30–12
  // середина июня (15 из 30 дней) — около 3:30
  near(a.yearHour('2026-06-15', 'mine'), 3 + 14.5 / 30);
  // «Точный» — пропорционально дню года
  near(a.yearHour('2026-07-02', 'exact'), (182 + 0.5) / 365 * 12);
});

test('переключатель «Мой / Точный» меняет круг и запоминается', () => {
  const a = app(yearSeed());
  a.setView('cal'); a.setCalMode('year');
  assert.match(a.element('yearDial').innerHTML, /Мой круг года/);
  assert.match(a.element('yearDial').innerHTML, />Сентябрь</);
  a.element('scaleExact').handlers.click();
  assert.match(a.element('yearDial').innerHTML, /Год по кругу/);
  assert.doesNotMatch(a.element('yearDial').innerHTML, />Сентябрь</);
});

// ---------- облако: мгновенный запуск из сохранённой копии ----------
test('облако: при запуске сразу видны прошлые дела, свежие подтягиваются; выход удаляет копию', async () => {
  const server = backend();
  const first = app({ entries: [] }, server);
  await first.login();
  first.openAdd('2024-01-02', 'Облачное дело'); await first.click('saveBtn');
  const cache = first.storage('kakdavno.cloudCache');
  assert.ok(cache && cache.includes('Облачное дело'));

  // второй запуск: сессия есть, но ответ облака ещё не пришёл
  let release; const gate = new Promise(r => { release = r; });
  server.restoreSession = () => true;
  const realLoad = server.load; server.load = async () => { await gate; return realLoad(); };
  const second = app({ entries: [] }, server, { 'kakdavno.mode': 'cloud', 'kakdavno.cloudCache': cache });
  assert.equal(second.state().entries.length, 1);          // копия показана сразу
  assert.equal(second.state().cloudReady, false);          // но менять её пока нельзя
  assert.match(second.element('storageStatus').textContent, /обновляю/);
  release(); await new Promise(r => setImmediate(r));
  assert.equal(second.state().cloudReady, true);
  assert.equal(second.state().entries.length, 1);

  await second.click('localModeBtn');
  assert.equal(second.storage('kakdavno.cloudCache'), undefined);
});

test('облако: без связи остаётся сохранённая копия, без копии — «Загружаю», а не «Пока пусто»', async () => {
  const server = backend(); server.restoreSession = () => true; server.fail = true;
  const cache = JSON.stringify({ savedAt: 1, data: { version: 2, entries: [entry('c1', '2024-01-01', 'Из копии')], taskSettings: {}, tags: [] } });
  const a = app({ entries: [] }, server, { 'kakdavno.mode': 'cloud', 'kakdavno.cloudCache': cache });
  await new Promise(r => setImmediate(r));
  assert.equal(a.state().entries.length, 1);
  assert.match(a.element('storageStatus').textContent, /нет связи/);

  let release; const gate = new Promise(r => { release = r; });
  const slow = backend(); slow.restoreSession = () => true; slow.load = async () => { await gate; throw Error('Сеть недоступна'); };
  const b = app({ entries: [] }, slow, { 'kakdavno.mode': 'cloud' });
  assert.match(b.element('list').innerHTML, /Загружаю дела из облака/);
  release(); await new Promise(r => setImmediate(r));
  assert.match(b.element('list').innerHTML, /Облачная история не загружена/);
});

test('«＋» у полки тега: запись сразу с этим тегом, в подсказках сначала дела этого тега', async () => {
  const probe = app(); const a = app(ringsData(probe));
  a.setView('list'); a.setDisplay('rings');
  assert.match(a.element('list').innerHTML, /data-shelf-tag="g1"/);
  assert.match(a.element('list').innerHTML, /data-shelf-tag=""/);
  await a.element('list').handlers.click({ target: { closest: sel => sel === '[data-shelf-tag]' ? { dataset: { shelfTag: 'g1' } } : null } });
  assert.equal(a.element('addTitle').textContent, 'Что сделала · Красота');
  assert.match(a.element('suggest').innerHTML, /^<button class="chip" data-name="Ботокс">/);
  a.element('nameInput').value = 'Маникюр';
  a.element('nameInput').handlers.input();
  await a.click('saveBtn');
  assert.equal(a.tasks().find(t => t.key === 'маникюр').settings.tags.join(), 'g1');
  // с полки «Без тега» — без тега и с обычным заголовком
  await a.element('list').handlers.click({ target: { closest: sel => sel === '[data-shelf-tag]' ? { dataset: { shelfTag: '' } } : null } });
  assert.equal(a.element('addTitle').textContent, 'Что сделала?');
});

// ---------- комментарии к отметкам ----------
test('комментарий к отметке: из карточки и из «＋», виден в истории, правится и не мешает общей истории', async () => {
  const a = app({ version: 2, entries: [entry('z1', '2026-11-01', 'Заправка')] });
  a.openHistory('заправка');
  a.element('taskDateInput').value = '2026-11-20';
  a.element('taskNoteInput').value = '  20 л ';
  await a.click('markTaskBtn');
  assert.equal(a.element('taskNoteInput').value, '');
  a.openAdd('2026-11-28', 'заправка');
  a.element('noteInput').value = '50 л';
  await a.click('saveBtn');
  const notes = a.state().entries.filter(e => e.name === 'Заправка').map(e => e.note || '').sort().join('|');
  assert.equal(notes, '|20 л|50 л');
  assert.equal(a.tasks().length, 1);                                   // одна общая история
  a.openHistory('заправка');
  assert.match(a.element('histList').innerHTML, /class="entry-note">50 л</);
  assert.match(a.element('histList').innerHTML, /class="entry-note">20 л</);
  assert.match(JSON.parse(a.stored()).entries.map(e => e.note || '').join(','), /50 л/);
  // правка комментария через «Изменить»
  const id = a.state().entries.find(e => e.note === '20 л').id;
  await a.element('histList').handlers.click({ target: { closest: sel => sel === '[data-edit]' ? { dataset: { edit: id } } : null } });
  assert.equal(a.element('noteInput').value, '20 л');
  a.element('noteInput').value = '';
  await a.click('saveBtn');
  assert.equal(a.state().entries.find(e => e.id === id).note, undefined);
});

test('комментарий: проверка данных и показ в списке месяца', () => {
  const a = app();
  assert.throws(() => a.validateData({ entries: [{ name: 'Дело', date: '2024-01-01', note: 'x'.repeat(501) }] }));
  assert.equal(a.validateData({ entries: [{ name: 'Дело', date: '2024-01-01', note: '   ' }] }).entries[0].note, undefined);
  const b = app({ version: 2, entries: [entry('m1', '2026-11-10', 'Заправка'), { ...entry('m2', '2026-11-20', 'Заправка'), note: '50 л' }] });
  b.setView('cal'); b.setCalMode('year');
  b.element('yearDial').handlers.click({ target: { closest: () => ({ dataset: { ymonth: '10' } }) } });
  assert.match(b.element('yearMonth').innerHTML, /Заправка<span class="mnote">50 л<\/span>/);
});

test('комментарий в карточке не переезжает в другие дела, черновик у каждого дела свой', async () => {
  const a = app({ version: 2, entries: [entry('a1', '2026-11-01', 'Заправка'), entry('b1', '2026-11-02', 'Чистка лица')] });
  a.openHistory('заправка');
  a.element('taskNoteInput').value = '20 л'; a.element('taskNoteInput').handlers.input();
  a.openHistory('чистка лица');
  assert.equal(a.element('taskNoteInput').value, '');
  a.openHistory('заправка');
  assert.equal(a.element('taskNoteInput').value, '20 л');
  a.element('taskDateInput').value = '2026-11-20';
  await a.click('markTaskBtn');
  a.openHistory('заправка');
  assert.equal(a.element('taskNoteInput').value, '');
  const withNotes = a.state().entries.filter(e => e.note).map(e => `${e.name}:${e.note}`).join();
  assert.equal(withNotes, 'Заправка:20 л');
});

test('кольцо: тёмная часть — сколько прошло, светлая — сколько осталось', () => {
  const probe = app(); const a = app(ringsData(probe));
  const botox = a.ringInfo(a.tasks().find(t => t.key === 'ботокс'));   // прошло 52 из 90
  assert.ok(Math.abs(botox.frac - 52 / 90) < 1e-9);
  const fridge = a.ringInfo(a.tasks().find(t => t.key === 'холодильник'));   // 64 из 30 — пора, кольцо полное
  assert.equal(fridge.frac, 1);
  assert.equal(fridge.state, 'due');
});

test('мини-календарь: прогнозные дни по ритму пунктиром, прошедшие — зелёным', () => {
  const probe = app();
  const iso = n => { const d = probe.today(); d.setDate(d.getDate() + n); return probe.toISO(d); };
  const a = app({ version: 2, taskSettings: { 'заправка': { archived: false, interval: 7, tags: [] } },
    entries: [entry('z1', iso(-3), 'Заправка')] });
  a.openHistory('заправка');
  assert.match(a.element('taskStats').innerHTML, /через 4 дня/);
  const month = iso => iso.slice(0, 7);
  const show = when => {   // листаем мини-календарь к месяцу нужной даты
    while (!a.element('taskStats').innerHTML.includes(`aria-label="${probe.fmtDate(when)}:`)) {
      const dir = month(when) > month(probe.toISO(probe.today())) ? '1' : '-1';
      a.element('taskStats').handlers.click({ target: { closest: sel => sel === '[data-month]' ? { dataset: { month: dir } } : null } });
    }
    return a.element('taskStats').innerHTML;
  };
  assert.match(show(iso(4)), new RegExp(`class="[^"]*planned[^"]*" aria-label="${probe.fmtDate(iso(4))}: по ритму"`));
  a.openHistory('заправка');
  assert.match(show(iso(-3)), new RegExp(`class="marked[^"]*" aria-label="${probe.fmtDate(iso(-3))}: 1 выполнение"`));
});

test('конструктор круга: сохранённые границы применяются, испорченные — игнорируются', () => {
  const equal = Array.from({ length: 13 }, (_, i) => i);
  const a = app({ entries: [] }, null, { 'kakdavno.myDial': JSON.stringify(equal) });
  assert.equal(JSON.stringify([...a.monthHours(2026, 5, 'mine')]), '[5,6]');
  // сдвинутое начало года: январь начинается в 11:00
  const shifted = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
  const s = app({ entries: [] }, null, { 'kakdavno.myDial': JSON.stringify(shifted) });
  assert.equal(JSON.stringify([...s.monthHours(2026, 0, 'mine')]), '[11,12]');
  const bad = app({ entries: [] }, null, { 'kakdavno.myDial': '[0,5,1,2,3,4,5,6,7,8,9,10,12]' });
  assert.equal(JSON.stringify([...bad.monthHours(2026, 8, 'mine')]), '[8,9]');   // испорченный → ровный круг
});

test('из календаря можно открыть дело', () => {
  const a = app();
  const date = a.toISO(a.today());
  const b = app({ entries: [entry('a', date)] });
  b.setView('cal');
  assert.match(b.element('dayPanel').innerHTML, /data-open-key="полить цветы"/);
  b.element('dayPanel').handlers.click({ target: { closest: sel => sel === '[data-open-key]' ? { dataset: { openKey: 'полить цветы' } } : null } });
  assert.match(b.element('histTitle').textContent, /олить цветы/i);
});

test('новый человек получает ровный круг; облачный круг приходит с сервера, а свой — уходит туда один раз', async () => {
  const fresh = app();
  assert.equal(JSON.stringify([...fresh.monthHours(2026, 8, 'mine')]), '[8,9]');
  assert.equal(fresh.storage('kakdavno.myDial'), undefined);
  // в облаке уже есть круг — он применяется на устройстве
  const server = backend(); server.setDial = d => { server._dial = d; };
  const orig = server.load; server.load = async () => ({ ...(await orig()), dial_supported: true, dial: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23] });
  const a = app({ entries: [] }, server);
  await a.login();
  assert.equal(JSON.stringify([...a.monthHours(2026, 0, 'mine')]), '[11,12]');
  // в облаке круга нет, а на устройстве он сохранён — отправляется в облако
  const up = backend(); const load2 = up.load; let sent = null;
  up.load = async () => ({ ...(await load2()), dial_supported: true, dial: null });
  const save2 = up.save; up.save = async (snap, rev, src) => { sent = snap.dial; const r = await save2(snap, rev, src); return { ...r, dial_supported: true, dial: snap.dial }; };
  const b = app({ entries: [entry('old', '2024-01-01')] }, up);
  await b.login();
  assert.equal(JSON.stringify(sent), JSON.stringify([0, 0.6, 1.2, 1.8, 2.4, 3, 4, 5, 6, 8, 9, 10.5, 12]));
});
