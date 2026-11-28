import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// Tests never touch the real data folder.
if (!process.env.MOTIONARY_DATA) process.env.MOTIONARY_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'motionary-test-data-'));
