// Rule-based training-style predictor: looks at a program's exercises, rep ranges and
// workout formats and guesses what kind of training it is. No AI / network calls.
(function (root) {
  const STYLES = {
    hypertrophy: { label: 'Bodybuilding / Hypertrophy', short: 'Hypertrophy', icon: 'dumbbell',
      about: 'Muscle growth: moderate weights for 8–20 reps, lots of isolation work. Progress by adding reps, then weight.' },
    strength: { label: 'Strength training', short: 'Strength', icon: 'barbell',
      about: 'Heavy compound lifts for lower reps. Progress by adding small amounts of weight while keeping form tight.' },
    powerlifting: { label: 'Powerlifting', short: 'Powerlifting', icon: 'weight',
      about: 'Built around squat, bench press and deadlift at low reps. Progress the big three in small, steady jumps.' },
    olympic: { label: 'Olympic weightlifting', short: 'Weightlifting', icon: 'medal',
      about: 'Snatch, clean and jerk technique and power. Speed and position matter more than grinding heavy reps.' },
    snc: { label: 'Strength & Conditioning', short: 'S&C', icon: 'zap',
      about: 'Athletic training: strength lifts plus jumps, throws and conditioning. Stay explosive and progress the main lifts.' },
    hybrid: { label: 'Hybrid / Functional fitness', short: 'Hybrid', icon: 'flame',
      about: 'Strength days plus race-style circuits (runs, sled, wall balls, carries, rowing). Progress by moving faster and heavier through stations.' },
    calisthenics: { label: 'Calisthenics', short: 'Calisthenics', icon: 'person',
      about: 'Bodyweight strength. Progress with harder variations, more reps, slower tempo or added weight.' },
    hiit: { label: 'HIIT / Conditioning', short: 'Conditioning', icon: 'heartPulse',
      about: 'Work capacity and fitness. Progress by doing more work in the same time or resting less.' },
    endurance: { label: 'Endurance', short: 'Endurance', icon: 'route',
      about: 'Longer steady efforts. Progress distance or pace gradually (about 10% a week).' },
    mobility: { label: 'Mobility / Recovery', short: 'Mobility', icon: 'waves',
      about: 'Range of motion and recovery. Progress by holding positions longer and moving deeper with control.' },
    general: { label: 'General fitness', short: 'General', icon: 'activity',
      about: 'A mix of strength and fitness work.' },
  };

  const clean = n => String(n || '').toLowerCase().replace(/['’]/g, '').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const LOADED = /\b(barbell|bb|dumbbells?|db|kettlebells?|kb|cable|machine|sandbag|weighted|loaded|plate|smith|ez bar|trap bar|landmine|band(ed)?)\b/;
  const R = {
    mobility: /stretch|mobility|yoga|foam roll|cat cow|pigeon|90 90|worlds greatest/,
    oly: /\b(power |hang |squat |split )?(clean|snatch|jerk)\b/,
    cond: /\brun\b|running|sprint|treadmill|incline walk|\bbike\b|rowing machine|row erg|ski ?erg|assault|air bike|sled|battle rope|burpee|jump rope|skipping|wall ball|farmer|carry|step overs?|jump overs?|mountain climber|sandbag (walking )?(lunge|squat)|thruster|jumping jack|shuttle|swim|cycling|running in place/,
    power: /jump|bound|pogo|\bhops?\b|plyo|slam|throw|medicine ball|explosive|push press|snatch|\bclean\b|swings?\b|skater/,
    core: /crunch|plank|v ups?|dead bug|russian twist|flutter|leg raise|knee raise|pallof|hollow|heel touch|woodchop|sit ups?|ab wheel|rollout|l sit|side bend|reach outs?|ghd isometric/,
    bw: /pull ups?|chin ups?|push ups?|\bdips?\b|muscle ups?|handstand|pistol|lever|planche|inverted row|australian|nordic|dead hang|pike|archer|skin the cat|bodyweight|air squat|bear crawl/,
    iso: /curl|extension|pushdown|kickback|lateral raise|front raise|calf raise|\bfly\b|flye|abduct|adduct|frog pump|pull through|face pull|shrug|glute bridge|hip bridge|wall angel|rear delt|wall sit|side walk|lateral walk/,
    big: /back squat|box squat|barbell squat|bench press|\bdeadlift\b|overhead press|military press|front squat/,
    glute: /hip thrust|glute|kickback|abduct|frog pump|pull through|hip extension|b stance|rdl|romanian|step ups?|bridge|good morning|side walk|lateral walk/,
  };
  const SIG = [['run', /\brun\b|running|treadmill/], ['sled', /sled/], ['wallball', /wall ball/], ['sandbag', /sandbag/],
    ['carry', /carry|farmer/], ['erg', /rowing machine|ski ?erg|row erg/], ['burpee', /burpee/], ['bike', /bike/]];

  function classify(ex) {
    const n = clean(ex.name);
    if (R.mobility.test(n)) return 'mobility';
    if (R.oly.test(n) && !/\b(dumbbell|db|kettlebell|kb)\b/.test(n)) return 'oly';
    if (R.cond.test(n)) return 'cond';
    if (R.power.test(n)) return 'power';
    if (R.core.test(n)) return LOADED.test(n) ? 'core-loaded' : 'core';
    if (R.bw.test(n) && !LOADED.test(n)) return 'bw';
    if (R.iso.test(n)) return 'iso';
    if (R.big.test(n)) return 'big';
    return 'compound';
  }
  const firstReps = r => { const m = String(r || '').match(/\d+/); return m ? +m[0] : null; };
  const isLong = ex => /(\d+)\s*min/i.test(ex.reps || '') && +RegExp.$1 >= 20 || /(\d+(\.\d+)?)\s*km/i.test(ex.reps || '') && +RegExp.$1 >= 5;

  function predict(p) {
    // Look at every exercise across all plan versions (once per name per day)
    const seen = new Set(), items = [];
    (p.variants || []).forEach(v => (v.days || []).forEach(d => (d.exercises || []).forEach(ex => {
      const k = d.id + '|' + clean(ex.name); if (seen.has(k)) return; seen.add(k);
      items.push({ ex, day: d, cls: classify(ex), n: clean(ex.name) });
    })));
    const n = items.length;
    if (!n) return { id: 'general', ...STYLES.general, confidence: 0, reasons: ['No exercises to analyse yet.'], tags: [], scores: {} };
    const c = {}; items.forEach(i => { c[i.cls] = (c[i.cls] || 0) + 1; });
    const sh = k => (c[k] || 0) / n;
    const lift = sh('iso') + sh('compound') + sh('big') + sh('core-loaded');
    const bwAll = sh('bw') + sh('core');
    const cond = sh('cond'), power = sh('power'), oly = sh('oly');
    const weightedReps = items.filter(i => ['iso', 'compound', 'big'].includes(i.cls)).map(i => firstReps(i.ex.reps)).filter(Boolean);
    const avgReps = weightedReps.length ? weightedReps.reduce((a, b) => a + b, 0) / weightedReps.length : 0;
    const heavyBig = items.filter(i => i.cls === 'big' && (firstReps(i.ex.reps) || 99) <= 6).length;
    const condDays = (p.variants[0].days || []).filter(d => d.exercises.length && d.exercises.filter(e => classify(e) === 'cond').length / d.exercises.length >= 0.5);
    const sig = new Set(); condDays.forEach(d => d.exercises.forEach(e => { const nn = clean(e.name); SIG.forEach(([k, re]) => { if (re.test(nn)) sig.add(k); }); }));
    const longCardio = items.filter(i => i.cls === 'cond' && isLong(i.ex)).length;
    const glute = items.filter(i => R.glute.test(i.n)).length;

    const s = {
      hypertrophy: lift * 1.5 + (avgReps >= 8 && avgReps <= 20 ? 0.25 : 0) + sh('iso') * 0.8 - cond * 0.6 - power * 0.5,
      strength: (sh('big') + sh('compound')) * 1.2 + (avgReps && avgReps <= 6 ? 0.6 : 0) - sh('iso') * 0.5,
      powerlifting: heavyBig / n * 5 + (avgReps && avgReps <= 5 ? 0.5 : 0),
      olympic: oly * 5,
      snc: lift >= 0.2 && power >= 0.07 ? Math.min(lift, 0.5) + power * 3 + cond * 0.8 : 0,
      hybrid: sig.size >= 4 && condDays.length ? 0.5 + condDays.length * 0.25 + cond * 1.2 : 0,
      calisthenics: bwAll * 2 - lift * 1.6,
      hiit: cond * 2 + power * 0.5 - lift * 1.3,
      endurance: longCardio / n * 6,
      mobility: sh('mobility') * 3,
    };
    const ranked = Object.entries(s).sort((a, b) => b[1] - a[1]);
    const [id, top] = ranked[0], second = ranked[1][1];
    const confidence = Math.max(0.35, Math.min(0.95, 0.5 + (top - second) / Math.max(top, 0.01) * 0.8));
    const pct = x => Math.round(x * 100) + '%';

    const reasons = [];
    if (id === 'hybrid') reasons.push(`${condDays.length} race-style circuit day${condDays.length > 1 ? 's' : ''} (${[...sig].join(', ').replace('wallball', 'wall balls').replace('erg', 'row/ski erg')})`);
    if (lift >= 0.15) reasons.push(`${pct(lift)} weighted exercises${avgReps ? `, mostly ${Math.round(avgReps)} reps` : ''}`);
    if (sh('iso') >= 0.12) reasons.push(`${c.iso} isolation moves (curls, raises, kickbacks…)`);
    if (power >= 0.05) reasons.push(`${c.power} jumps, throws or explosive lifts`);
    if (cond >= 0.05 && id !== 'hybrid') reasons.push(`${pct(cond)} conditioning work`);
    if (bwAll >= 0.15) reasons.push(`${pct(bwAll)} bodyweight & core work`);
    if (heavyBig) reasons.push(`${heavyBig} heavy squat/bench/deadlift sets`);
    if (oly) reasons.push(`${c.oly} Olympic lifts`);

    const tags = [];
    if (glute >= 5 && glute / n >= 0.15) tags.push('Glute focus');
    if (power >= 0.08 && !['snc', 'olympic'].includes(id)) tags.push('Plyometrics');
    if (cond >= 0.12 && !['hybrid', 'hiit', 'endurance'].includes(id)) tags.push('Conditioning');
    if ((sh('core') + sh('core-loaded')) >= 0.15) tags.push('Core');
    if (bwAll >= 0.2 && id !== 'calisthenics') tags.push('Bodyweight');

    return { id, ...STYLES[id], confidence, reasons: reasons.slice(0, 4), tags: tags.slice(0, 3),
      runnerUp: STYLES[ranked[1][0]].short, scores: Object.fromEntries(ranked.map(([k, v]) => [k, Math.round(v * 100) / 100])) };
  }

  const api = { STYLES, predict, classify };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TrainStyle = api;
})(typeof window !== 'undefined' ? window : globalThis);
