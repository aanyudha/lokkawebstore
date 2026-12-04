import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import {
  createEventMedia,
  EVENT_IMAGE_MAX_UPLOAD,
  EVENT_VIDEO_MAX_DURATION_SECONDS,
  EVENT_VIDEO_MAX_UPLOAD,
} from '../src/modules/storefront/event-media.js';

const run = promisify(execFile);

async function fixture(filter: string, audioOnly = false) {
  const { stdout } = await run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      filter,
      ...(audioOnly
        ? ['-c:a', 'aac']
        : ['-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '2']),
      '-movflags',
      'frag_keyframe+empty_moov',
      '-f',
      'mp4',
      'pipe:1',
    ],
    { encoding: 'buffer', timeout: 30000 },
  );
  return stdout;
}

test('encodes valid duration boundaries and rejects longer or invalid inputs without leaving temporary files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lokka-video-limits-'));
  const media = createEventMedia(root, () => {
    throw new Error('Fixture cleanup failed.');
  });
  const max = EVENT_VIDEO_MAX_DURATION_SECONDS;
  try {
    for (const duration of [1, 20, 20.1, max - 1, max]) {
      const input = await fixture(`color=c=tan:s=64x96:r=30:d=${duration}`);
      const saved = await media.saveVideo(input);
      if (!('video' in saved)) throw new Error('Expected video output.');
      const output = saved.video + '.mp4';
      expect(await readdir(root)).toEqual([output]);
      const { stdout } = await run('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        join(root, output),
      ]);
      expect(Math.abs(Number(stdout) - duration)).toBeLessThan(1 / 24);
      await media.remove(saved);
    }
    for (const duration of [max + 0.1, max + 7]) {
      const input = await fixture(`color=c=tan:s=64x96:r=30:d=${duration}`);
      await expect(media.saveVideo(input)).rejects.toThrow(
        `readable MP4 up to ${max} seconds`,
      );
      expect(await readdir(root)).toEqual([]);
    }
    const corrupt = Buffer.alloc(24);
    corrupt.write('ftyp', 4);
    for (const input of [
      corrupt,
      await fixture('sine=frequency=440:duration=1', true),
      await fixture('color=c=tan:s=3842x32:r=24:d=1'),
    ]) {
      await expect(media.saveVideo(input)).rejects.toThrow(
        '3840 pixels per side',
      );
      expect(await readdir(root)).toEqual([]);
    }
    const oversized = Buffer.alloc(EVENT_VIDEO_MAX_UPLOAD + 1);
    oversized.write('ftyp', 4);
    await expect(media.saveVideo(oversized)).rejects.toThrow('50 MB');
    await expect(
      media.saveImage(Buffer.alloc(EVENT_IMAGE_MAX_UPLOAD + 1)),
    ).rejects.toThrow('10 MB');
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 90000);
