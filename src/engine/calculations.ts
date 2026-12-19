import type {
  Chapter,
  ChapterWeights,
  Lecture,
  PracticeRecord,
  StudyTask,
  StudyWorkspaceState,
  TestRecord,
} from '../types/study';
import { isFiniteNumber, sanitizeFiniteNonNegative } from './numericValidation';

export const DEFAULT_CHAPTER_WEIGHTS: ChapterWeights = {
  lectures: 30,
  notes: 15,
  practice: 25,
  pyq: 15,
  revision: 15,
};

export const DEFAULT_REVISION_INTERVALS = [1, 3, 7, 14, 30];

/**
 * Computes actual planned duration for a lecture accounting for playback speed and notes time.
 * Example: 120m / 1.5 + 20m = 100m.
 */
export function calculateLecturePlannedMinutes(
  durationMinutes: number,
  playbackSpeed: number,
  notesMinutes: number
): number {
  const safeDuration = sanitizeFiniteNonNegative(durationMinutes, 0);
  const safeSpeed =
    isFiniteNumber(playbackSpeed) && playbackSpeed > 0
      ? Math.max(0.5, Math.min(4, playbackSpeed))
      : 1;
  const safeNotes = sanitizeFiniteNonNegative(notesMinutes, 0);
  return Math.round(safeDuration / safeSpeed) + Math.round(safeNotes);
}

/**
 * Computes weighted chapter completion percentage (0-100).
 * Non-applicable components are excluded from both numerator and denominator
 * so chapters without e.g. PYQs are never unfairly penalized.
 */
export function calculateChapterCompletion(
  chapter: Chapter,
  weights: ChapterWeights = DEFAULT_CHAPTER_WEIGHTS
): number {
  const keys: Array<keyof ChapterWeights> = ['lectures', 'notes', 'practice', 'pyq', 'revision'];
  let weightedSum = 0;
  let totalApplicableWeight = 0;

  for (const key of keys) {
    const isApplicable = chapter.applicableComponents ? chapter.applicableComponents[key] !== false : true;
    if (!isApplicable) continue;
    const w = sanitizeFiniteNonNegative(weights?.[key], 0);
    const rawPct = chapter.progress?.[key];
    const pct = isFiniteNumber(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
    weightedSum += pct * w;
    totalApplicableWeight += w;
  }

  if (totalApplicableWeight <= 0) {
    return chapter.status === 'completed' ? 100 : 0;
  }

  return Math.round((weightedSum / totalApplicableWeight) * 10) / 10;
}

/**
 * Detects potential duplicate lectures by normalized title + chapterId or matching URL.
 */
export function findDuplicateLectures(
  existing: Lecture[],
  candidate: { title: string; chapterId: string; url?: string; id?: string }
): Lecture[] {
  const normTitle = candidate.title.trim().toLowerCase().replace(/\s+/g, ' ');
  const normUrl = (candidate.url ?? '').trim().toLowerCase();

  return existing.filter((lec) => {
    if (candidate.id && lec.id === candidate.id) return false;
    const sameTitleAndChapter =
      lec.chapterId === candidate.chapterId &&
      lec.title.trim().toLowerCase().replace(/\s+/g, ' ') === normTitle;
    const sameUrl = normUrl.length > 0 && lec.url.trim().toLowerCase() === normUrl;
    return sameTitleAndChapter || sameUrl;
  });
}

/**
 * Accuracy is calculated strictly from valid attempted questions (correct + incorrect).
 */
export function calculatePracticeAccuracy(record: Pick<PracticeRecord, 'correctAnswers' | 'incorrectAnswers' | 'attemptedQuestions'>): number {
  const correct = sanitizeFiniteNonNegative(record.correctAnswers, 0);
  const incorrect = sanitizeFiniteNonNegative(record.incorrectAnswers, 0);
  const attempted = sanitizeFiniteNonNegative(record.attemptedQuestions, 0);
  const validAttempted = correct + incorrect;
  const denom = validAttempted > 0 ? validAttempted : attempted;
  if (denom <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((correct / denom) * 1000) / 10));
}

export function calculatePracticeCompletion(record: Pick<PracticeRecord, 'attemptedQuestions' | 'totalQuestions'>): number {
  const totalQuestions = sanitizeFiniteNonNegative(record.totalQuestions, 0);
  if (totalQuestions <= 0) return 0;
  const attempted = sanitizeFiniteNonNegative(record.attemptedQuestions, 0);
  return Math.min(100, Math.max(0, Math.round((attempted / totalQuestions) * 1000) / 10));
}

export interface TestAnalyticsSummary {
  scorePercent: number;
  accuracyPercent: number;
  improvementDelta: number | null;
}

