import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRevisionSchedule, generateStudyPlan, planBacklogRecovery } from './scheduler';
import type { Chapter, ExamProfile, Lecture, Planner, StudyTask, Subject } from '../types/study';

const basePlanner: Planner = {
  id: 'p1',
  userId: 'u1',
  name: 'JEE Main 2027',
  description: 'Test planner',
  status: 'active',
  isPrimary: true,
  schedulingMode: 'balanced',
  dailyCapacityMinutes: 240, // 4 hours/day
  studyDays: [0, 1, 2, 3, 4, 5, 6],
  holidays: ['2026-12-01'],
  createdAt: '2026-11-29',
  updatedAt: '2026-11-29',
};

const subjects: Subject[] = [
  {
    id: 'phys',
    userId: 'u1',
    plannerId: 'p1',
    name: 'Physics',
    category: 'Science',
    examProfileIds: ['ex1'],
    priority: 'high',
    targetCompletionDate: '2026-12-20',
    estimatedHours: 40,
    color: '#2563EB',
    notes: '',
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  },
  {
    id: 'chem',
    userId: 'u1',
    plannerId: 'p1',
    name: 'Chemistry',
    category: 'Science',
    examProfileIds: ['ex1'],
    priority: 'medium',
    targetCompletionDate: '2026-12-25',
    estimatedHours: 30,
    color: '#0D9488',
    notes: '',
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  },
];

const chapters: Chapter[] = [
  {
    id: 'ch_kin',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'phys',
    title: 'Kinematics',
    status: 'in_progress',
    difficulty: 'medium',
    priority: 'high',
    estimatedHours: 8,
    prerequisiteIds: [],
    subtopics: [],
    progress: { lectures: 50, notes: 0, practice: 0, pyq: 0, revision: 0 },
    applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true },
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  },
  {
    id: 'ch_nlm',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'phys',
    title: 'Laws of Motion',
    status: 'not_started',
    difficulty: 'hard',
    priority: 'high',
    estimatedHours: 10,
    prerequisiteIds: ['ch_kin'],
    subtopics: [],
    progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 },
    applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true },
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  },
];

const exams: ExamProfile[] = [
  {
    id: 'ex1',
    userId: 'u1',
    plannerId: 'p1',
    name: 'JEE Main',
    category: 'Entrance',
    examType: 'JEE Main',
    targetDate: '2027-01-22',
    targetYear: 2027,
    priority: 'primary',
    status: 'active',
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  },
];

test('scheduler is deterministic for identical inputs and respects holidays, fixed tasks, and prerequisites', () => {
  const lectures: Lecture[] = [
    {
      id: 'l_kin',
      userId: 'u1',
      plannerId: 'p1',
      subjectId: 'phys',
      chapterId: 'ch_kin',
      title: 'Kinematics L1',
      teacherName: 'Prof. A',
      url: '',
      durationMinutes: 120,
      playbackSpeed: 1.5,
      notesMinutes: 20, // total 100m
      watchedMinutes: 0,
      resumePositionMinutes: 0,
      scheduledDate: '2026-11-29',
      priority: 'high',
      status: 'not_started',
      createdAt: '2026-11-29',
      updatedAt: '2026-11-29',
    },
    {
      id: 'l_nlm',
      userId: 'u1',
      plannerId: 'p1',
      subjectId: 'phys',
      chapterId: 'ch_nlm',
      title: 'NLM L1',
      teacherName: 'Prof. A',
      url: '',
      durationMinutes: 90,
      playbackSpeed: 1.0,
      notesMinutes: 15, // total 105m
      watchedMinutes: 0,
      resumePositionMinutes: 0,
      scheduledDate: '2026-11-29',
      priority: 'high',
      status: 'not_started',
      createdAt: '2026-11-29',
      updatedAt: '2026-11-29',
    },
  ];

  const fixedTest: StudyTask = {
    id: 't_fixed',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'chem',
    date: '2026-11-30',
    originalDate: '2026-11-30',
    taskType: 'test',
    title: 'Chemistry Weekly Test',
    estimatedMinutes: 90,
    actualMinutes: 0,
    priority: 'urgent',
    sequence: 1,
    status: 'pending',
    isFixed: true,
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  };

  const run1 = generateStudyPlan({
    planner: basePlanner,
    exams,
    subjects,
    chapters,
    lectures,
    existingTasks: [fixedTest],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 7,
  });

  const run2 = generateStudyPlan({
    planner: basePlanner,
    exams,
    subjects,
    chapters,
    lectures,
    existingTasks: [fixedTest],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 7,
  });

  // Deterministic check
  assert.deepEqual(run1.tasks, run2.tasks);
  assert.deepEqual(run1.feasibility, run2.feasibility);

  // Holiday 2026-12-01 must have zero tasks
  assert.equal(run1.tasks.filter((t) => t.date === '2026-12-01').length, 0);

  // Fixed test must stay on 2026-11-30
  const fixedOut = run1.tasks.find((t) => t.id === 't_fixed');
  assert.equal(fixedOut?.date, '2026-11-30');

  // Prerequisite: NLM lecture cannot be scheduled before Kinematics lecture
  const kinTask = run1.tasks.find((t) => t.lectureId === 'l_kin');
  const nlmTask = run1.tasks.find((t) => t.lectureId === 'l_nlm');
  assert.ok(kinTask && nlmTask);
  assert.ok(nlmTask.date > kinTask.date, 'NLM must be scheduled after prerequisite Kinematics');
});

