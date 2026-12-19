import type { PracticeRecord, StudyWorkspaceState } from '../types/study';

export type OwnershipValidationResult =
  | { ok: true }
  | { ok: false; error: string };

export type IdListOwnershipValidationResult =
  | { ok: true; value: string[] }
  | { ok: false; error: string };

export type TestLinksValidationResult =
  | { ok: true; subjectIds: string[]; chapterIds: string[] }
  | { ok: false; error: string };

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validatePlannerExists(
  workspace: StudyWorkspaceState,
  plannerId: unknown
): OwnershipValidationResult {
  if (!isNonEmptyString(plannerId)) {
    return {
      ok: false,
      error: 'A valid planner is required.',
    };
  }
  if (!workspace.planners.some((p) => p.id === plannerId)) {
    return {
      ok: false,
      error: 'The selected planner does not exist.',
    };
  }
  return { ok: true };
}

export function validateSubjectOwnership(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  subjectId: unknown
): OwnershipValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (!isNonEmptyString(subjectId)) {
    return {
      ok: false,
      error: 'A valid subject is required.',
    };
  }
  const subject = workspace.subjects.find((s) => s.id === subjectId);
  if (!subject) {
    return {
      ok: false,
      error: 'The selected subject does not exist.',
    };
  }
  if (subject.plannerId !== plannerId) {
    return {
      ok: false,
      error: 'The selected subject belongs to a different planner.',
    };
  }
  return { ok: true };
}

export function validateChapterOwnership(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  chapterId: unknown,
  expectedSubjectId?: string
): OwnershipValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (!isNonEmptyString(chapterId)) {
    return {
      ok: false,
      error: 'A valid chapter is required.',
    };
  }
  const chapter = workspace.chapters.find((c) => c.id === chapterId);
  if (!chapter) {
    return {
      ok: false,
      error: 'The selected chapter does not exist.',
    };
  }
  if (chapter.plannerId !== plannerId) {
    return {
      ok: false,
      error: 'The selected chapter belongs to a different planner.',
    };
  }
  if (expectedSubjectId !== undefined) {
    const subjectCheck = validateSubjectOwnership(workspace, plannerId, expectedSubjectId);
    if (!subjectCheck.ok) return subjectCheck;
    if (chapter.subjectId !== expectedSubjectId) {
      return {
        ok: false,
        error: 'The selected chapter does not belong to the selected subject.',
      };
    }
  }
  return { ok: true };
}

export function validatePrerequisiteChapterIds(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  prerequisiteIds: unknown,
  selfChapterId?: string
): IdListOwnershipValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (!Array.isArray(prerequisiteIds)) {
    return {
      ok: false,
      error: 'Prerequisite chapters must be a list of chapter IDs.',
    };
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  const chapterById = new Map(workspace.chapters.map((c) => [c.id, c]));

  for (const rawId of prerequisiteIds) {
    if (!isNonEmptyString(rawId)) {
      return {
        ok: false,
        error: 'Prerequisite chapter ID must be a non-empty string.',
      };
    }
    if (selfChapterId !== undefined && rawId === selfChapterId) {
      return {
        ok: false,
        error: 'A chapter cannot list itself as a prerequisite.',
      };
    }
    if (seen.has(rawId)) {
      continue;
    }
    const prereq = chapterById.get(rawId);
    if (!prereq) {
      return {
        ok: false,
        error: 'Prerequisite chapter does not exist.',
      };
    }
    if (prereq.plannerId !== plannerId) {
      return {
        ok: false,
        error: 'Prerequisite chapter belongs to a different planner.',
      };
    }
    seen.add(rawId);
    deduped.push(rawId);
  }

  return { ok: true, value: deduped };
}

export function validateExamProfileOwnership(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  examProfileId: unknown
): OwnershipValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (!isNonEmptyString(examProfileId)) {
    return {
      ok: false,
      error: 'A valid exam profile is required.',
    };
  }
  const exam = workspace.examProfiles.find((e) => e.id === examProfileId);
  if (!exam) {
    return {
      ok: false,
      error: 'The selected exam profile does not exist.',
    };
  }
  if (exam.plannerId !== plannerId) {
    return {
      ok: false,
      error: 'The selected exam profile belongs to a different planner.',
    };
  }
  return { ok: true };
}

