import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateChapterCompletion,
  calculateLecturePlannedMinutes,
  calculatePracticeAccuracy,
  calculatePracticeCompletion,
  calculateTestAnalytics,
  computeDashboardMetrics,
  DEFAULT_CHAPTER_WEIGHTS,
  findDuplicateLectures,
  formatMinutes,
} from './calculations';
import {
  VIEW_NUMERIC_BOUNDS,
  addPracticeRecordToWorkspace,
  parseFiniteNumberInput,
  parseRevisionIntervalsInput,
  sanitizeCapacityMinutes,
  sanitizeHorizonDays,
  sanitizePracticeRecordCounts,
  updatePracticeRecordInWorkspace,
  validateChapterOwnership,
  validateExamProfileIdsOwnership,
  validateExamProfileOwnership,
  validateLectureOwnership,
  validatePlannerExists,
  validatePracticeCountsInput,
  validatePracticeRecordCandidate,
  validatePrerequisiteChapterIds,
  validateStudyTaskLinks,
  validateSubjectOwnership,
  validateTestRecordLinks,
} from './numericValidation';
import { createInitialSeedState } from '../data/seedData';
import type { Chapter, Lecture, TestRecord } from '../types/study';

test('lecture planned minutes accounts for playback speed and notes duration', () => {
  // PRD Example: 120m @ 1.5x + 20m notes = 100m
  assert.equal(calculateLecturePlannedMinutes(120, 1.5, 20), 100);
  assert.equal(calculateLecturePlannedMinutes(90, 1.0, 15), 105);
  assert.equal(calculateLecturePlannedMinutes(60, 2.0, 10), 40);
});

test('chapter completion uses configurable weights and excludes non-applicable components fairly', () => {
  const baseChapter: Chapter = {
    id: 'ch1',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 's1',
    title: 'Electrostatics',
    status: 'in_progress',
    difficulty: 'hard',
    priority: 'high',
    estimatedHours: 14,
    prerequisiteIds: [],
    subtopics: [],
    progress: { lectures: 100, notes: 0, practice: 0, pyq: 0, revision: 0 },
    applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true },
    createdAt: '2026-11-01',
    updatedAt: '2026-11-01',
  };

  // Finishing lectures alone must NOT yield 100% (30% weight)
  assert.equal(calculateChapterCompletion(baseChapter, DEFAULT_CHAPTER_WEIGHTS), 30);

  // If PYQ & Practice do not apply (e.g. Board English Essay), remaining applicable weights (30+15+15=60) normalize to 100%
  const englishChapter: Chapter = {
    ...baseChapter,
    progress: { lectures: 100, notes: 100, practice: 0, pyq: 0, revision: 100 },
    applicableComponents: { lectures: true, notes: true, practice: false, pyq: false, revision: true },
  };
  assert.equal(calculateChapterCompletion(englishChapter, DEFAULT_CHAPTER_WEIGHTS), 100);
});

test('practice accuracy calculates strictly from valid attempted questions', () => {
  assert.equal(
    calculatePracticeAccuracy({ attemptedQuestions: 40, correctAnswers: 32, incorrectAnswers: 8 }),
    80
  );
  assert.equal(
    calculatePracticeAccuracy({ attemptedQuestions: 0, correctAnswers: 0, incorrectAnswers: 0 }),
    0
  );
});

test('duplicate lecture detector catches matching title+chapter or URL', () => {
  const existing: Lecture[] = [
    {
      id: 'l1',
      userId: 'u1',
      plannerId: 'p1',
      subjectId: 's1',
      chapterId: 'ch1',
      title: 'Gauss Law Part 1',
      teacherName: 'Prof. Sharma',
      url: 'https://example.com/gauss-1',
      durationMinutes: 90,
      playbackSpeed: 1.5,
      notesMinutes: 15,
      watchedMinutes: 0,
      resumePositionMinutes: 0,
      scheduledDate: '2026-11-29',
      priority: 'high',
      status: 'not_started',
      createdAt: '2026-11-29',
      updatedAt: '2026-11-29',
    },
  ];

  assert.equal(findDuplicateLectures(existing, { title: 'gauss law  part 1', chapterId: 'ch1' }).length, 1);
  assert.equal(findDuplicateLectures(existing, { title: 'Different Title', chapterId: 'ch2', url: 'https://example.com/gauss-1' }).length, 1);
  assert.equal(findDuplicateLectures(existing, { title: 'Gauss Law Part 2', chapterId: 'ch1' }).length, 0);
});

test('test analytics computes score percent, accuracy, and improvement over previous test', () => {
  const tests: TestRecord[] = [
    {
      id: 't1',
      userId: 'u1',
      plannerId: 'p1',
      title: 'Mock 1',
      subjectIds: ['s1'],
      chapterIds: ['ch1'],
      testDate: '2026-11-10',
      durationMinutes: 180,
      maxMarks: 300,
      obtainedMarks: 180,
      correctCount: 50,
      incorrectCount: 20,
      unattemptedCount: 20,
      analysisNotes: '',
      status: 'completed',
      auditHistory: [],
      createdAt: '2026-11-10',
      updatedAt: '2026-11-10',
    },
    {
      id: 't2',
      userId: 'u1',
      plannerId: 'p1',
      title: 'Mock 2',
      subjectIds: ['s1'],
      chapterIds: ['ch1'],
      testDate: '2026-11-20',
      durationMinutes: 180,
      maxMarks: 300,
      obtainedMarks: 210,
      correctCount: 56,
      incorrectCount: 14,
      unattemptedCount: 20,
      analysisNotes: '',
      status: 'completed',
      auditHistory: [],
      createdAt: '2026-11-20',
      updatedAt: '2026-11-20',
    },
  ];

  const a2 = calculateTestAnalytics(tests[1], tests);
  assert.equal(a2.scorePercent, 70);
  assert.equal(a2.accuracyPercent, 80);
  assert.equal(a2.improvementDelta, 10);
});

