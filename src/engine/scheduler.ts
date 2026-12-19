import type {
  Chapter,
  DependencyIssue,
  ExamProfile,
  FeasibilityReport,
  Lecture,
  Planner,
  PriorityWeights,
  RecoveryMode,
  RecoveryPreview,
  RevisionRecord,
  SchedulingMode,
  StudyTask,
  Subject,
  UnscheduledTaskDiagnostic,
  UnscheduledTaskReason,
} from '../types/study';
import { calculateLecturePlannedMinutes, getBacklogTasks } from './calculations';
import {
  isFiniteNumber,
  sanitizeCapacityMinutes,
  sanitizeFiniteIntRange,
  sanitizeFiniteNonNegative,
  sanitizeFiniteRange,
  sanitizeHorizonDays,
} from './numericValidation';

export const DEFAULT_PRIORITY_WEIGHTS: PriorityWeights = {
  deadlineUrgency: 0.30,
  userImportance: 0.25,
  chapterImportance: 0.15,
  backlogAge: 0.15,
  dependencyReadiness: 0.10,
  revisionDue: 0.05,
};

export function addDays(dateStr: string, days: number): string {
  const safeDays = isFiniteNumber(days) ? Math.trunc(days) : 0;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + safeDays));
  if (Number.isNaN(dt.getTime())) return dateStr;
  return dt.toISOString().slice(0, 10);
}

export function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const ta = Date.UTC(ay, am - 1, ad);
  const tb = Date.UTC(by, bm - 1, bd);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return 0;
  return Math.round((tb - ta) / (1000 * 60 * 60 * 24));
}

export function getDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function isNormalizedDateStr(val: unknown): val is string {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    return false;
  }
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === val;
}

/**
 * Finds all strongly connected components of size >= 2 using Tarjan's algorithm
 * over a deterministically ordered active prerequisite graph.
 */
function findCircularPrerequisiteComponents(
  nodeIds: string[],
  adjacency: Record<string, string[]>
): Map<string, string[]> {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cyclePeersByNode = new Map<string, string[]>();

  const strongConnect = (v: string): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = adjacency[v] || [];
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length >= 2) {
        const sortedMembers = [...component].sort((a, b) => a.localeCompare(b));
        for (const member of sortedMembers) {
          cyclePeersByNode.set(member, sortedMembers);
        }
      }
    }
  };

  for (const id of nodeIds) {
    if (!indices.has(id)) {
      strongConnect(id);
    }
  }

  return cyclePeersByNode;
}

export interface SchedulerInput {
  planner: Planner;
  exams: ExamProfile[];
  subjects: Subject[];
  chapters: Chapter[];
  lectures: Lecture[];
  existingTasks: StudyTask[];
  revisionRecords: RevisionRecord[];
  startDate: string;
  horizonDays?: number;
  preserveManual?: boolean;
  allowPrerequisiteOverride?: boolean;
  priorityWeights?: PriorityWeights;
  reserveRecoveryPercent?: number;
}

export interface SchedulerOutput {
  tasks: StudyTask[];
  feasibility: FeasibilityReport;
}

interface PriorityContext {
  todayStr: string;
  mode: SchedulingMode;
  subjectsById: Record<string, Subject>;
  chaptersById: Record<string, Chapter>;
  earliestExamDate: string | null;
  completedChapterIds: Set<string>;
  weights: PriorityWeights;
}

export function computeTaskPriorityScore(task: StudyTask, ctx: PriorityContext): number {
  const w = ctx.weights;

  // 1. User importance
  const priorityMap: Record<string, number> = { urgent: 100, high: 80, medium: 50, low: 25 };
  const userScore = priorityMap[task.priority] ?? 50;

  // 2. Subject & Chapter importance
  const subject = task.subjectId ? ctx.subjectsById[task.subjectId] : undefined;
  const chapter = task.chapterId ? ctx.chaptersById[task.chapterId] : undefined;
  const chapterScore = chapter
    ? priorityMap[chapter.priority] ?? 50
    : subject
    ? priorityMap[subject.priority] ?? 50
    : 50;

  // 3. Deadline urgency
  const targetDate = subject?.targetCompletionDate || ctx.earliestExamDate;
  let deadlineScore = 40;
  if (targetDate) {
    const daysLeft = Math.max(0, diffDays(ctx.todayStr, targetDate));
    if (daysLeft <= 7) deadlineScore = 100;
    else if (daysLeft <= 21) deadlineScore = 80;
    else if (daysLeft <= 60) deadlineScore = 60;
    else deadlineScore = 35;
  }

  // 4. Backlog age
  const ageDays = Math.max(0, diffDays(task.originalDate || task.date, ctx.todayStr));
  const backlogScore = Math.min(100, ageDays * 15);

  // 5. Dependency readiness
  let depScore = 100;
  const chapterPrereqIds = Array.isArray(chapter?.prerequisiteIds) ? chapter.prerequisiteIds : [];
  if (chapterPrereqIds.length > 0) {
    const unmet = chapterPrereqIds.filter((pid) => !ctx.completedChapterIds.has(pid));
    depScore = unmet.length === 0 ? 100 : 10;
  }

  // 6. Revision boost
  const revScore = task.taskType === 'revision' ? 100 : 20;

  let modeBoost = 0;
  if (ctx.mode === 'deadline') modeBoost += deadlineScore * 0.25;
  if (ctx.mode === 'backlog_recovery' && ageDays > 0) modeBoost += 30;
  if (ctx.mode === 'revision' && task.taskType === 'revision') modeBoost += 40;

  const rawScore =
    userScore * sanitizeFiniteNonNegative(w.userImportance, DEFAULT_PRIORITY_WEIGHTS.userImportance) +
    chapterScore * sanitizeFiniteNonNegative(w.chapterImportance, DEFAULT_PRIORITY_WEIGHTS.chapterImportance) +
    deadlineScore * sanitizeFiniteNonNegative(w.deadlineUrgency, DEFAULT_PRIORITY_WEIGHTS.deadlineUrgency) +
    backlogScore * sanitizeFiniteNonNegative(w.backlogAge, DEFAULT_PRIORITY_WEIGHTS.backlogAge) +
    depScore * sanitizeFiniteNonNegative(w.dependencyReadiness, DEFAULT_PRIORITY_WEIGHTS.dependencyReadiness) +
    revScore * sanitizeFiniteNonNegative(w.revisionDue, DEFAULT_PRIORITY_WEIGHTS.revisionDue) +
    modeBoost;
  return isFiniteNumber(rawScore) ? rawScore : 0;
}