export function validateExamProfileIdsOwnership(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  examProfileIds: unknown
): IdListOwnershipValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (!Array.isArray(examProfileIds)) {
    return {
      ok: false,
      error: 'Exam profiles must be a list of exam profile IDs.',
    };
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const rawId of examProfileIds) {
    if (!isNonEmptyString(rawId)) {
      return {
        ok: false,
        error: 'Exam profile ID must be a non-empty string.',
      };
    }
    if (seen.has(rawId)) {
      continue;
    }
    const check = validateExamProfileOwnership(workspace, plannerId, rawId);
    if (!check.ok) return check;
    seen.add(rawId);
    deduped.push(rawId);
  }

  return { ok: true, value: deduped };
}

export function validateLectureOwnership(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  lectureId: unknown,
  expectedSubjectId?: string,
  expectedChapterId?: string
): OwnershipValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (!isNonEmptyString(lectureId)) {
    return {
      ok: false,
      error: 'A valid lecture is required.',
    };
  }
  const lecture = workspace.lectures.find((l) => l.id === lectureId);
  if (!lecture) {
    return {
      ok: false,
      error: 'The selected lecture does not exist.',
    };
  }
  if (lecture.plannerId !== plannerId) {
    return {
      ok: false,
      error: 'The selected lecture belongs to a different planner.',
    };
  }
  if (expectedSubjectId !== undefined && lecture.subjectId !== expectedSubjectId) {
    return {
      ok: false,
      error: 'The selected lecture does not belong to the selected subject.',
    };
  }
  if (expectedChapterId !== undefined && lecture.chapterId !== expectedChapterId) {
    return {
      ok: false,
      error: 'The selected lecture does not belong to the selected chapter.',
    };
  }
  return { ok: true };
}

export function validateStudyTaskLinks(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  links: {
    subjectId?: string;
    chapterId?: string;
    lectureId?: string;
  }
): OwnershipValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (links.subjectId !== undefined) {
    const subCheck = validateSubjectOwnership(workspace, plannerId, links.subjectId);
    if (!subCheck.ok) return subCheck;
  }

  if (links.chapterId !== undefined) {
    const chCheck = validateChapterOwnership(
      workspace,
      plannerId,
      links.chapterId,
      links.subjectId
    );
    if (!chCheck.ok) return chCheck;
  }

  if (links.lectureId !== undefined) {
    const lecCheck = validateLectureOwnership(
      workspace,
      plannerId,
      links.lectureId,
      links.subjectId,
      links.chapterId
    );
    if (!lecCheck.ok) return lecCheck;
  }

  return { ok: true };
}