test('0.2B.2B-G01: numericValidation helpers reject non-finite, empty, and out-of-range inputs cleanly', () => {
  assert.equal(parseFiniteNumberInput('', { label: 'Capacity', min: 30, max: 1440 }).ok, false);
  assert.equal(parseFiniteNumberInput('   ', { label: 'Capacity', min: 30, max: 1440 }).ok, false);
  assert.equal(parseFiniteNumberInput('NaN', { label: 'Capacity', min: 30, max: 1440 }).ok, false);
  assert.equal(parseFiniteNumberInput('Infinity', { label: 'Capacity', min: 30, max: 1440 }).ok, false);
  assert.equal(parseFiniteNumberInput('-Infinity', { label: 'Capacity', min: 30, max: 1440 }).ok, false);
  assert.equal(parseFiniteNumberInput('-10', { label: 'Capacity', min: 30, max: 1440 }).ok, false);
  assert.equal(parseFiniteNumberInput('2000', { label: 'Capacity', min: 30, max: 1440 }).ok, false);
  assert.equal(
    parseFiniteNumberInput('120.5', { label: 'Capacity', min: 30, max: 1440, integer: true }).ok,
    false
  );

  const valid = parseFiniteNumberInput(' 180 ', { label: 'Capacity', min: 30, max: 1440, integer: true });
  assert.deepEqual(valid, { ok: true, value: 180 });

  assert.equal(sanitizeCapacityMinutes(0), 0);
  assert.equal(sanitizeCapacityMinutes(-120), 0);
  assert.equal(sanitizeCapacityMinutes(Number.NaN), 0);
  assert.equal(sanitizeCapacityMinutes(Number.POSITIVE_INFINITY), 0);
  assert.equal(sanitizeCapacityMinutes(Number.NEGATIVE_INFINITY), 0);
  assert.equal(sanitizeCapacityMinutes(240.4), 240);
  assert.equal(sanitizeCapacityMinutes(9999), 1440);

  assert.equal(sanitizeHorizonDays(0), 0);
  assert.equal(sanitizeHorizonDays(-5), 0);
  assert.equal(sanitizeHorizonDays(0.5), 0);
  assert.equal(sanitizeHorizonDays(Number.NaN), 0);
  assert.equal(sanitizeHorizonDays(Number.POSITIVE_INFINITY), 0);
  assert.equal(sanitizeHorizonDays(21.9), 21);
  assert.equal(sanitizeHorizonDays(900), 365);
});

test('0.2B.2B-G01: calculations never produce NaN, Infinity, or false 100% completion from corrupt numeric fields', () => {
  // Lecture planned minutes
  assert.equal(calculateLecturePlannedMinutes(Number.NaN, 1.5, 20), 20);
  assert.equal(calculateLecturePlannedMinutes(120, 0, Number.POSITIVE_INFINITY), 120);
  assert.equal(calculateLecturePlannedMinutes(-60, -2, -15), 0);

  // Chapter completion: Infinity/NaN progress must map to 0, never 100%
  const corruptChapter: Chapter = {
    id: 'ch_corrupt',
    userId: 'u1',
    plannerId: 'p1',
    subjectId: 's1',
    title: 'Corrupt Progress',
    status: 'in_progress',
    difficulty: 'medium',
    priority: 'medium',
    estimatedHours: Number.NaN,
    prerequisiteIds: [],
    subtopics: [],
    progress: {
      lectures: Number.POSITIVE_INFINITY,
      notes: Number.NaN,
      practice: -50,
      pyq: Number.NEGATIVE_INFINITY,
      revision: 40,
    },
    applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true },
    createdAt: '2026-11-01',
    updatedAt: '2026-11-01',
  };
  const completion = calculateChapterCompletion(corruptChapter, {
    ...DEFAULT_CHAPTER_WEIGHTS,
    lectures: Number.NaN,
    notes: Number.POSITIVE_INFINITY,
  });
  assert.equal(Number.isFinite(completion), true);
  assert.ok(completion >= 0 && completion <= 100);
  assert.notEqual(completion, 100);

  // Practice accuracy & completion
  assert.equal(
    calculatePracticeAccuracy({
      attemptedQuestions: Number.POSITIVE_INFINITY,
      correctAnswers: Number.NaN,
      incorrectAnswers: -4,
    }),
    0
  );
  assert.equal(
    calculatePracticeCompletion({
      attemptedQuestions: Number.POSITIVE_INFINITY,
      totalQuestions: 50,
    }),
    0
  );

  // Test analytics with NaN / Infinity
  const corruptTest: TestRecord = {
    id: 't_bad',
    userId: 'u1',
    plannerId: 'p1',
    title: 'Corrupt Mock',
    subjectIds: ['s1'],
    chapterIds: [],
    testDate: '2026-11-25',
    durationMinutes: 180,
    maxMarks: 300,
    obtainedMarks: Number.NaN,
    correctCount: Number.POSITIVE_INFINITY,
    incorrectCount: -5,
    unattemptedCount: 0,
    analysisNotes: '',
    status: 'completed',
    auditHistory: [],
    createdAt: '2026-11-25',
    updatedAt: '2026-11-25',
  };
  const analytics = calculateTestAnalytics(corruptTest, [corruptTest]);
  assert.equal(analytics.scorePercent, 0);
  assert.equal(analytics.accuracyPercent, 0);
  assert.equal(analytics.improvementDelta, null);

  // Dashboard metrics & formatMinutes
  const state = createInitialSeedState('u1');
  const plannerId = state.planners[0].id;
  state.tasks[0] = {
    ...state.tasks[0],
    estimatedMinutes: Number.NaN,
    actualMinutes: Number.POSITIVE_INFINITY,
  };
  state.tests.push(corruptTest);
  state.practiceRecords.push({
    id: 'pr_bad',
    userId: 'u1',
    plannerId,
    subjectId: 's1',
    chapterId: 'ch1',
    title: 'Corrupt Practice',
    practiceType: 'dpp',
    totalQuestions: 20,
    attemptedQuestions: Number.NaN,
    correctAnswers: Number.POSITIVE_INFINITY,
    incorrectAnswers: -3,
    skippedQuestions: 0,
    difficulty: 'medium',
    status: 'completed',
    createdAt: '2026-11-25',
    updatedAt: '2026-11-25',
  });
  const metrics = computeDashboardMetrics(state, plannerId, '2026-12-01');
  assert.equal(Number.isFinite(metrics.actualStudyMinutes), true);
  assert.equal(Number.isFinite(metrics.plannedStudyMinutes), true);
  assert.equal(Number.isFinite(metrics.backlogMinutes), true);
  assert.equal(Number.isFinite(metrics.estimatedSyllabusCompletion), true);

  assert.equal(formatMinutes(Number.NaN), '0m');
  assert.equal(formatMinutes(Number.POSITIVE_INFINITY), '0m');
  assert.equal(formatMinutes(Number.NEGATIVE_INFINITY), '0m');
  assert.equal(formatMinutes(-45), '0m');
  assert.equal(formatMinutes(95), '1h 35m');
});