test('scheduler reports infeasible plan honestly when workload exceeds total capacity', () => {
  const heavyTasks: StudyTask[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `heavy_${idx}`,
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'phys',
    date: '2026-11-29',
    originalDate: '2026-11-29',
    taskType: 'practice',
    title: `Heavy DPP ${idx}`,
    estimatedMinutes: 180,
    actualMinutes: 0,
    priority: 'high',
    sequence: idx + 1,
    status: 'pending',
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  }));

  const out = generateStudyPlan({
    planner: { ...basePlanner, dailyCapacityMinutes: 180 },
    exams,
    subjects,
    chapters,
    lectures: [],
    existingTasks: heavyTasks,
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 3, // max ~540m total capacity for 1800m workload
  });

  assert.equal(out.feasibility.isFeasible, false);
  assert.ok(out.feasibility.unscheduledTasks.length > 0);
  assert.ok(out.feasibility.warnings.length > 0);
});

test('backlog recovery distributes missed tasks without deleting them or exceeding daily capacity', () => {
  const backlogTasks: StudyTask[] = [
    {
      id: 'b1',
      userId: 'u1',
      plannerId: 'p1',
      subjectId: 'phys',
      date: '2026-11-25',
      originalDate: '2026-11-25',
      taskType: 'practice',
      title: 'Overdue DPP 1',
      estimatedMinutes: 60,
      actualMinutes: 0,
      priority: 'urgent',
      sequence: 1,
      status: 'pending',
      createdAt: '2026-11-25',
      updatedAt: '2026-11-25',
    },
    {
      id: 'b2',
      userId: 'u1',
      plannerId: 'p1',
      subjectId: 'chem',
      date: '2026-11-26',
      originalDate: '2026-11-26',
      taskType: 'notes',
      title: 'Overdue Notes',
      estimatedMinutes: 45,
      actualMinutes: 0,
      priority: 'medium',
      sequence: 1,
      status: 'deferred',
      createdAt: '2026-11-26',
      updatedAt: '2026-11-26',
    },
  ];

  const preview = planBacklogRecovery({
    planner: basePlanner,
    tasks: backlogTasks,
    todayStr: '2026-11-29',
    mode: 'balanced',
    windowDays: 7,
  });

  assert.equal(preview.totalBacklogMinutes, 105);
  assert.equal(preview.recoveredTasks.length, 2);
  assert.equal(preview.unfitTasks.length, 0);
  for (const rec of preview.recoveredTasks) {
    assert.ok(rec.toDate >= '2026-11-29');
  }
});

test('scheduler resets deferred task status to pending when rescheduled into horizon', () => {
  const deferredTask: StudyTask = {
    id: 'def_1',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'chem',
    date: '2026-11-28',
    originalDate: '2026-11-28',
    taskType: 'practice',
    title: 'Deferred Practice Set',
    estimatedMinutes: 45,
    actualMinutes: 0,
    priority: 'high',
    sequence: 1,
    status: 'deferred',
    createdAt: '2026-11-28',
    updatedAt: '2026-11-28',
  };

  const out = generateStudyPlan({
    planner: basePlanner,
    exams,
    subjects,
    chapters,
    lectures: [],
    existingTasks: [deferredTask],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });

  const scheduled = out.tasks.find((t) => t.id === 'def_1');
  assert.ok(scheduled);
  assert.ok(scheduled.date >= '2026-11-29');
  assert.equal(scheduled.status, 'pending');
});