export function validateTestRecordLinks(
  workspace: StudyWorkspaceState,
  plannerId: unknown,
  links: {
    examProfileId?: string;
    subjectIds?: unknown;
    chapterIds?: unknown;
  }
): TestLinksValidationResult {
  const plannerCheck = validatePlannerExists(workspace, plannerId);
  if (!plannerCheck.ok) return plannerCheck;

  if (links.examProfileId !== undefined) {
    const examCheck = validateExamProfileOwnership(workspace, plannerId, links.examProfileId);
    if (!examCheck.ok) return examCheck;
  }

  const dedupedSubjectIds: string[] = [];
  if (links.subjectIds !== undefined) {
    if (!Array.isArray(links.subjectIds)) {
      return {
        ok: false,
        error: 'Test subjects must be a list of subject IDs.',
      };
    }
    const seenSubjects = new Set<string>();
    for (const rawId of links.subjectIds) {
      if (!isNonEmptyString(rawId)) {
        return {
          ok: false,
          error: 'Test subject ID must be a non-empty string.',
        };
      }
      if (seenSubjects.has(rawId)) continue;
      const subCheck = validateSubjectOwnership(workspace, plannerId, rawId);
      if (!subCheck.ok) return subCheck;
      seenSubjects.add(rawId);
      dedupedSubjectIds.push(rawId);
    }
  }

  const dedupedChapterIds: string[] = [];
  if (links.chapterIds !== undefined) {
    if (!Array.isArray(links.chapterIds)) {
      return {
        ok: false,
        error: 'Test chapters must be a list of chapter IDs.',
      };
    }
    const seenChapters = new Set<string>();
    for (const rawId of links.chapterIds) {
      if (!isNonEmptyString(rawId)) {
        return {
          ok: false,
          error: 'Test chapter ID must be a non-empty string.',
        };
      }
      if (seenChapters.has(rawId)) continue;
      const chCheck = validateChapterOwnership(workspace, plannerId, rawId);
      if (!chCheck.ok) return chCheck;
      seenChapters.add(rawId);
      dedupedChapterIds.push(rawId);
    }
  }

  return {
    ok: true,
    subjectIds: dedupedSubjectIds,
    chapterIds: dedupedChapterIds,
  };
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function sanitizeFiniteNonNegative(value: unknown, fallback = 0): number {
  if (isFiniteNumber(value) && value >= 0) {
    return value;
  }
  return isFiniteNumber(fallback) && fallback >= 0 ? fallback : 0;
}

export function sanitizeFiniteRange(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const num = isFiniteNumber(value) ? value : fallback;
  return Math.max(min, Math.min(max, num));
}

export function sanitizeFiniteIntRange(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const num = isFiniteNumber(value) ? Math.round(value) : fallback;
  return Math.max(min, Math.min(max, num));
}

export function sanitizeOptionalFiniteRange(
  value: unknown,
  min: number,
  max: number
): number | undefined {
  if (!isFiniteNumber(value)) {
    return undefined;
  }
  return Math.max(min, Math.min(max, value));
}

export function sanitizeIntList(
  values: unknown,
  min: number,
  max: number,
  maxLen: number
): number[] {
  if (!Array.isArray(values)) return [];
  const out: number[] = [];
  for (const val of values) {
    if (!isFiniteNumber(val)) continue;
    out.push(Math.max(min, Math.min(max, Math.round(val))));
    if (out.length >= maxLen) break;
  }
  return out;
}

/**
 * Normalizes planner daily capacity for scheduler execution:
 * - Zero, negative, NaN, and Infinity map deterministically to 0 (no effective capacity).
 * - Positive finite values are rounded and bounded to [1, max].
 */
export function sanitizeCapacityMinutes(value: unknown, max = 1440): number {
  if (!isFiniteNumber(value) || value <= 0) {
    return 0;
  }
  return Math.max(1, Math.min(max, Math.round(value)));
}

/**
 * Normalizes planning horizon / recovery window days:
 * - Zero, negative, NaN, Infinity, or < 1 day map deterministically to 0.
 * - Valid positive values are floored and bounded to [1, max].
 */
export function sanitizeHorizonDays(value: unknown, max = 365): number {
  if (!isFiniteNumber(value)) {
    return 0;
  }
  const wholeDays = Math.floor(value);
  if (wholeDays <= 0) {
    return 0;
  }
  return Math.min(max, wholeDays);
}

export type NumericInputParseResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

export function parseFiniteNumberInput(
  raw: string,
  options: {
    label: string;
    min: number;
    max: number;
    integer?: boolean;
  }
): NumericInputParseResult {
  const { label, min, max, integer = false } = options;
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `${label} is required and must be between ${min} and ${max}.`,
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return {
      ok: false,
      error: `${label} must be a valid finite number.`,
    };
  }
  if (integer && !Number.isInteger(parsed)) {
    return {
      ok: false,
      error: `${label} must be a whole number between ${min} and ${max}.`,
    };
  }
  if (parsed < min || parsed > max) {
    return {
      ok: false,
      error: `${label} must be between ${min} and ${max}.`,
    };
  }
  return { ok: true, value: parsed };
}

export const VIEW_NUMERIC_BOUNDS = {
  profileDailyMinutes: {
    label: 'Default Daily Capacity (Min)',
    min: 30,
    max: 1440,
    integer: true,
  },
  chapterWeight: {
    min: 0,
    max: 100,
    integer: false,
  },
  revisionIntervalDays: {
    label: 'Revision interval',
    min: 1,
    max: 365,
    integer: true,
    maxItems: 10,
  },
  chapterEstimatedHours: {
    label: 'Est. Hours',
    min: 0,
    max: 1000,
    integer: false,
  },
  subjectEstimatedHours: {
    label: 'Estimated Hours',
    min: 0,
    max: 5000,
    integer: false,
  },
  taskEstimatedMinutes: {
    label: 'Estimated Minutes',
    min: 1,
    max: 720,
    integer: true,
  },
  practiceTotalQuestions: {
    label: 'Total Qs',
    min: 1,
    max: 1000,
    integer: true,
  },
  practiceCount: {
    min: 0,
    max: 1000,
    integer: true,
  },
} as const;