/**
 * Deterministic, pure study plan generator (independent of React & Firebase).
 */
export function generateStudyPlan(input: SchedulerInput): SchedulerOutput {
  const {
    planner,
    exams,
    subjects,
    chapters,
    lectures,
    existingTasks,
    revisionRecords,
    startDate,
    horizonDays = 21,
    preserveManual = true,
    allowPrerequisiteOverride = false,
    priorityWeights = DEFAULT_PRIORITY_WEIGHTS,
    reserveRecoveryPercent = planner.schedulingMode === 'balanced' ? 10 : 0,
  } = input;

  const safeDailyCapacity = sanitizeCapacityMinutes(planner.dailyCapacityMinutes);
  const safeHorizonDays = sanitizeHorizonDays(horizonDays);
  const safeReservePercent = sanitizeFiniteRange(
    reserveRecoveryPercent,
    0,
    95,
    planner.schedulingMode === 'balanced' ? 10 : 0
  );
  const getSafeTaskMinutes = (t: Pick<StudyTask, 'estimatedMinutes'>): number =>
    Math.round(sanitizeFiniteNonNegative(t.estimatedMinutes, 0));

  const subjectsById: Record<string, Subject> = {};
  for (const s of subjects) {
    if (s.plannerId === planner.id) {
      subjectsById[s.id] = s;
    }
  }

  const plannerChapters = chapters
    .filter((c) => c.plannerId === planner.id)
    .sort((a, b) => a.id.localeCompare(b.id));

  const chaptersById: Record<string, Chapter> = {};
  const completedChapterIds = new Set<string>();
  const dedupedPrereqsByChapter: Record<string, string[]> = {};
  for (const c of plannerChapters) {
    chaptersById[c.id] = c;
    if (c.status === 'completed') {
      completedChapterIds.add(c.id);
    }
    const seenPrereqs = new Set<string>();
    const uniquePrereqs: string[] = [];
    for (const rawPid of c.prerequisiteIds || []) {
      if (typeof rawPid === 'string' && rawPid.length > 0 && !seenPrereqs.has(rawPid)) {
        seenPrereqs.add(rawPid);
        uniquePrereqs.push(rawPid);
      }
    }
    dedupedPrereqsByChapter[c.id] = uniquePrereqs;
  }

  const activeExamDates = exams
    .filter((e) => e.plannerId === planner.id && e.status === 'active' && e.targetDate >= startDate)
    .map((e) => e.targetDate)
    .sort();
  const earliestExamDate = activeExamDates[0] ?? null;

  const holidaySet = new Set(planner.holidays || []);
  const studyDaySet = new Set(planner.studyDays?.length ? planner.studyDays : [1, 2, 3, 4, 5, 6]);

  // 1. Preserve completed tasks, fixed-date tasks, and (if enabled) manual tasks
  const preservedTasks: StudyTask[] = [];
  const candidatePendingTasks: StudyTask[] = [];
  const coveredLectureIds = new Set<string>();
  const coveredRevisionKeys = new Set<string>();

  const plannerTasks = existingTasks
    .filter((t) => t.plannerId === planner.id)
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const t of plannerTasks) {
    if (t.lectureId) coveredLectureIds.add(t.lectureId);
    if (t.taskType === 'revision' && t.chapterId) coveredRevisionKeys.add(`${t.chapterId}:${t.date}`);

    if (t.status === 'completed' || t.status === 'skipped') {
      preservedTasks.push({ ...t });
    } else if (t.isFixed || (preserveManual && t.isManual && t.date >= startDate)) {
      preservedTasks.push({ ...t });
    } else {
      candidatePendingTasks.push({ ...t });
    }
  }

  // 2. Synthesize pending tasks from unscheduled incomplete lectures (using playback speed + notes)
  const plannerLectures = lectures
    .filter((l) => l.plannerId === planner.id && (l.status === 'not_started' || l.status === 'in_progress'))
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const lec of plannerLectures) {
    if (!coveredLectureIds.has(lec.id)) {
      const plannedMin = calculateLecturePlannedMinutes(lec.durationMinutes, lec.playbackSpeed, lec.notesMinutes);
      candidatePendingTasks.push({
        id: `gen_lec_${lec.id}`,
        userId: planner.userId,
        plannerId: planner.id,
        subjectId: lec.subjectId,
        chapterId: lec.chapterId,
        lectureId: lec.id,
        date: startDate,
        originalDate: lec.scheduledDate || startDate,
        taskType: 'lecture',
        title: `${lec.title} (Watch + Notes)`,
        estimatedMinutes: Math.max(15, plannedMin),
        actualMinutes: 0,
        priority: lec.priority === 'high' ? 'high' : lec.priority === 'low' ? 'low' : 'medium',
        sequence: 0,
        status: 'pending',
        isFixed: false,
        isManual: false,
        createdAt: startDate,
        updatedAt: startDate,
      });
    }
  }

  // 3. Include pending/overdue revision items due within horizon
  const endDate = safeHorizonDays > 0 ? addDays(startDate, safeHorizonDays - 1) : addDays(startDate, -1);
  const dueRevisions =
    safeHorizonDays > 0
      ? revisionRecords
          .filter(
            (r) =>
              r.plannerId === planner.id &&
              (r.status === 'pending' || r.status === 'overdue') &&
              r.dueDate <= endDate
          )
          .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id))
      : [];

  for (const rev of dueRevisions) {
    const revKey = `${rev.chapterId}:${rev.dueDate}`;
    if (!coveredRevisionKeys.has(revKey)) {
      candidatePendingTasks.push({
        id: `gen_rev_${rev.id}`,
        userId: planner.userId,
        plannerId: planner.id,
        subjectId: rev.subjectId,
        chapterId: rev.chapterId,
        date: rev.dueDate >= startDate ? rev.dueDate : startDate,
        originalDate: rev.dueDate,
        taskType: 'revision',
        title: `Revise: ${rev.topicTitle || chaptersById[rev.chapterId]?.title || 'Chapter'} (Cycle ${rev.cycleNumber})`,
        estimatedMinutes: 30,
        actualMinutes: 0,
        priority: rev.dueDate < startDate ? 'urgent' : 'high',
        sequence: 0,
        status: 'pending',
        isFixed: false,
        isManual: false,
        createdAt: startDate,
        updatedAt: startDate,
      });
    }
  }

  // 4. Build calendar day capacity map
  const dates: string[] = [];
  const dailyCapacity: Record<string, number> = {};
  const dailyUsed: Record<string, number> = {};
  const dailyTasks: Record<string, StudyTask[]> = {};

  for (let i = 0; i < safeHorizonDays; i++) {
    const d = addDays(startDate, i);
    dates.push(d);
    const dow = getDayOfWeek(d);
    const isHoliday = holidaySet.has(d);
    const isStudyDay = studyDaySet.has(dow);
    const baseCap = isHoliday || !isStudyDay ? 0 : safeDailyCapacity;
    const effectiveCap = Math.max(0, Math.round(baseCap * (1 - safeReservePercent / 100)));
    dailyCapacity[d] = effectiveCap;
    dailyUsed[d] = 0;
    dailyTasks[d] = [];
  }

  // Account for preserved tasks inside horizon and seed prerequisite dates from non-skipped preserved tasks
  const preservedChapterMaxDate: Record<string, string> = {};
  for (const pt of preservedTasks) {
    if (safeHorizonDays > 0 && pt.date >= startDate && pt.date <= endDate && pt.status !== 'skipped') {
      dailyUsed[pt.date] = (dailyUsed[pt.date] || 0) + getSafeTaskMinutes(pt);
      if (dailyTasks[pt.date]) {
        dailyTasks[pt.date].push(pt);
      }
    }
    if (
      pt.status !== 'skipped' &&
      pt.chapterId &&
      chaptersById[pt.chapterId] &&
      isNormalizedDateStr(pt.date)
    ) {
      if (!preservedChapterMaxDate[pt.chapterId] || pt.date > preservedChapterMaxDate[pt.chapterId]) {
        preservedChapterMaxDate[pt.chapterId] = pt.date;
      }
    }
  }

  const availableTotalCapacityMinutes = dates.reduce((s, d) => s + dailyCapacity[d], 0);
  const hasEffectiveCapacity =
    safeDailyCapacity > 0 && safeHorizonDays > 0 && availableTotalCapacityMinutes > 0;

  // 5. Score and sort candidate tasks deterministically
  const ctx: PriorityContext = {
    todayStr: startDate,
    mode: planner.schedulingMode,
    subjectsById,
    chaptersById,
    earliestExamDate,
    completedChapterIds,
    weights: priorityWeights,
  };

  const scoredCandidates = candidatePendingTasks
    .map((task) => ({
      task,
      score: computeTaskPriorityScore(task, ctx),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.task.id.localeCompare(b.task.id);
    });

  // Track scheduled chapter completion dates (pre-seeded with non-skipped preserved tasks)
  const scheduledChapterDate: Record<string, string> = { ...preservedChapterMaxDate };
  const candidateCountByChapter: Record<string, number> = {};
  for (const { task } of scoredCandidates) {
    if (task.chapterId && chaptersById[task.chapterId]) {
      candidateCountByChapter[task.chapterId] = (candidateCountByChapter[task.chapterId] || 0) + 1;
    }
  }

  interface ChapterBlockState {
    reason: UnscheduledTaskReason;
    blockingChapterIds: string[];
    structural: boolean;
    message: string;
  }

  const dependencyIssues: DependencyIssue[] = [];
  const staticBlockByChapter: Record<string, ChapterBlockState> = {};
  const activeAdjacency: Record<string, string[]> = {};

  if (!allowPrerequisiteOverride) {
    const activeNodeIds: string[] = [];

    for (const c of plannerChapters) {
      if (completedChapterIds.has(c.id)) {
        activeAdjacency[c.id] = [];
        continue;
      }
      activeNodeIds.push(c.id);
      const prereqs = dedupedPrereqsByChapter[c.id] || [];
      const missingIds = prereqs.filter((pid) => !chaptersById[pid]);
      const hasSelf = prereqs.includes(c.id);

      activeAdjacency[c.id] = prereqs.filter(
        (pid) => Boolean(chaptersById[pid]) && pid !== c.id && !completedChapterIds.has(pid)
      );

      if (missingIds.length > 0) {
        const message = `Chapter "${c.title}" references missing prerequisite chapter ID(s): ${missingIds.join(', ')}.`;
        dependencyIssues.push({
          type: 'missing_prerequisite',
          chapterId: c.id,
          chapterTitle: c.title,
          relatedChapterIds: missingIds,
          message,
        });
        staticBlockByChapter[c.id] = {
          reason: 'missing_prerequisite',
          blockingChapterIds: missingIds,
          structural: true,
          message,
        };
      }

      if (hasSelf) {
        const message = `Chapter "${c.title}" depends on itself (self-dependency).`;
        dependencyIssues.push({
          type: 'self_dependency',
          chapterId: c.id,
          chapterTitle: c.title,
          relatedChapterIds: [c.id],
          message,
        });
        if (!staticBlockByChapter[c.id]) {
          staticBlockByChapter[c.id] = {
            reason: 'self_dependency',
            blockingChapterIds: [c.id],
            structural: true,
            message,
          };
        }
      }
    }

    // Detect active circular dependencies of length >= 2 using Tarjan's SCC
    const cyclePeersByNode = findCircularPrerequisiteComponents(activeNodeIds, activeAdjacency);
    for (const cId of activeNodeIds) {
      const peers = cyclePeersByNode.get(cId);
      if (peers) {
        const peerTitles = peers.map((id) => chaptersById[id]?.title || id).join(', ');
        const message = `Chapter "${chaptersById[cId].title}" is part of a circular prerequisite dependency (${peerTitles}).`;
        dependencyIssues.push({
          type: 'circular_prerequisite',
          chapterId: cId,
          chapterTitle: chaptersById[cId].title,
          relatedChapterIds: peers,
          message,
        });
        if (!staticBlockByChapter[cId]) {
          staticBlockByChapter[cId] = {
            reason: 'circular_prerequisite',
            blockingChapterIds: peers,
            structural: true,
            message,
          };
        }
      }
    }

    // Detect non-completed prerequisites that either exceed horizon via preserved tasks or have zero tasks
    for (const cId of activeNodeIds) {
      if (staticBlockByChapter[cId]) continue;
      const outsideHorizonPrereqs: string[] = [];
      const unavailablePrereqs: string[] = [];

      for (const pid of activeAdjacency[cId]) {
        if (staticBlockByChapter[pid]) continue;
        const preservedDate = preservedChapterMaxDate[pid];
        if (safeHorizonDays > 0 && preservedDate && preservedDate > endDate) {
          outsideHorizonPrereqs.push(pid);
        } else if ((candidateCountByChapter[pid] || 0) === 0 && !preservedDate) {
          unavailablePrereqs.push(pid);
        }
      }

      if (outsideHorizonPrereqs.length > 0) {
        const desc = outsideHorizonPrereqs
          .map((pid) => `"${chaptersById[pid].title}" (${preservedChapterMaxDate[pid]})`)
          .join(', ');
        const message = `Chapter "${chaptersById[cId].title}" requires prerequisite ${desc}, which is scheduled outside the ${safeHorizonDays}-day planning window.`;
        dependencyIssues.push({
          type: 'prerequisite_outside_horizon',
          chapterId: cId,
          chapterTitle: chaptersById[cId].title,
          relatedChapterIds: outsideHorizonPrereqs,
          message,
        });
        staticBlockByChapter[cId] = {
          reason: 'prerequisite_outside_horizon',
          blockingChapterIds: outsideHorizonPrereqs,
          structural: true,
          message,
        };
      } else if (unavailablePrereqs.length > 0) {
        const names = unavailablePrereqs.map((pid) => `"${chaptersById[pid].title}"`).join(', ');
        const message = `Chapter "${chaptersById[cId].title}" cannot schedule because prerequisite ${names} is not completed and has no active or scheduled tasks.`;
        dependencyIssues.push({
          type: 'prerequisite_unavailable',
          chapterId: cId,
          chapterTitle: chaptersById[cId].title,
          relatedChapterIds: unavailablePrereqs,
          message,
        });
        staticBlockByChapter[cId] = {
          reason: 'prerequisite_unavailable',
          blockingChapterIds: unavailablePrereqs,
          structural: true,
          message,
        };
      }
    }

    // Propagate downstream blocked status deterministically across remaining active DAG edges
    let propagated = true;
    while (propagated) {
      propagated = false;
      for (const cId of activeNodeIds) {
        if (staticBlockByChapter[cId]) continue;
        const blockedPrereqs = activeAdjacency[cId].filter((pid) => Boolean(staticBlockByChapter[pid]));
        if (blockedPrereqs.length > 0) {
          const names = blockedPrereqs.map((pid) => `"${chaptersById[pid].title}"`).join(', ');
          const message = `Chapter "${chaptersById[cId].title}" is blocked because prerequisite ${names} cannot be scheduled.`;
          dependencyIssues.push({
            type: 'prerequisite_unscheduled',
            chapterId: cId,
            chapterTitle: chaptersById[cId].title,
            relatedChapterIds: blockedPrereqs,
            message,
          });
          staticBlockByChapter[cId] = {
            reason: 'prerequisite_unscheduled',
            blockingChapterIds: blockedPrereqs,
            structural: blockedPrereqs.some((pid) => staticBlockByChapter[pid].structural),
            message,
          };
          propagated = true;
        }
      }
    }
  }

  // Remaining unscheduled candidate task counts for unblocked chapters
  const remainingCandidateCount: Record<string, number> = {};
  for (const { task } of scoredCandidates) {
    if (
      !allowPrerequisiteOverride &&
      task.chapterId &&
      chaptersById[task.chapterId] &&
      !completedChapterIds.has(task.chapterId) &&
      !staticBlockByChapter[task.chapterId]
    ) {
      remainingCandidateCount[task.chapterId] = (remainingCandidateCount[task.chapterId] || 0) + 1;
    }
  }

  const runtimeBlockByChapter: Record<string, ChapterBlockState> = { ...staticBlockByChapter };
  const unscheduledDiagnosticByTaskId = new Map<
    string,
    { diagnostic: UnscheduledTaskDiagnostic; structural: boolean }
  >();
  const allocatedTasks: StudyTask[] = [];
  const processedCandidateIndices = new Set<number>();

  const evaluateCandidateEligibility = (
    task: StudyTask
  ):
    | { status: 'ready'; minStartIdx: number }
    | { status: 'waiting' }
    | { status: 'blocked'; block: ChapterBlockState } => {
    if (allowPrerequisiteOverride || !task.chapterId || !chaptersById[task.chapterId] || completedChapterIds.has(task.chapterId)) {
      return { status: 'ready', minStartIdx: 0 };
    }

    const chId = task.chapterId;
    if (runtimeBlockByChapter[chId]) {
      return { status: 'blocked', block: runtimeBlockByChapter[chId] };
    }

    const prereqs = activeAdjacency[chId] || [];
    const failedPrereqs = prereqs.filter((pid) => Boolean(runtimeBlockByChapter[pid]));
    if (failedPrereqs.length > 0) {
      const names = failedPrereqs.map((pid) => `"${chaptersById[pid].title}"`).join(', ');
      const firstRoot = runtimeBlockByChapter[failedPrereqs[0]];
      const block: ChapterBlockState = {
        reason: 'prerequisite_unscheduled',
        blockingChapterIds: failedPrereqs,
        structural: failedPrereqs.some((pid) => runtimeBlockByChapter[pid].structural),
        message: `Blocked because prerequisite ${names} failed scheduling (${firstRoot.reason.replace(/_/g, ' ')}).`,
      };
      runtimeBlockByChapter[chId] = block;
      return { status: 'blocked', block };
    }

    for (const pid of prereqs) {
      if ((remainingCandidateCount[pid] || 0) > 0) {
        return { status: 'waiting' };
      }
    }

    let minStartIdx = 0;
    for (const pid of prereqs) {
      const prereqDate = scheduledChapterDate[pid];
      if (!prereqDate) {
        const block: ChapterBlockState = {
          reason: 'prerequisite_unavailable',
          blockingChapterIds: [pid],
          structural: true,
          message: `Prerequisite chapter "${chaptersById[pid].title}" has no scheduled completion date.`,
        };
        runtimeBlockByChapter[chId] = block;
        return { status: 'blocked', block };
      }
      if (!hasEffectiveCapacity) {
        const block: ChapterBlockState = {
          reason: 'no_effective_capacity',
          blockingChapterIds: [pid],
          structural: false,
          message: `Cannot schedule after prerequisite "${chaptersById[pid].title}" because no effective study capacity is available.`,
        };
        runtimeBlockByChapter[chId] = block;
        return { status: 'blocked', block };
      }
      const idxAfter = dates.findIndex((d) => d > prereqDate);
      if (idxAfter === -1) {
        const block: ChapterBlockState = {
          reason: 'capacity',
          blockingChapterIds: [pid],
          structural: false,
          message: `Prerequisite "${chaptersById[pid].title}" finishes on ${prereqDate}, leaving no study day in the ${safeHorizonDays}-day window.`,
        };
        runtimeBlockByChapter[chId] = block;
        return { status: 'blocked', block };
      }
      minStartIdx = Math.max(minStartIdx, idxAfter);
    }

    return { status: 'ready', minStartIdx };
  };

  while (processedCandidateIndices.size < scoredCandidates.length) {
    let pickedIdx = -1;
    let pickedMinStartIdx = 0;

    for (let i = 0; i < scoredCandidates.length; i++) {
      if (processedCandidateIndices.has(i)) continue;
      const eligibility = evaluateCandidateEligibility(scoredCandidates[i].task);
      if (eligibility.status === 'ready') {
        pickedIdx = i;
        pickedMinStartIdx = eligibility.minStartIdx;
        break;
      }
      if (eligibility.status === 'blocked') {
        const task = scoredCandidates[i].task;
        processedCandidateIndices.add(i);
        if (task.chapterId && remainingCandidateCount[task.chapterId]) {
          remainingCandidateCount[task.chapterId] = Math.max(0, remainingCandidateCount[task.chapterId] - 1);
        }
        unscheduledDiagnosticByTaskId.set(task.id, {
          diagnostic: {
            taskId: task.id,
            title: task.title,
            chapterId: task.chapterId,
            reason: eligibility.block.reason,
            blockingChapterIds: eligibility.block.blockingChapterIds,
            message: eligibility.block.message,
          },
          structural: eligibility.block.structural,
        });
      }
    }

    if (pickedIdx === -1) {
      // No ready task found; propagate any remaining runtime blocks across waiting DAG nodes
      let changed = false;
      for (let i = 0; i < scoredCandidates.length; i++) {
        if (processedCandidateIndices.has(i)) continue;
        const eligibility = evaluateCandidateEligibility(scoredCandidates[i].task);
        if (eligibility.status === 'blocked') {
          const task = scoredCandidates[i].task;
          processedCandidateIndices.add(i);
          if (task.chapterId && remainingCandidateCount[task.chapterId]) {
            remainingCandidateCount[task.chapterId] = Math.max(0, remainingCandidateCount[task.chapterId] - 1);
          }
          unscheduledDiagnosticByTaskId.set(task.id, {
            diagnostic: {
              taskId: task.id,
              title: task.title,
              chapterId: task.chapterId,
              reason: eligibility.block.reason,
              blockingChapterIds: eligibility.block.blockingChapterIds,
              message: eligibility.block.message,
            },
            structural: eligibility.block.structural,
          });
          changed = true;
        }
      }
      if (!changed) break;
      continue;
    }

    const { task } = scoredCandidates[pickedIdx];
    processedCandidateIndices.add(pickedIdx);

    if (
      !allowPrerequisiteOverride &&
      task.chapterId &&
      remainingCandidateCount[task.chapterId] !== undefined
    ) {
      remainingCandidateCount[task.chapterId] = Math.max(0, remainingCandidateCount[task.chapterId] - 1);
    }

    // Subject interleaving: prefer a day that doesn't already have the same subject consecutively or overloaded
    let chosenDate: string | null = null;
    let bestDayScore = -Infinity;

    const taskEstMinutes = getSafeTaskMinutes(task);
    for (let i = pickedMinStartIdx; i < dates.length; i++) {
      const d = dates[i];
      const cap = dailyCapacity[d];
      const used = dailyUsed[d];
      if (cap <= 0 || taskEstMinutes <= 0) continue;
      if (used + taskEstMinutes > cap) continue;

      // Prevent duplicate task on the same date
      const duplicateOnDay = dailyTasks[d].some((dt) => dt.id === task.id);
      if (duplicateOnDay) continue;

      // Interleaving score: prefer earlier dates, penalize clustering same subject on same day
      const sameSubjectCount = task.subjectId
        ? dailyTasks[d].filter((dt) => dt.subjectId === task.subjectId).length
        : 0;
      const dayScore = -i * 10 - sameSubjectCount * 25;

      if (dayScore > bestDayScore) {
        bestDayScore = dayScore;
        chosenDate = d;
      }
    }

    if (chosenDate) {
      const updatedTask: StudyTask = {
        ...task,
        date: chosenDate,
        status: task.status === 'deferred' ? 'pending' : task.status,
        sequence: dailyTasks[chosenDate].length + 1,
        updatedAt: startDate,
      };
      dailyUsed[chosenDate] += taskEstMinutes;
      dailyTasks[chosenDate].push(updatedTask);
      allocatedTasks.push(updatedTask);
      if (task.chapterId) {
        if (!scheduledChapterDate[task.chapterId] || chosenDate > scheduledChapterDate[task.chapterId]) {
          scheduledChapterDate[task.chapterId] = chosenDate;
        }
      }
    } else {
      let reason: UnscheduledTaskReason = 'capacity';
      let structural = false;
      let message = `Could not fit in the ${safeHorizonDays}-day capacity window.`;
      if (!hasEffectiveCapacity) {
        reason = 'no_effective_capacity';
        message = 'No effective study capacity is available in the selected planning window.';
      } else if (taskEstMinutes <= 0) {
        reason = 'invalid_duration';
        structural = true;
        message = `Task "${task.title}" has an invalid or 0-minute duration.`;
      }

      unscheduledDiagnosticByTaskId.set(task.id, {
        diagnostic: {
          taskId: task.id,
          title: task.title,
          chapterId: task.chapterId,
          reason,
          message,
        },
        structural,
      });

      if (
        !allowPrerequisiteOverride &&
        task.chapterId &&
        chaptersById[task.chapterId] &&
        !completedChapterIds.has(task.chapterId)
      ) {
        const existingFailure = runtimeBlockByChapter[task.chapterId];
        if (!existingFailure || (!existingFailure.structural && structural)) {
          runtimeBlockByChapter[task.chapterId] = {
            reason,
            blockingChapterIds: [task.chapterId],
            structural,
            message,
          };
        }
      }
    }
  }

  // Collect unscheduled tasks and diagnostics in deterministic candidate priority order
  const unscheduledTasks: StudyTask[] = [];
  const unscheduledReasons: UnscheduledTaskDiagnostic[] = [];
  let hasUnresolvableBlocker = false;
  for (const { task } of scoredCandidates) {
    const entry = unscheduledDiagnosticByTaskId.get(task.id);
    if (entry) {
      unscheduledTasks.push(task);
      unscheduledReasons.push(entry.diagnostic);
      if (entry.structural) {
        hasUnresolvableBlocker = true;
      }
    }
  }

  // Interleave sequence numbers within each day so subjects alternate cleanly
  for (const d of dates) {
    const list = dailyTasks[d];
    if (list.length > 2) {
      list.sort((a, b) => {
        if (a.isFixed && !b.isFixed) return -1;
        if (!a.isFixed && b.isFixed) return 1;
        const sa = a.subjectId || '';
        const sb = b.subjectId || '';
        if (sa !== sb) return sa.localeCompare(sb);
        return a.id.localeCompare(b.id);
      });
      // Round-robin subject interleaving
      const bySub: Record<string, StudyTask[]> = {};
      const subOrder: string[] = [];
      for (const item of list) {
        const key = item.subjectId || '__general';
        if (!bySub[key]) {
          bySub[key] = [];
          subOrder.push(key);
        }
        bySub[key].push(item);
      }
      const interleaved: StudyTask[] = [];
      let added = true;
      while (added) {
        added = false;
        for (const key of subOrder) {
          const next = bySub[key].shift();
          if (next) {
            interleaved.push(next);
            added = true;
          }
        }
      }
      interleaved.forEach((t, idx) => {
        t.sequence = idx + 1;
      });
      dailyTasks[d] = interleaved;
    }
  }

  // Merge preserved tasks (outside or inside horizon) + allocated tasks
  const allocatedMap = new Map<string, StudyTask>();
  for (const t of preservedTasks) allocatedMap.set(t.id, t);
  for (const t of allocatedTasks) allocatedMap.set(t.id, t);
  // Keep unscheduled tasks with their original dates so nothing is silently deleted
  for (const t of unscheduledTasks) {
    if (!allocatedMap.has(t.id)) {
      allocatedMap.set(t.id, { ...t });
    }
  }

  const finalTasks = Array.from(allocatedMap.values()).sort(
    (a, b) => a.date.localeCompare(b.date) || a.sequence - b.sequence || a.id.localeCompare(b.id)
  );

  // Build honest Feasibility Report
  const totalEstimatedWorkloadMinutes =
    candidatePendingTasks.reduce((s, t) => s + getSafeTaskMinutes(t), 0) +
    preservedTasks
      .filter((t) => t.status === 'pending' || t.status === 'in_progress')
      .reduce((s, t) => s + getSafeTaskMinutes(t), 0);

  const overloadedDates = dates
    .filter((d) => dailyUsed[d] > safeDailyCapacity)
    .map((d) => ({
      date: d,
      scheduledMinutes: dailyUsed[d],
      capacityMinutes: safeDailyCapacity,
    }));

  const scheduledDatesWithWork = dates.filter((d) => dailyUsed[d] > 0);
  const unscheduledMinutes = unscheduledTasks.reduce((s, t) => s + getSafeTaskMinutes(t), 0);
  const effectiveDailyEstimateCap = Math.max(
    1,
    Math.round(safeDailyCapacity * (1 - safeReservePercent / 100))
  );

  const hasStructuralDependencyIssues = dependencyIssues.some(
    (d) =>
      d.type === 'missing_prerequisite' ||
      d.type === 'self_dependency' ||
      d.type === 'circular_prerequisite' ||
      d.type === 'prerequisite_outside_horizon' ||
      d.type === 'prerequisite_unavailable'
  );

  const expectedCompletionDate: string | null =
    !hasEffectiveCapacity || hasUnresolvableBlocker || (unscheduledTasks.length > 0 && hasStructuralDependencyIssues)
      ? null
      : unscheduledTasks.length === 0
      ? scheduledDatesWithWork[scheduledDatesWithWork.length - 1] || startDate
      : addDays(endDate, Math.ceil(unscheduledMinutes / effectiveDailyEstimateCap));

  const conflictingDeadlines = exams
    .filter((e) => e.plannerId === planner.id && e.status === 'active' && e.targetDate >= startDate)
    .map((e) => {
      const workAfter =
        finalTasks
          .filter((t) => (t.status === 'pending' || t.status === 'in_progress') && t.date > e.targetDate)
          .reduce((s, t) => s + getSafeTaskMinutes(t), 0) + unscheduledMinutes;
      return {
        examName: e.name,
        targetDate: e.targetDate,
        remainingMinutesAfterDeadline: workAfter,
      };
    })
    .filter((c) => c.remainingMinutesAfterDeadline > 0);

  const warnings: string[] = [];
  if (safeDailyCapacity <= 0) {
    warnings.push('Daily study capacity must be greater than 0 minutes to schedule tasks.');
  } else if (safeHorizonDays <= 0) {
    warnings.push('Planning window must be at least 1 day to schedule tasks.');
  } else if (availableTotalCapacityMinutes <= 0) {
    warnings.push('No available study days or effective capacity remain within the selected planning window.');
  }

  for (const issue of dependencyIssues) {
    if (!warnings.includes(issue.message)) {
      warnings.push(issue.message);
    }
  }

  const invalidDurationCount = unscheduledReasons.filter((r) => r.reason === 'invalid_duration').length;
  if (invalidDurationCount > 0) {
    warnings.push(`${invalidDurationCount} task(s) have 0 or invalid duration and could not be scheduled.`);
  }

  const capacityUnscheduledIndices: number[] = [];
  unscheduledReasons.forEach((r, idx) => {
    const isCapacitySide =
      r.reason === 'capacity' ||
      r.reason === 'no_effective_capacity' ||
      (r.reason === 'prerequisite_unscheduled' &&
        !unscheduledDiagnosticByTaskId.get(r.taskId)?.structural);
    if (isCapacitySide) {
      capacityUnscheduledIndices.push(idx);
    }
  });

  if (capacityUnscheduledIndices.length > 0 && hasEffectiveCapacity) {
    const capMinutes = capacityUnscheduledIndices.reduce(
      (sum, idx) => sum + getSafeTaskMinutes(unscheduledTasks[idx]),
      0
    );
    warnings.push(
      `${capacityUnscheduledIndices.length} task(s) (${Math.round(
        capMinutes / 60
      )}h) could not fit in the ${safeHorizonDays}-day capacity window.`
    );
  }

  if (overloadedDates.length > 0) {
    warnings.push(`${overloadedDates.length} date(s) exceed configured daily capacity due to fixed or manual items.`);
  }
  if (conflictingDeadlines.length > 0) {
    warnings.push(
      `Current workload extends past ${conflictingDeadlines[0].examName} target date (${conflictingDeadlines[0].targetDate}).`
    );
  }

  return {
    tasks: finalTasks,
    feasibility: {
      isFeasible:
        hasEffectiveCapacity &&
        unscheduledTasks.length === 0 &&
        dependencyIssues.length === 0 &&
        overloadedDates.length === 0 &&
        conflictingDeadlines.length === 0,
      totalEstimatedWorkloadMinutes,
      availableTotalCapacityMinutes,
      expectedCompletionDate,
      unscheduledTasks,
      unscheduledReasons,
      dependencyIssues,
      overloadedDates,
      conflictingDeadlines,
      warnings,
    },
  };
}