test('0.2B.2B-B01: zero, negative, and non-finite daily capacity produces infeasible plan with null expectedCompletionDate', () => {
  const candidateTask: StudyTask = {
    id: 'cap_test_task',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'chem',
    date: '2026-11-29',
    originalDate: '2026-11-29',
    taskType: 'practice',
    title: 'Stoichiometry Set',
    estimatedMinutes: 60,
    actualMinutes: 0,
    priority: 'high',
    sequence: 1,
    status: 'pending',
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  };

  for (const invalidCapacity of [0, -120, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const out = generateStudyPlan({
      planner: { ...basePlanner, dailyCapacityMinutes: invalidCapacity },
      exams,
      subjects,
      chapters,
      lectures: [],
      existingTasks: [candidateTask],
      revisionRecords: [],
      startDate: '2026-11-29',
      horizonDays: 7,
    });

    assert.equal(out.feasibility.isFeasible, false);
    assert.equal(out.feasibility.expectedCompletionDate, null);
    assert.equal(out.feasibility.availableTotalCapacityMinutes, 0);
    assert.equal(out.feasibility.unscheduledTasks.length, 1);
    assert.ok(out.feasibility.warnings.length > 0);
  }
});

test('0.2B.2B-B01: zero/invalid horizonDays and all-holidays or zero-study-days windows never fabricate completion dates', () => {
  const candidateTask: StudyTask = {
    id: 'win_test_task',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'chem',
    date: '2026-11-29',
    originalDate: '2026-11-29',
    taskType: 'practice',
    title: 'Thermodynamics Drill',
    estimatedMinutes: 45,
    actualMinutes: 0,
    priority: 'high',
    sequence: 1,
    status: 'pending',
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
  };

  for (const invalidHorizon of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const out = generateStudyPlan({
      planner: basePlanner,
      exams,
      subjects,
      chapters,
      lectures: [],
      existingTasks: [candidateTask],
      revisionRecords: [],
      startDate: '2026-11-29',
      horizonDays: invalidHorizon,
    });
    assert.equal(out.feasibility.isFeasible, false);
    assert.equal(out.feasibility.expectedCompletionDate, null);
    assert.equal(out.feasibility.availableTotalCapacityMinutes, 0);
    assert.ok(out.feasibility.warnings.length > 0);
  }

  // All-holidays horizon (0 effective study days)
  const holidayOut = generateStudyPlan({
    planner: {
      ...basePlanner,
      holidays: ['2026-11-29', '2026-11-30', '2026-12-01'],
    },
    exams,
    subjects,
    chapters,
    lectures: [],
    existingTasks: [candidateTask],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 3,
  });
  assert.equal(holidayOut.feasibility.isFeasible, false);
  assert.equal(holidayOut.feasibility.expectedCompletionDate, null);
  assert.equal(holidayOut.feasibility.availableTotalCapacityMinutes, 0);
  assert.equal(holidayOut.feasibility.unscheduledTasks.length, 1);
  assert.ok(holidayOut.feasibility.warnings.some((w) => w.includes('No available study days')));
});

test('0.2B.2B-B01/G01: planBacklogRecovery and buildRevisionSchedule stay safe on zero/non-finite inputs', () => {
  const backlogTasks: StudyTask[] = [
    {
      id: 'b_zero',
      userId: 'u1',
      plannerId: 'p1',
      subjectId: 'phys',
      date: '2026-11-25',
      originalDate: '2026-11-25',
      taskType: 'practice',
      title: 'Overdue Task',
      estimatedMinutes: 60,
      actualMinutes: 0,
      priority: 'high',
      sequence: 1,
      status: 'pending',
      createdAt: '2026-11-25',
      updatedAt: '2026-11-25',
    },
    {
      id: 'b_nan',
      userId: 'u1',
      plannerId: 'p1',
      subjectId: 'phys',
      date: '2026-11-25',
      originalDate: '2026-11-25',
      taskType: 'practice',
      title: 'Corrupt Minutes Task',
      estimatedMinutes: Number.NaN,
      actualMinutes: 0,
      priority: 'medium',
      sequence: 2,
      status: 'pending',
      createdAt: '2026-11-25',
      updatedAt: '2026-11-25',
    },
  ];

  for (const cap of [0, -60, Number.NaN, Number.POSITIVE_INFINITY]) {
    const preview = planBacklogRecovery({
      planner: { ...basePlanner, dailyCapacityMinutes: cap },
      tasks: backlogTasks,
      todayStr: '2026-11-29',
      mode: 'balanced',
      windowDays: 7,
    });
    assert.equal(preview.recoveredTasks.length, 0);
    assert.equal(preview.unfitTasks.length, 2);
    assert.equal(preview.totalBacklogMinutes, 60);
  }

  const zeroWindow = planBacklogRecovery({
    planner: basePlanner,
    tasks: backlogTasks,
    todayStr: '2026-11-29',
    mode: 'balanced',
    windowDays: Number.NaN,
  });
  assert.equal(zeroWindow.recoveredTasks.length, 0);
  assert.equal(zeroWindow.unfitTasks.length, 2);

  const revisions = buildRevisionSchedule({
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'phys',
    chapterId: 'ch_kin',
    topicTitle: 'Kinematics',
    baseDate: '2026-11-29',
    intervals: [1, Number.NaN, Number.POSITIVE_INFINITY, 0, -5, 7.6],
  });
  assert.equal(revisions.length, 2);
  assert.equal(revisions[0].intervalDays, 1);
  assert.equal(revisions[1].intervalDays, 8);
});

function makeTestChapter(overrides: Partial<Chapter> & Pick<Chapter, 'id' | 'title'>): Chapter {
  return {
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'phys',
    status: 'not_started',
    difficulty: 'medium',
    priority: 'medium',
    estimatedHours: 4,
    prerequisiteIds: [],
    subtopics: [],
    progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 },
    applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true },
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
    ...overrides,
  };
}

function makeTestTask(overrides: Partial<StudyTask> & Pick<StudyTask, 'id' | 'title'>): StudyTask {
  return {
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 'phys',
    date: '2026-11-29',
    originalDate: '2026-11-29',
    taskType: 'practice',
    estimatedMinutes: 60,
    actualMinutes: 0,
    priority: 'medium',
    sequence: 1,
    status: 'pending',
    createdAt: '2026-11-29',
    updatedAt: '2026-11-29',
    ...overrides,
  };
}