export type RevisionIntervalsParseResult =
  | { ok: true; value: number[] }
  | { ok: false; error: string };

export function parseRevisionIntervalsInput(raw: string): RevisionIntervalsParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Revision intervals are required (1 to 10 whole numbers between 1 and 365 days).',
    };
  }
  const tokens = trimmed.split(',');
  if (tokens.some((t) => t.trim().length === 0)) {
    return {
      ok: false,
      error: 'Each revision interval must be a whole number between 1 and 365 days.',
    };
  }
  if (tokens.length > VIEW_NUMERIC_BOUNDS.revisionIntervalDays.maxItems) {
    return {
      ok: false,
      error: `You can specify at most ${VIEW_NUMERIC_BOUNDS.revisionIntervalDays.maxItems} revision intervals.`,
    };
  }
  const values: number[] = [];
  for (const token of tokens) {
    const res = parseFiniteNumberInput(token, {
      label: VIEW_NUMERIC_BOUNDS.revisionIntervalDays.label,
      min: VIEW_NUMERIC_BOUNDS.revisionIntervalDays.min,
      max: VIEW_NUMERIC_BOUNDS.revisionIntervalDays.max,
      integer: VIEW_NUMERIC_BOUNDS.revisionIntervalDays.integer,
    });
    if (!res.ok) {
      return res;
    }
    values.push(res.value);
  }
  return { ok: true, value: values };
}

export interface PracticeCountsValue {
  totalQuestions: number;
  attemptedQuestions: number;
  correctAnswers: number;
  incorrectAnswers: number;
  skippedQuestions: number;
}

export type PracticeCountsParseResult =
  | { ok: true; value: PracticeCountsValue }
  | { ok: false; error: string };

export function validatePracticeCountsInput(params: {
  status: 'pending' | 'completed';
  totalQuestionsRaw: string;
  attemptedQuestionsRaw?: string;
  correctAnswersRaw?: string;
  incorrectAnswersRaw?: string;
}): PracticeCountsParseResult {
  const totalRes = parseFiniteNumberInput(params.totalQuestionsRaw, VIEW_NUMERIC_BOUNDS.practiceTotalQuestions);
  if (!totalRes.ok) {
    return totalRes;
  }

  if (params.status === 'pending') {
    return {
      ok: true,
      value: {
        totalQuestions: totalRes.value,
        attemptedQuestions: 0,
        correctAnswers: 0,
        incorrectAnswers: 0,
        skippedQuestions: totalRes.value,
      },
    };
  }

  const attRes = parseFiniteNumberInput(params.attemptedQuestionsRaw ?? '', {
    label: 'Attempted',
    min: VIEW_NUMERIC_BOUNDS.practiceCount.min,
    max: VIEW_NUMERIC_BOUNDS.practiceCount.max,
    integer: true,
  });
  if (!attRes.ok) {
    return attRes;
  }

  const corrRes = parseFiniteNumberInput(params.correctAnswersRaw ?? '', {
    label: 'Correct',
    min: VIEW_NUMERIC_BOUNDS.practiceCount.min,
    max: VIEW_NUMERIC_BOUNDS.practiceCount.max,
    integer: true,
  });
  if (!corrRes.ok) {
    return corrRes;
  }

  const incRes = parseFiniteNumberInput(params.incorrectAnswersRaw ?? '', {
    label: 'Incorrect',
    min: VIEW_NUMERIC_BOUNDS.practiceCount.min,
    max: VIEW_NUMERIC_BOUNDS.practiceCount.max,
    integer: true,
  });
  if (!incRes.ok) {
    return incRes;
  }

  if (attRes.value > totalRes.value) {
    return {
      ok: false,
      error: 'Attempted questions cannot exceed total questions.',
    };
  }

  if (corrRes.value + incRes.value > attRes.value) {
    return {
      ok: false,
      error: 'Correct and incorrect answers combined cannot exceed attempted questions.',
    };
  }

  return {
    ok: true,
    value: {
      totalQuestions: totalRes.value,
      attemptedQuestions: attRes.value,
      correctAnswers: corrRes.value,
      incorrectAnswers: incRes.value,
      skippedQuestions: totalRes.value - attRes.value,
    },
  };
}

