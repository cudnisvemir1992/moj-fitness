import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP, BUILT_INS, CATEGORIES, DURATION, FIELDS, customExercise, decodeBackup, emptyData, emptyExercise,
  emptyWorkout, encodeBackup, lastLogged, localDate, readField, stepField, summary, upsertWorkout, validDate, validateData
} from '../model.mjs';

const base = () => upsertWorkout(emptyData(), {...emptyWorkout('2024-02-29'), exercises: [emptyExercise('leg-press')]});
test('catalog has 35 unique stable IDs across the seven categories', () => {
  assert.equal(BUILT_INS.length, 35);
  assert.equal(new Set(BUILT_INS.map(e => e.id)).size, 35);
  assert.deepEqual(CATEGORIES.map(c => c.name), ['Legs', 'Back', 'Chest', 'Shoulders', 'Arms', 'Abs', 'Cardio']);
});
test('calendar dates validate without normalizing impossible dates', () => {
  assert.equal(localDate(new Date(2024, 1, 29, 23, 59)), '2024-02-29');
  for (const date of ['2023-02-29', '2024-02-30', '2024-13-01', '0000-01-01', '2024-2-9']) assert.equal(validDate(date), false);
  assert.equal(validDate('2024-02-29'), true);
});
test('a same-day edit replaces only that workout', () => {
  const initial = upsertWorkout(base(), {...emptyWorkout('2024-03-01'), exercises: [emptyExercise('treadmill')]});
  const edited = upsertWorkout(initial, {...initial.workouts[0], notes: 'Synthetic edit'});
  assert.equal(edited.workouts.length, 2);
  assert.equal(edited.workouts.find(w => w.date === '2024-02-29').notes, 'Synthetic edit');
  assert.equal(edited.workouts.find(w => w.date === '2024-03-01').exercises[0].exerciseId, 'treadmill');
  assert.equal(initial.workouts[0].notes, '');
});
test('optional fields, actual zero weight, comma and period are distinct', () => {
  const [sets, reps, weight] = FIELDS;
  for (const spec of [sets, reps, weight, DURATION]) assert.equal(readField('', spec), null);
  assert.equal(readField('0', weight), '0');
  assert.equal(readField('0', sets), undefined);
  assert.equal(readField(' 02,750 ', weight), '2.75');
  assert.equal(readField('.75', weight), '0.75');
  for (const raw of ['-2.5', '2,5.1', 'NaN', 'Infinity', '1e3', '2,']) assert.equal(readField(raw, weight), undefined);
  assert.equal(summary(emptyExercise('leg-press')), '');
  assert.equal(summary({sets: 2, reps: null, weightKg: '0'}), '2 sets · 0 kg');
});
test('stepping starts at the step, is exact, never goes negative and can clear', () => {
  const [sets, reps, weight] = FIELDS;
  assert.deepEqual(FIELDS.map(spec => stepField('', spec, 1)), ['1', '1', '2,5']);
  assert.equal(stepField('', sets, -1), '');
  assert.equal(stepField('1', reps, -1), '');
  assert.equal(stepField('1,25', weight, -1), '0');
  assert.equal(stepField('0', weight, -1), '');
  assert.equal(stepField('2,12345678912345678', weight, 1), '4,62345678912345678');
  assert.equal(stepField('2,12345678912345678', weight, -1), '0');
});
test('custom names have stable IDs and normalized category-specific uniqueness', () => {
  const id = 'custom-00000000-0000-4000-8000-000000000001';
  const custom = {id, name: '  Synthetic   Row  ', categoryId: 'back'};
  assert.equal(customExercise(emptyData(), custom).name, 'Synthetic Row');
  assert.throws(() => customExercise(emptyData(), {...custom, name: ' LAT  pulldown'}), /already exists/);
  assert.throws(() => customExercise(emptyData(), {...custom, categoryId: 'unknown'}), /valid/);
});
test('last logged skips blank and current/future workouts without filling fields', () => {
  const weight = value => ({...emptyExercise('leg-press'), weightKg: value});
  const workout = (date, exercise) => ({...emptyWorkout(date), exercises: [exercise]});
  const data = {...emptyData(), workouts: [
    workout('2024-01-01', weight('0')), workout('2024-01-02', weight(null)),
    workout('2024-01-03', weight('2.75')), workout('2024-01-04', weight('90'))
  ]};
  assert.equal(lastLogged(data, '2024-01-03', 'leg-press'), '0 kg');
  assert.equal(lastLogged(data, '2024-01-04', 'leg-press'), '2,75 kg');
  assert.equal(emptyExercise('leg-press').weightKg, null);
});
test('backup round-trips workouts, custom exercises and pins with version metadata', () => {
  const exercise = {id: 'custom-00000000-0000-4000-8000-000000000002', name: 'Synthetic Move', categoryId: 'legs'};
  const data = {...base(), customExercises: [exercise], pinnedIds: [exercise.id, 'leg-press']};
  const json = encodeBackup(data, new Date('2024-02-29T12:00:00Z'));
  assert.equal(JSON.parse(json).app, APP);
  assert.equal(JSON.parse(json).schemaVersion, 1);
  assert.deepEqual(decodeBackup(json), data);
});
test('restore rejects invalid JSON, schema, dates, IDs and numbers before use', () => {
  assert.throws(() => decodeBackup('{'), /not valid JSON/);
  const backup = JSON.parse(encodeBackup(base()));
  for (const fields of [{app: 'other'}, {schemaVersion: 9}, {exportedAt: 'bad'}]) {
    assert.throws(() => decodeBackup(JSON.stringify({...backup, ...fields})));
  }
  for (const update of [
    data => data.workouts.push({...data.workouts[0]}),
    data => data.workouts[0].date = '2023-02-29',
    data => data.pinnedIds.push('missing'),
    data => data.workouts[0].exercises.push({...data.workouts[0].exercises[0]}),
    data => data.workouts[0].exercises[0].weightKg = '-1',
    data => data.workouts[0].exercises[0].sets = 0
  ]) {
    const data = structuredClone(backup.data);
    update(data);
    assert.throws(() => decodeBackup(JSON.stringify({...backup, data})));
  }
  assert.deepEqual(validateData(backup.data), base());
});