test('0.2B.3 (1,2,3,4,22): topological scheduling beats priority inversion, handles 3-chains, multi-prereqs, independent interleaving, and preserves inputs', () => {
  const cleanPlanner: Planner = { ...basePlanner, holidays: [], dailyCapacityMinutes: 240 };
  const chA = makeTestChapter({ id: 'ch_a', title: 'Vectors', priority: 'low', subjectId: 'phys' });
  const chB = makeTestChapter({
    id: 'ch_b',
    title: 'Kinematics',
    priority: 'high',
    subjectId: 'phys',
    prerequisiteIds: ['ch_a'],
  });
  const chC = makeTestChapter({
    id: 'ch_c',
    title: 'Dynamics',
    priority: 'high',
    subjectId: 'phys',
    prerequisiteIds: ['ch_b'],
  });
  const chInd = makeTestChapter({
    id: 'ch_ind',
    title: 'Atomic Structure',
    priority: 'high',
    subjectId: 'chem',
    prerequisiteIds: [],
  });
  const chJoin = makeTestChapter({
    id: 'ch_join',
    title: 'Physical Optics Join',
    priority: 'high',
    subjectId: 'chem',
    prerequisiteIds: ['ch_a', 'ch_ind'],
  });

  const inputChapters = [chC, chJoin, chB, chInd, chA];
  const inputTasks = [
    makeTestTask({ id: 't_c', chapterId: 'ch_c', subjectId: 'phys', title: 'C urgent', priority: 'urgent', estimatedMinutes: 60 }),
    makeTestTask({ id: 't_b', chapterId: 'ch_b', subjectId: 'phys', title: 'B high', priority: 'high', estimatedMinutes: 60 }),
    makeTestTask({ id: 't_a', chapterId: 'ch_a', subjectId: 'phys', title: 'A low', priority: 'low', estimatedMinutes: 60 }),
    makeTestTask({ id: 't_ind1', chapterId: 'ch_ind', subjectId: 'chem', title: 'Ind 1', priority: 'high', estimatedMinutes: 120 }),
    makeTestTask({ id: 't_ind2', chapterId: 'ch_ind', subjectId: 'chem', title: 'Ind 2', priority: 'low', estimatedMinutes: 120 }),
    makeTestTask({ id: 't_join', chapterId: 'ch_join', subjectId: 'chem', title: 'Join AB', priority: 'urgent', estimatedMinutes: 60 }),
  ];

  const snapshotChapters = JSON.stringify(inputChapters);
  const snapshotTasks = JSON.stringify(inputTasks);

  const run1 = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: inputChapters,
    lectures: [],
    existingTasks: inputTasks,
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 10,
  });
  const run2 = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: inputChapters,
    lectures: [],
    existingTasks: inputTasks,
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 10,
  });

  // Scenario 22: Determinism & immutability of inputs
  assert.deepEqual(run1, run2);
  assert.equal(JSON.stringify(inputChapters), snapshotChapters);
  assert.equal(JSON.stringify(inputTasks), snapshotTasks);

  assert.equal(run1.feasibility.isFeasible, true);
  assert.equal(run1.feasibility.unscheduledTasks.length, 0);

  const byId = Object.fromEntries(run1.tasks.map((t) => [t.id, t]));
  // Scenario 1 & 2: A < B < C even though C (urgent) > B (high) > A (low)
  assert.ok(byId.t_a.date < byId.t_b.date);
  assert.ok(byId.t_b.date < byId.t_c.date);
  // Scenario 4: Independent chapter interleaves on earliest days (not forced behind A->B->C)
  assert.equal(byId.t_ind1.date, '2026-11-29');
  assert.ok(byId.t_ind2.date > byId.t_ind1.date);
  // Scenario 3: Multi-prerequisite ch_join waits for BOTH ch_a and ch_ind (t_ind2 is Day 2)
  assert.ok(byId.t_join.date > byId.t_a.date);
  assert.ok(byId.t_join.date > byId.t_ind2.date);
  assert.ok(run1.feasibility.expectedCompletionDate !== null);
});

test('0.2B.3 (5,6,7,16,17,18,19): preserved prerequisite handling across completed, in-horizon, out-of-horizon, skipped, mixed, multi-date, and regeneration', () => {
  const cleanPlanner: Planner = { ...basePlanner, holidays: [], dailyCapacityMinutes: 240 };

  // Scenarios 5, 6, 18, 19: Completed prereq, fixed in-horizon prereq, mixed candidate+preserved, multi-preserved
  const chDone = makeTestChapter({ id: 'ch_done', title: 'Done Prereq', status: 'completed', subjectId: 'phys' });
  const chAfterDone = makeTestChapter({ id: 'ch_after_done', title: 'After Done', subjectId: 'chem', prerequisiteIds: ['ch_done'] });

  const chMultiPreserved = makeTestChapter({ id: 'ch_multi_p', title: 'Multi Preserved', status: 'in_progress' });
  const chAfterMultiP = makeTestChapter({ id: 'ch_after_mp', title: 'After Multi Preserved', prerequisiteIds: ['ch_multi_p'], priority: 'high' });

  const chMixed = makeTestChapter({ id: 'ch_mixed', title: 'Mixed Cand+Fixed', status: 'in_progress' });
  const chAfterMixed = makeTestChapter({ id: 'ch_after_mixed', title: 'After Mixed', prerequisiteIds: ['ch_mixed'], priority: 'high' });

  const out = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [chDone, chAfterDone, chMultiPreserved, chAfterMultiP, chMixed, chAfterMixed],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 't_after_done', chapterId: 'ch_after_done', subjectId: 'chem', title: 'After Done Task', estimatedMinutes: 45 }),
      // Scenario 19: preserved tasks on Day 2 and Day 5
      makeTestTask({ id: 't_mp_early', chapterId: 'ch_multi_p', title: 'MP Early', date: '2026-11-30', isFixed: true, estimatedMinutes: 60 }),
      makeTestTask({ id: 't_mp_late', chapterId: 'ch_multi_p', title: 'MP Late Manual', date: '2026-12-03', isManual: true, estimatedMinutes: 60 }),
      makeTestTask({ id: 't_after_mp', chapterId: 'ch_after_mp', title: 'After MP', priority: 'urgent', estimatedMinutes: 45 }),
      // Scenario 18: ch_mixed has candidate task (likely Day 1) + fixed task on 2026-12-04
      makeTestTask({ id: 't_mix_cand', chapterId: 'ch_mixed', title: 'Mixed Cand', priority: 'high', estimatedMinutes: 45 }),
      makeTestTask({ id: 't_mix_fixed', chapterId: 'ch_mixed', title: 'Mixed Fixed', date: '2026-12-04', isFixed: true, estimatedMinutes: 45 }),
      makeTestTask({ id: 't_after_mixed', chapterId: 'ch_after_mixed', title: 'After Mixed', priority: 'urgent', estimatedMinutes: 45 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 10,
  });

  assert.equal(out.feasibility.isFeasible, true);
  const map1 = Object.fromEntries(out.tasks.map((t) => [t.id, t]));
  assert.equal(map1.t_after_done.date, '2026-11-29'); // completed prereq lets dependent start on startDate
  assert.ok(map1.t_after_mp.date > '2026-12-03'); // waits for latest preserved date (2026-12-03)
  assert.ok(map1.t_after_mixed.date > '2026-12-04'); // waits for max(candidate, preserved fixed 2026-12-04)

  // Scenario 16: Regeneration with preserved tasks never duplicates tasks & maintains prereq ordering
  const regen = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [chDone, chAfterDone, chMultiPreserved, chAfterMultiP, chMixed, chAfterMixed],
    lectures: [],
    existingTasks: out.tasks,
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 10,
  });
  assert.equal(regen.tasks.length, out.tasks.length);
  assert.equal(new Set(regen.tasks.map((t) => t.id)).size, regen.tasks.length);
  const regenMap = Object.fromEntries(regen.tasks.map((t) => [t.id, t]));
  assert.ok(regenMap.t_after_mp.date > '2026-12-03');
  assert.ok(regenMap.t_after_mixed.date > '2026-12-04');

  // Scenario 7: Preserved prerequisite outside horizon (> endDate) -> prerequisite_outside_horizon, expectedCompletionDate: null
  const chOutside = makeTestChapter({ id: 'ch_out', title: 'Future Fixed Prereq' });
  const chAfterOut = makeTestChapter({ id: 'ch_after_out', title: 'Blocked By Future Fixed', prerequisiteIds: ['ch_out'] });
  const outHorizon = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [chOutside, chAfterOut],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 't_out_fixed', chapterId: 'ch_out', title: 'Future Fixed', date: '2026-12-20', isFixed: true, estimatedMinutes: 60 }),
      makeTestTask({ id: 't_after_out', chapterId: 'ch_after_out', title: 'Waiting On Future', estimatedMinutes: 60 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 7, // ends 2026-12-05
  });
  assert.equal(outHorizon.feasibility.isFeasible, false);
  assert.equal(outHorizon.feasibility.expectedCompletionDate, null);
  assert.equal(outHorizon.feasibility.unscheduledTasks.length, 1);
  assert.equal(outHorizon.feasibility.unscheduledReasons?.[0].reason, 'prerequisite_outside_horizon');
  assert.ok(!outHorizon.feasibility.warnings.some((w) => w.includes('capacity window')));

  // Scenario 7b: Past completed preserved task (< startDate) for in_progress chapter satisfies dependency immediately
  const chPastComp = makeTestChapter({ id: 'ch_past_c', title: 'Past Completed Task Ch', status: 'in_progress' });
  const chAfterPastComp = makeTestChapter({ id: 'ch_after_past', title: 'After Past Completed', prerequisiteIds: ['ch_past_c'] });
  const pastOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [chPastComp, chAfterPastComp],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 't_past_done', chapterId: 'ch_past_c', title: 'Done Yesterday', date: '2026-11-28', status: 'completed', estimatedMinutes: 60 }),
      makeTestTask({ id: 't_after_past', chapterId: 'ch_after_past', title: 'Today Work', estimatedMinutes: 60 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });
  assert.equal(pastOut.feasibility.isFeasible, true);
  assert.equal(pastOut.tasks.find((t) => t.id === 't_after_past')?.date, '2026-11-29');

  // Scenario 17: Skipped preserved task alone does NOT satisfy prerequisite -> prerequisite_unavailable
  const chSkipped = makeTestChapter({ id: 'ch_skip', title: 'Skipped Prereq', status: 'not_started' });
  const chAfterSkip = makeTestChapter({ id: 'ch_after_skip', title: 'After Skipped', prerequisiteIds: ['ch_skip'] });
  const skipOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [chSkipped, chAfterSkip],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 't_skipped', chapterId: 'ch_skip', title: 'Skipped Item', status: 'skipped', date: '2026-11-29' }),
      makeTestTask({ id: 't_after_skip', chapterId: 'ch_after_skip', title: 'Blocked Dependent' }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });
  assert.equal(skipOut.feasibility.isFeasible, false);
  assert.equal(skipOut.feasibility.expectedCompletionDate, null);
  assert.equal(skipOut.feasibility.unscheduledReasons?.[0].reason, 'prerequisite_unavailable');
  assert.ok(!skipOut.feasibility.warnings.some((w) => w.includes('capacity window')));
});

