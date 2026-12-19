import React, { useState } from 'react';
import { ExternalLink, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { OFFICIAL_EXAM_UPDATES } from '../../data/seedData';
import type { ExamUpdateItem } from '../../types/study';

export const ExamUpdatesView: React.FC = () => {
  const { state, todayStr, addCustomExamNotice, deleteCustomExamNotice } = useStudy();
  const [examFilter, setExamFilter] = useState<string>('all');
  const [showAdd, setShowAdd] = useState(false);

  const [title, setTitle] = useState('');
  const [examName, setExamName] = useState('JEE Main');
  const [category, setCategory] = useState<ExamUpdateItem['category']>('Official Notice');
  const [source, setSource] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [summary, setSummary] = useState('');

  const allUpdates = [...state.customExamNotices, ...OFFICIAL_EXAM_UPDATES];
  const examNames = Array.from(new Set(allUpdates.map((u) => u.examName)));
  const visible = allUpdates.filter((u) => examFilter === 'all' || u.examName === examFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Exam Updates &amp; Official Notifications
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Verified official portal notices alongside your personal registration and admit-card reminders.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Personal Notice
        </button>
      </div>

      {showAdd && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Save Personal Exam Reminder (Marked as Unverified Personal Note)
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <input
              type="text"
              aria-label="Notice title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Notice title"
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="text"
              aria-label="Exam name"
              value={examName}
              onChange={(e) => setExamName(e.target.value)}
              placeholder="Exam (e.g. JEE Main)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <select
              aria-label="Notice category"
              value={category}
              onChange={(e) => setCategory(e.target.value as ExamUpdateItem['category'])}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              <option value="Application">Application</option>
              <option value="Registration">Registration</option>
              <option value="Admit Card">Admit Card</option>
              <option value="Exam Date">Exam Date</option>
              <option value="Answer Key">Answer Key</option>
              <option value="Result">Result</option>
              <option value="Syllabus">Syllabus</option>
              <option value="Official Notice">Official Notice</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              aria-label="Source name"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="Source (e.g. Coaching / Portal)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="url"
              aria-label="Source URL"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://..."
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={() => {
                if (!title.trim()) return;
                addCustomExamNotice({
                  title: title.trim(),
                  examName: examName.trim() || 'Custom Exam',
                  category,
                  source: source.trim() || 'Personal Note',
                  publicationDate: todayStr,
                  lastVerifiedDate: todayStr,
                  sourceUrl: sourceUrl.trim(),
                  summary: summary.trim() || 'Personal exam alert saved by student.',
                });
                setTitle('');
                setSummary('');
                setShowAdd(false);
              }}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              Save Notice
            </button>
          </div>
        </div>
      )}

      {/* Exam Filter */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          onClick={() => setExamFilter('all')}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
            examFilter === 'all'
              ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
          }`}
        >
          All Examinations
        </button>
        {examNames.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setExamFilter(name)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
              examFilter === name
                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
            }`}
          >
            {name}
          </button>
        ))}
      </div>

      {/* Updates Feed */}
      <div className="space-y-3">
        {visible.map((item) => (
          <article
            key={item.id}
            className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-2"
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  {item.isOfficial ? (
                    <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Verified Official Source
                    </span>
                  ) : (
                    <span className="text-slate-500">Personal Reminder</span>
                  )}
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-600 dark:text-slate-300 font-medium">{item.examName}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500">{item.category}</span>
                </div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  {item.title}
                </h3>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {item.sourceUrl && (
                  <a
                    href={item.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Official Portal
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {!item.isOfficial && (
                  <button
                    type="button"
                    onClick={() => deleteCustomExamNotice(item.id)}
                    aria-label={`Delete notice ${item.title}`}
                    className="p-1.5 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <p className="text-sm text-slate-600 dark:text-slate-300">{item.summary}</p>

            <p className="text-xs text-slate-500 font-mono">
              Source: {item.source} · Published: {item.publicationDate} · Last Verified: {item.lastVerifiedDate}
            </p>
          </article>
        ))}
      </div>
    </div>
  );
};
