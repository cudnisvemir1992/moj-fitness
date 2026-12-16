import {
  CATEGORIES, DURATION, FIELDS, allExercises, customExercise, decodeBackupRecord, validateReference, displayDate,
  emptyExercise, emptyWorkout, encodeBackup, fieldText, lastLogged, localDate,
  readField, summary, upsertWorkout, validDate, moveCustomExercise, removeCustomExercise
} from './model.mjs';
import {exerciseReference, offlineGuides, hipThrustUrl} from './guides.mjs';
import {ConflictError, openDb, readSnapshot, writeSnapshot} from './storage.mjs';

const byId = id => document.getElementById(id);
const main = byId('main'), menu = byId('menu'), menuToggle = byId('menu-toggle');
const pageTitle = byId('page-title');
const dateInput = byId('date');
const addButton = byId('add-exercise'), save = byId('save'), extras = byId('extras'), notes = byId('notes');
const custom = byId('custom'), customForm = byId('custom-form');
const confirmDialog = byId('confirm'), restoreFile = byId('restore-file');
const pages = ['workout', 'editor', 'add', 'catalog', 'history', 'backup'];
let db, snapshot, draft, ready = false, busy = false, dirty = false;
let followsToday = true, pendingDelete = false;
let pendingCustomDelete = false;
let editSession = null, chosenId = '', catalogCategory = CATEGORIES[0].id, nextId = 0;
let addMode = 'favorites', addCategory = CATEGORIES[0].id;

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
function syncUnload() {
  if (dirty || editorPending()) window.addEventListener('beforeunload', beforeUnload);
  else window.removeEventListener('beforeunload', beforeUnload);
}
function setDirty(value) {
  dirty = value;
  syncUnload();
}
function editorPending() {
  return !!editSession && (editSession.isNew || editSession.values.some((value, i) => value !== editSession.original[i]));
}
function menuOpen(open) {
  menu.hidden = !open;
  aria(menuToggle, 'expanded', open);
}
const titles = {workout:'Moj fitness', editor:'Edit exercise', add:'Add exercise', catalog:'Exercise catalog', history:'History', backup:'Backup & restore'};
const guideLists = new Map([['add', 'choices'], ['catalog', 'catalog-list']]);
const navSession = crypto.randomUUID();
let route = {session: navSession, page:'workout', depth:0};
let navigating = false;
let shownPage = 'workout', suspendedFocus = null;
// The SPA already scrolls to the top on a real screen transition.
// Do not let popstate restore a stale scroll position from a different screen.
history.scrollRestoration = 'manual';
history.replaceState(route, '');
function usableFocus(node) {
  return node instanceof HTMLElement && node !== document.body && node.isConnected &&
    !node.closest('[hidden], [inert]') && !node.matches(':disabled') &&
    !!node.getClientRects().length && getComputedStyle(node).visibility === 'visible';
}
function restoreFocus(node) {
  if (usableFocus(node)) node.focus({preventScroll:true});
  if (!usableFocus(document.activeElement)) pageTitle.focus({preventScroll:true});
}
function show(page) {
  const changed = page !== shownPage;
  for (const name of pages) byId(name).hidden = name !== page;
  if (changed) {
    // The same heading element survives navigation; refocus it even when
    // browser Back was invoked while it was already focused.
    if (document.activeElement === pageTitle) pageTitle.blur();
    shownPage = page;
    pageTitle.textContent = titles[page];
    if (page === 'workout') pageTitle.setAttribute('aria-describedby', 'today-title');
    else pageTitle.removeAttribute('aria-describedby');
  }
  byId('nav-back').hidden = page === 'workout';
  byId('brand-icon').hidden = page !== 'workout';
  menuToggle.hidden = page !== 'workout';
  menuOpen(false);
  if (page === 'history') renderHistory();
  if (page === 'add' || page === 'catalog') {
    // Move the existing form; both entry points share its state and validation.
    const slot = byId(page === 'add' ? 'add-custom-slot' : 'catalog-custom-slot');
    if (custom.parentElement !== slot) {
      custom.open = false;
      slot.append(custom);
    }
    if (page === 'add') renderChoices();
    else renderCatalog();
  }
  if (changed) {
    window.scrollTo(0, 0);
    pageTitle.focus({preventScroll:true});
  }
}
function go(page, replace = false) {
  if (page === route.page || navigating) return;
  route = {session: navSession, page, depth: route.depth + (replace ? 0 : 1)};
  if (replace) history.replaceState(route, '');
  else history.pushState(route, '');
  show(page);
}
function backTo(depth) {
  if (navigating || route.depth <= depth) return;
  navigating = true;
  allowInteraction();
  history.go(depth - route.depth);
}
function returnWorkout() {
  if (route.depth) backTo(0);
  else show('workout');
}
function clearEditor() {
  editSession = null;
  syncUnload();
}
window.addEventListener('popstate', event => {
  const target = event.state;
  const guideList = guideLists.get(target?.page);
  if (guideDialog.open) {
    guideDialog.close();
    if (target?.session === navSession && target.page === route.page && !target.guide) {
      route = target;
      navigating = false;
      allowInteraction();
      restoreFocus(guideOpener);
      return;
    }
  }
  if (target?.session === navSession && guideList && target.guide) {
    const exercise = allExercises(snapshot.data).find(item => item.id === target.guide);
    if (exercise && exerciseReference(exercise)) {
      route = target;
      navigating = false;
      allowInteraction();
      if (shownPage !== target.page) show(target.page);
      displayGuide(exercise, byId(guideList).querySelector('[data-guide-for="' + exercise.id + '"]'));
      return;
    }
  }
  // Only this document's own navigation entries can refer to an editor.
  // An older entry after a reload must never restore an obsolete draft.
  if (target?.session !== navSession) {
    // A stale same-document entry (e.g. after reload) contains no usable
    // editor state. Restore the workout without resetting its draft.
    if (busy || confirmDialog.open || (editorPending() && !window.confirm('Discard unconfirmed exercise changes?'))) {
      history.pushState(route, '');
    } else {
      clearEditor();
      route = {session:navSession, page:'workout', depth:0};
      history.replaceState(route, '');
      show('workout');
    }
    navigating = false;
    allowInteraction();
    return;
  }
  const previous = route;
  if (busy || confirmDialog.open || (previous.page === 'editor' && target.page !== 'editor' &&
      editorPending() && !window.confirm('Discard unconfirmed exercise changes?'))) {
    const delta = previous.depth - target.depth;
    if (delta) { navigating = true; history.go(delta); }
    else { history.replaceState(previous, ''); navigating = false; }
    allowInteraction();
    return;
  }
  navigating = false;
  if (previous.page === 'editor' && target.page !== 'editor') clearEditor();
  route = target;
  if (route.page === 'editor' && !editSession) {
    // Forward navigation cannot resurrect a cancelled or confirmed editor.
    if (route.depth) backTo(0);
    else show('workout');
    return;
  }
  show(route.page);
  allowInteraction();
  if (route.page === 'workout') resumeToday();
});
function allowInteraction() {
  const locked = navigating || busy || !ready;
  if (locked && !main.inert && !confirmDialog.open && usableFocus(document.activeElement)) {
    suspendedFocus = document.activeElement;
  }
  main.inert = locked;
  menuToggle.disabled = navigating || busy || !ready;
  byId('nav-back').disabled = navigating || busy || !ready;
  byId('reload-data').disabled = navigating || busy;
  if (!locked && suspendedFocus) {
    const previous = suspendedFocus;
    suspendedFocus = null;
    if (!confirmDialog.open && !usableFocus(document.activeElement)) restoreFocus(previous);
  }
}
function mutationError(error) {
  notice(error instanceof ConflictError ? error.message : 'Could not save on this device. Your existing saved data is unchanged.',
    true, error instanceof ConflictError);
}
async function commit(data, revision = snapshot.revision, minimumVersion = 1) {
  if (busy || !ready || navigating) return false;
  busy = true;
  allowInteraction();
  try {
    snapshot = await writeSnapshot(db, revision, data, minimumVersion);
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
  clearEditor();
  chosenId = '';
  extras.open = false;
  byId('note-details').open = false;
  setDirty(false);
  inlineMessage('workout-error');
  renderWorkout();
}
function exerciseById(id) { return allExercises(snapshot.data).find(item => item.id === id); }
function exerciseName(id) { return exerciseById(id)?.name || id; }
const hasMetrics = exercise => exercise.categoryId !== 'cardio';
function changeDate(date) {
  if (date === draft.date) {
    followsToday = date === localDate();
    returnWorkout();
    return true;
  }
  if (dirty && !window.confirm('Change the workout date? Unsaved changes to the current workout will be discarded.')) {
    dateInput.value = draft.date;
    return false;
  }
  followsToday = date === localDate();
  newDraft(date);
  returnWorkout();
  return true;
}
function resumeToday() {
  if (document.visibilityState !== 'visible' || !ready || busy || dirty || navigating ||
      !followsToday || !draft || confirmDialog.open || pendingDelete || dateInput.value !== draft.date ||
      ['add','editor','catalog'].includes(route.page) || editSession) return;
  const today = localDate();
  if (draft.date !== today) newDraft(today);
}
function makeField(spec, value, onChange, duration = false) {
  const group = element('div', null, duration ? 'duration' : 'metric');
  const label = element('label', spec.label), input = element('input');
  input.id = 'numeric-' + ++nextId;
  label.htmlFor = input.id;
  input.type = 'text';
  input.inputMode = spec.decimal ? 'decimal' : 'numeric';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = 32;
  input.value = value;
  if (duration) input.placeholder = '—';
  const update = () => aria(input, 'invalid', readField(input.value, spec) === undefined);
  input.addEventListener('input', () => { update(); onChange(input.value); });
  update();
  group.append(label, input);
  return group;
}
function draftSummary(item) {
  return summary(Object.fromEntries(FIELDS.map((spec, i) => [spec.key, readField(item.values[i], spec)])));
}
function renderSummary() {
  const count = draft.entries.length;
  const editing = snapshot.data.workouts.some(item => item.date === draft.date);
  byId('count').textContent = count ? count + (count === 1 ? ' exercise' : ' exercises') : '';
  byId('empty-workout').hidden = !!count;
  byId('editing').hidden = !editing;
  byId('today-title').textContent = draft.date === localDate() ? "Today's workout" : "Workout";
  save.textContent = editing ? 'Save changes' : 'Save workout';
  byId('delete-workout-section').hidden = !editing;
  save.disabled = !count;
  byId('selected').replaceChildren(...draft.entries.map(item => {
    const id = item.exerciseId, exercise = exerciseById(id), name = exerciseName(id);
    const row = element('li', null, 'workout-card');
    const copy = element('div', null, 'card-copy');
    const metrics = draftSummary(item);
    copy.append(element('strong', name));
    if (metrics) {
      row.classList.add('has-values');
      copy.append(element('small', hasMetrics(exercise) ? metrics : 'Saved details: ' + metrics));
    }
    const edit = button('✎', 'icon', 'Edit ' + name);
    edit.addEventListener('click', () => openEditor(id, false));
    row.append(copy, edit);
    return row;
  }));
}
function openEditor(id, isNew) {
  const existing = draft.entries.find(item => item.exerciseId === id);
  if (isNew ? !!existing : !existing) return;
  const exercise = exerciseById(id);
  if (!exercise) return;
  const saved = !hasMetrics(exercise) && snapshot.data.workouts.find(workout => workout.date === draft.date)
    ?.exercises.find(item => item.exerciseId === id);
  const values = existing ? [...existing.values] : FIELDS.map(spec => fieldText(saved ? saved[spec.key] : null, spec));
  editSession = {id, isNew, values, original: [...values]};
  syncUnload();
  byId('exercise-title').textContent = exercise.name;
  byId('last-logged').textContent = 'Last logged: ' + (lastLogged(snapshot.data, draft.date, id) || '—');
  byId('cardio-info').hidden = hasMetrics(exercise);
  const legacy = !hasMetrics(exercise) && draftSummary({values});
  byId('cardio-legacy').textContent = legacy ? 'Saved details (read only): ' + legacy : '';
  byId('cardio-legacy').hidden = !legacy;
  byId('metrics').hidden = !hasMetrics(exercise);
  byId('metrics').replaceChildren(...(hasMetrics(exercise) ? FIELDS.map((spec,i) => makeField(spec, values[i], value => {
    editSession.values[i] = value;
    syncUnload();
    inlineMessage('editor-error');
  })) : []));
  byId('remove-exercise').hidden = isNew;
  inlineMessage('editor-error');
  go('editor');
}
function confirmExercise() {
  if (!editSession) return;
  const {id, isNew, values, original} = editSession;
  const exercise = exerciseById(id);
  const invalid = FIELDS.findIndex((spec, i) => readField(values[i], spec) === undefined);
  if (hasMetrics(exercise) && invalid >= 0) {
    inlineMessage('editor-error', 'Check ' + FIELDS[invalid].label + ', or leave it blank.');
    byId('metrics').querySelectorAll('input')[invalid].focus();
    return;
  }
  const existing = draft.entries.find(item => item.exerciseId === id);
  if (isNew && !existing) {
    draft.entries.push({exerciseId: id, values: [...values]});
    setDirty(true);
  } else if (!isNew && existing && values.some((value,i) => value !== original[i])) {
    existing.values = [...values];
    setDirty(true);
  }
  clearEditor();
  chosenId = '';
  renderSummary();
  inlineMessage('workout-error');
  returnWorkout();
  byId('announcement').textContent = exercise.name + ' confirmed in workout.';
}
async function removeExercise() {
  if (!editSession || editSession.isNew) return;
  const id = editSession.id, name = exerciseName(id);
  if (!await confirmAction('Remove exercise?', 'Remove ' + name + ' from this workout? The saved workout changes only when you save the whole workout.', 'Remove exercise', false, byId('remove-exercise'))) return;
  draft.entries = draft.entries.filter(item => item.exerciseId !== id);
  clearEditor();
  setDirty(true);
  renderSummary();
  returnWorkout();
  byId('announcement').textContent = name + ' removed from draft.';
}
function includesQuery(exercise, query) {
  const category = CATEGORIES.find(item => item.id === exercise.categoryId);
  return (exercise.name + ' ' + category.name).toLowerCase().includes(query);
}
function renderCategoryControls(container, active, onSelect) {
  const group = byId(container);
  const focused = group.contains(document.activeElement);
  group.replaceChildren(...CATEGORIES.map(category => {
    const control = button(category.name, 'category-chip');
    aria(control, 'pressed', category.id === active);
    control.addEventListener('click', () => onSelect(category.id));
    return control;
  }));
  if (focused) group.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
}
function renderChoices() {
  const all = allExercises(snapshot.data);
  const query = byId('search').value.trim().toLowerCase();
  const included = new Set(draft.entries.map(item => item.exerciseId));
  const favorites = snapshot.data.pinnedIds.map(id => all.find(item => item.id === id)).filter(Boolean);
  const browse = addMode === 'all';
  const list = query ? all.filter(ex => includesQuery(ex, query))
    : browse ? all.filter(ex => ex.categoryId === addCategory) : favorites;
  aria(byId('add-favorites'), 'pressed', !browse);
  aria(byId('add-all'), 'pressed', browse);
  byId('add-categories').hidden = !browse || !!query;
  if (browse && !query) renderCategoryControls('add-categories', addCategory, id => {
    addCategory = id;
    renderChoices();
  });
  const title = byId('choices-title');
  title.textContent = query ? 'Search results' : browse
    ? CATEGORIES.find(category => category.id === addCategory).name : 'Favorites';
  title.classList.toggle('visually-hidden', !query);
  if (!list.some(exercise => exercise.id === chosenId && !included.has(chosenId))) chosenId = '';
  const rows = list.map(exercise => {
    const row = element('li', null, 'choice-row');
    const already = included.has(exercise.id);
    const select = button('', 'choice', 'Select ' + exercise.name + (already ? ' (already added)' : ''));
    select.disabled = already;
    aria(select, 'pressed', chosenId === exercise.id);
    const copy = element('span', exercise.name);
    if (already) copy.append(element('small', ' · Already added'));
    const mark = element('span', '', 'radio-mark');
    aria(mark, 'hidden', true);
    select.append(copy, mark);
    select.addEventListener('click', () => { chosenId = exercise.id; renderChoices(); byId('choices').querySelector('[aria-pressed="true"]')?.focus({preventScroll:true}); });
    row.append(select);
    const guide = guideButton(exercise);
    if (guide) row.append(guide);
    return row;
  });
  byId('choices').replaceChildren(...rows);
  inlineMessage('no-match', list.length ? '' : query ? 'No matching exercises.' :
    browse ? 'No exercises in this category.' : 'No favorite exercises yet.');
  byId('add-confirm').disabled = !chosenId;
}
function beginAdd() {
  chosenId = '';
  addMode = 'favorites';
  addCategory = CATEGORIES[0].id;
  byId('search').value = '';
  go('add');
}
const guideDialog = byId('guide');
let guideOpener;
function guideButton(exercise) {
  if (!exerciseReference(exercise)) return null;
  const guide = button('Guide', 'link', 'Guide for ' + exercise.name);
  guide.dataset.guideFor = exercise.id;
  guide.addEventListener('click', () => openGuide(exercise, guide));
  return guide;
}
function guideLink(text, href) {
  const link = element('a', text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}
function displayGuide(exercise, opener) {
  const reference = exerciseReference(exercise);
  const content = byId('guide-content');
  content.replaceChildren();
  byId('guide-title').textContent = exercise.name;
  if (reference.kind === 'external') {
    const host = new URL(reference.url).host;
    content.append(navigator.onLine ? guideLink('Open guide on ' + host, reference.url)
      : element('p', 'Offline. Connect to open the guide on ' + host + '.'));
  } else {
    const guide = offlineGuides.find(item => item.id === reference.guideId);
    if (guide) {
      const poses = element('div', null, 'guide-poses');
      for (const [phase, label] of [['start', 'Start'], ['peak', 'Finish']]) {
        const figure = element('figure'), img = element('img');
        img.width = img.height = 512;
        img.alt = guide[phase];
        img.src = './guides/repdb/' + guide.id + '-' + phase + '.webp';
        figure.append(img, element('figcaption', label + ' · ' + guide[phase]));
        poses.append(figure);
      }
      const credit = element('p');
      credit.append(guideLink('Exercise data by RepDB (repdb.co)', 'https://repdb.co'));
      content.append(poses, credit);
    } else {
      content.append(element('p', 'This offline guide is unavailable in this version.'));
    }
  }
  guideOpener = opener;
  if (!guideDialog.open) guideDialog.showModal();
}
function openGuide(exercise, opener) {
  route = {...route, guide:exercise.id, depth:route.depth + 1};
  history.pushState(route, '');
  displayGuide(exercise, opener);
}
function closeGuide() {
  if (!navigating && route.guide) backTo(route.depth - 1);
}
byId('guide-close').addEventListener('click', closeGuide);
guideDialog.addEventListener('cancel', event => { event.preventDefault(); closeGuide(); });
function refreshExternalGuide() {
  if (!guideDialog.open) return;
  const exercise = allExercises(snapshot.data).find(item => item.id === route.guide);
  if (exercise && exerciseReference(exercise)?.kind === 'external') displayGuide(exercise, guideOpener);
}
window.addEventListener('online', refreshExternalGuide);
window.addEventListener('offline', refreshExternalGuide);

function renderCatalog() {
  const query = byId('catalog-search').value.trim().toLowerCase();
  renderCategoryControls('categories', catalogCategory, id => {
    catalogCategory = id;
    byId('catalog-search').value = '';
    renderCatalog();
  });
  const list = allExercises(snapshot.data).filter(ex => query ? includesQuery(ex, query) : ex.categoryId === catalogCategory);
  byId('catalog-list').replaceChildren(...list.map(exercise => {
    const row = element('li', null, 'catalog-row');
    const pinned = snapshot.data.pinnedIds.includes(exercise.id);
    const star = button(pinned ? '★' : '☆', 'icon', (pinned ? 'Unpin ' : 'Pin ') + exercise.name);
    aria(star, 'pressed', pinned);
    star.dataset.exerciseId = exercise.id;
    star.addEventListener('click', () => pin(exercise.id));
    row.append(element('span', exercise.name), star);
    const guide = guideButton(exercise);
    if (guide) row.insertBefore(guide, star);
    if (snapshot.data.customExercises.some(item => item.id === exercise.id)) {
      row.classList.add('custom-row');
      row.append(customManagement(exercise));
    }
    return row;
  }));
  byId('catalog-empty').hidden = !!list.length;
}
function customManagement(exercise) {
  const panel = element('details', null, 'custom-management');
  panel.dataset.exerciseId = exercise.id;
  const toggle = element('summary', 'Manage custom exercise');
  aria(toggle, 'label', 'Manage ' + exercise.name);
  const form = element('form'), label = element('label', 'Category'), select = element('select');
  aria(select, 'label', 'Category for ' + exercise.name);
  select.append(...CATEGORIES.map(category => new Option(category.name, category.id)));
  select.value = exercise.categoryId;
  label.append(select);
  const saveCategory = button('Save category', 'primary'), cancel = button('Cancel', 'soft');
  saveCategory.type = 'submit';
  saveCategory.disabled = true;
  const error = element('p', '', 'error');
  error.role = 'alert';
  error.hidden = true;
  const warn = message => { error.textContent = message; error.hidden = !message; };
  const reset = () => { select.value = exercise.categoryId; saveCategory.disabled = true; warn(''); };
  select.addEventListener('change', () => { saveCategory.disabled = select.value === exercise.categoryId; warn(''); });
  panel.addEventListener('toggle', () => { if (!panel.open) reset(); });
  cancel.addEventListener('click', () => { reset(); panel.open = false; restoreFocus(toggle); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!ready || busy || navigating || route.page !== 'catalog' || pendingCustomDelete) return;
    const categoryId = select.value, revision = snapshot.revision;
    let data;
    try { data = moveCustomExercise(snapshot.data, exercise.id, categoryId); }
    catch (problem) { warn(problem.message); return; }
    if (data === snapshot.data || !await commit(data, revision)) return;
    catalogCategory = categoryId;
    byId('catalog-search').value = '';
    renderCatalog();
    renderSummary();
    notice(exercise.name + ' moved to ' + CATEGORIES.find(category => category.id === categoryId).name + '.');
    const newPanel = [...byId('catalog-list').querySelectorAll('.custom-management')]
      .find(item => item.dataset.exerciseId === exercise.id);
    restoreFocus(newPanel?.querySelector('summary'));
  });
  const actions = element('div', null, 'actions');
  actions.append(saveCategory, cancel);
  form.append(label, actions, error);
  const remove = button('Delete custom exercise', 'danger', 'Delete ' + exercise.name);
  remove.addEventListener('click', () => deleteCustomExercise(exercise.id, remove, warn));
  panel.append(toggle, form, referenceForm(exercise, panel, warn), remove);
  return panel;
}
function referenceForm(exercise, panel, warn) {
  const form = element('form', null, 'reference-form');
  const label = element('label', 'Reference'), choice = element('select');
  aria(choice, 'label', 'Reference');
  const urlLabel = element('label', 'HTTPS link'), url = element('input');
  url.type = 'url';
  url.autocomplete = 'off';
  urlLabel.append(url);
  label.append(choice);
  choice.add(new Option('None', ''));
  choice.add(new Option('External HTTPS link', 'external'));
  choice.add(new Option('Hip Thrust without weight (external)', 'hip-link'));
  for (const guide of offlineGuides) choice.add(new Option(guide.name + ' (offline)', 'offline:' + guide.id));
  const original = exercise.reference;
  if (original?.kind === 'offline' && !offlineGuides.some(guide => guide.id === original.guideId)) {
    choice.add(new Option('Unavailable guide (' + original.guideId + ')', 'unavailable'));
  }
  const saveRef = button('Save reference', 'primary');
  saveRef.type = 'submit';
  function selectedReference() {
    if (!choice.value) return undefined;
    if (choice.value === 'unavailable') return original;
    if (choice.value === 'external') return {kind:'external', url:url.value.trim()};
    if (choice.value === 'hip-link') return {kind:'external', url:hipThrustUrl};
    return {kind:'offline', guideId:choice.value.slice('offline:'.length)};
  }
  function update() {
    urlLabel.hidden = choice.value !== 'external';
    url.disabled = urlLabel.hidden;
    saveRef.disabled = JSON.stringify(original) === JSON.stringify(selectedReference());
    warn('');
  }
  function reset() {
    choice.value = original?.kind === 'external'
      ? (original.url === hipThrustUrl ? 'hip-link' : 'external') : (original ? 'offline:' + original.guideId : '');
    if (original?.kind === 'offline' && !choice.value) choice.value = 'unavailable';
    url.value = original?.url || '';
    update();
  }
  choice.addEventListener('change', update);
  url.addEventListener('input', update);
  panel.addEventListener('toggle', () => { if (!panel.open) reset(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!ready || busy || navigating || pendingCustomDelete || route.page !== 'catalog') return;
    const updated = {...exercise};
    const selected = selectedReference();
    if (selected) {
      try { updated.reference = validateReference(selected); }
      catch (error) { warn(error.message); return; }
    } else delete updated.reference;
    const customExercises = snapshot.data.customExercises.map(item => item.id === exercise.id ? updated : item);
    if (!await commit({...snapshot.data, customExercises})) return;
    renderCatalog();
    restoreFocus(byId('catalog-list').querySelector('details[data-exercise-id="' + exercise.id + '"] summary'));
    notice('Reference saved.');
  });
  form.append(label, urlLabel, saveRef);
  reset();
  return form;
}

function currentDraftIds() {
  return [...draft.entries.map(entry => entry.exerciseId), ...(editSession ? [editSession.id] : [])];
}
async function deleteCustomExercise(id, opener, warn) {
  if (!ready || busy || navigating || pendingCustomDelete || confirmDialog.open || route.page !== 'catalog') return;
  const exercise = snapshot.data.customExercises.find(item => item.id === id);
  if (!exercise) return;
  const revision = snapshot.revision;
  warn('');
  // Check usage both before prompting and after confirmation. The database
  // revision check also protects against newer data in another tab.
  try { removeCustomExercise(snapshot.data, id, currentDraftIds()); }
  catch (problem) { warn(problem.message); return; }
  pendingCustomDelete = true;
  try {
    if (!await confirmAction('Delete custom exercise?',
      'Permanently delete ' + exercise.name + '? It will also be removed from Favorites. This cannot be undone.',
      'Delete exercise', false, opener)) return;
    if (route.page !== 'catalog' || snapshot.revision !== revision) {
      notice('Saved data or the screen changed. Nothing was deleted.', true);
      return;
    }
    let data;
    try { data = removeCustomExercise(snapshot.data, id, currentDraftIds()); }
    catch (problem) { warn(problem.message); return; }
    if (!await commit(data, revision)) return;
    renderCatalog();
    notice(exercise.name + ' deleted.');
    restoreFocus(byId('categories').querySelector('[aria-pressed="true"]'));
  } finally {
    pendingCustomDelete = false;
  }
}
async function pin(id) {
  const pinned = snapshot.data.pinnedIds;
  const wasPinned = pinned.includes(id);
  const pinnedIds = wasPinned ? pinned.filter(value => value !== id) : [...pinned, id];
  if (!await commit({...snapshot.data, pinnedIds})) return;
  renderCatalog();
  [...byId('catalog-list').querySelectorAll('button')].find(btn => btn.dataset.exerciseId === id)?.focus({preventScroll:true});
  byId('announcement').textContent = exerciseName(id) + (wasPinned ? ' unpinned.' : ' pinned.');
}
function renderOptionalSummary() {
  const duration = readField(draft.duration, DURATION);
  byId('duration-summary').textContent = duration === undefined ? 'Check value' : duration === null ? '—' : duration + ' min';
  byId('note-summary').textContent = draft.notes.trim() ? 'Added' : '—';
}
function renderWorkout() {
  notes.value = draft.notes;
  renderOptionalSummary();
  byId('duration').replaceChildren(makeField(DURATION, draft.duration, value => {
    draft.duration = value;
    renderOptionalSummary();
    setDirty(true);
    inlineMessage('workout-error');
  }, true));
  renderSummary();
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
    const edit = button('Edit workout', 'soft');
    edit.addEventListener('click', () => {
      if (!changeDate(workout.date)) return;
      // changeDate returns to the workout without discarding same-date edits.
    });
    actions.append(edit);
    section.append(top, list);
    if (workout.notes.trim()) {
      const block = element('div', null, 'history-notes');
      block.append(element('h3', 'Notes'), element('p', workout.notes));
      section.append(block);
    }
    section.append(actions);
    return section;
  }));
}
async function deleteWorkout() {
  if (!ready || busy || navigating || pendingDelete || confirmDialog.open || route.page !== 'workout' ||
      dateInput.value !== draft.date || !snapshot.data.workouts.some(item => item.date === draft.date)) return;
  const date = draft.date, revision = snapshot.revision, targetDraft = draft;
  pendingDelete = true;
  try {
    const confirmed = await confirmAction('Delete workout?',
      'Permanently delete the saved workout for ' + displayDate(date) + '? This cannot be undone.' +
      (dirty ? '\nUnsaved changes to this workout will also be discarded.' : ''), 'Delete workout', false, byId('delete-workout'));
    if (!confirmed) return;
    // Never delete a different workout if the selected date changes while a
    // confirmation is closing. The storage revision guard independently
    // checks for concurrent writes in the transaction.
    if (route.page !== 'workout' || draft !== targetDraft || dateInput.value !== date ||
        snapshot.revision !== revision) {
      notice('The workout selection or saved data changed. Nothing was deleted.', true);
      return;
    }
    const data = {...snapshot.data, workouts: snapshot.data.workouts.filter(item => item.date !== date)};
    if (!await commit(data, revision)) return;
    newDraft(date);
    notice('Workout deleted.');
    go('history');
  } finally {
    pendingDelete = false;
  }
}
function confirmAction(title, message, positive, backupOption = false, opener = document.activeElement) {
  byId('confirm-title').textContent = title;
  byId('confirm-message').textContent = message;
  byId('confirm-yes').textContent = positive;
  byId('confirm-export').hidden = !backupOption;
  inlineMessage('confirm-error');
  confirmDialog.returnValue = '';
  return new Promise(resolve => {
    confirmDialog.addEventListener('close', () => {
      // A file input may be hidden and an opener may have been removed. Restore
      // a usable control, or the screen heading, before the caller proceeds.
      restoreFocus(opener);
      resolve(confirmDialog.returnValue === 'yes');
    }, {once: true});
    confirmDialog.showModal();
  });
}
async function exportBackup(errorTarget = 'backup-error') {
  const trigger = errorTarget === 'confirm-error' ? byId('confirm-export') : byId('export');
  trigger.disabled = true;
  inlineMessage(errorTarget);
  try {
    const {data, schemaVersion} = await readSnapshot(db);
    const url = URL.createObjectURL(new Blob([encodeBackup(data, new Date(), schemaVersion)], {type: 'application/json'}));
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
  if (reload && (dirty || editorPending()) && !window.confirm('Reload saved data? Unsaved edits will be discarded.')) return;
  busy = true;
  allowInteraction();
  try {
    db ||= await openDb();
    snapshot = await readSnapshot(db);
    newDraft(draft?.date || localDate());
    returnWorkout();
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
  if (route.page === 'add') {
    // Make the new exercise findable, not selected or added automatically.
    chosenId = '';
    byId('search').value = exercise.name;
    renderChoices();
    byId('search').focus({preventScroll:true});
  } else {
    catalogCategory = categoryId;
    byId('catalog-search').value = '';
    renderCatalog();
  }
  byId('announcement').textContent = exercise.name + ' added to the exercise library.';
});
dateInput.addEventListener('change', () => {
  if (!validDate(dateInput.value)) { dateInput.value = draft.date; return; }
  changeDate(dateInput.value);
});
notes.addEventListener('input', () => { draft.notes = notes.value; renderOptionalSummary(); setDirty(true); });
byId('search').addEventListener('input', renderChoices);
byId('catalog-search').addEventListener('input', renderCatalog);
addButton.addEventListener('click', beginAdd);
byId('add-confirm').addEventListener('click', () => { if (chosenId) openEditor(chosenId, true); });
byId('add-favorites').addEventListener('click', () => { addMode = 'favorites'; renderChoices(); });
byId('add-all').addEventListener('click', () => { addMode = 'all'; renderChoices(); });
byId('confirm-exercise').addEventListener('click', confirmExercise);
byId('cancel-exercise').addEventListener('click', () => {
  if (!editSession) return;
  clearEditor();
  backTo(route.depth - 1);
});
byId('remove-exercise').addEventListener('click', removeExercise);
byId('delete-workout').addEventListener('click', deleteWorkout);
byId('nav-back').addEventListener('click', () => backTo(route.depth - 1));
save.addEventListener('click', async () => {
  if (!draft.entries.length) return;
  inlineMessage('workout-error');
  const exercises = [];
  for (const item of draft.entries) {
    const result = emptyExercise(item.exerciseId);
    for (let i = 0; i < FIELDS.length; i++) {
      const spec = FIELDS[i], value = readField(item.values[i], spec);
      if (value === undefined) {
        openEditor(item.exerciseId, false);
        inlineMessage('editor-error', 'Check ' + spec.label + ' for ' + exerciseName(item.exerciseId) + ', or leave it blank.');
        byId('metrics').querySelector('input[aria-invalid="true"]')?.focus();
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
  notice(editing ? 'Changes saved.' : 'Workout saved.');
  go('history');
  renderHistory(date);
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
  let backup;
  try { backup = decodeBackupRecord(await file.text()); }
  catch (error) { inlineMessage('backup-error', error.message); return; }
  const {data, schemaVersion} = backup;
  const currentCount = snapshot.data.workouts.length;
  const ask = 'Replace the entire saved log (' + currentCount + ' workouts) with this backup?\n' +
    data.workouts.length + ' workouts, ' + data.customExercises.length + ' custom exercises, ' +
    data.pinnedIds.length + ' pins. This does not merge the logs.' +
    (dirty ? '\nUnsaved workout edits will also be discarded.' : '');
  if (!await confirmAction('Restore JSON backup?', ask, 'Replace with backup', true, byId('choose-backup'))) return;
  if (!await commit(data, revision, schemaVersion)) return;
  newDraft(draft.date);
  notice('Backup restored.');
  go('history', true);
});
byId('reload-data').addEventListener('click', () => loadSaved(true));
menuToggle.addEventListener('click', () => menuOpen(menu.hidden));
menu.addEventListener('click', event => {
  const target = event.target.closest('button[data-page]');
  if (!target) return;
  const page = target.dataset.page;
  if (page === 'workout') { menuOpen(false); menuToggle.focus({preventScroll:true}); }
  else go(page);
});
document.addEventListener('click', event => {
  if (!menu.hidden && !menu.contains(event.target) && !menuToggle.contains(event.target)) menuOpen(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menu.hidden) { menuOpen(false); menuToggle.focus({preventScroll: true}); }
});
for (const back of main.querySelectorAll('.back')) back.addEventListener('click', returnWorkout);
window.addEventListener('pageshow', resumeToday);
window.addEventListener('focus', resumeToday);
document.addEventListener('visibilitychange', resumeToday);
allowInteraction();
void loadSaved();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {
  // The online editor remains usable when the browser denies offline caching.
  console.warn('Moj fitness could not register offline caching.');
});
