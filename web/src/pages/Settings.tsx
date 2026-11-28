import { useEffect, useState } from 'react';
import { api, useResource } from '../api.ts';
import { ErrorNote, Field, JobLog, useAsync } from '../components/common.tsx';
import type { AgentModelList, AgentProvider, Job, Settings, TtsSettings } from '../../../shared/types.ts';
import { EDGE_KO_VOICES } from '../../../shared/narration.ts';

interface Status {
  node: string;
  ffmpeg: string | null;
  ffmpegOk: boolean;
  ffprobe: string | null;
  ytdlp: string | null;
  git: string | null;
  python: string | null;
  opuscar: { path: string; installed: boolean; deps: boolean };
  agents: { id: string; found: boolean }[];
  tts?: { edge: string | null; say: boolean; elevenlabs: boolean };
}

interface Voices {
  say: { id: string; label: string; lang: string }[];
  elevenlabs: { id: string; label: string }[];
  elevenlabsError?: string;
}

const loginHelp: Record<string, string> = {
  claude: '터미널에서 `claude`를 실행해 로그인 (Pro/Max 구독). 어댑터는 npx로 자동 설치돼요.',
  codex: '터미널에서 `codex login`으로 ChatGPT 계정 로그인. 어댑터는 npx로 자동 설치돼요.',
  antigravity: 'Antigravity CLI(`agy`)를 설치하고 `agy`를 한 번 실행해 Google 계정으로 로그인 (또는 `agy acp --login`).',
};