test('0.2B.3 (8,9,10,11,12,20): missing, duplicate, self, 2-cycle, 3-cycle + downstream, completed cycle edges, and zero-task non-completed prerequisite', () => {
  const cleanPlanner: Planner = { ...basePlanner, holidays: [], dailyCapacityMinutes: 240 };

  // Scenario 8 & 12: Missing + duplicate missing IDs emit single diagnostic & null completion date
  const chMissing = makeTestChapter({
    id: 'ch_miss',
    title: 'Missing Prereq Ch',
    prerequisiteIds: ['no_such_ch', 'no_such_ch'],
  });
  const missOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [chMissing],
    lectures: [],
    existingTasks: [makeTestTask({ id: 't_miss', chapterId: 'ch_miss', title: 'Miss Task' })],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 7,
  });
  assert.equal(missOut.feasibility.isFeasible, false);
  assert.equal(missOut.feasibility.expectedCompletionDate, null);
  assert.equal(missOut.feasibility.dependencyIssues?.length, 1);
  assert.deepEqual(missOut.feasibility.dependencyIssues?.[0].relatedChapterIds, ['no_such_ch']);
  assert.equal(missOut.feasibility.unscheduledReasons?.[0].reason, 'missing_prerequisite');
  assert.ok(!missOut.feasibility.warnings.some((w) => w.includes('capacity window')));

  // Scenario 9: Direct self-dependency
  const chSelf = makeTestChapter({ id: 'ch_self', title: 'Self Loop', prerequisiteIds: ['ch_self'] });
  const selfOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [chSelf],
    lectures: [],
    existingTasks: [makeTestTask({ id: 't_self', chapterId: 'ch_self', title: 'Self Task' })],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 7,
  });
  assert.equal(selfOut.feasibility.isFeasible, false);
  assert.equal(selfOut.feasibility.expectedCompletionDate, null);
  assert.equal(selfOut.feasibility.unscheduledReasons?.[0].reason, 'self_dependency');
  assert.ok(!selfOut.feasibility.warnings.some((w) => w.includes('capacity window')));

  // Scenario 10: Two-chapter circular dependency
  const cyc1 = makeTestChapter({ id: 'c1', title: 'Cycle 1', prerequisiteIds: ['c2'] });
  const cyc2 = makeTestChapter({ id: 'c2', title: 'Cycle 2', prerequisiteIds: ['c1'] });
  const twoCycleOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [cyc1, cyc2],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 'tc1', chapterId: 'c1', title: 'Cycle 1 Task', priority: 'urgent' }),
      makeTestTask({ id: 'tc2', chapterId: 'c2', title: 'Cycle 2 Task', priority: 'low' }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 7,
  });
  assert.equal(twoCycleOut.feasibility.isFeasible, false);
  assert.equal(twoCycleOut.feasibility.expectedCompletionDate, null);
  assert.equal(twoCycleOut.feasibility.unscheduledTasks.length, 2);
  assert.ok(twoCycleOut.feasibility.unscheduledReasons?.every((r) => r.reason === 'circular_prerequisite'));
  assert.ok(!twoCycleOut.feasibility.warnings.some((w) => w.includes('capacity window')));

  // Scenario 11: Longer cycle (A -> B -> C -> A) with downstream dependent D -> C (tasks retained in output)
  const lA = makeTestChapter({ id: 'la', title: 'LA', prerequisiteIds: ['lc'] });
  const lB = makeTestChapter({ id: 'lb', title: 'LB', prerequisiteIds: ['la'] });
  const lC = makeTestChapter({ id: 'lc', title: 'LC', prerequisiteIds: ['lb'] });
  const lD = makeTestChapter({ id: 'ld', title: 'LD Downstream', prerequisiteIds: ['lc'] });
  const longCycleOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [lA, lB, lC, lD],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 't_la', chapterId: 'la', title: 'Task LA' }),
      makeTestTask({ id: 't_lb', chapterId: 'lb', title: 'Task LB' }),
      makeTestTask({ id: 't_lc', chapterId: 'lc', title: 'Task LC' }),
      makeTestTask({ id: 't_ld', chapterId: 'ld', title: 'Task LD' }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 7,
  });
  assert.equal(longCycleOut.feasibility.isFeasible, false);
  assert.equal(longCycleOut.feasibility.expectedCompletionDate, null);
  assert.equal(longCycleOut.tasks.length, 4); // retained, never deleted
  const longReasons = Object.fromEntries(
    (longCycleOut.feasibility.unscheduledReasons ?? []).map((r) => [r.taskId, r.reason])
  );
  assert.equal(longReasons.t_la, 'circular_prerequisite');
  assert.equal(longReasons.t_lb, 'circular_prerequisite');
  assert.equal(longReasons.t_lc, 'circular_prerequisite');
  assert.equal(longReasons.t_ld, 'prerequisite_unscheduled');

  // Completed chapter edges do not create active dependency cycles
  const compA = makeTestChapter({ id: 'comp_a', title: 'Comp A', status: 'completed', prerequisiteIds: ['act_b'] });
  const actB = makeTestChapter({ id: 'act_b', title: 'Act B', status: 'not_started', prerequisiteIds: ['comp_a'] });
  const compCycleOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [compA, actB],
    lectures: [],
    existingTasks: [makeTestTask({ id: 't_act_b', chapterId: 'act_b', title: 'Active B Task' })],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });
  assert.equal(compCycleOut.feasibility.isFeasible, true);
  assert.equal(compCycleOut.tasks[0].date, '2026-11-29');

  // Scenario 20: Zero-task non-completed prerequisite
  const zeroTaskPrereq = makeTestChapter({ id: 'ch_zero_p', title: 'Zero Task Prereq', status: 'not_started' });
  const afterZeroTask = makeTestChapter({ id: 'ch_after_zt', title: 'After Zero Task', prerequisiteIds: ['ch_zero_p'] });
  const zeroTaskOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [zeroTaskPrereq, afterZeroTask],
    lectures: [],
    existingTasks: [makeTestTask({ id: 't_after_zt', chapterId: 'ch_after_zt', title: 'Blocked By Zero Task' })],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });
  assert.equal(zeroTaskOut.feasibility.isFeasible, false);
  assert.equal(zeroTaskOut.feasibility.expectedCompletionDate, null);
  assert.equal(zeroTaskOut.feasibility.unscheduledReasons?.[0].reason, 'prerequisite_unavailable');
  assert.ok(!zeroTaskOut.feasibility.warnings.some((w) => w.includes('capacity window')));
});

