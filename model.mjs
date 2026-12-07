export const APP = 'moj-fitness';
export const SCHEMA_VERSION = 1;
export const NAME_LIMIT = 80;
export const NOTES_LIMIT = 4000;

// Never reuse these IDs; saved workouts and backups reference them.
const groups = [
  ['legs', 'Legs', [
    ['leg-press', 'Leg Press'], ['leg-extension', 'Leg Extension'],
    ['seated-leg-curl', 'Seated Leg Curl'], ['hip-abductor', 'Hip Abductor'],
    ['hip-adductor', 'Hip Adductor'], ['calf-raise', 'Calf Raise'], ['goblet-squat', 'Goblet Squat']
  ]],
  ['glutes', 'Glutes', [
    ['cable-glute-kickback', 'Cable Glute Kickback'], ['frog-pumps', 'Frog Pumps']
  ]],
  ['back', 'Back', [
    ['lat-pulldown', 'Lat Pulldown'], ['seated-cable-row', 'Seated Cable Row'],
    ['dumbbell-row', 'Dumbbell Row'], ['back-extension', 'Back Extension'], ['assisted-pull-up', 'Assisted Pull-up']
  ]],
  ['chest', 'Chest', [
    ['machine-chest-press', 'Machine Chest Press'], ['pec-deck', 'Pec Deck'],
    ['dumbbell-bench-press', 'Dumbbell Bench Press'], ['incline-dumbbell-bench-press', 'Incline Dumbbell Bench Press'],
    ['push-up', 'Push-up']
  ]],
  ['shoulders', 'Shoulders', [
    ['machine-shoulder-press', 'Machine Shoulder Press'], ['dumbbell-shoulder-press', 'Dumbbell Shoulder Press'],
    ['dumbbell-lateral-raise', 'Dumbbell Lateral Raise'], ['reverse-pec-deck', 'Reverse Pec Deck']
  ]],
  ['arms', 'Arms', [
    ['dumbbell-curl', 'Dumbbell Curl'], ['cable-curl', 'Cable Curl'], ['hammer-curl', 'Hammer Curl'],
    ['cable-triceps-pushdown', 'Cable Triceps Pushdown'], ['overhead-cable-triceps-extension', 'Overhead Cable Triceps Extension']
  ]],
  ['abs', 'Abs', [['ab-crunch-machine', 'Ab Crunch Machine'], ['cable-crunch', 'Cable Crunch'],
    ['plank', 'Plank'], ['dead-bug', 'Dead Bug']]],
  ['cardio', 'Cardio', [
    ['treadmill', 'Treadmill'], ['stationary-bike', 'Stationary Bike'], ['elliptical', 'Elliptical'],
    ['rowing-machine', 'Rowing Machine'], ['stair-climber', 'Stair Climber']
  ]]
];
export const CATEGORIES = groups.map(([id, name]) => ({id, name}));
export const BUILT_INS = groups.flatMap(([categoryId, , entries]) => entries.map(([id, name]) => ({id, name, categoryId})));
export const FIELDS = [
  {key: 'sets', label: 'Sets', step: 1},
  {key: 'reps', label: 'Reps', step: 1},
  {key: 'weightKg', label: 'Weight (kg)', step: 2.5, decimal: true}
];
export const DURATION = {key: 'durationMinutes', label: 'Duration (min)', step: 5};
export const emptyData = () => ({workouts: [], customExercises: [], pinnedIds: []});
export const emptyWorkout = date => ({date, exercises: [], durationMinutes: null, notes: ''});
export const emptyExercise = exerciseId => ({exerciseId, sets: null, reps: null, weightKg: null});
export const allExercises = data => [...BUILT_INS, ...data.customExercises];
export const normalizedName = name => name.trim().replace(/\s+/gu, ' ');

export function localDate(now = new Date()) {
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}
export function validDate(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const dateFormatter = new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeZone: 'UTC'});
export const displayDate = date => dateFormatter.format(new Date(date + 'T00:00:00Z'));

