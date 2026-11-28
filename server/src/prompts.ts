// Prompts and project instructions handed to the CLI agents.

import { TECHNIQUE_CATEGORIES, type Clip, type Sequence, type Technique, type TimeNote, type LayoutEntry } from '../../shared/types.ts';
import { fmtTime } from '../../shared/timeline.ts';
import { cueTime, sfxLabel } from '../../shared/narration.ts';
import { segmentTimes } from '../../shared/segments.ts';

export const TECHNIQUES_SCHEMA = `{
  "summary": "one paragraph: what the video is and how it is edited overall",
  "scenes": [
    {
      "index": 0,
      "description": "what is on screen in this scene",
      "techniques": [
        {
          "name": "short, specific name (e.g. 'Kinetic word-stack title')",
          "category": "${TECHNIQUE_CATEGORIES.join(' | ')}",
          "summary": "one or two sentences: what it does and why it works",
          "tags": ["3-6 short tags"],
          "opuscarStyle": "closest lemo-opuscar style slug, or null",
          "skill": "Markdown skill document (see below)"
        }
      ]
    }
  ]
}`;

export const SKILL_TEMPLATE = `# <technique name>

> One sentence: the effect on the viewer.

## When to use it
## What it looks like
(composition, framing, colour, type, materials; concrete values: hex colours, sizes as % of frame, font kind)
## Motion and timing
(durations in seconds, easing, beat sync, order in which elements arrive)
## Camera and transitions
## Sound
(what the audio does at this moment, if anything)
## Build it in code
(how to reproduce it as a deterministic render(t) web page drawn on canvas/WebGL, the way lemo-opuscar films are made:
layers, the function of t for each element, parameters with defaults, pseudo-code)
## Parameters
(a short table of knobs: name, default, range)
## Pitfalls`;

export function analysisPrompt(o: { language: string; title: string; url?: string; description?: string; sceneCount: number; lib: string | null }) {
  return `You are a film editor and motion designer. Analyse a video and turn the editing and motion-design techniques it uses into reusable "skills" that a coding agent can later follow to rebuild the technique in code.

Working folder: the current directory.
- \`scenes.json\`: the scenes found by cut detection (index, start, end in seconds, the transcript spoken in it, and the file of a strip image).
- \`frames/scene_XX.jpg\`: for each scene, three frames side by side (at 15 %, 50 % and 85 % of the scene), so you can see how it moves. Open every one of them${'' /* images are also attached when the agent accepts them */}.
${o.lib ? `- The lemo-opuscar film library is at \`${o.lib}\` (read \`${o.lib}/TECHNIQUE.md\` to see how films are built in code there, and \`${o.lib}/styles/README.md\` for the style slugs).` : ''}

Video: "${o.title}"${o.url ? ` (${o.url})` : ''}, ${o.sceneCount} scenes.
${o.description ? `Description from the uploader:\n${o.description.slice(0, 1200)}\n` : ''}
What to do:
1. Look at every scene strip and read the transcript. Work out what each scene does visually: transitions in and out, typography and captions, camera moves, compositing, colour treatment, motion graphics, pacing and rhythm, how image and sound line up.
2. For each scene, write 0–4 techniques that are distinctive and reusable. Skip generic things ("a person talks to camera") unless the framing or edit is itself the technique. If the same technique repeats in several scenes, describe it once, at the scene where it is clearest.
   Go through the scenes in order. Each time you finish a scene, append its index on a new line to \`progress.txt\` in the current directory (e.g. \`echo 3 >> progress.txt\`), so the user can see how far you are.
3. Each technique's \`skill\` is a self-contained Markdown document an agent can follow without seeing this video. Use this outline:

${SKILL_TEMPLATE}

4. Write the result to \`techniques.json\` in the current directory, exactly in this shape (valid JSON, no comments):

${TECHNIQUES_SCHEMA}

Write names, summaries, tags and skill documents in ${o.language}. Keep the JSON keys and category values in English.
Do not ask questions; nobody is there to answer. When you are done, reply with one line: how many techniques you wrote.`;
}

const TECHNIQUE_FIELDS = `{
        "name": "short, specific name",
        "category": "${TECHNIQUE_CATEGORIES.join(' | ')}",
        "summary": "one or two sentences in plain words, e.g. 'the screen slides from right to left, fast then slow'",
        "tags": ["3-6 short tags"],
        "opuscarStyle": "closest lemo-opuscar style slug, or null",
        "skill": "Markdown skill document (see below)"
      }`;

