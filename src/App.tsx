/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/PWAComponents';
import { AnalyticsView } from './components/views/AnalyticsView';
import { BacklogView } from './components/views/BacklogView';
import { CalendarView } from './components/views/CalendarView';
import { ChaptersView } from './components/views/ChaptersView';
import { DashboardView } from './components/views/DashboardView';
import { ExamUpdatesView } from './components/views/ExamUpdatesView';
import { LecturesView } from './components/views/LecturesView';
import { PlannersView } from './components/views/PlannersView';
import { PracticeView } from './components/views/PracticeView';
import { RevisionView } from './components/views/RevisionView';
import { SettingsView } from './components/views/SettingsView';
import { SubjectsView } from './components/views/SubjectsView';
import { TestsView } from './components/views/TestsView';
import { TodayPlanView } from './components/views/TodayPlanView';
import { StudyProvider, useStudy } from './context/StudyContext';
import type { NavSection } from './types/study';

function MyStudyAppContent() {
  const { activePlanner } = useStudy();
  const [activeSection, setActiveSection] = useState<NavSection>(() => {
    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get('view') as NavSection | null;
    return viewParam || 'dashboard';
  });

  const renderView = () => {
    switch (activeSection) {
      case 'dashboard':
        return <DashboardView onNavigate={setActiveSection} />;
      case 'planners':
        return <PlannersView />;
      case 'today':
        return <TodayPlanView key={activePlanner.id} />;
      case 'calendar':
        return <CalendarView />;
      case 'subjects':
        return <SubjectsView key={activePlanner.id} />;
      case 'chapters':
        return <ChaptersView key={activePlanner.id} />;
      case 'lectures':
        return <LecturesView key={activePlanner.id} />;
      case 'practice':
        return <PracticeView key={activePlanner.id} />;
      case 'tests':
        return <TestsView key={activePlanner.id} />;
      case 'revision':
        return <RevisionView key={activePlanner.id} />;
      case 'backlog':
        return <BacklogView key={activePlanner.id} />;
      case 'analytics':
        return <AnalyticsView />;
      case 'exam_updates':
        return <ExamUpdatesView />;
      case 'settings':
        return <SettingsView />;
      default:
        return <DashboardView onNavigate={setActiveSection} />;
    }
  };

  return (
    <AppShell activeSection={activeSection} onNavigate={setActiveSection}>
      {renderView()}
      <OfflineIndicator />
    </AppShell>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StudyProvider>
        <MyStudyAppContent />
      </StudyProvider>
    </ErrorBoundary>
  );
}