export function sanitizePracticeRecordCounts(
  input: {
    totalQuestions: unknown;
    attemptedQuestions: unknown;
    correctAnswers: unknown;
    incorrectAnswers: unknown;
    skippedQuestions?: unknown;
  },
  fallbacks?: {
    totalQuestions?: number;
    attemptedQuestions?: number;
    correctAnswers?: number;
    incorrectAnswers?: number;
  }
): PracticeCountsValue {
  const totalQuestions = sanitizeFiniteIntRange(
    input.totalQuestions,
    1,
    1000,
    fallbacks?.totalQuestions ?? 10
  );
  const attemptedFallback = Math.max(
    0,
    Math.min(totalQuestions, fallbacks?.attemptedQuestions ?? 0)
  );
  const attemptedQuestions = sanitizeFiniteIntRange(
    input.attemptedQuestions,
    0,
    totalQuestions,
    attemptedFallback
  );
  const correctFallback = Math.max(
    0,
    Math.min(attemptedQuestions, fallbacks?.correctAnswers ?? 0)
  );
  const correctAnswers = sanitizeFiniteIntRange(
    input.correctAnswers,
    0,
    attemptedQuestions,
    correctFallback
  );
  const maxIncorrect = Math.max(0, attemptedQuestions - correctAnswers);
  const incorrectFallback = Math.max(
    0,
    Math.min(maxIncorrect, fallbacks?.incorrectAnswers ?? 0)
  );
  const incorrectAnswers = sanitizeFiniteIntRange(
    input.incorrectAnswers,
    0,
    maxIncorrect,
    incorrectFallback
  );
  const skippedQuestions = Math.max(0, totalQuestions - attemptedQuestions);

  return {
    totalQuestions,
    attemptedQuestions,
    correctAnswers,
    incorrectAnswers,
    skippedQuestions,
  };
}

export interface PracticeRecordCandidate {
  status: unknown;
  totalQuestions: unknown;
  attemptedQuestions: unknown;
  correctAnswers: unknown;
  incorrectAnswers: unknown;
  skippedQuestions?: unknown;
}

export type PracticeRecordValidationResult =
  | { ok: true; value: PracticeCountsValue }
  | { ok: false; error: string };

function isFiniteIntInRange(value: unknown, min: number, max: number): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= min && value <= max;
}

export function validatePracticeRecordCandidate(
  candidate: PracticeRecordCandidate
): PracticeRecordValidationResult {
  if (candidate.status !== 'pending' && candidate.status !== 'completed') {
    return {
      ok: false,
      error: 'Practice status must be pending or completed.',
    };
  }

  if (
    !isFiniteIntInRange(
      candidate.totalQuestions,
      VIEW_NUMERIC_BOUNDS.practiceTotalQuestions.min,
      VIEW_NUMERIC_BOUNDS.practiceTotalQuestions.max
    )
  ) {
    return {
      ok: false,
      error: `Total Qs must be a whole number between ${VIEW_NUMERIC_BOUNDS.practiceTotalQuestions.min} and ${VIEW_NUMERIC_BOUNDS.practiceTotalQuestions.max}.`,
    };
  }
  const totalQuestions = candidate.totalQuestions;

  if (
    !isFiniteIntInRange(
      candidate.attemptedQuestions,
      VIEW_NUMERIC_BOUNDS.practiceCount.min,
      VIEW_NUMERIC_BOUNDS.practiceCount.max
    )
  ) {
    return {
      ok: false,
      error: `Attempted must be a whole number between ${VIEW_NUMERIC_BOUNDS.practiceCount.min} and ${VIEW_NUMERIC_BOUNDS.practiceCount.max}.`,
    };
  }
  const attemptedQuestions = candidate.attemptedQuestions;

  if (
    !isFiniteIntInRange(
      candidate.correctAnswers,
      VIEW_NUMERIC_BOUNDS.practiceCount.min,
      VIEW_NUMERIC_BOUNDS.practiceCount.max
    )
  ) {
    return {
      ok: false,
      error: `Correct must be a whole number between ${VIEW_NUMERIC_BOUNDS.practiceCount.min} and ${VIEW_NUMERIC_BOUNDS.practiceCount.max}.`,
    };
  }
  const correctAnswers = candidate.correctAnswers;

  if (
    !isFiniteIntInRange(
      candidate.incorrectAnswers,
      VIEW_NUMERIC_BOUNDS.practiceCount.min,
      VIEW_NUMERIC_BOUNDS.practiceCount.max
    )
  ) {
    return {
      ok: false,
      error: `Incorrect must be a whole number between ${VIEW_NUMERIC_BOUNDS.practiceCount.min} and ${VIEW_NUMERIC_BOUNDS.practiceCount.max}.`,
    };
  }
  const incorrectAnswers = candidate.incorrectAnswers;

  if (attemptedQuestions > totalQuestions) {
    return {
      ok: false,
      error: 'Attempted questions cannot exceed total questions.',
    };
  }

  if (correctAnswers + incorrectAnswers > attemptedQuestions) {
    return {
      ok: false,
      error: 'Correct and incorrect answers combined cannot exceed attempted questions.',
    };
  }

  if (
    candidate.status === 'pending' &&
    (attemptedQuestions !== 0 || correctAnswers !== 0 || incorrectAnswers !== 0)
  ) {
    return {
      ok: false,
      error: 'Pending practice records cannot retain attempted, correct, or incorrect counts.',
    };
  }

  const expectedSkipped = totalQuestions - attemptedQuestions;
  if (candidate.skippedQuestions !== undefined) {
    if (
      !isFiniteIntInRange(candidate.skippedQuestions, 0, totalQuestions) ||
      candidate.skippedQuestions !== expectedSkipped
    ) {
      return {
        ok: false,
        error: 'Skipped questions must equal total questions minus attempted questions.',
      };
    }
  }

  return {
    ok: true,
    value: {
      totalQuestions,
      attemptedQuestions,
      correctAnswers,
      incorrectAnswers,
      skippedQuestions: expectedSkipped,
    },
  };
}