export const RANGE_SCHEMA = `{
  "summary": "one paragraph: what happens in this part of the video and how it is edited",
  "common": ${TECHNIQUE_FIELDS.replace(/\n {6}/g, '\n  ')},
  "segments": [
    {
      "index": 0,
      "description": "what is on screen in this slice",
      "technique": ${TECHNIQUE_FIELDS}
    }
  ]
}`;

/** Analysis of a fixed time range cut into equal slices (not detected scenes). */
export function rangeAnalysisPrompt(o: {
  language: string;
  title: string;
  url?: string;
  description?: string;
  start: number;
  end: number;
  interval: number;
  sliceCount: number;
  lib: string | null;
}) {
  return `You are a film editor and motion designer. The user picked one part of a video, ${fmtTime(o.start, false)}–${fmtTime(o.end, false)}, and wants to know exactly which effect is applied in every ${o.interval}-second slice of it, so they can reuse each one. Turn what you see into reusable "skills" a coding agent can later follow to rebuild the effect in code.

Working folder: the current directory.
- \`scenes.json\`: the ${o.sliceCount} slices (index, start, end in seconds of the original video, the transcript spoken in it, and the file of a strip image). They are fixed ${o.interval}-second cuts, not detected scenes, so one slice can hold the end of one shot and the start of the next.
- \`frames/scene_XX.jpg\`: for each slice, three frames side by side (at 15 %, 50 % and 85 % of the slice), so you can see how it moves. Open every one of them.
- \`previews/scene_XX.mp4\`: each slice as a short silent video, if you can read video.
${o.lib ? `- The lemo-opuscar film library is at \`${o.lib}\` (read \`${o.lib}/TECHNIQUE.md\` to see how films are built in code there, and \`${o.lib}/styles/README.md\` for the style slugs).` : ''}

Video: "${o.title}"${o.url ? ` (${o.url})` : ''}.
${o.description ? `Description from the uploader:\n${o.description.slice(0, 1200)}\n` : ''}
What to do:
1. First work out what the whole range has in common: fonts and type treatment, background, colour palette and grade, framing, recurring graphic elements, overall pacing. That is the \`common\` technique. Its skill describes that shared look so it can be set up once.
2. Then go through the slices in order. For each slice write exactly one \`technique\`: the effect applied in that slice on top of the common look (transition and its direction, speed curve such as "fast then slow", camera move, text animation, compositing, colour change, sound hit). Be concrete: direction, duration in seconds, easing, what moves. Do not repeat the common look there. If a slice only continues the previous slice's effect, still write it, name it as the continuation, and describe how it ends.
   Each time you finish a slice, append its index on a new line to \`progress.txt\` in the current directory (e.g. \`echo 3 >> progress.txt\`), so the user can see how far you are.
3. Each \`skill\` is a self-contained Markdown document an agent can follow without seeing this video. Use this outline:

${SKILL_TEMPLATE}

4. Write the result to \`techniques.json\` in the current directory, exactly in this shape (valid JSON, no comments), with one entry in \`segments\` for every slice index from 0 to ${o.sliceCount - 1}:

${RANGE_SCHEMA}

Write names, summaries, descriptions, tags and skill documents in ${o.language}. Keep the JSON keys and category values in English.
Do not ask questions; nobody is there to answer. When you are done, reply with one line: how many slices you described.`;
}

/** Brief for a short sample render that shows one technique applied ("적용결과 미리보기"). */
export function demoPrompt(o: { lib: string; size: string; seconds: number; files: string[] }) {
  return `Make a short sample video that shows a technique applied, so the user can check that the description matches what they want.

The lemo-opuscar film library is at \`${o.lib}\` (call it \`$LIB\`). Read \`$LIB/TECHNIQUE.md\` and \`$LIB/core/README.md\` for how a film is built: a page with \`window.DUR\`, a deterministic \`window.render(t)\` and \`window.READY\`, rendered frame by frame. Run tools from \`$LIB\` with this folder's absolute path. If \`$LIB/node_modules\` is missing, run \`sh "$LIB/plugin/skills/lemo-opuscar/scripts/setup.sh" deps\` first.

Techniques to apply (in this folder):
${o.files.map((f) => `- \`${f}\``).join('\n')}
The first file is the effect to show. Any other file is the shared look (fonts, background, colour) to set up around it. Where a file starts with "The user's description", that description wins over the rest of the file.