export function calculateTestAnalytics(
  test: TestRecord,
  allPlannerTests: TestRecord[]
): TestAnalyticsSummary {
  const hasValidScore =
    test.status === 'completed' &&
    isFiniteNumber(test.maxMarks) &&
    test.maxMarks > 0 &&
    isFiniteNumber(test.obtainedMarks);
  const scorePercent = hasValidScore
    ? Math.round(((test.obtainedMarks as number) / test.maxMarks) * 1000) / 10
    : 0;
  const correct = sanitizeFiniteNonNegative(test.correctCount, 0);
  const incorrect = sanitizeFiniteNonNegative(test.incorrectCount, 0);
  const attempted = correct + incorrect;
  const accuracyPercent =
    attempted > 0 ? Math.min(100, Math.max(0, Math.round((correct / attempted) * 1000) / 10)) : 0;

  const completedSorted = allPlannerTests
    .filter(
      (t) =>
        t.status === 'completed' &&
        isFiniteNumber(t.obtainedMarks) &&
        isFiniteNumber(t.maxMarks) &&
        t.maxMarks > 0
    )
    .sort((a, b) => a.testDate.localeCompare(b.testDate));

  const idx = completedSorted.findIndex((t) => t.id === test.id);
  let improvementDelta: number | null = null;
  if (idx > 0 && hasValidScore) {
    const prev = completedSorted[idx - 1];
    const prevPct = ((prev.obtainedMarks as number) / prev.maxMarks) * 100;
    const rawDelta = Math.round((scorePercent - prevPct) * 10) / 10;
    improvementDelta = isFiniteNumber(rawDelta) ? rawDelta : null;
  }

  return { scorePercent, accuracyPercent, improvementDelta };
}

export interface DistinctDashboardMetrics {
  // 1. Tasks completed (distinct from study time & syllabus)
  tasksCompletedCount: number;
  tasksTotalCount: number;
  tasksCompletionRate: number;
  // 2. Actual study time vs planned time
  actualStudyMinutes: number;
  plannedStudyMinutes: number;
  // 3. Estimated syllabus completion (weighted across chapters)
  estimatedSyllabusCompletion: number;
  // 4. Exam performance (mock test average & practice accuracy)
  averageTestScorePercent: number | null;
  practiceAccuracyPercent: number | null;
  // Backlog summary
  backlogMinutes: number;
  backlogCount: number;
}

export function computeDashboardMetrics(
  state: StudyWorkspaceState,
  plannerId: string,
  todayStr: string
): DistinctDashboardMetrics {
  const plannerTasks = state.tasks.filter((t) => t.plannerId === plannerId);
  const plannerChapters = state.chapters.filter((c) => c.plannerId === plannerId);
  const plannerTests = state.tests.filter(
    (t) =>
      t.plannerId === plannerId &&
      t.status === 'completed' &&
      isFiniteNumber(t.obtainedMarks) &&
      isFiniteNumber(t.maxMarks) &&
      t.maxMarks > 0
  );
  const plannerPractice = state.practiceRecords.filter((p) => p.plannerId === plannerId && p.status === 'completed');

  const tasksCompletedCount = plannerTasks.filter((t) => t.status === 'completed').length;
  const tasksTotalCount = plannerTasks.length;
  const tasksCompletionRate = tasksTotalCount > 0 ? Math.round((tasksCompletedCount / tasksTotalCount) * 1000) / 10 : 0;

  const actualStudyMinutes = plannerTasks.reduce((acc, t) => {
    const est = sanitizeFiniteNonNegative(t.estimatedMinutes, 0);
    const act = sanitizeFiniteNonNegative(t.actualMinutes, 0);
    if (t.status === 'completed') {
      return acc + (act > 0 ? act : est);
    }
    return acc + act;
  }, 0);

  const plannedStudyMinutes = plannerTasks.reduce(
    (acc, t) => acc + sanitizeFiniteNonNegative(t.estimatedMinutes, 0),
    0
  );

  const estimatedSyllabusCompletion =
    plannerChapters.length > 0
      ? Math.round(
          (plannerChapters.reduce((sum, ch) => sum + calculateChapterCompletion(ch, state.profile.chapterWeights), 0) /
            plannerChapters.length) *
            10
        ) / 10
      : 0;

  const averageTestScorePercent =
    plannerTests.length > 0
      ? Math.round(
          (plannerTests.reduce((sum, t) => sum + ((t.obtainedMarks as number) / t.maxMarks) * 100, 0) /
            plannerTests.length) *
            10
        ) / 10
      : null;

  const totalCorrect = plannerPractice.reduce((s, p) => s + sanitizeFiniteNonNegative(p.correctAnswers, 0), 0);
  const totalIncorrect = plannerPractice.reduce((s, p) => s + sanitizeFiniteNonNegative(p.incorrectAnswers, 0), 0);
  const practiceAccuracyPercent =
    totalCorrect + totalIncorrect > 0
      ? Math.min(100, Math.max(0, Math.round((totalCorrect / (totalCorrect + totalIncorrect)) * 1000) / 10))
      : null;

  const overdueTasks = getBacklogTasks(plannerTasks, todayStr);
  const backlogCount = overdueTasks.length;
  const backlogMinutes = overdueTasks.reduce(
    (sum, t) => sum + sanitizeFiniteNonNegative(t.estimatedMinutes, 0),
    0
  );

  return {
    tasksCompletedCount,
    tasksTotalCount,
    tasksCompletionRate,
    actualStudyMinutes,
    plannedStudyMinutes,
    estimatedSyllabusCompletion,
    averageTestScorePercent,
    practiceAccuracyPercent,
    backlogMinutes,
    backlogCount,
  };
}

export function getBacklogTasks(tasks: StudyTask[], todayStr: string): StudyTask[] {
  return tasks.filter(
    (t) =>
      t.date < todayStr &&
      (t.status === 'pending' || t.status === 'in_progress' || t.status === 'deferred')
  );
}

export function formatMinutes(minutes: number): string {
  const safe = Math.round(sanitizeFiniteNonNegative(minutes, 0));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}
