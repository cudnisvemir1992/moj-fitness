import {
  CATEGORIES, DURATION, FIELDS, allExercises, customExercise, decodeBackup, displayDate,
  emptyExercise, emptyWorkout, encodeBackup, fieldText, lastLogged, localDate,
  readField, stepField, summary, upsertWorkout, validDate
} from './model.mjs';
import {ConflictError, openDb, readSnapshot, writeSnapshot} from './storage.mjs';

const byId = id => document.getElementById(id);
const main = byId('main'), menu = byId('menu'), menuToggle = byId('menu-toggle');
const dateInput = byId('date'), library = byId('library'), search = byId('search');
const addButton = byId('add-exercise'), save = byId('save'), extras = byId('extras'), notes = byId('notes');
const custom = byId('custom'), customForm = byId('custom-form');
const confirmDialog = byId('confirm'), restoreFile = byId('restore-file');
const pages = ['workout', 'history', 'backup'];
let db, snapshot, draft, ready = false, busy = false, dirty = false;
let followsToday = true;
let expanded = '', reveal = '', beforeSearch, nextId = 0;
const categoryRows = new Map(), entryRows = new Map(), summaryRows = new Map();

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
function button(text, className, label) {
  const node = element('button', text, className);
  node.type = 'button';
  if (label) node.setAttribute('aria-label', label);
  return node;
}
const aria = (node, key, value) => node.setAttribute('aria-' + key, String(value));
function inlineMessage(id, text = '') {
  const node = byId(id);
  node.textContent = text;
  node.hidden = !text;
}
function notice(text = '', isError = false, retry = false) {
  const box = byId('feedback');
  const message = byId('message');
  message.role = isError ? 'alert' : 'status';
  message.textContent = text;
  box.classList.toggle('is-error', isError);
  box.hidden = !text;
  byId('reload-data').hidden = !retry;
}
function beforeUnload(event) {
  event.preventDefault();
  event.returnValue = '';
}
function setDirty(value) {
  if (dirty === value) return;
  dirty = value;
  if (dirty) window.addEventListener('beforeunload', beforeUnload);
  else window.removeEventListener('beforeunload', beforeUnload);
}
function menuOpen(open) {
  menu.hidden = !open;
  aria(menuToggle, 'expanded', open);
}
function catalogOpen(open) {
  library.hidden = !open;
  aria(addButton, 'expanded', open);
  addButton.textContent = open ? '− Hide exercise library' : '+ Add exercise';
}
function show(page) {
  for (const name of pages) byId(name).hidden = name !== page;
  for (const link of menu.querySelectorAll('button')) {
    if (link.dataset.page === page) aria(link, 'current', 'page');
    else link.removeAttribute('aria-current');
  }
  menuOpen(false);
  if (page === 'history') renderHistory();
}
function allowInteraction() {
  main.inert = busy || !ready;
  menuToggle.disabled = busy || !ready;
  byId('reload-data').disabled = busy;
}
function mutationError(error) {
  notice(error instanceof ConflictError ? error.message : 'Could not save on this device. Your existing saved data is unchanged.',
    true, error instanceof ConflictError);
}
async function commit(data, revision = snapshot.revision) {
  if (busy || !ready) return false;
  busy = true;
  allowInteraction();
  try {
    snapshot = await writeSnapshot(db, revision, data);
    notice();
    return true;
  } catch (error) {
    mutationError(error);
    return false;
  } finally {
    busy = false;
    allowInteraction();
  }
}
function newDraft(date) {
  const workout = snapshot.data.workouts.find(item => item.date === date) || emptyWorkout(date);
  draft = {
    date,
    entries: workout.exercises.map(item => ({
      exerciseId: item.exerciseId, values: FIELDS.map(spec => fieldText(item[spec.key], spec))
    })),
    duration: fieldText(workout.durationMinutes, DURATION),
    notes: workout.notes
  };
  dateInput.value = date;
  expanded = ''; reveal = '';
  extras.open = false;
  setDirty(false);
  inlineMessage('workout-error');
  renderWorkout();
}
function exerciseName(id) {
  return entryRows.get(id)?.exercise.name || id;
}
const hasMetrics = exercise => exercise.categoryId !== 'cardio';
function changeDate(date) {
  if (date === draft.date) {
    followsToday = date === localDate();
    show('workout');
    return true;
  }
  if (dirty && !window.confirm('Change the workout date? Unsaved changes to the current workout will be discarded.')) {
    dateInput.value = draft.date;
    return false;
  }
  followsToday = date === localDate();
  newDraft(date);
  show('workout');
  return true;
}
function resumeToday() {
  // Do not disturb manual dates, pending edits, saves, confirmations, or an
  // unfinished date selection. This only replaces the in-memory clean draft.
  if (document.visibilityState !== 'visible' || !ready || busy || dirty ||
      !followsToday || !draft || confirmDialog.open || dateInput.value !== draft.date) return;
  const today = localDate();
  if (draft.date !== today) newDraft(today);
}
function makeStepper(spec, value, onChange, duration = false) {
  const group = element('div', null, duration ? 'duration' : 'metric');
  const label = element('label', spec.label), input = element('input');
  const control = element('div', null, 'stepper');
  input.id = 'numeric-' + ++nextId;
  label.htmlFor = input.id;
  input.type = 'text';
  input.inputMode = spec.decimal ? 'decimal' : 'numeric';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = 32;
  input.value = value;
  if (duration) input.placeholder = '—';
  const suffix = spec.decimal ? ' by 2.5 kg' : '';
  const decrease = button('−', null, 'Decrease ' + spec.label.toLowerCase() + suffix);
  const increase = button('+', null, 'Increase ' + spec.label.toLowerCase() + suffix);
  function update() {
    const value = readField(input.value, spec);
    aria(input, 'invalid', value === undefined);
    aria(decrease, 'disabled', value == null);
    aria(increase, 'disabled', value === undefined);
  }
  function adjust(direction) {
    const next = stepField(input.value, spec, direction);
    if (next === input.value) return;
    input.value = next;
    update();
    onChange(next);
  }
  decrease.addEventListener('click', () => adjust(-1));
  increase.addEventListener('click', () => adjust(1));
  input.addEventListener('input', () => { update(); onChange(input.value); });
  update();
  control.append(decrease, input, increase);
  group.append(label, control);
  return group;
}
function draftSummary(item) {
  return summary(Object.fromEntries(FIELDS.map((spec, i) => [spec.key, readField(item.values[i], spec)])));
}
function updateNumber(item, index, value) {
  item.values[index] = value;
  setDirty(true);
  const text = summaryRows.get(item.exerciseId);
  if (text) {
    text.textContent = draftSummary(item);
    text.hidden = !text.textContent;
  }
  inlineMessage('workout-error');
}
function renderSummary() {
  const count = draft.entries.length;
  const editing = snapshot.data.workouts.some(item => item.date === draft.date);
  byId('count').textContent = count ? count + (count === 1 ? ' exercise' : ' exercises') : '';
  byId('catalog-count').textContent = count + ' selected';
  byId('empty-workout').hidden = !!count;
  byId('editing').hidden = !editing;
  save.textContent = editing ? 'Save changes' : 'Save workout';
  save.disabled = !count;
  summaryRows.clear();
  byId('selected').replaceChildren(...draft.entries.map((item, index) => {
    const id = item.exerciseId, exercise = entryRows.get(id).exercise, name = exercise.name;
    const row = element('li', null, 'row unit');
    const edit = button('', 'summary', (hasMetrics(exercise) ? 'Edit ' : 'Show ') + name + ' in exercise library');
    const text = element('small', draftSummary(item));
    text.id = 'selected-metrics-' + id;
    text.hidden = !text.textContent;
    aria(edit, 'describedby', text.id);
    edit.append(element('span', name), text);
    edit.addEventListener('click', () => selectExercise(id, true));
    const remove = button('×', 'icon', 'Remove ' + name);
    remove.addEventListener('click', () => {
      draft.entries.splice(index, 1);
      if (expanded === id) expanded = '';
      if (reveal === id) reveal = '';
      setDirty(true);
      inlineMessage('workout-error');
      renderSummary();
      renderPins();
      updateCatalog();
      filterCatalog();
      (byId('selected').querySelectorAll('.summary')[index] || addButton).focus({preventScroll: true});
      byId('announcement').textContent = name + ' removed.';
    });
    row.append(edit, remove);
    summaryRows.set(id, text);
    return row;
  }));
}
async function pin(id, refocus) {
  const pinned = snapshot.data.pinnedIds;
  const wasPinned = pinned.includes(id);
  const pinnedIds = wasPinned ? pinned.filter(value => value !== id) : [...pinned, id];
  if (!await commit({...snapshot.data, pinnedIds})) return;
  renderPins();
  updateCatalog();
  if (refocus === 'catalog') entryRows.get(id).star.focus({preventScroll: true});
  else addButton.focus({preventScroll: true});
  byId('announcement').textContent = exerciseName(id) + (wasPinned ? ' unpinned.' : ' pinned.');
}
function renderPins() {
  const pinned = snapshot.data.pinnedIds;
  const chosen = new Set(draft.entries.map(item => item.exerciseId));
  byId('no-pins').hidden = !!pinned.length;
  byId('pins').replaceChildren(...pinned.map(id => {
    const exercise = entryRows.get(id).exercise, name = exercise.name, selected = chosen.has(id);
    const row = element('li', null, 'row');
    const select = button((selected ? '✓ ' : '+ ') + name, 'pick', (selected ? (hasMetrics(exercise) ? 'Edit ' : 'Show ') : 'Add ') + name);
    const star = button('★', 'icon', 'Unpin ' + name);
    select.addEventListener('click', () => selectExercise(id, true));
    star.addEventListener('click', () => pin(id, 'pins'));
    row.append(select, star);
    return row;
  }));
}
function buildCatalog() {
  const alreadyOpen = new Set([...categoryRows].filter(([, node]) => node.open).map(([id]) => id));
  categoryRows.clear();
  entryRows.clear();
  const fragment = document.createDocumentFragment();
  const exercises = allExercises(snapshot.data);
  for (const category of CATEGORIES) {
    const section = element('details', null, 'category');
    section.open = alreadyOpen.has(category.id);
    section.append(element('summary', category.name));
    categoryRows.set(category.id, section);
    for (const exercise of exercises.filter(item => item.categoryId === category.id)) {
      const id = exercise.id, name = exercise.name;
      const container = element('div'), row = element('div', null, 'row');
      const select = button('', 'pick');
      const check = element('span', null, 'check'), arrow = element('span', null, 'chevron');
      aria(check, 'hidden', true);
      aria(arrow, 'hidden', true);
      select.append(check, element('span', name), arrow);
      select.addEventListener('click', () => selectExercise(id));
      const star = button('☆', 'icon');
      star.addEventListener('click', () => pin(id, 'catalog'));
      row.append(select, star);
      container.append(row);
      const editor = hasMetrics(exercise) ? element('div', null, 'editor') : null;
      if (editor) {
        editor.id = 'editor-' + id;
        aria(select, 'controls', editor.id);
        editor.hidden = true;
        container.append(editor);
      }
      section.append(container);
      entryRows.set(id, {exercise, container, select, check, arrow, star, editor});
    }
    fragment.append(section);
  }
  byId('categories').replaceChildren(fragment);
}
function updateCatalog() {
  const chosen = new Map(draft.entries.map(item => [item.exerciseId, item]));
  for (const [id, view] of entryRows) {
    const {exercise, select, check, arrow, star, editor} = view;
    const item = chosen.get(id), open = !!editor && expanded === id && !!item;
    check.textContent = item ? '✓' : '';
    arrow.textContent = editor && item ? (open ? '⌃' : '⌄') : '';
    aria(select, 'pressed', !!item);
    if (editor) aria(select, 'expanded', open);
    aria(select, 'label', editor ? (open ? 'Collapse ' : item ? 'Edit ' : 'Add ') + exercise.name : exercise.name);
    const pinned = snapshot.data.pinnedIds.includes(id);
    star.textContent = pinned ? '★' : '☆';
    aria(star, 'pressed', pinned);
    aria(star, 'label', (pinned ? 'Unpin ' : 'Pin ') + exercise.name);
    if (!editor) continue;
    editor.hidden = !open;
    if (open && view.rendered !== item) {
      const fields = element('div', null, 'metrics');
      FIELDS.forEach((spec, i) => fields.append(makeStepper(spec, item.values[i], value => updateNumber(item, i, value))));
      const last = lastLogged(snapshot.data, draft.date, id);
      editor.replaceChildren(...(last ? [element('p', 'Last logged: ' + last, 'muted')] : []), fields);
      view.rendered = item;
    } else if (!open && view.rendered) {
      editor.replaceChildren();
      view.rendered = null;
    }
  }
}
function filterCatalog() {
  const query = search.value.trim().toLowerCase();
  if (query && !beforeSearch) beforeSearch = new Map([...categoryRows].map(([id, node]) => [id, node.open]));
  if (!query && beforeSearch) {
    for (const [id, node] of categoryRows) node.open = beforeSearch.get(id) || false;
    beforeSearch = null;
  }
  let total = 0;
  for (const category of CATEGORIES) {
    let count = 0;
    const section = categoryRows.get(category.id);
    for (const [id, {exercise, container}] of entryRows) {
      if (exercise.categoryId !== category.id) continue;
      container.hidden = id !== reveal && !((category.name + ' ' + exercise.name).toLowerCase().includes(query));
      if (!container.hidden) count++;
    }
    section.hidden = count === 0;
    if (query && count) section.open = true;
    total += count;
  }
  byId('no-match').hidden = !query || total > 0;
}
function selectExercise(id, shortcut = false) {
  const view = entryRows.get(id);
  if (!draft.entries.some(item => item.exerciseId === id)) {
    // Re-adding cardio on the same date must not discard its saved, uneditable metrics.
    const saved = !view.editor && snapshot.data.workouts.find(workout => workout.date === draft.date)
      ?.exercises.find(item => item.exerciseId === id);
    draft.entries.push({exerciseId: id, values: FIELDS.map(spec => fieldText(saved ? saved[spec.key] : null, spec))});
    setDirty(true);
    renderSummary();
    renderPins();
    byId('announcement').textContent = exerciseName(id) + ' added. ' + draft.entries.length + ' selected.';
  }
  expanded = view.editor && (shortcut || expanded !== id) ? id : '';
  const oldReveal = reveal;
  if (shortcut) { reveal = id; catalogOpen(true); }
  else if (reveal && reveal !== id) reveal = '';
  updateCatalog();
  if (reveal !== oldReveal) filterCatalog();
  if (shortcut) {
    categoryRows.get(view.exercise.categoryId).open = true;
    view.select.focus({preventScroll: true});
    view.container.scrollIntoView({block: 'nearest'});
  }
}
function renderWorkout() {
  notes.value = draft.notes;
  byId('duration').replaceChildren(makeStepper(DURATION, draft.duration, value => {
    draft.duration = value;
    setDirty(true);
    inlineMessage('workout-error');
  }, true));
  renderSummary();
  renderPins();
  updateCatalog();
  filterCatalog();
}
function renderHistory(openDate) {
  const workouts = [...snapshot.data.workouts].sort((a,b) => b.date.localeCompare(a.date));
  byId('empty-history').hidden = !!workouts.length;
  byId('sessions').replaceChildren(...workouts.map(workout => {
    const section = element('details', null, 'session');
    section.open = workout.date === openDate;
    const top = element('summary'), time = element('time', displayDate(workout.date));
    time.dateTime = workout.date;
    const count = workout.exercises.length;
    top.append(time, element('small', count + (count === 1 ? ' exercise' : ' exercises') +
      (workout.durationMinutes ? ' · ' + workout.durationMinutes + ' min' : '')));
    const list = element('ul');
    for (const item of workout.exercises) {
      const row = element('li'), numbers = summary(item);
      row.append(element('span', exerciseName(item.exerciseId)));
      if (numbers) row.append(element('small', numbers));
      list.append(row);
    }
    const actions = element('div', null, 'actions');
    const edit = button('Edit workout', 'soft'), remove = button('Delete workout', 'danger');
    edit.addEventListener('click', () => {
      if (!changeDate(workout.date)) return;
      catalogOpen(false);
      dateInput.focus();
    });
    remove.addEventListener('click', async () => {
      const revision = snapshot.revision;
      const dropDraft = draft.date === workout.date;
      const confirmed = await confirmAction('Delete workout?', 'Delete the workout for ' + displayDate(workout.date) + '?' +
        (dirty && dropDraft ? '\nUnsaved edits for this date will also be discarded.' : ''), 'Delete workout');
      if (!confirmed) return;
      const data = {...snapshot.data, workouts: snapshot.data.workouts.filter(item => item.date !== workout.date)};
      if (!await commit(data, revision)) return;
      if (dropDraft) newDraft(workout.date);
      notice('Workout deleted.');
      renderHistory();
      byId('history').querySelector('.back').focus({preventScroll: true});
    });
    actions.append(edit, remove);
    section.append(top, list);
    if (workout.notes) section.append(element('p', workout.notes));
    section.append(actions);
    return section;
  }));
}
function confirmAction(title, message, positive, backupOption = false) {
  byId('confirm-title').textContent = title;
  byId('confirm-message').textContent = message;
  byId('confirm-yes').textContent = positive;
  byId('confirm-export').hidden = !backupOption;
  inlineMessage('confirm-error');
  confirmDialog.returnValue = '';
  return new Promise(resolve => {
    confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'yes'), {once: true});
    confirmDialog.showModal();
  });
}
async function exportBackup(errorTarget = 'backup-error') {
  const trigger = errorTarget === 'confirm-error' ? byId('confirm-export') : byId('export');
  trigger.disabled = true;
  inlineMessage(errorTarget);
  try {
    const {data} = await readSnapshot(db);
    const url = URL.createObjectURL(new Blob([encodeBackup(data)], {type: 'application/json'}));
    const anchor = element('a');
    anchor.href = url;
    anchor.download = 'moj-fitness-backup-' + localDate() + '.json';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    inlineMessage(errorTarget, 'Could not export the saved data. Nothing was changed.');
  } finally {
    trigger.disabled = false;
  }
}
async function loadSaved(reload = false) {
  if (busy) return;
  if (reload && dirty && !window.confirm('Reload saved data? Unsaved edits will be discarded.')) return;
  busy = true;
  allowInteraction();
  try {
    db ||= await openDb();
    snapshot = await readSnapshot(db);
    buildCatalog();
    newDraft(draft?.date || localDate());
    show('workout');
    notice(reload ? 'Saved data reloaded.' : '');
    ready = true;
  } catch {
    notice('Could not read the workout log on this device. Nothing was changed.', true, true);
  } finally {
    busy = false;
    allowInteraction();
  }
}