test('0.2B.3 (13,14,15,21,23,24): capacity overflow chains, multi-task partial prereq failure, zero capacity + cycles, planner isolation, override, and invalid-duration prereq', () => {
  const cleanPlanner: Planner = { ...basePlanner, holidays: [], dailyCapacityMinutes: 200 }; // 180m effective cap/day

  // Scenario 13: Dependency chain A -> B -> C exceeding 2-day capacity
  const ch1 = makeTestChapter({ id: 'ch1', title: 'Step 1' });
  const ch2 = makeTestChapter({ id: 'ch2', title: 'Step 2', prerequisiteIds: ['ch1'] });
  const ch3 = makeTestChapter({ id: 'ch3', title: 'Step 3', prerequisiteIds: ['ch2'] });
  const chainOverflow = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [ch1, ch2, ch3],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 's1', chapterId: 'ch1', title: 'S1', estimatedMinutes: 120 }),
      makeTestTask({ id: 's2', chapterId: 'ch2', title: 'S2', estimatedMinutes: 120 }),
      makeTestTask({ id: 's3', chapterId: 'ch3', title: 'S3', estimatedMinutes: 120 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 2,
  });
  assert.equal(chainOverflow.feasibility.isFeasible, false);
  assert.equal(chainOverflow.tasks.find((t) => t.id === 's1')?.date, '2026-11-29');
  assert.equal(chainOverflow.tasks.find((t) => t.id === 's2')?.date, '2026-11-30');
  assert.equal(chainOverflow.feasibility.unscheduledReasons?.[0].taskId, 's3');
  assert.equal(chainOverflow.feasibility.unscheduledReasons?.[0].reason, 'capacity');
  assert.ok(chainOverflow.feasibility.expectedCompletionDate !== null);

  // Scenario 15: Multi-task prerequisite where Task A1 fits Day 1, Task A2 fails capacity -> B MUST stay blocked
  const multiA = makeTestChapter({ id: 'ma', title: 'Multi-task Prereq' });
  const depB = makeTestChapter({ id: 'db', title: 'Dependent B', prerequisiteIds: ['ma'] });
  const partialFail = generateStudyPlan({
    planner: cleanPlanner, // 180m effective/day
    exams,
    subjects,
    chapters: [multiA, depB],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 'ma_1', chapterId: 'ma', title: 'A1 small', priority: 'urgent', estimatedMinutes: 100 }),
      makeTestTask({ id: 'ma_2', chapterId: 'ma', title: 'A2 too large', priority: 'low', estimatedMinutes: 190 }), // exceeds 180m/day cap
      makeTestTask({ id: 'db_1', chapterId: 'db', title: 'B small fits day2 if unlocked', priority: 'high', estimatedMinutes: 60 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 4,
  });
  assert.equal(partialFail.feasibility.isFeasible, false);
  assert.equal(partialFail.tasks.find((t) => t.id === 'ma_1')?.date, '2026-11-29');
  const pfReasons = Object.fromEntries(
    (partialFail.feasibility.unscheduledReasons ?? []).map((r) => [r.taskId, r.reason])
  );
  assert.equal(pfReasons.ma_2, 'capacity');
  assert.equal(pfReasons.db_1, 'prerequisite_unscheduled');

  // Scenario 14: Zero capacity combined with valid chain + cyclic chain
  const zeroCapDeps = generateStudyPlan({
    planner: { ...cleanPlanner, dailyCapacityMinutes: 0 },
    exams,
    subjects,
    chapters: [
      ch1,
      ch2,
      makeTestChapter({ id: 'zc1', title: 'Zero Cycle 1', prerequisiteIds: ['zc2'] }),
      makeTestChapter({ id: 'zc2', title: 'Zero Cycle 2', prerequisiteIds: ['zc1'] }),
    ],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 'z_s1', chapterId: 'ch1', title: 'Valid Prereq', estimatedMinutes: 60 }),
      makeTestTask({ id: 'z_s2', chapterId: 'ch2', title: 'Valid Dep', estimatedMinutes: 60 }),
      makeTestTask({ id: 'z_c1', chapterId: 'zc1', title: 'Zero Cyc 1', estimatedMinutes: 60 }),
      makeTestTask({ id: 'z_c2', chapterId: 'zc2', title: 'Zero Cyc 2', estimatedMinutes: 60 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });
  assert.equal(zeroCapDeps.feasibility.isFeasible, false);
  assert.equal(zeroCapDeps.feasibility.expectedCompletionDate, null);
  const zReasons = Object.fromEntries(
    (zeroCapDeps.feasibility.unscheduledReasons ?? []).map((r) => [r.taskId, r.reason])
  );
  assert.equal(zReasons.z_s1, 'no_effective_capacity');
  assert.equal(zReasons.z_s2, 'prerequisite_unscheduled');
  assert.equal(zReasons.z_c1, 'circular_prerequisite');
  assert.equal(zReasons.z_c2, 'circular_prerequisite');

  // Scenario 21: Planner isolation when another planner holds matching chapter ID (completed in p2, not in p1)
  const p2CompletedShared = makeTestChapter({ id: 'shared_ch', plannerId: 'p2', title: 'Other Planner Done', status: 'completed' });
  const p1PendingDep = makeTestChapter({ id: 'p1_dep', plannerId: 'p1', title: 'P1 Dependent', prerequisiteIds: ['shared_ch'] });
  const isolatedOut = generateStudyPlan({
    planner: cleanPlanner, // p1
    exams,
    subjects,
    chapters: [p2CompletedShared, p1PendingDep],
    lectures: [],
    existingTasks: [makeTestTask({ id: 't_p1_dep', plannerId: 'p1', chapterId: 'p1_dep', title: 'P1 Dep Task' })],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });
  assert.equal(isolatedOut.feasibility.isFeasible, false);
  assert.equal(isolatedOut.feasibility.unscheduledReasons?.[0].reason, 'missing_prerequisite');

  // Scenario 23: Explicit allowPrerequisiteOverride: true bypasses cycle/missing/order checks while keeping capacity limits
  const overrideOut = generateStudyPlan({
    planner: { ...cleanPlanner, dailyCapacityMinutes: 200 }, // 180m effective
    exams,
    subjects,
    chapters: [
      makeTestChapter({ id: 'ov_miss', title: 'Missing Ref', prerequisiteIds: ['nonexistent'] }),
      makeTestChapter({ id: 'ov_self', title: 'Self Ref', prerequisiteIds: ['ov_self'] }),
    ],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 'ov_1', chapterId: 'ov_miss', title: 'Override Missing Fit', estimatedMinutes: 100 }),
      makeTestTask({ id: 'ov_2', chapterId: 'ov_self', title: 'Override Self Over Cap', estimatedMinutes: 200 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 3,
    allowPrerequisiteOverride: true,
  });
  assert.equal(overrideOut.feasibility.dependencyIssues?.length, 0);
  assert.equal(overrideOut.tasks.find((t) => t.id === 'ov_1')?.date, '2026-11-29');
  assert.equal(overrideOut.feasibility.unscheduledReasons?.length, 1);
  assert.equal(overrideOut.feasibility.unscheduledReasons?.[0].taskId, 'ov_2');
  assert.equal(overrideOut.feasibility.unscheduledReasons?.[0].reason, 'capacity');

  // Scenario 24: Invalid-duration prerequisite blocks dependent cleanly & keeps expectedCompletionDate null
  const badDurPrereq = makeTestChapter({ id: 'ch_bad_dur', title: 'Zero Min Prereq' });
  const badDurDep = makeTestChapter({ id: 'ch_bad_dep', title: 'Waits On Zero Min', prerequisiteIds: ['ch_bad_dur'] });
  const badDurOut = generateStudyPlan({
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [badDurPrereq, badDurDep],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 't_bad_dur', chapterId: 'ch_bad_dur', title: 'Corrupt 0m Task', estimatedMinutes: 0 }),
      makeTestTask({ id: 't_bad_dep', chapterId: 'ch_bad_dep', title: 'Dependent Task', estimatedMinutes: 60 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  });
  assert.equal(badDurOut.feasibility.isFeasible, false);
  assert.equal(badDurOut.feasibility.expectedCompletionDate, null);
  const bdReasons = Object.fromEntries(
    (badDurOut.feasibility.unscheduledReasons ?? []).map((r) => [r.taskId, r.reason])
  );
  assert.equal(bdReasons.t_bad_dur, 'invalid_duration');
  assert.equal(bdReasons.t_bad_dep, 'prerequisite_unscheduled');
});

