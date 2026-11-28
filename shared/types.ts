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
  createdAt: string;
  updatedAt: string;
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
  /** Target length in seconds; 0 = let the agent decide from the script. */
  targetDuration: number;
  voice: boolean;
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

export type WorkStatus = 'draft' | 'queued' | 'working' | 'ready' | 'error';

export interface Clip {
  id: string;
  title: string;
  script: string;
  photos: ClipPhoto[];
  techniqueIds: string[];
  baseStyle?: string | null;
  settings: ClipSettings;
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
  | 'sequence.render'
  | 'sequence.revise'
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
