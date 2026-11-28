import { useState } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { api, useJobs } from './api.ts';
import { JobLogModal, jobStatusLabel } from './components/common.tsx';
import Library from './pages/Library.tsx';
import CreateList from './pages/CreateList.tsx';
import ClipEditor from './pages/ClipEditor.tsx';
import MergeList from './pages/MergeList.tsx';
import SequenceEditor from './pages/SequenceEditor.tsx';
import SettingsPage from './pages/Settings.tsx';

export default function App() {
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">M</span> Motionary
        </div>
        <nav>
          <NavLink to="/library">라이브러리</NavLink>
          <NavLink to="/create">만들기</NavLink>
          <NavLink to="/merge">합치기</NavLink>
          <NavLink to="/settings">설정</NavLink>
        </nav>
        <JobTray />
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Navigate to="/library" replace />} />
          <Route path="/library" element={<Library />} />
          <Route path="/library/:techId" element={<Library />} />
          <Route path="/create" element={<CreateList />} />
          <Route path="/create/:id" element={<ClipEditor />} />
          <Route path="/merge" element={<MergeList />} />
          <Route path="/merge/:id" element={<SequenceEditor />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<div className="empty">페이지가 없습니다</div>} />
        </Routes>
      </main>
    </div>
  );
}

function JobTray() {
  const jobs = useJobs();
  const [open, setOpen] = useState(false);
  const [logId, setLogId] = useState<string | null>(null);
  const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
  return (
    <div className="jobtray">
      <button className={`btn ghost ${active.length ? 'pulse' : ''}`} onClick={() => setOpen(!open)}>
        {active.length ? `작업 ${active.length}개 진행 중` : '작업'}
      </button>
      {open && (
        <div className="dropdown" onMouseLeave={() => setOpen(false)}>
          {jobs.length === 0 && <div className="muted pad">아직 작업이 없습니다</div>}
          {jobs.slice(0, 15).map((j) => (
            <div key={j.id} className="jobrow">
              <div className="grow" onClick={() => setLogId(j.id)}>
                <div className="title">{j.title}</div>
                <div className="muted small">
                  <span className={`dot ${j.status}`} /> {jobStatusLabel[j.status]}
                  {j.status === 'running' && j.stage ? ` · ${j.stage}` : ''}
                  {j.status === 'error' && j.error ? ` · ${j.error.slice(0, 80)}` : ''}
                </div>
              </div>
              {(j.status === 'running' || j.status === 'queued') && (
                <button className="btn small ghost" onClick={() => api('POST', `/jobs/${j.id}/cancel`)}>
                  취소
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {logId && <JobLogModal jobId={logId} onClose={() => setLogId(null)} />}
    </div>
  );
}
