// =====================================================================================
// Exercise picker for the program builder: a dropdown under the exercise-name field.
// Lists your own exercises first (with the sets/reps you last programmed), then a built-in
// library grouped by muscle group. Anything typed that isn't in the list is kept as-is.
// =====================================================================================
const EX_LIBRARY = {
  legs: ['Back Squat', 'Front Squat', 'Goblet Squat', 'Box Squat', 'Hack Squat', 'Leg Press', 'Bulgarian Split Squat',
    'Walking Lunges', 'Reverse Lunges', 'Side Lunges', 'Dumbbell Step-Ups', 'Romanian Deadlift', 'Conventional Deadlift',
    'Sumo Deadlift', 'Single-Leg Romanian Deadlift', 'Hip Thrust', 'Glute Bridge', 'Cable Glute Kickback', 'Cable Pull-Through',
    'Barbell Good Morning', 'Leg Extension', 'Leg Curls', 'Nordic Hamstring Curl', 'Hip Abduction Machine', 'Banded Side Walks',
    'Standing Calf Raise', 'Seated Calf Raise', 'Wall Sit', 'Kettlebell Swing', 'Box Jumps', 'Pistol Squat'],
  back: ['Pull-Ups', 'Chin-Ups', 'Lat Pulldown', 'Seated Cable Row', 'Barbell Row', 'Single-Arm Dumbbell Row',
    'Chest-Supported Dumbbell Row', 'T-Bar Row', 'Inverted Row', 'Straight-Arm Pulldown', 'Back Extension', 'Dead Hang'],
  chest: ['Bench Press', 'Incline Bench Press', 'Dumbbell Bench Press', 'Incline Dumbbell Press', 'Chest Press Machine',
    'Cable Fly', 'Dumbbell Fly', 'Push-Ups', 'Incline Push-Ups', 'Dips'],
  shoulders: ['Overhead Press', 'Dumbbell Shoulder Press', 'Arnold Press', 'Lateral Raise', 'Cable Lateral Raise',
    'Front Raise', 'Rear Delt Fly', 'Face Pulls', 'Upright Row', 'Push Press', 'Landmine Press', 'Pike Push-Ups'],
  arms: ['Barbell Curl', 'Dumbbell Curl', 'Hammer Curl', 'Incline Dumbbell Curl', 'Preacher Curl', 'Cable Curl',
    'Tricep Pushdown', 'Overhead Tricep Extension', 'Skull Crushers', 'Close-Grip Bench Press', 'Bench Dips'],
  core: ['Plank', 'Side Plank', 'Dead Bug', 'Hollow Hold', 'Hanging Leg Raise', 'Hanging Knee Raise', 'Cable Crunch',
    'Ab Wheel Rollout', 'Russian Twist', 'Pallof Press', 'Bicycle Crunch', 'V-Ups', 'Cable Woodchop', 'Bird Dog'],
  cardio: ['Running', 'Treadmill Incline Walk', 'Rowing Machine', 'Assault Bike', 'Ski Erg', 'Sled Push', 'Sled Pull',
    'Battle Ropes', 'Burpees', 'Jump Rope', 'Wall Balls', 'Med Ball Slam', "Farmer's Carry", 'Mountain Climbers', 'Thrusters'],
  other: ['Clean', 'Power Clean', 'Snatch', 'Clean and Jerk', 'Turkish Get-Up', 'Muscle-Up', 'Handstand Hold', 'Foam Rolling', 'Stretching'],
};
const catName = id => (CATEGORIES.find(c => c.id === id) || { name: 'Other' }).name;

// Your exercises (latest prescription wins) + library entries you haven't used yet
function exerciseOptions() {
  const mine = new Map();
  const progs = [...S.programs].sort((a, b) => (a.order || 0) - (b.order || 0) || (a.addedAt || '').localeCompare(b.addedAt || ''));
  for (const p of progs) for (const v of p.variants || []) for (const d of v.days || []) for (const e of d.exercises || []) {
    if (!e.name || !e.name.trim()) continue;
    const key = exKey(e.name);
    mine.set(key, { key, name: canonName(e.name.trim()), cat: categoryOf(e.name), mine: true, rx: { sets: e.sets, reps: e.reps, rest: e.rest, tempo: e.tempo } });
  }
  for (const e of Object.values(S.logs)) {
    if (!e || !e.name) continue;
    const key = exKey(e.name);
    if (!mine.has(key)) mine.set(key, { key, name: canonName(e.name), cat: categoryOf(e.name), mine: true, rx: null });
  }
  const lib = [];
  for (const [cat, names] of Object.entries(EX_LIBRARY)) for (const name of names) {
    const key = exKey(name);
    if (!mine.has(key)) lib.push({ key, name, cat, mine: false, rx: null });
  }
  return { mine: [...mine.values()].sort((a, b) => a.name.localeCompare(b.name)), lib };
}

const picker = { input: null, items: [], active: -1, el: null };

function pickerScore(o, q) {
  const n = norm(o.name);
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.split(' ').some(w => w.startsWith(q))) return 2;
  return q.split(' ').every(w => n.includes(w)) ? 3 : -1;
}
function rxText(rx) {
  if (!rx) return '';
  const parts = [];
  if (rx.sets) parts.push(`${rx.sets} ${+rx.sets === 1 ? "set" : "sets"}`);
  if (rx.reps) parts.push(/^\d+(\s*-\s*\d+)?$/.test(String(rx.reps).trim()) ? `${rx.reps} reps` : rx.reps);
  if (rx.rest) parts.push(`rest ${rx.rest}`);
  return parts.join(', ');
}