/** Splits a command line into words, keeping "quoted parts" together. */
function splitArgs(s: string): string[] {
  return (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^["']|["']$/g, ''));
}
const joinArgs = (a: string[]) => a.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ');

const CUSTOM = '__custom__';

/** Picks the model an agent's sessions switch to; empty = the CLI's own default. */
function ModelPicker({ value, list, onChange }: { value: string; list?: AgentModelList; onChange: (v: string) => void }) {
  const models = list?.models ?? [];
  const known = !value || models.some((m) => m.id === value);
  const [custom, setCustom] = useState(!known);
  const def = list?.current ? models.find((m) => m.id === list.current)?.name ?? list.current : null;
  return (
    <div className="row gap small-gap">
      <select
        value={custom ? CUSTOM : value}
        onChange={(e) => {
          if (e.target.value === CUSTOM) setCustom(true);
          else {
            setCustom(false);
            onChange(e.target.value);
          }
        }}
      >
        <option value="">CLI 기본값{def ? ` (${def})` : ''}</option>
        {models.map((m) => (
          <option key={m.id} value={m.id} title={m.description}>
            {m.name && m.name !== m.id ? `${m.name} · ${m.id}` : m.id}
          </option>
        ))}
        <option value={CUSTOM}>직접 입력…</option>
      </select>
      {custom && <input value={value} placeholder="모델 id" onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

export default function SettingsPage() {
  const { data, setData } = useResource<Settings>('/settings', ['settings']);
  const status = useResource<Status>('/status', []);
  const modelLists = useResource<Record<string, AgentModelList>>('/agents/models', ['settings']);
  const voices = useResource<Voices>('/tts/voices', ['settings']);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [testJob, setTestJob] = useState<string | null>(null);
  const [setupJob, setSetupJob] = useState<string | null>(null);
  const [tiers, setTiers] = useState<string[]>(['voice', 'music']);
  const { busy, error, run } = useAsync();
  useEffect(() => {
    if (data && !draft) setDraft(data);
  }, [data, draft]);
  if (!draft) return <div className="page muted">불러오는 중…</div>;
  const dirty = JSON.stringify(draft) !== JSON.stringify(data);
  const setTts = (p: Partial<TtsSettings>) => setDraft({ ...draft, tts: { ...draft.tts, ...p } });
  const t = draft.tts;
  const setAgent = (i: number, p: Partial<AgentProvider>) => setDraft({ ...draft, agents: draft.agents.map((a, k) => (k === i ? { ...a, ...p } : a)) });
  const save = () =>
    run(async () => {
      const s = await api<Settings>('PUT', '/settings', draft);
      setData(s);
      setDraft(s);
      void status.reload();
    });
  const st = status.data;
  const tool = (label: string, v: string | null | undefined, ok = !!v, help?: string) => (
    <div className="tool-row">
      <span className={`dot ${ok ? 'done' : 'error'}`} /> <b>{label}</b> <span className="muted small">{v ?? '찾을 수 없음'}</span>
      {!ok && help && <div className="muted tiny">{help}</div>}
    </div>
  );

  return (
    <div className="page settings">
      <div className="page-head">
        <div>
          <h1>설정</h1>
          <p className="muted">Motionary는 이 컴퓨터에서만 돌아가요. AI 작업은 이 컴퓨터에 로그인된 CLI(Claude Code, Codex, Antigravity)를 ACP로 불러서, 이미 쓰고 있는 구독 사용량으로 처리합니다. API 키는 필요 없어요.</p>
        </div>
        <button className="btn primary" disabled={!dirty || busy} onClick={save}>
          {dirty ? '설정 저장' : '저장됨'}
        </button>
      </div>
      <ErrorNote text={error} />

      <section className="card">
        <h2>AI 에이전트 (ACP)</h2>
        <div className="agents">
          {draft.agents.map((a, i) => {
            const found = st?.agents.find((x) => x.id === a.id)?.found;
            return (
              <div key={a.id} className="agent-row">
                <div className="row gap">
                  <label className="row gap small-gap">
                    <input type="radio" name="def" checked={draft.defaultAgent === a.id} onChange={() => setDraft({ ...draft, defaultAgent: a.id })} />
                    <b>{a.label}</b>
                  </label>
                  {draft.defaultAgent === a.id && <span className="badge st-ready">기본</span>}
                  {found === false && <span className="badge st-error">명령을 찾을 수 없음</span>}
                  <span className="grow" />
                  <label className="small">
                    <input type="checkbox" checked={a.enabled} onChange={(e) => setAgent(i, { enabled: e.target.checked })} /> 사용
                  </label>
                  <button className="btn small" disabled={dirty} title={dirty ? '먼저 저장하세요' : ''} onClick={() => run(async () => setTestJob((await api<Job>('POST', `/agents/${a.id}/test`, { prompt: false })).id))}>
                    연결 확인
                  </button>
                  <button className="btn small ghost" disabled={dirty} onClick={() => run(async () => setTestJob((await api<Job>('POST', `/agents/${a.id}/test`, { prompt: true })).id))}>
                    짧은 질문 보내기
                  </button>
                </div>
                <div className="row gap">
                  <Field label="명령">
                    <input value={a.command} onChange={(e) => setAgent(i, { command: e.target.value })} />
                  </Field>
                  <Field label="인자">
                    <input className="grow" value={joinArgs(a.args)} onChange={(e) => setAgent(i, { args: splitArgs(e.target.value) })} />
                  </Field>
                  <Field label="권한 모드 (우선순위)" hint="세션 시작 때 고를 ACP 모드">
                    <input value={(a.preferredModes ?? []).join(', ')} onChange={(e) => setAgent(i, { preferredModes: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
                  </Field>
                </div>
                <div className="row gap">
                  <Field
                    label="모델"
                    hint={
                      modelLists.data?.[a.id]
                        ? `목록은 ${new Date(modelLists.data[a.id].fetchedAt).toLocaleString('ko-KR')}에 에이전트에게서 받았어요`
                        : '‘연결 확인’을 누르면 에이전트가 고를 수 있는 모델 목록을 받아와요'
                    }
                  >
                    <ModelPicker key={`${a.id}:${modelLists.data?.[a.id]?.fetchedAt ?? ''}`} value={a.model ?? ''} list={modelLists.data?.[a.id]} onChange={(v) => setAgent(i, { model: v.trim() || undefined })} />
                  </Field>
                </div>
                {loginHelp[a.id] && <div className="muted tiny">{loginHelp[a.id]}</div>}
              </div>
            );
          })}
        </div>
        <p className="muted small">모델을 ‘CLI 기본값’으로 두면 각 CLI가 원래 쓰는 모델을 그대로 써요. 고른 모델로 바꾸지 못하면 작업은 기본 모델로 계속하고 작업 로그에 이유를 남겨요. 권한 요청은 자동으로 승인돼요(로컬 전용 앱). 에이전트는 각 작업 폴더 안에서 자기 파일·셸 도구로 일합니다.</p>
        {testJob && <JobLog jobId={testJob} compact />}
      </section>

      <section className="card">
        <h2>lemo-opuscar 라이브러리</h2>
        <p className="muted small">
          영상 제작 가이드(DIRECTOR.md, TECHNIQUE.md), 렌더링 도구, 99개 스타일이 들어 있는 <a href="https://github.com/lemomo-ai/lemo-opuscar" target="_blank" rel="noreferrer">lemo-opuscar</a>를 에이전트가 참고해 영상을 코드로 만듭니다. Claude Code 플러그인과 같은 폴더(~/lemo-opuscar)를 함께 쓸 수 있어요.
        </p>
        <Field label="경로">
          <input value={draft.opuscarPath} onChange={(e) => setDraft({ ...draft, opuscarPath: e.target.value })} />
        </Field>
        {st && (
          <div className="row gap wrap">
            {tool('라이브러리', st.opuscar.installed ? st.opuscar.path : null)}
            {tool('렌더 도구(npm, 브라우저, Python)', st.opuscar.deps ? '설치됨' : null)}
          </div>
        )}
        <div className="row gap wrap">
          <label className="small">
            <input type="checkbox" checked={tiers.includes('voice')} onChange={(e) => setTiers(e.target.checked ? [...tiers, 'voice'] : tiers.filter((t) => t !== 'voice'))} /> 음성(TTS) 도구 포함
          </label>
          <label className="small">
            <input type="checkbox" checked={tiers.includes('music')} onChange={(e) => setTiers(e.target.checked ? [...tiers, 'music'] : tiers.filter((t) => t !== 'music'))} /> 음악 도구 포함
          </label>
          <button className="btn" disabled={dirty || busy} onClick={() => run(async () => setSetupJob((await api<Job>('POST', '/opuscar/setup', { tiers })).id))}>
            {st?.opuscar.installed ? '업데이트 / 도구 설치' : '설치하기'}
          </button>
        </div>
        {setupJob && <JobLog jobId={setupJob} compact />}
      </section>

      <section className="card">
        <h2>필요한 프로그램</h2>
        {st ? (
          <div className="tools">
            {tool('Node', st.node, true)}
            {tool('ffmpeg', st.ffmpeg, !!st.ffmpeg && st.ffmpegOk, st.ffmpeg ? 'lemo-opuscar 렌더링에는 ffmpeg 7 이상이 필요해요.' : 'ffmpeg 7 이상을 설치하세요.')}
            {tool('ffprobe', st.ffprobe)}
            {tool('yt-dlp', st.ytdlp, !!st.ytdlp, '유튜브 분석에 필요해요: `brew install yt-dlp` 또는 `pipx install yt-dlp`')}
            {tool('git', st.git)}
            {tool('Python', st.python, !!st.python, 'Python 3.11 이상 (또는 uv)')}
          </div>
        ) : (
          <div className="muted">확인 중…</div>
        )}
        <div className="row gap wrap">
          <Field label="ffmpeg 경로">
            <input value={draft.ffmpegPath} onChange={(e) => setDraft({ ...draft, ffmpegPath: e.target.value })} />
          </Field>
          <Field label="ffprobe 경로">
            <input value={draft.ffprobePath} onChange={(e) => setDraft({ ...draft, ffprobePath: e.target.value })} />
          </Field>
          <Field label="yt-dlp 경로">
            <input value={draft.ytDlpPath} onChange={(e) => setDraft({ ...draft, ytDlpPath: e.target.value })} />
          </Field>
        </div>
      </section>

      <section className="card">
        <h2>내레이션 (TTS)</h2>
        <p className="muted small">
          클립을 만들 때 대본을 먼저 TTS로 읽고, 그 읽는 시간이 클립 길이가 돼요. Edge TTS는 무료이고 키가 필요 없지만 인터넷을 써요. 인터넷이 안 되면 macOS 내장 음성(say)으로 바꿔 읽어요. ElevenLabs는 API 키를 넣으면 쓸 수 있고, 실패하면 같은 순서로 대신 읽어요.
        </p>
        {st?.tts && (
          <div className="row gap wrap">
            {tool('edge-tts', st.tts.edge, !!st.tts.edge, '설정 → lemo-opuscar에서 "음성(TTS) 도구 포함"으로 설치하거나 `pipx install edge-tts`')}
            {tool('macOS say', st.tts.say ? '사용 가능' : null, st.tts.say, 'Mac에서만 쓸 수 있어요')}
            {tool('ElevenLabs', st.tts.elevenlabs ? 'API 키 있음' : '키 없음 (선택 사항)', st.tts.elevenlabs || t.engine !== 'elevenlabs', 'API 키를 넣고 저장하세요')}
          </div>
        )}
        <div className="row gap wrap">
          <Field label="엔진">
            <select value={t.engine} onChange={(e) => setTts({ engine: e.target.value as TtsSettings['engine'] })}>
              <option value="auto">Edge TTS (안 되면 macOS say)</option>
              <option value="edge">Edge TTS만</option>
              <option value="say">macOS say만 (오프라인)</option>
              <option value="elevenlabs">ElevenLabs (API 키)</option>
            </select>
          </Field>
          <Field label="Edge 목소리">
            <select value={EDGE_KO_VOICES.some((v) => v.id === t.edgeVoice) ? t.edgeVoice : '__custom__'} onChange={(e) => e.target.value !== '__custom__' && setTts({ edgeVoice: e.target.value })}>
              {EDGE_KO_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
              <option value="__custom__">직접 입력…</option>
            </select>
            {!EDGE_KO_VOICES.some((v) => v.id === t.edgeVoice) && <input value={t.edgeVoice} placeholder="예: en-US-AriaNeural" onChange={(e) => setTts({ edgeVoice: e.target.value })} />}
          </Field>
          <Field label="say 목소리" hint="macOS 설정 → 손쉬운 사용 → 읽어주기에서 고음질 음성을 받을 수 있어요">
            {voices.data?.say.length ? (
              <select value={t.sayVoice} onChange={(e) => setTts({ sayVoice: e.target.value })}>
                {!voices.data.say.some((v) => v.id === t.sayVoice) && <option value={t.sayVoice}>{t.sayVoice}</option>}
                {voices.data.say
                  .slice()
                  .sort((a, b) => Number(b.lang.startsWith('ko')) - Number(a.lang.startsWith('ko')))
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label} ({v.lang})
                    </option>
                  ))}
              </select>
            ) : (
              <input value={t.sayVoice} onChange={(e) => setTts({ sayVoice: e.target.value })} />
            )}
          </Field>
          <Field label="edge-tts 명령" hint="비우면 자동으로 찾아요">
            <input value={t.edgeCommand} placeholder="자동" onChange={(e) => setTts({ edgeCommand: e.target.value })} />
          </Field>
        </div>
        <div className="row gap wrap">
          <Field label="ElevenLabs API 키" hint="이 컴퓨터의 data/db/settings.json에만 저장돼요">
            <input type="password" value={t.elevenlabsApiKey} placeholder="xi-…" autoComplete="off" onChange={(e) => setTts({ elevenlabsApiKey: e.target.value })} />
          </Field>
          <Field label="ElevenLabs 목소리" hint={voices.data?.elevenlabsError ?? (t.elevenlabsApiKey ? undefined : '키를 저장하면 목록이 나와요')}>
            {voices.data?.elevenlabs.length ? (
              <select value={t.elevenlabsVoiceId} onChange={(e) => setTts({ elevenlabsVoiceId: e.target.value })}>
                <option value="">고르세요</option>
                {voices.data.elevenlabs.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            ) : (
              <input value={t.elevenlabsVoiceId} placeholder="voice id" onChange={(e) => setTts({ elevenlabsVoiceId: e.target.value })} />
            )}
          </Field>
          <Field label="ElevenLabs 모델">
            <input value={t.elevenlabsModel} onChange={(e) => setTts({ elevenlabsModel: e.target.value })} />
          </Field>
        </div>
        <div className="row gap wrap">
          <Field label="말 빠르기" hint="1 = 보통 (0.5~2)">
            <input type="number" step={0.05} min={0.5} max={2} value={t.rate} onChange={(e) => setTts({ rate: Number(e.target.value) })} />
          </Field>
          <Field label="문장 사이 쉼 (초)">
            <input type="number" step={0.05} min={0} max={5} value={t.gap} onChange={(e) => setTts({ gap: Number(e.target.value) })} />
          </Field>
          <Field label="장면 사이 쉼 (초)" hint="대본의 [장면 N] 앞">
            <input type="number" step={0.05} min={0} max={5} value={t.sceneGap} onChange={(e) => setTts({ sceneGap: Number(e.target.value) })} />
          </Field>
        </div>
      </section>

      <section className="card">
        <h2>분석과 작업</h2>
        <div className="row gap wrap">
          <Field label="AI가 쓰는 언어" hint="기법 이름·설명, 클립 기본 언어">
            <input value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value })} />
          </Field>
          <Field label="영상당 최대 장면 수">
            <input type="number" min={1} max={200} value={draft.maxScenes} onChange={(e) => setDraft({ ...draft, maxScenes: Number(e.target.value) })} />
          </Field>
          <Field label="장면 전환 감도" hint="낮을수록 장면을 더 잘게 나눠요 (0.1~0.6)">
            <input type="number" step={0.05} min={0.05} max={0.9} value={draft.sceneThreshold} onChange={(e) => setDraft({ ...draft, sceneThreshold: Number(e.target.value) })} />
          </Field>
          <Field label="동시에 돌릴 작업 수">
            <input type="number" min={1} max={8} value={draft.maxConcurrentJobs} onChange={(e) => setDraft({ ...draft, maxConcurrentJobs: Number(e.target.value) })} />
          </Field>
        </div>
      </section>
    </div>
  );
}