/**
 * Backlog Recovery Algorithm (F08)
 * Never silently deletes a missed task. Distributes backlog into future spare capacity.
 */
export function planBacklogRecovery(input: {
  planner: Planner;
  tasks: StudyTask[];
  todayStr: string;
  mode: RecoveryMode;
  windowDays?: number;
}): RecoveryPreview {
  const { planner, tasks, todayStr, mode, windowDays } = input;
  const defaultWindowDays = mode === 'intensive' ? 10 : mode === 'balanced' ? 14 : 21;
  const safeWindowDays =
    windowDays === undefined ? defaultWindowDays : sanitizeHorizonDays(windowDays, 365);
  const safeDailyCapacity = sanitizeCapacityMinutes(planner.dailyCapacityMinutes);
  const getSafeTaskMinutes = (t: Pick<StudyTask, 'estimatedMinutes'>): number =>
    Math.round(sanitizeFiniteNonNegative(t.estimatedMinutes, 0));

  const plannerTasks = tasks.filter((t) => t.plannerId === planner.id);
  const backlog = getBacklogTasks(plannerTasks, todayStr).sort((a, b) => {
    const pRank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
    const pa = pRank[a.priority] ?? 2;
    const pb = pRank[b.priority] ?? 2;
    if (pa !== pb) return pa - pb;
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.id.localeCompare(b.id);
  });

  const spareRatio = mode === 'gentle' ? 0.3 : mode === 'balanced' ? 0.65 : 0.95;
  const holidaySet = new Set(planner.holidays || []);
  const studyDaySet = new Set(planner.studyDays?.length ? planner.studyDays : [1, 2, 3, 4, 5, 6]);

  const futureDates: string[] = [];
  const existingLoad: Record<string, number> = {};
  const maxDayCapacity: Record<string, number> = {};

  for (let i = 0; i < safeWindowDays; i++) {
    const d = addDays(todayStr, i);
    futureDates.push(d);
    const dow = getDayOfWeek(d);
    const isOff = holidaySet.has(d) || (!studyDaySet.has(dow) && mode !== 'intensive');
    const dayCap = isOff ? 0 : safeDailyCapacity;
    maxDayCapacity[d] = dayCap;
    existingLoad[d] = plannerTasks
      .filter((t) => t.date === d && t.status !== 'skipped')
      .reduce((s, t) => s + getSafeTaskMinutes(t), 0);
  }

  const dailyAdditions: Record<string, number> = {};
  const recoveredTasks: RecoveryPreview['recoveredTasks'] = [];
  const unfitTasks: StudyTask[] = [];

  for (const task of backlog) {
    const safeMinutes = getSafeTaskMinutes(task);
    if (task.isFixed || safeDailyCapacity <= 0 || safeWindowDays <= 0 || safeMinutes <= 0) {
      unfitTasks.push(task);
      continue;
    }

    let assignedDate: string | null = null;
    for (const d of futureDates) {
      const totalCap = maxDayCapacity[d];
      if (totalCap <= 0) continue;
      const spare = Math.max(0, totalCap - existingLoad[d]);
      const allowedExtra = Math.round(spare * spareRatio);
      const addedSoFar = dailyAdditions[d] || 0;
      const remainingAllowance = Math.min(spare - addedSoFar, Math.max(allowedExtra - addedSoFar, 0));

      // Allow task if it fits within total cap and allowance (or intensive recovery fills available spare capacity)
      if (
        existingLoad[d] + addedSoFar + safeMinutes <= totalCap &&
        (safeMinutes <= remainingAllowance || mode === 'intensive')
      ) {
        assignedDate = d;
        dailyAdditions[d] = addedSoFar + safeMinutes;
        break;
      }
    }

    if (assignedDate) {
      recoveredTasks.push({
        taskId: task.id,
        title: task.title,
        fromDate: task.date,
        toDate: assignedDate,
        estimatedMinutes: safeMinutes,
      });
    } else {
      unfitTasks.push(task);
    }
  }

  return {
    mode,
    totalBacklogMinutes: backlog.reduce((s, t) => s + getSafeTaskMinutes(t), 0),
    recoveredTasks,
    unfitTasks,
    dailyAdditions,
  };
}

/**
 * Generates spaced repetition revision records for a chapter using configurable intervals.
 */
export function buildRevisionSchedule(params: {
  userId: string;
  plannerId: string;
  subjectId: string;
  chapterId: string;
  topicTitle: string;
  baseDate: string;
  intervals: number[];
}): RevisionRecord[] {
  const { userId, plannerId, subjectId, chapterId, topicTitle, baseDate, intervals } = params;
  const validIntervals = (Array.isArray(intervals) ? intervals : [])
    .filter((d) => isFiniteNumber(d) && d >= 1)
    .map((d) => sanitizeFiniteIntRange(d, 1, 365, 1));
  return validIntervals.map((days, index) => ({
    id: `rev_${chapterId}_c${index + 1}_${days}d`,
    userId,
    plannerId,
    subjectId,
    chapterId,
    topicTitle,
    cycleNumber: index + 1,
    intervalDays: days,
    dueDate: addDays(baseDate, days),
    status: 'pending',
    createdAt: baseDate,
    updatedAt: baseDate,
  }));
}