test('0.2B.2B-FIX1: migrated view numeric bounds enforce exact StudyContext domains and allow temporary empty drafts', () => {
  // SettingsView: profile daily capacity [30, 1440] integer
  assert.equal(parseFiniteNumberInput('', VIEW_NUMERIC_BOUNDS.profileDailyMinutes).ok, false);
  assert.equal(parseFiniteNumberInput('29', VIEW_NUMERIC_BOUNDS.profileDailyMinutes).ok, false);
  assert.equal(parseFiniteNumberInput('1441', VIEW_NUMERIC_BOUNDS.profileDailyMinutes).ok, false);
  assert.equal(parseFiniteNumberInput('300.5', VIEW_NUMERIC_BOUNDS.profileDailyMinutes).ok, false);
  assert.equal(parseFiniteNumberInput('Infinity', VIEW_NUMERIC_BOUNDS.profileDailyMinutes).ok, false);
  assert.deepEqual(parseFiniteNumberInput('30', VIEW_NUMERIC_BOUNDS.profileDailyMinutes), { ok: true, value: 30 });
  assert.deepEqual(parseFiniteNumberInput('1440', VIEW_NUMERIC_BOUNDS.profileDailyMinutes), { ok: true, value: 1440 });

  // SettingsView: chapter weights [0, 100] finite float
  const weightCfg = { label: 'Lectures Weight', ...VIEW_NUMERIC_BOUNDS.chapterWeight };
  assert.equal(parseFiniteNumberInput('', weightCfg).ok, false);
  assert.equal(parseFiniteNumberInput('-0.5', weightCfg).ok, false);
  assert.equal(parseFiniteNumberInput('100.5', weightCfg).ok, false);
  assert.equal(parseFiniteNumberInput('NaN', weightCfg).ok, false);
  assert.deepEqual(parseFiniteNumberInput('0', weightCfg), { ok: true, value: 0 });
  assert.deepEqual(parseFiniteNumberInput('12.5', weightCfg), { ok: true, value: 12.5 });

  // ChaptersView: estimatedHours [0, 1000] finite float
  assert.equal(parseFiniteNumberInput('', VIEW_NUMERIC_BOUNDS.chapterEstimatedHours).ok, false);
  assert.equal(parseFiniteNumberInput('-1', VIEW_NUMERIC_BOUNDS.chapterEstimatedHours).ok, false);
  assert.equal(parseFiniteNumberInput('1000.1', VIEW_NUMERIC_BOUNDS.chapterEstimatedHours).ok, false);
  assert.deepEqual(parseFiniteNumberInput('10.5', VIEW_NUMERIC_BOUNDS.chapterEstimatedHours), { ok: true, value: 10.5 });

  // SubjectsView: estimatedHours [0, 5000] finite float
  assert.equal(parseFiniteNumberInput('', VIEW_NUMERIC_BOUNDS.subjectEstimatedHours).ok, false);
  assert.equal(parseFiniteNumberInput('-1', VIEW_NUMERIC_BOUNDS.subjectEstimatedHours).ok, false);
  assert.equal(parseFiniteNumberInput('5001', VIEW_NUMERIC_BOUNDS.subjectEstimatedHours).ok, false);
  assert.deepEqual(parseFiniteNumberInput('40.5', VIEW_NUMERIC_BOUNDS.subjectEstimatedHours), { ok: true, value: 40.5 });

  // TodayPlanView: task estimatedMinutes [1, 720] integer
  assert.equal(parseFiniteNumberInput('', VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes).ok, false);
  assert.equal(parseFiniteNumberInput('0', VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes).ok, false);
  assert.equal(parseFiniteNumberInput('721', VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes).ok, false);
  assert.equal(parseFiniteNumberInput('45.5', VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes).ok, false);
  assert.deepEqual(parseFiniteNumberInput('45', VIEW_NUMERIC_BOUNDS.taskEstimatedMinutes), { ok: true, value: 45 });
});

test('0.2B.2B-FIX1: parseRevisionIntervalsInput rejects malformed, empty, fractional, and over-limit lists', () => {
  assert.equal(parseRevisionIntervalsInput('').ok, false);
  assert.equal(parseRevisionIntervalsInput('   ').ok, false);
  assert.equal(parseRevisionIntervalsInput('1,,3').ok, false);
  assert.equal(parseRevisionIntervalsInput('1, 3,').ok, false);
  assert.equal(parseRevisionIntervalsInput('0, 3, 7').ok, false);
  assert.equal(parseRevisionIntervalsInput('1, 366').ok, false);
  assert.equal(parseRevisionIntervalsInput('1, 7.5').ok, false);
  assert.equal(parseRevisionIntervalsInput('1, NaN, 7').ok, false);
  assert.equal(parseRevisionIntervalsInput('1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11').ok, false);
  assert.deepEqual(parseRevisionIntervalsInput('1, 3, 7, 14, 30'), {
    ok: true,
    value: [1, 3, 7, 14, 30],
  });
});

