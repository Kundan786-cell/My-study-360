import React, { useState } from 'react';
import { CheckCircle2, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import {
  calculatePracticeAccuracy,
  calculatePracticeCompletion,
} from '../../engine/calculations';
import {
  sanitizeFiniteNonNegative,
  validatePracticeCountsInput,
  VIEW_NUMERIC_BOUNDS,
} from '../../engine/numericValidation';
import type { DifficultyLevel, PracticeRecord, PracticeType } from '../../types/study';

export const PracticeView: React.FC = () => {
  const {
    state,
    activePlanner,
    todayStr,
    addPracticeRecord,
    updatePracticeRecord,
    deletePracticeRecord,
  } = useStudy();

  const plannerId = activePlanner.id;
  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const chapters = state.chapters.filter((c) => c.plannerId === plannerId);
  const records = state.practiceRecords.filter((r) => r.plannerId === plannerId);

  const subjectsById = Object.fromEntries(subjects.map((s) => [s.id, s]));
  const chaptersById = Object.fromEntries(chapters.map((c) => [c.id, c]));

  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState('');
  const [practiceType, setPracticeType] = useState<PracticeType>('dpp');
  const [subjectId, setSubjectId] = useState(subjects[0]?.id || '');
  const [chapterId, setChapterId] = useState(chapters[0]?.id || '');
  const [totalQuestionsInput, setTotalQuestionsInput] = useState('30');
  const [attemptedQuestionsInput, setAttemptedQuestionsInput] = useState('25');
  const [correctAnswersInput, setCorrectAnswersInput] = useState('20');
  const [incorrectAnswersInput, setIncorrectAnswersInput] = useState('5');
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('medium');
  const [resourceLink, setResourceLink] = useState('');
  const [status, setStatus] = useState<'pending' | 'completed'>('completed');
  const [err, setErr] = useState('');

  // Complete pending record modal state
  const [completingRecord, setCompletingRecord] = useState<PracticeRecord | null>(null);
  const [completeAttemptedInput, setCompleteAttemptedInput] = useState('0');
  const [completeCorrectInput, setCompleteCorrectInput] = useState('0');
  const [completeIncorrectInput, setCompleteIncorrectInput] = useState('0');
  const [completeErr, setCompleteErr] = useState('');

  // Analytics summary (completed records only, aligned with computeDashboardMetrics)
  const completedRecords = records.filter((r) => r.status === 'completed');
  const totalAttempted = completedRecords.reduce(
    (s, r) => s + sanitizeFiniteNonNegative(r.attemptedQuestions, 0),
    0
  );
  const totalCorrect = completedRecords.reduce(
    (s, r) => s + sanitizeFiniteNonNegative(r.correctAnswers, 0),
    0
  );
  const totalIncorrect = completedRecords.reduce(
    (s, r) => s + sanitizeFiniteNonNegative(r.incorrectAnswers, 0),
    0
  );
  const totalValid = totalCorrect + totalIncorrect;
  const overallAccuracy =
    totalValid > 0
      ? Math.min(100, Math.max(0, Math.round((totalCorrect / totalValid) * 1000) / 10))
      : null;
  const pendingCount = records.filter((r) => r.status === 'pending').length;

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !subjectId || !chapterId) {
      setErr('Title, subject, and chapter are required.');
      return;
    }
    const countsRes = validatePracticeCountsInput({
      status,
      totalQuestionsRaw: totalQuestionsInput,
      attemptedQuestionsRaw: attemptedQuestionsInput,
      correctAnswersRaw: correctAnswersInput,
      incorrectAnswersRaw: incorrectAnswersInput,
    });
    if (!countsRes.ok) {
      setErr(countsRes.error);
      return;
    }
    setErr('');

    const addRes = addPracticeRecord({
      plannerId,
      subjectId,
      chapterId,
      title: title.trim(),
      practiceType,
      totalQuestions: countsRes.value.totalQuestions,
      attemptedQuestions: countsRes.value.attemptedQuestions,
      correctAnswers: countsRes.value.correctAnswers,
      incorrectAnswers: countsRes.value.incorrectAnswers,
      skippedQuestions: countsRes.value.skippedQuestions,
      difficulty,
      resourceLink: resourceLink.trim() || undefined,
      completionDate: status === 'completed' ? todayStr : undefined,
      status,
    });
    if (!addRes.ok) {
      setErr(addRes.error);
      return;
    }
    setTitle('');
    setTotalQuestionsInput('30');
    setAttemptedQuestionsInput('25');
    setCorrectAnswersInput('20');
    setIncorrectAnswersInput('5');
    setResourceLink('');
    setShowAdd(false);
  };

  const handleConfirmComplete = () => {
    if (!completingRecord) return;
    const countsRes = validatePracticeCountsInput({
      status: 'completed',
      totalQuestionsRaw: String(completingRecord.totalQuestions),
      attemptedQuestionsRaw: completeAttemptedInput,
      correctAnswersRaw: completeCorrectInput,
      incorrectAnswersRaw: completeIncorrectInput,
    });
    if (!countsRes.ok) {
      setCompleteErr(countsRes.error);
      return;
    }
    const updateRes = updatePracticeRecord(completingRecord.id, {
      status: 'completed',
      attemptedQuestions: countsRes.value.attemptedQuestions,
      correctAnswers: countsRes.value.correctAnswers,
      incorrectAnswers: countsRes.value.incorrectAnswers,
      skippedQuestions: countsRes.value.skippedQuestions,
      completionDate: todayStr,
    });
    if (!updateRes.ok) {
      setCompleteErr(updateRes.error);
      return;
    }
    setCompleteErr('');
    setCompletingRecord(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Practice, DPP &amp; PYQ Manager
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Track DPPs, assignments, worksheets, and PYQs. Accuracy is calculated strictly from valid attempted questions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" />
          Log Practice / PYQ
        </button>
      </div>

      {/* Analytics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Questions Attempted</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {totalAttempted}
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Valid Attempt Accuracy</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {overallAccuracy !== null ? `${overallAccuracy}%` : '—'}
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Incorrect Questions</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-red-600 dark:text-red-400 mt-1">
            {totalIncorrect}
          </p>
        </div>
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Pending Sets</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-1">
            {pendingCount}
          </p>
        </div>
      </div>

      {/* Add Practice Form */}
      {showAdd && (
        <form
          noValidate
          onSubmit={handleAdd}
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">New Practice / PYQ Session</h3>
          {err && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{err}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="prac-title" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Session Title
              </label>
              <input
                id="prac-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Current Electricity PYQ 2020-2025"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="prac-type" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Type
              </label>
              <select
                id="prac-type"
                value={practiceType}
                onChange={(e) => setPracticeType(e.target.value as PracticeType)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="dpp">DPP</option>
                <option value="assignment">Assignment</option>
                <option value="worksheet">Worksheet</option>
                <option value="pyq">PYQ Session</option>
              </select>
            </div>
            <div>
              <label htmlFor="prac-diff" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Difficulty
              </label>
              <select
                id="prac-diff"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as DifficultyLevel)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div>
              <label htmlFor="prac-sub" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Subject
              </label>
              <select
                id="prac-sub"
                value={subjectId}
                onChange={(e) => {
                  const sid = e.target.value;
                  setSubjectId(sid);
                  const ch = chapters.find((c) => c.subjectId === sid);
                  if (ch) setChapterId(ch.id);
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="prac-ch" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Chapter
              </label>
              <select
                id="prac-ch"
                value={chapterId}
                onChange={(e) => setChapterId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                {chapters
                  .filter((c) => c.subjectId === subjectId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label htmlFor="prac-total" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Total Qs
              </label>
              <input
                id="prac-total"
                type="number"
                min={VIEW_NUMERIC_BOUNDS.practiceTotalQuestions.min}
                max={VIEW_NUMERIC_BOUNDS.practiceTotalQuestions.max}
                value={totalQuestionsInput}
                onChange={(e) => {
                  setTotalQuestionsInput(e.target.value);
                  if (err) setErr('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="prac-att" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Attempted
              </label>
              <input
                id="prac-att"
                type="number"
                min={VIEW_NUMERIC_BOUNDS.practiceCount.min}
                max={VIEW_NUMERIC_BOUNDS.practiceCount.max}
                disabled={status === 'pending'}
                value={status === 'pending' ? '0' : attemptedQuestionsInput}
                onChange={(e) => {
                  setAttemptedQuestionsInput(e.target.value);
                  if (err) setErr('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono disabled:opacity-50"
              />
            </div>
            <div>
              <label htmlFor="prac-corr" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Correct
              </label>
              <input
                id="prac-corr"
                type="number"
                min={VIEW_NUMERIC_BOUNDS.practiceCount.min}
                max={VIEW_NUMERIC_BOUNDS.practiceCount.max}
                disabled={status === 'pending'}
                value={status === 'pending' ? '0' : correctAnswersInput}
                onChange={(e) => {
                  setCorrectAnswersInput(e.target.value);
                  if (err) setErr('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono disabled:opacity-50"
              />
            </div>
            <div>
              <label htmlFor="prac-inc" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Incorrect
              </label>
              <input
                id="prac-inc"
                type="number"
                min={VIEW_NUMERIC_BOUNDS.practiceCount.min}
                max={VIEW_NUMERIC_BOUNDS.practiceCount.max}
                disabled={status === 'pending'}
                value={status === 'pending' ? '0' : incorrectAnswersInput}
                onChange={(e) => {
                  setIncorrectAnswersInput(e.target.value);
                  if (err) setErr('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono disabled:opacity-50"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 flex-1">
              <select
                aria-label="Practice status"
                value={status}
                onChange={(e) => setStatus(e.target.value as 'pending' | 'completed')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium"
              >
                <option value="completed">Completed</option>
                <option value="pending">Pending</option>
              </select>
              <input
                type="url"
                aria-label="Resource link"
                value={resourceLink}
                onChange={(e) => setResourceLink(e.target.value)}
                placeholder="Optional worksheet / PDF link"
                className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Save Session
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Records Table */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              <th className="py-3 px-4 font-medium">Session</th>
              <th className="py-3 px-4 font-medium">Subject &amp; Chapter</th>
              <th className="py-3 px-4 font-medium text-right">Attempted</th>
              <th className="py-3 px-4 font-medium text-right">Accuracy</th>
              <th className="py-3 px-4 font-medium text-right">Completion</th>
              <th className="py-3 px-4 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {records.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  No practice or PYQ sessions logged yet.
                </td>
              </tr>
            ) : (
              records.map((rec) => {
                const acc = calculatePracticeAccuracy(rec);
                const comp = calculatePracticeCompletion(rec);
                return (
                  <tr key={rec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-900 dark:text-white">{rec.title}</span>
                        {rec.resourceLink && (
                          <a
                            href={rec.resourceLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-600"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        {rec.practiceType.toUpperCase()} · {rec.difficulty} · {rec.status}
                        {rec.completionDate ? ` · ${rec.completionDate}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {subjectsById[rec.subjectId]?.name} · {chaptersById[rec.chapterId]?.title}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {rec.attemptedQuestions}/{rec.totalQuestions}
                      <span className="block text-[11px] text-slate-500">
                        {rec.correctAnswers}C / {rec.incorrectAnswers}W
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums font-semibold">
                      {rec.status === 'completed' ? `${acc}%` : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {comp}%
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {rec.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => {
                              setCompletingRecord(rec);
                              setCompleteAttemptedInput(String(rec.attemptedQuestions));
                              setCompleteCorrectInput(String(rec.correctAnswers));
                              setCompleteIncorrectInput(String(rec.incorrectAnswers));
                              setCompleteErr('');
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            Mark Done
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => deletePracticeRecord(rec.id)}
                          aria-label={`Delete ${rec.title}`}
                          className="p-1.5 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </section>

      {completingRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Log Practice Results — {completingRecord.title}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Total questions: {completingRecord.totalQuestions}. Enter your actual counts before marking completed.
              </p>
            </div>
            {completeErr && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {completeErr}
              </p>
            )}
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label htmlFor="comp-prac-att" className="block text-xs font-medium mb-1">
                  Attempted
                </label>
                <input
                  id="comp-prac-att"
                  type="number"
                  min={0}
                  max={completingRecord.totalQuestions}
                  value={completeAttemptedInput}
                  onChange={(e) => {
                    setCompleteAttemptedInput(e.target.value);
                    if (completeErr) setCompleteErr('');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="comp-prac-corr" className="block text-xs font-medium mb-1">
                  Correct
                </label>
                <input
                  id="comp-prac-corr"
                  type="number"
                  min={0}
                  max={completingRecord.totalQuestions}
                  value={completeCorrectInput}
                  onChange={(e) => {
                    setCompleteCorrectInput(e.target.value);
                    if (completeErr) setCompleteErr('');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="comp-prac-inc" className="block text-xs font-medium mb-1">
                  Incorrect
                </label>
                <input
                  id="comp-prac-inc"
                  type="number"
                  min={0}
                  max={completingRecord.totalQuestions}
                  value={completeIncorrectInput}
                  onChange={(e) => {
                    setCompleteIncorrectInput(e.target.value);
                    if (completeErr) setCompleteErr('');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCompletingRecord(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmComplete}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
              >
                Save Result
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
