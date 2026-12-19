import React, { useState } from 'react';
import { FileDown, History, Plus, Trash2 } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { calculateTestAnalytics } from '../../engine/calculations';
import { parseFiniteNumberInput } from '../../engine/numericValidation';
import { exportStudyPdf } from '../../engine/pdfExport';
import type { TestRecord } from '../../types/study';

export const TestsView: React.FC = () => {
  const {
    state,
    activePlanner,
    todayStr,
    addTestRecord,
    updateTestRecord,
    deleteTestRecord,
  } = useStudy();

  const plannerId = activePlanner.id;
  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const exams = state.examProfiles.filter((e) => e.plannerId === plannerId);
  const tests = state.tests
    .filter((t) => t.plannerId === plannerId)
    .sort((a, b) => b.testDate.localeCompare(a.testDate));

  const subjectsById = Object.fromEntries(subjects.map((s) => [s.id, s]));

  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState('');
  const [examProfileId, setExamProfileId] = useState(exams[0]?.id || '');
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<string[]>(
    subjects.map((s) => s.id)
  );
  const [testDate, setTestDate] = useState(todayStr);
  const [durationInput, setDurationInput] = useState('180');
  const [maxMarksInput, setMaxMarksInput] = useState('300');
  const [obtainedMarksInput, setObtainedMarksInput] = useState('210');
  const [correctInput, setCorrectInput] = useState('56');
  const [incorrectInput, setIncorrectInput] = useState('14');
  const [unattemptedInput, setUnattemptedInput] = useState('20');
  const [analysisNotes, setAnalysisNotes] = useState('');
  const [status, setStatus] = useState<'scheduled' | 'completed'>('completed');
  const [err, setErr] = useState('');

  // Edit Test Result (retaining immutable Audit History)
  const [editingTest, setEditingTest] = useState<TestRecord | null>(null);
  const [editMarksInput, setEditMarksInput] = useState('0');
  const [editCorrectInput, setEditCorrectInput] = useState('0');
  const [editIncorrectInput, setEditIncorrectInput] = useState('0');
  const [editNotes, setEditNotes] = useState('');
  const [editRetestDate, setEditRetestDate] = useState('');
  const [editErr, setEditErr] = useState('');
  const [auditOpenId, setAuditOpenId] = useState<string | null>(null);

  const handleAddTest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setErr('Test title is required.');
      return;
    }
    const durRes = parseFiniteNumberInput(durationInput, {
      label: 'Duration (min)',
      min: 5,
      max: 600,
      integer: true,
    });
    if (!durRes.ok) {
      setErr(durRes.error);
      return;
    }
    const maxRes = parseFiniteNumberInput(maxMarksInput, {
      label: 'Max Marks',
      min: 1,
      max: 2000,
    });
    if (!maxRes.ok) {
      setErr(maxRes.error);
      return;
    }

    let safeObtainedMarks: number | undefined;
    let safeCorrect = 0;
    let safeIncorrect = 0;
    let safeUnattempted = 0;

    if (status === 'completed') {
      const obtRes = parseFiniteNumberInput(obtainedMarksInput, {
        label: 'Obtained Marks',
        min: -500,
        max: Math.min(2000, maxRes.value),
      });
      if (!obtRes.ok) {
        setErr(obtRes.error);
        return;
      }
      const corrRes = parseFiniteNumberInput(correctInput, {
        label: 'Correct Qs',
        min: 0,
        max: 1000,
        integer: true,
      });
      if (!corrRes.ok) {
        setErr(corrRes.error);
        return;
      }
      const incRes = parseFiniteNumberInput(incorrectInput, {
        label: 'Incorrect Qs',
        min: 0,
        max: 1000,
        integer: true,
      });
      if (!incRes.ok) {
        setErr(incRes.error);
        return;
      }
      const unRes = parseFiniteNumberInput(unattemptedInput, {
        label: 'Unattempted',
        min: 0,
        max: 1000,
        integer: true,
      });
      if (!unRes.ok) {
        setErr(unRes.error);
        return;
      }
      safeObtainedMarks = obtRes.value;
      safeCorrect = corrRes.value;
      safeIncorrect = incRes.value;
      safeUnattempted = unRes.value;
    }

    setErr('');
    addTestRecord({
      plannerId,
      examProfileId: examProfileId || undefined,
      title: title.trim(),
      subjectIds: selectedSubjectIds,
      chapterIds: [],
      testDate,
      durationMinutes: durRes.value,
      maxMarks: maxRes.value,
      obtainedMarks: safeObtainedMarks,
      correctCount: safeCorrect,
      incorrectCount: safeIncorrect,
      unattemptedCount: safeUnattempted,
      analysisNotes: analysisNotes.trim(),
      status,
    });
    setTitle('');
    setAnalysisNotes('');
    setDurationInput('180');
    setMaxMarksInput('300');
    setObtainedMarksInput('210');
    setCorrectInput('56');
    setIncorrectInput('14');
    setUnattemptedInput('20');
    setShowAdd(false);
  };

  const handleSaveEdit = () => {
    if (!editingTest) return;
    const marksRes = parseFiniteNumberInput(editMarksInput, {
      label: 'Obtained Marks',
      min: -500,
      max: Math.min(2000, editingTest.maxMarks),
    });
    if (!marksRes.ok) {
      setEditErr(marksRes.error);
      return;
    }
    const corrRes = parseFiniteNumberInput(editCorrectInput, {
      label: 'Correct',
      min: 0,
      max: 1000,
      integer: true,
    });
    if (!corrRes.ok) {
      setEditErr(corrRes.error);
      return;
    }
    const incRes = parseFiniteNumberInput(editIncorrectInput, {
      label: 'Incorrect',
      min: 0,
      max: 1000,
      integer: true,
    });
    if (!incRes.ok) {
      setEditErr(incRes.error);
      return;
    }

    setEditErr('');
    updateTestRecord(
      editingTest.id,
      {
        status: 'completed',
        obtainedMarks: marksRes.value,
        correctCount: corrRes.value,
        incorrectCount: incRes.value,
        analysisNotes: editNotes.trim(),
        retestDate: editRetestDate || undefined,
      },
      `Edited result: Marks ${editingTest.obtainedMarks ?? 'N/A'} -> ${marksRes.value} · Notes updated`
    );
    setEditingTest(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Tests &amp; Mock Examinations
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Schedule mocks, record scores, track test-over-test improvement, and retain an edit audit history.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => exportStudyPdf('test_performance', state, plannerId, todayStr)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium"
          >
            <FileDown className="w-3.5 h-3.5" />
            Export Test Report
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Test
          </button>
        </div>
      </div>

      {showAdd && (
        <form
          onSubmit={handleAddTest}
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Add Mock Test</h3>
          {err && <p className="text-xs text-red-600">{err}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="test-title" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Test Title
              </label>
              <input
                id="test-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Full Syllabus Mock Test #4"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="test-date" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Date
              </label>
              <input
                id="test-date"
                type="date"
                value={testDate}
                onChange={(e) => setTestDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="test-status" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Status
              </label>
              <select
                id="test-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as 'scheduled' | 'completed')}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="completed">Completed</option>
                <option value="scheduled">Scheduled</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div>
              <label htmlFor="test-dur" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Duration (min)
              </label>
              <input
                id="test-dur"
                type="number"
                min={5}
                max={600}
                value={durationInput}
                onChange={(e) => setDurationInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="test-max" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Max Marks
              </label>
              <input
                id="test-max"
                type="number"
                min={1}
                max={2000}
                value={maxMarksInput}
                onChange={(e) => setMaxMarksInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            {status === 'completed' && (
              <>
                <div>
                  <label htmlFor="test-obt" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Obtained Marks
                  </label>
                  <input
                    id="test-obt"
                    type="number"
                    min={-500}
                    max={2000}
                    value={obtainedMarksInput}
                    onChange={(e) => setObtainedMarksInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="test-corr" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Correct Qs
                  </label>
                  <input
                    id="test-corr"
                    type="number"
                    min={0}
                    max={1000}
                    value={correctInput}
                    onChange={(e) => setCorrectInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="test-inc" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Incorrect Qs
                  </label>
                  <input
                    id="test-inc"
                    type="number"
                    min={0}
                    max={1000}
                    value={incorrectInput}
                    onChange={(e) => setIncorrectInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="test-un" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Unattempted
                  </label>
                  <input
                    id="test-un"
                    type="number"
                    min={0}
                    max={1000}
                    value={unattemptedInput}
                    onChange={(e) => setUnattemptedInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div>
              <label htmlFor="test-notes" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Analysis Notes
              </label>
              <input
                id="test-notes"
                type="text"
                value={analysisNotes}
                onChange={(e) => setAnalysisNotes(e.target.value)}
                placeholder="Mistakes, time-management gaps, topics to revise"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex items-end justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {subjects.map((s) => (
                  <label key={s.id} className="inline-flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={selectedSubjectIds.includes(s.id)}
                      onChange={(e) =>
                        setSelectedSubjectIds((prev) =>
                          e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                        )
                      }
                    />
                    {s.name}
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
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
                  Save Test
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Tests List */}
      <div className="space-y-4">
        {tests.map((test) => {
          const analytics = calculateTestAnalytics(test, tests);
          const subNames = test.subjectIds.map((id) => subjectsById[id]?.name).filter(Boolean).join(', ');
          const showAudit = auditOpenId === test.id;

          return (
            <div
              key={test.id}
              className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3"
            >
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    {test.title}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {test.testDate} · {test.durationMinutes} min · {subNames || 'All Subjects'} ·{' '}
                    {test.status}
                    {test.retestDate ? ` · Retest: ${test.retestDate}` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-4 flex-wrap">
                  {test.status === 'completed' ? (
                    <div className="text-right font-mono tabular-nums">
                      <p className="text-sm font-bold text-slate-900 dark:text-white">
                        {test.obtainedMarks ?? 0} / {test.maxMarks} ({analytics.scorePercent}%)
                      </p>
                      <p className="text-xs text-slate-500">
                        Accuracy {analytics.accuracyPercent}%
                        {analytics.improvementDelta !== null && (
                          <span
                            className={`ml-2 font-semibold ${
                              analytics.improvementDelta >= 0 ? 'text-emerald-600' : 'text-red-600'
                            }`}
                          >
                            {analytics.improvementDelta >= 0 ? '+' : ''}
                            {analytics.improvementDelta}% vs prev
                          </span>
                        )}
                      </p>
                    </div>
                  ) : (
                    <span className="font-mono text-xs text-blue-600 dark:text-blue-400 font-medium">
                      Scheduled ({test.maxMarks} marks)
                    </span>
                  )}

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTest(test);
                        setEditMarksInput(String(test.obtainedMarks ?? 0));
                        setEditCorrectInput(String(test.correctCount));
                        setEditIncorrectInput(String(test.incorrectCount));
                        setEditNotes(test.analysisNotes);
                        setEditRetestDate(test.retestDate || '');
                        setEditErr('');
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      {test.status === 'scheduled' ? 'Log Score' : 'Edit Result'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuditOpenId(showAudit ? null : test.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"
                    >
                      <History className="w-3.5 h-3.5" />
                      Audit ({test.auditHistory.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteTestRecord(test.id)}
                      aria-label={`Delete ${test.title}`}
                      className="p-1.5 text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {test.analysisNotes && (
                <p className="text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-2.5">
                  {test.analysisNotes}
                </p>
              )}

              {showAudit && (
                <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Edit Audit History
                  </p>
                  {test.auditHistory.length === 0 ? (
                    <p className="text-xs text-slate-500">No edits recorded yet.</p>
                  ) : (
                    test.auditHistory.map((aud) => (
                      <div key={aud.id} className="text-xs text-slate-600 dark:text-slate-400 flex justify-between gap-2">
                        <span>{aud.summary}</span>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">
                          {aud.editedAt.slice(0, 16).replace('T', ' ')}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Edit Test Modal */}
      {editingTest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Update Result — {editingTest.title}
            </h3>
            {editErr && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{editErr}</p>}
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label htmlFor="ed-marks" className="block text-xs font-medium mb-1">
                  Marks (/{editingTest.maxMarks})
                </label>
                <input
                  id="ed-marks"
                  type="number"
                  min={-500}
                  max={editingTest.maxMarks}
                  value={editMarksInput}
                  onChange={(e) => setEditMarksInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="ed-corr" className="block text-xs font-medium mb-1">
                  Correct
                </label>
                <input
                  id="ed-corr"
                  type="number"
                  min={0}
                  max={1000}
                  value={editCorrectInput}
                  onChange={(e) => setEditCorrectInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="ed-inc" className="block text-xs font-medium mb-1">
                  Incorrect
                </label>
                <input
                  id="ed-inc"
                  type="number"
                  min={0}
                  max={1000}
                  value={editIncorrectInput}
                  onChange={(e) => setEditIncorrectInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div>
              <label htmlFor="ed-notes" className="block text-xs font-medium mb-1">
                Analysis Notes
              </label>
              <textarea
                id="ed-notes"
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="ed-retest" className="block text-xs font-medium mb-1">
                Schedule Retest (Optional)
              </label>
              <input
                id="ed-retest"
                type="date"
                value={editRetestDate}
                onChange={(e) => setEditRetestDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingTest(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Save &amp; Log Audit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