test('0.2B.2B-FIX1: validatePracticeCountsInput enforces cross-field invariants and avoids pending count fabrication', () => {
  const pendingRes = validatePracticeCountsInput({
    status: 'pending',
    totalQuestionsRaw: '25',
    attemptedQuestionsRaw: '',
    correctAnswersRaw: '',
    incorrectAnswersRaw: '',
  });
  assert.deepEqual(pendingRes, {
    ok: true,
    value: {
      totalQuestions: 25,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: 25,
    },
  });

  // Invalid totalQuestions even when pending
  assert.equal(
    validatePracticeCountsInput({ status: 'pending', totalQuestionsRaw: '' }).ok,
    false
  );
  assert.equal(
    validatePracticeCountsInput({ status: 'pending', totalQuestionsRaw: '0' }).ok,
    false
  );

  // Completed status: empty / NaN / fractional / negative rejected
  assert.equal(
    validatePracticeCountsInput({
      status: 'completed',
      totalQuestionsRaw: '30',
      attemptedQuestionsRaw: '',
      correctAnswersRaw: '10',
      incorrectAnswersRaw: '5',
    }).ok,
    false
  );
  assert.equal(
    validatePracticeCountsInput({
      status: 'completed',
      totalQuestionsRaw: '30',
      attemptedQuestionsRaw: '20.5',
      correctAnswersRaw: '10',
      incorrectAnswersRaw: '5',
    }).ok,
    false
  );

  // Cross-field: attempted > total rejected
  const overAttempted = validatePracticeCountsInput({
    status: 'completed',
    totalQuestionsRaw: '30',
    attemptedQuestionsRaw: '31',
    correctAnswersRaw: '20',
    incorrectAnswersRaw: '10',
  });
  assert.equal(overAttempted.ok, false);

  // Cross-field: correct + incorrect > attempted rejected
  const overBreakdown = validatePracticeCountsInput({
    status: 'completed',
    totalQuestionsRaw: '30',
    attemptedQuestionsRaw: '20',
    correctAnswersRaw: '15',
    incorrectAnswersRaw: '6',
  });
  assert.equal(overBreakdown.ok, false);

  const validCompleted = validatePracticeCountsInput({
    status: 'completed',
    totalQuestionsRaw: '30',
    attemptedQuestionsRaw: '25',
    correctAnswersRaw: '20',
    incorrectAnswersRaw: '4',
  });
  assert.deepEqual(validCompleted, {
    ok: true,
    value: {
      totalQuestions: 30,
      attemptedQuestions: 25,
      correctAnswers: 20,
      incorrectAnswers: 4,
      skippedQuestions: 5,
    },
  });
});

test('0.2B.2B-FIX1: sanitizePracticeRecordCounts enforces persistence-level invariants on malformed payloads', () => {
  const sanitized = sanitizePracticeRecordCounts({
    totalQuestions: 20,
    attemptedQuestions: 50,
    correctAnswers: 18,
    incorrectAnswers: 10,
  });
  assert.deepEqual(sanitized, {
    totalQuestions: 20,
    attemptedQuestions: 20,
    correctAnswers: 18,
    incorrectAnswers: 2,
    skippedQuestions: 0,
  });

  const nonFinite = sanitizePracticeRecordCounts(
    {
      totalQuestions: Number.NaN,
      attemptedQuestions: Number.POSITIVE_INFINITY,
      correctAnswers: -5,
      incorrectAnswers: Number.NaN,
    },
    {
      totalQuestions: 30,
      attemptedQuestions: 25,
      correctAnswers: 20,
      incorrectAnswers: 5,
    }
  );
  assert.deepEqual(nonFinite, {
    totalQuestions: 30,
    attemptedQuestions: 25,
    correctAnswers: 0,
    incorrectAnswers: 5,
    skippedQuestions: 5,
  });
});

test('0.2B.2B-FIX2: atomic practice record validation rejects invalid candidates and enforces pending and skippedQuestions invariants', () => {
  assert.equal(
    validatePracticeRecordCandidate({
      status: 'completed',
      totalQuestions: 30,
      attemptedQuestions: 25,
      correctAnswers: -1,
      incorrectAnswers: 0,
      skippedQuestions: 5,
    }).ok,
    false
  );

  assert.equal(
    validatePracticeRecordCandidate({
      status: 'completed',
      totalQuestions: 0,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: 0,
    }).ok,
    false
  );

  assert.equal(
    validatePracticeRecordCandidate({
      status: 'completed',
      totalQuestions: 20,
      attemptedQuestions: 15.5,
      correctAnswers: 10,
      incorrectAnswers: 5,
    }).ok,
    false
  );

  assert.equal(
    validatePracticeRecordCandidate({
      status: 'completed',
      totalQuestions: 30,
      attemptedQuestions: 20,
      correctAnswers: 15,
      incorrectAnswers: 5,
      skippedQuestions: 2,
    }).ok,
    false
  );

  assert.equal(
    validatePracticeRecordCandidate({
      status: 'pending',
      totalQuestions: 30,
      attemptedQuestions: 5,
      correctAnswers: 3,
      incorrectAnswers: 2,
      skippedQuestions: 25,
    }).ok,
    false
  );

  assert.deepEqual(
    validatePracticeRecordCandidate({
      status: 'pending',
      totalQuestions: 30,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: 30,
    }),
    {
      ok: true,
      value: {
        totalQuestions: 30,
        attemptedQuestions: 0,
        correctAnswers: 0,
        incorrectAnswers: 0,
        skippedQuestions: 30,
      },
    }
  );
});

