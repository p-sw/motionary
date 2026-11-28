import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import type { ServerEvent } from '../../shared/types.ts';

const bus = new EventEmitter();
bus.setMaxListeners(0);

export function emit(ev: ServerEvent) {
  bus.emit('event', ev);
}

export function onEvent(fn: (ev: ServerEvent) => void) {
  bus.on('event', fn);
  return () => bus.off('event', fn);
}

/** Server-sent events stream, optionally filtered. */
export function sseStream(res: Response, filter?: (ev: ServerEvent) => boolean, initial?: ServerEvent[]) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': hi\n\n');
  const send = (ev: ServerEvent) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  for (const ev of initial ?? []) send(ev);
  const off = onEvent((ev) => {
    if (!filter || filter(ev)) send(ev);
  });
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  res.on('close', () => {
    off();
    clearInterval(ping);
  });
}
