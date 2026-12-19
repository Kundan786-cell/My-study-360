import { jsPDF } from 'jspdf';
import type { StudyWorkspaceState } from '../types/study';
import {
  calculateChapterCompletion,
  calculateTestAnalytics,
  formatMinutes,
  getBacklogTasks,
} from './calculations';
import { addDays } from './scheduler';

export type ReportType =
  | 'daily_plan'
  | 'weekly_timetable'
  | 'monthly_timetable'
  | 'subject_syllabus'
  | 'chapter_progress'
  | 'backlog_report'
  | 'test_performance';

function createDoc(title: string, subtitle: string): { doc: jsPDF; y: number } {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text('MyStudy 360', 14, 16);

  doc.setFontSize(13);
  doc.text(title, 14, 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(100, 116, 139);
  doc.text(subtitle, 14, 30);

  doc.setDrawColor(226, 232, 240);
  doc.line(14, 33, 196, 33);

  return { doc, y: 40 };
}

function ensurePageSpace(doc: jsPDF, y: number, needed = 12): number {
  if (y + needed > 280) {
    doc.addPage();
    return 18;
  }
  return y;
}

export function exportStudyPdf(
  reportType: ReportType,
  state: StudyWorkspaceState,
  plannerId: string,
  todayStr: string
): void {
  const planner = state.planners.find((p) => p.id === plannerId);
  const plannerName = planner?.name || 'Active Planner';
  const subjectsById = Object.fromEntries(state.subjects.map((s) => [s.id, s]));
  const chaptersById = Object.fromEntries(state.chapters.map((c) => [c.id, c]));

  const titles: Record<ReportType, string> = {
    daily_plan: `Daily Study Plan — ${todayStr}`,
    weekly_timetable: `Weekly Timetable (${todayStr} to ${addDays(todayStr, 6)})`,
    monthly_timetable: `Monthly Timetable (Next 30 Days from ${todayStr})`,
    subject_syllabus: 'Subject-Wise Syllabus Overview',
    chapter_progress: 'Chapter Progress Breakdown',
    backlog_report: 'Backlog & Recovery Report',
    test_performance: 'Test & Mock Performance Report',
  };

  const { doc, y: startY } = createDoc(
    titles[reportType],
    `Planner: ${plannerName} · Student: ${state.profile.displayName} · Generated ${todayStr}`
  );
  let y = startY;

  const writeLine = (left: string, right = '', bold = false) => {
    y = ensurePageSpace(doc, y, 8);
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    const wrapped = doc.splitTextToSize(left, right ? 140 : 180);
    doc.text(wrapped, 14, y);
    if (right) {
      doc.setTextColor(71, 85, 105);
      doc.text(right, 196, y, { align: 'right' });
    }
    y += Math.max(6, wrapped.length * 5);
  };

  if (reportType === 'daily_plan') {
    const tasks = state.tasks
      .filter((t) => t.plannerId === plannerId && t.date === todayStr)
      .sort((a, b) => a.sequence - b.sequence);
    const totalMin = tasks.reduce((s, t) => s + t.estimatedMinutes, 0);
    writeLine(`Total Scheduled Tasks: ${tasks.length}`, `Capacity: ${formatMinutes(totalMin)}`, true);
    y += 2;
    if (tasks.length === 0) {
      writeLine('No tasks scheduled for today.');
    } else {
      tasks.forEach((t, idx) => {
        const sub = t.subjectId ? subjectsById[t.subjectId]?.name || '' : 'General';
        writeLine(
          `${idx + 1}. [${t.status.toUpperCase()}] ${t.title} (${sub} · ${t.taskType})`,
          formatMinutes(t.estimatedMinutes)
        );
      });
    }
  } else if (reportType === 'weekly_timetable' || reportType === 'monthly_timetable') {
    const days = reportType === 'weekly_timetable' ? 7 : 30;
    for (let i = 0; i < days; i++) {
      const d = addDays(todayStr, i);
      const dayTasks = state.tasks
        .filter((t) => t.plannerId === plannerId && t.date === d)
        .sort((a, b) => a.sequence - b.sequence);
      const total = dayTasks.reduce((s, t) => s + t.estimatedMinutes, 0);
      writeLine(`${d} (${dayTasks.length} tasks)`, formatMinutes(total), true);
      dayTasks.forEach((t) => {
        const sub = t.subjectId ? subjectsById[t.subjectId]?.name || '' : 'General';
        writeLine(`   - ${t.title} [${sub} · ${t.status}]`, formatMinutes(t.estimatedMinutes));
      });
      if (dayTasks.length === 0) {
        writeLine('   - Rest / buffer day');
      }
    }
  } else if (reportType === 'subject_syllabus') {
    const subs = state.subjects.filter((s) => s.plannerId === plannerId);
    subs.forEach((s) => {
      const chs = state.chapters.filter((c) => c.subjectId === s.id);
      const avg =
        chs.length > 0
          ? Math.round(
              chs.reduce((acc, c) => acc + calculateChapterCompletion(c, state.profile.chapterWeights), 0) /
                chs.length
            )
          : 0;
      writeLine(`${s.name} (${s.priority} priority · Target ${s.targetCompletionDate || 'N/A'})`, `${avg}% · ${chs.length} chapters`, true);
      chs.forEach((c) => {
        const pct = calculateChapterCompletion(c, state.profile.chapterWeights);
        writeLine(`   - ${c.title} [${c.status.replace('_', ' ')}]`, `${pct}%`);
      });
    });
  } else if (reportType === 'chapter_progress') {
    const chs = state.chapters.filter((c) => c.plannerId === plannerId);
    chs.forEach((c) => {
      const sub = subjectsById[c.subjectId]?.name || '';
      const pct = calculateChapterCompletion(c, state.profile.chapterWeights);
      writeLine(
        `${sub}: ${c.title} (L:${c.progress.lectures}% N:${c.progress.notes}% P:${c.progress.practice}% PYQ:${c.progress.pyq}% R:${c.progress.revision}%)`,
        `${pct}%`
      );
    });
  } else if (reportType === 'backlog_report') {
    const plannerTasks = state.tasks.filter((t) => t.plannerId === plannerId);
    const backlog = getBacklogTasks(plannerTasks, todayStr);
    const totalMin = backlog.reduce((s, t) => s + t.estimatedMinutes, 0);
    writeLine(`Overdue / Incomplete Tasks: ${backlog.length}`, `Backlog: ${formatMinutes(totalMin)}`, true);
    y += 2;
    if (backlog.length === 0) {
      writeLine('Zero backlog tasks! You are completely caught up.');
    } else {
      backlog.forEach((t) => {
        const ch = t.chapterId ? chaptersById[t.chapterId]?.title || '' : '';
        writeLine(
          `- [${t.priority.toUpperCase()}] ${t.title} ${ch ? `(${ch})` : ''} · Original: ${t.date}`,
          formatMinutes(t.estimatedMinutes)
        );
      });
    }
  } else if (reportType === 'test_performance') {
    const plannerTests = state.tests
      .filter((t) => t.plannerId === plannerId)
      .sort((a, b) => b.testDate.localeCompare(a.testDate));
    if (plannerTests.length === 0) {
      writeLine('No test records found for this planner.');
    } else {
      plannerTests.forEach((t) => {
        const stats = calculateTestAnalytics(t, plannerTests);
        const marks =
          t.status === 'completed' && typeof t.obtainedMarks === 'number'
            ? `${t.obtainedMarks}/${t.maxMarks} (${stats.scorePercent}%)`
            : `Scheduled (${t.maxMarks} marks)`;
        writeLine(`${t.testDate} — ${t.title}`, marks, true);
        if (t.status === 'completed') {
          writeLine(
            `   Accuracy: ${stats.accuracyPercent}% · Correct: ${t.correctCount} · Incorrect: ${t.incorrectCount} · Unattempted: ${t.unattemptedCount}`
          );
          if (t.analysisNotes) writeLine(`   Notes: ${t.analysisNotes}`);
        }
      });
    }
  }

  doc.save(`mystudy360_${reportType}_${todayStr}.pdf`);
}