Make it ${o.seconds} seconds long at ${o.size}, 24 fps, no voice, no music. Use simple placeholder content (shapes, sample words such as "Sample title") so the effect itself is what stands out, and show it at least once in full.
Deliver \`index.html\` and \`build.sh\` (put \`LIB=${o.lib}\` at the top), run \`sh build.sh\`, and make sure \`out/clip.mp4\` exists and plays to the end (\`ffprobe\`). Do not ask questions. Finish with one short line saying what you made.`;
}

function techniqueFileName(t: Technique, i: number) {
  const slug = t.name
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `techniques/${String(i + 1).padStart(2, '0')}-${slug || t.id}.md`;
}

export function techniqueFiles(techs: Technique[]) {
  return techs.map((t, i) => ({ path: techniqueFileName(t, i), tech: t }));
}

export function techniqueDoc(t: Technique, refImage?: string) {
  const ref = refImage ? `\nReference still from the source video: \`${refImage}\`.` : '';
  const src = t.source ? `\n\n---\nSource: ${t.source.title ?? ''} ${t.source.url ?? ''} (${fmtTime(t.source.start)}–${fmtTime(t.source.end)})${ref}` : ref;
  const edited = t.summaryEdited && t.summary.trim() ? `The user's description of this technique (follow it where the document below says otherwise): ${t.summary.trim()}\n\n` : '';
  return `${edited}${t.skill.trim()}${src}\n`;
}

const ASPECT: Record<string, string> = { '16:9': '1920x1080', '9:16': '1080x1920', '1:1': '1080x1080', '4:5': '1080x1350' };
export const sizeFor = (aspect: string) => ASPECT[aspect] ?? '1920x1080';

export function clipBrief(c: Clip, techs: Technique[], styleOk: boolean) {
  const s = c.settings;
  const files = techniqueFiles(techs);
  return `# Brief: ${c.title}

${c.segments?.length ? segmentsSection(c, files) : `## Script
${c.script.trim() || '(no script: build the clip from the photos and techniques)'}

## Photos (assets/)
${c.photos.length ? c.photos.map((p) => `- \`assets/${p.file}\` (${p.name})`).join('\n') : '- none'}
`}
## Techniques to use (techniques/)
${files.length ? files.map((f) => `- \`${f.path}\`: ${f.tech.name} (${f.tech.category}): ${f.tech.summary}`).join('\n') : '- none chosen: direct it yourself'}

## Base style
${c.baseStyle && styleOk ? `lemo-opuscar style \`${c.baseStyle}\`: follow \`$LIB/styles/${c.baseStyle}/STYLE.md\` for the look, and layer the techniques on top.` : 'none: the techniques set the look; keep it coherent.'}

## Format
- Size ${sizeFor(s.aspect)} at ${s.fps} fps
- Length: ${c.narration ? `exactly ${c.narration.duration.toFixed(2)} s (set by the recorded narration; window.DUR = ${c.narration.duration.toFixed(2)})` : 'what the script needs (usually 15–60 s)'}
- Subtitles: ${s.subtitles ? 'yes, burned in' : 'no'} · Music: ${s.music ? 'yes, an original score, kept low under the voice (around -20 dB)' : 'no'}
- Language: ${s.language}
${narrationSection(c)}${s.direction.trim() ? `\n## Extra direction\n${s.direction.trim()}\n` : ''}`;
}

/**
 * The clip as the user laid it out on the Create page: numbered parts, each with its
 * own photos, script and techniques, played in order.
 */
function segmentsSection(c: Clip, files: { path: string; tech: Technique }[]) {
  const segs = c.segments ?? [];
  const times = c.narration ? segmentTimes(segs, c.narration.lines) : segs.map(() => null);
  const name = (f: string) => c.photos.find((p) => p.file === f)?.name ?? f;
  const parts = segs.map((g, i) => {
    const t = times[i];
    const techs = g.techniqueIds.map((id) => files.find((f) => f.tech.id === id)).filter((f) => !!f);
    return `### Part ${i + 1}${t ? ` (${t.start.toFixed(2)}–${t.end.toFixed(2)} s)` : ''}
- Script: ${g.script.trim() ? `\n\n${g.script.trim().replace(/^/gm, '  > ')}\n` : (c.narration ? '(no narration: a short visual beat squeezed in at the cut to or from its neighbours; the narration fixes the clip length)' : '(no narration: a short visual beat, about 1.5–3 s)')}
- Photos: ${g.photos.length ? g.photos.map((f) => `\`assets/${f}\` (${name(f)})`).join(', ') : 'none: make the picture from type and graphics'}
- Techniques: ${techs.length ? techs.map((f) => `\`${f.path}\` (${f.tech.name})`).join(', ') : 'none chosen: pick a look that fits the rest'}`;
  });
  const loose = c.photos.filter((p) => !segs.some((g) => g.photos.includes(p.file)));
  return `## Parts
