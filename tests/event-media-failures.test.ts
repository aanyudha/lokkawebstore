import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, vi } from 'vitest';
import {
  createEventMedia,
  EVENT_VIDEO_MAX_DURATION_SECONDS,
} from '../src/modules/storefront/event-media.js';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('node:child_process', () => ({
  execFile: Object.assign(() => {}, { [promisify.custom]: run }),
}));

test('missing tools, encoder errors and timeouts remove staged and partial files and allow retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lokka-video-failure-'));
  const media = createEventMedia(root, () => {
    throw new Error('Fixture cleanup failed.');
  });
  const input = Buffer.alloc(24);
  input.write('ftyp', 4);
  const probe = {
    stdout: JSON.stringify({
      streams: [{ width: 1920, height: 1080 }],
      format: { duration: EVENT_VIDEO_MAX_DURATION_SECONDS },
    }),
  };
  try {
    run.mockRejectedValueOnce(
      Object.assign(new Error('tool unavailable'), { code: 'ENOENT' }),
    );
    await expect(media.saveVideo(input)).rejects.toThrow(
      'Video processing requires FFmpeg and FFprobe.',
    );
    expect(await readdir(root)).toEqual([]);

    for (const [failure, message] of [
      [
        Object.assign(new Error('encoder unavailable'), { code: 'ENOENT' }),
        'Video processing requires FFmpeg and FFprobe.',
      ],
      [
        Object.assign(new Error('encoder stalled'), { killed: true }),
        'Video processing timed out',
      ],
      [
        new Error('encoder failure'),
        `readable MP4 up to ${EVENT_VIDEO_MAX_DURATION_SECONDS} seconds`,
      ],
    ] as const) {
      run
        .mockResolvedValueOnce(probe)
        .mockImplementationOnce(
          async (file: string, args: string[], limits: { timeout: number }) => {
            expect(file).toBe('ffmpeg');
            expect(limits.timeout).toBe(180_000);
            expect(args[args.indexOf('-t') + 1]).toBe(
              String(EVENT_VIDEO_MAX_DURATION_SECONDS),
            );
            await writeFile(args.at(-1)!, 'partial media');
            throw failure;
          },
        );
      await expect(media.saveVideo(input)).rejects.toThrow(message);
      expect(await readdir(root)).toEqual([]);
    }
    run
      .mockResolvedValueOnce(probe)
      .mockImplementationOnce(async (_file: string, args: string[]) => {
        await writeFile(args.at(-1)!, 'completed media');
      });
    const saved = await media.saveVideo(input);
    if (!('video' in saved)) throw new Error('Expected video output.');
    expect(await readdir(root)).toEqual([saved.video + '.mp4']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
