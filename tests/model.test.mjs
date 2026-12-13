import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP, BUILT_INS, CATEGORIES, DURATION, FIELDS, customExercise, decodeBackup, emptyData, emptyExercise,
  emptyWorkout, encodeBackup, lastLogged, localDate, readField, stepField, summary, upsertWorkout, validDate, validateData,
  moveCustomExercise, removeCustomExercise
} from '../model.mjs';

const base = () => upsertWorkout(emptyData(), {...emptyWorkout('2024-02-29'), exercises: [emptyExercise('leg-press')]});
test('catalog retains all old stable IDs and adds only two Glutes exercises', () => {
  assert.equal(BUILT_INS.length, 37);
  assert.equal(new Set(BUILT_INS.map(e => e.id)).size, 37);
  assert.deepEqual(CATEGORIES.map(c => c.name), ['Legs', 'Glutes', 'Back', 'Chest', 'Shoulders', 'Arms', 'Abs', 'Cardio']);
  assert.deepEqual(BUILT_INS.filter(e => e.categoryId === 'glutes'), [
    {id:'cable-glute-kickback',name:'Cable Glute Kickback',categoryId:'glutes'},
    {id:'frog-pumps',name:'Frog Pumps',categoryId:'glutes'}
  ]);
  assert.deepEqual(BUILT_INS.filter(e => e.categoryId !== 'glutes').map(e => e.id), [
    'leg-press','leg-extension','seated-leg-curl','hip-abductor','hip-adductor','calf-raise','goblet-squat',
    'lat-pulldown','seated-cable-row','dumbbell-row','back-extension','assisted-pull-up',
    'machine-chest-press','pec-deck','dumbbell-bench-press','incline-dumbbell-bench-press','push-up',
    'machine-shoulder-press','dumbbell-shoulder-press','dumbbell-lateral-raise','reverse-pec-deck',
    'dumbbell-curl','cable-curl','hammer-curl','cable-triceps-pushdown','overhead-cable-triceps-extension',
    'ab-crunch-machine','cable-crunch','plank','dead-bug','treadmill','stationary-bike','elliptical','rowing-machine','stair-climber'
  ]);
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
const customId = n => 'custom-00000000-0000-4000-8000-' + String(n).padStart(12,'0');
test('moving an existing custom preserves name, ID, workouts and favorites and rejects conflicts', () => {
  const used = {id:customId(1), name:'Hip Thrust', categoryId:'legs'};
  const duplicate = {id:customId(2), name:'hip thrust', categoryId:'glutes'};
  const builtInName = {id:customId(3), name:'Cable Glute Kickback', categoryId:'legs'};
  const data = {...base(),customExercises:[used,duplicate,builtInName],pinnedIds:[used.id],
    workouts:[{...emptyWorkout('2030-01-20'),exercises:[{exerciseId:used.id,sets:3,reps:12,weightKg:'22.5'}]}]};
  const original = structuredClone(data);
  assert.throws(() => moveCustomExercise(data,used.id,'glutes'), /already exists/);
  assert.throws(() => moveCustomExercise(data,builtInName.id,'glutes'), /already exists/);
  assert.throws(() => moveCustomExercise(data,'leg-press','glutes'), /Only custom/);
  assert.throws(() => moveCustomExercise(data,used.id,'unknown'), /valid/);
  assert.equal(moveCustomExercise(data,used.id,'legs'),data);
  assert.deepEqual(data,original);
  const unblocked = removeCustomExercise(data,duplicate.id);
  const moved = moveCustomExercise(unblocked,used.id,'glutes');
  assert.deepEqual(moved,{...unblocked,customExercises:[{...used,categoryId:'glutes'},builtInName]});
  assert.deepEqual(validateData(moved),moved);
});
test('only unused customs can be removed; pins are removed together and history stays intact', () => {
  const used={id:customId(1),name:'Synthetic used',categoryId:'legs'};
  const unused={id:customId(2),name:'Synthetic unused',categoryId:'glutes'};
  const data={...base(),customExercises:[used,unused],pinnedIds:[used.id,unused.id,'leg-press'],
    workouts:[{...emptyWorkout('2030-01-20'),exercises:[emptyExercise(used.id)]}]};
  const original=structuredClone(data);
  assert.throws(()=>removeCustomExercise(data,'leg-press'),/Only custom/);
  assert.throws(()=>removeCustomExercise(data,used.id),/saved workout/);
  assert.throws(()=>removeCustomExercise(data,unused.id,[unused.id]),/current workout draft/);
  const next=removeCustomExercise(data,unused.id);
  assert.deepEqual(next,{...data,customExercises:[used],pinnedIds:[used.id,'leg-press']});
  assert.deepEqual(data,original);
  assert.deepEqual(validateData(next),next);
});
test('legacy schema 1 backups with custom Glute names in Legs import without automatic moves', () => {
  const customExercises=['Hip Thrust','Glute Bridge','Glute Bridge Machine','Cable Glute Kickback','Frog Pumps']
    .map((name,i)=>({id:customId(i+1),name,categoryId:'legs'}));
  const data={...base(),customExercises,pinnedIds:[customExercises[0].id],
    workouts:[{...emptyWorkout('2030-01-20'),exercises:[emptyExercise(customExercises[0].id)]}]};
  const raw=JSON.stringify({app:APP,schemaVersion:1,exportedAt:'2030-01-21T00:00:00.000Z',data});
  assert.deepEqual(decodeBackup(raw),data);
  const changed=moveCustomExercise(data,customExercises[0].id,'glutes');
  assert.deepEqual(decodeBackup(encodeBackup(changed)),changed);
  assert.equal(JSON.parse(encodeBackup(changed)).schemaVersion,1);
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

test('references round trip without changing history, favorites or custom IDs', () => {
  const data = base();
  const exercise = {id:"custom-00000000-0000-4000-8000-000000000001", name:"Synthetic", categoryId:"legs"};
  data.customExercises.push(exercise);
  data.pinnedIds.push(exercise.id);
  data.workouts[0].exercises[0].exerciseId = exercise.id;
  for (const reference of [
    {kind:'offline', guideId:'future-guide'}, {kind:'external', url:'https://example.test/guide'}
  ]) {
    exercise.reference = reference;
    const json = encodeBackup(data);
    assert.equal(JSON.parse(json).schemaVersion, 2);
    assert.deepEqual(decodeBackup(json), data);
    assert.throws(() => decodeBackup(JSON.stringify({...JSON.parse(json), schemaVersion:1})), /reference/i);
  }
  for (const reference of [null, {}, {kind:'offline', guideId:'../asset'},
    {kind:'external', url:'http://example.test/'}, {kind:'external', url:'https://user:pass@example.test'},
    {kind:'external', url:'javascript:alert(1)'}, {kind:'offline', guideId:'leg-press', url:'https://example.test'}]) {
    exercise.reference = reference;
    assert.throws(() => validateData(data), /reference/i);
  }
});