The user laid the clip out in ${segs.length} part${segs.length === 1 ? '' : 's'}, played in this order. Each part is one scene: show its photos while its script is spoken, and build it with its techniques. In the narration, each part with script starts at a "[장면 N]" scene line.

${parts.join('\n\n')}
${loose.length ? `\nOther photos (not placed in a part; use them where they help): ${loose.map((p) => `\`assets/${p.file}\``).join(', ')}\n` : ''}`;
}

function narrationSection(c: Clip) {
  const n = c.narration;
  if (!n) return '';
  const cues = (c.sfx ?? [])
    .map((x) => ({ t: cueTime(x, n.lines), label: sfxLabel(x.sound, c.sfxFiles) }))
    .filter((x): x is { t: number; label: string } => x.t != null && x.t < n.duration)
    .sort((a, b) => a.t - b.t);
  return `
## Narration (already recorded by Motionary)
${c.settings.voice ? 'The script has been read aloud by TTS.' : 'The voice is turned off for this clip, but the reading still sets the pace and the subtitle timing.'} The clip is exactly ${n.duration.toFixed(2)} s long. Line timings (seconds):

${n.lines.map((l) => `- ${l.start.toFixed(2)}–${l.end.toFixed(2)}${l.sceneStart ? ' (new scene)' : ''}: ${l.text}`).join('\n')}
${cues.length ? `\nSound effects Motionary adds (sync the picture to them: a hit, a pop-in, a cut):\n\n${cues.map((x) => `- ${x.t.toFixed(2)} s: ${x.label}`).join('\n')}\n` : ''}
The same timings are in \`narration/narration.json\`${c.settings.voice ? '; \`narration/narration.wav\` is the voice, to listen to' : ''}.
Motionary lays the narration and the sound effects over \`out/clip.mp4\` itself after your build. So:
- Do not record a voice of your own (no TTS tools) and do not mix \`narration.wav\` or sound effects into \`out/clip.mp4\`. Its audio is music and ambience only (or silent).
- Time scenes, captions and subtitles to the lines above. Subtitles show each line from its start to its end.
`;
}

export function clipInstructions(c: Clip, lib: string) {
  const size = sizeFor(c.settings.aspect);
  return `# Motionary clip project

You are making one video clip, entirely in code, for the Motionary app. Nobody will answer questions while you work: make every decision yourself and keep going until the clip is rendered.

## The library
The lemo-opuscar film library is at \`${lib}\` (call it \`$LIB\`). Before you start, read:
- \`$LIB/DIRECTOR.md\` (how to direct: story, rhythm, camera, sound, self-checks)
- \`$LIB/TECHNIQUE.md\` (how to build: a page with render(t), frame-by-frame capture, voice, music, mix)
- \`$LIB/core/README.md\` (tool commands and flags)
- the base style's \`$LIB/styles/<slug>/STYLE.md\`, if BRIEF.md names one

Work as the library's "skill mode" describes: this folder is the project folder; run tools from \`$LIB\` with this folder's absolute path (\`cd "$LIB" && node core/render/still.mjs "<this folder>" 1.5 3\`); pages load library files by absolute URL (\`/core/lib.js\`, \`/node_modules/three/...\`); scripts use \`$LIB/...\`. If \`$LIB/node_modules\` or \`$LIB/.venv\` is missing, run \`sh "$LIB/plugin/skills/lemo-opuscar/scripts/setup.sh" deps\` first (add \`voice\` and/or \`music\` only when the clip needs them).
Skip the library's brief questions and storyboard stop: BRIEF.md is the brief. Write a short TREATMENT.md, then build.

## Inputs
- \`BRIEF.md\`: script, photos, chosen techniques, format.
- \`assets/\`: the user's photos. Use them as they are (cropped, framed, animated); don't redraw them.
- \`techniques/*.md\`: technique skills taken from real videos. Apply every one of them where it fits the script, and say in timeline.json where each is used.
- \`narration/narration.json\` (when the script has text): the narration Motionary recorded, with the time of every line and sound effect. It fixes the clip's length.

## Deliverables (all in this folder)
1. \`index.html\` with \`window.DUR\`, \`window.render(t)\` (deterministic), \`window.READY\`, and \`window.TEXTS\` if there is text: the library's page contract. Size ${size}.
2. \`build.sh\`: renders everything end to end (put \`LIB=${lib}\` at the top). The final, muxed video goes to \`out/clip.mp4\`.
3. \`timeline.json\`: \`{"duration": <s>, "segments": [{"start": 0, "end": 3.5, "label": "Hook: title slam", "techniques": ["<technique name>"]}]}\` covering the whole clip, so the editor can show the scenes.
4. Run \`sh build.sh\` and check \`out/clip.mp4\` exists and plays to the end (\`ffprobe\`). Look at a few stills before you finish.

## Revisions
Later turns bring revision notes with times in seconds on the current clip (also written to \`revisions/rNN/NOTES.md\`, with a still at each time). Change only what the notes ask for, keep everything else identical, update timeline.json if the timing moves, then re-run \`sh build.sh\` so \`out/clip.mp4\` is the new version. If the user changed the script, BRIEF.md and \`narration/narration.json\` hold the new narration timing and length: follow them.

Finish each turn with one short line saying what you made or changed.
`;
}

