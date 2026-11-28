import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { HOST, PORT, REPO_ROOT, DATA_DIR } from './config.ts';
import { apiRouter } from './api.ts';
import { recoverJobs } from './jobs.ts';
import { flushAll, db } from './store.ts';
import { closeAllSessions } from './acp/agents.ts';
import { libPath } from './opuscar.ts';
import { projectDir } from './pipelines/clip.ts';

recoverJobs();
for (const c of db.clips.all()) if (c.status === 'queued' || c.status === 'working') db.clips.update(c.id, (v) => (v.status = v.versions.length ? 'ready' : 'error'));
for (const s of db.sequences.all()) if (s.status === 'queued' || s.status === 'working') db.sequences.update(s.id, (v) => (v.status = v.versions.length ? 'ready' : 'error'));
for (const s of db.sources.all()) if (!['done', 'error'].includes(s.status)) db.sources.update(s.id, (v) => ((v.status = 'error'), (v.error = '서버가 다시 시작되어 중단되었습니다')));

const app = express();
app.disable('x-powered-by');

// Local-only app: refuse requests that arrive under another host name (DNS rebinding).
app.use((req, res, next) => {
  const host = (req.headers.host || '').split(':')[0];
  if (['localhost', '127.0.0.1', '[::1]', '::1'].includes(host) || process.env.MOTIONARY_ALLOW_ANY_HOST) return next();
  res.status(403).send('Motionary is a local app');
});

app.use('/api', apiRouter());

// Live preview of a clip's render(t) page, with the lemo-opuscar library at the
// absolute paths its pages expect (/core/..., /node_modules/three/...).
app.use('/@clip/:id', (req, res, next) => {
  const dir = projectDir(String(req.params.id));
  if (!fs.existsSync(dir)) return res.sendStatus(404);
  express.static(dir, { dotfiles: 'deny' })(req, res, next);
});
app.use('/core', (req, res, next) => express.static(path.join(libPath(), 'core'))(req, res, next));
app.use('/node_modules/three', (req, res, next) => express.static(path.join(libPath(), 'node_modules/three'))(req, res, next));

const webDist = path.join(REPO_ROOT, 'web', 'dist');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send('웹 화면이 아직 빌드되지 않았습니다. `npm run dev`로 개발 서버를 쓰거나 `npm run build` 후 다시 시작하세요.'));
}

const server = app.listen(PORT, HOST, () => {
  console.log(`Motionary: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (data: ${DATA_DIR})`);
});
server.requestTimeout = 0;

function shutdown() {
  flushAll();
  closeAllSessions();
  server.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
