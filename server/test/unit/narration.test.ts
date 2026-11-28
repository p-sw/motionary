import test from 'node:test';
import assert from 'node:assert/strict';
import { cueTime, layoutLines, splitScript, splitSentences, LEAD_IN, TAIL } from '../../../shared/narration.ts';
import { voiceChain } from '../../src/media/tts.ts';
import { DEFAULT_TTS } from '../../src/config.ts';

test('a script is cut into spoken sentences; scene markers and notes are not read', () => {
  const lines = splitScript('# 제목\n[장면 1] 안녕하세요. 오늘은 커피 이야기예요!\n(화면: 농장 전경)\n\n[Scene 2] 해발 1,600미터 언덕 [자막 강조]입니다\n그리고 끝.');
  assert.deepEqual(
    lines.map((l) => [l.text, l.sceneStart]),
    [
      ['안녕하세요.', true],
      ['오늘은 커피 이야기예요!', false],
      ['해발 1,600미터 언덕 입니다', true],
      ['그리고 끝.', false],
    ],
  );
  assert.deepEqual(splitScript('  \n[장면 3]\n'), []);
});

test('very short pieces stay with their neighbour', () => {
  assert.deepEqual(splitSentences('1. 첫째, 물을 끓여요. 네.'), ['1. 첫째, 물을 끓여요. 네.']);
  assert.deepEqual(splitSentences('아.'), ['아.']);
  assert.deepEqual(splitSentences('마침표 없는 문장'), ['마침표 없는 문장']);
});

test('lines are laid out with pauses and the length is their end plus a tail', () => {
  const r = layoutLines(
    [
      { text: 'a', sceneStart: true },
      { text: 'b', sceneStart: false },
      { text: 'c', sceneStart: true },
    ],
    [1, 2, 0.5],
    0.3,
    0.8,
  );
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  assert.deepEqual(
    r.lines.map((l) => [l.start, l.end]),
    [
      [LEAD_IN, LEAD_IN + 1],
      [LEAD_IN + 1.3, LEAD_IN + 3.3],
      [LEAD_IN + 4.1, LEAD_IN + 4.6],
    ].map((p) => p.map(r3)),
  );
  assert.equal(r.duration, Math.round((LEAD_IN + 4.6 + TAIL) * 1000) / 1000);
  assert.equal(layoutLines([], [], 0.3, 0.8).duration, 0);
});

test('a sound effect follows its line', () => {
  const lines = [
    { index: 0, text: 'a', start: 0.4, end: 1 },
    { index: 1, text: 'b', start: 2, end: 3 },
  ];
  assert.equal(cueTime({ id: 's', sound: 'builtin:pop', line: 1, offset: 0.25, volume: 1 }, lines), 2.25);
  assert.equal(cueTime({ id: 's', sound: 'builtin:pop', line: 0, offset: -1, volume: 1 }, lines), 0);
  assert.equal(cueTime({ id: 's', sound: 'builtin:pop', line: null, offset: 1.5, volume: 1 }, lines), 1.5);
  assert.equal(cueTime({ id: 's', sound: 'builtin:pop', line: 5, offset: 0, volume: 1 }, lines), null);
});

test('engine order: Edge first, ElevenLabs falls back, a clip voice goes first', () => {
  const fakeEnv = process.env.MOTIONARY_TTS_FAKE;
  delete process.env.MOTIONARY_TTS_FAKE;
  try {
    const mac = process.platform === 'darwin';
    assert.deepEqual(voiceChain({ ...DEFAULT_TTS }).map((v) => v.engine), mac ? ['edge', 'say'] : ['edge']);
    assert.deepEqual(voiceChain({ ...DEFAULT_TTS, engine: 'say' }).map((v) => v.engine), ['say']);
    assert.deepEqual(voiceChain({ ...DEFAULT_TTS, engine: 'elevenlabs', elevenlabsVoiceId: 'v1' }).map((v) => v.engine), mac ? ['elevenlabs', 'edge', 'say'] : ['elevenlabs', 'edge']);
    const c = voiceChain({ ...DEFAULT_TTS }, 'edge:ko-KR-InJoonNeural');
    assert.deepEqual(c[0], { engine: 'edge', voice: 'ko-KR-InJoonNeural' });
    assert.equal(c.filter((v) => v.engine === 'edge').length, 1);
  } finally {
    if (fakeEnv != null) process.env.MOTIONARY_TTS_FAKE = fakeEnv;
  }
});