export function clipStartPrompt() {
  return `Read MOTIONARY.md and BRIEF.md in the current folder and follow them: make the clip and render it to out/clip.mp4, with timeline.json.`;
}

/** Technique files written for a revision's "추출변경" notes, by note id. */
export type NoteTechniques = Record<string, { path: string; name: string }[]>;

export function notesText(notes: TimeNote[], techs: NoteTechniques = {}) {
  return notes
    .map((n, i) => {
      const range = n.end != null && n.end > n.start;
      const head = `${i + 1}. [${fmtTime(n.start)}${range ? `–${fmtTime(n.end!)}` : ''}] (${n.start.toFixed(2)}s${range ? `–${n.end!.toFixed(2)}s` : ''})${n.label ? ` part "${n.label}":` : ''}`;
      const t = techs[n.id] ?? [];
      const change = t.length
        ? `\n   Change the technique of this part: rebuild it with ${t.map((x) => `\`${x.path}\` (${x.name})`).join(', ')} instead of what it uses now. Read the file${t.length > 1 ? 's' : ''} first. Keep the part's timing and the rest of the clip as they are.`
        : '';
      return `${head} ${n.text.trim() || (t.length ? '(no other changes)' : '')}${change}`;
    })
    .join('\n');
}

export function clipRevisionPrompt(round: number, notes: TimeNote[], dir: string, techs: NoteTechniques = {}) {
  return `If you don't already know this project, read MOTIONARY.md and BRIEF.md in the current folder first: it is an existing clip project (index.html, build.sh, timeline.json, TREATMENT.md, REVISIONS.md).

Revision round ${round}. The user watched the current out/clip.mp4 and wants these changes (times are seconds on the current clip):

${notesText(notes, techs)}

Stills at each time are in \`${dir}\`. Make exactly these changes, keep the rest the same, update timeline.json, and re-run build.sh so out/clip.mp4 is the new version.`;
}

export function sequenceInstructions(seq: Sequence, layout: LayoutEntry[], clipTitles: Record<string, string>) {
  return `# Motionary sequence

This folder holds the edit of one long video made by joining clips. You can change the edit itself by rewriting \`sequence.json\`; Motionary re-renders the video from it with ffmpeg when you finish.

\`sequence.json\` fields:
- \`items\`: the clips in order. Each: \`id\` (keep it), \`clipId\` (keep it), \`version\` (null = latest), \`trimStart\` (s), \`trimEnd\` (s from the clip start, or null for its end). You may reorder, trim, duplicate (give a new unique id) or remove items.
- \`transitions\`: one per gap between items (length = items − 1). Each: \`{"type": "cut" | "fade" | "crossfade", "duration": seconds}\`. "fade" dips through black; "crossfade" overlaps the two clips.

Current layout of the merged video:
${layout.map((e, i) => `${i + 1}. ${fmtTime(e.start)}–${fmtTime(e.end)} ${clipTitles[e.clipId] ?? e.clipId} (clip ${e.trimStart.toFixed(2)}–${e.trimEnd.toFixed(2)} s, item ${e.itemId})`).join('\n')}

Clip lengths are in \`clips.json\`. Stills of the moments the user pointed at are in \`revisions/\`.
Edit only sequence.json. Don't render anything yourself.`;
}

export function sequenceRevisionPrompt(round: number, notes: TimeNote[], dir: string) {
  return `Read SEQUENCE.md, sequence.json and clips.json in the current folder.

Revision round ${round} of the merged video. The user wants these changes to the edit (times are seconds on the merged video):

${notesText(notes)}

Stills are in \`${dir}\`. Change sequence.json to do exactly this, keep everything else, and reply with one line on what you changed.`;
}