for (const {id, name} of CATEGORIES) customForm.elements.category.append(new Option(name, id));
customForm.addEventListener('submit', async event => {
  event.preventDefault();
  const input = customForm.elements.exerciseName, categoryId = customForm.elements.category.value;
  inlineMessage('custom-error');
  let exercise;
  try {
    exercise = customExercise(snapshot.data, {id: 'custom-' + crypto.randomUUID(), name: input.value, categoryId});
  } catch (error) { inlineMessage('custom-error', error.message); return; }
  if (!await commit({...snapshot.data, customExercises: [...snapshot.data.customExercises, exercise]})) return;
  customForm.reset();
  custom.open = false;
  buildCatalog();
  updateCatalog();
  reveal = exercise.id;
  filterCatalog();
  categoryRows.get(categoryId).open = true;
  entryRows.get(exercise.id).select.focus({preventScroll: true});
  byId('announcement').textContent = exercise.name + ' added to the exercise library.';
});
dateInput.addEventListener('change', () => {
  if (!validDate(dateInput.value)) { dateInput.value = draft.date; return; }
  changeDate(dateInput.value);
});
notes.addEventListener('input', () => { draft.notes = notes.value; setDirty(true); });
search.addEventListener('input', () => { reveal = ''; filterCatalog(); });
addButton.addEventListener('click', () => catalogOpen(library.hidden));
byId('done-adding').addEventListener('click', () => { catalogOpen(false); addButton.focus(); });
save.addEventListener('click', async () => {
  if (!draft.entries.length) return;
  inlineMessage('workout-error');
  const exercises = [];
  for (const item of draft.entries) {
    const result = emptyExercise(item.exerciseId);
    for (let i = 0; i < FIELDS.length; i++) {
      const spec = FIELDS[i], value = readField(item.values[i], spec);
      if (value === undefined) {
        selectExercise(item.exerciseId, true);
        inlineMessage('workout-error', 'Check ' + spec.label + ' for ' + exerciseName(item.exerciseId) + ', or leave it blank.');
        entryRows.get(item.exerciseId).editor?.querySelector('input[aria-invalid="true"]')?.focus();
        return;
      }
      result[spec.key] = value;
    }
    exercises.push(result);
  }
  const durationMinutes = readField(draft.duration, DURATION);
  if (durationMinutes === undefined) {
    extras.open = true;
    inlineMessage('workout-error', 'Enter a valid duration, or leave it blank.');
    byId('duration').querySelector('input').focus();
    return;
  }
  const date = draft.date, editing = snapshot.data.workouts.some(item => item.date === date);
  if (!await commit(upsertWorkout(snapshot.data, {date, exercises, durationMinutes, notes: draft.notes}))) return;
  newDraft(date);
  catalogOpen(false);
  notice(editing ? 'Changes saved.' : 'Workout saved.');
  show('history');
  renderHistory(date);
  byId('sessions').querySelector('details[open] summary').focus();
});
byId('export').addEventListener('click', () => exportBackup());
byId('confirm-export').addEventListener('click', () => exportBackup('confirm-error'));
byId('choose-backup').addEventListener('click', () => restoreFile.click());
restoreFile.addEventListener('change', async () => {
  const file = restoreFile.files[0];
  restoreFile.value = '';
  if (!file) return;
  inlineMessage('backup-error');
  const revision = snapshot.revision;
  let data;
  try { data = decodeBackup(await file.text()); }
  catch (error) { inlineMessage('backup-error', error.message); return; }
  const currentCount = snapshot.data.workouts.length;
  const ask = 'Replace the entire saved log (' + currentCount + ' workouts) with this backup?\n' +
    data.workouts.length + ' workouts, ' + data.customExercises.length + ' custom exercises, ' +
    data.pinnedIds.length + ' pins. This does not merge the logs.' +
    (dirty ? '\nUnsaved workout edits will also be discarded.' : '');
  if (!await confirmAction('Restore JSON backup?', ask, 'Replace with backup', true)) return;
  if (!await commit(data, revision)) return;
  buildCatalog();
  newDraft(draft.date);
  catalogOpen(false);
  notice('Backup restored.');
  show('history');
});
byId('reload-data').addEventListener('click', () => loadSaved(true));
menuToggle.addEventListener('click', () => menuOpen(menu.hidden));
menu.addEventListener('click', event => {
  const target = event.target.closest('button[data-page]');
  if (!target) return;
  const page = target.dataset.page;
  if (page === 'catalog') { show('workout'); catalogOpen(true); search.focus({preventScroll: true}); }
  else { show(page); menuToggle.focus({preventScroll: true}); }
});
document.addEventListener('click', event => {
  if (!menu.hidden && !menu.contains(event.target) && !menuToggle.contains(event.target)) menuOpen(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menu.hidden) { menuOpen(false); menuToggle.focus({preventScroll: true}); }
});
for (const back of main.querySelectorAll('.back')) back.addEventListener('click', () => { show('workout'); dateInput.focus(); });
window.addEventListener('pageshow', resumeToday);
window.addEventListener('focus', resumeToday);
document.addEventListener('visibilitychange', resumeToday);
allowInteraction();
void loadSaved();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {
  // The online editor remains usable when the browser denies offline caching.
  console.warn('Moj fitness could not register offline caching.');
});