export type PracticeRecordMutationResult =
  | { ok: true; record: PracticeRecord }
  | { ok: false; error: string };

export type PracticeRecordWorkspaceResult =
  | { ok: true; workspace: StudyWorkspaceState; record: PracticeRecord }
  | { ok: false; workspace: StudyWorkspaceState; error: string };

export function addPracticeRecordToWorkspace(
  workspace: StudyWorkspaceState,
  input: Omit<PracticeRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  meta: { id: string; now: string }
): PracticeRecordWorkspaceResult {
  if (typeof input.title !== 'string' || !input.title.trim()) {
    return {
      ok: false,
      workspace,
      error: 'Practice session title is required.',
    };
  }
  if (
    typeof input.plannerId !== 'string' ||
    !input.plannerId.trim() ||
    typeof input.subjectId !== 'string' ||
    !input.subjectId.trim() ||
    typeof input.chapterId !== 'string' ||
    !input.chapterId.trim()
  ) {
    return {
      ok: false,
      workspace,
      error: 'Planner, subject, and chapter are required for a practice session.',
    };
  }

  const subjectOwnership = validateSubjectOwnership(workspace, input.plannerId, input.subjectId);
  if (!subjectOwnership.ok) {
    return {
      ok: false,
      workspace,
      error: subjectOwnership.error,
    };
  }

  const chapterOwnership = validateChapterOwnership(
    workspace,
    input.plannerId,
    input.chapterId,
    input.subjectId
  );
  if (!chapterOwnership.ok) {
    return {
      ok: false,
      workspace,
      error: chapterOwnership.error,
    };
  }

  const validation = validatePracticeRecordCandidate({
    status: input.status,
    totalQuestions: input.totalQuestions,
    attemptedQuestions: input.attemptedQuestions,
    correctAnswers: input.correctAnswers,
    incorrectAnswers: input.incorrectAnswers,
    skippedQuestions: input.skippedQuestions,
  });

  if (!validation.ok) {
    return {
      ok: false,
      workspace,
      error: validation.error,
    };
  }

  const record: PracticeRecord = {
    ...input,
    ...validation.value,
    title: input.title.trim(),
    completionDate: input.status === 'pending' ? undefined : input.completionDate,
    id: meta.id,
    userId: workspace.profile.userId,
    createdAt: meta.now,
    updatedAt: meta.now,
  };

  return {
    ok: true,
    workspace: {
      ...workspace,
      practiceRecords: [...workspace.practiceRecords, record],
    },
    record,
  };
}