test('0.2B.2B-FIX2: atomic updatePracticeRecordInWorkspace preserves entire workspace on invalid patches and applies valid transitions cleanly', () => {
  const baseWorkspace = createInitialSeedState('u1');
  const snapshotBefore = structuredClone(baseWorkspace);
  const prac1Before = baseWorkspace.practiceRecords.find((r) => r.id === 'prac_1')!;
  const now = '2026-12-03';

  // 1. Valid partial update preserves all unrelated fields
  const validPartial = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { title: 'Definite Integration DPP #14 (Revised)', difficulty: 'medium' },
    now
  );
  assert.equal(validPartial.ok, true);
  if (validPartial.ok) {
    assert.equal(validPartial.record.title, 'Definite Integration DPP #14 (Revised)');
    assert.equal(validPartial.record.difficulty, 'medium');
    assert.equal(validPartial.record.plannerId, prac1Before.plannerId);
    assert.equal(validPartial.record.subjectId, prac1Before.subjectId);
    assert.equal(validPartial.record.chapterId, prac1Before.chapterId);
    assert.equal(validPartial.record.practiceType, prac1Before.practiceType);
    assert.equal(validPartial.record.totalQuestions, prac1Before.totalQuestions);
    assert.equal(validPartial.record.attemptedQuestions, prac1Before.attemptedQuestions);
    assert.equal(validPartial.record.correctAnswers, prac1Before.correctAnswers);
    assert.equal(validPartial.record.incorrectAnswers, prac1Before.incorrectAnswers);
    assert.equal(validPartial.record.skippedQuestions, prac1Before.skippedQuestions);
    assert.equal(validPartial.record.completionDate, prac1Before.completionDate);
    assert.equal(validPartial.record.createdAt, prac1Before.createdAt);
    assert.equal(validPartial.record.updatedAt, now);
  }

  // 2. Negative correctAnswers is rejected and original record + workspace remain unchanged
  const negRes = updatePracticeRecordInWorkspace(baseWorkspace, 'prac_1', { correctAnswers: -5 }, now);
  assert.equal(negRes.ok, false);
  assert.strictEqual(negRes.workspace, baseWorkspace);
  assert.deepEqual(negRes.workspace, snapshotBefore);

  // 3. Reducing totalQuestions below existing attemptedQuestions is rejected
  const shrinkTotalRes = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { totalQuestions: 10 },
    now
  );
  assert.equal(shrinkTotalRes.ok, false);
  assert.strictEqual(shrinkTotalRes.workspace, baseWorkspace);
  assert.deepEqual(shrinkTotalRes.workspace, snapshotBefore);

  // 4. Increasing attemptedQuestions beyond total is rejected
  const overAttRes = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { attemptedQuestions: 31 },
    now
  );
  assert.equal(overAttRes.ok, false);
  assert.strictEqual(overAttRes.workspace, baseWorkspace);
  assert.deepEqual(overAttRes.workspace, snapshotBefore);

  // 5. Correct + incorrect exceeding attempted is rejected
  const overSumRes = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { correctAnswers: 25 },
    now
  );
  assert.equal(overSumRes.ok, false);
  assert.strictEqual(overSumRes.workspace, baseWorkspace);
  assert.deepEqual(overSumRes.workspace, snapshotBefore);

  // 6. Complete valid replacement count set (including reduced totalQuestions) is accepted & updates skippedQuestions
  const fullReplacement = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { totalQuestions: 20, attemptedQuestions: 18, correctAnswers: 15, incorrectAnswers: 3 },
    now
  );
  assert.equal(fullReplacement.ok, true);
  if (fullReplacement.ok) {
    assert.equal(fullReplacement.record.totalQuestions, 20);
    assert.equal(fullReplacement.record.attemptedQuestions, 18);
    assert.equal(fullReplacement.record.correctAnswers, 15);
    assert.equal(fullReplacement.record.incorrectAnswers, 3);
    assert.equal(fullReplacement.record.skippedQuestions, 2);
  }

  // 7. Invalid status transition to pending cannot retain completed counts
  const invalidPending = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { status: 'pending' },
    now
  );
  assert.equal(invalidPending.ok, false);
  assert.strictEqual(invalidPending.workspace, baseWorkspace);
  assert.deepEqual(invalidPending.workspace, snapshotBefore);

  // Valid transition back to pending with zeroed counts succeeds & clears completionDate
  const validPendingReset = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { status: 'pending', attemptedQuestions: 0, correctAnswers: 0, incorrectAnswers: 0 },
    now
  );
  assert.equal(validPendingReset.ok, true);
  if (validPendingReset.ok) {
    assert.equal(validPendingReset.record.status, 'pending');
    assert.equal(validPendingReset.record.skippedQuestions, 30);
    assert.equal(validPendingReset.record.completionDate, undefined);
  }

  // 8. Valid pending-to-completed transition works (including on historical seed prac_2)
  const pendingToDone = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_2',
    {
      status: 'completed',
      attemptedQuestions: 32,
      correctAnswers: 28,
      incorrectAnswers: 4,
      completionDate: now,
    },
    now
  );
  assert.equal(pendingToDone.ok, true);
  if (pendingToDone.ok) {
    assert.equal(pendingToDone.record.status, 'completed');
    assert.equal(pendingToDone.record.totalQuestions, 40);
    assert.equal(pendingToDone.record.attemptedQuestions, 32);
    assert.equal(pendingToDone.record.skippedQuestions, 8);
    assert.equal(pendingToDone.record.completionDate, now);
  }

  // 11. skippedQuestions remains consistent when totalQuestions increases & rejects explicit mismatch
  const growTotal = updatePracticeRecordInWorkspace(baseWorkspace, 'prac_1', { totalQuestions: 40 }, now);
  assert.equal(growTotal.ok, true);
  if (growTotal.ok) {
    assert.equal(growTotal.record.skippedQuestions, 14);
  }
  const badSkippedPatch = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_1',
    { skippedQuestions: 99 },
    now
  );
  assert.equal(badSkippedPatch.ok, false);
  assert.strictEqual(badSkippedPatch.workspace, baseWorkspace);
  assert.deepEqual(badSkippedPatch.workspace, snapshotBefore);

  // Historical pending prac_2 non-count partial update remains compatible and aligns skippedQuestions
  const prac2TitleUpdate = updatePracticeRecordInWorkspace(
    baseWorkspace,
    'prac_2',
    { title: 'Electrostatics PYQ Sprint (Updated)' },
    now
  );
  assert.equal(prac2TitleUpdate.ok, true);
  if (prac2TitleUpdate.ok) {
    assert.equal(prac2TitleUpdate.record.skippedQuestions, 40);
  }
});