function openPicker(input) {
  closePicker();
  picker.input = input;
  const wrap = input.closest('.ex-name');
  const el = document.createElement('div');
  el.className = 'ex-pick'; el.id = 'exPick'; el.setAttribute('role', 'listbox'); el.setAttribute('aria-label', 'Exercises');
  wrap.appendChild(el);
  picker.el = el;
  input.setAttribute('aria-expanded', 'true');
  document.body.classList.add('picking');
  renderPicker();
}
function closePicker() {
  if (picker.el) picker.el.remove();
  document.body.classList.remove('picking');
  if (picker.input) { picker.input.setAttribute('aria-expanded', 'false'); picker.input.removeAttribute('aria-activedescendant'); }
  picker.el = null; picker.input = null; picker.items = []; picker.active = -1;
}
function renderPicker() {
  const { input, el } = picker; if (!input || !el) return;
  const raw = input.value.trim(), q = norm(raw);
  const { mine, lib } = exerciseOptions();
  let html = '', items = [];
  const row = (o, i) => `<div class="ex-opt${i === picker.active ? ' on' : ''}" role="option" id="exOpt${i}" data-i="${i}" aria-selected="${i === picker.active}">
      <span class="grow"><b>${esc(o.name)}</b>${o.custom ? '<small>Add as a new exercise</small>' : o.mine && rxText(o.rx) ? `<small>Last programmed: ${esc(rxText(o.rx))}</small>` : ''}</span>
      ${o.custom ? icon('plus', 16) : `<i>${esc(catName(o.cat))}</i>`}</div>`;
  if (!q) {
    if (mine.length) { html += '<div class="ex-group">Your exercises</div>'; mine.forEach(o => { html += row(o, items.length); items.push(o); }); }
    for (const c of CATEGORIES) {
      const inCat = lib.filter(o => o.cat === c.id); if (!inCat.length) continue;
      html += `<div class="ex-group">${esc(c.name)}</div>`;
      inCat.forEach(o => { html += row(o, items.length); items.push(o); });
    }
  } else {
    const ranked = [...mine, ...lib].map(o => ({ o, s: pickerScore(o, q) })).filter(x => x.s >= 0)
      .sort((a, b) => a.s - b.s || (b.o.mine - a.o.mine) || a.o.name.localeCompare(b.o.name)).slice(0, 30).map(x => x.o);
    if (!ranked.some(o => norm(o.name) === q)) { const c = { name: raw, custom: true }; html += row(c, 0); items.push(c); }
    ranked.forEach(o => { html += row(o, items.length); items.push(o); });
  }
  picker.items = items;
  el.innerHTML = html || '<div class="ex-empty">Type a name to add your own exercise</div>';
  if (picker.active >= 0) input.setAttribute('aria-activedescendant', 'exOpt' + picker.active); else input.removeAttribute('aria-activedescendant');
}
function choosePicker(i) {
  const o = picker.items[i], input = picker.input; if (!o || !input || !draft) return;
  const [di, ei] = input.dataset.be.split('.').map(Number);
  const ex = draft.p.variants[draft.vi].days[di].exercises[ei];
  ex.name = o.name; input.value = o.name;
  // Prefill your last prescription, but only if you haven't changed the default sets/reps yet
  const pristine = ex.sets === '3' && ex.reps === '10' && !ex.rest && !ex.tempo;
  if (o.rx && pristine) {
    for (const f of ['sets', 'reps', 'rest', 'tempo']) {
      ex[f] = o.rx[f] || ''; const box = document.querySelector(`[data-be="${di}.${ei}"][data-f="${f}"]`); if (box) box.value = ex[f];
    }
  }
  closePicker(); input.blur();
}

const isNameField = t => t && t.matches && t.matches('input[data-be][data-f="name"]');
document.addEventListener('focusin', ev => { if (isNameField(ev.target) && picker.input !== ev.target) openPicker(ev.target); });
document.addEventListener('input', ev => { if (isNameField(ev.target)) { if (picker.input !== ev.target) openPicker(ev.target); picker.active = -1; renderPicker(); if (picker.el) picker.el.scrollTop = 0; } });
document.addEventListener('focusout', ev => { if (isNameField(ev.target)) setTimeout(() => { if (picker.input === ev.target && document.activeElement !== ev.target) closePicker(); }, 120); });
document.addEventListener('keydown', ev => {
  if (!picker.input || ev.target !== picker.input) return;
  const n = picker.items.length;
  if (ev.key === 'ArrowDown' && n) { ev.preventDefault(); picker.active = (picker.active + 1) % n; }
  else if (ev.key === 'ArrowUp' && n) { ev.preventDefault(); picker.active = (picker.active - 1 + n) % n; }
  else if (ev.key === 'Enter') { ev.preventDefault(); const inp = picker.input; if (picker.active >= 0) choosePicker(picker.active); else { closePicker(); inp.blur(); } return; }
  else if (ev.key === 'Escape') { closePicker(); return; }
  else return;
  renderPicker();
  const a = picker.el && picker.el.querySelector('.ex-opt.on'); if (a) a.scrollIntoView({ block: 'nearest' });
});
// Keep focus in the field while tapping the list (so it doesn't close first), then pick on click
document.addEventListener('mousedown', ev => { if (ev.target.closest('.ex-pick, .ex-list-btn')) ev.preventDefault(); });
document.addEventListener('click', ev => {
  const opt = ev.target.closest('.ex-opt'); if (opt && picker.el && picker.el.contains(opt)) { choosePicker(+opt.dataset.i); return; }
  const btn = ev.target.closest('.ex-list-btn');
  if (btn) { const input = btn.parentElement.querySelector('input'); if (picker.input === input) closePicker(); else { input.focus(); if (picker.input !== input) openPicker(input); } }
});
