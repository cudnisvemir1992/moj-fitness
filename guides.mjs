// The ID also identifies the original RepDB pair in guides/repdb.
export const offlineGuides = [
  {id:'seated-db-press', exerciseId:'dumbbell-shoulder-press', name:'Dumbbell Shoulder Press',
    start:'Seated against the backrest, dumbbells at shoulder height.', peak:'Dumbbells overhead, back supported.'},
  {id:'machine-reverse-fly', exerciseId:'reverse-pec-deck', name:'Reverse Pec Deck',
    start:'Facing the machine with arms forward.', peak:'Handles spread apart, arms out to the sides.'},
  {id:'tricep-pushdown', exerciseId:'cable-triceps-pushdown', name:'Cable Triceps Pushdown',
    start:'Elbows bent, hands on the high-pulley attachment.', peak:'Hands lowered, elbows extended.'},
  {id:'plate-loaded-glute-drive', name:'Glute Bridge Machine',
    start:'Hips lowered under the padded lever, feet on the platform.', peak:'Hips lifted against the lever.'},
  {id:'hammer-curl', exerciseId:'hammer-curl', name:'Hammer Curl',
    start:'Dumbbells at the sides, palms facing inward.', peak:'Elbows bent, palms still facing inward.'},
  {id:'leg-press', exerciseId:'leg-press', name:'Leg Press',
    start:'Feet on the platform, knees bent.', peak:'Platform pressed away, legs extended.'},
  {id:'pec-deck', exerciseId:'pec-deck', name:'Pec Deck',
    start:'Back against the pad, handles apart.', peak:'Handles together in front of the chest.'}
];
const repdbGuide = slug => 'https://exercise-dataset.com/exercise/' + slug + '/';
// References are keyed by stable built-in IDs and are never stored in a workout or backup.
const externalGuides = new Map([
  ['leg-extension', repdbGuide('leg-extension')],
  ['seated-leg-curl', repdbGuide('seated-leg-curl')],
  ['hip-abductor', repdbGuide('hip-abduction')],
  ['hip-adductor', 'https://www.strengthlog.com/hip-adduction-machine/'],
  ['calf-raise', repdbGuide('bodyweight-calf-raise')],
  ['goblet-squat', repdbGuide('db-goblet-squat')],
  ['cable-glute-kickback', repdbGuide('cable-kickback')],
  ['frog-pumps', 'https://www.strengthlog.com/frog-pumps/'],
  ['lat-pulldown', 'https://www.strengthlog.com/lat-pulldown-with-pronated-grip/'],
  ['seated-cable-row', repdbGuide('seated-cable-row')],
  ['dumbbell-row', repdbGuide('single-arm-db-row')],
  ['back-extension', repdbGuide('machine-back-extension')],
  ['assisted-pull-up', 'https://www.strengthlog.com/assisted-pull-up/'],
  ['machine-chest-press', repdbGuide('chest-press-machine')],
  ['dumbbell-bench-press', repdbGuide('db-bench-press')],
  ['incline-dumbbell-bench-press', 'https://www.strengthlog.com/dumbbell-incline-press/'],
  ['push-up', repdbGuide('push-up')],
  ['machine-shoulder-press', repdbGuide('machine-shoulder-press')],
  ['dumbbell-lateral-raise', repdbGuide('lateral-raise')],
  ['dumbbell-curl', repdbGuide('bicep-curl')],
  ['cable-curl', repdbGuide('cable-curl')],
  ['overhead-cable-triceps-extension', repdbGuide('cable-overhead-tricep-extension')],
  ['ab-crunch-machine', repdbGuide('machine-seated-crunch')],
  ['cable-crunch', repdbGuide('cable-crunch')],
  ['plank', repdbGuide('plank')],
  ['dead-bug', repdbGuide('dead-bug')],
  // University of Guelph's illustrated treadmill slide covers walking, jogging and running.
  ['treadmill', 'https://www.uoguelph.ca/wellnessatwork/system/files/Slides%20Safely%20and%20Sustainably%20Increase%20Your%20Acitivity%20Levels.pdf#page=23'],
  ['stationary-bike', repdbGuide('stationary-bike')],
  ['elliptical', repdbGuide('elliptical-trainer')],
  ['rowing-machine', repdbGuide('rowing-machine')],
  ['stair-climber', repdbGuide('stair-climber')]
]);

export const hipThrustUrl = 'https://www.muscleandstrength.com/exercises/bodyweight-hip-thrust';
export function exerciseReference(exercise) {
  const builtIn = offlineGuides.find(guide => guide.exerciseId === exercise.id);
  if (builtIn) return {kind:'offline', guideId:builtIn.id};
  const url = externalGuides.get(exercise.id);
  return url ? {kind:'external', url} : exercise.reference;
}