test('0.2B.3-FIX1 (P3-02): multiple disjoint cycles report separate cycle members, isolate unrelated tasks, and tolerate missing prerequisiteIds', () => {
  const cleanPlanner: Planner = { ...basePlanner, holidays: [], dailyCapacityMinutes: 240 };

  const c1 = makeTestChapter({ id: 'c1', title: 'Cycle A-1', prerequisiteIds: ['c2'] });
  const c2 = makeTestChapter({ id: 'c2', title: 'Cycle A-2', prerequisiteIds: ['c1'] });
  const c3 = makeTestChapter({ id: 'c3', title: 'Cycle B-1', prerequisiteIds: ['c4'] });
  const c4 = makeTestChapter({ id: 'c4', title: 'Cycle B-2', prerequisiteIds: ['c3'] });
  const validInd = makeTestChapter({ id: 'valid_ind', title: 'Unrelated Valid Chapter', prerequisiteIds: [] });
  const malformedCh = makeTestChapter({
    id: 'malformed_ch',
    title: 'Missing Prereq Array',
    subjectId: 'chem',
    prerequisiteIds: undefined as unknown as string[],
  });

  const input = {
    planner: cleanPlanner,
    exams,
    subjects,
    chapters: [c1, c2, c3, c4, validInd, malformedCh],
    lectures: [],
    existingTasks: [
      makeTestTask({ id: 't_c1', chapterId: 'c1', title: 'Task C1', priority: 'urgent' }),
      makeTestTask({ id: 't_c2', chapterId: 'c2', title: 'Task C2', priority: 'high' }),
      makeTestTask({ id: 't_c3', chapterId: 'c3', title: 'Task C3', priority: 'medium' }),
      makeTestTask({ id: 't_c4', chapterId: 'c4', title: 'Task C4', priority: 'low' }),
      makeTestTask({ id: 't_ok', chapterId: 'valid_ind', subjectId: 'phys', title: 'Valid Independent Task', estimatedMinutes: 60 }),
      makeTestTask({ id: 't_mal', chapterId: 'malformed_ch', subjectId: 'chem', title: 'Malformed Prereq Task', estimatedMinutes: 60 }),
    ],
    revisionRecords: [],
    startDate: '2026-11-29',
    horizonDays: 5,
  };

  const run1 = generateStudyPlan(input);
  const run2 = generateStudyPlan(input);

  // Determinism across repeated runs
  assert.deepEqual(run1, run2);

  assert.equal(run1.feasibility.isFeasible, false);
  assert.equal(run1.feasibility.expectedCompletionDate, null);

  // All 4 cycle chapters reported as circular_prerequisite with exact per-cycle member lists
  const depByChapter = Object.fromEntries(
    (run1.feasibility.dependencyIssues ?? []).map((d) => [d.chapterId, d])
  );
  assert.equal(Object.keys(depByChapter).length, 4);
  assert.equal(depByChapter.c1?.type, 'circular_prerequisite');
  assert.equal(depByChapter.c2?.type, 'circular_prerequisite');
  assert.equal(depByChapter.c3?.type, 'circular_prerequisite');
  assert.equal(depByChapter.c4?.type, 'circular_prerequisite');
  assert.deepEqual(depByChapter.c1?.relatedChapterIds, ['c1', 'c2']);
  assert.deepEqual(depByChapter.c2?.relatedChapterIds, ['c1', 'c2']);
  assert.deepEqual(depByChapter.c3?.relatedChapterIds, ['c3', 'c4']);
  assert.deepEqual(depByChapter.c4?.relatedChapterIds, ['c3', 'c4']);

  // Unscheduled task diagnostics cover only the 4 cycle tasks
  const reasonByTask = Object.fromEntries(
    (run1.feasibility.unscheduledReasons ?? []).map((r) => [r.taskId, r.reason])
  );
  assert.deepEqual(reasonByTask, {
    t_c1: 'circular_prerequisite',
    t_c2: 'circular_prerequisite',
    t_c3: 'circular_prerequisite',
    t_c4: 'circular_prerequisite',
  });

  // Unrelated valid & malformed-prerequisiteIds tasks schedule cleanly on startDate
  assert.equal(run1.tasks.find((t) => t.id === 't_ok')?.date, '2026-11-29');
  assert.equal(run1.tasks.find((t) => t.id === 't_mal')?.date, '2026-11-29');
});



