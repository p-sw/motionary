// Types shared by the server and the web app.

export type AgentId = string; // "claude" | "codex" | "antigravity" | custom

export interface AgentProvider {
  id: AgentId;
  label: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Session mode ids to try, in order, right after a session starts (e.g. bypassPermissions). */
  preferredModes?: string[];
  /** Model id to switch each session to. Empty or missing: the CLI's own default model. */
  model?: string;
  enabled: boolean;
}

export interface AgentModel {
  id: string;
  name: string;
  description?: string;
}

/** Models an agent listed the last time Motionary opened a session with it. */
export interface AgentModelList {
  models: AgentModel[];
  /** The model a fresh session starts with (the CLI default). */
  current?: string;
  fetchedAt: string;
}

export interface Settings {
  defaultAgent: AgentId;
  agents: AgentProvider[];
  /** Folder of the lemo-opuscar library (DIRECTOR.md, TECHNIQUE.md, core/, styles/). */
  opuscarPath: string;
  ytDlpPath: string;
  ffmpegPath: string;
  ffprobePath: string;
  /** Language the AI writes technique names and notes in. */
  language: string;
  maxConcurrentJobs: number;
  /** Max scenes kept per analyzed video. */
  maxScenes: number;
  /** ffmpeg scene-change threshold (0..1). */
  sceneThreshold: number;
  tts: TtsSettings;
}

/**
 * auto: Edge TTS, and macOS `say` when Edge can't be reached.
 * elevenlabs: ElevenLabs with the API key below (falls back like auto if it fails).
 */
export type TtsEngine = 'auto' | 'edge' | 'say' | 'elevenlabs';

export interface TtsSettings {
  engine: TtsEngine;
  /** Edge neural voice, e.g. ko-KR-SunHiNeural. */
  edgeVoice: string;
  /** edge-tts command; empty = find it ($LIB/.venv, PATH, python3 -m edge_tts). */
  edgeCommand: string;
  /** macOS voice name for `say`, e.g. Yuna. */
  sayVoice: string;
  /** ElevenLabs API key. GET /settings only returns a masked copy. */
  elevenlabsApiKey: string;
  elevenlabsVoiceId: string;
  elevenlabsModel: string;
  /** Speaking speed, 1 = normal. */
  rate: number;
  /** Pause between sentences, seconds. */
  gap: number;
  /** Pause where a [장면] marker starts a new scene, seconds. */
  sceneGap: number;
}

export interface NarrationLine {
  index: number;
  text: string;
  /** Seconds in the clip. */
  start: number;
  end: number;
  /** True for the first line after a scene marker. */
  sceneStart?: boolean;
}

/** The recorded narration of a clip's script. Its length is the clip's length. */
export interface Narration {
  /** Hash of the inputs (lines, engine, voice, speed, pauses); a different key means it is out of date. */
  key: string;
  /** Engine and voice that actually read it (after any fallback). */
  engine: string;
  voice: string;
  duration: number;
  lines: NarrationLine[];
  createdAt: string;
}

/** A built-in sound effect (`builtin:<id>`) or a file the user added to the clip (`file:<name>`). */
export interface SfxCue {
  id: string;
  sound: string;
  /** Narration line the cue is tied to; null = `offset` is a time from the clip start. */
  line: number | null;
  /** Seconds after the line starts (or from the clip start). Can be negative. */
  offset: number;
  /** 0..2, 1 = as recorded. */
  volume: number;
}

export interface SfxFile {
  file: string;
  name: string;
}

export const TECHNIQUE_CATEGORIES = [
  'transition',
  'typography',
  'camera',
  'motion',
  'composition',
  'color',
  'effect',
  'pacing',
  'audio',
  'other',
] as const;
export type TechniqueCategory = (typeof TECHNIQUE_CATEGORIES)[number];

export interface TechniqueSource {
  sourceId: string;
  url?: string;
  title?: string;
  sceneIndex: number;
  start: number;
  end: number;
}

export interface Technique {
  id: string;
  name: string;
  category: TechniqueCategory;
  summary: string;
  tags: string[];
  /** The skill itself: Markdown an agent follows to reproduce this technique in code. */
  skill: string;
  /** Closest lemo-opuscar style slug, if any. */
  opuscarStyle?: string | null;
  source?: TechniqueSource | null;
  hasThumb: boolean;
  hasPreview: boolean;
  /**
   * Made by a time-range analysis: 'common' holds what the whole range shares
   * (fonts, background, colour), 'segment' the effect of one fixed slice.
   */
  role?: 'common' | 'segment';
  /** The user rewrote the summary; it outranks the skill text when they differ. */
  summaryEdited?: boolean;
  /** A short sample render of this technique ("적용결과 미리보기"). */
  demo?: TechniqueDemo | null;
  createdAt: string;
  updatedAt: string;
}

export interface TechniqueDemo {
  status: 'queued' | 'working' | 'ready' | 'error';
  jobId?: string;
  error?: string;
  /** The summary the sample was made from, so the UI can tell when it is stale. */
  summary?: string;
  updatedAt: string;
}

/** Analyse only part of a video, cut into fixed slices instead of detected scenes. */
export interface SourceRange {
  /** Seconds into the original video. */
  start: number;
  /** Seconds. */
  duration: number;
  /** Slice length in seconds (e.g. 2). */
  interval: number;
}

export interface SourceScene {
  index: number;
  start: number;
  end: number;
  transcript: string;
  description?: string;
}

export interface VideoSource {
  id: string;
  url?: string;
  title: string;
  duration: number;
  status: 'queued' | 'downloading' | 'detecting' | 'analyzing' | 'done' | 'error';
  error?: string;
  agent: AgentId;
  scenes: SourceScene[];
  summary?: string;
  techniqueIds: string[];
  /** Set when only a time range was analysed; scenes are then fixed slices of it. */
  range?: SourceRange;
  /** The range's shared-style technique (role 'common'). */
  commonTechniqueId?: string;
  jobId?: string;
  createdAt: string;
}