// null = omitted; undefined = invalid. Preserve decimal precision as text.
export function readField(raw, spec) {
  const value = raw.trim();
  if (!value) return null;
  if (value.length > 32) return undefined;
  if (spec.decimal) {
    if (!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(value)) return undefined;
    const [whole, fraction = ''] = value.replace(',', '.').split('.');
    const integer = (whole || '0').replace(/^0+(?=\d)/, '');
    const tail = fraction.replace(/0+$/, '');
    return integer + (tail ? '.' + tail : '');
  }
  const number = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(number) && number >= 1 ? number : undefined;
}
export function stepField(raw, spec, direction) {
  const current = readField(raw, spec);
  if (current === undefined || (current === null && direction < 0)) return raw;
  if (current === null) return String(spec.step).replace('.', ',');
  if (spec.decimal) {
    if (current === '0' && direction < 0) return '';
    const [whole, fraction = ''] = current.split('.');
    const precision = Math.max(1, fraction.length);
    const next = BigInt(whole + fraction.padEnd(precision, '0')) + BigInt(direction) * 25n * 10n ** BigInt(precision - 1);
    if (next <= 0n) return '0';
    const digits = next.toString().padStart(precision + 1, '0');
    const tail = digits.slice(-precision).replace(/0+$/, '');
    const result = digits.slice(0, -precision) + (tail ? ',' + tail : '');
    return readField(result, spec) === undefined ? raw : result;
  }
  if (current === 1 && direction < 0) return '';
  const next = Math.max(1, current + direction * spec.step);
  return Number.isSafeInteger(next) ? String(next) : raw;
}
export const fieldText = (value, spec) => value == null ? '' : spec.decimal ? String(value).replace('.', ',') : String(value);
export function summary({sets, reps, weightKg}) {
  const count = sets && reps ? sets + ' × ' + reps : sets ? sets + (sets === 1 ? ' set' : ' sets') : reps ? reps + (reps === 1 ? ' rep' : ' reps') : '';
  return [count, weightKg == null ? '' : fieldText(weightKg, FIELDS[2]) + ' kg'].filter(Boolean).join(' · ');
}
export function lastLogged(data, date, exerciseId) {
  let last;
  for (const workout of data.workouts) {
    if (workout.date >= date || (last && workout.date <= last.date)) continue;
    const exercise = workout.exercises.find(item => item.exerciseId === exerciseId);
    if (exercise && summary(exercise)) last = {date: workout.date, exercise};
  }
  return last ? summary(last.exercise) : '';
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = value => value === null || (Number.isSafeInteger(value) && value > 0);
const categoryIds = new Set(CATEGORIES.map(category => category.id));
const nameKey = ({categoryId, name}) => categoryId + ':' + normalizedName(name).toLowerCase();

export function customExercise(data, {id, name, categoryId}) {
  if (typeof id !== 'string' || !/^custom-[0-9a-f-]{36}$/.test(id) ||
      !categoryIds.has(categoryId) || typeof name !== 'string' || /[\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Enter a valid exercise name and category.');
  }
  const exercise = {id, name: normalizedName(name), categoryId};
  if (!exercise.name || exercise.name.length > NAME_LIMIT) throw new Error('Enter an exercise name (up to 80 characters).');
  if (allExercises(data).some(other => other.id === id || nameKey(other) === nameKey(exercise))) {
    throw new Error('That exercise already exists in this category.');
  }
  return exercise;
}
// Moving a custom exercise changes only its category; history and favorites
// reference its stable ID. Keep existing category-specific name validation.
export function moveCustomExercise(data, id, categoryId) {
  const exercise = data.customExercises.find(item => item.id === id);
  if (!exercise) throw new Error('Only custom exercises can change category.');
  if (exercise.categoryId === categoryId) return data;
  customExercise({...data, customExercises: data.customExercises.filter(item => item.id !== id)},
    {...exercise, categoryId});
  return {...data, customExercises: data.customExercises.map(item =>
    item.id === id ? {...item, categoryId} : item)};
}
export function removeCustomExercise(data, id, draftIds = []) {
  if (!data.customExercises.some(item => item.id === id)) throw new Error('Only custom exercises can be deleted.');
  if (data.workouts.some(workout => workout.exercises.some(item => item.exerciseId === id))) {
    throw new Error('This exercise is used in a saved workout. It cannot be deleted.');
  }
  if (draftIds.includes(id)) throw new Error('This exercise is used in the current workout draft. It cannot be deleted.');
  return {...data, customExercises: data.customExercises.filter(item => item.id !== id),
    pinnedIds: data.pinnedIds.filter(item => item !== id)};
}
export function validateData(data) {
  if (!record(data) || !Array.isArray(data.workouts) || !Array.isArray(data.customExercises) || !Array.isArray(data.pinnedIds)) {
    throw new Error('The workout data is incomplete.');
  }
  const clean = emptyData();
  for (const item of data.customExercises) {
    if (!record(item)) throw new Error('Invalid custom exercise.');
    clean.customExercises.push(customExercise(clean, item));
  }
  const ids = new Set(allExercises(clean).map(exercise => exercise.id));
  const pins = new Set();
  for (const id of data.pinnedIds) {
    if (!ids.has(id) || pins.has(id)) throw new Error('Unknown or duplicate pinned exercise.');
    pins.add(id);
  }
  clean.pinnedIds = [...pins];
  const dates = new Set();
  for (const item of data.workouts) {
    if (!record(item) || !validDate(item.date) || dates.has(item.date) ||
        !positive(item.durationMinutes) || typeof item.notes !== 'string' || item.notes.length > NOTES_LIMIT ||
        !Array.isArray(item.exercises) || !item.exercises.length) throw new Error('Invalid or duplicate workout date, or incomplete workout.');
    dates.add(item.date);
    const seen = new Set();
    const exercises = item.exercises.map(exercise => {
      if (!record(exercise) || !ids.has(exercise.exerciseId) || seen.has(exercise.exerciseId) ||
          !positive(exercise.sets) || !positive(exercise.reps) ||
          !(exercise.weightKg === null || (typeof exercise.weightKg === 'string' && readField(exercise.weightKg, FIELDS[2]) === exercise.weightKg))) {
        throw new Error('Invalid, unknown or duplicate exercise in a workout.');
      }
      seen.add(exercise.exerciseId);
      const {exerciseId, sets, reps, weightKg} = exercise;
      return {exerciseId, sets, reps, weightKg};
    });
    clean.workouts.push({date: item.date, exercises, durationMinutes: item.durationMinutes, notes: item.notes});
  }
  return clean;
}
export function upsertWorkout(data, workout) {
  return {...data, workouts: [...data.workouts.filter(item => item.date !== workout.date), workout]};
}
export function encodeBackup(data, now = new Date()) {
  return JSON.stringify({app: APP, schemaVersion: SCHEMA_VERSION, exportedAt: now.toISOString(), data: validateData(data)}, null, 2);
}
export function decodeBackup(text) {
  let backup;
  try { backup = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('This file is not valid JSON.'); }
  if (!record(backup) || backup.app !== APP || backup.schemaVersion !== SCHEMA_VERSION) {
    throw new Error('This is not a supported Moj fitness backup.');
  }
  const date = new Date(backup.exportedAt);
  if (typeof backup.exportedAt !== 'string' || !Number.isFinite(date.getTime()) || date.toISOString() !== backup.exportedAt) {
    throw new Error('The backup has an invalid export timestamp.');
  }
  return validateData(backup.data);
}