export function updatePracticeRecordInWorkspace(
  workspace: StudyWorkspaceState,
  recordId: string,
  patch: Partial<PracticeRecord>,
  now: string
): PracticeRecordWorkspaceResult {
  const index = workspace.practiceRecords.findIndex((r) => r.id === recordId);
  if (index === -1) {
    return {
      ok: false,
      workspace,
      error: 'Practice record not found.',
    };
  }

  const existing = workspace.practiceRecords[index];

  if ('title' in patch && (typeof patch.title !== 'string' || !patch.title.trim())) {
    return {
      ok: false,
      workspace,
      error: 'Practice session title is required.',
    };
  }
  if (
    ('plannerId' in patch && (typeof patch.plannerId !== 'string' || !patch.plannerId.trim())) ||
    ('subjectId' in patch && (typeof patch.subjectId !== 'string' || !patch.subjectId.trim())) ||
    ('chapterId' in patch && (typeof patch.chapterId !== 'string' || !patch.chapterId.trim()))
  ) {
    return {
      ok: false,
      workspace,
      error: 'Planner, subject, and chapter are required for a practice session.',
    };
  }

  const plannerExists = validatePlannerExists(workspace, existing.plannerId);
  if (!plannerExists.ok) {
    return {
      ok: false,
      workspace,
      error: plannerExists.error,
    };
  }

  if ('plannerId' in patch && patch.plannerId !== existing.plannerId) {
    return {
      ok: false,
      workspace,
      error: 'Cannot reassign a practice record to a different planner.',
    };
  }

  const nextSubjectId = 'subjectId' in patch ? (patch.subjectId as string) : existing.subjectId;
  const nextChapterId = 'chapterId' in patch ? (patch.chapterId as string) : existing.chapterId;
  if ('subjectId' in patch || 'chapterId' in patch || 'plannerId' in patch) {
    const subjectOwnership = validateSubjectOwnership(workspace, existing.plannerId, nextSubjectId);
    if (!subjectOwnership.ok) {
      return {
        ok: false,
        workspace,
        error: subjectOwnership.error,
      };
    }

    const chapterOwnership = validateChapterOwnership(
      workspace,
      existing.plannerId,
      nextChapterId,
      nextSubjectId
    );
    if (!chapterOwnership.ok) {
      return {
        ok: false,
        workspace,
        error: chapterOwnership.error,
      };
    }
  }

  const candidateStatus = 'status' in patch ? patch.status : existing.status;
  const candidateTotal = 'totalQuestions' in patch ? patch.totalQuestions : existing.totalQuestions;
  const candidateAttempted =
    'attemptedQuestions' in patch ? patch.attemptedQuestions : existing.attemptedQuestions;
  const candidateCorrect = 'correctAnswers' in patch ? patch.correctAnswers : existing.correctAnswers;
  const candidateIncorrect =
    'incorrectAnswers' in patch ? patch.incorrectAnswers : existing.incorrectAnswers;
  const candidateSkipped = 'skippedQuestions' in patch ? patch.skippedQuestions : undefined;

  const validation = validatePracticeRecordCandidate({
    status: candidateStatus,
    totalQuestions: candidateTotal,
    attemptedQuestions: candidateAttempted,
    correctAnswers: candidateCorrect,
    incorrectAnswers: candidateIncorrect,
    skippedQuestions: candidateSkipped,
  });

  if (!validation.ok) {
    return {
      ok: false,
      workspace,
      error: validation.error,
    };
  }

  const nextTitle =
    'title' in patch && typeof patch.title === 'string' ? patch.title.trim() : existing.title;
  const nextCompletionDate =
    candidateStatus === 'pending'
      ? undefined
      : 'completionDate' in patch
      ? patch.completionDate
      : existing.completionDate;

  const updatedRecord: PracticeRecord = {
    ...existing,
    ...patch,
    id: existing.id,
    userId: existing.userId,
    plannerId: existing.plannerId,
    subjectId: nextSubjectId,
    chapterId: nextChapterId,
    createdAt: existing.createdAt,
    title: nextTitle,
    status: candidateStatus as 'pending' | 'completed',
    ...validation.value,
    completionDate: nextCompletionDate,
    updatedAt: now,
  };

  const nextPracticeRecords = workspace.practiceRecords.slice();
  nextPracticeRecords[index] = updatedRecord;

  return {
    ok: true,
    workspace: {
      ...workspace,
      practiceRecords: nextPracticeRecords,
    },
    record: updatedRecord,
  };
}