export interface TimeNote {
  id: string;
  /** Seconds, in the time base of the video the note was written on. */
  start: number;
  end?: number | null;
  text: string;
  /** For sequence notes: fix the merge itself (order, trims, transitions) rather than a clip. */
  scope?: 'clip' | 'sequence';
  /** The timeline part the note was made on (its label), when one was selected. */
  label?: string;
  /** "추출변경": Library techniques to rebuild this part with instead of what it uses now. */
  techniqueIds?: string[];
}

export interface TimelineSegment {
  start: number;
  end: number;
  label: string;
  techniques?: string[];
}

export interface ClipVersion {
  n: number;
  file: string;
  duration: number;
  createdAt: string;
  jobId?: string;
  /** Notes that produced this version (empty for the first). */
  notes: TimeNote[];
  segments: TimelineSegment[];
}

export interface ClipSettings {
  aspect: '16:9' | '9:16' | '1:1' | '4:5';
  fps: number;
  /** Mix the narration into the clip. Off: it still sets the length and subtitle timing. */
  voice: boolean;
  /** Voice for this clip (engine-specific id); empty = the one in Settings. */
  narrator?: string;
  subtitles: boolean;
  music: boolean;
  language: string;
  /** Extra direction from the user. */
  direction: string;
}

export interface ClipPhoto {
  file: string;
  name: string;
}

/**
 * One row of the Create page: a part of the clip with its own photos, script and
 * techniques. The rows play in order; each starts a new scene in the narration.
 */
export interface ClipSegment {
  id: string;
  /** Files from clip.photos shown in this part. */
  photos: string[];
  script: string;
  /** Library techniques (extractions) used in this part, in order. */
  techniqueIds: string[];
}

export type WorkStatus = 'draft' | 'queued' | 'working' | 'ready' | 'error';

export interface Clip {
  id: string;
  title: string;
  /** The whole narration script. With segments, it is built from them ([장면 N] per row). */
  script: string;
  photos: ClipPhoto[];
  /** All techniques used. With segments, the union of theirs in row order. */
  techniqueIds: string[];
  /** The rows of the Create page. Missing on clips made before rows existed. */
  segments?: ClipSegment[];
  baseStyle?: string | null;
  settings: ClipSettings;
  narration?: Narration | null;
  sfx?: SfxCue[];
  sfxFiles?: SfxFile[];
  agent: AgentId;
  status: WorkStatus;
  error?: string;
  versions: ClipVersion[];
  /** Notes written on the latest version, not yet sent. */
  draftNotes: TimeNote[];
  jobId?: string;
  agentSessionId?: string;
  createdAt: string;
  updatedAt: string;
}

export type TransitionType = 'cut' | 'fade' | 'crossfade';
export interface Transition {
  type: TransitionType;
  duration: number;
}

export interface SequenceItem {
  id: string;
  clipId: string;
  /** Pinned clip version; null = always the latest. */
  version: number | null;
  trimStart: number;
  /** Seconds from the clip start where it ends; null = the clip's end. */
  trimEnd: number | null;
}

export interface LayoutEntry {
  itemId: string;
  clipId: string;
  version: number;
  /** Where the item sits in the merged video. */
  start: number;
  end: number;
  /** The part of the clip used. */
  trimStart: number;
  trimEnd: number;
}

export interface SequenceVersion {
  n: number;
  file: string;
  duration: number;
  createdAt: string;
  layout: LayoutEntry[];
  notes: TimeNote[];
  jobId?: string;
}

export interface SequenceOutput {
  width: number;
  height: number;
  fps: number;
}

export interface Sequence {
  id: string;
  title: string;
  items: SequenceItem[];
  /** transitions[i] sits between items[i] and items[i+1]. */
  transitions: Transition[];
  output: SequenceOutput;
  agent: AgentId;
  status: WorkStatus;
  error?: string;
  versions: SequenceVersion[];
  draftNotes: TimeNote[];
  jobId?: string;
  createdAt: string;
  updatedAt: string;
}

export type JobType =
  | 'analyze'
  | 'clip.generate'
  | 'clip.revise'
  | 'clip.remix'
  | 'sequence.render'
  | 'sequence.revise'
  | 'technique.demo'
  | 'opuscar.setup'
  | 'agent.test';

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

/** Where a job is: which of its steps it is on, and how far into that step. */
export interface JobProgress {
  /** Step labels, in order. */
  steps: string[];
  /** Index into steps of the step running now. */
  step: number;
  /** Items done in this step, out of total (e.g. scenes). */
  current?: number;
  total?: number;
  /** 0..100 within this step, when the step reports a percentage. */
  percent?: number;
  /** A short live line, e.g. download speed or the scene being looked at. */
  detail?: string;
}

export interface Job {
  id: string;
  type: JobType;
  title: string;
  refId?: string;
  status: JobStatus;
  stage?: string;
  progress?: JobProgress;
  error?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export type LogKind = 'info' | 'stage' | 'message' | 'thought' | 'tool' | 'plan' | 'stderr' | 'error' | 'cmd';

export interface LogEntry {
  t: number;
  kind: LogKind;
  text: string;
  /** Tool-call id, so updates replace the same line. */
  key?: string;
}

export type ServerEvent =
  | { type: 'job'; job: Job }
  | { type: 'log'; jobId: string; entry: LogEntry }
  | { type: 'changed'; collection: 'techniques' | 'sources' | 'clips' | 'sequences' | 'settings'; id?: string };