test('0.2B.2B-FIX2: atomic addPracticeRecordToWorkspace rejects invalid payloads without mutating workspace and accepts valid records', () => {
  const baseWorkspace = createInitialSeedState('u1');
  const snapshotBefore = structuredClone(baseWorkspace);
  const meta = { id: 'prac_new', now: '2026-12-03' };

  // 9. Invalid add-record payloads cannot create a record
  const invalidAddCases = [
    {
      plannerId: 'planner_jee_2027',
      subjectId: 'sub_jee_math',
      chapterId: 'ch_math_calc',
      title: 'Bad Total',
      practiceType: 'dpp' as const,
      totalQuestions: 0,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: 0,
      difficulty: 'medium' as const,
      status: 'completed' as const,
    },
    {
      plannerId: 'planner_jee_2027',
      subjectId: 'sub_jee_math',
      chapterId: 'ch_math_calc',
      title: 'Over Attempted',
      practiceType: 'dpp' as const,
      totalQuestions: 20,
      attemptedQuestions: 25,
      correctAnswers: 15,
      incorrectAnswers: 5,
      skippedQuestions: 0,
      difficulty: 'medium' as const,
      status: 'completed' as const,
    },
    {
      plannerId: 'planner_jee_2027',
      subjectId: 'sub_jee_math',
      chapterId: 'ch_math_calc',
      title: 'Bad Skipped',
      practiceType: 'dpp' as const,
      totalQuestions: 30,
      attemptedQuestions: 20,
      correctAnswers: 15,
      incorrectAnswers: 5,
      skippedQuestions: 2,
      difficulty: 'medium' as const,
      status: 'completed' as const,
    },
    {
      plannerId: 'planner_jee_2027',
      subjectId: 'sub_jee_math',
      chapterId: 'ch_math_calc',
      title: 'Pending With Counts',
      practiceType: 'pyq' as const,
      totalQuestions: 25,
      attemptedQuestions: 10,
      correctAnswers: 8,
      incorrectAnswers: 2,
      skippedQuestions: 15,
      difficulty: 'hard' as const,
      status: 'pending' as const,
    },
  ];

  for (const invalidInput of invalidAddCases) {
    const res = addPracticeRecordToWorkspace(baseWorkspace, invalidInput, meta);
    assert.equal(res.ok, false);
    assert.strictEqual(res.workspace, baseWorkspace);
    assert.deepEqual(res.workspace, snapshotBefore);
  }

  // 10. Valid add-record payloads remain accepted for both completed and pending
  const validCompleted = addPracticeRecordToWorkspace(
    baseWorkspace,
    {
      plannerId: 'planner_jee_2027',
      subjectId: 'sub_jee_math',
      chapterId: 'ch_math_calc',
      title: 'Matrices PYQ',
      practiceType: 'pyq',
      totalQuestions: 30,
      attemptedQuestions: 24,
      correctAnswers: 20,
      incorrectAnswers: 3,
      skippedQuestions: 6,
      difficulty: 'hard',
      completionDate: '2026-12-03',
      status: 'completed',
    },
    meta
  );
  assert.equal(validCompleted.ok, true);
  if (validCompleted.ok) {
    assert.equal(
      validCompleted.workspace.practiceRecords.length,
      baseWorkspace.practiceRecords.length + 1
    );
    assert.equal(validCompleted.record.id, 'prac_new');
    assert.equal(validCompleted.record.totalQuestions, 30);
    assert.equal(validCompleted.record.attemptedQuestions, 24);
    assert.equal(validCompleted.record.correctAnswers, 20);
    assert.equal(validCompleted.record.incorrectAnswers, 3);
    assert.equal(validCompleted.record.skippedQuestions, 6);
  }

  const validPending = addPracticeRecordToWorkspace(
    baseWorkspace,
    {
      plannerId: 'planner_jee_2027',
      subjectId: 'sub_jee_phys',
      chapterId: 'ch_phys_elec',
      title: 'Capacitors DPP',
      practiceType: 'dpp',
      totalQuestions: 25,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: 25,
      difficulty: 'medium',
      status: 'pending',
    },
    { id: 'prac_pending_new', now: '2026-12-03' }
  );
  assert.equal(validPending.ok, true);
  if (validPending.ok) {
    assert.equal(validPending.record.status, 'pending');
    assert.equal(validPending.record.skippedQuestions, 25);
    assert.equal(validPending.record.completionDate, undefined);
  }
});

