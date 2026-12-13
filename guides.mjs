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
export const hipThrustUrl = 'https://www.muscleandstrength.com/exercises/bodyweight-hip-thrust';
export function exerciseReference(exercise) {
  const builtIn = offlineGuides.find(guide => guide.exerciseId === exercise.id);
  return builtIn ? {kind:'offline', guideId:builtIn.id} : exercise.reference;
}