test('0.2B.5B: shared ownership validators enforce planner, hierarchy, deduplication, and self-prerequisite invariants', () => {
  const ws = createInitialSeedState('u_own');
  const p1 = ws.planners[0];
  const p2 = { ...p1, id: 'planner_p2', name: 'Secondary Planner', isPrimary: false };
  ws.planners.push(p2);

  const examP1 = { ...ws.examProfiles[0], id: 'exam_p1', plannerId: p1.id };
  const examP1b = { ...ws.examProfiles[0], id: 'exam_p1b', plannerId: p1.id };
  const examP2 = { ...ws.examProfiles[0], id: 'exam_p2', plannerId: p2.id };
  ws.examProfiles = [examP1, examP1b, examP2];

  const subP1a = { ...ws.subjects[0], id: 'sub_p1a', plannerId: p1.id, name: 'Math P1' };
  const subP1b = { ...ws.subjects[0], id: 'sub_p1b', plannerId: p1.id, name: 'Phys P1' };
  const subP2 = { ...ws.subjects[0], id: 'sub_p2', plannerId: p2.id, name: 'Bio P2' };
  ws.subjects = [subP1a, subP1b, subP2];

  const chP1a = { ...ws.chapters[0], id: 'ch_p1a', plannerId: p1.id, subjectId: subP1a.id, prerequisiteIds: [] };
  const chP1b = { ...ws.chapters[0], id: 'ch_p1b', plannerId: p1.id, subjectId: subP1b.id, prerequisiteIds: [] };
  const chP2 = { ...ws.chapters[0], id: 'ch_p2', plannerId: p2.id, subjectId: subP2.id, prerequisiteIds: [] };
  ws.chapters = [chP1a, chP1b, chP2];

  const lecP1a = { ...ws.lectures[0], id: 'lec_p1a', plannerId: p1.id, subjectId: subP1a.id, chapterId: chP1a.id };
  const lecP2 = { ...ws.lectures[0], id: 'lec_p2', plannerId: p2.id, subjectId: subP2.id, chapterId: chP2.id };
  ws.lectures = [lecP1a, lecP2];

  // validatePlannerExists
  assert.equal(validatePlannerExists(ws, p1.id).ok, true);
  assert.equal(validatePlannerExists(ws, 'missing_planner').ok, false);
  assert.equal(validatePlannerExists(ws, '').ok, false);
  assert.equal(validatePlannerExists(ws, undefined).ok, false);

  // validateSubjectOwnership
  assert.equal(validateSubjectOwnership(ws, p1.id, subP1a.id).ok, true);
  assert.equal(validateSubjectOwnership(ws, p1.id, subP2.id).ok, false);
  assert.equal(validateSubjectOwnership(ws, p1.id, 'missing_sub').ok, false);
  assert.equal(validateSubjectOwnership(ws, 'missing_p', subP1a.id).ok, false);

  // validateChapterOwnership
  assert.equal(validateChapterOwnership(ws, p1.id, chP1a.id).ok, true);
  assert.equal(validateChapterOwnership(ws, p1.id, chP1a.id, subP1a.id).ok, true);
  assert.equal(validateChapterOwnership(ws, p1.id, chP1a.id, subP1b.id).ok, false);
  assert.equal(validateChapterOwnership(ws, p1.id, chP2.id).ok, false);
  assert.equal(validateChapterOwnership(ws, p1.id, chP2.id, subP2.id).ok, false);
  assert.equal(validateChapterOwnership(ws, p1.id, 'missing_ch').ok, false);

  // validatePrerequisiteChapterIds
  assert.deepEqual(
    validatePrerequisiteChapterIds(ws, p1.id, [chP1b.id, chP1a.id, chP1b.id], 'ch_new'),
    { ok: true, value: [chP1b.id, chP1a.id] }
  );
  assert.equal(validatePrerequisiteChapterIds(ws, p1.id, [chP1a.id], chP1a.id).ok, false);
  assert.equal(validatePrerequisiteChapterIds(ws, p1.id, [chP2.id], 'ch_new').ok, false);
  assert.equal(validatePrerequisiteChapterIds(ws, p1.id, ['missing_ch'], 'ch_new').ok, false);
  assert.equal(validatePrerequisiteChapterIds(ws, p1.id, [''], 'ch_new').ok, false);
  assert.equal(validatePrerequisiteChapterIds(ws, p1.id, 'not_an_array' as unknown, 'ch_new').ok, false);

  // validateExamProfileOwnership & validateExamProfileIdsOwnership
  assert.equal(validateExamProfileOwnership(ws, p1.id, examP1.id).ok, true);
  assert.equal(validateExamProfileOwnership(ws, p1.id, examP2.id).ok, false);
  assert.equal(validateExamProfileOwnership(ws, p1.id, 'missing_exam').ok, false);
  assert.deepEqual(
    validateExamProfileIdsOwnership(ws, p1.id, [examP1.id, examP1b.id, examP1.id]),
    { ok: true, value: [examP1.id, examP1b.id] }
  );
  assert.equal(validateExamProfileIdsOwnership(ws, p1.id, [examP1.id, examP2.id]).ok, false);
  assert.equal(validateExamProfileIdsOwnership(ws, p1.id, [examP1.id, 'missing_exam']).ok, false);
  assert.equal(validateExamProfileIdsOwnership(ws, p1.id, ['   ']).ok, false);
  assert.equal(validateExamProfileIdsOwnership(ws, p1.id, null).ok, false);

  // validateLectureOwnership
  assert.equal(validateLectureOwnership(ws, p1.id, lecP1a.id, subP1a.id, chP1a.id).ok, true);
  assert.equal(validateLectureOwnership(ws, p1.id, lecP1a.id, subP1b.id, chP1a.id).ok, false);
  assert.equal(validateLectureOwnership(ws, p1.id, lecP1a.id, subP1a.id, chP1b.id).ok, false);
  assert.equal(validateLectureOwnership(ws, p1.id, lecP2.id).ok, false);
  assert.equal(validateLectureOwnership(ws, p1.id, 'missing_lec').ok, false);

  // validateStudyTaskLinks
  assert.equal(validateStudyTaskLinks(ws, p1.id, {}).ok, true);
  assert.equal(
    validateStudyTaskLinks(ws, p1.id, { subjectId: subP1a.id, chapterId: chP1a.id, lectureId: lecP1a.id }).ok,
    true
  );
  assert.equal(
    validateStudyTaskLinks(ws, p1.id, { subjectId: subP1a.id, chapterId: chP1b.id }).ok,
    false
  );
  assert.equal(validateStudyTaskLinks(ws, p1.id, { lectureId: lecP2.id }).ok, false);
  assert.equal(validateStudyTaskLinks(ws, p1.id, { subjectId: subP2.id }).ok, false);
  assert.equal(validateStudyTaskLinks(ws, p1.id, { chapterId: chP2.id }).ok, false);

  // validateTestRecordLinks
  assert.deepEqual(
    validateTestRecordLinks(ws, p1.id, {
      examProfileId: examP1.id,
      subjectIds: [subP1a.id, subP1b.id, subP1a.id],
      chapterIds: [chP1a.id, chP1b.id, chP1a.id],
    }),
    {
      ok: true,
      subjectIds: [subP1a.id, subP1b.id],
      chapterIds: [chP1a.id, chP1b.id],
    }
  );
  assert.equal(validateTestRecordLinks(ws, p1.id, { examProfileId: examP2.id }).ok, false);
  assert.equal(validateTestRecordLinks(ws, p1.id, { subjectIds: [subP1a.id, subP2.id] }).ok, false);
  assert.equal(validateTestRecordLinks(ws, p1.id, { chapterIds: [chP1a.id, chP2.id] }).ok, false);
  assert.equal(validateTestRecordLinks(ws, p1.id, { subjectIds: 'bad' }).ok, false);
  assert.equal(validateTestRecordLinks(ws, p1.id, { chapterIds: [''] }).ok, false);
});

test('0.2B.5B: PracticeRecord mutations enforce cross-planner ownership and immutable identity fields', () => {
  const ws = createInitialSeedState('u_prac_own');
  const p1 = ws.planners[0];
  const p2 = { ...p1, id: 'planner_p2', name: 'P2', isPrimary: false };
  ws.planners.push(p2);
  const subP2 = { ...ws.subjects[0], id: 'sub_p2', plannerId: p2.id, name: 'Bio P2' };
  const chP2 = { ...ws.chapters[0], id: 'ch_p2', plannerId: p2.id, subjectId: subP2.id };
  ws.subjects.push(subP2);
  ws.chapters.push(chP2);

  const snapshot = structuredClone(ws);
  const now = '2026-12-04';

  // Reject foreign subject on add
  const badSubAdd = addPracticeRecordToWorkspace(
    ws,
    {
      plannerId: p1.id,
      subjectId: subP2.id,
      chapterId: 'ch_math_calc',
      title: 'Cross-planner Subject',
      practiceType: 'dpp',
      totalQuestions: 20,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: 20,
      difficulty: 'medium',
      status: 'pending',
    },
    { id: 'prac_bad1', now }
  );
  assert.equal(badSubAdd.ok, false);
  assert.strictEqual(badSubAdd.workspace, ws);

  // Reject mismatched chapter/subject on add
  const badChAdd = addPracticeRecordToWorkspace(
    ws,
    {
      plannerId: p1.id,
      subjectId: 'sub_jee_math',
      chapterId: 'ch_phys_elec',
      title: 'Wrong Chapter Subject',
      practiceType: 'dpp',
      totalQuestions: 20,
      attemptedQuestions: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      skippedQuestions: 20,
      difficulty: 'medium',
      status: 'pending',
    },
    { id: 'prac_bad2', now }
  );
  assert.equal(badChAdd.ok, false);
  assert.strictEqual(badChAdd.workspace, ws);

  // Reject plannerId reassignment on update
  const badPlannerPatch = updatePracticeRecordInWorkspace(
    ws,
    'prac_1',
    { plannerId: p2.id },
    now
  );
  assert.equal(badPlannerPatch.ok, false);
  assert.strictEqual(badPlannerPatch.workspace, ws);

  // Reject foreign subjectId / chapterId on update
  const badSubPatch = updatePracticeRecordInWorkspace(
    ws,
    'prac_1',
    { subjectId: subP2.id },
    now
  );
  assert.equal(badSubPatch.ok, false);
  assert.strictEqual(badSubPatch.workspace, ws);

  const badChPatch = updatePracticeRecordInWorkspace(
    ws,
    'prac_1',
    { chapterId: chP2.id },
    now
  );
  assert.equal(badChPatch.ok, false);
  assert.strictEqual(badChPatch.workspace, ws);

  // Reject chapter/subject mismatch within same planner on update
  const mismatchPatch = updatePracticeRecordInWorkspace(
    ws,
    'prac_1',
    { chapterId: 'ch_phys_elec' },
    now
  );
  assert.equal(mismatchPatch.ok, false);
  assert.strictEqual(mismatchPatch.workspace, ws);

  assert.deepEqual(ws, snapshot);

  // Immutable identity fields cannot be overwritten on valid update
  const prac1 = ws.practiceRecords.find((r) => r.id === 'prac_1')!;
  const pinnedUpdate = updatePracticeRecordInWorkspace(
    ws,
    'prac_1',
    {
      id: 'hacked_id',
      userId: 'hacked_user',
      createdAt: '1999-01-01',
      title: 'Valid Renamed Practice',
    },
    now
  );
  assert.equal(pinnedUpdate.ok, true);
  if (pinnedUpdate.ok) {
    assert.equal(pinnedUpdate.record.id, prac1.id);
    assert.equal(pinnedUpdate.record.userId, prac1.userId);
    assert.equal(pinnedUpdate.record.plannerId, prac1.plannerId);
    assert.equal(pinnedUpdate.record.createdAt, prac1.createdAt);
    assert.equal(pinnedUpdate.record.title, 'Valid Renamed Practice');
    assert.equal(pinnedUpdate.record.updatedAt, now);
  }
});


